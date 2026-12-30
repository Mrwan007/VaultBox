//! VaultBox backend: Tauri commands for a local, offline, single-user
//! encrypted vault. No command performs internet I/O. The only network code is
//! the opt-in `lansync` module (same Wi-Fi direct sync with the user's phone),
//! which only runs while the user explicitly starts "手机同步" in Settings and
//! stops on lock/stop.

pub mod autofill;
mod autostart;
mod backup;
mod crypto;
mod defaults;
pub mod desktop;
mod lansync;
mod storage;

use std::fs;
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Arc, Mutex, OnceLock};
use std::time::Duration;

use serde::Serialize;
use serde_json::{json, Value};
use tauri::menu::{Menu, MenuItem, PredefinedMenuItem};
use tauri::tray::{MouseButton, MouseButtonState, TrayIconBuilder, TrayIconEvent};
use tauri::{Emitter, Manager, State};
use zeroize::{Zeroize, Zeroizing};

use crate::backup as bak;
use crate::crypto::{AAD_DEK, AAD_PAYLOAD};
use crate::storage::Envelope;

const MIN_PASSWORD_LEN: usize = 10;
const MAX_TEXT_FILE_BYTES: u64 = 32 * 1024 * 1024;

// ---------------------------------------------------------------------------
// Session state
// ---------------------------------------------------------------------------

#[derive(Clone, Copy, PartialEq, Eq, Debug)]
pub(crate) enum UnlockVia {
    Password,
    Recovery,
}

impl UnlockVia {
    fn from_mode(mode: &str) -> Result<Self, String> {
        match mode {
            "password" => Ok(Self::Password),
            "recovery" => Ok(Self::Recovery),
            _ => Err("不支持的解锁方式".to_string()),
        }
    }

    fn as_str(self) -> &'static str {
        match self {
            Self::Password => "password",
            Self::Recovery => "recovery",
        }
    }
}

pub(crate) struct Session {
    pub(crate) dek: Zeroizing<[u8; 32]>,
    pub(crate) via: UnlockVia,
}

pub(crate) struct Inner {
    pub(crate) session: Option<Session>,
}

pub struct AppState {
    inner: Arc<Mutex<Inner>>,
    data_dir: PathBuf,
    vault_path: PathBuf,
    sync: Arc<lansync::LanSync>,
    autofill: Arc<autofill::AutofillBridge>,
}

impl AppState {
    fn new(data_dir: PathBuf) -> Self {
        let vault_path = storage::vault_path(&data_dir);
        let inner = Arc::new(Mutex::new(Inner { session: None }));
        let sync = Arc::new(lansync::LanSync::new(inner.clone(), vault_path.clone()));
        let autofill = Arc::new(autofill::AutofillBridge::new(
            inner.clone(),
            data_dir.clone(),
            vault_path.clone(),
        ));
        Self {
            inner,
            data_dir,
            vault_path,
            sync,
            autofill,
        }
    }

    fn lock_inner(&self) -> Result<std::sync::MutexGuard<'_, Inner>, String> {
        self.inner
            .lock()
            .map_err(|_| "内部状态异常，请重启应用".to_string())
    }

    fn session_dek(&self) -> Result<Zeroizing<[u8; 32]>, String> {
        let inner = self.lock_inner()?;
        inner
            .session
            .as_ref()
            .map(|s| s.dek.clone())
            .ok_or_else(|| "保险库已锁定，请先解锁".to_string())
    }
}

// ---------------------------------------------------------------------------
// Response types (camelCase for the frontend)
// ---------------------------------------------------------------------------

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
struct CreateResult {
    recovery_key: String,
    data: Value,
    data_dir: String,
    vault_path: String,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
struct SessionData {
    exists: bool,
    unlocked: bool,
    via: Option<String>,
    data: Option<Value>,
    data_dir: String,
    vault_path: String,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
struct SaveResult {
    saved_at: String,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
struct ChangeResult {
    recovery_key: Option<String>,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
struct BackupVerifyResult {
    ok: bool,
    created_at: String,
    vault_name: String,
    item_count: usize,
    category_count: usize,
    template_count: usize,
    app_version: String,
    message: String,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
struct BackupDataResult {
    manifest: BackupVerifyResult,
    data: Value,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
struct RestoreResult {
    manifest: BackupVerifyResult,
    data: Value,
    via: String,
    safety_backup: Option<String>,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
struct FileInfo {
    path: String,
    name: String,
}

fn manifest_of(header: &bak::BackupHeader, message: &str) -> BackupVerifyResult {
    BackupVerifyResult {
        ok: true,
        created_at: header.created_at.clone(),
        vault_name: header.vault_name.clone(),
        item_count: header.item_count,
        category_count: header.category_count,
        template_count: header.template_count,
        app_version: header.app_version.clone(),
        message: message.to_string(),
    }
}

// ---------------------------------------------------------------------------
// Internal helpers
// ---------------------------------------------------------------------------

fn validate_password(password: &str, label: &str) -> Result<(), String> {
    let len = password.chars().count();
    if len < MIN_PASSWORD_LEN {
        return Err(format!("{label}至少需要 {MIN_PASSWORD_LEN} 个字符"));
    }
    if len > 1024 {
        return Err(format!("{label}过长"));
    }
    Ok(())
}

fn unwrap_for_mode(env: &Envelope, secret: &str, via: UnlockVia) -> Result<Zeroizing<[u8; 32]>, String> {
    match via {
        UnlockVia::Password => {
            crypto::unwrap_dek(secret.as_bytes(), &env.pw.kdf, &env.pw.sealed, AAD_DEK)
                .map_err(|_| "主密码错误，请重试".to_string())
        }
        UnlockVia::Recovery => {
            let raw = crypto::parse_recovery_key(secret)?;
            crypto::unwrap_dek(&*raw, &env.recovery.kdf, &env.recovery.sealed, AAD_DEK)
                .map_err(|_| "恢复密钥不正确，请重试".to_string())
        }
    }
}

fn decrypt_payload(env: &Envelope, dek: &[u8; 32]) -> Result<Value, String> {
    let raw = crypto::open_with_key(dek, &env.payload, AAD_PAYLOAD)
        .map_err(|_| "保险库数据解密失败，文件可能已损坏".to_string())?;
    serde_json::from_slice(&raw).map_err(|_| "保险库内容格式无效".to_string())
}

// ---------------------------------------------------------------------------
// Vault lifecycle commands
// ---------------------------------------------------------------------------

#[tauri::command]
fn vault_status(state: State<'_, AppState>) -> Result<Value, String> {
    let inner = state.lock_inner()?;
    Ok(json!({
        "exists": state.vault_path.exists(),
        "unlocked": inner.session.is_some(),
        "dataDir": state.data_dir.to_string_lossy(),
        "vaultPath": state.vault_path.to_string_lossy(),
    }))
}

#[tauri::command]
fn session_status(state: State<'_, AppState>) -> Result<SessionData, String> {
    let exists = state.vault_path.exists();
    let (unlocked, via) = {
        let inner = state.lock_inner()?;
        let unlocked = inner.session.is_some();
        let via = inner.session.as_ref().map(|s| s.via.as_str().to_string());
        (unlocked, via)
    };

    let mut data: Option<Value> = None;
    let mut report_unlocked = false;
    if unlocked && exists {
        let result = (|| -> Result<Value, String> {
            let env = storage::read_envelope(&state.vault_path)?;
            let dek = state.session_dek()?;
            decrypt_payload(&env, &dek)
        })();
        match result {
            Ok(value) => {
                data = Some(value);
                report_unlocked = true;
            }
            Err(_) => {
                // Corrupted/missing vault: drop the session rather than pretending to be unlocked.
                state.lock_inner()?.session = None;
                state.autofill.on_locked();
            }
        }
    }

    Ok(SessionData {
        exists,
        unlocked: report_unlocked,
        via: if report_unlocked { via } else { None },
        data,
        data_dir: state.data_dir.to_string_lossy().to_string(),
        vault_path: state.vault_path.to_string_lossy().to_string(),
    })
}

#[tauri::command]
fn create_vault(
    state: State<'_, AppState>,
    name: Option<String>,
    password: String,
) -> Result<CreateResult, String> {
    let mut inner = state.lock_inner()?;
    if state.vault_path.exists() {
        return Err("保险库已存在，请直接解锁".to_string());
    }
    validate_password(&password, "主密码")?;

    let vault_name = name
        .unwrap_or_default()
        .trim()
        .chars()
        .take(40)
        .collect::<String>();
    let vault_name = if vault_name.is_empty() {
        "我的保险库".to_string()
    } else {
        vault_name
    };

    let kdf_pw = crypto::KdfParams::generate();
    let kdf_rec = crypto::KdfParams::generate();
    let dek = crypto::random_dek();
    let (recovery_key, recovery_raw) = crypto::generate_recovery_key();

    let pw_sealed = crypto::wrap_dek(password.as_bytes(), &kdf_pw, &dek, AAD_DEK)?;
    let rec_sealed = crypto::wrap_dek(&*recovery_raw, &kdf_rec, &dek, AAD_DEK)?;

    let data = defaults::empty_vault_data(&vault_name, &storage::now_rfc3339());
    let plaintext = serde_json::to_vec(&data).map_err(|e| format!("序列化失败: {e}"))?;
    let payload = crypto::seal_with_key(&dek, &plaintext, AAD_PAYLOAD)?;

    let envelope = Envelope {
        format: storage::VAULT_FORMAT.to_string(),
        version: storage::VAULT_VERSION,
        pw: storage::KeyWrap {
            kdf: kdf_pw,
            sealed: pw_sealed,
        },
        recovery: storage::KeyWrap {
            kdf: kdf_rec,
            sealed: rec_sealed,
        },
        payload,
    };

    fs::create_dir_all(&state.data_dir).map_err(|e| format!("创建数据目录失败: {e}"))?;
    storage::save_envelope_atomic(&state.vault_path, &envelope)?;

    inner.session = Some(Session {
        dek,
        via: UnlockVia::Password,
    });

    Ok(CreateResult {
        recovery_key,
        data,
        data_dir: state.data_dir.to_string_lossy().to_string(),
        vault_path: state.vault_path.to_string_lossy().to_string(),
    })
}

#[tauri::command]
fn unlock_vault(
    state: State<'_, AppState>,
    secret: String,
    mode: String,
) -> Result<Value, String> {
    let via = UnlockVia::from_mode(&mode)?;
    if !state.vault_path.exists() {
        return Err("尚未创建保险库".to_string());
    }
    let env = storage::read_envelope(&state.vault_path)?;
    let dek = unwrap_for_mode(&env, &secret, via)?;
    let data = decrypt_payload(&env, &dek)?;
    let mut inner = state.lock_inner()?;
    inner.session = Some(Session { dek, via });
    Ok(data)
}

#[tauri::command]
fn lock_vault(state: State<'_, AppState>) -> Result<(), String> {
    state.sync.stop();
    {
        let mut inner = state.lock_inner()?;
        inner.session = None;
    }
    state.autofill.on_locked();
    Ok(())
}

#[tauri::command]
fn lan_sync_start(state: State<'_, AppState>) -> Result<Value, String> {
    state.sync.start()
}

#[tauri::command]
fn lan_sync_status(state: State<'_, AppState>, since: Option<u64>) -> Value {
    state.sync.status(since.unwrap_or(0))
}

#[tauri::command]
fn lan_sync_stop(state: State<'_, AppState>) -> Value {
    state.sync.stop();
    Value::Null
}

#[tauri::command]
fn save_vault(
    state: State<'_, AppState>,
    mut data: Value,
    autofill_since: Option<u64>,
) -> Result<SaveResult, String> {
    if !data.is_object() {
        return Err("保险库数据格式无效".to_string());
    }
    // Hold the session lock across read → seal → write so a concurrent
    // autofill bridge save can never interleave with a frontend save.
    let inner = state.lock_inner()?;
    let dek = inner
        .session
        .as_ref()
        .map(|s| s.dek.clone())
        .ok_or_else(|| "保险库已锁定，请先解锁".to_string())?;
    // Fold in bridge-side item changes (password updates / undo) that this
    // frontend has not observed yet, so a whole-vault save or a poll merge
    // from a slightly stale editor buffer can never clobber them.
    state.autofill.merge_snapshot_into(&mut data, autofill_since);
    let saved_at = storage::now_rfc3339();

    {
        let obj = data.as_object_mut().ok_or_else(|| "保险库数据格式无效".to_string())?;
        let meta = obj
            .entry("meta".to_string())
            .or_insert_with(|| json!({}));
        if !meta.is_object() {
            *meta = json!({});
        }
        if let Some(meta_obj) = meta.as_object_mut() {
            meta_obj.insert("updatedAt".to_string(), json!(saved_at));
            meta_obj
                .entry("createdAt".to_string())
                .or_insert_with(|| json!(saved_at));
            meta_obj.insert(
                "appVersion".to_string(),
                json!(env!("CARGO_PKG_VERSION")),
            );
        }
    }

    let plaintext = serde_json::to_vec(&data).map_err(|e| format!("序列化失败: {e}"))?;
    let mut env = storage::read_envelope(&state.vault_path)?;
    env.payload = crypto::seal_with_key(&dek, &plaintext, AAD_PAYLOAD)?;
    storage::save_envelope_atomic(&state.vault_path, &env)?;
    drop(inner);
    Ok(SaveResult { saved_at })
}

#[tauri::command]
fn change_password(
    state: State<'_, AppState>,
    old: Option<String>,
    new: String,
    regen: bool,
) -> Result<ChangeResult, String> {
    validate_password(&new, "新主密码")?;
    let (dek, via) = {
        let inner = state.lock_inner()?;
        let session = inner
            .session
            .as_ref()
            .ok_or_else(|| "保险库已锁定，请先解锁".to_string())?;
        (session.dek.clone(), session.via)
    };

    let mut env = storage::read_envelope(&state.vault_path)?;

    if via == UnlockVia::Password {
        let old = old.unwrap_or_default();
        if old.is_empty() {
            return Err("请输入当前主密码".to_string());
        }
        let check = crypto::unwrap_dek(old.as_bytes(), &env.pw.kdf, &env.pw.sealed, AAD_DEK)
            .map_err(|_| "当前主密码不正确".to_string())?;
        if *check != *dek {
            return Err("当前主密码不正确".to_string());
        }
    }

    let kdf_pw = crypto::KdfParams::generate();
    env.pw = storage::KeyWrap {
        sealed: crypto::wrap_dek(new.as_bytes(), &kdf_pw, &dek, AAD_DEK)?,
        kdf: kdf_pw,
    };

    let recovery_key = if regen {
        let kdf_rec = crypto::KdfParams::generate();
        let (display, raw) = crypto::generate_recovery_key();
        env.recovery = storage::KeyWrap {
            sealed: crypto::wrap_dek(&*raw, &kdf_rec, &dek, AAD_DEK)?,
            kdf: kdf_rec,
        };
        Some(display)
    } else {
        None
    };

    storage::save_envelope_atomic(&state.vault_path, &env)?;

    let mut inner = state.lock_inner()?;
    if let Some(session) = inner.session.as_mut() {
        session.via = UnlockVia::Password;
    }
    Ok(ChangeResult { recovery_key })
}

#[tauri::command]
fn verify_secret(state: State<'_, AppState>, secret: String, mode: String) -> Result<bool, String> {
    let via = UnlockVia::from_mode(&mode)?;
    if !state.vault_path.exists() {
        return Ok(false);
    }
    let env = storage::read_envelope(&state.vault_path)?;
    Ok(unwrap_for_mode(&env, &secret, via).is_ok())
}

// ---------------------------------------------------------------------------
// Local backup commands
// ---------------------------------------------------------------------------

#[tauri::command]
fn run_backup(
    state: State<'_, AppState>,
    target: String,
    retention: usize,
) -> Result<bak::BackupSummary, String> {
    if target.trim().is_empty() {
        return Err("请先配置备份文件夹".to_string());
    }
    let dek = state.session_dek()?;
    let env = storage::read_envelope(&state.vault_path)?;
    let plaintext = crypto::open_with_key(&dek, &env.payload, AAD_PAYLOAD)
        .map_err(|_| "读取当前保险库数据失败".to_string())?;
    let data: Value =
        serde_json::from_slice(&plaintext).map_err(|_| "保险库数据格式无效".to_string())?;
    let vault_name = data
        .get("vaultName")
        .and_then(|v| v.as_str())
        .unwrap_or("vault")
        .to_string();
    let created_at = storage::now_rfc3339();
    let ts = storage::file_timestamp();
    let target_dir = PathBuf::from(target);
    bak::write_backup(
        &target_dir,
        &vault_name,
        &env,
        &dek,
        &plaintext,
        &created_at,
        &ts,
        retention.clamp(1, 100),
    )
}

#[tauri::command]
fn export_backup(state: State<'_, AppState>, file: String) -> Result<bak::BackupSummary, String> {
    let dest = file.trim();
    if dest.is_empty() {
        return Err("导出路径为空".to_string());
    }
    let dek = state.session_dek()?;
    let env = storage::read_envelope(&state.vault_path)?;
    let plaintext = crypto::open_with_key(&dek, &env.payload, AAD_PAYLOAD)
        .map_err(|_| "读取当前保险库数据失败".to_string())?;
    let created_at = storage::now_rfc3339();
    bak::write_export_backup(Path::new(dest), &env, &dek, &plaintext, &created_at)
}

#[tauri::command]
fn list_backups(target: String) -> Vec<bak::BackupFileInfo> {
    if target.trim().is_empty() {
        return Vec::new();
    }
    bak::list_backups(Path::new(&target))
}

#[tauri::command]
fn verify_backup(file: String, secret: String, mode: String) -> Result<BackupVerifyResult, String> {
    let via = UnlockVia::from_mode(&mode)?;
    let (header, _data, _dek) =
        bak::read_backup_with_secret(Path::new(&file), &secret, via.as_str())?;
    Ok(manifest_of(&header, "备份校验通过：可解密且内容完整"))
}

#[tauri::command]
fn read_backup(file: String, secret: String, mode: String) -> Result<BackupDataResult, String> {
    let via = UnlockVia::from_mode(&mode)?;
    let (header, data, _dek) =
        bak::read_backup_with_secret(Path::new(&file), &secret, via.as_str())?;
    Ok(BackupDataResult {
        manifest: manifest_of(&header, "备份读取成功"),
        data,
    })
}

#[tauri::command]
fn restore_backup(
    state: State<'_, AppState>,
    file: String,
    secret: String,
    mode: String,
) -> Result<RestoreResult, String> {
    let via = UnlockVia::from_mode(&mode)?;
    let (header, data, dek) =
        bak::read_backup_with_secret(Path::new(&file), &secret, via.as_str())?;
    state.sync.stop();

    // Protect the current vault before overwriting it (raw copy is enough: it
    // stays fully encrypted and can be opened by renaming it back to vault.vbx).
    let mut safety_backup: Option<String> = None;
    if state.vault_path.exists() {
        let dir = storage::safety_dir(&state.data_dir);
        fs::create_dir_all(&dir).map_err(|e| format!("创建恢复前保护备份目录失败: {e}"))?;
        let mut safety_name = format!("pre-restore-{}.vbx", storage::file_timestamp());
        let mut n = 2;
        while dir.join(&safety_name).exists() {
            safety_name = format!("pre-restore-{}-{}.vbx", storage::file_timestamp(), n);
            n += 1;
        }
        let safety_path = dir.join(&safety_name);
        fs::copy(&state.vault_path, &safety_path)
            .map_err(|e| format!("写入恢复前保护备份失败: {e}"))?;
        safety_backup = Some(safety_path.to_string_lossy().to_string());
    }

    let plaintext = serde_json::to_vec(&data).map_err(|e| format!("序列化恢复数据失败: {e}"))?;
    let payload = crypto::seal_with_key(&dek, &plaintext, AAD_PAYLOAD)?;
    let envelope = Envelope {
        format: storage::VAULT_FORMAT.to_string(),
        version: storage::VAULT_VERSION,
        pw: header.pw.clone(),
        recovery: header.recovery.clone(),
        payload,
    };
    storage::save_envelope_atomic(&state.vault_path, &envelope)?;

    {
        let mut inner = state.lock_inner()?;
        inner.session = Some(Session { dek, via });
    }
    // The restored vault is a different document: drop any autofill snapshot
    // or undo records that referred to the pre-restore content.
    state.autofill.on_locked();

    Ok(RestoreResult {
        manifest: manifest_of(&header, "备份已恢复到本机保险库"),
        data,
        via: via.as_str().to_string(),
        safety_backup,
    })
}

// ---------------------------------------------------------------------------
// Local file / clipboard / dialog helpers
// ---------------------------------------------------------------------------

#[tauri::command]
fn default_backup_dir(app: tauri::AppHandle, state: State<'_, AppState>) -> String {
    let base = app
        .path()
        .document_dir()
        .unwrap_or_else(|_| state.data_dir.clone());
    base.join("VaultBoxBackups").to_string_lossy().to_string()
}

#[tauri::command]
fn pick_folder(title: Option<String>) -> Option<String> {
    let mut dialog = rfd::FileDialog::new();
    if let Some(t) = title {
        dialog = dialog.set_title(t);
    }
    dialog
        .pick_folder()
        .map(|p| p.to_string_lossy().to_string())
}

fn apply_kind(dialog: rfd::FileDialog, kind: Option<&str>) -> rfd::FileDialog {
    match kind.unwrap_or("") {
        "backup" => dialog.add_filter("VaultBox 备份", &["vaultbox"]),
        "csv" => dialog.add_filter("CSV 文件", &["csv"]),
        "json" => dialog.add_filter("JSON 文件", &["json"]),
        "text" => dialog.add_filter("文本文件", &["txt", "csv", "json", "md"]),
        _ => dialog,
    }
}

#[tauri::command]
fn pick_file(app: tauri::AppHandle, title: Option<String>, kind: Option<String>) -> Option<FileInfo> {
    let mut dialog = rfd::FileDialog::new();
    if let Some(t) = title {
        dialog = dialog.set_title(t);
    }
    if let Ok(dir) = app.path().document_dir() {
        dialog = dialog.set_directory(dir);
    }
    dialog = apply_kind(dialog, kind.as_deref());
    dialog.pick_file().map(|p| FileInfo {
        name: p
            .file_name()
            .map(|n| n.to_string_lossy().to_string())
            .unwrap_or_default(),
        path: p.to_string_lossy().to_string(),
    })
}

#[tauri::command]
fn pick_save(
    app: tauri::AppHandle,
    title: Option<String>,
    name: String,
    kind: Option<String>,
) -> Option<String> {
    let mut dialog = rfd::FileDialog::new();
    if let Some(t) = title {
        dialog = dialog.set_title(t);
    }
    if let Ok(dir) = app.path().document_dir() {
        dialog = dialog.set_directory(dir);
    }
    dialog = dialog.set_file_name(name);
    dialog = apply_kind(dialog, kind.as_deref());
    dialog
        .save_file()
        .map(|p| p.to_string_lossy().to_string())
}

#[tauri::command]
fn read_text_file(file: String) -> Result<String, String> {
    let path = Path::new(&file);
    let meta = fs::metadata(path).map_err(|e| format!("读取文件失败: {e}"))?;
    if !meta.is_file() {
        return Err("所选路径不是文件".to_string());
    }
    if meta.len() > MAX_TEXT_FILE_BYTES {
        return Err("文件过大（上限 32 MB）".to_string());
    }
    let content = fs::read_to_string(path).map_err(|_| "文件不是有效的 UTF-8 文本".to_string())?;
    Ok(content.strip_prefix('\u{feff}').unwrap_or(&content).to_string())
}

#[tauri::command]
fn write_text_file(file: String, content: String) -> Result<String, String> {
    let path = Path::new(&file);
    storage::write_atomic(path, content.as_bytes())?;
    Ok(file)
}

/// Copy text to the system clipboard. If `seconds > 0` and the clipboard still
/// holds exactly this text when the timer fires, it is cleared. If the user has
/// copied something else in the meantime, their clipboard is left untouched.
#[tauri::command]
fn copy_secret(text: String, seconds: u64) -> Result<(), String> {
    let mut clipboard =
        arboard::Clipboard::new().map_err(|e| format!("无法访问系统剪贴板: {e}"))?;
    clipboard
        .set_text(text.clone())
        .map_err(|e| format!("写入剪贴板失败: {e}"))?;
    drop(clipboard);

    if seconds > 0 && !text.is_empty() {
        let wait = Duration::from_secs(seconds.min(3600));
        std::thread::spawn(move || {
            std::thread::sleep(wait);
            let mut text = text;
            if let Ok(mut clipboard) = arboard::Clipboard::new() {
                match clipboard.get_text() {
                    Ok(current) if current == text => {
                        let _ = clipboard.clear();
                    }
                    _ => {}
                }
            }
            text.zeroize();
        });
    }
    Ok(())
}

// Embed WebView2Loader.dll as a Win32 custom resource (type 24) so a single
// VaultBox.exe can distribute on GNU toolchains, which dynamically load it.
#[cfg(target_os = "windows")]
const WEBVIEW2_LOADER_DLL: &[u8] = include_bytes!("../resources/WebView2Loader.dll");

/// On Windows GNU builds, `webview2-com-sys` imports `WebView2Loader.dll`
/// dynamically. Extract the embedded DLL before Tauri/WebView2 initialises
/// (before the `setup` hook, which runs too late), then add that directory to
/// the DLL search path so a single `VaultBox.exe` is enough to distribute.
#[cfg(target_os = "windows")]
fn prepare_webview2_loader() {
    const DLL_NAME: &str = "WebView2Loader.dll";
    let base = std::env::var_os("APPDATA")
        .map(std::path::PathBuf::from)
        .unwrap_or_else(std::env::temp_dir);
    let target_dir = base.join("com.vaultbox.app");
    let bytes = WEBVIEW2_LOADER_DLL;
    if fs::create_dir_all(&target_dir).is_err() {
        return;
    }
    let target = target_dir.join(DLL_NAME);
    // Only overwrite when the embedded bytes differ, so a running copy is
    // never disturbed and startup stays fast.
    let current = fs::read(&target).unwrap_or_default();
    if current != bytes && fs::write(&target, &bytes).is_err() {
        return;
    }
    unsafe {
        use std::ffi::OsStr;
        use std::os::windows::ffi::OsStrExt;
        unsafe extern "system" {
            fn SetDllDirectoryW(lpPathName: *const u16) -> i32;
        }
        let wide: Vec<u16> = OsStr::new(&target_dir)
            .encode_wide()
            .chain(std::iter::once(0))
            .collect();
        SetDllDirectoryW(wide.as_ptr());
    }
}

// ---------------------------------------------------------------------------
// Autostart, desktop software autofill, browser-extension autofill commands
// + desktop shell (tray / background)
// ---------------------------------------------------------------------------

#[tauri::command]
fn autostart_get() -> Value {
    autostart::status()
}

#[tauri::command]
fn autostart_set(enabled: bool) -> Result<Value, String> {
    autostart::set_enabled(enabled)
}

#[tauri::command]
fn desktop_autofill_status() -> Value {
    desktop::status()
}

#[tauri::command]
fn desktop_autofill_set_enabled(enabled: bool) -> Value {
    desktop::set_enabled(enabled);
    desktop::status()
}

/// Change the global hotkey for desktop software autofill (e.g. "Ctrl+Shift+G").
/// Returns the new status; registration happens on the hotkey thread within
/// ~40 ms (poll `desktop_autofill_status` for `hotkeyRegistered` / `lastError`).
#[tauri::command]
fn desktop_autofill_set_hotkey(hotkey: String) -> Result<Value, String> {
    desktop::set_hotkey(&hotkey)
}

/// Relaunch VaultBox with administrator rights (UAC prompt). The elevated
/// instance waits for this process to exit and then owns the bridge pipe; the
/// frontend calls `exit_app` right after this returns Ok.
#[tauri::command]
fn desktop_autofill_restart_elevated() -> Result<Value, String> {
    desktop::relaunch_elevated()?;
    Ok(json!({ "ok": true, "restarting": true }))
}

/// Fill the previously active foreign program (used by the settings test
/// button and E2E checks). Runs on a worker thread with a bounded wait.
#[tauri::command]
fn desktop_autofill_trigger(app: tauri::AppHandle) -> Value {
    let (tx, rx) = std::sync::mpsc::channel();
    let handle = app.clone();
    std::thread::spawn(move || {
        let v = desktop::trigger_fill_sync(&handle, "command");
        let _ = tx.send(v);
    });
    rx.recv_timeout(Duration::from_secs(8)).unwrap_or_else(|_| {
        json!({
            "ok": false,
            "code": "timeout",
            "message": "桌面软件自动填充超时，请重试",
            "source": "command",
        })
    })
}

#[tauri::command]
fn autofill_poll(state: State<'_, AppState>, since: Option<u64>) -> Value {
    state.autofill.poll(since.unwrap_or(0))
}

#[tauri::command]
fn autofill_bridge_status(state: State<'_, AppState>) -> Value {
    state.autofill.bridge_status()
}

#[tauri::command]
fn autofill_install_bridge(state: State<'_, AppState>) -> Result<Value, String> {
    state.autofill.install_bridge()
}

#[tauri::command]
fn autofill_open_extension_dir(state: State<'_, AppState>) -> Result<(), String> {
    state.autofill.open_extension_dir()
}

#[tauri::command]
fn autofill_open_extensions_page(browser: String) -> Result<(), String> {
    autofill::open_extensions_page(&browser)
}

// Shell preferences: when true (default), closing the main window hides it to
// the tray and VaultBox keeps running in the background.
static CLOSE_TO_TRAY: AtomicBool = AtomicBool::new(true);
static QUITTING: AtomicBool = AtomicBool::new(false);

#[tauri::command]
fn shell_set_prefs(
    close_to_tray: bool,
    desktop_autofill_enabled: Option<bool>,
    desktop_hotkey: Option<String>,
) -> Result<(), String> {
    CLOSE_TO_TRAY.store(close_to_tray, Ordering::SeqCst);
    if let Some(enabled) = desktop_autofill_enabled {
        desktop::set_enabled(enabled);
    }
    if let Some(hotkey) = desktop_hotkey {
        // Invalid values are ignored here; the settings UI validates before saving.
        let _ = desktop::set_hotkey(&hotkey);
    }
    Ok(())
}

#[tauri::command]
fn exit_app(app: tauri::AppHandle) -> Result<(), String> {
    QUITTING.store(true, Ordering::SeqCst);
    app.exit(0);
    Ok(())
}

/// Show, restore and focus the main window (tray click, tray menu, or the
/// extension asking the user to unlock).
pub(crate) fn show_main_window(app: &tauri::AppHandle) {
    if let Some(win) = app.get_webview_window("main") {
        let _ = win.show();
        let _ = win.unminimize();
        let _ = win.set_focus();
        let _ = app.emit("vaultbox-window-shown", ());
    }
}

/// Drop the session from the backend without involving the frontend. Used as
/// the fallback when the UI cannot process a tray/screen-lock request.
fn force_lock_now(state: &AppState) {
    state.sync.stop();
    if let Ok(mut inner) = state.inner.lock() {
        inner.session = None;
    }
    state.autofill.on_locked();
}

/// Ask the frontend to lock (so pending edits are flushed). If it has not
/// locked within 1.5 s, clear the session here and tell it we did.
fn lock_from_shell(app: &tauri::AppHandle, reason: &'static str) {
    let _ = app.emit("vaultbox-request-lock", json!({ "reason": reason }));
    let handle = app.clone();
    std::thread::spawn(move || {
        std::thread::sleep(Duration::from_millis(1500));
        if let Some(state) = handle.try_state::<AppState>() {
            let still_unlocked = state
                .inner
                .lock()
                .map(|g| g.session.is_some())
                .unwrap_or(false);
            if still_unlocked {
                force_lock_now(&state);
                let _ = handle.emit("vaultbox-session-locked", ());
            }
        }
    });
}

/// Tray "退出 VaultBox": ask the frontend to flush its pending save, then
/// exit (with a hard fallback so a hidden/broken UI can never block quitting).
fn request_exit(app: &tauri::AppHandle) {
    QUITTING.store(true, Ordering::SeqCst);
    let _ = app.emit("vaultbox-request-exit", ());
    let handle = app.clone();
    std::thread::spawn(move || {
        std::thread::sleep(Duration::from_millis(1500));
        handle.exit(0);
    });
}

static TRAY_FILL_ITEM: OnceLock<MenuItem<tauri::Wry>> = OnceLock::new();

/// Refresh the tray menu label when the desktop-fill hotkey changes. Called
/// from the desktop hotkey thread (never from the main thread).
pub(crate) fn set_tray_fill_label(label: &str) {
    if let Some(item) = TRAY_FILL_ITEM.get() {
        let _ = item.set_text(format!("填充当前桌面程序（{label}）"));
    }
}

fn setup_tray(app: &mut tauri::App) -> tauri::Result<()> {
    let show_item = MenuItem::with_id(app, "vbx-show", "显示主窗口", true, None::<&str>)?;
    let lock_item = MenuItem::with_id(app, "vbx-lock", "锁定保险库", true, None::<&str>)?;
    let fill_label = format!("填充当前桌面程序（{}）", desktop::hotkey_label());
    let fill_item = MenuItem::with_id(
        app,
        "vbx-desktop-fill",
        fill_label.as_str(),
        true,
        None::<&str>,
    )?;
    let _ = TRAY_FILL_ITEM.set(fill_item.clone());
    let sep = PredefinedMenuItem::separator(app)?;
    let quit_item = MenuItem::with_id(app, "vbx-quit", "退出 VaultBox", true, None::<&str>)?;
    let menu = Menu::with_items(
        app,
        &[&show_item, &lock_item, &fill_item, &sep, &quit_item],
    )?;
    let mut builder = TrayIconBuilder::with_id("vaultbox-tray")
        .tooltip("VaultBox · 账号密码保险箱")
        .menu(&menu)
        .show_menu_on_left_click(false)
        .on_menu_event(|app, event| match event.id().as_ref() {
            "vbx-show" => show_main_window(app),
            "vbx-lock" => lock_from_shell(app, "tray"),
            "vbx-desktop-fill" => desktop::trigger_async(app.clone(), "tray"),
            "vbx-quit" => request_exit(app),
            _ => {}
        })
        .on_tray_icon_event(|tray, event| {
            if let TrayIconEvent::Click {
                button: MouseButton::Left,
                button_state: MouseButtonState::Up,
                ..
            } = event
            {
                show_main_window(tray.app_handle());
            }
        });
    if let Some(icon) = app.default_window_icon() {
        builder = builder.icon(icon.clone());
    }
    builder.build(app)?;
    Ok(())
}

/// True when the interactive input desktop is not the normal "Default"
/// desktop: the workstation is locked, a screensaver is up, or a UAC/secure
/// prompt is in front. Used to lock the vault whenever the screen locks.
#[cfg(target_os = "windows")]
fn is_input_desktop_locked() -> bool {
    use windows_sys::Win32::System::StationsAndDesktops::{
        CloseDesktop, GetUserObjectInformationW, OpenInputDesktop, DESKTOP_READOBJECTS, UOI_NAME,
    };
    unsafe {
        let hdesk = OpenInputDesktop(0, 0, DESKTOP_READOBJECTS);
        if hdesk.is_null() {
            return true;
        }
        let mut buf = [0u16; 64];
        let mut needed: u32 = 0;
        let ok = GetUserObjectInformationW(
            hdesk as _,
            UOI_NAME,
            buf.as_mut_ptr() as *mut core::ffi::c_void,
            (buf.len() * 2) as u32,
            &mut needed,
        );
        CloseDesktop(hdesk);
        if ok == 0 {
            return true;
        }
        let len = buf.iter().position(|&c| c == 0).unwrap_or(buf.len());
        let name = String::from_utf16_lossy(&buf[..len]);
        !name.eq_ignore_ascii_case("Default")
    }
}

#[cfg(not(target_os = "windows"))]
fn is_input_desktop_locked() -> bool {
    false
}

/// Poll the input desktop every 2 s and lock the vault on the transition to a
/// locked screen. Runs for the lifetime of the process.
fn screen_lock_watcher(app: tauri::AppHandle) {
    let mut was_locked = false;
    loop {
        std::thread::sleep(Duration::from_secs(2));
        let locked = is_input_desktop_locked();
        if locked && !was_locked {
            lock_from_shell(&app, "screen-lock");
        }
        was_locked = locked;
    }
}

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    #[cfg(target_os = "windows")]
    prepare_webview2_loader();
    tauri::Builder::default()
        .setup(|app| {
            let data_dir = autofill::resolve_app_data_dir(app);
            let _ = fs::create_dir_all(&data_dir);
            let state = AppState::new(data_dir);
            state.autofill.set_app(app.handle().clone());
            app.manage(state);
            app.state::<AppState>().autofill.start_server();
            setup_tray(app)?;
            desktop::start(app.handle().clone());
            // Started by Windows at sign-in: stay in the tray until the user
            // opens VaultBox (the window is hidden before it is ever shown).
            if autostart::is_autostart_launch() {
                if let Some(win) = app.get_webview_window("main") {
                    let _ = win.hide();
                }
            }
            let watch_handle = app.handle().clone();
            std::thread::spawn(move || screen_lock_watcher(watch_handle));
            Ok(())
        })
        .on_window_event(|window, event| {
            if let tauri::WindowEvent::CloseRequested { api, .. } = event {
                // Closing the window only hides it to the tray while VaultBox
                // is running in the background for autofill. Real quits come
                // from the tray menu / exit_app command (QUITTING = true) or
                // from turning "关闭窗口时最小化到托盘" off.
                if !QUITTING.load(Ordering::SeqCst) && CLOSE_TO_TRAY.load(Ordering::SeqCst) {
                    api.prevent_close();
                    let _ = window.hide();
                    let _ = window.emit("vaultbox-window-hidden", ());
                }
            }
        })
        .invoke_handler(tauri::generate_handler![
            vault_status,
            session_status,
            create_vault,
            unlock_vault,
            lock_vault,
            lan_sync_start,
            lan_sync_status,
            lan_sync_stop,
            save_vault,
            change_password,
            verify_secret,
            run_backup,
            export_backup,
            list_backups,
            verify_backup,
            read_backup,
            restore_backup,
            default_backup_dir,
            pick_folder,
            pick_file,
            pick_save,
            read_text_file,
            write_text_file,
            copy_secret,
            autostart_get,
            autostart_set,
            desktop_autofill_status,
            desktop_autofill_set_enabled,
            desktop_autofill_set_hotkey,
            desktop_autofill_trigger,
            desktop_autofill_restart_elevated,
            autofill_poll,
            autofill_bridge_status,
            autofill_install_bridge,
            autofill_open_extension_dir,
            autofill_open_extensions_page,
            shell_set_prefs,
            exit_app
        ])
        .build(tauri::generate_context!())
        .expect("error while running VaultBox")
        .run(|app_handle, event| match event {
            tauri::RunEvent::Ready => {
                if autostart::is_autostart_launch() {
                    if let Some(win) = app_handle.get_webview_window("main") {
                        let _ = win.hide();
                    }
                }
            }
            tauri::RunEvent::Exit => {
                if let Some(state) = app_handle.try_state::<AppState>() {
                    state.autofill.cleanup_bridge_file();
                }
            }
            _ => {}
        });
}
