// Android backend: implements the same command surface as server/app.mjs and
// src-tauri/src/lib.rs entirely inside the WebView (TypeScript + WASM crypto),
// with the native shell only providing file I/O, clipboard, HTTP and UDP
// discovery through `window.VaultBoxAndroid`.

import type {
  CreateResult,
  SessionData,
  UnlockMode,
  VaultData,
  VaultStatus,
} from "../types";
import {
  AAD_DEK,
  AAD_PAYLOAD,
  type Envelope,
  type KdfParams,
  type Sealed,
  generateKdf,
  generateRecoveryKey,
  openWithKey,
  parseRecoveryKey,
  randomBytes,
  sealWithKey,
  toB64,
  unwrapDek,
  utf8,
  wrapDek,
} from "./crypto";
import { emptyVaultData } from "./defaults";

export interface AndroidBridge {
  readVault(): string | null;
  writeVault(json: string): boolean;
  copyText(text: string, seconds: number): void;
  getInfo(): string;
  httpRequest(url: string, method: string, headersJson: string, body: string | null): string;
  discover(): string;
}

declare global {
  interface Window {
    VaultBoxAndroid?: AndroidBridge;
    __vaultboxForceLock?: () => void;
  }
}

export function bridge(): AndroidBridge {
  const b = typeof window !== "undefined" ? window.VaultBoxAndroid : undefined;
  if (!b) throw new Error("Android 原生桥接不可用");
  return b;
}

const MIN_PASSWORD_LEN = 10;
const MAX_PASSWORD_LEN = 1024;
const APP_VERSION = "0.1.0";
const DATA_DIR_LABEL = "本机应用私有存储（仅 VaultBox 可访问）";
const VAULT_PATH_LABEL = "应用私有目录/vault.vbx";

interface Session {
  dek: Uint8Array;
  via: UnlockMode;
}

let session: Session | null = null;

function fromMode(mode: unknown): UnlockMode {
  if (mode === "password" || mode === "recovery") return mode;
  throw new Error("不支持的解锁方式");
}

function validatePassword(password: string, label: string): void {
  const len = [...String(password ?? "")].length;
  if (len < MIN_PASSWORD_LEN) throw new Error(`${label}至少需要 ${MIN_PASSWORD_LEN} 个字符`);
  if (len > MAX_PASSWORD_LEN) throw new Error(`${label}过长`);
}

function pad2(n: number): string {
  return String(n).padStart(2, "0");
}

/** Local time with numeric UTC offset, matching nowRfc3339 in server/vault.mjs. */
function nowRfc3339(d = new Date()): string {
  const off = -d.getTimezoneOffset();
  const sign = off >= 0 ? "+" : "-";
  const abs = Math.abs(off);
  return (
    `${d.getFullYear()}-${pad2(d.getMonth() + 1)}-${pad2(d.getDate())}` +
    `T${pad2(d.getHours())}:${pad2(d.getMinutes())}:${pad2(d.getSeconds())}` +
    `${sign}${pad2(Math.floor(abs / 60))}:${pad2(abs % 60)}`
  );
}

function isPlainObject(v: unknown): v is Record<string, unknown> {
  return !!v && typeof v === "object" && !Array.isArray(v);
}

function dropSession(): void {
  if (session) {
    try {
      session.dek.fill(0);
    } catch {
      /* ignore */
    }
  }
  session = null;
}

function requireDek(): Uint8Array {
  if (!session) throw new Error("保险库已锁定，请先解锁");
  return session.dek;
}

function readEnvelopeText(): string | null {
  const raw = bridge().readVault();
  return raw && raw.length > 0 ? raw : null;
}

function parseEnvelope(text: string): Envelope {
  let env: unknown;
  try {
    env = JSON.parse(text);
  } catch {
    throw new Error("保险库文件格式无效或已损坏");
  }
  if (!isPlainObject(env)) throw new Error("保险库文件格式无效或已损坏");
  if (env.format !== "vaultbox-vault") throw new Error("不是有效的 VaultBox 保险库文件");
  if (env.version !== 1) throw new Error(`不支持的保险库版本: ${String(env.version)}`);
  if (!env.pw || !env.recovery || !env.payload) throw new Error("保险库文件格式无效或已损坏");
  return env as unknown as Envelope;
}

function readEnvelope(): Envelope {
  const text = readEnvelopeText();
  if (text === null) throw new Error("尚未创建保险库");
  return parseEnvelope(text);
}

function writeEnvelope(env: Envelope): void {
  const ok = bridge().writeVault(JSON.stringify(env));
  if (ok === false) throw new Error("写入保险库文件失败");
}

async function unwrapForMode(env: Envelope, secret: string, mode: UnlockMode): Promise<Uint8Array> {
  if (mode === "password") {
    try {
      return await unwrapDek(utf8(secret), env.pw.kdf, env.pw.sealed, AAD_DEK);
    } catch {
      throw new Error("主密码错误，请重试");
    }
  }
  const raw = parseRecoveryKey(secret);
  try {
    return await unwrapDek(raw, env.recovery.kdf, env.recovery.sealed, AAD_DEK);
  } catch {
    throw new Error("恢复密钥不正确，请重试");
  } finally {
    raw.fill(0);
  }
}

function decryptPayload(env: Envelope, dek: Uint8Array): VaultData {
  let raw: Uint8Array;
  try {
    raw = openWithKey(dek, env.payload, AAD_PAYLOAD);
  } catch {
    throw new Error("保险库数据解密失败，文件可能已损坏");
  }
  let value: unknown;
  try {
    value = JSON.parse(new TextDecoder().decode(raw));
  } catch {
    throw new Error("保险库内容格式无效");
  }
  if (!isPlainObject(value)) throw new Error("保险库内容格式无效");
  return value as unknown as VaultData;
}

function bytesEqual(a: Uint8Array, b: Uint8Array): boolean {
  if (a.length !== b.length) return false;
  let diff = 0;
  for (let i = 0; i < a.length; i++) diff |= a[i] ^ b[i];
  return diff === 0;
}

function sealData(dek: Uint8Array, data: Record<string, unknown>): Sealed {
  return sealWithKey(dek, utf8(JSON.stringify(data)), AAD_PAYLOAD);
}

const UNSUPPORTED_BACKUP =
  "手机版暂不支持电脑端的备份文件夹 / 明文导入导出功能；请使用「设置 → 手机同步」把数据同步到电脑版，再在电脑上备份或导出。";

const commands: Record<string, (args: Record<string, unknown>) => unknown> = {
  vault_status(): VaultStatus {
    return {
      exists: readEnvelopeText() !== null,
      unlocked: session !== null,
      dataDir: DATA_DIR_LABEL,
      vaultPath: VAULT_PATH_LABEL,
    };
  },

  session_status(): SessionData {
    const text = readEnvelopeText();
    const exists = text !== null;
    let unlocked = false;
    let via: UnlockMode | null = null;
    let data: VaultData | null = null;
    if (session && exists && text !== null) {
      try {
        const env = parseEnvelope(text);
        data = decryptPayload(env, requireDek());
        unlocked = true;
        via = session.via;
      } catch {
        dropSession();
      }
    }
    return {
      exists,
      unlocked,
      via: unlocked ? via : null,
      data,
      dataDir: DATA_DIR_LABEL,
      vaultPath: VAULT_PATH_LABEL,
    };
  },

  async create_vault(args): Promise<CreateResult> {
    if (readEnvelopeText() !== null) throw new Error("保险库已存在，请直接解锁");
    const password = String(args.password ?? "");
    validatePassword(password, "主密码");
    const vaultName = [...String(args.name ?? "").trim()].slice(0, 40).join("") || "我的保险库";

    const kdfPw = generateKdf();
    const kdfRec = generateKdf();
    const dek = randomBytes(32);
    const recovery = generateRecoveryKey();
    const pwSealed = await wrapDek(utf8(password), kdfPw, dek, AAD_DEK);
    const recSealed = await wrapDek(recovery.raw, kdfRec, dek, AAD_DEK);
    recovery.raw.fill(0);

    const data = emptyVaultData(vaultName, nowRfc3339());
    const payload = sealData(dek, data as unknown as Record<string, unknown>);
    const envelope: Envelope = {
      format: "vaultbox-vault",
      version: 1,
      pw: { kdf: kdfPw, sealed: pwSealed },
      recovery: { kdf: kdfRec, sealed: recSealed },
      payload,
    };
    writeEnvelope(envelope);
    dropSession();
    session = { dek, via: "password" };
    return {
      recoveryKey: recovery.display,
      data,
      dataDir: DATA_DIR_LABEL,
      vaultPath: VAULT_PATH_LABEL,
    };
  },

  async unlock_vault(args): Promise<VaultData> {
    const via = fromMode(args.mode);
    if (readEnvelopeText() === null) throw new Error("尚未创建保险库");
    const env = readEnvelope();
    const dek = await unwrapForMode(env, String(args.secret ?? ""), via);
    const data = decryptPayload(env, dek);
    dropSession();
    session = { dek, via };
    return data;
  },

  lock_vault(): null {
    dropSession();
    return null;
  },

  save_vault(args): { savedAt: string } {
    const data = args.data;
    if (!isPlainObject(data)) throw new Error("保险库数据格式无效");
    const dek = requireDek();
    const savedAt = nowRfc3339();
    const next: Record<string, unknown> = { ...data };
    const meta: Record<string, unknown> = isPlainObject(next.meta) ? { ...next.meta } : {};
    meta.updatedAt = savedAt;
    if (!meta.createdAt) meta.createdAt = savedAt;
    meta.appVersion = APP_VERSION;
    next.meta = meta;
    const env = readEnvelope();
    env.payload = sealData(dek, next);
    writeEnvelope(env);
    return { savedAt };
  },

  async change_password(args): Promise<{ recoveryKey: string | null }> {
    const newPw = String(args.new ?? "");
    validatePassword(newPw, "新主密码");
    if (!session) throw new Error("保险库已锁定，请先解锁");
    const dek = session.dek;
    const via = session.via;
    const env = readEnvelope();
    if (via === "password") {
      const oldPw = String(args.old ?? "");
      if (!oldPw) throw new Error("请输入当前主密码");
      let check: Uint8Array;
      try {
        check = await unwrapDek(utf8(oldPw), env.pw.kdf, env.pw.sealed, AAD_DEK);
      } catch {
        throw new Error("当前主密码不正确");
      }
      const same = bytesEqual(check, dek);
      check.fill(0);
      if (!same) throw new Error("当前主密码不正确");
    }
    const kdfPw = generateKdf();
    env.pw = { kdf: kdfPw, sealed: await wrapDek(utf8(newPw), kdfPw, dek, AAD_DEK) };
    let recoveryKey: string | null = null;
    if (args.regen) {
      const kdfRec = generateKdf();
      const recovery = generateRecoveryKey();
      env.recovery = { kdf: kdfRec, sealed: await wrapDek(recovery.raw, kdfRec, dek, AAD_DEK) };
      recovery.raw.fill(0);
      recoveryKey = recovery.display;
    }
    writeEnvelope(env);
    session.via = "password";
    return { recoveryKey };
  },

  async verify_secret(args): Promise<boolean> {
    const via = fromMode(args.mode);
    if (readEnvelopeText() === null) return false;
    try {
      const env = readEnvelope();
      const dek = await unwrapForMode(env, String(args.secret ?? ""), via);
      dek.fill(0);
      return true;
    } catch {
      return false;
    }
  },

  copy_secret(args): null {
    const text = String(args.text ?? "");
    const seconds = Math.max(0, Math.min(3600, Math.floor(Number(args.seconds) || 0)));
    try {
      bridge().copyText(text, seconds);
    } catch (e) {
      throw new Error(`无法访问系统剪贴板: ${e instanceof Error ? e.message : String(e)}`);
    }
    return null;
  },

  default_backup_dir(): string {
    return "";
  },

  run_backup(): never {
    throw new Error(UNSUPPORTED_BACKUP);
  },
  list_backups(): never {
    throw new Error(UNSUPPORTED_BACKUP);
  },
  verify_backup(): never {
    throw new Error(UNSUPPORTED_BACKUP);
  },
  read_backup(): never {
    throw new Error(UNSUPPORTED_BACKUP);
  },
  restore_backup(): never {
    throw new Error(UNSUPPORTED_BACKUP);
  },
  export_backup(): never {
    throw new Error(UNSUPPORTED_BACKUP);
  },
  pick_folder(): never {
    throw new Error(UNSUPPORTED_BACKUP);
  },
  pick_file(): never {
    throw new Error(UNSUPPORTED_BACKUP);
  },
  pick_save(): never {
    throw new Error(UNSUPPORTED_BACKUP);
  },
  read_text_file(): never {
    throw new Error(UNSUPPORTED_BACKUP);
  },
  write_text_file(): never {
    throw new Error(UNSUPPORTED_BACKUP);
  },
  lan_sync_start(): never {
    throw new Error("手机端请使用「手机同步」面板扫描电脑并输入配对码");
  },
  lan_sync_status(): never {
    throw new Error("手机端请使用「手机同步」面板扫描电脑并输入配对码");
  },
  lan_sync_stop(): never {
    throw new Error("手机端请使用「手机同步」面板扫描电脑并输入配对码");
  },
};

export async function androidInvoke<T>(cmd: string, args: Record<string, unknown> = {}): Promise<T> {
  const fn = commands[cmd];
  if (typeof fn !== "function") throw new Error(`未知命令: ${cmd}`);
  return (await fn(args || {})) as T;
}

/** Exposed for the sync client / tests. */
export const _mobileInternals = {
  DATA_DIR_LABEL,
  VAULT_PATH_LABEL,
  toB64,
};
