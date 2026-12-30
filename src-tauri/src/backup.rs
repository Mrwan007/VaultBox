//! Encrypted, self-contained backup files (`.vaultbox`).
//!
//! File layout:
//!   magic "VBXBAK01" (8 bytes) | header_len (u32 LE) | header JSON | payload ciphertext
//!
//! The header carries clear-text manifest info (counts, timestamp, hash) plus
//! the password-wrapped and recovery-wrapped DEK blocks copied from the vault.
//! The payload is the complete vault JSON encrypted with the DEK. A backup can
//! therefore be verified and restored on a clean machine with either the
//! password valid at backup time or the recovery key — without any other file.

use std::fs;
use std::path::{Path, PathBuf};

use base64::{engine::general_purpose::STANDARD as B64, Engine};
use serde::{Deserialize, Serialize};
use serde_json::Value;
use sha2::{Digest, Sha256};
use zeroize::Zeroizing;

use crate::crypto::{self, Sealed, AAD_BACKUP_PAYLOAD};
use crate::storage::{self, sanitize_name_part, Envelope, KeyWrap};

pub const BACKUP_MAGIC: &[u8; 8] = b"VBXBAK01";
pub const BACKUP_FORMAT: &str = "vaultbox-backup";
pub const BACKUP_VERSION: u32 = 1;
const MAX_HEADER_LEN: usize = 1024 * 1024;
pub const BACKUP_PREFIX: &str = "VaultBox_";
pub const BACKUP_EXT: &str = "vaultbox";

#[derive(Clone, Debug, Serialize, Deserialize)]
pub struct BackupHeader {
    pub format: String,
    pub version: u32,
    pub created_at: String,
    pub app_version: String,
    pub vault_name: String,
    pub item_count: usize,
    pub category_count: usize,
    pub template_count: usize,
    /// SHA-256 (hex) of the decrypted payload plaintext, for integrity checks.
    pub plaintext_sha256: String,
    pub pw: KeyWrap,
    pub recovery: KeyWrap,
    pub payload_nonce: String,
}

#[derive(Clone, Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct BackupFileInfo {
    pub file: String,
    pub name: String,
    pub created_at: String,
    pub size: u64,
    pub item_count: usize,
    pub vault_name: String,
    pub app_version: String,
}

#[derive(Clone, Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct BackupSummary {
    pub file: String,
    pub name: String,
    pub created_at: String,
    pub size: u64,
    pub item_count: usize,
    pub verified: bool,
    pub plaintext_sha256: String,
}

fn sha256_hex(bytes: &[u8]) -> String {
    let mut hasher = Sha256::new();
    hasher.update(bytes);
    let digest = hasher.finalize();
    digest.iter().map(|b| format!("{b:02x}")).collect()
}

/// Build the backup header + ciphertext bytes from a vault envelope.
/// `plaintext` must be the exact serialized vault JSON (the same bytes stored,
/// encrypted, in the vault payload).
pub fn create_backup_bytes(
    envelope: &Envelope,
    dek: &[u8; crypto::DEK_LEN],
    plaintext: &[u8],
    created_at: &str,
) -> Result<(Vec<u8>, BackupHeader), String> {
    let data: Value =
        serde_json::from_slice(plaintext).map_err(|_| "保险库数据格式无效，无法备份".to_string())?;
    let vault_name = data
        .get("vaultName")
        .and_then(|v| v.as_str())
        .unwrap_or("vault")
        .to_string();
    let count = |key: &str| -> usize {
        data.get(key)
            .and_then(|v| v.as_array())
            .map(|a| a.len())
            .unwrap_or(0)
    };

    let sealed = crypto::seal_with_key(dek, plaintext, AAD_BACKUP_PAYLOAD)?;
    let payload_ct = B64
        .decode(&sealed.ciphertext)
        .map_err(|_| "备份密文编码失败".to_string())?;

    let header = BackupHeader {
        format: BACKUP_FORMAT.to_string(),
        version: BACKUP_VERSION,
        created_at: created_at.to_string(),
        app_version: env!("CARGO_PKG_VERSION").to_string(),
        vault_name,
        item_count: count("items"),
        category_count: count("categories"),
        template_count: count("templates"),
        plaintext_sha256: sha256_hex(plaintext),
        pw: envelope.pw.clone(),
        recovery: envelope.recovery.clone(),
        payload_nonce: sealed.nonce,
    };

    let header_json =
        serde_json::to_vec(&header).map_err(|e| format!("序列化备份头失败: {e}"))?;
    if header_json.len() > MAX_HEADER_LEN {
        return Err("备份头过大".to_string());
    }
    let mut bytes = Vec::with_capacity(12 + header_json.len() + payload_ct.len());
    bytes.extend_from_slice(BACKUP_MAGIC);
    bytes.extend_from_slice(&(header_json.len() as u32).to_le_bytes());
    bytes.extend_from_slice(&header_json);
    bytes.extend_from_slice(&payload_ct);
    Ok((bytes, header))
}

/// Parse file bytes into header + raw payload ciphertext.
pub fn parse_backup(bytes: &[u8]) -> Result<(BackupHeader, &[u8]), String> {
    if bytes.len() < 12 || &bytes[..8] != BACKUP_MAGIC {
        return Err("不是有效的 VaultBox 备份文件".to_string());
    }
    let header_len = u32::from_le_bytes([bytes[8], bytes[9], bytes[10], bytes[11]]) as usize;
    if header_len == 0 || header_len > MAX_HEADER_LEN || bytes.len() < 12 + header_len + 16 {
        return Err("备份文件已损坏或不完整".to_string());
    }
    let header: BackupHeader = serde_json::from_slice(&bytes[12..12 + header_len])
        .map_err(|_| "备份文件头无效".to_string())?;
    if header.format != BACKUP_FORMAT {
        return Err("不是有效的 VaultBox 备份文件".to_string());
    }
    if header.version != BACKUP_VERSION {
        return Err(format!("不支持的备份版本: {}", header.version));
    }
    let payload = &bytes[12 + header_len..];
    Ok((header, payload))
}

/// Decrypt + integrity-check a parsed backup. Returns the DEK and the vault
/// JSON plaintext. `mode` is `"password"` or `"recovery"`.
pub fn decrypt_backup(
    header: &BackupHeader,
    payload_ct: &[u8],
    secret: &str,
    mode: &str,
) -> Result<(Zeroizing<[u8; crypto::DEK_LEN]>, Vec<u8>), String> {
    let (wrap, secret_bytes, wrong_msg) = match mode {
        "password" => (
            &header.pw,
            Zeroizing::new(secret.as_bytes().to_vec()),
            "备份密码不正确，无法解密该备份",
        ),
        "recovery" => (
            &header.recovery,
            {
                let raw = crypto::parse_recovery_key(secret)?;
                Zeroizing::new(raw.to_vec())
            },
            "恢复密钥不正确，无法解密该备份",
        ),
        _ => return Err("不支持的解锁方式".to_string()),
    };

    let dek = crypto::unwrap_dek(&secret_bytes, &wrap.kdf, &wrap.sealed, crypto::AAD_DEK)
        .map_err(|_| wrong_msg.to_string())?;

    let sealed = Sealed {
        nonce: header.payload_nonce.clone(),
        ciphertext: B64.encode(payload_ct),
    };
    let plaintext = crypto::open_with_key(&dek, &sealed, AAD_BACKUP_PAYLOAD)
        .map_err(|_| "备份内容解密失败，文件可能已损坏或被篡改".to_string())?;

    if sha256_hex(&plaintext) != header.plaintext_sha256 {
        return Err("备份完整性校验失败，文件可能已损坏或被篡改".to_string());
    }
    let value: Value =
        serde_json::from_slice(&plaintext).map_err(|_| "备份内容格式无效".to_string())?;
    if !value.is_object() {
        return Err("备份内容格式无效".to_string());
    }
    Ok((dek, plaintext))
}

/// Verify a backup file with a password or recovery key. Returns header info,
/// the decrypted vault JSON and the DEK.
pub fn read_backup_with_secret(
    path: &Path,
    secret: &str,
    mode: &str,
) -> Result<(BackupHeader, Value, Zeroizing<[u8; crypto::DEK_LEN]>), String> {
    let bytes = fs::read(path).map_err(|e| format!("读取备份文件失败: {e}"))?;
    let (header, payload) = parse_backup(&bytes)?;
    let (dek, plaintext) = decrypt_backup(&header, payload, secret, mode)?;
    let value: Value =
        serde_json::from_slice(&plaintext).map_err(|_| "备份内容格式无效".to_string())?;
    Ok((header, value, dek))
}

/// Verify that `bytes` decrypts with the raw DEK and matches its manifest hash.
fn verify_bytes_with_dek(bytes: &[u8], dek: &[u8; crypto::DEK_LEN]) -> Result<(), String> {
    let (header, payload) = parse_backup(bytes)?;
    let sealed = Sealed {
        nonce: header.payload_nonce.clone(),
        ciphertext: B64.encode(payload),
    };
    let plaintext = crypto::open_with_key(dek, &sealed, AAD_BACKUP_PAYLOAD)
        .map_err(|_| "备份写入后校验失败（无法解密）".to_string())?;
    if sha256_hex(&plaintext) != header.plaintext_sha256 {
        return Err("备份写入后校验失败（哈希不一致）".to_string());
    }
    Ok(())
}

/// Remove old `VaultBox_*.vaultbox` files in `target_dir`, keeping the newest
/// `retention` files. `keep` (the just-written file name) is never deleted.
fn rotate_backups(target_dir: &Path, retention: usize, keep: &str) -> Result<(), String> {
    let keep_count = retention.max(1);
    let mut entries: Vec<(std::time::SystemTime, String, PathBuf)> = Vec::new();
    let rd = fs::read_dir(target_dir).map_err(|e| format!("读取备份目录失败: {e}"))?;
    for entry in rd.flatten() {
        let name = entry.file_name().to_string_lossy().to_string();
        if !(name.starts_with(BACKUP_PREFIX) && name.ends_with(".vaultbox")) {
            continue;
        }
        let modified = entry
            .metadata()
            .and_then(|m| m.modified())
            .unwrap_or(std::time::UNIX_EPOCH);
        entries.push((modified, name, entry.path()));
    }
    // Newest first.
    entries.sort_by(|a, b| b.0.cmp(&a.0).then_with(|| b.1.cmp(&a.1)));
    let mut kept = 0usize;
    for (_mtime, name, path) in entries {
        if name == keep {
            kept += 1;
            continue;
        }
        if kept < keep_count {
            kept += 1;
        } else if let Err(e) = fs::remove_file(&path) {
            return Err(format!("清理旧备份 {name} 失败: {e}"));
        }
    }
    Ok(())
}

/// Create a backup in `target_dir`, verify it by reading it back, and rotate
/// old backups. `ts` is a `YYYYMMDD-HHMMSS`-style timestamp for the file name.
#[allow(clippy::too_many_arguments)]
pub fn write_backup(
    target_dir: &Path,
    vault_name: &str,
    envelope: &Envelope,
    dek: &[u8; crypto::DEK_LEN],
    plaintext: &[u8],
    created_at: &str,
    ts: &str,
    retention: usize,
) -> Result<BackupSummary, String> {
    if target_dir.as_os_str().is_empty() {
        return Err("备份目标路径为空".to_string());
    }
    fs::create_dir_all(target_dir).map_err(|e| format!("无法创建备份目录: {e}"))?;
    if !target_dir.is_dir() {
        return Err("备份目标不是文件夹".to_string());
    }

    let safe_name = sanitize_name_part(vault_name, 30);
    let mut file_name = format!("{BACKUP_PREFIX}{safe_name}_{ts}.vaultbox");
    let mut counter = 2;
    while target_dir.join(&file_name).exists() {
        file_name = format!("{BACKUP_PREFIX}{safe_name}_{ts}-{counter}.vaultbox");
        counter += 1;
        if counter > 1000 {
            return Err("无法生成不重复的备份文件名".to_string());
        }
    }

    let (bytes, header) = create_backup_bytes(envelope, dek, plaintext, created_at)?;
    let path = target_dir.join(&file_name);
    storage::write_atomic(&path, &bytes)?;

    // Read back from disk and verify before reporting success.
    let read_back = fs::read(&path).map_err(|e| format!("备份写入后无法读回: {e}"))?;
    if let Err(e) = verify_bytes_with_dek(&read_back, dek) {
        let _ = fs::remove_file(&path);
        return Err(e);
    }
    let final_header = parse_backup(&read_back)
        .map(|(h, _)| h)
        .unwrap_or(header);

    rotate_backups(target_dir, retention, &file_name)?;

    Ok(BackupSummary {
        file: path.to_string_lossy().to_string(),
        name: file_name,
        created_at: final_header.created_at,
        size: read_back.len() as u64,
        item_count: final_header.item_count,
        verified: true,
        plaintext_sha256: final_header.plaintext_sha256,
    })
}

/// Export a backup to an exact file path chosen by the user. Unlike
/// `write_backup`, this does not rotate files in the destination folder.
pub fn write_export_backup(
    dest: &Path,
    envelope: &Envelope,
    dek: &[u8; crypto::DEK_LEN],
    plaintext: &[u8],
    created_at: &str,
) -> Result<BackupSummary, String> {
    if dest.as_os_str().is_empty() {
        return Err("导出路径为空".to_string());
    }
    if dest.is_dir() {
        return Err("导出路径是一个文件夹，请指定文件名".to_string());
    }
    let (bytes, header) = create_backup_bytes(envelope, dek, plaintext, created_at)?;
    storage::write_atomic(dest, &bytes)?;

    let read_back = fs::read(dest).map_err(|e| format!("备份写入后无法读回: {e}"))?;
    if let Err(e) = verify_bytes_with_dek(&read_back, dek) {
        let _ = fs::remove_file(dest);
        return Err(e);
    }
    let final_header = parse_backup(&read_back)
        .map(|(h, _)| h)
        .unwrap_or(header);
    let name = dest
        .file_name()
        .map(|n| n.to_string_lossy().to_string())
        .unwrap_or_else(|| "backup.vaultbox".to_string());

    Ok(BackupSummary {
        file: dest.to_string_lossy().to_string(),
        name,
        created_at: final_header.created_at,
        size: read_back.len() as u64,
        item_count: final_header.item_count,
        verified: true,
        plaintext_sha256: final_header.plaintext_sha256,
    })
}

/// List valid backup files in a directory, newest first. Missing directories
/// and unreadable/invalid files are silently skipped.
pub fn list_backups(target_dir: &Path) -> Vec<BackupFileInfo> {
    let mut result = Vec::new();
    let Ok(rd) = fs::read_dir(target_dir) else {
        return result;
    };
    for entry in rd.flatten() {
        let path = entry.path();
        if !path.is_file() {
            continue;
        }
        let name = entry.file_name().to_string_lossy().to_string();
        if !(name.starts_with(BACKUP_PREFIX) && name.ends_with(".vaultbox")) {
            continue;
        }
        let Ok(bytes) = fs::read(&path) else {
            continue;
        };
        let Ok((header, _payload)) = parse_backup(&bytes) else {
            continue;
        };
        result.push(BackupFileInfo {
            file: path.to_string_lossy().to_string(),
            name,
            created_at: header.created_at,
            size: bytes.len() as u64,
            item_count: header.item_count,
            vault_name: header.vault_name,
            app_version: header.app_version,
        });
    }
    result.sort_by(|a, b| b.created_at.cmp(&a.created_at).then_with(|| b.name.cmp(&a.name)));
    result
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::crypto::{self, KdfParams};
    use crate::storage::{Envelope, KeyWrap};

    fn fast_kdf() -> KdfParams {
        KdfParams::with_cost(64, 1, 1)
    }

    struct Fixture {
        envelope: Envelope,
        dek: Zeroizing<[u8; 32]>,
        plaintext: Vec<u8>,
        recovery: String,
    }

    fn fixture() -> Fixture {
        let dek = crypto::random_dek();
        let kdf_pw = fast_kdf();
        let kdf_rec = fast_kdf();
        let (recovery, recovery_raw) = crypto::generate_recovery_key();
        let envelope = Envelope {
            format: storage::VAULT_FORMAT.to_string(),
            version: storage::VAULT_VERSION,
            pw: KeyWrap {
                kdf: kdf_pw.clone(),
                sealed: crypto::wrap_dek(b"master-password-123", &kdf_pw, &dek, crypto::AAD_DEK).unwrap(),
            },
            recovery: KeyWrap {
                kdf: kdf_rec.clone(),
                sealed: crypto::wrap_dek(&*recovery_raw, &kdf_rec, &dek, crypto::AAD_DEK).unwrap(),
            },
            payload: crypto::seal_with_key(&dek, b"{}", crypto::AAD_PAYLOAD).unwrap(),
        };
        let data = serde_json::json!({
            "schemaVersion": 1,
            "vaultName": "测试保险库",
            "items": [{"id": "1", "title": "测试游戏账号"}, {"id": "2"}],
            "categories": [{"id": "c1"}],
            "templates": []
        });
        let plaintext = serde_json::to_vec(&data).unwrap();
        Fixture {
            envelope,
            dek,
            plaintext,
            recovery,
        }
    }

    fn temp_dir() -> PathBuf {
        std::env::temp_dir().join(format!("vaultbox-backup-test-{}", uuid::Uuid::new_v4()))
    }

    #[test]
    fn backup_roundtrip_with_password_and_recovery_key() {
        let fx = fixture();
        let dir = temp_dir();
        let summary = write_backup(
            &dir,
            "测试保险库",
            &fx.envelope,
            &fx.dek,
            &fx.plaintext,
            "2026-12-26T10:00:00+08:00",
            "20261226-100000",
            10,
        )
        .unwrap();
        assert!(summary.verified);
        assert_eq!(summary.item_count, 2);
        let path = PathBuf::from(&summary.file);
        assert!(summary.name.starts_with("VaultBox_测试保险库_"));

        // password at backup time
        let (header, value, _) = read_backup_with_secret(&path, "master-password-123", "password").unwrap();
        assert_eq!(header.vault_name, "测试保险库");
        assert_eq!(value["items"].as_array().unwrap().len(), 2);

        // recovery key (case-insensitive, no dashes)
        let messy = fx.recovery.to_lowercase().replace('-', " ");
        let (_, value2, _) = read_backup_with_secret(&path, &messy, "recovery").unwrap();
        assert_eq!(value2["items"].as_array().unwrap().len(), 2);

        // wrong secrets are rejected
        assert!(read_backup_with_secret(&path, "wrong-password", "password").is_err());
        assert!(read_backup_with_secret(&path, "AAAA-BBBB-CCCC-DDDD", "recovery").is_err());

        let listed = list_backups(&dir);
        assert_eq!(listed.len(), 1);
        assert_eq!(listed[0].item_count, 2);
        let _ = fs::remove_dir_all(&dir);
    }

    #[test]
    fn tampered_backup_is_rejected() {
        let fx = fixture();
        let (bytes, _) = create_backup_bytes(
            &fx.envelope,
            &fx.dek,
            &fx.plaintext,
            "2026-12-26T10:00:00+08:00",
        )
        .unwrap();

        let mut tampered = bytes.clone();
        let last = tampered.len() - 1;
        tampered[last] ^= 0x01;
        let (header, payload) = parse_backup(&tampered).unwrap();
        assert!(decrypt_backup(&header, payload, "master-password-123", "password").is_err());

        assert!(parse_backup(b"not a backup").is_err());
        // Truncated ciphertext parses structurally but must fail AEAD verification.
        let (header, short_payload) = parse_backup(&bytes[..bytes.len() - 5]).unwrap();
        assert!(
            decrypt_backup(&header, short_payload, "master-password-123", "password").is_err()
        );
        assert!(parse_backup(&bytes[..20]).is_err());
    }

    #[test]
    fn rotation_keeps_newest_backups_only() {
        let fx = fixture();
        let dir = temp_dir();
        for i in 1..=3 {
            write_backup(
                &dir,
                "测试保险库",
                &fx.envelope,
                &fx.dek,
                &fx.plaintext,
                "2026-12-26T10:00:00+08:00",
                &format!("20261226-10000{i}"),
                2,
            )
            .unwrap();
        }
        let mut names: Vec<String> = list_backups(&dir).into_iter().map(|b| b.name).collect();
        names.sort();
        assert_eq!(names.len(), 2);
        assert!(names[0].contains("100002"));
        assert!(names[1].contains("100003"));
        let _ = fs::remove_dir_all(&dir);
    }
}
