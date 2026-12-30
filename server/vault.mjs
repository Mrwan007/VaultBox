// Vault envelope + encrypted backup (.vaultbox) file handling.
// Wire-compatible with src-tauri/src/storage.rs and src-tauri/src/backup.rs.

import fs from "node:fs";
import path from "node:path";
import nodeCrypto from "node:crypto";
import {
  AAD_BACKUP_PAYLOAD,
  VaultError,
  openWithKey,
  sealWithKey,
  unwrapDek,
  parseRecoveryKey,
} from "./crypto.mjs";

export { VaultError };

export const VAULT_FORMAT = "vaultbox-vault";
export const VAULT_VERSION = 1;
export const VAULT_FILE_NAME = "vault.vbx";
export const SAFETY_DIR_NAME = "safety";

export const BACKUP_MAGIC = Buffer.from("VBXBAK01", "ascii");
export const BACKUP_FORMAT = "vaultbox-backup";
export const BACKUP_VERSION = 1;
const MAX_HEADER_LEN = 1024 * 1024;
export const BACKUP_PREFIX = "VaultBox_";
export const BACKUP_EXT = "vaultbox";

export const APP_VERSION = "0.1.0";

// ---------------------------------------------------------------------------
// Time helpers (local time with numeric offset, like chrono::Local::to_rfc3339)
// ---------------------------------------------------------------------------

const pad2 = (n) => String(n).padStart(2, "0");

export function nowRfc3339(d = new Date()) {
  const off = -d.getTimezoneOffset();
  const sign = off >= 0 ? "+" : "-";
  const abs = Math.abs(off);
  return (
    `${d.getFullYear()}-${pad2(d.getMonth() + 1)}-${pad2(d.getDate())}` +
    `T${pad2(d.getHours())}:${pad2(d.getMinutes())}:${pad2(d.getSeconds())}` +
    `${sign}${pad2(Math.floor(abs / 60))}:${pad2(abs % 60)}`
  );
}

/** Timestamp usable inside file names (local time, sortable). */
export function fileTimestamp(d = new Date()) {
  return (
    `${d.getFullYear()}${pad2(d.getMonth() + 1)}${pad2(d.getDate())}-` +
    `${pad2(d.getHours())}${pad2(d.getMinutes())}${pad2(d.getSeconds())}`
  );
}

// ---------------------------------------------------------------------------
// Names & paths
// ---------------------------------------------------------------------------

/** Keep letters, digits, CJK, `-` and `_`; replace everything else with `_`. */
export function sanitizeNamePart(input, maxChars = 30) {
  const s = String(input ?? "").trim();
  let out = "";
  for (const ch of s) {
    const cp = ch.codePointAt(0);
    const ok = /[\p{L}\p{N}]/u.test(ch) || ch === "-" || ch === "_" || cp >= 0x2e80;
    out += ok ? ch : "_";
  }
  const chars = [...out].slice(0, maxChars).join("");
  const trimmed = chars.replace(/^_+|_+$/g, "");
  return trimmed.length > 0 ? trimmed : "vault";
}

export function vaultPath(dataDir) {
  return path.join(dataDir, VAULT_FILE_NAME);
}

export function safetyDir(dataDir) {
  return path.join(dataDir, SAFETY_DIR_NAME);
}

/** Atomic write: temp file in same dir -> fsync -> rename over destination. */
export function writeAtomic(target, bytes) {
  const dir = path.dirname(target);
  fs.mkdirSync(dir, { recursive: true });
  const base = path.basename(target);
  const tmp = path.join(dir, `.${base}.${nodeCrypto.randomUUID()}.tmp`);
  let fd;
  try {
    fd = fs.openSync(tmp, "w");
    fs.writeFileSync(fd, bytes);
    try {
      fs.fsyncSync(fd);
    } catch {
      /* fsync is best-effort on some volumes */
    }
    fs.closeSync(fd);
    fd = undefined;
    fs.renameSync(tmp, target);
  } catch (e) {
    if (fd !== undefined) {
      try {
        fs.closeSync(fd);
      } catch {
        /* ignore */
      }
    }
    try {
      fs.rmSync(tmp, { force: true });
    } catch {
      /* ignore */
    }
    throw new VaultError(`写入文件失败: ${e.message}`);
  }
}

// ---------------------------------------------------------------------------
// Vault envelope
// ---------------------------------------------------------------------------

export function parseEnvelopeBytes(bytes) {
  let env;
  try {
    env = JSON.parse(bytes.toString("utf8"));
  } catch {
    throw new VaultError("保险库文件格式无效或已损坏");
  }
  if (!env || typeof env !== "object" || Array.isArray(env)) {
    throw new VaultError("保险库文件格式无效或已损坏");
  }
  if (env.format !== VAULT_FORMAT) throw new VaultError("不是有效的 VaultBox 保险库文件");
  if (env.version !== VAULT_VERSION) throw new VaultError(`不支持的保险库版本: ${env.version}`);
  if (!env.pw || !env.recovery || !env.payload) {
    throw new VaultError("保险库文件格式无效或已损坏");
  }
  return env;
}

export function readEnvelope(file) {
  let bytes;
  try {
    bytes = fs.readFileSync(file);
  } catch (e) {
    throw new VaultError(`读取保险库失败: ${e.message}`);
  }
  return parseEnvelopeBytes(bytes);
}

export function saveEnvelopeAtomic(file, env) {
  writeAtomic(file, Buffer.from(JSON.stringify(env), "utf8"));
}

// ---------------------------------------------------------------------------
// Backup file format
// ---------------------------------------------------------------------------

function sha256Hex(bytes) {
  return nodeCrypto.createHash("sha256").update(bytes).digest("hex");
}

function countOf(data, key) {
  return Array.isArray(data?.[key]) ? data[key].length : 0;
}

/** Build the backup header + ciphertext bytes from a vault envelope. */
export function createBackupBytes(envelope, dek, plaintext, createdAt) {
  let data;
  try {
    data = JSON.parse(plaintext.toString("utf8"));
  } catch {
    throw new VaultError("保险库数据格式无效，无法备份");
  }
  if (!data || typeof data !== "object") throw new VaultError("保险库数据格式无效，无法备份");
  const vaultName = typeof data.vaultName === "string" && data.vaultName ? data.vaultName : "vault";
  const sealed = sealWithKey(dek, plaintext, AAD_BACKUP_PAYLOAD);
  const payloadCt = Buffer.from(sealed.ciphertext, "base64");
  const header = {
    format: BACKUP_FORMAT,
    version: BACKUP_VERSION,
    created_at: createdAt,
    app_version: APP_VERSION,
    vault_name: vaultName,
    item_count: countOf(data, "items"),
    category_count: countOf(data, "categories"),
    template_count: countOf(data, "templates"),
    plaintext_sha256: sha256Hex(plaintext),
    pw: envelope.pw,
    recovery: envelope.recovery,
    payload_nonce: sealed.nonce,
  };
  const headerJson = Buffer.from(JSON.stringify(header), "utf8");
  if (headerJson.length > MAX_HEADER_LEN) throw new VaultError("备份头过大");
  const len = Buffer.alloc(4);
  len.writeUInt32LE(headerJson.length, 0);
  return { bytes: Buffer.concat([BACKUP_MAGIC, len, headerJson, payloadCt]), header };
}

/** Parse file bytes into header + raw payload ciphertext. */
export function parseBackup(bytes) {
  if (!Buffer.isBuffer(bytes) || bytes.length < 12 || !bytes.subarray(0, 8).equals(BACKUP_MAGIC)) {
    throw new VaultError("不是有效的 VaultBox 备份文件");
  }
  const headerLen = bytes.readUInt32LE(8);
  if (headerLen === 0 || headerLen > MAX_HEADER_LEN || bytes.length < 12 + headerLen + 16) {
    throw new VaultError("备份文件已损坏或不完整");
  }
  let header;
  try {
    header = JSON.parse(bytes.subarray(12, 12 + headerLen).toString("utf8"));
  } catch {
    throw new VaultError("备份文件头无效");
  }
  if (!header || header.format !== BACKUP_FORMAT) throw new VaultError("不是有效的 VaultBox 备份文件");
  if (header.version !== BACKUP_VERSION) throw new VaultError(`不支持的备份版本: ${header.version}`);
  if (!header.pw || !header.recovery || typeof header.payload_nonce !== "string") {
    throw new VaultError("备份文件头无效");
  }
  return { header, payload: bytes.subarray(12 + headerLen) };
}

/** Decrypt + integrity-check a parsed backup. Returns `{ dek, plaintext }`. */
export function decryptBackup(header, payloadCt, secret, mode) {
  let wrap;
  let secretBytes;
  let wrongMsg;
  if (mode === "password") {
    wrap = header.pw;
    secretBytes = Buffer.from(secret, "utf8");
    wrongMsg = "备份密码不正确，无法解密该备份";
  } else if (mode === "recovery") {
    wrap = header.recovery;
    secretBytes = parseRecoveryKey(secret); // format errors propagate with precise message
    wrongMsg = "恢复密钥不正确，无法解密该备份";
  } else {
    throw new VaultError("不支持的解锁方式");
  }

  let dek;
  try {
    dek = unwrapDek(secretBytes, wrap.kdf, wrap.sealed, Buffer.from("vaultbox:dek:v1", "utf8"));
  } catch {
    throw new VaultError(wrongMsg);
  }
  let plaintext;
  try {
    plaintext = openWithKey(
      dek,
      { nonce: header.payload_nonce, ciphertext: payloadCt.toString("base64") },
      AAD_BACKUP_PAYLOAD,
    );
  } catch {
    throw new VaultError("备份内容解密失败，文件可能已损坏或被篡改");
  }
  if (sha256Hex(plaintext) !== header.plaintext_sha256) {
    throw new VaultError("备份完整性校验失败，文件可能已损坏或被篡改");
  }
  let value;
  try {
    value = JSON.parse(plaintext.toString("utf8"));
  } catch {
    throw new VaultError("备份内容格式无效");
  }
  if (!value || typeof value !== "object" || Array.isArray(value)) {
    throw new VaultError("备份内容格式无效");
  }
  return { dek, plaintext, value };
}

function manifestOf(header, message) {
  return {
    ok: true,
    createdAt: header.created_at,
    vaultName: header.vault_name,
    itemCount: header.item_count,
    categoryCount: header.category_count,
    templateCount: header.template_count,
    appVersion: header.app_version,
    message,
  };
}

/** Verify a backup file with a password or recovery key. */
export function readBackupWithSecret(file, secret, mode) {
  let bytes;
  try {
    bytes = fs.readFileSync(file);
  } catch (e) {
    throw new VaultError(`读取备份文件失败: ${e.code === "ENOENT" ? "文件不存在" : e.message}`);
  }
  const { header, payload } = parseBackup(bytes);
  const { dek, value } = decryptBackup(header, payload, secret, mode);
  return { header, data: value, dek };
}

export function buildVerifyResult(header, message = "备份校验通过：可解密且内容完整") {
  return manifestOf(header, message);
}

export function buildDataResult(header, data) {
  return { manifest: manifestOf(header, "备份读取成功"), data };
}

/** Verify the backup bytes we just produced can be decrypted by the DEK. */
function verifyBytesWithDek(bytes, dek) {
  const { header, payload } = parseBackup(bytes);
  let plaintext;
  try {
    plaintext = openWithKey(
      dek,
      { nonce: header.payload_nonce, ciphertext: payload.toString("base64") },
      AAD_BACKUP_PAYLOAD,
    );
  } catch {
    throw new VaultError("备份写入后校验失败（无法解密）");
  }
  if (sha256Hex(plaintext) !== header.plaintext_sha256) {
    throw new VaultError("备份写入后校验失败（哈希不一致）");
  }
}

/**
 * Remove old `VaultBox_*.vaultbox` files in targetDir, keeping the newest
 * `retention` files. `keep` (the just-written file name) is never deleted.
 */
function rotateBackups(targetDir, retention, keep) {
  const keepCount = Math.max(1, retention);
  const entries = [];
  for (const name of fs.readdirSync(targetDir)) {
    if (!(name.startsWith(BACKUP_PREFIX) && name.endsWith(`.${BACKUP_EXT}`))) continue;
    const p = path.join(targetDir, name);
    let st;
    try {
      st = fs.statSync(p);
      if (!st.isFile()) continue;
    } catch {
      continue;
    }
    entries.push({ mtime: st.mtimeMs, name, path: p });
  }
  entries.sort((a, b) => b.mtime - a.mtime || (a.name < b.name ? 1 : a.name > b.name ? -1 : 0));
  let kept = 0;
  for (const e of entries) {
    if (e.name === keep) {
      kept += 1;
      continue;
    }
    if (kept < keepCount) {
      kept += 1;
    } else {
      try {
        fs.rmSync(e.path, { force: true });
      } catch (err) {
        throw new VaultError(`清理旧备份 ${e.name} 失败: ${err.message}`);
      }
    }
  }
}

/**
 * Create a backup in targetDir, verify it by reading it back, and rotate old
 * backups. Returns the camelCase BackupSummary.
 */
export function writeBackup(targetDir, vaultName, envelope, dek, plaintext, createdAt, ts, retention) {
  if (!targetDir || !String(targetDir).trim()) throw new VaultError("备份目标路径为空");
  try {
    fs.mkdirSync(targetDir, { recursive: true });
  } catch (e) {
    throw new VaultError(`无法创建备份目录: ${e.message}`);
  }
  let stat;
  try {
    stat = fs.statSync(targetDir);
  } catch {
    stat = null;
  }
  if (!stat || !stat.isDirectory()) throw new VaultError("备份目标不是文件夹");

  const safeName = sanitizeNamePart(vaultName, 30);
  let fileName = `${BACKUP_PREFIX}${safeName}_${ts}.${BACKUP_EXT}`;
  let counter = 2;
  while (fs.existsSync(path.join(targetDir, fileName))) {
    fileName = `${BACKUP_PREFIX}${safeName}_${ts}-${counter}.${BACKUP_EXT}`;
    counter += 1;
    if (counter > 1000) throw new VaultError("无法生成不重复的备份文件名");
  }

  const { bytes } = createBackupBytes(envelope, dek, plaintext, createdAt);
  const target = path.join(targetDir, fileName);
  writeAtomic(target, bytes);

  // Read back from disk and verify before reporting success.
  const readBack = fs.readFileSync(target);
  try {
    verifyBytesWithDek(readBack, dek);
  } catch (e) {
    try {
      fs.rmSync(target, { force: true });
    } catch {
      /* ignore */
    }
    throw e;
  }
  const { header } = parseBackup(readBack);
  rotateBackups(targetDir, retention, fileName);

  return {
    file: target,
    name: fileName,
    createdAt: header.created_at,
    size: readBack.length,
    itemCount: header.item_count,
    verified: true,
    plaintextSha256: header.plaintext_sha256,
  };
}

/** Write a backup to an exact file path (used by "export encrypted backup"). */
export function writeBackupFile(filePath, envelope, dek, plaintext, createdAt) {
  if (!filePath || !String(filePath).trim()) throw new VaultError("导出路径为空");
  const { bytes } = createBackupBytes(envelope, dek, plaintext, createdAt);
  writeAtomic(filePath, bytes);
  const readBack = fs.readFileSync(filePath);
  try {
    verifyBytesWithDek(readBack, dek);
  } catch (e) {
    try {
      fs.rmSync(filePath, { force: true });
    } catch {
      /* ignore */
    }
    throw e;
  }
  const { header } = parseBackup(readBack);
  return {
    file: filePath,
    name: path.basename(filePath),
    createdAt: header.created_at,
    size: readBack.length,
    itemCount: header.item_count,
    verified: true,
    plaintextSha256: header.plaintext_sha256,
  };
}

/** List valid backup files in a directory, newest first. */
export function listBackups(targetDir) {
  const result = [];
  let names;
  try {
    names = fs.readdirSync(targetDir);
  } catch {
    return result;
  }
  for (const name of names) {
    if (!(name.startsWith(BACKUP_PREFIX) && name.endsWith(`.${BACKUP_EXT}`))) continue;
    const p = path.join(targetDir, name);
    try {
      if (!fs.statSync(p).isFile()) continue;
      const bytes = fs.readFileSync(p);
      const { header } = parseBackup(bytes);
      result.push({
        file: p,
        name,
        createdAt: header.created_at,
        size: bytes.length,
        itemCount: header.item_count,
        vaultName: header.vault_name,
        appVersion: header.app_version,
      });
    } catch {
      /* skip unreadable / invalid files */
    }
  }
  result.sort((a, b) =>
    b.createdAt < a.createdAt ? -1 : b.createdAt > a.createdAt ? 1 : a.name < b.name ? 1 : a.name > b.name ? -1 : 0,
  );
  return result;
}
