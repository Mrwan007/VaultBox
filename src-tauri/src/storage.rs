//! Vault file envelope and crash-safe file helpers.

use std::fs;
use std::path::{Path, PathBuf};

use serde::{Deserialize, Serialize};

use crate::crypto::{KdfParams, Sealed};

pub const VAULT_FORMAT: &str = "vaultbox-vault";
pub const VAULT_VERSION: u32 = 1;
pub const VAULT_FILE_NAME: &str = "vault.vbx";
pub const SAFETY_DIR_NAME: &str = "safety";

/// One key-wrap block: KDF parameters plus the sealed DEK.
#[derive(Clone, Debug, Serialize, Deserialize)]
pub struct KeyWrap {
    pub kdf: KdfParams,
    pub sealed: Sealed,
}

/// On-disk encrypted vault container. Everything secret lives inside
/// `payload` or wrapped `sealed` values; the rest is harmless metadata.
#[derive(Clone, Debug, Serialize, Deserialize)]
pub struct Envelope {
    pub format: String,
    pub version: u32,
    /// DEK wrapped by the master-password-derived KEK.
    pub pw: KeyWrap,
    /// DEK wrapped by the recovery-key-derived KEK.
    pub recovery: KeyWrap,
    /// Vault JSON encrypted with the DEK.
    pub payload: Sealed,
}

pub fn now_rfc3339() -> String {
    chrono::Local::now().to_rfc3339_opts(chrono::SecondsFormat::Secs, false)
}

/// Timestamp usable inside file names (local time, sortable).
pub fn file_timestamp() -> String {
    chrono::Local::now().format("%Y%m%d-%H%M%S").to_string()
}

/// Keep letters, digits, CJK, `-` and `_`; replace everything else with `_`.
pub fn sanitize_name_part(input: &str, max_chars: usize) -> String {
    let cleaned: String = input
        .trim()
        .chars()
        .map(|c| {
            if c.is_alphanumeric() || c == '-' || c == '_' || (c as u32) >= 0x2E80 {
                c
            } else {
                '_'
            }
        })
        .collect();
    let trimmed: String = cleaned.chars().take(max_chars).collect();
    let trimmed = trimmed.trim_matches('_').to_string();
    if trimmed.is_empty() {
        "vault".to_string()
    } else {
        trimmed
    }
}

pub fn vault_path(data_dir: &Path) -> PathBuf {
    data_dir.join(VAULT_FILE_NAME)
}

pub fn safety_dir(data_dir: &Path) -> PathBuf {
    data_dir.join(SAFETY_DIR_NAME)
}

/// Write bytes to `path` atomically: temp file in the same directory → fsync →
/// rename over the destination. A failed write never clobbers the old file.
pub fn write_atomic(path: &Path, bytes: &[u8]) -> Result<(), String> {
    let parent = path
        .parent()
        .ok_or_else(|| "目标路径无效".to_string())?;
    fs::create_dir_all(parent).map_err(|e| format!("创建目录失败: {e}"))?;
    let file_name = path
        .file_name()
        .and_then(|n| n.to_str())
        .unwrap_or("file");
    let tmp = parent.join(format!(".{file_name}.{}.tmp", uuid::Uuid::new_v4()));
    let write_result = (|| -> std::io::Result<()> {
        fs::write(&tmp, bytes)?;
        if let Ok(f) = fs::File::open(&tmp) {
            let _ = f.sync_all();
        }
        Ok(())
    })();
    if let Err(e) = write_result {
        let _ = fs::remove_file(&tmp);
        return Err(format!("写入临时文件失败: {e}"));
    }
    if let Err(e) = fs::rename(&tmp, path) {
        let _ = fs::remove_file(&tmp);
        return Err(format!("替换目标文件失败: {e}"));
    }
    Ok(())
}

pub fn parse_envelope_bytes(bytes: &[u8]) -> Result<Envelope, String> {
    let env: Envelope = serde_json::from_slice(bytes)
        .map_err(|_| "保险库文件格式无效或已损坏".to_string())?;
    if env.format != VAULT_FORMAT {
        return Err("不是有效的 VaultBox 保险库文件".to_string());
    }
    if env.version != VAULT_VERSION {
        return Err(format!("不支持的保险库版本: {}", env.version));
    }
    Ok(env)
}

pub fn read_envelope(path: &Path) -> Result<Envelope, String> {
    let bytes = fs::read(path).map_err(|e| format!("读取保险库失败: {e}"))?;
    parse_envelope_bytes(&bytes)
}

pub fn save_envelope_atomic(path: &Path, env: &Envelope) -> Result<(), String> {
    let bytes = serde_json::to_vec(env).map_err(|e| format!("序列化保险库失败: {e}"))?;
    write_atomic(path, &bytes)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn sanitize_keeps_cjk_and_replaces_bad_chars() {
        assert_eq!(sanitize_name_part("我的 游戏/账号", 30), "我的_游戏_账号");
        assert_eq!(sanitize_name_part("  ///  ", 30), "vault");
        assert_eq!(sanitize_name_part("abcdef", 3), "abc");
    }

    #[test]
    fn write_atomic_replaces_existing_file() {
        let dir = std::env::temp_dir().join(format!("vaultbox-test-{}", uuid::Uuid::new_v4()));
        let file = dir.join("nested").join("a.txt");
        write_atomic(&file, b"one").unwrap();
        write_atomic(&file, b"two").unwrap();
        assert_eq!(fs::read(&file).unwrap(), b"two");
        // no temp files left behind
        let leftovers: Vec<_> = fs::read_dir(file.parent().unwrap())
            .unwrap()
            .filter_map(|e| e.ok())
            .filter(|e| e.file_name().to_string_lossy().contains(".tmp"))
            .collect();
        assert!(leftovers.is_empty());
        let _ = fs::remove_dir_all(&dir);
    }
}
