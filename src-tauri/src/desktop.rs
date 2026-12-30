//! Desktop software autofill (Windows, method A: global hotkey + tray menu).
//!
//! Nothing is hooked and no keystrokes are logged: a single global hotkey
//! (default `Ctrl+Alt+F`, customizable in Settings → 自动填充) and a tray
//! menu item ask the backend to fill the currently active desktop program. The foreground window's process name is matched
//! against items whose `desktopProcesses` list explicitly names it (or, when
//! the list is empty, against a brand token derived from the saved URL), and
//! standard username/password edit controls are filled through Windows UI
//! Automation `ValuePattern.SetValue`. For programs that draw their own
//! password box (Chromium/Electron windows such as QQ, whose password field is
//! not exposed as an `Edit` with `IsPassword`), the backend wakes the
//! renderer's accessibility tree, clicks that password box, checks that focus
//! landed on an `Edit` of the target process, and types the password as
//! synthetic virtual-key input (printable ASCII only; the user still presses
//! the login button). No system or application settings are modified, and
//! elevated windows cannot be filled from a non-elevated process (Windows
//! UIPI); such cases simply report a friendly message.

use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Mutex, OnceLock};

use serde_json::{json, Value};
use tauri::Manager;

use crate::autofill;
use crate::storage;

pub const DEFAULT_HOTKEY: &str = "Ctrl+Alt+F";
pub const HOTKEY_ID: i32 = 0x5642; // "VB"

// Win32 modifier bits (same values as MOD_ALT / MOD_CONTROL / MOD_SHIFT / MOD_WIN).
const MOD_BIT_ALT: u32 = 0x0001;
const MOD_BIT_CONTROL: u32 = 0x0002;
const MOD_BIT_SHIFT: u32 = 0x0004;
const MOD_BIT_WIN: u32 = 0x0008;
const MOD_BIT_NOREPEAT: u32 = 0x4000;

/// A parsed global hotkey, e.g. `Ctrl+Alt+F`.
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct HotkeySpec {
    pub mods: u32,
    pub vk: u32,
    pub label: String,
}

static ENABLED: AtomicBool = AtomicBool::new(true);
static HOTKEY_REGISTERED: AtomicBool = AtomicBool::new(false);
static HOTKEY_SPEC: OnceLock<Mutex<HotkeySpec>> = OnceLock::new();
static APP: OnceLock<tauri::AppHandle> = OnceLock::new();
static LAST_FG: OnceLock<Mutex<Option<ForegroundInfo>>> = OnceLock::new();
static HOTKEY_ERROR: OnceLock<Mutex<String>> = OnceLock::new();
static TRACKER_STARTED: AtomicBool = AtomicBool::new(false);
static HOTKEY_STARTED: AtomicBool = AtomicBool::new(false);

#[derive(Clone, Debug, PartialEq, Eq)]
pub struct ForegroundInfo {
    pub hwnd: isize,
    pub pid: u32,
    pub exe: String,
    pub title: String,
    pub class: String,
}

fn last_fg_slot() -> &'static Mutex<Option<ForegroundInfo>> {
    LAST_FG.get_or_init(|| Mutex::new(None))
}

fn hotkey_err_slot() -> &'static Mutex<String> {
    HOTKEY_ERROR.get_or_init(|| Mutex::new(String::new()))
}

fn hotkey_spec_slot() -> &'static Mutex<HotkeySpec> {
    HOTKEY_SPEC.get_or_init(|| {
        Mutex::new(parse_hotkey(DEFAULT_HOTKEY).expect("default hotkey must parse"))
    })
}

fn parse_hotkey_key(token: &str) -> Result<(u32, String), String> {
    if token.len() == 1 {
        let ch = token.chars().next().unwrap();
        if ch.is_ascii_alphabetic() {
            let up = ch.to_ascii_uppercase();
            return Ok((up as u32, up.to_string()));
        }
        if ch.is_ascii_digit() {
            return Ok((ch as u32, ch.to_string()));
        }
    }
    let lower = token.to_ascii_lowercase();
    if let Some(rest) = lower.strip_prefix('f') {
        if !rest.is_empty() && rest.chars().all(|c| c.is_ascii_digit()) {
            if let Ok(n) = rest.parse::<u32>() {
                if (1..=24).contains(&n) {
                    return Ok((0x70 + n - 1, format!("F{n}")));
                }
            }
        }
    }
    Err(format!(
        "不支持的按键「{token}」：仅支持 A–Z、0–9 和 F1–F24"
    ))
}

/// Parse a hotkey string such as `Ctrl+Alt+F`, `ctrl + shift + g`, `Alt+Win+F12`.
/// At least one modifier (Ctrl / Alt / Shift / Win) and exactly one key
/// (A–Z, 0–9 or F1–F24) are required. The returned label is canonical
/// (modifier order Ctrl, Alt, Shift, Win; uppercase key).
pub fn parse_hotkey(raw: &str) -> Result<HotkeySpec, String> {
    let trimmed = raw.trim();
    if trimmed.is_empty() {
        return Err("快捷键不能为空（示例：Ctrl+Alt+F）".to_string());
    }
    if trimmed.chars().count() > 64 {
        return Err("快捷键文本过长".to_string());
    }
    let mut mods: u32 = 0;
    let mut key: Option<(u32, String)> = None;
    for part in trimmed.split('+') {
        let token = part.trim();
        if token.is_empty() {
            return Err("快捷键格式无效（示例：Ctrl+Alt+F）".to_string());
        }
        let lower = token.to_ascii_lowercase();
        let modifier = match lower.as_str() {
            "ctrl" | "control" | "ctl" => Some(MOD_BIT_CONTROL),
            "alt" | "option" => Some(MOD_BIT_ALT),
            "shift" => Some(MOD_BIT_SHIFT),
            "win" | "windows" | "super" | "meta" | "cmd" => Some(MOD_BIT_WIN),
            _ => None,
        };
        if let Some(bit) = modifier {
            mods |= bit;
        } else {
            if key.is_some() {
                return Err("快捷键只能包含一个主按键（示例：Ctrl+Alt+F）".to_string());
            }
            key = Some(parse_hotkey_key(token)?);
        }
    }
    let (vk, key_label) = key.ok_or_else(|| "快捷键缺少主按键（示例：Ctrl+Alt+F）".to_string())?;
    if mods == 0 {
        return Err("快捷键至少需要包含一个修饰键（Ctrl / Alt / Shift / Win）".to_string());
    }
    let mut parts: Vec<&str> = Vec::new();
    if mods & MOD_BIT_CONTROL != 0 {
        parts.push("Ctrl");
    }
    if mods & MOD_BIT_ALT != 0 {
        parts.push("Alt");
    }
    if mods & MOD_BIT_SHIFT != 0 {
        parts.push("Shift");
    }
    if mods & MOD_BIT_WIN != 0 {
        parts.push("Win");
    }
    parts.push(&key_label);
    Ok(HotkeySpec {
        mods,
        vk,
        label: parts.join("+"),
    })
}

pub fn current_hotkey() -> HotkeySpec {
    hotkey_spec_slot()
        .lock()
        .map(|g| g.clone())
        .unwrap_or_else(|_| parse_hotkey(DEFAULT_HOTKEY).unwrap())
}

pub fn hotkey_label() -> String {
    current_hotkey().label
}

/// Change the global hotkey (validated). The hotkey thread unregisters the old
/// combination and registers the new one on its next tick (about 40 ms).
pub fn set_hotkey(raw: &str) -> Result<Value, String> {
    let spec = parse_hotkey(raw)?;
    let changed = {
        let mut cur = hotkey_spec_slot()
            .lock()
            .map_err(|_| "内部状态不可用".to_string())?;
        if *cur == spec {
            false
        } else {
            *cur = spec;
            true
        }
    };
    if changed {
        if let Ok(mut e) = hotkey_err_slot().lock() {
            e.clear();
        }
        HOTKEY_REGISTERED.store(false, Ordering::SeqCst);
    }
    Ok(status())
}

// ---------------------------------------------------------------------------
// Pure matching helpers (cross-platform, unit tested)
// ---------------------------------------------------------------------------

/// Normalize a program name/path to a lowercase file name with `.exe`.
pub fn normalize_process_name(raw: &str) -> String {
    let trimmed = raw.trim().trim_matches('"').trim();
    if trimmed.is_empty() {
        return String::new();
    }
    let base = trimmed
        .rsplit(|c| c == '\\' || c == '/')
        .next()
        .unwrap_or(trimmed)
        .trim()
        .to_ascii_lowercase();
    if base.is_empty() {
        return base;
    }
    if base.ends_with(".exe") {
        base
    } else {
        format!("{base}.exe")
    }
}

const COMMON_HOST_SUFFIXES: &[&str] = &[
    "com", "net", "org", "cn", "io", "co", "gov", "edu", "me", "app", "dev", "xyz", "info",
    "biz", "tv", "cc", "top", "site", "online", "tech", "store", "shop", "jp", "uk", "de",
    "fr", "ru", "kr", "tw", "hk", "us", "ca", "au", "in",
];

/// Brand token derived from a saved URL host (mirrors the Android app logic).
pub fn host_auto_tokens(host: &str) -> Vec<String> {
    let h = match autofill::normalize_host(host) {
        Some(h) => h,
        None => return Vec::new(),
    };
    if h.contains(':') || h.chars().all(|c| c.is_ascii_digit() || c == '.') {
        return Vec::new();
    }
    let labels: Vec<&str> = h.split('.').filter(|s| !s.is_empty()).collect();
    if labels.len() == 1 {
        return if labels[0].len() >= 3 && labels[0] != "localhost" {
            vec![labels[0].to_string()]
        } else {
            Vec::new()
        };
    }
    for l in labels.iter().rev() {
        if COMMON_HOST_SUFFIXES.contains(l) {
            continue;
        }
        if l.len() >= 2 && !l.chars().all(|c| c.is_ascii_digit()) {
            return vec![l.to_string()];
        }
    }
    Vec::new()
}

/// Generic host/launcher process names that must never be auto-associated by
/// URL token (explicit `desktopProcesses` bindings still work for them).
const GENERIC_PROCESS_BASES: &[&str] = &[
    "app", "client", "launcher", "main", "electron", "java", "javaw", "chrome", "msedge",
    "firefox", "brave", "opera", "explorer", "cmd", "powershell", "pwsh", "conhost",
    "svchost", "runtime", "helper", "update", "setup", "installer", "program",
    "application", "index", "python", "pythonw", "node", "msiexec", "rundll32", "dllhost",
];

fn process_auto_matches(process: &str, host_tokens: &[String]) -> bool {
    let base = process.trim().trim_end_matches(".exe");
    if base.len() < 2 || GENERIC_PROCESS_BASES.contains(&base) {
        return false;
    }
    host_tokens.iter().any(|tok| {
        tok == base
            || (base.len() >= 3 && tok.contains(base))
            || (tok.len() >= 3 && base.contains(tok))
    })
}

/// True when `class_name` looks like a self-drawn password input container
/// (e.g. QQ's `login-input password-input nt-win-password`). Used only when the
/// window exposes no standard `Edit` password control.
pub fn looks_like_custom_password_box(class_name: &str) -> bool {
    let c = class_name.to_ascii_lowercase();
    if c.contains("forgot")
        || c.contains("strength")
        || c.contains("toggle")
        || c.contains("eye")
        || c.contains("icon")
    {
        return false;
    }
    c.contains("password") || c.contains("passwd")
}

/// The custom-password-box fallback types the password as virtual-key input,
/// which can only produce printable ASCII. Reject anything else up front.
pub fn is_vk_typeable_password(password: &str) -> bool {
    !password.is_empty() && password.chars().all(|c| (' '..='~').contains(&c))
}

fn str_of<'a>(v: &'a Value, key: &str) -> &'a str {
    v.get(key).and_then(|x| x.as_str()).unwrap_or("")
}

fn ts_of(raw: &str) -> i64 {
    chrono::DateTime::parse_from_rfc3339(raw.trim())
        .map(|d| d.timestamp())
        .unwrap_or(0)
}

fn is_active_item(item: &Value) -> bool {
    if !item.is_object() {
        return false;
    }
    match item.get("deletedAt") {
        None => true,
        Some(Value::Null) => true,
        Some(Value::String(s)) => s.is_empty(),
        Some(_) => false,
    }
}

fn is_expired(item: &Value, now_ts: i64) -> bool {
    let raw = str_of(item, "expireAt").trim();
    if raw.is_empty() {
        return false;
    }
    if let Ok(dt) = chrono::DateTime::parse_from_rfc3339(raw) {
        return dt.timestamp() <= now_ts;
    }
    if let Ok(d) = chrono::NaiveDate::parse_from_str(raw, "%Y-%m-%d") {
        if let Some(dt) = d.and_hms_opt(0, 0, 0) {
            return dt.and_utc().timestamp() <= now_ts;
        }
    }
    false
}

fn item_desktop_processes(item: &Value) -> Vec<String> {
    let mut out = Vec::new();
    if let Some(arr) = item.get("desktopProcesses").and_then(|v| v.as_array()) {
        for e in arr {
            if let Some(s) = e.as_str() {
                let n = normalize_process_name(s);
                if !n.is_empty() && !out.contains(&n) {
                    out.push(n);
                }
            }
        }
    }
    out
}

/// Active, non-expired items that should be offered for `process_name`.
/// Explicit `desktopProcesses` bindings win; items without explicit bindings
/// are auto-matched by the brand token of their saved URL. Explicit bindings
/// sort first, then most recently used / updated / title.
pub fn desktop_matches_for_process(data: &Value, process_name: &str, now_iso: &str) -> Vec<Value> {
    let proc_norm = normalize_process_name(process_name);
    if proc_norm.is_empty() {
        return Vec::new();
    }
    let now_ts = chrono::DateTime::parse_from_rfc3339(now_iso)
        .map(|d| d.timestamp())
        .unwrap_or_else(|_| chrono::Local::now().timestamp());
    let items = match data.get("items").and_then(|v| v.as_array()) {
        Some(a) => a,
        None => return Vec::new(),
    };
    // (explicit_rank, last_used, updated, title_lower, index, item_json)
    let mut found: Vec<(u8, i64, i64, String, usize, Value)> = Vec::new();
    for (idx, it) in items.iter().enumerate() {
        if !is_active_item(it) || is_expired(it, now_ts) {
            continue;
        }
        let password = str_of(it, "password");
        if password.is_empty() {
            continue;
        }
        let explicit_list = item_desktop_processes(it);
        let explicit = explicit_list.iter().any(|p| p == &proc_norm);
        let matched = if explicit {
            true
        } else if !explicit_list.is_empty() {
            false
        } else {
            let tokens = host_auto_tokens(str_of(it, "url"));
            process_auto_matches(&proc_norm, &tokens)
        };
        if !matched {
            continue;
        }
        let title = str_of(it, "title").to_string();
        found.push((
            if explicit { 0 } else { 1 },
            ts_of(str_of(it, "lastUsedAt")),
            ts_of(str_of(it, "updatedAt")),
            title.to_lowercase(),
            idx,
            json!({
                "id": str_of(it, "id"),
                "title": title,
                "username": str_of(it, "username"),
                "password": password,
                "url": str_of(it, "url"),
                "explicit": explicit,
            }),
        ));
    }
    found.sort_by(|a, b| {
        a.0.cmp(&b.0)
            .then_with(|| b.1.cmp(&a.1))
            .then_with(|| b.2.cmp(&a.2))
            .then_with(|| a.3.cmp(&b.3))
            .then_with(|| a.4.cmp(&b.4))
    });
    found.into_iter().map(|x| x.5).collect()
}

// ---------------------------------------------------------------------------
// Public control API
// ---------------------------------------------------------------------------

pub fn set_enabled(enabled: bool) {
    ENABLED.store(enabled, Ordering::SeqCst);
}

pub fn is_enabled() -> bool {
    ENABLED.load(Ordering::SeqCst)
}

/// True when the current VaultBox process runs elevated (Windows only).
pub fn is_elevated() -> bool {
    #[cfg(windows)]
    {
        win::process_elevation(std::process::id()).unwrap_or(false)
    }
    #[cfg(not(windows))]
    {
        false
    }
}

/// Parse `--elevate-after-exit <pid>` from the command line (used by
/// `relaunch_elevated`: the elevated instance waits for the old process to
/// exit before taking over the autofill bridge pipe).
pub fn elevate_after_exit_pid<I: IntoIterator<Item = String>>(args: I) -> Option<u32> {
    let mut it = args.into_iter();
    while let Some(a) = it.next() {
        if a == "--elevate-after-exit" {
            let pid = it.next()?.trim().parse::<u32>().ok()?;
            return if pid > 0 { Some(pid) } else { None };
        }
    }
    None
}

/// Relaunch VaultBox with administrator rights (UAC prompt, Windows only).
/// The new process is started with `--elevate-after-exit <pid>` and waits for
/// the caller to exit so it can own the bridge pipe; the frontend then calls
/// `exit_app`.
pub fn relaunch_elevated() -> Result<(), String> {
    #[cfg(windows)]
    {
        win::relaunch_elevated()
    }
    #[cfg(not(windows))]
    {
        Err("以管理员身份重新启动仅支持 Windows 桌面版".to_string())
    }
}

/// Called at process start: when launched by `relaunch_elevated`, wait for the
/// previous VaultBox process to exit so the named-pipe bridge can be taken over.
pub fn wait_for_previous_instance() {
    #[cfg(windows)]
    {
        win::wait_for_previous_instance();
    }
}

fn elevated_target_err(exe: &str) -> (String, String) {
    (
        "elevated_target".to_string(),
        format!(
            "「{}」正在以管理员权限运行，Windows 会阻止普通权限的 VaultBox 读取或填充它。请在 VaultBox 的「设置 → 自动填充」点击「以管理员身份重新启动 VaultBox」（或退出 VaultBox 后右键 VaultBox.exe → 以管理员身份运行）后再试。",
            exe
        ),
    )
}

fn hotkey_registered() -> bool {
    HOTKEY_REGISTERED.load(Ordering::SeqCst)
}

fn last_error() -> String {
    hotkey_err_slot()
        .lock()
        .map(|g| g.clone())
        .unwrap_or_default()
}

fn foreground_json(info: &Option<ForegroundInfo>) -> Value {
    match info {
        Some(i) => json!({
            "hwnd": i.hwnd,
            "pid": i.pid,
            "exe": i.exe,
            "title": i.title,
        }),
        None => Value::Null,
    }
}

pub fn status() -> Value {
    let exe = std::env::current_exe()
        .map(|p| p.to_string_lossy().to_string())
        .unwrap_or_default();
    let last = last_fg_slot().lock().ok().and_then(|g| g.clone());
    json!({
        "supported": cfg!(windows),
        "enabled": is_enabled(),
        "hotkey": hotkey_label(),
        "hotkeyRegistered": hotkey_registered(),
        "elevated": is_elevated(),
        "exePath": exe,
        "selfPid": std::process::id(),
        "lastForeground": foreground_json(&last),
        "lastError": if cfg!(windows) { last_error() } else { "桌面软件自动填充仅支持 Windows 桌面版".to_string() },
    })
}

/// Start the foreground tracker and the global hotkey thread (once).
pub fn start(app: tauri::AppHandle) {
    let _ = APP.set(app);
    #[cfg(windows)]
    {
        if !TRACKER_STARTED.swap(true, Ordering::SeqCst) {
            std::thread::spawn(tracker_loop);
        }
        if !HOTKEY_STARTED.swap(true, Ordering::SeqCst) {
            std::thread::spawn(hotkey_loop);
        }
    }
    #[cfg(not(windows))]
    {
        let _ = &app;
    }
}

pub fn trigger_async(app: tauri::AppHandle, source: &'static str) {
    std::thread::spawn(move || {
        let _ = trigger_fill_sync(&app, source);
    });
}

// ---------------------------------------------------------------------------
// Trigger + reporting (cross-platform shell; Windows implementation in `win`)
// ---------------------------------------------------------------------------

fn live_or_last_foreign() -> Option<ForegroundInfo> {
    #[cfg(windows)]
    {
        let info = last_fg_slot().lock().ok().and_then(|g| g.clone())?;
        if win::window_alive(info.hwnd) {
            Some(info)
        } else {
            None
        }
    }
    #[cfg(not(windows))]
    {
        None
    }
}

/// Fill the target program and report the result. Safe to call on any thread.
/// Emits `vaultbox-desktop-autofill` to the frontend and, for hotkey/tray
/// failures while VaultBox itself is not in the foreground, shows a message box.
pub fn trigger_fill_sync(app: &tauri::AppHandle, source: &str) -> Value {
    let ctx = app.try_state::<crate::AppState>();
    let result = match ctx.as_deref() {
        Some(state) => do_trigger(state, source),
        None => desktop_err("error", "内部状态不可用，请重启 VaultBox", source),
    };
    let _ = tauri::Emitter::emit(app, "vaultbox-desktop-autofill", &result);
    #[cfg(windows)]
    {
        let ok = result.get("ok").and_then(|v| v.as_bool()).unwrap_or(false);
        if !ok && source != "command" && !win::vaultbox_is_foreground() {
            let msg = result
                .get("message")
                .and_then(|v| v.as_str())
                .unwrap_or("桌面软件自动填充失败");
            win::show_message_box(msg);
        }
    }
    result
}

fn desktop_err(code: &str, message: &str, source: &str) -> Value {
    json!({
        "ok": false,
        "code": code,
        "message": message,
        "source": source,
    })
}

fn do_trigger(state: &crate::AppState, source: &str) -> Value {
    if !is_enabled() {
        return desktop_err(
            "disabled",
            "桌面软件自动填充已关闭（可在 VaultBox 设置 → 自动填充 中开启）",
            source,
        );
    }
    if !state.autofill.is_unlocked() {
        return desktop_err(
            "locked",
            "保险库已锁定：请先打开 VaultBox 解锁，再重新触发桌面软件自动填充",
            source,
        );
    }

    // Resolve the target window.
    let target: Option<ForegroundInfo> = if source == "hotkey" {
        #[cfg(windows)]
        {
            win::current_foreground()
        }
        #[cfg(not(windows))]
        {
            None
        }
    } else {
        live_or_last_foreign()
    };
    let target = match target {
        Some(t) => t,
        None => {
            return desktop_err(
                "no_target",
                &format!(
                    "没有可填充的目标程序：请先切换到要填充的桌面软件，再按 {} 或使用托盘菜单",
                    hotkey_label()
                ),
                source,
            )
        }
    };
    if target.pid == std::process::id() {
        return desktop_err(
            "self_foreground",
            &format!(
                "VaultBox 自身窗口不能填充：请先切换到要填充的桌面软件，再按 {}",
                hotkey_label()
            ),
            source,
        );
    }
    if target.exe.is_empty() {
        return desktop_err(
            "no_target",
            "无法识别当前前台程序的进程名，未填充；请切换到目标软件的登录窗口后重试",
            source,
        );
    }

    let data = match state.autofill.read_vault() {
        Ok(d) => d,
        Err((code, msg)) => return desktop_err(&code, &msg, source),
    };
    let now = storage::now_rfc3339();
    let matches = desktop_matches_for_process(&data, &target.exe, &now);
    if matches.is_empty() {
        return desktop_err(
            "nomatch",
            &format!(
                "未找到绑定到「{}」的账号。请在 VaultBox 中编辑对应账号，在「桌面软件」中填写 {}（或保存该软件官网网址后重试）。",
                target.exe, target.exe
            ),
            source,
        );
    }
    let chosen = &matches[0];
    let item_id = str_of(chosen, "id").to_string();
    let title = str_of(chosen, "title").to_string();
    let username = str_of(chosen, "username").to_string();
    let password = str_of(chosen, "password").to_string();

    let report = match win::fill_window(target.hwnd, &username, &password, &target.exe) {
        Ok(r) => r,
        Err((code, msg)) => return desktop_err(&code, &msg, source),
    };

    // Record last-used time (same bookkeeping as browser autofill `fill_used`).
    let _ = state.autofill.mark_item_used(&item_id);

    let message = if report.form == "change" {
        format!(
            "已把「{}」的当前密码填入 {} 的修改密码表单（新密码请手动修改后同步到 VaultBox）",
            if title.is_empty() { "未命名" } else { &title },
            target.exe
        )
    } else if report.filled_username {
        format!(
            "已填充「{}」到 {}{}",
            if title.is_empty() { "未命名" } else { &title },
            target.exe,
            if username.is_empty() {
                String::new()
            } else {
                format!("（{}）", username)
            }
        )
    } else {
        format!(
            "已把「{}」的密码填入 {}",
            if title.is_empty() { "未命名" } else { &title },
            target.exe
        )
    };

    json!({
        "ok": true,
        "code": "filled",
        "message": message,
        "source": source,
        "itemId": item_id,
        "title": title,
        "username": username,
        "process": target.exe,
        "appTitle": target.title,
        "form": report.form,
        "filledUsername": report.filled_username,
        "filledPassword": report.filled_password,
        "matches": matches.len(),
    })
}

// ---------------------------------------------------------------------------
// Windows implementation: UIA fill, foreground tracker, global hotkey
// ---------------------------------------------------------------------------

#[cfg(windows)]
mod win {
    use super::*;

    use std::ffi::c_void;
    use std::sync::atomic::Ordering;
    use std::time::{Duration, Instant};

    use windows::core::{BOOL, BSTR, PCWSTR, PWSTR};
    use windows::Win32::Foundation::{CloseHandle, HANDLE, HWND, LPARAM, RECT};
    use windows::Win32::Security::{GetTokenInformation, TokenElevation, TOKEN_QUERY};
    use windows::Win32::System::Com::{
        CoCreateInstance, CoInitializeEx, CoUninitialize, CLSCTX_INPROC_SERVER,
        COINIT_APARTMENTTHREADED,
    };
    use windows::Win32::System::Diagnostics::ToolHelp::{
        CreateToolhelp32Snapshot, Process32FirstW, Process32NextW, PROCESSENTRY32W,
        TH32CS_SNAPPROCESS,
    };
    use windows::Win32::System::Threading::{
        AttachThreadInput, GetCurrentProcessId, GetCurrentThreadId, OpenProcess, OpenProcessToken,
        QueryFullProcessImageNameW, WaitForSingleObject, PROCESS_ACCESS_RIGHTS,
        PROCESS_NAME_WIN32, PROCESS_QUERY_LIMITED_INFORMATION,
    };
    use windows::Win32::UI::Accessibility::{
        CUIAutomation, IUIAutomation, IUIAutomationElement, IUIAutomationValuePattern,
        TreeScope_Descendants, UIA_CustomControlTypeId, UIA_EditControlTypeId,
        UIA_GroupControlTypeId, UIA_PaneControlTypeId, UIA_ValuePatternId,
    };
    use windows::Win32::UI::Input::KeyboardAndMouse::{
        mouse_event, GetKeyboardLayout, MapVirtualKeyW, RegisterHotKey, SendInput, UnregisterHotKey,
        VkKeyScanExW, HKL, INPUT, INPUT_0, INPUT_KEYBOARD, KEYBDINPUT, KEYBD_EVENT_FLAGS,
        KEYEVENTF_KEYUP, HOT_KEY_MODIFIERS, MAPVK_VK_TO_VSC, MOUSEEVENTF_LEFTDOWN, MOUSEEVENTF_LEFTUP,
        VIRTUAL_KEY, VK_A, VK_CONTROL, VK_DELETE, VK_MENU, VK_SHIFT,
    };
    use windows::Win32::UI::Shell::ShellExecuteW;
    use windows::Win32::UI::WindowsAndMessaging::{
        BringWindowToTop, DispatchMessageW, EnumChildWindows, GA_ROOT, GetAncestor, GetClassNameW, GetForegroundWindow,
        GetGUIThreadInfo, GetWindowRect, GetWindowTextLengthW, GetWindowTextW,
        GetWindowThreadProcessId, IsIconic, IsWindow, IsWindowVisible, MessageBoxW, PeekMessageW,
        SetCursorPos, SetForegroundWindow, ShowWindow, TranslateMessage, GUITHREADINFO,
        MB_ICONINFORMATION, MB_OK, MB_SETFOREGROUND, MB_TOPMOST, MSG, PM_REMOVE, SW_RESTORE,
        SW_SHOWNORMAL, WM_HOTKEY,
    };

    const SHELL_CLASSES: &[&str] = &[
        "shell_traywnd",
        "shell_secondarytraywnd",
        "notifyiconoverflowwindow",
        "toplevelwindowforoverflowxamlisland",
        "windows.ui.core.corewindow",
        "progman",
        "workerw",
        "multitaskingviewframe",
        "foregroundstaging",
        "xamlexplorerhostislandwindow",
        "applicationmanager_desktopshellwindow",
    ];

    const SHELL_PROCESSES: &[&str] = &[
        "explorer.exe",
        "shellexperiencehost.exe",
        "startmenuexperiencehost.exe",
        "searchhost.exe",
        "searchapp.exe",
        "textinputhost.exe",
        "lockapp.exe",
        "dwm.exe",
    ];

    pub fn window_alive(hwnd: isize) -> bool {
        if hwnd == 0 {
            return false;
        }
        let h = HWND(hwnd as *mut c_void);
        unsafe { IsWindow(Some(h)).as_bool() && IsWindowVisible(h).as_bool() }
    }

    fn window_title(hwnd: HWND) -> String {
        unsafe {
            let len = GetWindowTextLengthW(hwnd);
            if len <= 0 {
                return String::new();
            }
            let mut buf = vec![0u16; (len as usize).saturating_add(2)];
            let n = GetWindowTextW(hwnd, &mut buf);
            if n <= 0 {
                return String::new();
            }
            String::from_utf16_lossy(&buf[..n as usize])
        }
    }

    fn window_class(hwnd: HWND) -> String {
        let mut buf = [0u16; 256];
        let n = unsafe { GetClassNameW(hwnd, &mut buf) };
        if n <= 0 {
            return String::new();
        }
        String::from_utf16_lossy(&buf[..n as usize])
    }

    fn wide_nul(s: &str) -> Vec<u16> {
        s.encode_utf16().chain(std::iter::once(0)).collect()
    }

    fn token_elevation(token: HANDLE) -> Option<bool> {
        let mut elev: u32 = 0;
        let mut ret: u32 = 0;
        let ok = unsafe {
            GetTokenInformation(
                token,
                TokenElevation,
                Some(&mut elev as *mut u32 as *mut c_void),
                std::mem::size_of::<u32>() as u32,
                &mut ret,
            )
        };
        if ok.is_ok() {
            Some(elev != 0)
        } else {
            None
        }
    }

    /// `Some(true/false)` when the target's token can be queried; `None` when
    /// access is denied (typically because the target runs at a higher
    /// integrity level, e.g. an administrator program such as 雷神加速器).
    pub fn process_elevation(pid: u32) -> Option<bool> {
        if pid == 0 {
            return None;
        }
        unsafe {
            let h = OpenProcess(PROCESS_QUERY_LIMITED_INFORMATION, false, pid).ok()?;
            let mut tok = HANDLE(std::ptr::null_mut());
            let opened = OpenProcessToken(h, TOKEN_QUERY, &mut tok);
            let _ = CloseHandle(h);
            if opened.is_err() {
                return None;
            }
            let res = token_elevation(tok);
            let _ = CloseHandle(tok);
            res
        }
    }

    /// Start a new elevated VaultBox that waits for this process to exit.
    pub fn relaunch_elevated() -> Result<(), String> {
        if super::is_elevated() {
            return Err("当前 VaultBox 已以管理员身份运行".to_string());
        }
        let exe = std::env::current_exe().map_err(|e| format!("无法确定 VaultBox.exe 路径：{e}"))?;
        let params = format!("--elevate-after-exit {}", unsafe { GetCurrentProcessId() });
        let op = wide_nul("runas");
        let file = wide_nul(&exe.to_string_lossy());
        let params_w = wide_nul(&params);
        let r = unsafe {
            ShellExecuteW(
                None,
                PCWSTR(op.as_ptr()),
                PCWSTR(file.as_ptr()),
                PCWSTR(params_w.as_ptr()),
                PCWSTR::null(),
                SW_SHOWNORMAL,
            )
        };
        let code = r.0 as isize;
        if code <= 32 {
            return Err(match code {
                5 => "已取消以管理员身份启动，或系统拒绝了提权请求".to_string(),
                1223 => "已取消以管理员身份启动".to_string(),
                _ => format!("无法以管理员身份重新启动 VaultBox（错误码 {code}）"),
            });
        }
        Ok(())
    }

    fn child_process_count(parent_pid: u32) -> usize {
        unsafe {
            let snap = match CreateToolhelp32Snapshot(TH32CS_SNAPPROCESS, 0) {
                Ok(h) => h,
                Err(_) => return 0,
            };
            let mut pe = PROCESSENTRY32W {
                dwSize: std::mem::size_of::<PROCESSENTRY32W>() as u32,
                ..Default::default()
            };
            let mut count = 0usize;
            if Process32FirstW(snap, &mut pe).is_ok() {
                loop {
                    if pe.th32ParentProcessID == parent_pid {
                        count += 1;
                    }
                    if Process32NextW(snap, &mut pe).is_err() {
                        break;
                    }
                }
            }
            let _ = CloseHandle(snap);
            count
        }
    }

    /// Wait for the previous process (from `--elevate-after-exit <pid>`) and
    /// its WebView2 child processes to exit so the named-pipe bridge,
    /// `bridge.json` and the WebView2 user-data folder can be taken over.
    /// The WebView2 browser process can outlive the host by a few hundred ms;
    /// starting a new WebView2 on the same user-data folder while the old one
    /// is still shutting down can make the new webview attach to the dying
    /// process and disappear.
    pub fn wait_for_previous_instance() {
        let prev_pid = match super::elevate_after_exit_pid(std::env::args().skip(1)) {
            Some(p) => p,
            None => return,
        };
        const SYNCHRONIZE_ACCESS: u32 = 0x0010_0000;
        unsafe {
            if let Ok(h) = OpenProcess(PROCESS_ACCESS_RIGHTS(SYNCHRONIZE_ACCESS), false, prev_pid) {
                let _ = WaitForSingleObject(h, 15000);
                let _ = CloseHandle(h);
            }
        }
        let deadline = Instant::now() + Duration::from_secs(6);
        while child_process_count(prev_pid) > 0 && Instant::now() < deadline {
            std::thread::sleep(Duration::from_millis(120));
        }
        std::thread::sleep(Duration::from_millis(350));
    }

    fn process_exe_name(pid: u32) -> Option<String> {
        if pid == 0 {
            return None;
        }
        unsafe {
            let h = OpenProcess(PROCESS_QUERY_LIMITED_INFORMATION, false, pid).ok()?;
            let mut buf = [0u16; 1024];
            let mut len = buf.len() as u32;
            let ok = QueryFullProcessImageNameW(
                h,
                PROCESS_NAME_WIN32,
                PWSTR(buf.as_mut_ptr()),
                &mut len,
            );
            let _ = CloseHandle(h);
            ok.ok()?;
            if len == 0 {
                return None;
            }
            let full = String::from_utf16_lossy(&buf[..len as usize]);
            let n = normalize_process_name(&full);
            if n.is_empty() {
                None
            } else {
                Some(n)
            }
        }
    }

    /// Walk up to the top-level window. Some Electron programs (QQ) move the
    /// foreground/focus to a hidden native child `Edit`, so the foreground
    /// window itself may be a child control.
    fn root_of(hwnd: HWND) -> HWND {
        if hwnd.0.is_null() {
            return hwnd;
        }
        let root = unsafe { GetAncestor(hwnd, GA_ROOT) };
        if root.0.is_null() {
            hwnd
        } else {
            root
        }
    }

    fn inspect(hwnd: HWND) -> Option<ForegroundInfo> {
        let hwnd = root_of(hwnd);
        if hwnd.0.is_null() {
            return None;
        }
        unsafe {
            if !IsWindow(Some(hwnd)).as_bool() || !IsWindowVisible(hwnd).as_bool() {
                return None;
            }
            let mut pid: u32 = 0;
            GetWindowThreadProcessId(hwnd, Some(&mut pid));
            if pid == 0 {
                return None;
            }
            let exe = process_exe_name(pid)?;
            Some(ForegroundInfo {
                hwnd: hwnd.0 as isize,
                pid,
                exe,
                title: window_title(hwnd),
                class: window_class(hwnd).to_ascii_lowercase(),
            })
        }
    }

    fn is_trackable(info: &ForegroundInfo) -> bool {
        if info.pid == std::process::id() {
            return false;
        }
        if SHELL_CLASSES.contains(&info.class.as_str()) {
            return false;
        }
        if SHELL_PROCESSES.contains(&info.exe.as_str()) {
            return false;
        }
        true
    }

    pub fn current_foreground() -> Option<ForegroundInfo> {
        unsafe {
            let fg = GetForegroundWindow();
            let info = inspect(fg)?;
            if info.pid == std::process::id() {
                return Some(info);
            }
            if SHELL_CLASSES.contains(&info.class.as_str())
                || SHELL_PROCESSES.contains(&info.exe.as_str())
            {
                return None;
            }
            Some(info)
        }
    }

    pub fn vaultbox_is_foreground() -> bool {
        unsafe {
            let fg = GetForegroundWindow();
            if fg.0.is_null() {
                return false;
            }
            let mut pid: u32 = 0;
            GetWindowThreadProcessId(fg, Some(&mut pid));
            pid == std::process::id()
        }
    }

    pub fn show_message_box(text: &str) {
        let caption: Vec<u16> = "VaultBox 桌面自动填充"
            .encode_utf16()
            .chain(std::iter::once(0))
            .collect();
        let body: Vec<u16> = text.encode_utf16().chain(std::iter::once(0)).collect();
        unsafe {
            MessageBoxW(
                None,
                PCWSTR(body.as_ptr()),
                PCWSTR(caption.as_ptr()),
                MB_OK | MB_ICONINFORMATION | MB_TOPMOST | MB_SETFOREGROUND,
            );
        }
    }

    // -----------------------------------------------------------------------
    // Foreground tracker + global hotkey threads
    // -----------------------------------------------------------------------

    pub fn tracker_loop() {
        loop {
            std::thread::sleep(Duration::from_millis(250));
            unsafe {
                let fg = GetForegroundWindow();
                if let Some(info) = inspect(fg) {
                    if is_trackable(&info) {
                        if let Ok(mut slot) = last_fg_slot().lock() {
                            *slot = Some(info);
                        }
                    }
                }
            }
        }
    }

    pub fn hotkey_loop() {
        let mut registered: Option<HotkeySpec> = None;
        let mut last_failed: Option<(HotkeySpec, Instant)> = None;
        let mut tray_label = String::new();
        loop {
            let want = ENABLED.load(Ordering::SeqCst);
            let spec = current_hotkey();
            if spec.label != tray_label {
                tray_label = spec.label.clone();
                crate::set_tray_fill_label(&tray_label);
            }
            if want {
                if let Some(reg) = registered.clone() {
                    if reg != spec {
                        let _ = unsafe { UnregisterHotKey(None, HOTKEY_ID) };
                        registered = None;
                        last_failed = None;
                        HOTKEY_REGISTERED.store(false, Ordering::SeqCst);
                        if let Ok(mut e) = hotkey_err_slot().lock() {
                            e.clear();
                        }
                    }
                }
                if registered.is_none() {
                    let may_try = match &last_failed {
                        Some((failed, t)) => *failed != spec || t.elapsed() >= Duration::from_secs(5),
                        None => true,
                    };
                    if may_try {
                        let r = unsafe {
                            RegisterHotKey(
                                None,
                                HOTKEY_ID,
                                HOT_KEY_MODIFIERS(spec.mods | MOD_BIT_NOREPEAT),
                                spec.vk,
                            )
                        };
                        match r {
                            Ok(()) => {
                                registered = Some(spec.clone());
                                last_failed = None;
                                HOTKEY_REGISTERED.store(true, Ordering::SeqCst);
                                if let Ok(mut e) = hotkey_err_slot().lock() {
                                    e.clear();
                                }
                            }
                            Err(e) => {
                                last_failed = Some((spec.clone(), Instant::now()));
                                HOTKEY_REGISTERED.store(false, Ordering::SeqCst);
                                if let Ok(mut g) = hotkey_err_slot().lock() {
                                    *g = format!(
                                        "全局快捷键 {} 注册失败（可能已被其他程序或系统占用）：{}。可在「设置 → 自动填充」更换快捷键，仍可使用托盘菜单「填充当前桌面程序」。",
                                        spec.label,
                                        e.message()
                                    );
                                }
                            }
                        }
                    }
                }
            } else if registered.is_some() {
                let _ = unsafe { UnregisterHotKey(None, HOTKEY_ID) };
                registered = None;
                last_failed = None;
                HOTKEY_REGISTERED.store(false, Ordering::SeqCst);
                if let Ok(mut e) = hotkey_err_slot().lock() {
                    e.clear();
                }
            }
            unsafe {
                let mut msg: MSG = std::mem::zeroed();
                while PeekMessageW(&mut msg, None, 0, 0, PM_REMOVE).as_bool() {
                    if msg.message == WM_HOTKEY && msg.wParam.0 == HOTKEY_ID as usize {
                        if let Some(app) = APP.get() {
                            trigger_async(app.clone(), "hotkey");
                        }
                    }
                    let _ = TranslateMessage(&msg);
                    let _ = DispatchMessageW(&msg);
                }
            }
            std::thread::sleep(Duration::from_millis(40));
        }
    }

    // -----------------------------------------------------------------------
    // UI Automation fill
    // -----------------------------------------------------------------------

    pub struct FillReport {
        pub form: String,
        pub filled_username: bool,
        pub filled_password: bool,
    }

    struct EditInfo {
        element: IUIAutomationElement,
        is_password: bool,
        rect: RECT,
    }

    struct PasswordBoxInfo {
        class_lower: String,
        rect: RECT,
    }

    struct TreeScan {
        edits: Vec<EditInfo>,
        password_boxes: Vec<PasswordBoxInfo>,
    }

    struct ComGuard {
        uninit: bool,
    }

    impl ComGuard {
        fn new() -> Self {
            let hr = unsafe { CoInitializeEx(None, COINIT_APARTMENTTHREADED) };
            Self { uninit: hr.is_ok() }
        }
    }

    impl Drop for ComGuard {
        fn drop(&mut self) {
            if self.uninit {
                unsafe { CoUninitialize() };
            }
        }
    }

    fn set_edit_value(el: &IUIAutomationElement, value: &str) -> Result<(), String> {
        let pat: IUIAutomationValuePattern = unsafe {
            el.GetCurrentPatternAs::<IUIAutomationValuePattern>(UIA_ValuePatternId)
        }
        .map_err(|_| "该输入框不支持自动填充（缺少 ValuePattern）".to_string())?;
        let readonly = unsafe { pat.CurrentIsReadOnly().map(|b| b.as_bool()).unwrap_or(false) };
        if readonly {
            return Err("输入框为只读，无法填充".to_string());
        }
        let bval = BSTR::from(value);
        match unsafe { pat.SetValue(&bval) } {
            Ok(()) => Ok(()),
            Err(first) => {
                // Some providers need the control focused before SetValue.
                let _ = unsafe { el.SetFocus() };
                std::thread::sleep(Duration::from_millis(30));
                unsafe { pat.SetValue(&bval) }
                    .map_err(|e| format!("写入输入框失败：{}（{}）", e.message(), first.message()))
            }
        }
    }

    fn scan_tree(root: &IUIAutomationElement, automation: &IUIAutomation) -> TreeScan {
        let mut scan = TreeScan {
            edits: Vec::new(),
            password_boxes: Vec::new(),
        };
        let cond = match unsafe { automation.CreateTrueCondition() } {
            Ok(c) => c,
            Err(_) => return scan,
        };
        let arr = match unsafe { root.FindAll(TreeScope_Descendants, &cond) } {
            Ok(a) => a,
            Err(_) => return scan,
        };
        let len = unsafe { arr.Length() }.unwrap_or(0);
        for i in 0..len {
            let el = match unsafe { arr.GetElement(i) } {
                Ok(e) => e,
                Err(_) => continue,
            };
            let ct = match unsafe { el.CurrentControlType() } {
                Ok(c) => c,
                Err(_) => continue,
            };
            let is_edit = ct == UIA_EditControlTypeId;
            let is_box_candidate = ct == UIA_GroupControlTypeId
                || ct == UIA_PaneControlTypeId
                || ct == UIA_CustomControlTypeId;
            if !is_edit && !is_box_candidate {
                continue;
            }
            if is_box_candidate {
                // Only self-drawn password-like containers are interesting here.
                let class = unsafe { el.CurrentClassName() }
                    .map(|b| b.to_string())
                    .unwrap_or_default();
                let class_lower = class.to_ascii_lowercase();
                if !looks_like_custom_password_box(&class_lower) {
                    continue;
                }
                let enabled = unsafe { el.CurrentIsEnabled().map(|b| b.as_bool()).unwrap_or(false) };
                let offscreen =
                    unsafe { el.CurrentIsOffscreen().map(|b| b.as_bool()).unwrap_or(true) };
                if !enabled || offscreen {
                    continue;
                }
                let rect = unsafe { el.CurrentBoundingRectangle() }.unwrap_or_default();
                if rect.right - rect.left < 40 || rect.bottom - rect.top < 16 {
                    continue;
                }
                scan.password_boxes.push(PasswordBoxInfo {
                    class_lower,
                    rect,
                });
                continue;
            }
            // GetCurrentPropertyValue touches the live element; ignore stale /
            // owner-drawn elements that throw.
            let _ = unsafe { el.GetCurrentPropertyValue(windows::Win32::UI::Accessibility::UIA_ControlTypePropertyId) };
            let enabled = unsafe { el.CurrentIsEnabled().map(|b| b.as_bool()).unwrap_or(false) };
            let offscreen =
                unsafe { el.CurrentIsOffscreen().map(|b| b.as_bool()).unwrap_or(true) };
            if !enabled || offscreen {
                continue;
            }
            let rect = unsafe { el.CurrentBoundingRectangle() }.unwrap_or_default();
            if rect.right - rect.left < 4 || rect.bottom - rect.top < 4 {
                continue;
            }
            let is_password = unsafe { el.CurrentIsPassword().map(|b| b.as_bool()).unwrap_or(false) };
            scan.edits.push(EditInfo {
                element: el,
                is_password,
                rect,
            });
        }
        scan
    }

    fn window_bounds(hwnd: HWND) -> Option<RECT> {
        let mut r = RECT::default();
        unsafe { GetWindowRect(hwnd, &mut r).ok()? };
        if r.right <= r.left || r.bottom <= r.top {
            None
        } else {
            Some(r)
        }
    }

    fn rect_area(r: &RECT) -> i64 {
        let w = (r.right - r.left).max(0) as i64;
        let h = (r.bottom - r.top).max(0) as i64;
        w.saturating_mul(h)
    }

    fn rect_center_inside(inner: &RECT, outer: &RECT) -> bool {
        let cx = inner.left + (inner.right - inner.left) / 2;
        let cy = inner.top + (inner.bottom - inner.top) / 2;
        cx >= outer.left && cx <= outer.right && cy >= outer.top && cy <= outer.bottom
    }

    /// Choose a usable custom password container inside the target window. A
    /// container covering most of the window is rejected so that a wrapper
    /// group is never clicked by mistake.
    fn pick_custom_password_box<'a>(
        boxes: &'a [PasswordBoxInfo],
        window: &RECT,
    ) -> Option<&'a PasswordBoxInfo> {
        let warea = rect_area(window).max(1);
        let usable: Vec<&PasswordBoxInfo> = boxes
            .iter()
            .filter(|b| {
                let w = b.rect.right - b.rect.left;
                let h = b.rect.bottom - b.rect.top;
                w >= 40
                    && h >= 16
                    && w <= (window.right - window.left).max(0)
                    && h <= (window.bottom - window.top).max(0)
                    && rect_center_inside(&b.rect, window)
                    && rect_area(&b.rect).saturating_mul(100) <= warea.saturating_mul(35)
            })
            .collect();
        let is_input_like = |b: &PasswordBoxInfo| {
            b.class_lower.contains("input")
                || b.class_lower.contains("field")
                || b.class_lower.contains("edit")
                || b.class_lower.contains("box")
                || b.class_lower.contains("text")
        };
        let mut input_like: Vec<&PasswordBoxInfo> =
            usable.iter().copied().filter(|b| is_input_like(b)).collect();
        if !input_like.is_empty() {
            input_like.sort_by_key(|b| rect_area(&b.rect));
            return input_like.into_iter().next();
        }
        usable.into_iter().next()
    }

    /// Nearest non-password edit above the custom password box (treated as the
    /// account field); otherwise the closest non-password edit vertically.
    fn pick_username_edit<'a>(edits: &'a [EditInfo], pw: &RECT) -> Option<&'a EditInfo> {
        let non_pw: Vec<&EditInfo> = edits.iter().filter(|e| !e.is_password).collect();
        if non_pw.is_empty() {
            return None;
        }
        let mut best: Option<&EditInfo> = None;
        let mut best_bottom = i32::MIN;
        for e in &non_pw {
            if e.rect.bottom <= pw.top + 10 && e.rect.bottom > best_bottom {
                best = Some(e);
                best_bottom = e.rect.bottom;
            }
        }
        if best.is_some() {
            return best;
        }
        non_pw.into_iter().min_by_key(|e| {
            if e.rect.bottom < pw.top {
                pw.top - e.rect.bottom
            } else if e.rect.top > pw.bottom {
                e.rect.top - pw.bottom
            } else {
                0
            }
        })
    }

    /// Chromium/Electron expose their accessibility tree through a child window
    /// of class `Chrome_RenderWidgetHostHWND`; asking UIA for that child wakes
    /// the renderer, and the tree fills in asynchronously.
    fn chrome_render_host_children(target: HWND) -> Vec<HWND> {
        unsafe extern "system" fn collect(child: HWND, lparam: LPARAM) -> BOOL {
            let hosts = &mut *(lparam.0 as *mut Vec<HWND>);
            let mut buf = [0u16; 64];
            let n = unsafe { GetClassNameW(child, &mut buf) };
            if n > 0 {
                let cls = String::from_utf16_lossy(&buf[..n as usize]);
                if cls.eq_ignore_ascii_case("Chrome_RenderWidgetHostHWND") {
                    hosts.push(child);
                }
            }
            BOOL(1)
        }
        let mut hosts: Vec<HWND> = Vec::new();
        unsafe {
            let _ = EnumChildWindows(
                Some(target),
                Some(collect),
                LPARAM((&mut hosts as *mut Vec<HWND>) as isize),
            );
        }
        hosts
    }

    fn send_input_key(vk: VIRTUAL_KEY, up: bool) -> u32 {
        let scan = unsafe { MapVirtualKeyW(vk.0 as u32, MAPVK_VK_TO_VSC) } as u16;
        let input = INPUT {
            r#type: INPUT_KEYBOARD,
            Anonymous: INPUT_0 {
                ki: KEYBDINPUT {
                    wVk: vk,
                    wScan: scan,
                    dwFlags: if up {
                        KEYEVENTF_KEYUP
                    } else {
                        KEYBD_EVENT_FLAGS(0)
                    },
                    time: 0,
                    dwExtraInfo: 0,
                },
            },
        };
        unsafe { SendInput(&[input], std::mem::size_of::<INPUT>() as i32) }
    }

    /// Send one key with optional Shift/Ctrl/Alt modifiers (bits 1/2/4 as
    /// returned by `VkKeyScanExW`). Returns false if Windows blocked the input.
    fn send_key_combo(vk: VIRTUAL_KEY, mods: u8) -> bool {
        let mut downs: Vec<VIRTUAL_KEY> = Vec::new();
        if mods & 1 != 0 {
            downs.push(VK_SHIFT);
        }
        if mods & 2 != 0 {
            downs.push(VK_CONTROL);
        }
        if mods & 4 != 0 {
            downs.push(VK_MENU);
        }
        let expected = (downs.len() * 2 + 2) as u32;
        let mut sent = 0u32;
        for m in &downs {
            sent += send_input_key(*m, false);
        }
        sent += send_input_key(vk, false);
        sent += send_input_key(vk, true);
        for m in downs.iter().rev() {
            sent += send_input_key(*m, true);
        }
        sent == expected
    }

    fn build_key_plan(password: &str, layout: HKL) -> Option<Vec<(VIRTUAL_KEY, u8)>> {
        if !is_vk_typeable_password(password) {
            return None;
        }
        let mut plan = Vec::with_capacity(password.len());
        for ch in password.chars() {
            let mapped = unsafe { VkKeyScanExW(ch as u16, layout) };
            if mapped < 0 {
                return None;
            }
            let vk = (mapped & 0xFF) as u16;
            let mods = ((mapped >> 8) & 0xFF) as u8;
            if vk == 0 || (mods & 0xF8) != 0 {
                return None;
            }
            plan.push((VIRTUAL_KEY(vk), mods & 0x07));
        }
        if plan.is_empty() {
            None
        } else {
            Some(plan)
        }
    }

    fn click_point(x: i32, y: i32) {
        unsafe {
            let _ = SetCursorPos(x, y);
            std::thread::sleep(Duration::from_millis(90));
            mouse_event(MOUSEEVENTF_LEFTDOWN, 0, 0, 0, 0);
            std::thread::sleep(Duration::from_millis(40));
            mouse_event(MOUSEEVENTF_LEFTUP, 0, 0, 0, 0);
        }
    }

    fn foreground_pid_matches(target_pid: u32) -> bool {
        unsafe {
            let fg = GetForegroundWindow();
            if fg.0.is_null() {
                return false;
            }
            let mut pid: u32 = 0;
            GetWindowThreadProcessId(fg, Some(&mut pid));
            pid == target_pid
        }
    }

    fn ensure_foreground(target: HWND, target_pid: u32) -> bool {
        if foreground_pid_matches(target_pid) {
            return true;
        }
        unsafe {
            if IsIconic(target).as_bool() {
                let _ = ShowWindow(target, SW_RESTORE);
            }
            let fg = GetForegroundWindow();
            let cur = GetCurrentThreadId();
            let mut fg_pid: u32 = 0;
            let fg_thread = if !fg.0.is_null() {
                GetWindowThreadProcessId(fg, Some(&mut fg_pid))
            } else {
                0
            };
            let attached =
                fg_thread != 0 && fg_thread != cur && AttachThreadInput(cur, fg_thread, true).as_bool();
            let _ = BringWindowToTop(target);
            let _ = SetForegroundWindow(target);
            if attached {
                let _ = AttachThreadInput(cur, fg_thread, false);
            }
            std::thread::sleep(Duration::from_millis(150));
        }
        foreground_pid_matches(target_pid)
    }

    /// Focus is safe for typing only when an `Edit` control of the target
    /// process owns it (QQ moves focus to its hidden native `QQEdit`).
    fn target_focus_ok(target_pid: u32, automation: &IUIAutomation) -> bool {
        unsafe {
            let fg = GetForegroundWindow();
            if fg.0.is_null() {
                return false;
            }
            let mut fg_pid: u32 = 0;
            let fg_thread = GetWindowThreadProcessId(fg, Some(&mut fg_pid));
            if fg_pid != target_pid || fg_thread == 0 {
                return false;
            }
            let mut gti = GUITHREADINFO {
                cbSize: std::mem::size_of::<GUITHREADINFO>() as u32,
                ..Default::default()
            };
            if GetGUIThreadInfo(fg_thread, &mut gti).is_ok() {
                let focus = if !gti.hwndFocus.0.is_null() {
                    gti.hwndFocus
                } else {
                    fg
                };
                let mut fpid: u32 = 0;
                GetWindowThreadProcessId(focus, Some(&mut fpid));
                if fpid == target_pid {
                    let mut buf = [0u16; 64];
                    let n = GetClassNameW(focus, &mut buf);
                    if n > 0
                        && String::from_utf16_lossy(&buf[..n as usize]).eq_ignore_ascii_case("Edit")
                    {
                        return true;
                    }
                }
            }
            if let Ok(focused) = automation.GetFocusedElement() {
                let pid = focused.CurrentProcessId().unwrap_or(0) as u32;
                let ct = focused.CurrentControlType().unwrap_or_default();
                if pid == target_pid && ct == UIA_EditControlTypeId {
                    return true;
                }
            }
            false
        }
    }

    /// Fallback for self-drawn password boxes (e.g. QQ's Electron login
    /// window): the account field is filled through UIA, then the password box
    /// is clicked and the password is typed as virtual-key input after verifying
    /// that an `Edit` of the target process has focus.
    #[allow(clippy::too_many_arguments)]
    fn fill_custom_password_login(
        target: HWND,
        target_pid: u32,
        automation: &IUIAutomation,
        pw_box: &PasswordBoxInfo,
        edits: &[EditInfo],
        username: &str,
        password: &str,
        exe: &str,
    ) -> Result<FillReport, (String, String)> {
        let layout = unsafe { GetKeyboardLayout(GetWindowThreadProcessId(target, None)) };
        let plan = build_key_plan(password, layout).ok_or_else(|| {
            (
                "set_failed".to_string(),
                format!(
                    "{} 的密码框为程序自绘控件，只能自动输入由英文、数字和常见符号组成的密码；当前密码包含无法自动键入的字符，请手动输入",
                    exe
                ),
            )
        })?;

        let mut filled_username = false;
        if !username.is_empty() {
            if let Some(ui) = pick_username_edit(edits, &pw_box.rect) {
                if set_edit_value(&ui.element, username).is_ok() {
                    filled_username = true;
                }
            }
        }

        if !ensure_foreground(target, target_pid) {
            return Err((
                "no_fields".to_string(),
                format!(
                    "无法切换到 {} 的登录窗口：请先点击 {} 窗口使其位于前台，再重新触发桌面软件自动填充",
                    exe, exe
                ),
            ));
        }

        let cx = pw_box.rect.left + (pw_box.rect.right - pw_box.rect.left) / 2;
        let cy = pw_box.rect.top + (pw_box.rect.bottom - pw_box.rect.top) / 2;
        let mut focused = false;
        for _ in 0..2 {
            click_point(cx, cy);
            std::thread::sleep(Duration::from_millis(240));
            if target_focus_ok(target_pid, automation) {
                focused = true;
                break;
            }
        }
        if !focused {
            return Err((
                "set_failed".to_string(),
                format!(
                    "无法聚焦 {} 的密码输入框：请确认当前显示的是账密登录界面（不是扫码或短信登录），且没有其它窗口遮挡后重试",
                    exe
                ),
            ));
        }

        // Replace any existing content (Ctrl+A, Delete).
        let _ = send_key_combo(VK_A, 2);
        std::thread::sleep(Duration::from_millis(70));
        let _ = send_key_combo(VK_DELETE, 0);
        std::thread::sleep(Duration::from_millis(90));
        if !target_focus_ok(target_pid, automation) {
            return Err((
                "set_failed".to_string(),
                format!("{} 的密码输入框失去焦点，已取消填充", exe),
            ));
        }
        for (i, (vk, mods)) in plan.iter().enumerate() {
            if i > 0 && i % 4 == 0 && !target_focus_ok(target_pid, automation) {
                return Err((
                    "set_failed".to_string(),
                    format!("{} 的密码输入框失去焦点，已停止输入，请检查后重试", exe),
                ));
            }
            if !send_key_combo(*vk, *mods) {
                return Err((
                    "set_failed".to_string(),
                    format!(
                        "无法向 {} 输入密码：目标程序可能以管理员身份运行，Windows 会阻止自动输入（UIPI）",
                        exe
                    ),
                ));
            }
            std::thread::sleep(Duration::from_millis(32));
        }
        std::thread::sleep(Duration::from_millis(90));
        Ok(FillReport {
            form: "login".to_string(),
            filled_username,
            filled_password: true,
        })
    }

    /// Fill the foreground window `hwnd` using UI Automation. Never logs or
    /// returns the credentials. Returns `(code, message)` on failure.
    pub fn fill_window(
        hwnd: isize,
        username: &str,
        password: &str,
        exe: &str,
    ) -> Result<FillReport, (String, String)> {
        if hwnd == 0 || password.is_empty() {
            return Err(("bad_request".to_string(), "没有可填充的密码".to_string()));
        }
        let _com = ComGuard::new();
        let target = root_of(HWND(hwnd as *mut c_void));
        let mut target_pid: u32 = 0;
        unsafe {
            GetWindowThreadProcessId(target, Some(&mut target_pid));
        }
        let automation: IUIAutomation =
            unsafe { CoCreateInstance(&CUIAutomation, None, CLSCTX_INPROC_SERVER) }.map_err(
                |e| {
                    (
                        "uia_unavailable".to_string(),
                        format!("无法初始化 Windows UI Automation：{}", e.message()),
                    )
                },
            )?;
        let root = unsafe { automation.ElementFromHandle(target) }.map_err(|_| {
            if !is_elevated() && matches!(process_elevation(target_pid), Some(true) | None) {
                elevated_target_err(exe)
            } else {
                (
                    "no_target".to_string(),
                    format!("无法读取程序 {} 的窗口控件（程序可能已关闭或正在以管理员身份运行）", exe),
                )
            }
        })?;
        let bounds = window_bounds(target);
        let has_password_field = |scan: &TreeScan| -> bool {
            scan.edits.iter().any(|e| e.is_password)
                || bounds
                    .as_ref()
                    .map(|b| pick_custom_password_box(&scan.password_boxes, b).is_some())
                    .unwrap_or(false)
        };
        let mut scan = scan_tree(&root, &automation);
        if !has_password_field(&scan) {
            // A non-elevated process cannot inspect or fill windows running at a
            // higher integrity level (Windows UIPI). Report that explicitly
            // instead of the generic "no password field" message.
            let self_elevated = is_elevated();
            if !self_elevated && matches!(process_elevation(target_pid), Some(true) | None) {
                return Err(elevated_target_err(exe));
            }
            // Chromium/Electron (QQ and friends): wake the render host child so
            // the renderer builds its accessibility tree, then poll briefly
            // because the tree is serialized asynchronously.
            for host in chrome_render_host_children(target) {
                let deadline = Instant::now() + Duration::from_millis(2000);
                loop {
                    if let Ok(hroot) = unsafe { automation.ElementFromHandle(host) } {
                        let hs = scan_tree(&hroot, &automation);
                        if has_password_field(&hs) {
                            scan = hs;
                            break;
                        }
                        scan = hs;
                    }
                    if Instant::now() >= deadline {
                        break;
                    }
                    std::thread::sleep(Duration::from_millis(140));
                }
                if has_password_field(&scan) {
                    break;
                }
            }
        }

        let pw_positions: Vec<usize> = scan
            .edits
            .iter()
            .enumerate()
            .filter(|(_, e)| e.is_password)
            .map(|(i, _)| i)
            .collect();
        if pw_positions.is_empty() {
            if let Some(b) = bounds.as_ref() {
                if let Some(pw_box) = pick_custom_password_box(&scan.password_boxes, b) {
                    return fill_custom_password_login(
                        target,
                        target_pid,
                        &automation,
                        pw_box,
                        &scan.edits,
                        username,
                        password,
                        exe,
                    );
                }
            }
            return Err((
                "no_fields".to_string(),
                format!(
                    "在 {} 中没有找到可填充的密码输入框：请确认当前显示的是登录窗口（部分自绘界面、游戏或需要管理员权限的程序无法自动填充）",
                    exe
                ),
            ));
        }

        let change_form = pw_positions.len() >= 2;
        let pw_idx = pw_positions[0];

        if change_form {
            // Change-password form: fill the current-password (first) field only.
            set_edit_value(&scan.edits[pw_idx].element, password).map_err(|msg| {
                (
                    "set_failed".to_string(),
                    format!("无法写入 {} 的密码框：{}（如目标程序以管理员身份运行，自动填充会被 Windows 拦截）", exe, msg),
                )
            })?;
            return Ok(FillReport {
                form: "change".to_string(),
                filled_username: false,
                filled_password: true,
            });
        }

        // Login form: nearest preceding non-password edit is treated as the username field.
        let user_idx = (0..pw_idx).rev().find(|&i| !scan.edits[i].is_password);
        let mut filled_username = false;
        if let Some(ui) = user_idx {
            if !username.is_empty() && set_edit_value(&scan.edits[ui].element, username).is_ok() {
                filled_username = true;
            }
        }
        set_edit_value(&scan.edits[pw_idx].element, password).map_err(|msg| {
            (
                "set_failed".to_string(),
                format!("无法写入 {} 的密码框：{}（如目标程序以管理员身份运行，自动填充会被 Windows 拦截）", exe, msg),
            )
        })?;
        Ok(FillReport {
            form: "login".to_string(),
            filled_username,
            filled_password: true,
        })
    }
}

// ---------------------------------------------------------------------------
// Wire the platform threads (the module functions above are cfg-gated inside)
// ---------------------------------------------------------------------------

#[cfg(windows)]
fn tracker_loop() {
    win::tracker_loop();
}

#[cfg(windows)]
fn hotkey_loop() {
    win::hotkey_loop();
}

#[cfg(test)]
mod tests {
    use super::*;

    const NOW: &str = "2026-12-29T10:00:00+08:00";

    fn item(id: &str, title: &str, user: &str, pw: &str, url: &str, procs: &[&str]) -> Value {
        json!({
            "id": id,
            "title": title,
            "username": user,
            "password": pw,
            "url": url,
            "notes": "",
            "categoryId": "cat-games",
            "tags": [],
            "favorite": false,
            "customFields": [],
            "desktopProcesses": procs,
            "createdAt": "2026-01-01T00:00:00+08:00",
            "updatedAt": "2026-01-01T00:00:00+08:00",
            "passwordUpdatedAt": "2026-01-01T00:00:00+08:00",
            "lastUsedAt": null,
            "deletedAt": null,
            "expireAt": null,
        })
    }

    fn vault(items: Vec<Value>) -> Value {
        json!({
            "schemaVersion": 1,
            "vaultName": "test",
            "items": items,
            "categories": [],
            "templates": [],
            "tags": [],
            "settings": {},
            "meta": {},
        })
    }

    #[test]
    fn normalize_process_name_strips_paths_and_adds_exe() {
        assert_eq!(normalize_process_name("Steam.EXE"), "steam.exe");
        assert_eq!(normalize_process_name("steam"), "steam.exe");
        assert_eq!(
            normalize_process_name("\"C:\\Program Files\\App\\My App.exe\""),
            "my app.exe"
        );
        assert_eq!(normalize_process_name("  "), "");
        assert_eq!(normalize_process_name(r"D:/Tools/WeChat"), "wechat.exe");
    }

    #[test]
    fn host_auto_tokens_returns_brand_label() {
        assert_eq!(host_auto_tokens("https://www.steamcommunity.com/login"), vec!["steamcommunity"]);
        assert_eq!(host_auto_tokens("https://qq.com"), vec!["qq"]);
        assert_eq!(host_auto_tokens("https://www.taobao.com"), vec!["taobao"]);
        assert_eq!(host_auto_tokens("https://login.example.com.cn"), vec!["example"]);
        assert!(host_auto_tokens("http://127.0.0.1:8080").is_empty());
        assert!(host_auto_tokens("").is_empty());
    }

    #[test]
    fn auto_match_handles_generic_process_names() {
        assert!(process_auto_matches("steam.exe", &["steamcommunity".to_string()]));
        assert!(process_auto_matches("qq.exe", &["qq".to_string()]));
        assert!(process_auto_matches("taobao.exe", &["taobao".to_string()]));
        assert!(!process_auto_matches("app.exe", &["whatsapp".to_string()]));
        assert!(!process_auto_matches("electron.exe", &["discord".to_string()]));
        assert!(!process_auto_matches("chrome.exe", &["google".to_string()]));
    }

    #[test]
    fn desktop_matches_prefers_explicit_and_respects_explicit_override() {
        let mut a = item("a", "Steam", "alice", "pw-a", "https://store.steampowered.com", &[]);
        a["lastUsedAt"] = json!("2026-12-20T00:00:00+08:00");
        let mut b = item("b", "Explicit", "bob", "pw-b", "https://example.com", &["steam.exe"]);
        b["lastUsedAt"] = json!("2026-12-01T00:00:00+08:00");
        // Explicitly bound to another app: must NOT be auto-matched by URL.
        let c = item("c", "Other", "carol", "pw-c", "https://steamcommunity.com", &["other.exe"]);
        // Deleted / expired / empty password are ignored.
        let mut d = item("d", "Deleted", "d", "pw-d", "https://steamcommunity.com", &["steam.exe"]);
        d["deletedAt"] = json!("2026-12-01T00:00:00+08:00");
        let mut e = item("e", "Expired", "e", "pw-e", "https://steamcommunity.com", &["steam.exe"]);
        e["expireAt"] = json!("2026-12-01");
        let f = item("f", "EmptyPw", "f", "", "https://steamcommunity.com", &["steam.exe"]);
        let data = vault(vec![a, b, c, d, e, f]);

        let matches = desktop_matches_for_process(&data, "C:\\Games\\Steam.exe", NOW);
        let ids: Vec<&str> = matches.iter().map(|m| m["id"].as_str().unwrap()).collect();
        // Explicit binding sorts before auto match even though it was used less recently.
        assert_eq!(ids, vec!["b", "a"]);
        assert_eq!(matches[0]["explicit"], true);
        assert_eq!(matches[1]["explicit"], false);
        assert_eq!(matches[1]["password"], "pw-a");
        // No explicit entry for Notepad.
        assert!(desktop_matches_for_process(&data, "notepad.exe", NOW).is_empty());
        // Same process list keeps only the explicit item for "other.exe".
        let other = desktop_matches_for_process(&data, "other", NOW);
        let other_ids: Vec<&str> = other.iter().map(|m| m["id"].as_str().unwrap()).collect();
        assert_eq!(other_ids, vec!["c"]);
    }

    #[test]
    fn custom_password_box_class_and_ascii_password_helpers() {
        assert!(looks_like_custom_password_box("login-input password-input nt-win-password"));
        assert!(looks_like_custom_password_box("Password-Field"));
        assert!(!looks_like_custom_password_box("q-button login-btn"));
        assert!(!looks_like_custom_password_box("forgot-password-link"));
        assert!(!looks_like_custom_password_box("password-strength-meter"));
        assert!(!looks_like_custom_password_box("toggle-password-eye"));

        assert!(is_vk_typeable_password("Vbx#Pass!42"));
        assert!(is_vk_typeable_password("abc 123~"));
        assert!(!is_vk_typeable_password(""));
        assert!(!is_vk_typeable_password("密码abc"));
        assert!(!is_vk_typeable_password("pass\tword"));
    }

    #[test]
    fn parse_hotkey_accepts_canonical_and_variants() {
        let d = parse_hotkey("Ctrl+Alt+F").unwrap();
        assert_eq!((d.mods, d.vk, d.label.as_str()), (0x2 | 0x1, 0x46, "Ctrl+Alt+F"));
        let l = parse_hotkey("  control + shift + g ").unwrap();
        assert_eq!((l.mods, l.vk, l.label.as_str()), (0x2 | 0x4, 0x47, "Ctrl+Shift+G"));
        let a = parse_hotkey("Alt+Win+F12").unwrap();
        assert_eq!((a.mods, a.vk, a.label.as_str()), (0x1 | 0x8, 0x7B, "Alt+Win+F12"));
        let w = parse_hotkey("windows+ctrl+0").unwrap();
        assert_eq!((w.mods, w.vk, w.label.as_str()), (0x8 | 0x2, 0x30, "Ctrl+Win+0"));
        let f = parse_hotkey("Ctrl+F24").unwrap();
        assert_eq!((f.vk, f.label.as_str()), (0x87, "Ctrl+F24"));
        let dup = parse_hotkey("Ctrl+Control+Alt+X").unwrap();
        assert_eq!(dup.label, "Ctrl+Alt+X");
    }

    #[test]
    fn parse_hotkey_rejects_invalid_inputs() {
        for bad in [
            "",
            "F",
            "Ctrl+Alt",
            "Ctrl+Alt+F+1",
            "Ctrl+Alt+?",
            "Ctrl+Alt+F25",
            "Ctrl+Alt+F0",
            "Ctrl++F",
            "Ctrl+Alt+F1+",
            "Alt+Shift",
            "F13",
            "Ctrl+Alt+Ctrl+",
        ] {
            assert!(parse_hotkey(bad).is_err(), "expected error for {bad:?}");
        }
    }

    #[test]
    fn elevate_after_exit_pid_parses_only_valid_flag() {
        let a = |v: &[&str]| v.iter().map(|s| s.to_string()).collect::<Vec<_>>();
        assert_eq!(elevate_after_exit_pid(a(&["--elevate-after-exit", "1234"])), Some(1234));
        assert_eq!(elevate_after_exit_pid(a(&["--autostart", "--elevate-after-exit", "42"])), Some(42));
        assert_eq!(elevate_after_exit_pid(a(&["--elevate-after-exit", "0"])), None);
        assert_eq!(elevate_after_exit_pid(a(&["--elevate-after-exit", "abc"])), None);
        assert_eq!(elevate_after_exit_pid(a(&["--elevate-after-exit"])), None);
        assert_eq!(elevate_after_exit_pid(a(&["--autostart"])), None);
    }

    #[test]
    fn desktop_matches_sorts_by_last_used_then_updated() {
        let mut a = item("a", "A", "u", "pw", "https://foo.com", &["tool.exe"]);
        a["lastUsedAt"] = json!("2026-12-28T00:00:00+08:00");
        let mut b = item("b", "B", "u", "pw", "https://foo.com", &["tool.exe"]);
        b["lastUsedAt"] = json!("2026-12-27T00:00:00+08:00");
        let mut c = item("c", "C", "u", "pw", "https://foo.com", &["tool.exe"]);
        c["lastUsedAt"] = Value::Null;
        c["updatedAt"] = json!("2026-12-28T12:00:00+08:00");
        let data = vault(vec![c, b, a]);
        let ids: Vec<String> = desktop_matches_for_process(&data, "tool", NOW)
            .iter()
            .map(|m| m["id"].as_str().unwrap().to_string())
            .collect();
        assert_eq!(ids, vec!["a", "b", "c"]);
    }
}
