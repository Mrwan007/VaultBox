// Cryptographic primitives for the local VaultBox backend.
//
// Wire-compatible with src-tauri/src/crypto.rs:
//   - Argon2id (RFC 9106) via Node's built-in crypto.argon2Sync (Node >= 24.7)
//   - XChaCha20-Poly1305 (draft-irtf-cfrg-xchacha): HChaCha20 subkey + RFC 8439
//     ChaCha20-Poly1305 through OpenSSL
//   - Crockford Base32 recovery keys (32 bytes -> 52 chars, grouped by 4)
//
// Same AAD constants, same KDF parameters, same JSON shapes. A vault or backup
// written by the Rust backend can be opened by this module and vice versa.

import nodeCrypto from "node:crypto";

export const AAD_DEK = Buffer.from("vaultbox:dek:v1", "utf8");
export const AAD_PAYLOAD = Buffer.from("vaultbox:payload:v1", "utf8");
export const AAD_BACKUP_PAYLOAD = Buffer.from("vaultbox:backup-payload:v1", "utf8");

export const DEK_LEN = 32;
const KEY_LEN = 32;
const SALT_LEN = 16;
const NONCE_LEN = 24;

export const KDF_M_COST = 64 * 1024; // 64 MiB
export const KDF_T_COST = 3;
export const KDF_P_COST = 1;

export class VaultError extends Error {}

// ---------------------------------------------------------------------------
// Random helpers
// ---------------------------------------------------------------------------

export function randomBytes(n) {
  return nodeCrypto.randomBytes(n);
}

export function randomDek() {
  return nodeCrypto.randomBytes(DEK_LEN);
}

// ---------------------------------------------------------------------------
// Argon2id key derivation
// ---------------------------------------------------------------------------

/** Fresh random salt with production Argon2id parameters. */
export function generateKdf() {
  return {
    algo: "argon2id",
    salt: nodeCrypto.randomBytes(SALT_LEN).toString("base64"),
    m_cost: KDF_M_COST,
    t_cost: KDF_T_COST,
    p_cost: KDF_P_COST,
  };
}

function validateKdf(kdf) {
  if (!kdf || typeof kdf !== "object") throw new VaultError("密钥派生参数无效");
  if (kdf.algo !== "argon2id") throw new VaultError("不支持的密钥派生算法");
  // Reject absurd parameters from a malformed/tampered vault header.
  if (!Number.isInteger(kdf.m_cost) || kdf.m_cost < 8 || kdf.m_cost > 1024 * 1024) {
    throw new VaultError("密钥派生内存参数无效");
  }
  if (!Number.isInteger(kdf.t_cost) || kdf.t_cost < 1 || kdf.t_cost > 20) {
    throw new VaultError("密钥派生迭代参数无效");
  }
  if (!Number.isInteger(kdf.p_cost) || kdf.p_cost < 1 || kdf.p_cost > 16) {
    throw new VaultError("密钥派生迭代参数无效");
  }
}

/** Derive a 256-bit KEK from a secret using Argon2id. */
export function deriveKek(secret, kdf) {
  validateKdf(kdf);
  const salt = Buffer.from(kdf.salt, "base64");
  if (salt.length < 8) throw new VaultError("盐值长度不足");
  if (typeof nodeCrypto.argon2Sync !== "function") {
    throw new VaultError("当前 Node.js 版本不支持 Argon2id（需要 Node.js 24.7 或更高版本）");
  }
  const out = nodeCrypto.argon2Sync("argon2id", {
    message: Buffer.isBuffer(secret) ? secret : Buffer.from(secret),
    nonce: salt,
    parallelism: kdf.p_cost,
    tagLength: KEY_LEN,
    memory: kdf.m_cost,
    passes: kdf.t_cost,
  });
  return Buffer.from(out);
}

// ---------------------------------------------------------------------------
// XChaCha20-Poly1305
// ---------------------------------------------------------------------------

function rotl32(v, n) {
  return ((v << n) | (v >>> (32 - n))) >>> 0;
}

function quarterRound(s, a, b, c, d) {
  s[a] = (s[a] + s[b]) >>> 0;
  s[d] = rotl32(s[d] ^ s[a], 16);
  s[c] = (s[c] + s[d]) >>> 0;
  s[b] = rotl32(s[b] ^ s[c], 12);
  s[a] = (s[a] + s[b]) >>> 0;
  s[d] = rotl32(s[d] ^ s[a], 8);
  s[c] = (s[c] + s[d]) >>> 0;
  s[b] = rotl32(s[b] ^ s[c], 7);
}

/**
 * HChaCha20(key, nonce[0..16]) -> 32-byte subkey.
 * Exported for the RFC test vector in server/selftest.mjs.
 */
export function hchacha20(key, nonce16) {
  if (key.length !== 32) throw new Error("HChaCha20 key must be 32 bytes");
  if (nonce16.length !== 16) throw new Error("HChaCha20 nonce must be 16 bytes");
  const state = new Uint32Array(16);
  state[0] = 0x61707865;
  state[1] = 0x3320646e;
  state[2] = 0x79622d32;
  state[3] = 0x6b206574;
  for (let i = 0; i < 8; i++) state[4 + i] = key.readUInt32LE(i * 4);
  for (let i = 0; i < 4; i++) state[12 + i] = nonce16.readUInt32LE(i * 4);
  for (let i = 0; i < 10; i++) {
    quarterRound(state, 0, 4, 8, 12);
    quarterRound(state, 1, 5, 9, 13);
    quarterRound(state, 2, 6, 10, 14);
    quarterRound(state, 3, 7, 11, 15);
    quarterRound(state, 0, 5, 10, 15);
    quarterRound(state, 1, 6, 11, 12);
    quarterRound(state, 2, 7, 8, 13);
    quarterRound(state, 3, 4, 9, 14);
  }
  const out = Buffer.alloc(32);
  for (let i = 0; i < 4; i++) out.writeUInt32LE(state[i] >>> 0, i * 4);
  for (let i = 0; i < 4; i++) out.writeUInt32LE(state[12 + i] >>> 0, 16 + i * 4);
  return out;
}

function xchachaSubkeyAndNonce(key, nonce) {
  if (key.length !== KEY_LEN) throw new VaultError("密钥长度无效");
  if (nonce.length !== NONCE_LEN) throw new VaultError("随机数长度无效");
  const subkey = hchacha20(key, nonce.subarray(0, 16));
  const n12 = Buffer.alloc(12);
  nonce.copy(n12, 4, 16, 24);
  return { subkey, n12 };
}

/** Encrypt with XChaCha20-Poly1305 using a fresh random nonce. */
export function sealWithKey(key, plaintext, aad) {
  const nonce = nodeCrypto.randomBytes(NONCE_LEN);
  const { subkey, n12 } = xchachaSubkeyAndNonce(key, nonce);
  const cipher = nodeCrypto.createCipheriv("chacha20-poly1305", subkey, n12, {
    authTagLength: 16,
  });
  cipher.setAAD(aad, { plaintextLength: plaintext.length });
  const ct = Buffer.concat([cipher.update(plaintext), cipher.final(), cipher.getAuthTag()]);
  return { nonce: nonce.toString("base64"), ciphertext: ct.toString("base64") };
}

/** Decrypt an XChaCha20-Poly1305 sealed value. Any tampering or wrong key fails. */
export function openWithKey(key, sealed, aad) {
  if (!sealed || typeof sealed.nonce !== "string" || typeof sealed.ciphertext !== "string") {
    throw new VaultError("密文格式无效");
  }
  const nonce = Buffer.from(sealed.nonce, "base64");
  if (nonce.length !== NONCE_LEN) throw new VaultError("随机数长度无效");
  const ct = Buffer.from(sealed.ciphertext, "base64");
  if (ct.length < 16) throw new VaultError("密文格式无效");
  const { subkey, n12 } = xchachaSubkeyAndNonce(key, nonce);
  const tag = ct.subarray(ct.length - 16);
  const body = ct.subarray(0, ct.length - 16);
  try {
    const decipher = nodeCrypto.createDecipheriv("chacha20-poly1305", subkey, n12, {
      authTagLength: 16,
    });
    decipher.setAAD(aad);
    decipher.setAuthTag(tag);
    return Buffer.concat([decipher.update(body), decipher.final()]);
  } catch {
    throw new VaultError("解密失败（密钥错误或数据已损坏）");
  }
}

export function wrapDek(secret, kdf, dek, aad) {
  const kek = deriveKek(secret, kdf);
  try {
    return sealWithKey(kek, dek, aad);
  } finally {
    kek.fill(0);
  }
}

export function unwrapDek(secret, kdf, sealed, aad) {
  const kek = deriveKek(secret, kdf);
  try {
    const raw = openWithKey(kek, sealed, aad);
    if (raw.length !== DEK_LEN) throw new VaultError("密钥长度异常");
    return raw;
  } finally {
    kek.fill(0);
  }
}

// ---------------------------------------------------------------------------
// Recovery key (Crockford Base32, 256-bit entropy, grouped for readability)
// ---------------------------------------------------------------------------

const CROCKFORD = "0123456789ABCDEFGHJKMNPQRSTVWXYZ";

function encodeBase32(data) {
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

/**
 * Returns `{ display, raw }`. The display key looks like `XXXX-XXXX-...`
 * (52 chars in 13 groups of 4).
 */
export function generateRecoveryKey() {
  const raw = nodeCrypto.randomBytes(DEK_LEN);
  const encoded = encodeBase32(raw);
  const groups = [];
  for (let i = 0; i < encoded.length; i += 4) groups.push(encoded.slice(i, i + 4));
  return { display: groups.join("-"), raw };
}

/**
 * Parse user-entered recovery keys. Tolerates spaces, dashes, lowercase and
 * the usual Crockford look-alike substitutions (O->0, I/L->1).
 * Mirrors `crypto::parse_recovery_key` in Rust (same error messages).
 */
export function parseRecoveryKey(input) {
  const cleaned = String(input ?? "")
    .replace(/[^0-9A-Za-z]/g, "")
    .toUpperCase();
  if (cleaned.length === 0) throw new VaultError("请输入恢复密钥");
  let acc = 0;
  let bits = 0;
  const out = [];
  for (const orig of cleaned) {
    let ch = orig;
    if (ch === "O") ch = "0";
    else if (ch === "I" || ch === "L") ch = "1";
    const value = CROCKFORD.indexOf(ch);
    if (value < 0) throw new VaultError("恢复密钥包含无效字符");
    acc = ((acc << 5) | value) >>> 0;
    bits += 5;
    if (bits >= 8) {
      bits -= 8;
      out.push((acc >>> bits) & 0xff);
    }
  }
  if (out.length !== DEK_LEN) throw new VaultError("恢复密钥长度不正确");
  return Buffer.from(out);
}
