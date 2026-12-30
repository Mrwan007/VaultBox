// Portable crypto for the Android WebView backend.
// Wire-compatible with server/crypto.mjs and src-tauri/src/crypto.rs:
//   - Argon2id via hash-wasm (WASM bundled inline, works offline)
//   - XChaCha20-Poly1305 via @noble/ciphers
//   - Crockford Base32 recovery keys (52 chars, 13 groups of 4)

import { argon2id } from "hash-wasm";
import { xchacha20poly1305 } from "@noble/ciphers/chacha.js";
import { hkdf } from "@noble/hashes/hkdf.js";
import { hmac } from "@noble/hashes/hmac.js";
import { sha256 } from "@noble/hashes/sha2.js";

export interface KdfParams {
  algo: "argon2id";
  salt: string;
  m_cost: number;
  t_cost: number;
  p_cost: number;
}

export interface Sealed {
  nonce: string;
  ciphertext: string;
}

export interface KeyWrap {
  kdf: KdfParams;
  sealed: Sealed;
}

export interface Envelope {
  format: "vaultbox-vault";
  version: 1;
  pw: KeyWrap;
  recovery: KeyWrap;
  payload: Sealed;
}

const encoder = new TextEncoder();
const decoder = new TextDecoder();

export function utf8(s: string): Uint8Array {
  return encoder.encode(s);
}
export function fromUtf8(b: Uint8Array): string {
  return decoder.decode(b);
}

export const AAD_DEK = utf8("vaultbox:dek:v1");
export const AAD_PAYLOAD = utf8("vaultbox:payload:v1");
export const AAD_SYNC = utf8("vaultbox:lan-sync:v1");
export const SYNC_INFO = utf8("vaultbox-lan-sync-v1");

export const DEK_LEN = 32;
const KEY_LEN = 32;
const SALT_LEN = 16;
const NONCE_LEN = 24;

export const KDF_M_COST = 64 * 1024;
export const KDF_T_COST = 3;
export const KDF_P_COST = 1;

export function toB64(bytes: Uint8Array): string {
  const parts: string[] = [];
  for (let i = 0; i < bytes.length; i += 0x8000) {
    parts.push(String.fromCharCode(...bytes.subarray(i, i + 0x8000)));
  }
  return btoa(parts.join(""));
}

export function fromB64(text: string): Uint8Array {
  const bin = atob(text);
  const out = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
  return out;
}

export function randomBytes(n: number): Uint8Array {
  const out = new Uint8Array(n);
  crypto.getRandomValues(out);
  return out;
}

export function generateKdf(): KdfParams {
  return {
    algo: "argon2id",
    salt: toB64(randomBytes(SALT_LEN)),
    m_cost: KDF_M_COST,
    t_cost: KDF_T_COST,
    p_cost: KDF_P_COST,
  };
}

function validateKdf(kdf: KdfParams): void {
  if (!kdf || typeof kdf !== "object") throw new Error("密钥派生参数无效");
  if (kdf.algo !== "argon2id") throw new Error("不支持的密钥派生算法");
  if (!Number.isInteger(kdf.m_cost) || kdf.m_cost < 8 || kdf.m_cost > 1024 * 1024) {
    throw new Error("密钥派生内存参数无效");
  }
  if (!Number.isInteger(kdf.t_cost) || kdf.t_cost < 1 || kdf.t_cost > 20) {
    throw new Error("密钥派生迭代参数无效");
  }
  if (!Number.isInteger(kdf.p_cost) || kdf.p_cost < 1 || kdf.p_cost > 16) {
    throw new Error("密钥派生迭代参数无效");
  }
}

export async function deriveKek(secret: string | Uint8Array, kdf: KdfParams): Promise<Uint8Array> {
  validateKdf(kdf);
  const salt = fromB64(kdf.salt);
  if (salt.length < 8) throw new Error("盐值长度不足");
  const out = await argon2id({
    password: secret,
    salt,
    parallelism: kdf.p_cost,
    iterations: kdf.t_cost,
    memorySize: kdf.m_cost,
    hashLength: KEY_LEN,
    outputType: "binary",
  });
  return out as Uint8Array;
}

export function sealWithKey(key: Uint8Array, plaintext: Uint8Array, aad: Uint8Array): Sealed {
  if (key.length !== KEY_LEN) throw new Error("密钥长度无效");
  const nonce = randomBytes(NONCE_LEN);
  const cipher = xchacha20poly1305(key, nonce, aad);
  const ct = cipher.encrypt(plaintext);
  return { nonce: toB64(nonce), ciphertext: toB64(ct) };
}

export function openWithKey(key: Uint8Array, sealed: Sealed, aad: Uint8Array): Uint8Array {
  if (!sealed || typeof sealed.nonce !== "string" || typeof sealed.ciphertext !== "string") {
    throw new Error("密文格式无效");
  }
  const nonce = fromB64(sealed.nonce);
  if (nonce.length !== NONCE_LEN) throw new Error("随机数长度无效");
  const ct = fromB64(sealed.ciphertext);
  if (ct.length < 16) throw new Error("密文格式无效");
  try {
    return xchacha20poly1305(key, nonce, aad).decrypt(ct);
  } catch {
    throw new Error("解密失败（密钥错误或数据已损坏）");
  }
}

export async function wrapDek(
  secret: string | Uint8Array,
  kdf: KdfParams,
  dek: Uint8Array,
  aad: Uint8Array,
): Promise<Sealed> {
  const kek = await deriveKek(secret, kdf);
  try {
    return sealWithKey(kek, dek, aad);
  } finally {
    kek.fill(0);
  }
}

export async function unwrapDek(
  secret: string | Uint8Array,
  kdf: KdfParams,
  sealed: Sealed,
  aad: Uint8Array,
): Promise<Uint8Array> {
  const kek = await deriveKek(secret, kdf);
  try {
    const raw = openWithKey(kek, sealed, aad);
    if (raw.length !== DEK_LEN) throw new Error("密钥长度异常");
    return raw;
  } finally {
    kek.fill(0);
  }
}

// ---------------------------------------------------------------------------
// Recovery key (Crockford Base32, 256-bit entropy, grouped for readability)
// ---------------------------------------------------------------------------

const CROCKFORD = "0123456789ABCDEFGHJKMNPQRSTVWXYZ";

function encodeBase32(data: Uint8Array): string {
  let out = "";
  let buffer = 0;
  let bits = 0;
  for (const b of data) {
    buffer = ((buffer << 8) | b) >>> 0;
    bits += 8;
    while (bits >= 5) {
      bits -= 5;
      out += CROCKFORD[(buffer >>> bits) & 31];
    }
  }
  if (bits > 0) out += CROCKFORD[(buffer << (5 - bits)) & 31];
  return out;
}

export function generateRecoveryKey(): { display: string; raw: Uint8Array } {
  const raw = randomBytes(DEK_LEN);
  const encoded = encodeBase32(raw);
  const groups: string[] = [];
  for (let i = 0; i < encoded.length; i += 4) groups.push(encoded.slice(i, i + 4));
  return { display: groups.join("-"), raw };
}

export function parseRecoveryKey(input: string): Uint8Array {
  const cleaned = String(input ?? "")
    .replace(/[^0-9A-Za-z]/g, "")
    .toUpperCase();
  if (cleaned.length === 0) throw new Error("请输入恢复密钥");
  let acc = 0;
  let bits = 0;
  const out: number[] = [];
  for (const orig of cleaned) {
    let ch = orig;
    if (ch === "O") ch = "0";
    else if (ch === "I" || ch === "L") ch = "1";
    const value = CROCKFORD.indexOf(ch);
    if (value < 0) throw new Error("恢复密钥包含无效字符");
    acc = ((acc << 5) | value) >>> 0;
    bits += 5;
    if (bits >= 8) {
      bits -= 8;
      out.push((acc >>> bits) & 0xff);
    }
  }
  if (out.length !== DEK_LEN) throw new Error("恢复密钥长度不正确");
  return new Uint8Array(out);
}

// ---------------------------------------------------------------------------
// LAN sync helpers
// ---------------------------------------------------------------------------

export function hmacSha256(key: Uint8Array, data: Uint8Array): Uint8Array {
  return hmac(sha256, key, data);
}

export function hkdfSha256(ikm: Uint8Array, salt: Uint8Array, info: Uint8Array, len: number): Uint8Array {
  return hkdf(sha256, ikm, salt, info, len);
}

export function toHex(bytes: Uint8Array): string {
  let out = "";
  for (let i = 0; i < bytes.length; i++) out += bytes[i].toString(16).padStart(2, "0");
  return out;
}

export function concatBytes(...parts: Uint8Array[]): Uint8Array {
  const total = parts.reduce((n, p) => n + p.length, 0);
  const out = new Uint8Array(total);
  let off = 0;
  for (const p of parts) {
    out.set(p, off);
    off += p.length;
  }
  return out;
}
