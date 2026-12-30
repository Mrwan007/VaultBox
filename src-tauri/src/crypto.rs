//! Cryptographic primitives for VaultBox.
//!
//! Design:
//! - A random 256-bit DEK encrypts vault payloads (XChaCha20-Poly1305).
//! - The DEK is wrapped (encrypted) by a KEK derived from the master password
//!   via Argon2id, and independently wrapped by a KEK derived from the recovery
//!   key via Argon2id.
//! - Changing the master password only re-wraps the DEK.
//! - All secret material is held in `Zeroizing` buffers and wiped on drop.

use argon2::{Algorithm, Argon2, Params, Version};
use base64::{engine::general_purpose::STANDARD as B64, Engine};
use chacha20poly1305::{
    aead::{Aead, KeyInit, Payload},
    XChaCha20Poly1305, XNonce,
};
use rand::{rngs::OsRng, RngCore};
use serde::{Deserialize, Serialize};
use zeroize::Zeroizing;

pub const AAD_DEK: &[u8] = b"vaultbox:dek:v1";
pub const AAD_PAYLOAD: &[u8] = b"vaultbox:payload:v1";
pub const AAD_BACKUP_PAYLOAD: &[u8] = b"vaultbox:backup-payload:v1";

pub const DEK_LEN: usize = 32;
const KEY_LEN: usize = 32;
const SALT_LEN: usize = 16;
const NONCE_LEN: usize = 24;

/// Argon2id parameters used for freshly created vaults / backups.
pub const KDF_M_COST: u32 = 64 * 1024; // 64 MiB
pub const KDF_T_COST: u32 = 3;
pub const KDF_P_COST: u32 = 1;

#[derive(Clone, Debug, Serialize, Deserialize)]
pub struct KdfParams {
    pub algo: String,
    pub salt: String,
    pub m_cost: u32,
    pub t_cost: u32,
    pub p_cost: u32,
}

impl KdfParams {
    /// Fresh random salt with production Argon2id parameters.
    pub fn generate() -> Self {
        let mut salt = [0u8; SALT_LEN];
        OsRng.fill_bytes(&mut salt);
        Self {
            algo: "argon2id".to_string(),
            salt: B64.encode(salt),
            m_cost: KDF_M_COST,
            t_cost: KDF_T_COST,
            p_cost: KDF_P_COST,
        }
    }

    /// Build custom parameters (used by tests to keep Argon2id fast).
    pub fn with_cost(m_cost: u32, t_cost: u32, p_cost: u32) -> Self {
        let mut kdf = Self::generate();
        kdf.m_cost = m_cost;
        kdf.t_cost = t_cost;
        kdf.p_cost = p_cost;
        kdf
    }

    fn validate(&self) -> Result<(), String> {
        if self.algo != "argon2id" {
            return Err("不支持的密钥派生算法".to_string());
        }
        // Reject absurd parameters from a malformed/tampered vault header.
        if self.m_cost < 8 || self.m_cost > 1024 * 1024 {
            return Err("密钥派生内存参数无效".to_string());
        }
        if self.t_cost < 1 || self.t_cost > 20 || self.p_cost < 1 || self.p_cost > 16 {
            return Err("密钥派生迭代参数无效".to_string());
        }
        Ok(())
    }
}

#[derive(Clone, Debug, Serialize, Deserialize)]
pub struct Sealed {
    pub nonce: String,
    pub ciphertext: String,
}

pub fn random_bytes(n: usize) -> Vec<u8> {
    let mut buf = vec![0u8; n];
    OsRng.fill_bytes(&mut buf);
    buf
}

pub fn random_dek() -> Zeroizing<[u8; DEK_LEN]> {
    let mut key = Zeroizing::new([0u8; DEK_LEN]);
    OsRng.fill_bytes(&mut *key);
    key
}

/// Derive a 256-bit KEK from a secret using Argon2id.
pub fn derive_kek(secret: &[u8], kdf: &KdfParams) -> Result<Zeroizing<[u8; KEY_LEN]>, String> {
    kdf.validate()?;
    let salt = B64
        .decode(&kdf.salt)
        .map_err(|_| "盐值格式无效".to_string())?;
    if salt.len() < 8 {
        return Err("盐值长度不足".to_string());
    }
    let params = Params::new(kdf.m_cost, kdf.t_cost, kdf.p_cost, Some(KEY_LEN))
        .map_err(|e| format!("KDF 参数无效: {e}"))?;
    let argon = Argon2::new(Algorithm::Argon2id, Version::V0x13, params);
    let mut out = Zeroizing::new([0u8; KEY_LEN]);
    argon
        .hash_password_into(secret, &salt, &mut *out)
        .map_err(|e| format!("密钥派生失败: {e}"))?;
    Ok(out)
}

/// Encrypt with XChaCha20-Poly1305 using a fresh random nonce.
pub fn seal_with_key(key: &[u8; KEY_LEN], plaintext: &[u8], aad: &[u8]) -> Result<Sealed, String> {
    let cipher = XChaCha20Poly1305::new(key.into());
    let mut nonce = [0u8; NONCE_LEN];
    OsRng.fill_bytes(&mut nonce);
    let ciphertext = cipher
        .encrypt(
            XNonce::from_slice(&nonce),
            Payload {
                msg: plaintext,
                aad,
            },
        )
        .map_err(|_| "加密失败".to_string())?;
    Ok(Sealed {
        nonce: B64.encode(nonce),
        ciphertext: B64.encode(ciphertext),
    })
}

/// Decrypt an XChaCha20-Poly1305 sealed value. Any tampering or wrong key fails.
pub fn open_with_key(key: &[u8; KEY_LEN], sealed: &Sealed, aad: &[u8]) -> Result<Vec<u8>, String> {
    let nonce = B64
        .decode(&sealed.nonce)
        .map_err(|_| "随机数格式无效".to_string())?;
    if nonce.len() != NONCE_LEN {
        return Err("随机数长度无效".to_string());
    }
    let ciphertext = B64
        .decode(&sealed.ciphertext)
        .map_err(|_| "密文格式无效".to_string())?;
    let cipher = XChaCha20Poly1305::new(key.into());
    cipher
        .decrypt(
            XNonce::from_slice(&nonce),
            Payload {
                msg: &ciphertext,
                aad,
            },
        )
        .map_err(|_| "解密失败（密钥错误或数据已损坏）".to_string())
}

pub fn wrap_dek(
    secret: &[u8],
    kdf: &KdfParams,
    dek: &[u8; DEK_LEN],
    aad: &[u8],
) -> Result<Sealed, String> {
    let kek = derive_kek(secret, kdf)?;
    seal_with_key(&kek, dek, aad)
}

pub fn unwrap_dek(
    secret: &[u8],
    kdf: &KdfParams,
    sealed: &Sealed,
    aad: &[u8],
) -> Result<Zeroizing<[u8; DEK_LEN]>, String> {
    let kek = derive_kek(secret, kdf)?;
    let raw = open_with_key(&kek, sealed, aad)?;
    if raw.len() != DEK_LEN {
        return Err("密钥长度异常".to_string());
    }
    let mut out = Zeroizing::new([0u8; DEK_LEN]);
    out.copy_from_slice(&raw);
    Ok(out)
}

// ---------------------------------------------------------------------------
// Recovery key (Crockford Base32, 256-bit entropy, grouped for readability)
// ---------------------------------------------------------------------------

const CROCKFORD: &[u8; 32] = b"0123456789ABCDEFGHJKMNPQRSTVWXYZ";

/// Returns `(display_key, raw_key_bytes)`. The display key looks like
/// `XXXX-XXXX-...` (52 chars in 13 groups).
pub fn generate_recovery_key() -> (String, Zeroizing<[u8; DEK_LEN]>) {
    let mut raw = Zeroizing::new([0u8; DEK_LEN]);
    OsRng.fill_bytes(&mut *raw);
    let encoded = encode_base32(&*raw);
    let grouped = encoded
        .as_bytes()
        .chunks(4)
        .map(|c| std::str::from_utf8(c).unwrap_or(""))
        .collect::<Vec<_>>()
        .join("-");
    (grouped, raw)
}

fn encode_base32(data: &[u8]) -> String {
    let mut out = String::new();
    let mut buffer: u32 = 0;
    let mut bits: u32 = 0;
    for &b in data {
        buffer = (buffer << 8) | b as u32;
        bits += 8;
        while bits >= 5 {
            bits -= 5;
            out.push(CROCKFORD[((buffer >> bits) & 31) as usize] as char);
        }
    }
    if bits > 0 {
        out.push(CROCKFORD[((buffer << (5 - bits)) & 31) as usize] as char);
    }
    out
}

/// Parse user-entered recovery keys. Tolerates spaces, dashes, lowercase and
/// the usual Crockford look-alike substitutions (O→0, I/L→1).
pub fn parse_recovery_key(input: &str) -> Result<Zeroizing<[u8; DEK_LEN]>, String> {
    let cleaned: String = input
        .chars()
        .filter(|c| c.is_ascii_alphanumeric())
        .map(|c| c.to_ascii_uppercase())
        .collect();
    if cleaned.is_empty() {
        return Err("请输入恢复密钥".to_string());
    }
    let mut acc: u32 = 0;
    let mut bits: u32 = 0;
    let mut out: Vec<u8> = Vec::new();
    for ch in cleaned.chars() {
        let ch = match ch {
            'O' => '0',
            'I' | 'L' => '1',
            c => c,
        };
        let value = CROCKFORD
            .iter()
            .position(|&x| x as char == ch)
            .ok_or_else(|| "恢复密钥包含无效字符".to_string())? as u32;
        acc = (acc << 5) | value;
        bits += 5;
        if bits >= 8 {
            bits -= 8;
            out.push(((acc >> bits) & 0xFF) as u8);
        }
    }
    if out.len() != DEK_LEN {
        return Err("恢复密钥长度不正确".to_string());
    }
    let mut key = Zeroizing::new([0u8; DEK_LEN]);
    key.copy_from_slice(&out);
    Ok(key)
}

#[cfg(test)]
mod tests {
    use super::*;

    fn fast_kdf() -> KdfParams {
        KdfParams::with_cost(64, 1, 1)
    }

    #[test]
    fn seal_open_roundtrip() {
        let key = *random_dek();
        let sealed = seal_with_key(&key, b"hello vault", b"aad").unwrap();
        let opened = open_with_key(&key, &sealed, b"aad").unwrap();
        assert_eq!(opened, b"hello vault");
    }

    #[test]
    fn open_fails_with_wrong_key_or_tampering() {
        let key = *random_dek();
        let sealed = seal_with_key(&key, b"secret payload", AAD_PAYLOAD).unwrap();

        let other = *random_dek();
        assert!(open_with_key(&other, &sealed, AAD_PAYLOAD).is_err());
        assert!(open_with_key(&key, &sealed, b"other-aad").is_err());

        let mut tampered = sealed.clone();
        let mut ct = B64.decode(&tampered.ciphertext).unwrap();
        ct[0] ^= 0x01;
        tampered.ciphertext = B64.encode(ct);
        assert!(open_with_key(&key, &tampered, AAD_PAYLOAD).is_err());
    }

    #[test]
    fn wrap_unwrap_dek_roundtrip() {
        let kdf = fast_kdf();
        let dek = random_dek();
        let wrapped = wrap_dek(b"correct horse battery", &kdf, &dek, AAD_DEK).unwrap();
        let unwrapped = unwrap_dek(b"correct horse battery", &kdf, &wrapped, AAD_DEK).unwrap();
        assert_eq!(*unwrapped, *dek);
        assert!(unwrap_dek(b"wrong password", &kdf, &wrapped, AAD_DEK).is_err());
    }

    #[test]
    fn recovery_key_roundtrip_and_normalisation() {
        let (display, raw) = generate_recovery_key();
        assert_eq!(raw.len(), 32);
        let parsed = parse_recovery_key(&display).unwrap();
        assert_eq!(*parsed, *raw);

        // lowercase + no dashes + look-alike substitutions
        let messy = display
            .to_lowercase()
            .replace('-', " ")
            .replace('0', "o");
        let parsed2 = parse_recovery_key(&messy).unwrap();
        assert_eq!(*parsed2, *raw);

        assert!(parse_recovery_key("too-short").is_err());
        assert!(parse_recovery_key("").is_err());
    }
}
