// Android LAN sync client: discovers the desktop VaultBox over UDP broadcast,
// performs the pairing handshake and exchanges the vault encrypted with a
// session key derived from the one-time pairing code. Wire-compatible with
// server/lansync.mjs and src-tauri/src/lansync.rs.

import { argon2id } from "hash-wasm";
import type { VaultData } from "../types";
import { bridge } from "./backend";
import {
  AAD_SYNC,
  SYNC_INFO,
  concatBytes,
  fromB64,
  fromUtf8,
  hkdfSha256,
  hmacSha256,
  openWithKey,
  randomBytes,
  sealWithKey,
  toB64,
  toHex,
  utf8,
} from "./crypto";

export interface PcInfo {
  host: string;
  port: number;
  name: string;
}

function deviceName(): string {
  try {
    const info = JSON.parse(bridge().getInfo()) as { deviceName?: string };
    return String(info.deviceName || "Android");
  } catch {
    return "Android";
  }
}

function normalizeCode(input: string): string {
  return String(input ?? "")
    .toUpperCase()
    .replace(/[^0-9A-Z]/g, "")
    .replace(/O/g, "0")
    .replace(/[IL]/g, "1");
}

function httpJson(
  url: string,
  method: string,
  body?: unknown,
): { status: number; json: Record<string, unknown> | null } {
  let raw: string;
  try {
    raw = bridge().httpRequest(
      url,
      method,
      JSON.stringify({ "Content-Type": "application/json" }),
      body === undefined ? null : JSON.stringify(body),
    );
  } catch (e) {
    throw new Error(`无法连接电脑：${e instanceof Error ? e.message : String(e)}`);
  }
  let wrap: { status?: number; body?: string; error?: string };
  try {
    wrap = JSON.parse(raw) as { status?: number; body?: string; error?: string };
  } catch {
    throw new Error("无法连接电脑，请确认电脑端已开启「手机同步」");
  }
  const status = Number(wrap.status || 0);
  if (!status) {
    throw new Error(
      wrap.error
        ? `无法连接电脑：${wrap.error}`
        : "无法连接电脑，请确认电脑端已开启「手机同步」且手机与电脑在同一 Wi-Fi",
    );
  }
  let json: Record<string, unknown> | null = null;
  if (wrap.body) {
    try {
      const parsed = JSON.parse(wrap.body);
      if (parsed && typeof parsed === "object" && !Array.isArray(parsed)) {
        json = parsed as Record<string, unknown>;
      }
    } catch {
      json = null;
    }
  }
  return { status, json };
}

function errorOf(json: Record<string, unknown> | null, fallback: string): string {
  return json && typeof json.error === "string" && json.error ? json.error : fallback;
}

/** Broadcast a UDP discovery probe and collect desktop replies (about 1.8 s). */
export async function discoverPCs(): Promise<PcInfo[]> {
  let raw: string;
  try {
    raw = bridge().discover();
  } catch {
    return [];
  }
  let arr: unknown;
  try {
    arr = JSON.parse(raw);
  } catch {
    return [];
  }
  if (!Array.isArray(arr)) return [];
  const out: PcInfo[] = [];
  const seen = new Set<string>();
  for (const item of arr) {
    if (!item || typeof item !== "object") continue;
    const p = item as { host?: unknown; port?: unknown; name?: unknown };
    const host = typeof p.host === "string" ? p.host : "";
    const port = Number(p.port);
    if (!host || !Number.isInteger(port) || port < 1 || port > 65535) continue;
    const key = `${host}:${port}`;
    if (seen.has(key)) continue;
    seen.add(key);
    out.push({ host, port, name: typeof p.name === "string" && p.name ? p.name : "电脑" });
  }
  return out;
}

/**
 * Pair with the desktop at host:port using the one-time code and exchange vault
 * data. Returns the desktop's merged vault data; the caller merges it into the
 * local vault and saves.
 */
export async function syncWithPc(
  host: string,
  port: number,
  codeInput: string,
  localData: VaultData,
): Promise<VaultData> {
  const code = normalizeCode(codeInput);
  if (code.length !== 8) throw new Error("配对码应为 8 位（XXXX-XXXX）");
  const base = `http://${host}:${port}`;

  const noncePhone = randomBytes(16);
  const noncePhoneB64 = toB64(noncePhone);
  const hello = httpJson(`${base}/vaultbox-sync/hello`, "POST", {
    client: deviceName(),
    nonce: noncePhoneB64,
  });
  if (hello.status !== 200 || !hello.json || hello.json.ok !== true) {
    throw new Error(errorOf(hello.json, "电脑端拒绝配对，请确认电脑端已开启「手机同步」"));
  }
  const saltB64 = typeof hello.json.salt === "string" ? hello.json.salt : "";
  const noncePcB64 = typeof hello.json.noncePC === "string" ? hello.json.noncePC : "";
  const salt = fromB64(saltB64);
  const noncePc = fromB64(noncePcB64);
  if (salt.length !== 16 || noncePc.length !== 16) throw new Error("电脑端握手参数无效");
  const kdfRaw = (hello.json.kdf || {}) as { mCost?: unknown; tCost?: unknown; pCost?: unknown };
  const mCost = Number(kdfRaw.mCost) || 19456;
  const tCost = Number(kdfRaw.tCost) || 2;
  const pCost = Number(kdfRaw.pCost) || 1;
  if (mCost > 262144 || tCost > 10 || pCost > 8) throw new Error("电脑端握手参数无效");

  const authKey = (await argon2id({
    password: code,
    salt,
    parallelism: pCost,
    iterations: tCost,
    memorySize: mCost,
    hashLength: 32,
    outputType: "binary",
  })) as Uint8Array;
  const sessionKey = hkdfSha256(authKey, concatBytes(noncePhone, noncePc), SYNC_INFO, 32);

  const phoneProof = toHex(hmacSha256(authKey, utf8(`vaultbox-sync-phone:${noncePcB64}:${noncePhoneB64}`)));
  const payload = sealWithKey(sessionKey, utf8(JSON.stringify({ data: localData })), AAD_SYNC);

  const ex = httpJson(`${base}/vaultbox-sync/exchange`, "POST", { proof: phoneProof, payload });
  if (ex.status !== 200 || !ex.json || ex.json.ok !== true) {
    throw new Error(errorOf(ex.json, "同步失败，请重试"));
  }

  const expectedPc = toHex(hmacSha256(authKey, utf8(`vaultbox-sync-pc:${noncePhoneB64}:${noncePcB64}`)));
  const gotPc = typeof ex.json.proofPC === "string" ? ex.json.proofPC : "";
  if (gotPc.length !== expectedPc.length) throw new Error("电脑端身份校验失败，请重试");
  let diff = 0;
  for (let i = 0; i < expectedPc.length; i++) diff |= expectedPc.charCodeAt(i) ^ gotPc.charCodeAt(i);
  if (diff !== 0) throw new Error("电脑端身份校验失败（请核对配对码后重试）");

  const sealedRaw = ex.json.payload as { nonce?: string; ciphertext?: string } | undefined;
  if (!sealedRaw || typeof sealedRaw.nonce !== "string" || typeof sealedRaw.ciphertext !== "string") {
    throw new Error("电脑端返回的数据格式无效");
  }
  let raw: Uint8Array;
  try {
    raw = openWithKey(sessionKey, { nonce: sealedRaw.nonce, ciphertext: sealedRaw.ciphertext }, AAD_SYNC);
  } catch {
    throw new Error("同步数据解密失败，请重试");
  }
  let parsed: unknown;
  try {
    parsed = JSON.parse(fromUtf8(raw));
  } catch {
    throw new Error("电脑端返回的数据格式无效");
  }
  const data = parsed && typeof parsed === "object" ? (parsed as { data?: unknown }).data : null;
  if (!data || typeof data !== "object" || !Array.isArray((data as { items?: unknown }).items)) {
    throw new Error("电脑端返回的数据格式无效");
  }
  return data as VaultData;
}
