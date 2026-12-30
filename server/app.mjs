// Local backend: mirrors every Tauri command in src-tauri/src/lib.rs with the
// same names, arguments, return shapes and error messages, so the frontend can
// run against either backend unchanged. Pure local file + OS operations only.

import fs from "node:fs";
import path from "node:path";
import {
  AAD_DEK,
  AAD_PAYLOAD,
  VaultError,
  generateKdf,
  generateRecoveryKey,
  openWithKey,
  parseRecoveryKey,
  randomDek,
  sealWithKey,
  unwrapDek,
  wrapDek,
} from "./crypto.mjs";
import { emptyVaultData } from "./defaults.mjs";
import {
  APP_VERSION,
  BACKUP_EXT,
  readBackupWithSecret,
  readEnvelope,
  safetyDir,
  saveEnvelopeAtomic,
  buildDataResult,
  buildVerifyResult,
  fileTimestamp,
  listBackups,
  nowRfc3339,
  parseBackup,
  writeBackup,
  writeBackupFile,
} from "./vault.mjs";
import * as shell from "./shell.mjs";
import { createLanSync, mergeVaultData } from "./lansync.mjs";

const MIN_PASSWORD_LEN = 10;
const MAX_TEXT_FILE_BYTES = 32 * 1024 * 1024;
const VAULT_FORMAT = "vaultbox-vault";
const VAULT_VERSION = 1;

function fromMode(mode) {
  if (mode === "password" || mode === "recovery") return mode;
  throw new VaultError("不支持的解锁方式");
}

function validatePassword(password, label) {
  const len = [...String(password ?? "")].length;
  if (len < MIN_PASSWORD_LEN) throw new VaultError(`${label}至少需要 ${MIN_PASSWORD_LEN} 个字符`);
  if (len > 1024) throw new VaultError(`${label}过长`);
}

function unwrapForMode(env, secret, mode) {
  if (mode === "password") {
    try {
      return unwrapDek(Buffer.from(String(secret), "utf8"), env.pw.kdf, env.pw.sealed, AAD_DEK);
    } catch {
      throw new VaultError("主密码错误，请重试");
    }
  }
  const raw = parseRecoveryKey(secret);
  try {
    return unwrapDek(raw, env.recovery.kdf, env.recovery.sealed, AAD_DEK);
  } catch {
    throw new VaultError("恢复密钥不正确，请重试");
  }
}

function decryptPayload(env, dek) {
  let raw;
  try {
    raw = openWithKey(dek, env.payload, AAD_PAYLOAD);
  } catch {
    throw new VaultError("保险库数据解密失败，文件可能已损坏");
  }
  return parseJsonObject(raw, "保险库内容格式无效");
}

function parseJsonObject(buf, message) {
  let value;
  try {
    value = JSON.parse(buf.toString("utf8"));
  } catch {
    throw new VaultError(message);
  }
  if (!value || typeof value !== "object" || Array.isArray(value)) throw new VaultError(message);
  return value;
}

function isPlainObject(v) {
  return !!v && typeof v === "object" && !Array.isArray(v);
}

// ---------------------------------------------------------------------------
// Dialog filters (WinForms syntax)
// ---------------------------------------------------------------------------

function dialogFilter(kind) {
  switch (kind || "") {
    case "backup":
      return "VaultBox 备份 (*.vaultbox)|*.vaultbox|所有文件 (*.*)|*.*";
    case "csv":
      return "CSV 文件 (*.csv)|*.csv|所有文件 (*.*)|*.*";
    case "json":
      return "JSON 文件 (*.json)|*.json|所有文件 (*.*)|*.*";
    case "text":
      return "文本文件 (*.txt;*.csv;*.json;*.md)|*.txt;*.csv;*.json;*.md|所有文件 (*.*)|*.*";
    default:
      return "所有文件 (*.*)|*.*";
  }
}

function defaultClipboard() {
  return {
    write: shell.clipboardWrite,
    read: shell.clipboardRead,
    clear: shell.clipboardClear,
  };
}

function defaultDialogs() {
  return {
    pickFolder: shell.pickFolder,
    pickFile: shell.pickFile,
    pickSave: shell.pickSave,
  };
}

function normalizeClip(s) {
  return String(s ?? "").replace(/\r?\n$/, "");
}

/**
 * @param {object} opts
 * @param {string} opts.dataDir
 * @param {string} [opts.documentsDir]
 * @param {object} [opts.clipboard]  { write, read, clear }
 * @param {object} [opts.dialogs]    { pickFolder, pickFile, pickSave }
 */
export function createBackend(opts) {
  const dataDir = path.resolve(opts.dataDir);
  const documentsDir =
    opts.documentsDir ||
    process.env.VAULTBOX_DOCUMENTS_DIR ||
    path.join(process.env.USERPROFILE || process.env.HOME || dataDir, "Documents");
  const vaultFile = path.join(dataDir, "vault.vbx");
  const clipboard = opts.clipboard || defaultClipboard();
  const dialogs = opts.dialogs || defaultDialogs();

  /** @type {{ dek: Buffer, via: 'password'|'recovery' } | null} */
  let session = null;
  const timers = new Set();

  function dropSession() {
    if (session) {
      try {
        session.dek.fill(0);
      } catch {
        /* ignore */
      }
    }
    session = null;
  }

  function requireDek() {
    if (!session) throw new VaultError("保险库已锁定，请先解锁");
    return session.dek;
  }

  function readEnvelopeOrThrow() {
    try {
      return readEnvelope(vaultFile);
    } catch (e) {
      if (e instanceof VaultError) throw e;
      throw new VaultError(`读取保险库失败: ${e.message}`);
    }
  }

  function sessionVia() {
    return session ? session.via : null;
  }

  // LAN direct sync with the Android app (same Wi-Fi only, started on demand).
  const lanSync = createLanSync({
    getData() {
      const dek = requireDek();
      const env = readEnvelopeOrThrow();
      return decryptPayload(env, dek);
    },
    applyMerged(merged) {
      const dek = requireDek();
      const env = readEnvelopeOrThrow();
      const savedAt = nowRfc3339();
      const next = {
        ...merged,
        meta: { ...(isPlainObject(merged && merged.meta) ? merged.meta : {}), updatedAt: savedAt },
      };
      if (!next.meta.createdAt) next.meta.createdAt = savedAt;
      next.meta.appVersion = APP_VERSION;
      env.payload = sealWithKey(dek, Buffer.from(JSON.stringify(next), "utf8"), AAD_PAYLOAD);
      saveEnvelopeAtomic(vaultFile, env);
      return next;
    },
  });

  const commands = {
    vault_status() {
      return {
        exists: fs.existsSync(vaultFile),
        unlocked: session !== null,
        dataDir,
        vaultPath: vaultFile,
      };
    },

    session_status() {
      const exists = fs.existsSync(vaultFile);
      let unlocked = false;
      let via = null;
      let data = null;
      if (session && exists) {
        try {
          const env = readEnvelope(vaultFile);
          const value = decryptPayload(env, requireDek());
          data = value;
          unlocked = true;
          via = sessionVia();
        } catch {
          // Corrupted/missing vault: drop the session rather than pretending to be unlocked.
          dropSession();
        }
      }
      return { exists, unlocked, via, data, dataDir, vaultPath: vaultFile };
    },

    create_vault(args) {
      if (fs.existsSync(vaultFile)) throw new VaultError("保险库已存在，请直接解锁");
      const password = String(args?.password ?? "");
      validatePassword(password, "主密码");
      let vaultName = [...String(args?.name ?? "").trim()].slice(0, 40).join("");
      if (!vaultName) vaultName = "我的保险库";

      const kdfPw = generateKdf();
      const kdfRec = generateKdf();
      const dek = randomDek();
      const { display: recoveryKey, raw: recoveryRaw } = generateRecoveryKey();

      const pwSealed = wrapDek(Buffer.from(password, "utf8"), kdfPw, dek, AAD_DEK);
      const recSealed = wrapDek(recoveryRaw, kdfRec, dek, AAD_DEK);
      recoveryRaw.fill(0);

      const data = emptyVaultData(vaultName, nowRfc3339());
      const plaintext = Buffer.from(JSON.stringify(data), "utf8");
      const payload = sealWithKey(dek, plaintext, AAD_PAYLOAD);

      const envelope = {
        format: VAULT_FORMAT,
        version: VAULT_VERSION,
        pw: { kdf: kdfPw, sealed: pwSealed },
        recovery: { kdf: kdfRec, sealed: recSealed },
        payload,
      };

      fs.mkdirSync(dataDir, { recursive: true });
      saveEnvelopeAtomic(vaultFile, envelope);
      dropSession();
      session = { dek, via: "password" };

      return { recoveryKey, data, dataDir, vaultPath: vaultFile };
    },

    unlock_vault(args) {
      const via = fromMode(args?.mode);
      if (!fs.existsSync(vaultFile)) throw new VaultError("尚未创建保险库");
      const env = readEnvelopeOrThrow();
      const dek = unwrapForMode(env, String(args?.secret ?? ""), via);
      const data = decryptPayload(env, dek);
      dropSession();
      session = { dek, via };
      return data;
    },

    lock_vault() {
      lanSync.stop();
      dropSession();
      return null;
    },

    lan_sync_start() {
      return lanSync.start();
    },

    lan_sync_status(args) {
      return lanSync.status(Math.max(0, Math.floor(Number(args?.since) || 0)));
    },

    lan_sync_stop() {
      return lanSync.stop();
    },

    save_vault(args) {
      const data = args?.data;
      if (!isPlainObject(data)) throw new VaultError("保险库数据格式无效");
      const dek = requireDek();
      const savedAt = nowRfc3339();
      const next = { ...data };
      const meta = isPlainObject(next.meta) ? { ...next.meta } : {};
      meta.updatedAt = savedAt;
      if (!meta.createdAt) meta.createdAt = savedAt;
      meta.appVersion = APP_VERSION;
      next.meta = meta;

      const plaintext = Buffer.from(JSON.stringify(next), "utf8");
      const env = readEnvelopeOrThrow();
      env.payload = sealWithKey(dek, plaintext, AAD_PAYLOAD);
      saveEnvelopeAtomic(vaultFile, env);
      return { savedAt };
    },

    change_password(args) {
      const newPw = String(args?.new ?? "");
      validatePassword(newPw, "新主密码");
      if (!session) throw new VaultError("保险库已锁定，请先解锁");
      const dek = session.dek;
      const via = session.via;

      const env = readEnvelopeOrThrow();
      if (via === "password") {
        const oldPw = String(args?.old ?? "");
        if (!oldPw) throw new VaultError("请输入当前主密码");
        let check;
        try {
          check = unwrapDek(Buffer.from(oldPw, "utf8"), env.pw.kdf, env.pw.sealed, AAD_DEK);
        } catch {
          throw new VaultError("当前主密码不正确");
        }
        const same = check.equals(dek);
        check.fill(0);
        if (!same) throw new VaultError("当前主密码不正确");
      }

      const kdfPw = generateKdf();
      env.pw = { kdf: kdfPw, sealed: wrapDek(Buffer.from(newPw, "utf8"), kdfPw, dek, AAD_DEK) };

      let recoveryKey = null;
      if (args?.regen) {
        const kdfRec = generateKdf();
        const { display, raw } = generateRecoveryKey();
        env.recovery = { kdf: kdfRec, sealed: wrapDek(raw, kdfRec, dek, AAD_DEK) };
        raw.fill(0);
        recoveryKey = display;
      }
      saveEnvelopeAtomic(vaultFile, env);
      session.via = "password";
      return { recoveryKey };
    },

    verify_secret(args) {
      const via = fromMode(args?.mode);
      if (!fs.existsSync(vaultFile)) return false;
      const env = readEnvelopeOrThrow();
      try {
        const dek = unwrapForMode(env, String(args?.secret ?? ""), via);
        dek.fill(0);
        return true;
      } catch {
        return false;
      }
    },

    run_backup(args) {
      const target = String(args?.target ?? "");
      if (!target.trim()) throw new VaultError("请先配置备份文件夹");
      const dek = requireDek();
      const env = readEnvelopeOrThrow();
      let plaintext;
      try {
        plaintext = openWithKey(dek, env.payload, AAD_PAYLOAD);
      } catch {
        throw new VaultError("读取当前保险库数据失败");
      }
      const data = parseJsonObject(plaintext, "保险库数据格式无效");
      const vaultName = typeof data.vaultName === "string" && data.vaultName ? data.vaultName : "vault";
      const retention = Math.min(100, Math.max(1, Number(args?.retention) || 10));
      return writeBackup(
        path.resolve(target),
        vaultName,
        env,
        dek,
        plaintext,
        nowRfc3339(),
        fileTimestamp(),
        retention,
      );
    },

    list_backups(args) {
      const target = String(args?.target ?? "");
      if (!target.trim()) return [];
      return listBackups(path.resolve(target));
    },

    verify_backup(args) {
      const via = fromMode(args?.mode);
      const { header } = readBackupWithSecret(String(args?.file ?? ""), String(args?.secret ?? ""), via);
      return buildVerifyResult(header);
    },

    read_backup(args) {
      const via = fromMode(args?.mode);
      const { header, data } = readBackupWithSecret(
        String(args?.file ?? ""),
        String(args?.secret ?? ""),
        via,
      );
      return buildDataResult(header, data);
    },

    restore_backup(args) {
      const via = fromMode(args?.mode);
      const { header, data, dek } = readBackupWithSecret(
        String(args?.file ?? ""),
        String(args?.secret ?? ""),
        via,
      );
      lanSync.stop();

      // Protect the current vault before overwriting it. The raw copy is fully
      // encrypted and can be opened by renaming it back to vault.vbx.
      let safetyBackup = null;
      if (fs.existsSync(vaultFile)) {
        const dir = safetyDir(dataDir);
        fs.mkdirSync(dir, { recursive: true });
        let safetyName = `pre-restore-${fileTimestamp()}.vbx`;
        let n = 2;
        while (fs.existsSync(path.join(dir, safetyName))) {
          safetyName = `pre-restore-${fileTimestamp()}-${n}.vbx`;
          n += 1;
        }
        const safetyPath = path.join(dir, safetyName);
        fs.copyFileSync(vaultFile, safetyPath);
        safetyBackup = safetyPath;
      }

      const plaintext = Buffer.from(JSON.stringify(data), "utf8");
      const payload = sealWithKey(dek, plaintext, AAD_PAYLOAD);
      const envelope = {
        format: VAULT_FORMAT,
        version: VAULT_VERSION,
        pw: header.pw,
        recovery: header.recovery,
        payload,
      };
      fs.mkdirSync(dataDir, { recursive: true });
      saveEnvelopeAtomic(vaultFile, envelope);

      dropSession();
      session = { dek, via };

      return {
        manifest: { ...buildVerifyResult(header, "备份已恢复到本机保险库") },
        data,
        via,
        safetyBackup,
      };
    },

    export_backup(args) {
      const file = String(args?.file ?? "").trim();
      if (!file) throw new VaultError("导出路径为空");
      const dek = requireDek();
      const env = readEnvelopeOrThrow();
      let plaintext;
      try {
        plaintext = openWithKey(dek, env.payload, AAD_PAYLOAD);
      } catch {
        throw new VaultError("读取当前保险库数据失败");
      }
      return writeBackupFile(path.resolve(file), env, dek, plaintext, nowRfc3339());
    },

    default_backup_dir() {
      return path.join(documentsDir, "VaultBoxBackups");
    },

    async pick_folder(args) {
      const title = args?.title ?? "选择文件夹";
      return await dialogs.pickFolder(title || "选择文件夹", documentsDir);
    },

    async pick_file(args) {
      const title = args?.title ?? "选择文件";
      const file = await dialogs.pickFile(title || "选择文件", dialogFilter(args?.kind), documentsDir);
      if (!file) return null;
      return { path: file, name: path.basename(file) };
    },

    async pick_save(args) {
      const title = args?.title ?? "保存文件";
      const name = String(args?.name ?? "file");
      return await dialogs.pickSave(title || "保存文件", name, dialogFilter(args?.kind), documentsDir);
    },

    read_text_file(args) {
      const file = String(args?.file ?? "");
      let st;
      try {
        st = fs.statSync(file);
      } catch (e) {
        throw new VaultError(`读取文件失败: ${e.code === "ENOENT" ? "文件不存在" : e.message}`);
      }
      if (!st.isFile()) throw new VaultError("所选路径不是文件");
      if (st.size > MAX_TEXT_FILE_BYTES) throw new VaultError("文件过大（上限 32 MB）");
      let text;
      try {
        text = new TextDecoder("utf-8", { fatal: true }).decode(fs.readFileSync(file));
      } catch {
        throw new VaultError("文件不是有效的 UTF-8 文本");
      }
      return text.charCodeAt(0) === 0xfeff ? text.slice(1) : text;
    },

    write_text_file(args) {
      const file = String(args?.file ?? "");
      if (!file.trim()) throw new VaultError("保存路径为空");
      const content = String(args?.content ?? "");
      try {
        fs.mkdirSync(path.dirname(path.resolve(file)), { recursive: true });
        fs.writeFileSync(path.resolve(file), content, "utf8");
      } catch (e) {
        throw new VaultError(`写入文件失败: ${e.message}`);
      }
      return file;
    },

    async copy_secret(args) {
      const text = String(args?.text ?? "");
      const seconds = Math.max(0, Math.min(3600, Math.floor(Number(args?.seconds) || 0)));
      try {
        await clipboard.write(text);
      } catch (e) {
        throw new VaultError(`无法访问系统剪贴板: ${e.message}`);
      }
      if (seconds > 0 && text.length > 0) {
        const timer = setTimeout(async () => {
          timers.delete(timer);
          try {
            const current = await clipboard.read();
            if (normalizeClip(current) === normalizeClip(text)) await clipboard.clear();
          } catch {
            /* clipboard unavailable: nothing to clear */
          }
        }, seconds * 1000);
        timer.unref?.();
        timers.add(timer);
      }
      return null;
    },
  };

  // Ping helper used by index.mjs to detect an already-running instance.
  const meta = { app: "vaultbox", version: APP_VERSION };

  return {
    dataDir,
    vaultFile,
    meta,
    commands,
    async invoke(cmd, args = {}) {
      const fn = commands[cmd];
      if (typeof fn !== "function") throw new VaultError(`未知命令: ${cmd}`);
      return await fn(args || {});
    },
    dispose() {
      lanSync.stop();
      for (const t of timers) clearTimeout(t);
      timers.clear();
      dropSession();
    },
    // exposed for tests
    _internals: { parseBackup, fileTimestamp, BACKUP_EXT, mergeVaultData, lanSync },
  };
}
