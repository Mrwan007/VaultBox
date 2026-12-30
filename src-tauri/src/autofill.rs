//! Browser-extension autofill bridge (desktop, Windows).
//!
//! The Chrome/Edge MV3 extension talks to a per-user Chrome "Native Messaging"
//! host named `com.vaultbox.autofill`. Chrome launches this very executable
//! (`VaultBox.exe chrome-extension://<id>/`) in a headless stdio mode, which
//! forwards the requests over a current-user-only Windows named pipe to the
//! running VaultBox instance. Nothing here opens a TCP port or touches the
//! internet: the only channel is the local named pipe
//! `\\.\pipe\vaultbox-autofill-<hash of data dir>`.
//!
//! Besides the pipe server, this module embeds the extension files (exported
//! to `<data_dir>/extension`), writes the native-host manifest and registers
//! it for Chrome and Edge under HKCU, and keeps the poll/undo bookkeeping the
//! frontend uses to stay in sync with backend-side password updates.

use std::collections::{HashMap, VecDeque};
use std::io::{self, Read, Write};
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Arc, Mutex};

use serde_json::{json, Value};
use sha2::{Digest, Sha256};
use tauri::Manager;

use crate::crypto;
use crate::storage;
use crate::Inner;

pub const NATIVE_HOST_NAME: &str = "com.vaultbox.autofill";
pub const EXTENSION_ID: &str = "nelfdhcmfpbiclnmfagpoekpmigfdjlh";
pub const EXTENSION_ORIGIN: &str = "chrome-extension://nelfdhcmfpbiclnmfagpoekpmigfdjlh/";
pub const MAX_PASSWORD_HISTORY: usize = 20;

const BRIDGE_FILE: &str = "bridge.json";
const NATIVE_MANIFEST_FILE: &str = "native-host.json";
const EXTENSION_DIR: &str = "extension";
const CHROME_KEY: &str = r"Software\Google\Chrome\NativeMessagingHosts\com.vaultbox.autofill";
const EDGE_KEY: &str = r"Software\Microsoft\Edge\NativeMessagingHosts\com.vaultbox.autofill";

const MAX_PIPE_MESSAGE: usize = 16 * 1024 * 1024;
const MAX_EVENTS: usize = 100;
const MAX_UNDO: usize = 100;

/// Extension source files, compiled into the executable so a single
/// `VaultBox.exe` is enough to install the bridge.
const EXT_FILES: &[(&str, &[u8])] = &[
    (
        "manifest.json",
        include_bytes!("../../browser-extension/manifest.json"),
    ),
    (
        "background.js",
        include_bytes!("../../browser-extension/background.js"),
    ),
    (
        "content.js",
        include_bytes!("../../browser-extension/content.js"),
    ),
    (
        "popup.html",
        include_bytes!("../../browser-extension/popup.html"),
    ),
    (
        "popup.js",
        include_bytes!("../../browser-extension/popup.js"),
    ),
    (
        "icons/icon16.png",
        include_bytes!("../../browser-extension/icons/icon16.png"),
    ),
    (
        "icons/icon32.png",
        include_bytes!("../../browser-extension/icons/icon32.png"),
    ),
    (
        "icons/icon48.png",
        include_bytes!("../../browser-extension/icons/icon48.png"),
    ),
    (
        "icons/icon128.png",
        include_bytes!("../../browser-extension/icons/icon128.png"),
    ),
];

// ---------------------------------------------------------------------------
// Paths / environment
// ---------------------------------------------------------------------------

fn env_data_dir() -> Option<PathBuf> {
    let raw = std::env::var("VAULTBOX_DATA_DIR").ok()?;
    let trimmed = raw.trim();
    if trimmed.is_empty() {
        None
    } else {
        Some(PathBuf::from(trimmed))
    }
}

/// Data directory used by the running app (`VAULTBOX_DATA_DIR` overrides the
/// default `%APPDATA%\com.vaultbox.app`).
pub fn resolve_app_data_dir(app: &tauri::App) -> PathBuf {
    if let Some(dir) = env_data_dir() {
        return dir;
    }
    app.path()
        .app_data_dir()
        .unwrap_or_else(|_| PathBuf::from("."))
}

/// Data directory the native-messaging host should look in. It has no Tauri
/// context, so it mirrors the app: env override, then `%APPDATA%`.
fn native_data_dir() -> Option<PathBuf> {
    if let Some(dir) = env_data_dir() {
        return Some(dir);
    }
    let appdata = std::env::var_os("APPDATA")?;
    Some(PathBuf::from(appdata).join("com.vaultbox.app"))
}

/// Deterministic pipe name for a data directory (so test instances with a
/// different `VAULTBOX_DATA_DIR` never collide with the real vault).
pub fn pipe_name_for(data_dir: &Path) -> String {
    let key = data_dir.to_string_lossy().to_ascii_lowercase();
    let digest = Sha256::digest(key.as_bytes());
    let mut hex = String::with_capacity(16);
    for b in &digest[..4] {
        hex.push_str(&format!("{b:02x}"));
    }
    format!(r"\\.\pipe\vaultbox-autofill-{hex}")
}

// ---------------------------------------------------------------------------
// Pure helpers: host matching, timestamps, password history
// ---------------------------------------------------------------------------

/// Normalize a saved URL or a page hostname to the comparable host form:
/// lowercase, scheme/userinfo/port/path stripped, trailing dot and a single
/// leading `www.` removed. Returns `None` for non-http(s) URLs or garbage.
pub fn normalize_host(input: &str) -> Option<String> {
    let trimmed = input.trim();
    if trimmed.is_empty() {
        return None;
    }
    let lower = trimmed.to_ascii_lowercase();
    let rest: &str = if let Some(idx) = lower.find("://") {
        let scheme = &lower[..idx];
        if scheme != "http" && scheme != "https" {
            return None;
        }
        &lower[idx + 3..]
    } else {
        // No scheme: reject things like "javascript:alert(1)" or "mailto:a@b"
        // while accepting "example.com:8443/path".
        let authority_end = lower
            .find(|c| c == '/' || c == '?' || c == '#')
            .unwrap_or(lower.len());
        let authority_part = &lower[..authority_end];
        // Skip any userinfo ("user:pass@host") before looking for a port.
        let host_part = match authority_part.rfind('@') {
            Some(at) => &authority_part[at + 1..],
            None => authority_part,
        };
        if let Some(colon) = host_part.find(':') {
            let after = &host_part[colon + 1..];
            if after.is_empty() || !after.chars().all(|c| c.is_ascii_digit()) {
                return None;
            }
        }
        &lower[..]
    };
    let end = rest
        .find(|c| c == '/' || c == '?' || c == '#')
        .unwrap_or(rest.len());
    let mut authority = &rest[..end];
    if let Some(at) = authority.rfind('@') {
        authority = &authority[at + 1..];
    }
    let host = if authority.starts_with('[') {
        // IPv6 literal: keep the brackets, drop any :port after ']'.
        match authority.find(']') {
            Some(i) => &authority[..=i],
            None => return None,
        }
    } else {
        let port_at = authority.find(':').unwrap_or(authority.len());
        &authority[..port_at]
    };
    let host = host.trim_end_matches('.');
    let host = host.strip_prefix("www.").unwrap_or(host);
    if host.is_empty() || host.contains(char::is_whitespace) || host.contains('/') {
        return None;
    }
    Some(host.to_string())
}

/// A page host matches a saved host when they are equal, or the page is a
/// subdomain of the saved host on a label boundary.
pub fn host_matches(page_host: &str, saved_host: &str) -> bool {
    if page_host.is_empty() || saved_host.is_empty() {
        return false;
    }
    if page_host == saved_host {
        return true;
    }
    page_host.len() > saved_host.len()
        && page_host.ends_with(saved_host)
        && page_host.as_bytes()[page_host.len() - saved_host.len() - 1] == b'.'
}

fn str_of<'a>(v: &'a Value, key: &str) -> &'a str {
    v.get(key).and_then(|x| x.as_str()).unwrap_or("")
}

fn ts_of(raw: &str) -> i64 {
    chrono::DateTime::parse_from_rfc3339(raw.trim())
        .map(|d| d.timestamp())
        .unwrap_or(0)
}

/// Return a timestamp that is strictly greater than `prev` so the frontend's
/// `updatedAt`-based merge always accepts backend-side item edits.
fn next_timestamp(prev: Option<&str>, now: &str) -> String {
    if let Some(prev) = prev {
        if !prev.is_empty() && now <= prev {
            if let Ok(dt) = chrono::DateTime::parse_from_rfc3339(prev) {
                let next = dt + chrono::Duration::seconds(1);
                return next
                    .with_timezone(&chrono::Local)
                    .to_rfc3339_opts(chrono::SecondsFormat::Secs, false);
            }
        }
    }
    now.to_string()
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

fn autofill_enabled(data: &Value) -> bool {
    data.get("settings")
        .and_then(|s| s.get("autofillEnabled"))
        .and_then(|v| v.as_bool())
        .unwrap_or(true)
}

fn login_save_enabled(data: &Value) -> bool {
    data.get("settings")
        .and_then(|s| s.get("loginSaveEnabled"))
        .and_then(|v| v.as_bool())
        .unwrap_or(true)
}

fn normalize_history(v: Option<&Value>) -> Vec<Value> {
    let mut out = Vec::new();
    if let Some(arr) = v.and_then(|x| x.as_array()) {
        for e in arr {
            let pw = str_of(e, "password");
            if pw.is_empty() {
                continue;
            }
            let changed = str_of(e, "changedAt");
            out.push(json!({"password": pw, "changedAt": changed}));
        }
    }
    out
}

/// Push the retired password to the front of the history list and cap it.
fn push_history(existing: Option<&Value>, old_password: &str, at: &str) -> Vec<Value> {
    let mut list = normalize_history(existing);
    if !old_password.is_empty() {
        list.insert(0, json!({"password": old_password, "changedAt": at}));
    }
    list.truncate(MAX_PASSWORD_HISTORY);
    list
}

/// Active, non-expired items whose saved URL matches `domain`, sorted by most
/// recently used, then most recently updated, then title.
pub fn lookup_items(data: &Value, domain: &str, now_iso: &str) -> Vec<Value> {
    let now_ts = chrono::DateTime::parse_from_rfc3339(now_iso)
        .map(|d| d.timestamp())
        .unwrap_or_else(|_| chrono::Local::now().timestamp());
    let page_host = match normalize_host(domain) {
        Some(h) => h,
        None => return Vec::new(),
    };
    let items = match data.get("items").and_then(|v| v.as_array()) {
        Some(a) => a,
        None => return Vec::new(),
    };
    let mut found: Vec<(i64, i64, String, usize, Value)> = Vec::new();
    for (idx, it) in items.iter().enumerate() {
        if !is_active_item(it) || is_expired(it, now_ts) {
            continue;
        }
        let password = str_of(it, "password");
        if password.is_empty() {
            continue;
        }
        let saved_host = match normalize_host(str_of(it, "url")) {
            Some(h) => h,
            None => continue,
        };
        if !host_matches(&page_host, &saved_host) {
            continue;
        }
        let last_used = ts_of(str_of(it, "lastUsedAt"));
        let updated = ts_of(str_of(it, "updatedAt"));
        let title = str_of(it, "title").to_string();
        found.push((
            last_used,
            updated,
            title.clone(),
            idx,
            json!({
                "id": str_of(it, "id"),
                "title": title,
                "username": str_of(it, "username"),
                "password": password,
                "url": str_of(it, "url"),
            }),
        ));
    }
    found.sort_by(|a, b| {
        b.0.cmp(&a.0)
            .then_with(|| b.1.cmp(&a.1))
            .then_with(|| a.2.to_lowercase().cmp(&b.2.to_lowercase()))
            .then_with(|| a.3.cmp(&b.3))
    });
    found.into_iter().map(|x| x.4).collect()
}

// ---------------------------------------------------------------------------
// Pure helpers: password change + undo
// ---------------------------------------------------------------------------

pub(crate) struct ChangeParams {
    pub item_id: Option<String>,
    pub domain: String,
    pub url: String,
    pub username: Option<String>,
    pub old_password: String,
    pub new_password: String,
}

pub(crate) enum ChangeOutcome {
    Unchanged {
        item_id: String,
        title: String,
    },
    Changed {
        item_id: String,
        title: String,
        prev_item: Value,
        new_password: String,
        history_count: usize,
        updated_at: String,
    },
}

type OpError = (String, String);

fn op_err(code: &str, msg: &str) -> OpError {
    (code.to_string(), msg.to_string())
}

/// Apply a detected password change to the decrypted vault data in memory.
/// The caller persists the data when `Changed` is returned.
pub(crate) fn apply_change_to_data(
    data: &mut Value,
    p: &ChangeParams,
    now: &str,
) -> Result<ChangeOutcome, OpError> {
    if p.new_password.is_empty() {
        return Err(op_err("bad_request", "新密码为空"));
    }
    let page_host = normalize_host(&p.domain)
        .or_else(|| normalize_host(&p.url))
        .ok_or_else(|| op_err("bad_request", "域名无效"))?;
    let items = data
        .get_mut("items")
        .and_then(|v| v.as_array_mut())
        .ok_or_else(|| op_err("error", "保险库内容格式无效"))?;

    let chosen: Option<usize> = if let Some(id) = p.item_id.as_deref().filter(|s| !s.is_empty()) {
        let pos = items
            .iter()
            .position(|it| is_active_item(it) && str_of(it, "id") == id)
            .ok_or_else(|| op_err("not_found", "未找到对应的账号（可能已被删除）"))?;
        let saved_host = normalize_host(str_of(&items[pos], "url"))
            .ok_or_else(|| op_err("not_found", "该账号没有填写此网站的网址，未自动更新"))?;
        if !host_matches(&page_host, &saved_host) {
            return Err(op_err("not_found", "该账号保存的网址与当前网站不匹配，未自动更新"));
        }
        Some(pos)
    } else {
        let now_ts = ts_of(now);
        let mut cands: Vec<usize> = items
            .iter()
            .enumerate()
            .filter(|(_, it)| {
                if !is_active_item(it) || is_expired(it, now_ts) {
                    return false;
                }
                match normalize_host(str_of(it, "url")) {
                    Some(saved) => host_matches(&page_host, &saved),
                    None => false,
                }
            })
            .map(|(i, _)| i)
            .collect();
        if cands.is_empty() {
            return Err(op_err("not_found", "保险库中没有匹配此网站的账号"));
        }
        cands.sort_by(|&a, &b| {
            let ka = (
                ts_of(str_of(&items[a], "lastUsedAt")),
                ts_of(str_of(&items[a], "updatedAt")),
            );
            let kb = (
                ts_of(str_of(&items[b], "lastUsedAt")),
                ts_of(str_of(&items[b], "updatedAt")),
            );
            kb.0.cmp(&ka.0)
                .then_with(|| kb.1.cmp(&ka.1))
                .then_with(|| a.cmp(&b))
        });
        let want_user = p.username.as_deref().unwrap_or("").trim().to_lowercase();
        let exact = cands.iter().copied().find(|&i| {
            str_of(&items[i], "password") == p.old_password
                && (want_user.is_empty()
                    || str_of(&items[i], "username").trim().to_lowercase() == want_user)
        });
        let pw_only = cands
            .iter()
            .copied()
            .find(|&i| str_of(&items[i], "password") == p.old_password);
        match exact.or(pw_only) {
            Some(i) => Some(i),
            None => {
                return Err(op_err(
                    "conflict",
                    "网站上的当前密码与 VaultBox 中保存的不一致，未自动更新",
                ))
            }
        }
    };

    let idx = chosen.ok_or_else(|| op_err("not_found", "保险库中没有匹配此网站的账号"))?;
    let current_password = str_of(&items[idx], "password").to_string();
    let item_id = str_of(&items[idx], "id").to_string();
    let title = str_of(&items[idx], "title").to_string();
    if current_password != p.old_password {
        return Err(op_err(
            "conflict",
            "网站上的当前密码与 VaultBox 中保存的不一致，未自动更新",
        ));
    }
    if current_password == p.new_password {
        return Ok(ChangeOutcome::Unchanged { item_id, title });
    }

    let prev_item = items[idx].clone();
    let prev_updated = str_of(&items[idx], "updatedAt").to_string();
    let ts = next_timestamp(Some(&prev_updated), now);
    let history = push_history(prev_item.get("passwordHistory"), &current_password, &ts);
    let history_count = history.len();
    let obj = items[idx]
        .as_object_mut()
        .ok_or_else(|| op_err("error", "保险库内容格式无效"))?;
    obj.insert("password".to_string(), json!(p.new_password));
    obj.insert("passwordUpdatedAt".to_string(), json!(ts));
    obj.insert("updatedAt".to_string(), json!(ts));
    obj.insert("lastUsedAt".to_string(), json!(ts));
    obj.insert("passwordHistory".to_string(), Value::Array(history));

    Ok(ChangeOutcome::Changed {
        item_id,
        title,
        prev_item,
        new_password: p.new_password.clone(),
        history_count,
        updated_at: ts,
    })
}

/// Restore the item captured before an automatic password update. Fails when
/// the item vanished or was changed again after the automatic update.
pub(crate) fn apply_undo_to_data(
    data: &mut Value,
    item_id: &str,
    prev_item: &Value,
    expected_password: &str,
    now: &str,
) -> Result<(String, String, String), OpError> {
    let items = data
        .get_mut("items")
        .and_then(|v| v.as_array_mut())
        .ok_or_else(|| op_err("error", "保险库内容格式无效"))?;
    let pos = items
        .iter()
        .position(|it| is_active_item(it) && str_of(it, "id") == item_id)
        .ok_or_else(|| op_err("conflict", "账号已不存在或已被删除，无法撤销"))?;
    if str_of(&items[pos], "password") != expected_password {
        return Err(op_err(
            "conflict",
            "该账号的密码之后又被修改过，无法撤销这次自动更新",
        ));
    }
    let cur_updated = str_of(&items[pos], "updatedAt").to_string();
    let ts = next_timestamp(Some(&cur_updated), now);
    let mut restored = prev_item.clone();
    {
        let obj = restored
            .as_object_mut()
            .ok_or_else(|| op_err("error", "撤销记录无效"))?;
        obj.insert("updatedAt".to_string(), json!(ts));
    }
    let title = str_of(&restored, "title").to_string();
    items[pos] = restored;
    Ok((item_id.to_string(), title, ts))
}

// ---------------------------------------------------------------------------
// Pure helpers: login-success auto save / update + auto categorization
// ---------------------------------------------------------------------------

pub(crate) struct LoginSaveParams {
    pub domain: String,
    pub origin: String,
    pub username: String,
    pub title: String,
    pub password: String,
}

pub(crate) enum LoginSaveOutcome {
    /// Same account + same password already saved: only last-used timestamps bumped.
    Unchanged {
        item_id: String,
        title: String,
        updated_at: String,
    },
    Updated {
        item_id: String,
        title: String,
        prev_item: Value,
        new_password: String,
        history_count: usize,
        updated_at: String,
    },
    Created {
        item: Value,
        category_id: String,
        category_name: String,
        updated_at: String,
    },
}

/// Ordered heuristic rules used to auto-categorize a newly saved login.
/// The first category whose keyword appears in `<host> <page title>` wins.
const LOGIN_CATEGORY_RULES: &[(&str, &[&str])] = &[
    (
        "cat-email",
        &[
            "gmail", "outlook", "hotmail", "yahoo.", "protonmail", "proton.me", "icloud.com",
            "mail.qq.com", "mail.163.com", "mail.126.com", "126.com", "yeah.net", "zoho",
            "fastmail", "gmx.", "webmail", "邮箱", "邮件", "e-mail", "exmail",
        ],
    ),
    (
        "cat-finance",
        &[
            "paypal", "alipay", "支付宝", "微信支付", "微信钱包", "bank", "银行", "icbc",
            "ccb.com", "abchina", "boc.cn", "cmbchina", "bocom", "psbc", "citic", "spdb",
            "wallet", "钱包", "stripe", "wise.com", "visa", "mastercard", "amex", "证券",
            "基金", "保险", "理财", "信用卡", "网银", "ebank", "chase", "citi", "hsbc",
            "wellsfargo", "barclays", "santander", "schwab", "fidelity", "robinhood",
            "binance", "coinbase", "okx", "payoneer", "银联", "unionpay", "支付",
        ],
    ),
    (
        "cat-games",
        &[
            "steam", "steampowered", "epicgames", "unrealengine", "battle.net", "blizzard",
            "riotgames", "riot", "leagueoflegends", "genshin", "mihoyo", "hoyoverse",
            "hoyolab", "xbox", "playstation", "nintendo", "ubisoft", "ea.com", "origin.com",
            "wegame", "wargaming", "worldofwarcraft", "minecraft", "roblox", "taptap",
            "4399", "游戏", "game", "网咖", "顺网",
        ],
    ),
    (
        "cat-work",
        &[
            "slack", "teams", "microsoftonline", "office.com", "office365", "atlassian",
            "jira", "confluence", "dingtalk", "feishu", "larksuite", "lark", "wecom",
            "workday", "bamboohr", "okta", "企业", "工作", "钉钉", "飞书", "企业微信",
        ],
    ),
    (
        "cat-dev",
        &[
            "github", "gitlab", "bitbucket", "gitee", "aws.amazon", "console.aws", "azure",
            "cloudflare", "digitalocean", "heroku", "vercel", "netlify", "aliyun",
            "aliyuncs", "tencentcloud", "huaweicloud", "docker", "npmjs", "pypi",
            "stackoverflow", "coding.net", "开发者", "服务器", "代码", "云服务", "控制台",
            "gitee.com",
        ],
    ),
    (
        "cat-software",
        &[
            "microsoft.com", "apple.com", "adobe", "autodesk", "jetbrains", "vmware",
            "parallels", "microsoft 账户", "microsoft account", "软件", "授权", "激活",
        ],
    ),
    (
        "cat-social",
        &[
            "facebook", "instagram", "twitter", "x.com", "weibo", "zhihu", "douyin",
            "tiktok", "discord", "telegram", "whatsapp", "reddit", "bilibili", "tieba",
            "qq.com", "qzone", "douban", "xiaohongshu", "linkedin", "snapchat", "pinterest",
            "threads.net", "mastodon", "微信", "社交", "论坛", "贴吧", "微博", "抖音",
        ],
    ),
    (
        "cat-shopping",
        &[
            "amazon", "taobao", "tmall", "jd.com", "pinduoduo", "yangkeduo", "shopee", "ebay",
            "walmart", "aliexpress", "1688", "suning", "vip.com", "dangdang", "meituan",
            "ele.me", "ctrip", "trip.com", "booking.com", "airbnb", "拼多多", "淘宝", "天猫",
            "京东", "商城", "购物", "电商", "超市",
        ],
    ),
];

fn detect_login_category_id(text: &str) -> &'static str {
    let lower = text.to_lowercase();
    for (cat, keywords) in LOGIN_CATEGORY_RULES {
        if keywords.iter().any(|k| lower.contains(k)) {
            return cat;
        }
    }
    "cat-shopping"
}

/// Pick the detected category when it exists in the vault, else `cat-shopping`,
/// else the first category by `order`. Returns `(id, name)`.
fn pick_category(data: &Value, text: &str) -> (String, String) {
    let cats: Vec<&Value> = data
        .get("categories")
        .and_then(|v| v.as_array())
        .map(|a| a.iter().filter(|c| c.is_object()).collect())
        .unwrap_or_default();
    let wanted = detect_login_category_id(text);
    let find = |id: &str| cats.iter().find(|c| str_of(c, "id") == id).copied();
    let chosen = find(wanted)
        .or_else(|| find("cat-shopping"))
        .or_else(|| {
            cats.iter()
                .min_by_key(|c| c.get("order").and_then(|v| v.as_i64()).unwrap_or(i64::MAX))
                .copied()
        });
    match chosen {
        Some(c) => (str_of(c, "id").to_string(), str_of(c, "name").to_string()),
        None => (String::new(), String::new()),
    }
}

fn suggest_title(raw_title: &str, page_host: &str) -> String {
    let words = [
        "登录", "登陆", "注册", "首页", "sign in", "signin", "log in", "login", "log on",
        "sign up", "signup", "register", "home",
    ];
    for seg in raw_title.split(['|', '·', '•', '—', '–', '-', '_', ':', '：']) {
        let mut t = seg.trim().to_string();
        if t.chars().count() < 2 {
            continue;
        }
        let low = t.to_lowercase();
        if words.iter().any(|w| low == *w) {
            continue;
        }
        if words
            .iter()
            .any(|w| w.chars().count() >= 4 && low.starts_with(&format!("{w} ")))
        {
            continue;
        }
        // Strip a trailing "账号登录"/"Sign in" style suffix when real text remains.
        for suf in [
            "账号登录", "用户登录", "登录", "登陆", "sign in", "log in", "login",
        ] {
            if low.ends_with(suf) {
                let prefix_len = t.len() - suf.len();
                let prefix = t[..prefix_len]
                    .trim_end_matches(|c: char| c.is_whitespace() || "-·|_:：".contains(c));
                if prefix.chars().count() >= 2 {
                    t = prefix.to_string();
                }
                break;
            }
        }
        if t.chars().count() >= 2
            && !words.iter().any(|w| t.to_lowercase() == *w)
        {
            return t.chars().take(80).collect();
        }
    }
    let host = page_host.trim_start_matches("www.");
    let mut fallback = host.to_string();
    for prefix in [
        "login.", "accounts.", "account.", "auth.", "signin.", "passport.", "user.",
    ] {
        if let Some(rest) = host.strip_prefix(prefix) {
            if !rest.is_empty() {
                fallback = rest.to_string();
            }
            break;
        }
    }
    if fallback.is_empty() {
        "网站账号".to_string()
    } else {
        fallback.chars().take(60).collect()
    }
}

/// Build the default template fields for a category with empty values.
fn custom_fields_for_category(data: &Value, category_id: &str) -> Vec<Value> {
    if category_id.is_empty() {
        return Vec::new();
    }
    let tpl_id = data
        .get("categories")
        .and_then(|v| v.as_array())
        .and_then(|a| a.iter().find(|c| str_of(c, "id") == category_id))
        .map(|c| str_of(c, "templateId").to_string())
        .unwrap_or_default();
    if tpl_id.is_empty() {
        return Vec::new();
    }
    let fields = data
        .get("templates")
        .and_then(|v| v.as_array())
        .and_then(|a| a.iter().find(|t| str_of(t, "id") == tpl_id))
        .and_then(|t| t.get("fields"))
        .and_then(|v| v.as_array());
    let mut out = Vec::new();
    if let Some(fields) = fields {
        for f in fields {
            let ty = str_of(f, "type");
            let mut cf = json!({
                "id": str_of(f, "id"),
                "label": str_of(f, "label"),
                "type": if ty.is_empty() { "text" } else { ty },
                "value": "",
                "sensitive": f.get("sensitive").and_then(|v| v.as_bool()).unwrap_or(false),
            });
            if let Some(opts) = f.get("options").and_then(|v| v.as_array()) {
                cf["options"] = Value::Array(opts.clone());
            }
            out.push(cf);
        }
    }
    out
}

/// Apply a successful-login credential capture to the decrypted vault data.
/// Same host + same username (case-insensitive) updates that item's password
/// (old password → history); no match creates a new item in a heuristic
/// category; identical credentials only bump last-used timestamps.
pub(crate) fn apply_login_save_to_data(
    data: &mut Value,
    p: &LoginSaveParams,
    now: &str,
) -> Result<LoginSaveOutcome, OpError> {
    if p.password.is_empty() {
        return Err(op_err("bad_request", "密码为空"));
    }
    if p.password.chars().count() > 4096 {
        return Err(op_err("bad_request", "密码过长"));
    }
    let page_host = if !p.domain.trim().is_empty() {
        normalize_host(&p.domain).ok_or_else(|| op_err("bad_request", "域名无效"))?
    } else {
        normalize_host(&p.origin).ok_or_else(|| op_err("bad_request", "域名无效"))?
    };
    let username = p.username.trim().to_string();
    if username.chars().count() > 512 {
        return Err(op_err("bad_request", "用户名过长"));
    }
    let want_user = username.to_lowercase();
    let now_ts = ts_of(now);

    // Everything that reads `data` immutably happens before borrowing `items`.
    let cat_text = format!("{} {}", page_host, p.title.to_lowercase());
    let (category_id, category_name) = pick_category(data, &cat_text);
    let new_title = suggest_title(&p.title, &page_host);
    let origin = {
        let o = p.origin.trim();
        if (o.starts_with("http://") || o.starts_with("https://")) && normalize_host(o).is_some() {
            if o.ends_with('/') {
                o.to_string()
            } else {
                format!("{o}/")
            }
        } else {
            format!("https://{page_host}/")
        }
    };
    let custom_fields = custom_fields_for_category(data, &category_id);

    let items = data
        .get_mut("items")
        .and_then(|v| v.as_array_mut())
        .ok_or_else(|| op_err("error", "保险库内容格式无效"))?;

    let mut cands: Vec<usize> = items
        .iter()
        .enumerate()
        .filter(|(_, it)| {
            if !is_active_item(it) || is_expired(it, now_ts) {
                return false;
            }
            match normalize_host(str_of(it, "url")) {
                Some(saved) => host_matches(&page_host, &saved) || host_matches(&saved, &page_host),
                None => false,
            }
        })
        .map(|(i, _)| i)
        .collect();
    cands.sort_by(|&a, &b| {
        let ka = (
            ts_of(str_of(&items[a], "lastUsedAt")),
            ts_of(str_of(&items[a], "updatedAt")),
        );
        let kb = (
            ts_of(str_of(&items[b], "lastUsedAt")),
            ts_of(str_of(&items[b], "updatedAt")),
        );
        kb.0.cmp(&ka.0)
            .then_with(|| kb.1.cmp(&ka.1))
            .then_with(|| a.cmp(&b))
    });

    let chosen: Option<usize> = if !want_user.is_empty() {
        cands
            .iter()
            .copied()
            .find(|&i| str_of(&items[i], "username").trim().to_lowercase() == want_user)
    } else if cands.is_empty() {
        None
    } else if let Some(i) = cands
        .iter()
        .copied()
        .find(|&i| str_of(&items[i], "password") == p.password)
    {
        Some(i)
    } else if cands.len() == 1 {
        Some(cands[0])
    } else {
        return Err(op_err(
            "ambiguous",
            "该网站保存了多个账号，无法确定要更新哪一个；请在登录页填写用户名后重试",
        ));
    };

    if let Some(idx) = chosen {
        let current_password = str_of(&items[idx], "password").to_string();
        let item_id = str_of(&items[idx], "id").to_string();
        let title = str_of(&items[idx], "title").to_string();
        let prev_updated = str_of(&items[idx], "updatedAt").to_string();
        let ts = next_timestamp(Some(&prev_updated), now);
        if current_password == p.password {
            if let Some(obj) = items[idx].as_object_mut() {
                obj.insert("lastUsedAt".to_string(), json!(ts));
                obj.insert("updatedAt".to_string(), json!(ts));
            }
            return Ok(LoginSaveOutcome::Unchanged {
                item_id,
                title,
                updated_at: ts,
            });
        }
        let prev_item = items[idx].clone();
        let history = push_history(prev_item.get("passwordHistory"), &current_password, &ts);
        let history_count = history.len();
        let obj = items[idx]
            .as_object_mut()
            .ok_or_else(|| op_err("error", "保险库内容格式无效"))?;
        obj.insert("password".to_string(), json!(p.password));
        obj.insert("passwordUpdatedAt".to_string(), json!(ts));
        obj.insert("updatedAt".to_string(), json!(ts));
        obj.insert("lastUsedAt".to_string(), json!(ts));
        obj.insert("passwordHistory".to_string(), Value::Array(history));
        return Ok(LoginSaveOutcome::Updated {
            item_id,
            title,
            prev_item,
            new_password: p.password.clone(),
            history_count,
            updated_at: ts,
        });
    }

    // Different account / no saved item on this site: create a new entry.
    let ts = now.to_string();
    let item = json!({
        "id": format!("item-{}", uuid::Uuid::new_v4()),
        "title": new_title,
        "username": username,
        "password": p.password,
        "url": origin,
        "notes": "",
        "categoryId": category_id,
        "tags": [],
        "favorite": false,
        "customFields": custom_fields,
        "createdAt": ts,
        "updatedAt": ts,
        "passwordUpdatedAt": ts,
        "passwordHistory": [],
        "desktopProcesses": [],
        "lastUsedAt": ts,
        "deletedAt": null,
        "expireAt": null,
    });
    items.push(item.clone());
    Ok(LoginSaveOutcome::Created {
        item,
        category_id,
        category_name,
        updated_at: ts,
    })
}

// ---------------------------------------------------------------------------
// Bridge state
// ---------------------------------------------------------------------------

struct UndoRecord {
    item_id: String,
    prev_item: Value,
    new_password: String,
}

struct BridgeState {
    /// Monotonic counter bumped on every bridge-side change (including
    /// `fill_used`). Event `seq` values are the revision at which the event
    /// happened, so a poller passing its last seen `revision` as `since`
    /// receives exactly the events newer than that revision.
    revision: u64,
    events: VecDeque<Value>,
    snapshot: Option<Value>,
    changes: HashMap<String, UndoRecord>,
    token: String,
    pipe_name: String,
    last_bridge_at: Option<String>,
    enabled_cache: bool,
    login_save_cache: bool,
}

pub struct AutofillBridge {
    inner: Arc<Mutex<Inner>>,
    data_dir: PathBuf,
    vault_path: PathBuf,
    state: Mutex<BridgeState>,
    app: Mutex<Option<tauri::AppHandle>>,
    server_started: AtomicBool,
    pipe_running: AtomicBool,
}

fn err_json(code: &str, message: &str) -> Value {
    json!({"ok": false, "code": code, "error": message})
}

impl AutofillBridge {
    pub(crate) fn new(inner: Arc<Mutex<Inner>>, data_dir: PathBuf, vault_path: PathBuf) -> Self {
        let token = format!(
            "{}{}",
            uuid::Uuid::new_v4().simple(),
            uuid::Uuid::new_v4().simple()
        );
        let pipe_name = pipe_name_for(&data_dir);
        Self {
            inner,
            data_dir,
            vault_path,
            state: Mutex::new(BridgeState {
                revision: 0,
                events: VecDeque::new(),
                snapshot: None,
                changes: HashMap::new(),
                token,
                pipe_name,
                last_bridge_at: None,
                enabled_cache: true,
                login_save_cache: true,
            }),
            app: Mutex::new(None),
            server_started: AtomicBool::new(false),
            pipe_running: AtomicBool::new(false),
        }
    }

    pub fn set_app(&self, app: tauri::AppHandle) {
        if let Ok(mut slot) = self.app.lock() {
            *slot = Some(app);
        }
    }

    pub fn pipe_name(&self) -> String {
        self.state
            .lock()
            .map(|s| s.pipe_name.clone())
            .unwrap_or_default()
    }

    pub fn token(&self) -> String {
        self.state
            .lock()
            .map(|s| s.token.clone())
            .unwrap_or_default()
    }

    pub(crate) fn is_unlocked(&self) -> bool {
        self.inner
            .lock()
            .map(|g| g.session.is_some())
            .unwrap_or(false)
    }

    fn cached_enabled(&self) -> bool {
        self.state.lock().map(|s| s.enabled_cache).unwrap_or(true)
    }

    fn set_cached_enabled(&self, enabled: bool) {
        if let Ok(mut s) = self.state.lock() {
            s.enabled_cache = enabled;
        }
    }

    fn cached_login_save(&self) -> bool {
        self.state
            .lock()
            .map(|s| s.login_save_cache)
            .unwrap_or(true)
    }

    fn set_cached_login_save(&self, enabled: bool) {
        if let Ok(mut s) = self.state.lock() {
            s.login_save_cache = enabled;
        }
    }

    /// Vault locked (manual, tray, screen lock, restore): drop everything that
    /// contains decrypted secrets. `revision` stays monotonic so pollers never
    /// miss events across a lock/unlock cycle.
    pub fn on_locked(&self) {
        if let Ok(mut st) = self.state.lock() {
            st.snapshot = None;
            st.events.clear();
            st.changes.clear();
        }
    }

    fn load_with_dek(&self, dek: &[u8; 32]) -> Result<Value, String> {
        let env = storage::read_envelope(&self.vault_path)?;
        let raw = crypto::open_with_key(dek, &env.payload, crypto::AAD_PAYLOAD)
            .map_err(|_| "保险库数据解密失败，文件可能已损坏".to_string())?;
        serde_json::from_slice(&raw).map_err(|_| "保险库内容格式无效".to_string())
    }

    /// Merge bridge-applied item changes that the frontend has not observed
    /// yet (`since < revision`) into a frontend whole-vault save. Per item the
    /// newer `updatedAt` wins, matching the frontend `mergeBackupData` rule.
    /// Called by `save_vault` while it holds the inner lock, so this can never
    /// interleave with a bridge mutation (which also holds the inner lock).
    pub fn merge_snapshot_into(&self, data: &mut Value, since: Option<u64>) {
        let since = match since {
            Some(s) => s,
            None => return,
        };
        let snapshot = {
            let st = match self.state.lock() {
                Ok(s) => s,
                Err(_) => return,
            };
            if since >= st.revision {
                return;
            }
            match st.snapshot.clone() {
                Some(s) => s,
                None => return,
            }
        };
        let snap_items = match snapshot.get("items").and_then(|v| v.as_array()) {
            Some(a) => a,
            None => return,
        };
        let data_items = match data.get_mut("items").and_then(|v| v.as_array_mut()) {
            Some(a) => a,
            None => return,
        };
        for inc in snap_items {
            let id = str_of(inc, "id");
            if id.is_empty() {
                continue;
            }
            if let Some(pos) = data_items.iter().position(|it| str_of(it, "id") == id) {
                let cur_ts = ts_of(str_of(&data_items[pos], "updatedAt"));
                let inc_ts = ts_of(str_of(inc, "updatedAt"));
                if inc_ts > cur_ts {
                    data_items[pos] = inc.clone();
                }
            } else {
                // The bridge created a new item (e.g. login-success auto-save)
                // that this frontend buffer has not polled yet: keep it.
                data_items.push(inc.clone());
            }
        }
    }

    /// Persist `data` with the session DEK (caller holds the inner lock) and
    /// return the final document that was written.
    fn save_with_dek(&self, dek: &[u8; 32], data: &mut Value) -> Result<Value, String> {
        let saved_at = storage::now_rfc3339();
        if let Some(obj) = data.as_object_mut() {
            let meta = obj
                .entry("meta".to_string())
                .or_insert_with(|| json!({}));
            if !meta.is_object() {
                *meta = json!({});
            }
            if let Some(m) = meta.as_object_mut() {
                m.insert("updatedAt".to_string(), json!(saved_at));
                m.entry("createdAt".to_string())
                    .or_insert_with(|| json!(saved_at));
                m.insert("appVersion".to_string(), json!(env!("CARGO_PKG_VERSION")));
            }
        }
        let plaintext = serde_json::to_vec(data).map_err(|e| format!("序列化失败: {e}"))?;
        let mut env = storage::read_envelope(&self.vault_path)?;
        env.payload = crypto::seal_with_key(dek, &plaintext, crypto::AAD_PAYLOAD)?;
        storage::save_envelope_atomic(&self.vault_path, &env)?;
        Ok(data.clone())
    }

    /// Read the decrypted vault (no long-lived lock on `inner`).
    pub(crate) fn read_vault(&self) -> Result<Value, OpError> {
        let dek = {
            let inner = self
                .inner
                .lock()
                .map_err(|_| op_err("error", "内部状态异常，请重启应用"))?;
            match inner.session.as_ref() {
                Some(s) => s.dek.clone(),
                None => return Err(op_err("locked", "保险库已锁定，请先解锁")),
            }
        };
        self.load_with_dek(&dek)
            .map_err(|e| op_err("error", &e))
    }

    fn touch(&self) {
        if let Ok(mut st) = self.state.lock() {
            st.last_bridge_at = Some(storage::now_rfc3339());
        }
    }

    // -----------------------------------------------------------------------
    // Poll (frontend)
    // -----------------------------------------------------------------------

    pub fn poll(&self, since: u64) -> Value {
        let unlocked = self.is_unlocked();
        let (revision, events, data) = match self.state.lock() {
            Ok(st) => {
                // `since` larger than our revision can only happen after a
                // restart or a lock cycle; replay everything still buffered.
                let effective = if since > st.revision { 0 } else { since };
                let events: Vec<Value> = st
                    .events
                    .iter()
                    .filter(|e| e.get("seq").and_then(|s| s.as_u64()).unwrap_or(0) > effective)
                    .cloned()
                    .collect();
                let data = if effective < st.revision {
                    st.snapshot.clone().unwrap_or(Value::Null)
                } else {
                    Value::Null
                };
                (st.revision, events, data)
            }
            Err(_) => (0, Vec::new(), Value::Null),
        };
        json!({
            "revision": revision,
            "events": events,
            "data": data,
            "locked": !unlocked,
        })
    }

    // -----------------------------------------------------------------------
    // Pipe request handling
    // -----------------------------------------------------------------------

    pub fn handle_request(&self, req: &Value) -> Value {
        let mut out = self.dispatch(req);
        if let Some(rid) = req.get("rid") {
            if let Some(obj) = out.as_object_mut() {
                obj.insert("rid".to_string(), rid.clone());
            }
        }
        out
    }

    fn dispatch(&self, req: &Value) -> Value {
        let token_ok = req
            .get("token")
            .and_then(|v| v.as_str())
            .map(|t| !t.is_empty() && t == self.token())
            .unwrap_or(false);
        if !token_ok {
            return err_json("unauthorized", "未授权的本机请求");
        }
        self.touch();
        let op = req.get("op").and_then(|v| v.as_str()).unwrap_or("");
        match op {
            "status" => self.op_status(),
            "lookup" => match req.get("domain").and_then(|v| v.as_str()) {
                Some(domain) => self.op_lookup(domain),
                None => err_json("bad_request", "缺少 domain 参数"),
            },
            "fill_used" => match req.get("itemId").and_then(|v| v.as_str()) {
                Some(id) if !id.is_empty() => self.op_fill_used(id),
                _ => err_json("bad_request", "缺少 itemId 参数"),
            },
            "password_changed" => self.op_password_changed(req),
            "save_login" => self.op_save_login(req),
            "undo" => match req.get("changeId").and_then(|v| v.as_str()) {
                Some(id) if !id.is_empty() => self.op_undo(id),
                _ => err_json("bad_request", "缺少 changeId 参数"),
            },
            "show_window" => self.op_show_window(),
            _ => err_json("bad_request", "不支持的操作"),
        }
    }

    fn op_status(&self) -> Value {
        let unlocked = self.is_unlocked();
        let (enabled, login_save) = if unlocked {
            match self.read_vault() {
                Ok(data) => {
                    let e = autofill_enabled(&data);
                    let ls = login_save_enabled(&data);
                    self.set_cached_enabled(e);
                    self.set_cached_login_save(ls);
                    (e, ls)
                }
                Err(_) => (self.cached_enabled(), self.cached_login_save()),
            }
        } else {
            (self.cached_enabled(), self.cached_login_save())
        };
        json!({
            "ok": true,
            "unlocked": unlocked,
            "enabled": enabled,
            "loginSave": login_save,
            "version": env!("CARGO_PKG_VERSION"),
        })
    }

    fn op_lookup(&self, domain: &str) -> Value {
        let data = match self.read_vault() {
            Ok(d) => d,
            Err((code, msg)) => {
                if code == "locked" {
                    return json!({
                        "ok": true,
                        "unlocked": false,
                        "enabled": self.cached_enabled(),
                        "loginSave": self.cached_login_save(),
                    });
                }
                return err_json(&code, &msg);
            }
        };
        let enabled = autofill_enabled(&data);
        let login_save = login_save_enabled(&data);
        self.set_cached_enabled(enabled);
        self.set_cached_login_save(login_save);
        if !enabled {
            return json!({"ok": true, "unlocked": true, "enabled": false, "loginSave": login_save, "matches": []});
        }
        let now = storage::now_rfc3339();
        let matches = lookup_items(&data, domain, &now);
        json!({"ok": true, "unlocked": true, "enabled": true, "loginSave": login_save, "matches": matches})
    }

    /// Bump `lastUsedAt`/`updatedAt` of an active item and persist. Returns
    /// `(title, new_updated_at)`. Also used by desktop software autofill.
    pub(crate) fn mark_item_used(&self, item_id: &str) -> Result<(String, String), OpError> {
        let inner = self
            .inner
            .lock()
            .map_err(|_| op_err("error", "内部状态异常，请重启应用"))?;
        let dek = match inner.session.as_ref() {
            Some(s) => s.dek.clone(),
            None => return Err(op_err("locked", "保险库已锁定，请先解锁")),
        };
        let mut data = self
            .load_with_dek(&dek)
            .map_err(|e| op_err("error", &e))?;
        let now = storage::now_rfc3339();
        let items = match data.get_mut("items").and_then(|v| v.as_array_mut()) {
            Some(a) => a,
            None => return Err(op_err("error", "保险库内容格式无效")),
        };
        let pos = match items
            .iter()
            .position(|it| is_active_item(it) && str_of(it, "id") == item_id)
        {
            Some(p) => p,
            None => return Err(op_err("not_found", "未找到对应的账号")),
        };
        let prev_updated = str_of(&items[pos], "updatedAt").to_string();
        let title = str_of(&items[pos], "title").to_string();
        let ts = next_timestamp(Some(&prev_updated), &now);
        if let Some(obj) = items[pos].as_object_mut() {
            obj.insert("lastUsedAt".to_string(), json!(ts));
            obj.insert("updatedAt".to_string(), json!(ts));
        }
        let saved = self
            .save_with_dek(&dek, &mut data)
            .map_err(|e| op_err("error", &e))?;
        drop(inner);
        if let Ok(mut st) = self.state.lock() {
            st.revision += 1;
            st.snapshot = Some(saved);
        }
        Ok((title, ts))
    }

    fn op_fill_used(&self, item_id: &str) -> Value {
        match self.mark_item_used(item_id) {
            Ok((_, ts)) => json!({"ok": true, "itemId": item_id, "updatedAt": ts}),
            Err((code, msg)) => err_json(&code, &msg),
        }
    }

    fn op_password_changed(&self, req: &Value) -> Value {
        let new_password = req.get("newPassword").and_then(|v| v.as_str()).unwrap_or("");
        if new_password.is_empty() {
            return err_json("bad_request", "缺少新密码");
        }
        if new_password.chars().count() > 4096 {
            return err_json("bad_request", "新密码过长");
        }
        let params = ChangeParams {
            item_id: req
                .get("itemId")
                .and_then(|v| v.as_str())
                .filter(|s| !s.is_empty())
                .map(|s| s.to_string()),
            domain: req
                .get("domain")
                .and_then(|v| v.as_str())
                .unwrap_or("")
                .to_string(),
            url: req
                .get("url")
                .and_then(|v| v.as_str())
                .unwrap_or("")
                .to_string(),
            username: req
                .get("username")
                .and_then(|v| v.as_str())
                .map(|s| s.to_string()),
            old_password: req
                .get("oldPassword")
                .and_then(|v| v.as_str())
                .unwrap_or("")
                .to_string(),
            new_password: new_password.to_string(),
        };

        let inner = match self.inner.lock() {
            Ok(g) => g,
            Err(_) => return err_json("error", "内部状态异常，请重启应用"),
        };
        let dek = match inner.session.as_ref() {
            Some(s) => s.dek.clone(),
            None => return err_json("locked", "保险库已锁定，请先解锁"),
        };
        let mut data = match self.load_with_dek(&dek) {
            Ok(d) => d,
            Err(e) => return err_json("error", &e),
        };
        let enabled = autofill_enabled(&data);
        if !enabled {
            drop(inner);
            self.set_cached_enabled(false);
            return err_json("disabled", "自动填充已关闭，未保存新密码");
        }
        let now = storage::now_rfc3339();
        match apply_change_to_data(&mut data, &params, &now) {
            Err((code, msg)) => {
                drop(inner);
                self.set_cached_enabled(true);
                err_json(&code, &msg)
            }
            Ok(ChangeOutcome::Unchanged { item_id, title }) => {
                drop(inner);
                self.set_cached_enabled(true);
                json!({"ok": true, "changed": false, "itemId": item_id, "title": title})
            }
            Ok(ChangeOutcome::Changed {
                item_id,
                title,
                prev_item,
                new_password,
                history_count,
                updated_at,
            }) => {
                let saved = match self.save_with_dek(&dek, &mut data) {
                    Ok(v) => v,
                    Err(e) => return err_json("error", &e),
                };
                drop(inner);
                let change_id = uuid::Uuid::new_v4().to_string();
                if let Ok(mut st) = self.state.lock() {
                    st.enabled_cache = true;
                    st.revision += 1;
                    let seq = st.revision;
                    st.events.push_back(json!({
                        "seq": seq,
                        "kind": "update",
                        "itemId": item_id,
                        "title": title,
                        "at": updated_at,
                    }));
                    while st.events.len() > MAX_EVENTS {
                        st.events.pop_front();
                    }
                    st.snapshot = Some(saved);
                    if st.changes.len() >= MAX_UNDO {
                        if let Some(k) = st.changes.keys().next().cloned() {
                            st.changes.remove(&k);
                        }
                    }
                    st.changes.insert(
                        change_id.clone(),
                        UndoRecord {
                            item_id: item_id.clone(),
                            prev_item,
                            new_password,
                        },
                    );
                }
                json!({
                    "ok": true,
                    "changed": true,
                    "itemId": item_id,
                    "title": title,
                    "changeId": change_id,
                    "historyCount": history_count,
                    "updatedAt": updated_at,
                })
            }
        }
    }

    fn op_save_login(&self, req: &Value) -> Value {
        let password = req
            .get("password")
            .and_then(|v| v.as_str())
            .unwrap_or("");
        if password.is_empty() {
            return err_json("bad_request", "缺少密码");
        }
        if password.chars().count() > 4096 {
            return err_json("bad_request", "密码过长");
        }
        let params = LoginSaveParams {
            domain: req
                .get("domain")
                .and_then(|v| v.as_str())
                .unwrap_or("")
                .to_string(),
            origin: req
                .get("origin")
                .and_then(|v| v.as_str())
                .unwrap_or("")
                .to_string(),
            username: req
                .get("username")
                .and_then(|v| v.as_str())
                .unwrap_or("")
                .to_string(),
            title: req
                .get("title")
                .and_then(|v| v.as_str())
                .unwrap_or("")
                .to_string(),
            password: password.to_string(),
        };

        let inner = match self.inner.lock() {
            Ok(g) => g,
            Err(_) => return err_json("error", "内部状态异常，请重启应用"),
        };
        let dek = match inner.session.as_ref() {
            Some(s) => s.dek.clone(),
            None => return err_json("locked", "保险库已锁定，登录信息未保存"),
        };
        let mut data = match self.load_with_dek(&dek) {
            Ok(d) => d,
            Err(e) => return err_json("error", &e),
        };
        if !autofill_enabled(&data) {
            drop(inner);
            self.set_cached_enabled(false);
            return err_json("disabled", "自动填充已关闭，登录信息未保存");
        }
        if !login_save_enabled(&data) {
            drop(inner);
            self.set_cached_enabled(true);
            self.set_cached_login_save(false);
            return err_json("disabled", "登录自动保存已关闭，登录信息未保存");
        }
        let now = storage::now_rfc3339();
        match apply_login_save_to_data(&mut data, &params, &now) {
            Err((code, msg)) => {
                drop(inner);
                if code != "ambiguous" {
                    self.set_cached_enabled(true);
                    self.set_cached_login_save(true);
                }
                err_json(&code, &msg)
            }
            Ok(LoginSaveOutcome::Unchanged {
                item_id,
                title,
                updated_at,
            }) => {
                let saved = match self.save_with_dek(&dek, &mut data) {
                    Ok(v) => v,
                    Err(e) => return err_json("error", &e),
                };
                drop(inner);
                if let Ok(mut st) = self.state.lock() {
                    st.enabled_cache = true;
                    st.login_save_cache = true;
                    st.revision += 1;
                    st.snapshot = Some(saved);
                }
                json!({
                    "ok": true,
                    "action": "unchanged",
                    "changed": false,
                    "itemId": item_id,
                    "title": title,
                    "updatedAt": updated_at,
                })
            }
            Ok(LoginSaveOutcome::Updated {
                item_id,
                title,
                prev_item,
                new_password,
                history_count,
                updated_at,
            }) => {
                let saved = match self.save_with_dek(&dek, &mut data) {
                    Ok(v) => v,
                    Err(e) => return err_json("error", &e),
                };
                drop(inner);
                let change_id = uuid::Uuid::new_v4().to_string();
                if let Ok(mut st) = self.state.lock() {
                    st.enabled_cache = true;
                    st.login_save_cache = true;
                    st.revision += 1;
                    let seq = st.revision;
                    st.events.push_back(json!({
                        "seq": seq,
                        "kind": "login_update",
                        "itemId": item_id,
                        "title": title,
                        "at": updated_at,
                    }));
                    while st.events.len() > MAX_EVENTS {
                        st.events.pop_front();
                    }
                    st.snapshot = Some(saved);
                    if st.changes.len() >= MAX_UNDO {
                        if let Some(k) = st.changes.keys().next().cloned() {
                            st.changes.remove(&k);
                        }
                    }
                    st.changes.insert(
                        change_id.clone(),
                        UndoRecord {
                            item_id: item_id.clone(),
                            prev_item,
                            new_password,
                        },
                    );
                }
                json!({
                    "ok": true,
                    "action": "updated",
                    "changed": true,
                    "itemId": item_id,
                    "title": title,
                    "changeId": change_id,
                    "historyCount": history_count,
                    "updatedAt": updated_at,
                })
            }
            Ok(LoginSaveOutcome::Created {
                item,
                category_id,
                category_name,
                updated_at,
            }) => {
                let item_id = str_of(&item, "id").to_string();
                let title = str_of(&item, "title").to_string();
                let saved = match self.save_with_dek(&dek, &mut data) {
                    Ok(v) => v,
                    Err(e) => return err_json("error", &e),
                };
                drop(inner);
                if let Ok(mut st) = self.state.lock() {
                    st.enabled_cache = true;
                    st.login_save_cache = true;
                    st.revision += 1;
                    let seq = st.revision;
                    st.events.push_back(json!({
                        "seq": seq,
                        "kind": "login_created",
                        "itemId": item_id,
                        "title": title,
                        "at": updated_at,
                        "categoryId": category_id,
                        "categoryName": category_name,
                    }));
                    while st.events.len() > MAX_EVENTS {
                        st.events.pop_front();
                    }
                    st.snapshot = Some(saved);
                }
                json!({
                    "ok": true,
                    "action": "created",
                    "changed": true,
                    "created": true,
                    "itemId": item_id,
                    "title": title,
                    "categoryId": category_id,
                    "categoryName": category_name,
                    "updatedAt": updated_at,
                })
            }
        }
    }

    fn op_undo(&self, change_id: &str) -> Value {
        let inner = match self.inner.lock() {
            Ok(g) => g,
            Err(_) => return err_json("error", "内部状态异常，请重启应用"),
        };
        let dek = match inner.session.as_ref() {
            Some(s) => s.dek.clone(),
            None => return err_json("locked", "保险库已锁定，请先解锁"),
        };
        let record = {
            let st = match self.state.lock() {
                Ok(s) => s,
                Err(_) => return err_json("error", "内部状态异常，请重启应用"),
            };
            match st.changes.get(change_id) {
                Some(r) => (r.item_id.clone(), r.prev_item.clone(), r.new_password.clone()),
                None => return err_json("not_found", "没有可撤销的改密记录（可能已撤销或已失效）"),
            }
        };
        let mut data = match self.load_with_dek(&dek) {
            Ok(d) => d,
            Err(e) => return err_json("error", &e),
        };
        let now = storage::now_rfc3339();
        let (item_id, prev_item, expected_pw) = record;
        let result = apply_undo_to_data(&mut data, &item_id, &prev_item, &expected_pw, &now);
        let (item_id, title, ts) = match result {
            Ok(v) => v,
            Err((code, msg)) => {
                drop(inner);
                // A stale record can never become valid again (item deleted or
                // password changed again), so stop offering it.
                if let Ok(mut st) = self.state.lock() {
                    st.changes.remove(change_id);
                }
                return err_json(&code, &msg);
            }
        };
        let saved = match self.save_with_dek(&dek, &mut data) {
            Ok(v) => v,
            Err(e) => return err_json("error", &e),
        };
        drop(inner);
        if let Ok(mut st) = self.state.lock() {
            st.changes.remove(change_id);
            st.revision += 1;
            let seq = st.revision;
            st.events.push_back(json!({
                "seq": seq,
                "kind": "undo",
                "itemId": item_id,
                "title": title,
                "at": ts,
            }));
            while st.events.len() > MAX_EVENTS {
                st.events.pop_front();
            }
            st.snapshot = Some(saved);
        }
        json!({"ok": true, "itemId": item_id, "title": title, "updatedAt": ts})
    }

    fn op_show_window(&self) -> Value {
        let app = self.app.lock().ok().and_then(|g| g.clone());
        match app {
            Some(app) => {
                crate::show_main_window(&app);
                json!({"ok": true})
            }
            None => err_json("error", "主窗口不可用"),
        }
    }

    // -----------------------------------------------------------------------
    // Pipe server
    // -----------------------------------------------------------------------

    /// Start the per-user pipe server thread (once). If another VaultBox
    /// instance already owns the pipe, this instance stays silent and leaves
    /// that instance's `bridge.json` untouched.
    pub fn start_server(self: &Arc<Self>) {
        if self.server_started.swap(true, Ordering::SeqCst) {
            return;
        }
        #[cfg(windows)]
        {
            let bridge = Arc::clone(self);
            std::thread::spawn(move || bridge.server_loop());
        }
    }

    #[cfg(windows)]
    fn server_loop(self: Arc<Self>) {
        let pipe_name = self.pipe_name();
        let server = match win::PipeServer::create(&pipe_name) {
            Ok(s) => s,
            Err(_) => return,
        };
        let info = json!({
            "pipe": pipe_name,
            "token": self.token(),
            "pid": std::process::id(),
            "version": env!("CARGO_PKG_VERSION"),
        });
        let ok = serde_json::to_vec_pretty(&info)
            .map_err(|e| e.to_string())
            .and_then(|bytes| storage::write_atomic(&self.data_dir.join(BRIDGE_FILE), &bytes));
        if ok.is_err() {
            return;
        }
        self.pipe_running.store(true, Ordering::SeqCst);
        loop {
            if !server.accept() {
                break;
            }
            loop {
                let mut r = server.reader();
                let buf = match read_frame(&mut r, MAX_PIPE_MESSAGE) {
                    Ok(Some(b)) => b,
                    _ => break,
                };
                let response = match serde_json::from_slice::<Value>(&buf) {
                    Ok(req) => self.handle_request(&req),
                    Err(_) => err_json("bad_request", "请求不是有效的 JSON"),
                };
                let payload = serde_json::to_vec(&response)
                    .unwrap_or_else(|_| b"{\"ok\":false,\"code\":\"error\"}".to_vec());
                let mut w = server.reader();
                if write_frame(&mut w, &payload).is_err() {
                    break;
                }
            }
            server.disconnect();
        }
        self.pipe_running.store(false, Ordering::SeqCst);
    }

    /// Remove `bridge.json` on a clean exit, but only if it is still ours.
    pub fn cleanup_bridge_file(&self) {
        let path = self.data_dir.join(BRIDGE_FILE);
        let ours = std::fs::read(&path)
            .ok()
            .and_then(|b| serde_json::from_slice::<Value>(&b).ok())
            .and_then(|v| v.get("token").and_then(|t| t.as_str()).map(|s| s.to_string()))
            .map(|t| t == self.token())
            .unwrap_or(false);
        if ours {
            let _ = std::fs::remove_file(&path);
        }
    }

    // -----------------------------------------------------------------------
    // Extension packaging / native-host registration / status (frontend)
    // -----------------------------------------------------------------------

    pub fn bridge_status(&self) -> Value {
        let exe = std::env::current_exe()
            .map(|p| p.to_string_lossy().to_string())
            .unwrap_or_default();
        let manifest_path = self.data_dir.join(NATIVE_MANIFEST_FILE);
        let manifest_path_s = manifest_path.to_string_lossy().to_string();
        let ext_dir = self.data_dir.join(EXTENSION_DIR);
        let extension_ready = EXT_FILES.iter().all(|(rel, bytes)| {
            std::fs::read(ext_dir.join(rel))
                .map(|cur| cur.as_slice() == *bytes)
                .unwrap_or(false)
        });
        let manifest_ok = manifest_is_valid(&manifest_path, &exe);
        let (registered_chrome, registered_edge) = registry_matches(&manifest_path_s);
        let last = self.state.lock().ok().and_then(|s| s.last_bridge_at.clone());
        json!({
            "supported": cfg!(windows),
            "exePath": exe,
            "manifestPath": manifest_path_s,
            "extensionDir": ext_dir.to_string_lossy(),
            "extensionReady": extension_ready,
            "registeredChrome": registered_chrome,
            "registeredEdge": registered_edge,
            "manifestOk": manifest_ok,
            "pipeRunning": self.pipe_running.load(Ordering::SeqCst),
            "lastBridgeAt": last,
        })
    }

    pub fn install_bridge(&self) -> Result<Value, String> {
        #[cfg(not(windows))]
        {
            return Err("浏览器自动填充桥接仅支持 Windows 桌面版".to_string());
        }
        #[cfg(windows)]
        {
            let exe = std::env::current_exe()
                .map_err(|e| format!("无法确定 VaultBox.exe 路径: {e}"))?
                .to_string_lossy()
                .to_string();
            export_extension(&self.data_dir)?;
            let manifest = json!({
                "name": NATIVE_HOST_NAME,
                "description": "VaultBox 浏览器自动填充本机桥接（只在本机命名管道内通信，不联网）",
                "path": exe,
                "type": "stdio",
                "allowed_origins": [EXTENSION_ORIGIN],
            });
            let manifest_path = self.data_dir.join(NATIVE_MANIFEST_FILE);
            let bytes = serde_json::to_vec_pretty(&manifest)
                .map_err(|e| format!("生成本机桥接清单失败: {e}"))?;
            storage::write_atomic(&manifest_path, &bytes)?;
            let path_s = manifest_path.to_string_lossy().to_string();
            let mut errs: Vec<String> = Vec::new();
            if let Err(e) = reg_set_default(CHROME_KEY, &path_s) {
                errs.push(format!("Chrome: {e}"));
            }
            if let Err(e) = reg_set_default(EDGE_KEY, &path_s) {
                errs.push(format!("Edge: {e}"));
            }
            if errs.len() == 2 {
                return Err(format!("写入浏览器注册表失败：{}", errs.join("；")));
            }
            Ok(self.bridge_status())
        }
    }

    pub fn open_extension_dir(&self) -> Result<(), String> {
        let dir = export_extension(&self.data_dir)?;
        #[cfg(windows)]
        {
            use std::os::windows::process::CommandExt;
            const CREATE_NO_WINDOW: u32 = 0x0800_0000;
            std::process::Command::new("explorer.exe")
                .arg(&dir)
                .creation_flags(CREATE_NO_WINDOW)
                .spawn()
                .map_err(|e| format!("打开扩展目录失败: {e}"))?;
            Ok(())
        }
        #[cfg(not(windows))]
        {
            let _ = dir;
            Err("浏览器自动填充桥接仅支持 Windows 桌面版".to_string())
        }
    }
}

/// Export (or refresh) the embedded extension files to `<data_dir>/extension`.
/// Files whose bytes already match are left untouched.
pub fn export_extension(data_dir: &Path) -> Result<PathBuf, String> {
    let dir = data_dir.join(EXTENSION_DIR);
    for (rel, bytes) in EXT_FILES {
        let target = dir.join(rel);
        if std::fs::read(&target)
            .map(|cur| cur.as_slice() == *bytes)
            .unwrap_or(false)
        {
            continue;
        }
        storage::write_atomic(&target, bytes)?;
    }
    Ok(dir)
}

fn norm_path(s: &str) -> String {
    s.replace('/', "\\").to_ascii_lowercase()
}

pub fn manifest_is_valid(manifest_path: &Path, exe: &str) -> bool {
    let parsed = std::fs::read(manifest_path)
        .ok()
        .and_then(|b| serde_json::from_slice::<Value>(&b).ok());
    let v = match parsed {
        Some(v) => v,
        None => return false,
    };
    let path_ok = v
        .get("path")
        .and_then(|x| x.as_str())
        .map(|p| norm_path(p) == norm_path(exe))
        .unwrap_or(false);
    let origin_ok = v
        .get("allowed_origins")
        .and_then(|x| x.as_array())
        .map(|arr| {
            arr.iter()
                .any(|o| o.as_str() == Some(EXTENSION_ORIGIN))
        })
        .unwrap_or(false);
    let name_ok = v.get("name").and_then(|x| x.as_str()) == Some(NATIVE_HOST_NAME);
    let type_ok = v.get("type").and_then(|x| x.as_str()) == Some("stdio");
    path_ok && origin_ok && name_ok && type_ok
}

pub fn write_bridge_info_for_test(data_dir: &Path, pipe: &str, token: &str) -> Result<(), String> {
    let info = json!({
        "pipe": pipe,
        "token": token,
        "pid": std::process::id(),
        "version": env!("CARGO_PKG_VERSION"),
    });
    let bytes = serde_json::to_vec_pretty(&info).map_err(|e| e.to_string())?;
    storage::write_atomic(&data_dir.join(BRIDGE_FILE), &bytes)
}

// ---------------------------------------------------------------------------
// Registry / browser launch (Windows)
// ---------------------------------------------------------------------------

#[cfg(windows)]
fn registry_matches(manifest_path: &str) -> (bool, bool) {
    let want = norm_path(manifest_path);
    let check = |key: &str| -> bool {
        reg_get_default(key)
            .map(|v| norm_path(&v) == want)
            .unwrap_or(false)
    };
    (check(CHROME_KEY), check(EDGE_KEY))
}

#[cfg(not(windows))]
fn registry_matches(_manifest_path: &str) -> (bool, bool) {
    (false, false)
}

#[cfg(windows)]
fn reg_get_default(subkey: &str) -> Option<String> {
    use windows_sys::Win32::Foundation::ERROR_SUCCESS;
    use windows_sys::Win32::System::Registry::{
        RegCloseKey, RegOpenKeyExW, RegQueryValueExW, HKEY, HKEY_CURRENT_USER, KEY_QUERY_VALUE,
    };
    unsafe {
        let mut hkey: HKEY = std::ptr::null_mut();
        let wsub = win::wide(subkey);
        let rc = RegOpenKeyExW(
            HKEY_CURRENT_USER,
            wsub.as_ptr(),
            0,
            KEY_QUERY_VALUE,
            &mut hkey,
        );
        if rc != ERROR_SUCCESS || hkey.is_null() {
            return None;
        }
        let mut size: u32 = 0;
        let rc = RegQueryValueExW(
            hkey,
            std::ptr::null(),
            std::ptr::null(),
            std::ptr::null_mut(),
            std::ptr::null_mut(),
            &mut size,
        );
        if rc != ERROR_SUCCESS || size == 0 {
            RegCloseKey(hkey);
            return None;
        }
        let mut buf = vec![0u8; size as usize];
        let rc = RegQueryValueExW(
            hkey,
            std::ptr::null(),
            std::ptr::null(),
            std::ptr::null_mut(),
            buf.as_mut_ptr(),
            &mut size,
        );
        RegCloseKey(hkey);
        if rc != ERROR_SUCCESS {
            return None;
        }
        let units: Vec<u16> = buf
            .chunks_exact(2)
            .map(|c| u16::from_le_bytes([c[0], c[1]]))
            .collect();
        let len = units.iter().position(|&c| c == 0).unwrap_or(units.len());
        String::from_utf16(&units[..len]).ok()
    }
}

#[cfg(windows)]
fn reg_set_default(subkey: &str, value: &str) -> Result<(), String> {
    use windows_sys::Win32::Foundation::ERROR_SUCCESS;
    use windows_sys::Win32::System::Registry::{
        RegCloseKey, RegCreateKeyExW, RegSetValueExW, HKEY, HKEY_CURRENT_USER,
        KEY_SET_VALUE, REG_OPTION_NON_VOLATILE, REG_SZ,
    };
    unsafe {
        let mut hkey: HKEY = std::ptr::null_mut();
        let mut disp: u32 = 0;
        let wsub = win::wide(subkey);
        let rc = RegCreateKeyExW(
            HKEY_CURRENT_USER,
            wsub.as_ptr(),
            0,
            std::ptr::null(),
            REG_OPTION_NON_VOLATILE,
            KEY_SET_VALUE,
            std::ptr::null(),
            &mut hkey,
            &mut disp,
        );
        if rc != ERROR_SUCCESS || hkey.is_null() {
            return Err(format!("RegCreateKeyExW 错误码 {rc}"));
        }
        let wval = win::wide(value);
        let bytes = wval.len() * 2;
        let rc = RegSetValueExW(
            hkey,
            std::ptr::null(),
            0,
            REG_SZ,
            wval.as_ptr() as *const u8,
            bytes as u32,
        );
        RegCloseKey(hkey);
        if rc != ERROR_SUCCESS {
            return Err(format!("RegSetValueExW 错误码 {rc}"));
        }
        Ok(())
    }
}

fn browser_url(browser: &str) -> Result<&'static str, String> {
    match browser {
        "edge" => Ok("edge://extensions/"),
        "chrome" => Ok("chrome://extensions/"),
        _ => Err("不支持的浏览器".to_string()),
    }
}

#[cfg(windows)]
fn find_browser_exe(browser: &str) -> Option<PathBuf> {
    let rels: &[&str] = match browser {
        "edge" => &["Microsoft\\Edge\\Application\\msedge.exe"],
        "chrome" => &["Google\\Chrome\\Application\\chrome.exe"],
        _ => &[],
    };
    let mut roots: Vec<PathBuf> = Vec::new();
    for var in ["ProgramFiles(x86)", "ProgramFiles", "LOCALAPPDATA"] {
        if let Some(v) = std::env::var_os(var) {
            roots.push(PathBuf::from(v));
        }
    }
    for root in &roots {
        for rel in rels {
            let p = root.join(rel);
            if p.is_file() {
                return Some(p);
            }
        }
    }
    None
}

/// Open `edge://extensions/` or `chrome://extensions/` in the installed browser.
pub fn open_extensions_page(browser: &str) -> Result<(), String> {
    let url = browser_url(browser)?;
    #[cfg(windows)]
    {
        use std::os::windows::process::CommandExt;
        const CREATE_NO_WINDOW: u32 = 0x0800_0000;
        if let Some(exe) = find_browser_exe(browser) {
            std::process::Command::new(exe)
                .arg(url)
                .spawn()
                .map_err(|e| format!("打开浏览器失败: {e}"))?;
            return Ok(());
        }
        // Last resort: let the shell resolve the browser's registered protocol
        // handler (Edge registers `microsoft-edge:`, Chrome `chrome:` is not a
        // shell protocol, so this only helps in some environments).
        let fallback = match browser {
            "edge" => "microsoft-edge://extensions/",
            _ => url,
        };
        std::process::Command::new("cmd.exe")
            .args(["/C", "start", "", fallback])
            .creation_flags(CREATE_NO_WINDOW)
            .spawn()
            .map_err(|e| format!("未找到已安装的浏览器，请手动打开扩展管理页面（{e}）"))?;
        Ok(())
    }
    #[cfg(not(windows))]
    {
        let _ = url;
        Err("浏览器自动填充桥接仅支持 Windows 桌面版".to_string())
    }
}

// ---------------------------------------------------------------------------
// Framing helpers (native messaging / named pipe share the same 4-byte LE
// length prefix + UTF-8 JSON payload)
// ---------------------------------------------------------------------------

pub fn read_frame<R: Read + ?Sized>(r: &mut R, max: usize) -> io::Result<Option<Vec<u8>>> {
    let mut len_buf = [0u8; 4];
    let mut got = 0usize;
    while got < 4 {
        match r.read(&mut len_buf[got..]) {
            Ok(0) => {
                if got == 0 {
                    return Ok(None);
                }
                return Err(io::Error::new(io::ErrorKind::UnexpectedEof, "eof"));
            }
            Ok(n) => got += n,
            Err(e) if e.kind() == io::ErrorKind::Interrupted => continue,
            Err(e) => return Err(e),
        }
    }
    let len = u32::from_le_bytes(len_buf) as usize;
    if len == 0 || len > max {
        return Err(io::Error::new(io::ErrorKind::InvalidData, "bad frame length"));
    }
    let mut buf = vec![0u8; len];
    r.read_exact(&mut buf)?;
    Ok(Some(buf))
}

pub fn write_frame<W: Write + ?Sized>(w: &mut W, payload: &[u8]) -> io::Result<()> {
    if payload.len() > u32::MAX as usize {
        return Err(io::Error::new(io::ErrorKind::InvalidInput, "frame too large"));
    }
    w.write_all(&(payload.len() as u32).to_le_bytes())?;
    w.write_all(payload)?;
    w.flush()
}

// ---------------------------------------------------------------------------
// Native messaging host mode (launched by Chrome/Edge via VaultBox.exe)
// ---------------------------------------------------------------------------

fn read_bridge_info(data_dir: &Path) -> Option<(String, String)> {
    let bytes = std::fs::read(data_dir.join(BRIDGE_FILE)).ok()?;
    let v: Value = serde_json::from_slice(&bytes).ok()?;
    let pipe = v.get("pipe")?.as_str()?.to_string();
    let token = v.get("token")?.as_str()?.to_string();
    if pipe.is_empty() || token.is_empty() {
        return None;
    }
    Some((pipe, token))
}

fn native_error(code: &str, message: &str, rid: Option<&Value>) -> Value {
    let mut v = err_json(code, message);
    if let Some(rid) = rid {
        if let Some(obj) = v.as_object_mut() {
            obj.insert("rid".to_string(), rid.clone());
        }
    }
    v
}

fn native_forward(pipe: &str, token: &str, msg: &Value) -> Value {
    let rid = msg.get("rid").cloned();
    let mut req = msg.clone();
    match req.as_object_mut() {
        Some(obj) => {
            obj.insert("token".to_string(), json!(token));
        }
        None => return native_error("bad_request", "请求格式无效", rid.as_ref()),
    }
    let payload = match serde_json::to_vec(&req) {
        Ok(p) => p,
        Err(_) => return native_error("bad_request", "请求格式无效", rid.as_ref()),
    };
    #[cfg(windows)]
    {
        use windows_sys::Win32::Foundation::{
            ERROR_FILE_NOT_FOUND, ERROR_PIPE_BUSY, ERROR_SEM_TIMEOUT,
        };
        let file = match win::connect_pipe(pipe, 1500) {
            Ok(f) => f,
            Err(code) => {
                return if code == ERROR_PIPE_BUSY || code == ERROR_SEM_TIMEOUT {
                    native_error("timeout", "VaultBox 没有响应，请确认 VaultBox 正在运行", rid.as_ref())
                } else if code == ERROR_FILE_NOT_FOUND {
                    native_error(
                        "app_not_running",
                        "VaultBox 未运行，请先启动 VaultBox.exe",
                        rid.as_ref(),
                    )
                } else {
                    native_error(
                        "app_not_running",
                        "VaultBox 未运行或连接已断开，请先启动 VaultBox.exe",
                        rid.as_ref(),
                    )
                };
            }
        };
        let mut w = &file;
        if write_frame(&mut w, &payload).is_err() {
            return native_error(
                "app_not_running",
                "VaultBox 未运行或连接已断开，请先启动 VaultBox.exe",
                rid.as_ref(),
            );
        }
        let mut r = &file;
        match read_frame(&mut r, MAX_PIPE_MESSAGE) {
            Ok(Some(buf)) => match serde_json::from_slice::<Value>(&buf) {
                Ok(v) => v,
                Err(_) => native_error("error", "VaultBox 返回了无效响应", rid.as_ref()),
            },
            _ => native_error(
                "app_not_running",
                "VaultBox 未运行或连接已断开，请先启动 VaultBox.exe",
                rid.as_ref(),
            ),
        }
    }
    #[cfg(not(windows))]
    {
        let _ = (pipe, payload);
        native_error(
            "app_not_running",
            "当前平台不支持浏览器自动填充桥接",
            rid.as_ref(),
        )
    }
}

fn run_native_host() -> i32 {
    let data_dir = match native_data_dir() {
        Some(d) => d,
        None => return 1,
    };
    let stdin = io::stdin();
    let stdout = io::stdout();
    let mut reader = stdin.lock();
    let mut writer = stdout.lock();
    loop {
        let buf = match read_frame(&mut reader, 4 * 1024 * 1024) {
            Ok(Some(b)) => b,
            _ => break,
        };
        let msg: Value = match serde_json::from_slice(&buf) {
            Ok(v) => v,
            Err(_) => {
                let resp = native_error("bad_request", "请求不是有效的 JSON", None);
                if write_native_response(&mut writer, &resp).is_err() {
                    break;
                }
                continue;
            }
        };
        let rid = msg.get("rid").cloned();
        let resp = match read_bridge_info(&data_dir) {
            Some((pipe, token)) => native_forward(&pipe, &token, &msg),
            None => native_error(
                "app_not_running",
                "VaultBox 未运行，请先启动 VaultBox.exe",
                rid.as_ref(),
            ),
        };
        if write_native_response(&mut writer, &resp).is_err() {
            break;
        }
    }
    0
}

fn write_native_response<W: Write>(w: &mut W, value: &Value) -> io::Result<()> {
    let payload = serde_json::to_vec(value)
        .map_err(|e| io::Error::new(io::ErrorKind::Other, e.to_string()))?;
    write_frame(w, &payload)
}

/// Detect the Chrome/Edge native-messaging launch mode. Returns `Some(exit
/// code)` when this process was started as the native host, `None` for a
/// normal GUI launch. An unknown extension origin exits with code 1 without
/// ever initialising Tauri/WebView2.
pub fn try_run_native_host() -> Option<i32> {
    let args: Vec<String> = std::env::args().skip(1).collect();
    let mut origin: Option<String> = None;
    let mut forced = false;
    for a in &args {
        let low = a.to_ascii_lowercase();
        if low.starts_with("chrome-extension://") || low.starts_with("edge-extension://") {
            if origin.is_none() {
                origin = Some(low);
            }
        } else if a == "--native-host" {
            forced = true;
        }
    }
    if origin.is_none() && !forced {
        return None;
    }
    if let Some(o) = origin {
        let normalized = if o.ends_with('/') { o } else { format!("{o}/") };
        if normalized != EXTENSION_ORIGIN {
            return Some(1);
        }
    }
    Some(run_native_host())
}

// ---------------------------------------------------------------------------
// Windows platform layer: named pipe server + client
// ---------------------------------------------------------------------------

#[cfg(windows)]
mod win {
    use std::ffi::OsStr;
    use std::fs::File;
    use std::os::windows::ffi::OsStrExt;
    use std::os::windows::io::{FromRawHandle, RawHandle};
    use std::time::{Duration, Instant};

    use windows::core::{PCWSTR as WPCWSTR, PWSTR as WPWSTR};
    use windows::Win32::Foundation::{
        CloseHandle as WCloseHandle, LocalFree, HANDLE as WHANDLE, HLOCAL,
    };
    use windows::Win32::Security::Authorization::{
        ConvertSidToStringSidW, ConvertStringSecurityDescriptorToSecurityDescriptorW, SDDL_REVISION_1,
    };
    use windows::Win32::Security::{
        GetTokenInformation, TokenUser, PSECURITY_DESCRIPTOR, TOKEN_QUERY, TOKEN_USER,
    };
    use windows::Win32::System::Threading::{GetCurrentProcess, OpenProcessToken};
    use windows_sys::Win32::Foundation::{
        GetLastError, ERROR_FILE_NOT_FOUND, ERROR_PIPE_BUSY, ERROR_PIPE_CONNECTED, GENERIC_READ,
        GENERIC_WRITE, HANDLE, INVALID_HANDLE_VALUE,
    };
    use windows_sys::Win32::Storage::FileSystem::{
        CreateFileW, FILE_FLAG_FIRST_PIPE_INSTANCE, OPEN_EXISTING, PIPE_ACCESS_DUPLEX,
    };
    use windows_sys::Win32::System::Pipes::{
        ConnectNamedPipe, CreateNamedPipeW, DisconnectNamedPipe, WaitNamedPipeW, PIPE_READMODE_BYTE,
        PIPE_REJECT_REMOTE_CLIENTS, PIPE_TYPE_BYTE, PIPE_UNLIMITED_INSTANCES, PIPE_WAIT,
    };

    fn current_user_sid() -> Option<String> {
        unsafe {
            let mut tok = WHANDLE(std::ptr::null_mut());
            if OpenProcessToken(GetCurrentProcess(), TOKEN_QUERY, &mut tok).is_err() {
                return None;
            }
            let mut len: u32 = 0;
            let _ = GetTokenInformation(tok, TokenUser, None, 0, &mut len);
            if len == 0 {
                let _ = WCloseHandle(tok);
                return None;
            }
            let mut buf = vec![0u8; len as usize];
            let ok = GetTokenInformation(
                tok,
                TokenUser,
                Some(buf.as_mut_ptr() as *mut core::ffi::c_void),
                len,
                &mut len,
            );
            let _ = WCloseHandle(tok);
            if ok.is_err() {
                return None;
            }
            let tu = &*(buf.as_ptr() as *const TOKEN_USER);
            let mut sid_ptr = WPWSTR::null();
            if ConvertSidToStringSidW(tu.User.Sid, &mut sid_ptr).is_ok() {
                let s = sid_ptr.to_string().ok();
                let _ = LocalFree(Some(HLOCAL(sid_ptr.0 as *mut core::ffi::c_void)));
                return s;
            }
            None
        }
    }

    /// Explicit DACL for the bridge pipe: SYSTEM, Administrators and the
    /// current user only. The browser's native host runs at the user's normal
    /// integrity level, so it can still connect when VaultBox itself runs
    /// elevated (for filling administrator programs such as 雷神加速器).
    fn pipe_security_descriptor() -> Option<*mut core::ffi::c_void> {
        let sid = current_user_sid()?;
        let sddl = format!("D:P(A;;GA;;;SY)(A;;GA;;;BA)(A;;GA;;;{sid})");
        let w = wide(&sddl);
        let mut psd = PSECURITY_DESCRIPTOR(std::ptr::null_mut());
        let ok = unsafe {
            ConvertStringSecurityDescriptorToSecurityDescriptorW(
                WPCWSTR(w.as_ptr()),
                SDDL_REVISION_1,
                &mut psd,
                None,
            )
        };
        if ok.is_ok() && !psd.0.is_null() {
            Some(psd.0)
        } else {
            None
        }
    }

    pub fn wide(s: &str) -> Vec<u16> {
        OsStr::new(s)
            .encode_wide()
            .chain(std::iter::once(0))
            .collect()
    }

    pub struct PipeServer {
        file: File,
        handle: HANDLE,
    }

    impl PipeServer {
        /// Create the first (and only) instance of the pipe. Fails when another
        /// process already owns an instance with the same name.
        pub fn create(name: &str) -> Result<Self, u32> {
            let wname = wide(name);
            let sd = pipe_security_descriptor();
            let sa = sd.map(|raw| windows_sys::Win32::Security::SECURITY_ATTRIBUTES {
                nLength: std::mem::size_of::<windows_sys::Win32::Security::SECURITY_ATTRIBUTES>()
                    as u32,
                lpSecurityDescriptor: raw,
                bInheritHandle: 0,
            });
            let sa_ptr = match &sa {
                Some(s) => s as *const windows_sys::Win32::Security::SECURITY_ATTRIBUTES,
                None => std::ptr::null(),
            };
            let h = unsafe {
                CreateNamedPipeW(
                    wname.as_ptr(),
                    PIPE_ACCESS_DUPLEX | FILE_FLAG_FIRST_PIPE_INSTANCE,
                    PIPE_TYPE_BYTE | PIPE_READMODE_BYTE | PIPE_WAIT | PIPE_REJECT_REMOTE_CLIENTS,
                    PIPE_UNLIMITED_INSTANCES,
                    65536,
                    65536,
                    0,
                    sa_ptr,
                )
            };
            if let Some(raw) = sd {
                unsafe {
                    let _ = LocalFree(Some(HLOCAL(raw)));
                }
            }
            if h.is_null() || h == INVALID_HANDLE_VALUE {
                return Err(unsafe { GetLastError() });
            }
            let file = unsafe { File::from_raw_handle(h as RawHandle) };
            Ok(Self { file, handle: h })
        }

        /// Block until a client connects. Returns false if the wait failed.
        pub fn accept(&self) -> bool {
            let ok = unsafe { ConnectNamedPipe(self.handle, std::ptr::null_mut()) };
            if ok != 0 {
                return true;
            }
            unsafe { GetLastError() == ERROR_PIPE_CONNECTED }
        }

        pub fn disconnect(&self) {
            unsafe {
                DisconnectNamedPipe(self.handle);
            }
        }

        pub fn reader(&self) -> &File {
            &self.file
        }
    }

    /// Connect to the bridge pipe as a client, retrying briefly while the
    /// server instance is busy or still being created.
    pub fn connect_pipe(pipe: &str, timeout_ms: u64) -> Result<File, u32> {
        let wname = wide(pipe);
        let deadline = Instant::now() + Duration::from_millis(timeout_ms);
        loop {
            let h = unsafe {
                CreateFileW(
                    wname.as_ptr(),
                    GENERIC_READ | GENERIC_WRITE,
                    0,
                    std::ptr::null(),
                    OPEN_EXISTING,
                    0,
                    std::ptr::null_mut(),
                )
            };
            if !h.is_null() && h != INVALID_HANDLE_VALUE {
                return Ok(unsafe { File::from_raw_handle(h as RawHandle) });
            }
            let err = unsafe { GetLastError() };
            if err == ERROR_FILE_NOT_FOUND {
                // No server instance exists (yet): give a just-starting server
                // a short grace period, then report "not running".
                if Instant::now() >= deadline {
                    return Err(err);
                }
                std::thread::sleep(Duration::from_millis(40));
            } else if err == ERROR_PIPE_BUSY {
                if Instant::now() >= deadline {
                    return Err(err);
                }
                unsafe {
                    WaitNamedPipeW(wname.as_ptr(), 150);
                }
            } else {
                return Err(err);
            }
        }
    }
}

// ---------------------------------------------------------------------------
// Tests (pure logic only: host matching, lookup, change + undo bookkeeping)
// ---------------------------------------------------------------------------

#[cfg(test)]
mod tests {
    use super::*;

    const NOW: &str = "2026-12-28T10:00:00+08:00";

    fn item(id: &str, title: &str, user: &str, pw: &str, url: &str) -> Value {
        json!({
            "id": id,
            "title": title,
            "username": user,
            "password": pw,
            "url": url,
            "notes": "",
            "categoryId": "cat-social",
            "tags": [],
            "favorite": false,
            "customFields": [],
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
            "settings": {"autofillEnabled": true},
            "meta": {"createdAt": "2026-01-01T00:00:00+08:00", "updatedAt": "2026-01-01T00:00:00+08:00", "appVersion": "0.1.0"},
        })
    }

    fn params(item_id: Option<&str>, domain: &str, user: &str, old: &str, new: &str) -> ChangeParams {
        ChangeParams {
            item_id: item_id.map(|s| s.to_string()),
            domain: domain.to_string(),
            url: format!("https://{domain}/account/password"),
            username: Some(user.to_string()),
            old_password: old.to_string(),
            new_password: new.to_string(),
        }
    }

    #[test]
    fn normalize_host_strips_scheme_www_port_path() {
        assert_eq!(normalize_host("https://www.Example.com:8443/a/b?x=1").as_deref(), Some("example.com"));
        assert_eq!(normalize_host("WWW.Example.COM.").as_deref(), Some("example.com"));
        assert_eq!(normalize_host("example.com:8080").as_deref(), Some("example.com"));
        assert_eq!(normalize_host("user:pw@sub.example.com/path").as_deref(), Some("sub.example.com"));
        assert_eq!(normalize_host("http://[::1]:8080/x").as_deref(), Some("[::1]"));
        assert_eq!(normalize_host(""), None);
        assert_eq!(normalize_host("   "), None);
        assert_eq!(normalize_host("javascript:alert(1)"), None);
        assert_eq!(normalize_host("ftp://example.com"), None);
        assert_eq!(normalize_host("ftp://example.com/x"), None);
        assert_eq!(normalize_host("data:text/html,hi"), None);
    }

    #[test]
    fn host_matches_respects_label_boundary() {
        assert!(host_matches("example.com", "example.com"));
        assert!(host_matches("login.example.com", "example.com"));
        assert!(host_matches("a.b.example.com", "example.com"));
        assert!(!host_matches("badexample.com", "example.com"));
        assert!(!host_matches("example.com", "login.example.com"));
        assert!(!host_matches("example.com", ""));
        assert!(!host_matches("", "example.com"));
    }

    #[test]
    fn lookup_filters_deleted_expired_and_sorts_recent_first() {
        let mut a = item("a", "Alpha", "alice", "pw-a", "https://www.bank.example.com/login");
        a["lastUsedAt"] = json!("2026-12-20T00:00:00+08:00");
        let mut b = item("b", "Beta", "bob", "pw-b", "https://bank.example.com");
        b["lastUsedAt"] = json!("2026-12-27T00:00:00+08:00");
        let mut c = item("c", "Gamma", "carol", "pw-c", "https://bank.example.com");
        c["updatedAt"] = json!("2026-12-26T00:00:00+08:00");
        let deleted = {
            let mut d = item("d", "Deleted", "d", "pw-d", "https://bank.example.com");
            d["deletedAt"] = json!("2026-12-01T00:00:00+08:00");
            d
        };
        let expired = {
            let mut e = item("e", "Expired", "e", "pw-e", "https://bank.example.com");
            e["expireAt"] = json!("2026-12-01");
            e
        };
        let other = item("f", "Other", "f", "pw-f", "https://notbank.example.com");
        let empty_pw = item("g", "NoPw", "g", "", "https://bank.example.com");
        let evil = item("h", "Evil", "h", "pw-h", "javascript:alert(1)");
        let data = vault(vec![a, b, c, deleted, expired, other, empty_pw, evil]);

        let matches = lookup_items(&data, "login.bank.example.com", NOW);
        let ids: Vec<&str> = matches.iter().map(|m| m["id"].as_str().unwrap()).collect();
        // Ordered by lastUsedAt (never used sorts last), then updatedAt.
        assert_eq!(ids, vec!["b", "a", "c"]);
        assert_eq!(matches[0]["password"], "pw-b");
        assert_eq!(matches[0]["username"], "bob");

        // Saved subdomain does not match its parent page.
        assert!(lookup_items(&data, "example.com", NOW).is_empty());
        assert!(lookup_items(&data, "notbank.example.com", NOW).iter().all(|m| m["id"] != "b"));
        // Trailing dot / www on the page host normalize the same way.
        assert_eq!(lookup_items(&data, "WWW.Bank.Example.com.", NOW).len(), 3);
    }

    #[test]
    fn password_change_pushes_history_and_keeps_old_password() {
        let mut a = item("a", "Bank", "alice", "old-pw", "https://bank.example.com");
        a["passwordHistory"] = json!([{"password": "older-pw", "changedAt": "2026-01-01T00:00:00+08:00"}]);
        let b = item("b", "Other", "bob", "other-pw", "https://bank.example.com");
        let mut data = vault(vec![a, b]);

        let out = apply_change_to_data(
            &mut data,
            &params(Some("a"), "bank.example.com", "alice", "old-pw", "new-pw"),
            NOW,
        )
        .unwrap();
        let (item_id, history_count, prev) = match out {
            ChangeOutcome::Changed { item_id, prev_item, history_count, .. } => (item_id, history_count, prev_item),
            _ => panic!("expected change"),
        };
        assert_eq!(item_id, "a");
        assert_eq!(history_count, 2);
        assert_eq!(prev["password"], "old-pw");
        let it = &data["items"][0];
        assert_eq!(it["password"], "new-pw");
        assert_eq!(it["passwordUpdatedAt"], NOW);
        assert_eq!(it["lastUsedAt"], NOW);
        assert_eq!(it["updatedAt"], NOW);
        assert_eq!(it["passwordHistory"][0]["password"], "old-pw");
        assert_eq!(it["passwordHistory"][0]["changedAt"], NOW);
        assert_eq!(it["passwordHistory"][1]["password"], "older-pw");
        // Other items untouched.
        assert_eq!(data["items"][1]["password"], "other-pw");
    }

    #[test]
    fn password_change_history_is_capped_at_twenty() {
        let mut a = item("a", "Site", "u", "pw-0", "https://site.example");
        // Already at the cap (20 entries): pushing pw-0 must drop the oldest.
        let hist: Vec<Value> = (1..=20)
            .map(|i| json!({"password": format!("pw-{i}"), "changedAt": "2026-01-01T00:00:00+08:00"}))
            .collect();
        a["passwordHistory"] = Value::Array(hist);
        let mut data = vault(vec![a]);
        apply_change_to_data(&mut data, &params(None, "site.example", "u", "pw-0", "pw-new"), NOW).unwrap();
        let h = data["items"][0]["passwordHistory"].as_array().unwrap();
        assert_eq!(h.len(), MAX_PASSWORD_HISTORY);
        assert_eq!(h[0]["password"], "pw-0");
        assert_eq!(h[19]["password"], "pw-19");
    }

    #[test]
    fn password_change_conflict_not_found_unchanged_and_domain_check() {
        let a = item("a", "Bank", "alice", "old-pw", "https://bank.example.com");
        let mut data = vault(vec![a]);

        // Wrong old password (by id and by search) -> conflict.
        let err = apply_change_to_data(&mut data, &params(Some("a"), "bank.example.com", "alice", "wrong", "new"), NOW).err().unwrap();
        assert_eq!(err.0, "conflict");
        let err = apply_change_to_data(&mut data, &params(None, "bank.example.com", "alice", "wrong", "new"), NOW).err().unwrap();
        assert_eq!(err.0, "conflict");

        // Unknown id / unmatched domain -> not_found.
        let err = apply_change_to_data(&mut data, &params(Some("zzz"), "bank.example.com", "alice", "old-pw", "new"), NOW).err().unwrap();
        assert_eq!(err.0, "not_found");
        let err = apply_change_to_data(&mut data, &params(Some("a"), "evil.example.com", "alice", "old-pw", "new"), NOW).err().unwrap();
        assert_eq!(err.0, "not_found");
        let err = apply_change_to_data(&mut data, &params(None, "unrelated.example", "alice", "old-pw", "new"), NOW).err().unwrap();
        assert_eq!(err.0, "not_found");

        // Same password -> unchanged, nothing mutated.
        match apply_change_to_data(&mut data, &params(Some("a"), "bank.example.com", "alice", "old-pw", "old-pw"), NOW).unwrap() {
            ChangeOutcome::Unchanged { item_id, .. } => assert_eq!(item_id, "a"),
            _ => panic!("expected unchanged"),
        }
        assert_eq!(data["items"][0]["password"], "old-pw");
        assert!(data["items"][0].get("passwordHistory").is_none());
    }

    #[test]
    fn password_change_without_item_id_prefers_matching_username() {
        let a = item("a", "Bank A", "alice", "shared-pw", "https://bank.example.com");
        let b = item("b", "Bank B", "bob", "shared-pw", "https://bank.example.com");
        let mut data = vault(vec![a, b]);
        match apply_change_to_data(&mut data, &params(None, "bank.example.com", "bob", "shared-pw", "bob-new"), NOW).unwrap() {
            ChangeOutcome::Changed { item_id, .. } => assert_eq!(item_id, "b"),
            _ => panic!("expected change"),
        }
        assert_eq!(data["items"][0]["password"], "shared-pw");
        assert_eq!(data["items"][1]["password"], "bob-new");
    }

    #[test]
    fn undo_restores_previous_password_and_history() {
        let a = item("a", "Bank", "alice", "old-pw", "https://bank.example.com");
        let mut data = vault(vec![a]);
        let out = apply_change_to_data(&mut data, &params(Some("a"), "bank.example.com", "alice", "old-pw", "new-pw"), NOW).unwrap();
        let (prev_item, new_pw) = match out {
            ChangeOutcome::Changed { prev_item, new_password, .. } => (prev_item, new_password),
            _ => panic!("expected change"),
        };
        let undo_now = "2026-12-28T10:00:05+08:00";

        // Wrong expected password -> conflict and data untouched.
        let err = apply_undo_to_data(&mut data, "a", &prev_item, "something-else", undo_now).err().unwrap();
        assert_eq!(err.0, "conflict");
        assert_eq!(data["items"][0]["password"], "new-pw");

        let (item_id, title, ts) = apply_undo_to_data(&mut data, "a", &prev_item, &new_pw, undo_now).unwrap();
        assert_eq!(item_id, "a");
        assert_eq!(title, "Bank");
        assert_eq!(ts, undo_now);
        let it = &data["items"][0];
        assert_eq!(it["password"], "old-pw");
        assert!(it.get("passwordHistory").is_none());
        assert_eq!(it["passwordUpdatedAt"], "2026-01-01T00:00:00+08:00");
        assert_eq!(it["lastUsedAt"], Value::Null);
        assert_eq!(it["updatedAt"], undo_now);
        // updatedAt must move forward so the frontend merge accepts the undo.
        assert!(ts_of(&data["items"][0]["updatedAt"].as_str().unwrap()) > ts_of("2026-12-28T10:00:00+08:00"));
    }

    #[test]
    fn timestamps_stay_strictly_monotonic_within_one_second() {
        let mut a = item("a", "Bank", "alice", "old-pw", "https://bank.example.com");
        a["updatedAt"] = json!(NOW);
        let mut data = vault(vec![a]);
        let out = apply_change_to_data(&mut data, &params(Some("a"), "bank.example.com", "alice", "old-pw", "new-pw"), NOW).unwrap();
        match out {
            ChangeOutcome::Changed { updated_at, .. } => {
                assert_eq!(updated_at, "2026-12-28T10:00:01+08:00");
            }
            _ => panic!("expected change"),
        }
    }

    #[test]
    fn frame_roundtrip_and_limits() {
        let mut buf: Vec<u8> = Vec::new();
        let payload = br#"{"op":"status","rid":"1"}"#;
        write_frame(&mut buf, payload).unwrap();
        assert_eq!(&buf[..4], &(payload.len() as u32).to_le_bytes());
        let mut cur = io::Cursor::new(buf);
        let got = read_frame(&mut cur, 1024).unwrap().unwrap();
        assert_eq!(got.as_slice(), payload);
        assert!(read_frame(&mut cur, 1024).unwrap().is_none()); // clean EOF

        let mut too_big = io::Cursor::new(100u32.to_le_bytes().to_vec());
        assert!(read_frame(&mut too_big, 10).is_err());

        let mut truncated = io::Cursor::new(10u32.to_le_bytes().to_vec());
        assert!(read_frame(&mut truncated, 1024).is_err());
    }

    #[test]
    fn manifest_validation_checks_path_and_origin() {
        let dir = std::env::temp_dir().join(format!("vbx-manifest-test-{}", uuid::Uuid::new_v4()));
        std::fs::create_dir_all(&dir).unwrap();
        let path = dir.join("native-host.json");
        let exe = r"C:\Apps\VaultBox.exe";
        let good = json!({
            "name": NATIVE_HOST_NAME,
            "description": "x",
            "path": exe,
            "type": "stdio",
            "allowed_origins": [EXTENSION_ORIGIN],
        });
        std::fs::write(&path, serde_json::to_vec(&good).unwrap()).unwrap();
        assert!(manifest_is_valid(&path, exe));
        assert!(manifest_is_valid(&path, r"c:/apps/vaultbox.exe"));
        assert!(!manifest_is_valid(&path, r"C:\Other\VaultBox.exe"));
        std::fs::write(&path, serde_json::to_vec(&json!({"name": NATIVE_HOST_NAME, "path": exe, "type": "stdio", "allowed_origins": ["chrome-extension://other/"]})).unwrap()).unwrap();
        assert!(!manifest_is_valid(&path, exe));
        let _ = std::fs::remove_dir_all(&dir);
    }

    #[test]
    fn pipe_name_is_stable_and_data_dir_specific() {
        let a = pipe_name_for(Path::new(r"C:\Users\x\AppData\Roaming\com.vaultbox.app"));
        let a2 = pipe_name_for(Path::new(r"c:\users\x\appdata\roaming\com.vaultbox.app"));
        let b = pipe_name_for(Path::new(r"C:\Temp\vbx-other"));
        assert_eq!(a, a2);
        assert_ne!(a, b);
        assert!(a.starts_with(r"\\.\pipe\vaultbox-autofill-"));
        assert_eq!(a.len(), r"\\.\pipe\vaultbox-autofill-".len() + 8);
    }

    // -----------------------------------------------------------------------
    // Login-success auto save / update
    // -----------------------------------------------------------------------

    fn login_vault(items: Vec<Value>) -> Value {
        json!({
            "schemaVersion": 1,
            "vaultName": "test",
            "items": items,
            "categories": [
                {"id": "cat-games", "name": "游戏", "templateId": "tpl-games", "order": 0},
                {"id": "cat-dev", "name": "开发/服务器", "templateId": "tpl-dev", "order": 5},
                {"id": "cat-shopping", "name": "网站/购物", "templateId": "tpl-shopping", "order": 7},
            ],
            "templates": [
                {"id": "tpl-games", "name": "游戏账号", "fields": [
                    {"id": "f-platform", "label": "平台/渠道", "type": "select", "sensitive": false, "options": ["Steam", "Epic"]}
                ]},
                {"id": "tpl-dev", "name": "开发/服务器", "fields": [
                    {"id": "f-dev-host", "label": "主机地址", "type": "text", "sensitive": false},
                    {"id": "f-dev-token", "label": "密钥/令牌", "type": "password", "sensitive": true},
                ]},
                {"id": "tpl-shopping", "name": "网站/购物", "fields": []},
            ],
            "tags": [],
            "settings": {"autofillEnabled": true, "loginSaveEnabled": true},
            "meta": {"createdAt": "2026-01-01T00:00:00+08:00", "updatedAt": "2026-01-01T00:00:00+08:00", "appVersion": "0.1.0"},
        })
    }

    fn login_params(domain: &str, user: &str, pw: &str, title: &str) -> LoginSaveParams {
        LoginSaveParams {
            domain: domain.to_string(),
            origin: format!("https://{domain}"),
            username: user.to_string(),
            title: title.to_string(),
            password: pw.to_string(),
        }
    }

    #[test]
    fn login_save_creates_new_item_with_category_template_and_title() {
        let mut data = login_vault(vec![]);
        let out = apply_login_save_to_data(
            &mut data,
            &login_params("github.com", "  octocat ", "s3cret-pw", "Sign in to GitHub · GitHub"),
            NOW,
        )
        .unwrap();
        let (item, cat_id, cat_name) = match out {
            LoginSaveOutcome::Created { item, category_id, category_name, .. } => (item, category_id, category_name),
            _ => panic!("expected created"),
        };
        assert_eq!(cat_id, "cat-dev");
        assert_eq!(cat_name, "开发/服务器");
        assert_eq!(item["title"], "GitHub");
        assert_eq!(item["username"], "octocat");
        assert_eq!(item["password"], "s3cret-pw");
        assert_eq!(item["url"], "https://github.com/");
        assert_eq!(item["categoryId"], "cat-dev");
        assert_eq!(item["createdAt"], NOW);
        assert_eq!(item["updatedAt"], NOW);
        assert_eq!(item["lastUsedAt"], NOW);
        assert_eq!(item["passwordHistory"], json!([]));
        assert_eq!(item["desktopProcesses"], json!([]));
        // Template fields were copied with empty values.
        let cfs = item["customFields"].as_array().unwrap();
        assert_eq!(cfs.len(), 2);
        assert_eq!(cfs[0]["id"], "f-dev-host");
        assert_eq!(cfs[0]["value"], "");
        assert_eq!(cfs[1]["id"], "f-dev-token");
        assert_eq!(cfs[1]["type"], "password");
        assert_eq!(cfs[1]["sensitive"], true);
        assert_eq!(data["items"].as_array().unwrap().len(), 1);

        // A different account on the same site creates a second item instead of overwriting.
        let out2 = apply_login_save_to_data(
            &mut data,
            &login_params("github.com", "hubot", "other-pw", "GitHub"),
            "2026-12-29T10:00:05+08:00",
        )
        .unwrap();
        let item2 = match out2 {
            LoginSaveOutcome::Created { item, .. } => item,
            _ => panic!("expected second created item"),
        };
        assert_eq!(item2["username"], "hubot");
        assert_eq!(item2["categoryId"], "cat-dev");
        assert_eq!(data["items"].as_array().unwrap().len(), 2);
        assert_eq!(data["items"][0]["password"], "s3cret-pw");
    }

    #[test]
    fn login_save_updates_same_account_case_insensitive_and_pushes_history() {
        let mut a = item("a", "Bank", "alice@example.com", "old-pw", "https://bank.example.com/login");
        a["updatedAt"] = json!(NOW);
        a["passwordHistory"] = json!([{"password": "older-pw", "changedAt": "2026-01-01T00:00:00+08:00"}]);
        let b = item("b", "Bank Bob", "bob@example.com", "bob-pw", "https://bank.example.com");
        let mut data = login_vault(vec![a, b]);

        let out = apply_login_save_to_data(
            &mut data,
            &login_params("login.bank.example.com", " ALICE@example.com ", "new-pw", "Bank Login"),
            NOW,
        )
        .unwrap();
        let (item_id, history_count, prev, ts) = match out {
            LoginSaveOutcome::Updated { item_id, prev_item, new_password, history_count, updated_at, .. } => {
                assert_eq!(new_password, "new-pw");
                (item_id, history_count, prev_item, updated_at)
            }
            _ => panic!("expected updated"),
        };
        assert_eq!(item_id, "a");
        assert_eq!(history_count, 2);
        assert_eq!(prev["password"], "old-pw");
        assert_eq!(ts, "2026-12-28T10:00:01+08:00");
        let it = &data["items"][0];
        assert_eq!(it["password"], "new-pw");
        assert_eq!(it["passwordUpdatedAt"], ts);
        assert_eq!(it["updatedAt"], ts);
        assert_eq!(it["lastUsedAt"], ts);
        assert_eq!(it["updatedAt"], "2026-12-28T10:00:01+08:00");
        assert_eq!(it["passwordHistory"][0]["password"], "old-pw");
        assert_eq!(it["passwordHistory"][1]["password"], "older-pw");
        // Other account on the same site is untouched.
        assert_eq!(data["items"][1]["password"], "bob-pw");

        // Same account + same password again: no duplicate item, no history push, only lastUsed bumps.
        let out2 = apply_login_save_to_data(
            &mut data,
            &login_params("bank.example.com", "alice@example.com", "new-pw", "Bank"),
            NOW,
        )
        .unwrap();
        match out2 {
            LoginSaveOutcome::Unchanged { item_id, .. } => assert_eq!(item_id, "a"),
            _ => panic!("expected unchanged"),
        }
        assert_eq!(data["items"].as_array().unwrap().len(), 2);
        let it = &data["items"][0];
        assert_eq!(it["passwordHistory"].as_array().unwrap().len(), 2);
        assert_eq!(it["updatedAt"], "2026-12-28T10:00:02+08:00");
    }

    #[test]
    fn login_save_matches_saved_subdomain_from_parent_page_and_empty_usernames() {
        let mut a = item("a", "Site", "alice", "pw1", "https://login.example.com");
        a["lastUsedAt"] = json!("2026-12-20T00:00:00+08:00");
        let mut b = item("b", "Site B", "bob", "pw2", "https://example.com");
        b["lastUsedAt"] = json!("2026-12-21T00:00:00+08:00");
        let mut data = login_vault(vec![a, b]);

        // Saved URL is a subdomain of the page host: still the same site.
        let out = apply_login_save_to_data(
            &mut data,
            &login_params("example.com", "alice", "pw1-new", "Example"),
            NOW,
        )
        .unwrap();
        match out {
            LoginSaveOutcome::Updated { item_id, .. } => assert_eq!(item_id, "a"),
            _ => panic!("expected updated"),
        }

        // Password-only login (no username) with two accounts and no password match -> ambiguous.
        let err = apply_login_save_to_data(
            &mut data,
            &login_params("example.com", "", "brand-new-pw", "Example"),
            NOW,
        )
        .err()
        .unwrap();
        assert_eq!(err.0, "ambiguous");
        assert_eq!(data["items"].as_array().unwrap().len(), 2);

        // If the typed password equals one saved password, that item is selected (no change).
        let out = apply_login_save_to_data(
            &mut data,
            &login_params("example.com", "", "pw2", "Example"),
            NOW,
        )
        .unwrap();
        match out {
            LoginSaveOutcome::Unchanged { item_id, .. } => assert_eq!(item_id, "b"),
            _ => panic!("expected unchanged"),
        }

        // With a single matching site account, an empty username updates that account.
        let mut data = login_vault(vec![item("only", "Solo", "solo@example.com", "old", "https://solo.example.com")]);
        let out = apply_login_save_to_data(
            &mut data,
            &login_params("solo.example.com", "", "new-solo", "Solo Login"),
            NOW,
        )
        .unwrap();
        match out {
            LoginSaveOutcome::Updated { item_id, title, .. } => {
                assert_eq!(item_id, "only");
                assert_eq!(title, "Solo");
            }
            _ => panic!("expected update"),
        }
        assert_eq!(data["items"][0]["password"], "new-solo");

        // Empty vault: password-only login still creates an item (username empty).
        let mut empty = login_vault(vec![]);
        let out = apply_login_save_to_data(&mut empty, &login_params("newsite.example", "", "pw", "Newsite"), NOW).unwrap();
        match out {
            LoginSaveOutcome::Created { item, .. } => {
                assert_eq!(item["username"], "");
                assert_eq!(item["title"], "Newsite");
            }
            _ => panic!("expected created"),
        }
    }

    #[test]
    fn login_save_title_and_category_heuristics() {
        assert_eq!(suggest_title("登录 - 某某网", "www.example.com"), "某某网");
        assert_eq!(suggest_title("GitHub", "github.com"), "GitHub");
        assert_eq!(suggest_title("Google 账号登录", "accounts.google.com"), "Google");
        assert_eq!(suggest_title("登录", "login.example.com"), "example.com");
        assert_eq!(suggest_title("", "www.accounts.example.org"), "example.org");
        assert_eq!(suggest_title("", "accounts.google.com"), "google.com");
        assert_eq!(suggest_title("Sign in", "github.com"), "github.com");

        assert_eq!(detect_login_category_id("mail.qq.com 登录"), "cat-email");
        assert_eq!(detect_login_category_id("paypal.com Log in"), "cat-finance");
        assert_eq!(detect_login_category_id("store.steampowered.com Steam"), "cat-games");
        assert_eq!(detect_login_category_id("slack.com Sign in"), "cat-work");
        assert_eq!(detect_login_category_id("github.com GitHub"), "cat-dev");
        assert_eq!(detect_login_category_id("adobe.com Adobe"), "cat-software");
        assert_eq!(detect_login_category_id("weibo.com 微博"), "cat-social");
        assert_eq!(detect_login_category_id("www.taobao.com 淘宝"), "cat-shopping");
        assert_eq!(detect_login_category_id("some-random-site.example"), "cat-shopping");

        // Unknown category in vault falls back to cat-shopping, then first category.
        let data = json!({"categories": [{"id": "cat-games", "name": "游戏", "order": 0}]});
        assert_eq!(pick_category(&data, "github.com"), ("cat-games".to_string(), "游戏".to_string()));
        let none = json!({"categories": []});
        assert_eq!(pick_category(&none, "github.com"), (String::new(), String::new()));
    }

    #[test]
    fn login_save_validates_password_and_host() {
        let mut data = login_vault(vec![]);
        let err = apply_login_save_to_data(&mut data, &login_params("github.com", "u", "", "GitHub"), NOW).err().unwrap();
        assert_eq!(err.0, "bad_request");
        let err = apply_login_save_to_data(&mut data, &login_params("javascript:alert(1)", "u", "pw", "x"), NOW).err().unwrap();
        assert_eq!(err.0, "bad_request");
    }
}
