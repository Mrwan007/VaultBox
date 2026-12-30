//! LAN direct sync with the VaultBox Android app (same Wi-Fi only).
//!
//! Wire-compatible with server/lansync.mjs and the Android client
//! (src/android/sync.ts). The desktop only listens on the local network while
//! the user explicitly starts "手机同步" in Settings, and stops on lock/stop.
//! No internet access, no telemetry, no cloud relay.
//!
//! Pairing protocol (proto 1):
//!   1. Desktop shows an 8-char one-time pairing code (Crockford Base32,
//!      XXXX-XXXX) valid for 2 minutes; it rotates automatically and after
//!      every sync.
//!   2. Phone -> POST /vaultbox-sync/hello { client, nonce }
//!        Desktop -> { noncePC, salt, kdf:{mCost,tCost,pCost}, name, vaultName }
//!   3. Both sides derive:
//!        authKey    = Argon2id(normalizedCode, salt, kdf)
//!        sessionKey = HKDF-SHA256(authKey, salt = noncePhone || noncePC,
//!                                 info = "vaultbox-lan-sync-v1")
//!        phoneProof = HMAC-SHA256(authKey, "vaultbox-sync-phone:" + b64(noncePC) + ":" + b64(noncePhone))
//!        pcProof    = HMAC-SHA256(authKey, "vaultbox-sync-pc:" + b64(noncePhone) + ":" + b64(noncePC))
//!   4. Phone -> POST /vaultbox-sync/exchange { proof, payload }
//!        payload = XChaCha20-Poly1305(sessionKey, JSON({ data: phoneVault }), aad)
//!        Desktop verifies phoneProof, decrypts, merges with the local vault
//!        (by item id + updatedAt), saves the merged vault, and replies:
//!        { proofPC, payload: sealed(merged), stats }
//!   5. Phone verifies pcProof, decrypts and merges into its local vault.

use std::collections::HashMap;
use std::io::{Read, Write};
use std::net::{IpAddr, TcpListener, TcpStream, UdpSocket};
use std::path::PathBuf;
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Arc, Mutex};
use std::thread::{self, JoinHandle};
use std::time::{Duration, Instant};

use base64::{engine::general_purpose::STANDARD as B64, Engine as _};
use hkdf::Hkdf;
use hmac::{Hmac, Mac};
use rand::rngs::OsRng;
use rand::RngCore;
use serde_json::{json, Map, Value};
use sha2::Sha256;
use zeroize::Zeroizing;

use crate::crypto::{self, KdfParams, Sealed};
use crate::storage;
use crate::Inner;

pub const SYNC_PROTO: u32 = 1;
const SYNC_AAD: &[u8] = b"vaultbox:lan-sync:v1";
const SYNC_INFO: &[u8] = b"vaultbox-lan-sync-v1";
const DISCOVERY_MAGIC: &str = "VAULTBOX_DISCOVER_V1";
const DISCOVERY_PORT: u16 = 17896;
const HTTP_PORT_START: u16 = 17895;
const HTTP_PORT_TRIES: u16 = 10;
const CODE_TTL: Duration = Duration::from_secs(120);
const PENDING_TTL: Duration = Duration::from_secs(30);
const MAX_ATTEMPTS: u32 = 5;
const MAX_SMALL_BODY: usize = 64 * 1024;
const MAX_SYNC_BODY: usize = 32 * 1024 * 1024;
const PAIR_M_COST: u32 = 19456;
const PAIR_T_COST: u32 = 2;
const PAIR_P_COST: u32 = 1;

const CROCKFORD: &[u8; 32] = b"0123456789ABCDEFGHJKMNPQRSTVWXYZ";
const TAG_COLORS: [&str; 10] = [
    "#22d3ee", "#60a5fa", "#a78bfa", "#f472b6", "#fb7185", "#fb923c", "#facc15", "#4ade80", "#2dd4bf",
    "#94a3b8",
];

// ---------------------------------------------------------------------------
// Helpers
// ---------------------------------------------------------------------------

fn hex(bytes: &[u8]) -> String {
    let mut out = String::with_capacity(bytes.len() * 2);
    for b in bytes {
        out.push_str(&format!("{:02x}", b));
    }
    out
}

fn ct_eq(a: &[u8], b: &[u8]) -> bool {
    if a.len() != b.len() {
        return false;
    }
    let mut diff = 0u8;
    for i in 0..a.len() {
        diff |= a[i] ^ b[i];
    }
    diff == 0
}

fn generate_code() -> String {
    let mut bytes = [0u8; 8];
    OsRng.fill_bytes(&mut bytes);
    let mut raw = String::with_capacity(8);
    for b in bytes {
        raw.push(CROCKFORD[(b & 31) as usize] as char);
    }
    format!("{}-{}", &raw[..4], &raw[4..])
}

fn normalize_code(input: &str) -> String {
    input
        .to_ascii_uppercase()
        .chars()
        .filter(|c| c.is_ascii_alphanumeric())
        .map(|c| match c {
            'O' => '0',
            'I' | 'L' => '1',
            other => other,
        })
        .collect()
}

fn hmac_hex(key: &[u8], msg: &str) -> String {
    let mut mac = <Hmac<Sha256> as Mac>::new_from_slice(key).expect("hmac accepts any key size");
    mac.update(msg.as_bytes());
    hex(&mac.finalize().into_bytes())
}

fn phone_proof(auth_key: &[u8; 32], nonce_phone_b64: &str, nonce_pc_b64: &str) -> String {
    hmac_hex(
        auth_key,
        &format!("vaultbox-sync-phone:{nonce_pc_b64}:{nonce_phone_b64}"),
    )
}

fn pc_proof(auth_key: &[u8; 32], nonce_phone_b64: &str, nonce_pc_b64: &str) -> String {
    hmac_hex(
        auth_key,
        &format!("vaultbox-sync-pc:{nonce_phone_b64}:{nonce_pc_b64}"),
    )
}

fn derive_session_key(auth_key: &[u8; 32], nonce_phone: &[u8], nonce_pc: &[u8]) -> [u8; 32] {
    let mut salt = Vec::with_capacity(nonce_phone.len() + nonce_pc.len());
    salt.extend_from_slice(nonce_phone);
    salt.extend_from_slice(nonce_pc);
    let hk = Hkdf::<Sha256>::new(Some(&salt), auth_key);
    let mut okm = [0u8; 32];
    hk.expand(SYNC_INFO, &mut okm).expect("32-byte hkdf output");
    okm
}

fn host_name() -> String {
    std::env::var("COMPUTERNAME")
        .or_else(|_| std::env::var("HOSTNAME"))
        .unwrap_or_else(|_| "VaultBox PC".to_string())
}

fn is_private_ip(ip: &str) -> bool {
    if ip.starts_with("192.168.") || ip.starts_with("10.") {
        return true;
    }
    let mut parts = ip.split('.');
    if parts.next() == Some("172") {
        if let Some(second) = parts.next().and_then(|s| s.parse::<u8>().ok()) {
            return (16..=31).contains(&second);
        }
    }
    false
}

pub fn lan_addresses() -> Vec<String> {
    let mut out: Vec<String> = Vec::new();
    if let Ok(ifs) = if_addrs::get_if_addrs() {
        for iface in ifs {
            if iface.is_loopback() {
                continue;
            }
            if let IpAddr::V4(v4) = iface.ip() {
                if v4.is_loopback() || v4.is_link_local() {
                    continue;
                }
                let s = v4.to_string();
                if !out.contains(&s) {
                    out.push(s);
                }
            }
        }
    }
    out.sort_by_key(|ip| if is_private_ip(ip) { 0 } else { 1 });
    out
}

fn time_of(v: Option<&Value>) -> i64 {
    v.and_then(|x| x.as_str())
        .and_then(|s| chrono::DateTime::parse_from_rfc3339(s).ok())
        .map(|d| d.timestamp_millis())
        .unwrap_or(0)
}

/// Merge two vault data documents. Mirrors mergeVaultData() in server/lansync.mjs
/// and mergeBackupData() in src/utils.ts: local settings/meta win,
/// templates/categories/tags are unioned, items are matched by id with the
/// newer updatedAt winning.
pub fn merge_vault_data(local: &Value, incoming: &Value) -> (Value, Value) {
    let empty = Map::new();
    let base = local.as_object().unwrap_or(&empty);
    let inc = incoming.as_object().unwrap_or(&empty);
    let get_arr = |m: &Map<String, Value>, key: &str| -> Vec<Value> {
        m.get(key)
            .and_then(|v| v.as_array())
            .cloned()
            .unwrap_or_default()
    };

    let mut added_items = 0u64;
    let mut updated_items = 0u64;
    let mut added_categories = 0u64;
    let mut added_templates = 0u64;
    let mut added_tags = 0u64;

    let mut templates = get_arr(base, "templates");
    for t in get_arr(inc, "templates") {
        if let Some(id) = t.get("id").and_then(|v| v.as_str()) {
            if !templates
                .iter()
                .any(|x| x.get("id").and_then(|v| v.as_str()) == Some(id))
            {
                templates.push(t);
                added_templates += 1;
            }
        }
    }

    let mut categories = get_arr(base, "categories");
    for c in get_arr(inc, "categories") {
        if let Some(id) = c.get("id").and_then(|v| v.as_str()).map(|s| s.to_string()) {
            if !categories
                .iter()
                .any(|x| x.get("id").and_then(|v| v.as_str()) == Some(id.as_str()))
            {
                let max_order = categories
                    .iter()
                    .map(|x| x.get("order").and_then(|v| v.as_f64()).unwrap_or(0.0))
                    .fold(0.0_f64, f64::max);
                let mut obj = c.as_object().cloned().unwrap_or_default();
                obj.insert("order".to_string(), json!(max_order + 1.0));
                categories.push(Value::Object(obj));
                added_categories += 1;
            }
        }
    }

    let mut tags = get_arr(base, "tags");
    for t in get_arr(inc, "tags") {
        if let Some(name) = t.get("name").and_then(|v| v.as_str()) {
            if !tags
                .iter()
                .any(|x| x.get("name").and_then(|v| v.as_str()) == Some(name))
            {
                tags.push(t);
                added_tags += 1;
            }
        }
    }

    let mut items = get_arr(base, "items");
    let mut index: HashMap<String, usize> = HashMap::new();
    for (i, it) in items.iter().enumerate() {
        if let Some(id) = it.get("id").and_then(|v| v.as_str()) {
            index.insert(id.to_string(), i);
        }
    }
    for item in get_arr(inc, "items") {
        let id = match item.get("id").and_then(|v| v.as_str()) {
            Some(id) => id.to_string(),
            None => continue,
        };
        if let Some(&idx) = index.get(&id) {
            if time_of(item.get("updatedAt")) > time_of(items[idx].get("updatedAt")) {
                items[idx] = item;
                updated_items += 1;
            }
        } else {
            index.insert(id, items.len());
            items.push(item);
            added_items += 1;
        }
    }

    // ensureTags: every tag name used by an item must have a TagDef.
    let item_tag_names: Vec<String> = items
        .iter()
        .flat_map(|it| {
            it.get("tags")
                .and_then(|v| v.as_array())
                .map(|a| {
                    a.iter()
                        .filter_map(|x| x.as_str().map(|s| s.to_string()))
                        .collect::<Vec<_>>()
                })
                .unwrap_or_default()
        })
        .collect();
    for raw in item_tag_names {
        let name = raw.trim().to_string();
        if name.is_empty() {
            continue;
        }
        if !tags
            .iter()
            .any(|t| t.get("name").and_then(|v| v.as_str()) == Some(name.as_str()))
        {
            let color = TAG_COLORS[tags.len() % TAG_COLORS.len()];
            tags.push(json!({ "name": name, "color": color }));
        }
    }

    let mut merged = base.clone();
    merged.insert("templates".to_string(), Value::Array(templates));
    merged.insert("categories".to_string(), Value::Array(categories));
    merged.insert("tags".to_string(), Value::Array(tags));
    merged.insert("items".to_string(), Value::Array(items));

    let stats = json!({
        "addedItems": added_items,
        "updatedItems": updated_items,
        "addedCategories": added_categories,
        "addedTemplates": added_templates,
        "addedTags": added_tags,
    });
    (Value::Object(merged), stats)
}

// ---------------------------------------------------------------------------
// HTTP helpers
// ---------------------------------------------------------------------------

fn find_header_end(buf: &[u8]) -> Option<usize> {
    buf.windows(4).position(|w| w == b"\r\n\r\n")
}

fn read_http_request(stream: &mut TcpStream) -> Result<(String, String, Vec<u8>), (u16, String)> {
    let mut buf: Vec<u8> = Vec::new();
    let mut tmp = [0u8; 4096];
    let header_end;
    loop {
        let n = stream
            .read(&mut tmp)
            .map_err(|_| (400u16, "请求读取失败".to_string()))?;
        if n == 0 {
            return Err((400, "请求为空".to_string()));
        }
        buf.extend_from_slice(&tmp[..n]);
        if let Some(pos) = find_header_end(&buf) {
            header_end = pos;
            break;
        }
        if buf.len() > 64 * 1024 {
            return Err((431, "请求头过大".to_string()));
        }
    }
    let head = String::from_utf8_lossy(&buf[..header_end]).to_string();
    let mut lines = head.split("\r\n");
    let req_line = lines.next().unwrap_or("");
    let mut parts = req_line.split_whitespace();
    let method = parts.next().unwrap_or("").to_string();
    let path = parts
        .next()
        .unwrap_or("/")
        .split('?')
        .next()
        .unwrap_or("/")
        .to_string();
    let mut content_length = 0usize;
    for line in lines {
        if let Some((k, v)) = line.split_once(':') {
            if k.trim().eq_ignore_ascii_case("content-length") {
                content_length = v.trim().parse::<usize>().unwrap_or(0);
            }
        }
    }
    if content_length > MAX_SYNC_BODY {
        return Err((413, "请求内容过大".to_string()));
    }
    let mut body: Vec<u8> = buf[header_end + 4..].to_vec();
    while body.len() < content_length {
        let n = stream
            .read(&mut tmp)
            .map_err(|_| (400u16, "请求读取失败".to_string()))?;
        if n == 0 {
            break;
        }
        body.extend_from_slice(&tmp[..n]);
        if body.len() > MAX_SYNC_BODY {
            return Err((413, "请求内容过大".to_string()));
        }
    }
    body.truncate(content_length);
    Ok((method, path, body))
}

fn write_json(stream: &mut TcpStream, status: u16, value: &Value) {
    let body = serde_json::to_vec(value).unwrap_or_else(|_| b"{\"ok\":false}".to_vec());
    let reason = match status {
        200 => "OK",
        400 => "Bad Request",
        403 => "Forbidden",
        404 => "Not Found",
        405 => "Method Not Allowed",
        409 => "Conflict",
        413 => "Payload Too Large",
        423 => "Locked",
        431 => "Request Header Fields Too Large",
        _ => "Internal Server Error",
    };
    let head = format!(
        "HTTP/1.1 {} {}\r\nContent-Type: application/json; charset=utf-8\r\nContent-Length: {}\r\nCache-Control: no-store\r\nConnection: close\r\n\r\n",
        status,
        reason,
        body.len()
    );
    let _ = stream.write_all(head.as_bytes());
    let _ = stream.write_all(&body);
    let _ = stream.flush();
}

// ---------------------------------------------------------------------------
// LanSync state
// ---------------------------------------------------------------------------

#[derive(Clone)]
struct Pending {
    nonce_phone: Vec<u8>,
    nonce_pc: Vec<u8>,
    kdf: KdfParams,
    expires_at: Instant,
    attempts: u32,
}

struct SyncState {
    running: bool,
    port: u16,
    code: String,
    code_expires: Instant,
    pending: Option<Pending>,
    revision: u64,
    last_sync_at: Option<String>,
    last_stats: Option<Value>,
    last_error: Option<String>,
    last_merged: Option<Value>,
}

struct ServerCtl {
    stop: Arc<AtomicBool>,
    handles: Vec<JoinHandle<()>>,
}

pub struct LanSync {
    inner: Arc<Mutex<Inner>>,
    vault_path: PathBuf,
    state: Mutex<SyncState>,
    ctl: Mutex<Option<ServerCtl>>,
}

impl LanSync {
    pub fn new(inner: Arc<Mutex<Inner>>, vault_path: PathBuf) -> Self {
        let st = SyncState {
            running: false,
            port: 0,
            code: String::new(),
            code_expires: Instant::now(),
            pending: None,
            revision: 0,
            last_sync_at: None,
            last_stats: None,
            last_error: None,
            last_merged: None,
        };
        Self {
            inner,
            vault_path,
            state: Mutex::new(st),
            ctl: Mutex::new(None),
        }
    }

    fn rotate_code(st: &mut SyncState) {
        st.code = generate_code();
        st.code_expires = Instant::now() + CODE_TTL;
        st.pending = None;
    }

    fn ensure_fresh(st: &mut SyncState) {
        let now = Instant::now();
        if let Some(p) = &st.pending {
            if now > p.expires_at {
                st.pending = None;
            }
        }
        if now > st.code_expires && st.pending.is_none() {
            Self::rotate_code(st);
        }
    }

    fn session_dek(&self) -> Result<Zeroizing<[u8; 32]>, String> {
        let inner = self
            .inner
            .lock()
            .map_err(|_| "内部状态异常，请重启应用".to_string())?;
        inner
            .session
            .as_ref()
            .map(|s| s.dek.clone())
            .ok_or_else(|| "保险库已锁定，请先解锁".to_string())
    }

    fn current_vault_data(&self) -> Result<Value, String> {
        let dek = self.session_dek()?;
        let env = storage::read_envelope(&self.vault_path)?;
        let raw = crypto::open_with_key(&dek, &env.payload, crypto::AAD_PAYLOAD)
            .map_err(|_| "保险库数据解密失败，文件可能已损坏".to_string())?;
        serde_json::from_slice(&raw).map_err(|_| "保险库内容格式无效".to_string())
    }

    fn apply_merged(&self, merged: &Value) -> Result<Value, String> {
        let dek = self.session_dek()?;
        let mut env = storage::read_envelope(&self.vault_path)?;
        let saved_at = storage::now_rfc3339();
        let mut next = merged.clone();
        if let Some(obj) = next.as_object_mut() {
            let meta = obj.entry("meta".to_string()).or_insert_with(|| json!({}));
            if !meta.is_object() {
                *meta = json!({});
            }
            if let Some(m) = meta.as_object_mut() {
                m.insert("updatedAt".to_string(), json!(saved_at));
                if !m.contains_key("createdAt") {
                    m.insert("createdAt".to_string(), json!(saved_at));
                }
                m.insert("appVersion".to_string(), json!(env!("CARGO_PKG_VERSION")));
            }
        }
        let plaintext = serde_json::to_vec(&next).map_err(|e| format!("序列化失败: {e}"))?;
        env.payload = crypto::seal_with_key(&dek, &plaintext, crypto::AAD_PAYLOAD)?;
        storage::save_envelope_atomic(&self.vault_path, &env)?;
        Ok(next)
    }

    pub fn status(&self, since: u64) -> Value {
        let mut st = match self.state.lock() {
            Ok(g) => g,
            Err(_) => {
                return json!({
                    "active": false, "proto": SYNC_PROTO, "port": 0, "addresses": [],
                    "code": "", "codeExpiresAt": Value::Null, "codeTtlSeconds": 0,
                    "revision": 0, "lastSyncAt": Value::Null, "lastStats": Value::Null,
                    "lastError": Value::Null, "data": Value::Null
                })
            }
        };
        if !st.running {
            return json!({
                "active": false,
                "proto": SYNC_PROTO,
                "port": 0,
                "addresses": [],
                "code": "",
                "codeExpiresAt": Value::Null,
                "codeTtlSeconds": 0,
                "revision": st.revision,
                "lastSyncAt": st.last_sync_at.clone(),
                "lastStats": st.last_stats.clone(),
                "lastError": st.last_error.clone(),
                "data": Value::Null
            });
        }
        Self::ensure_fresh(&mut st);
        let remaining = st.code_expires.saturating_duration_since(Instant::now());
        let ttl_secs = remaining.as_secs() + if remaining.subsec_nanos() > 0 { 1 } else { 0 };
        let expires_iso = (chrono::Utc::now() + chrono::Duration::seconds(ttl_secs as i64))
            .to_rfc3339_opts(chrono::SecondsFormat::Secs, true);
        let data = if st.revision > since {
            st.last_merged.clone().unwrap_or(Value::Null)
        } else {
            Value::Null
        };
        json!({
            "active": true,
            "proto": SYNC_PROTO,
            "port": st.port,
            "addresses": lan_addresses(),
            "code": st.code,
            "codeExpiresAt": expires_iso,
            "codeTtlSeconds": ttl_secs,
            "revision": st.revision,
            "lastSyncAt": st.last_sync_at.clone(),
            "lastStats": st.last_stats.clone(),
            "lastError": st.last_error.clone(),
            "data": data
        })
    }

    pub fn start(self: &Arc<Self>) -> Result<Value, String> {
        // Must be unlocked: propagates "保险库已锁定，请先解锁" otherwise.
        self.current_vault_data()?;
        {
            let st = self
                .state
                .lock()
                .map_err(|_| "内部状态异常，请重启应用".to_string())?;
            if st.running {
                drop(st);
                return Ok(self.status(0));
            }
        }

        let mut listener_opt = None;
        let mut chosen = 0u16;
        for p in HTTP_PORT_START..(HTTP_PORT_START + HTTP_PORT_TRIES) {
            match TcpListener::bind(("0.0.0.0", p)) {
                Ok(l) => {
                    let _ = l.set_nonblocking(true);
                    listener_opt = Some(l);
                    chosen = p;
                    break;
                }
                Err(_) => continue,
            }
        }
        let listener = listener_opt.ok_or_else(|| {
            format!(
                "无法开启局域网同步（端口 {}–{} 被占用）",
                HTTP_PORT_START,
                HTTP_PORT_START + HTTP_PORT_TRIES - 1
            )
        })?;

        // UDP discovery responder (best-effort; manual IP entry still works).
        let udp = UdpSocket::bind(("0.0.0.0", DISCOVERY_PORT)).ok().and_then(|s| {
            let _ = s.set_read_timeout(Some(Duration::from_millis(200)));
            let _ = s.set_broadcast(true);
            Some(s)
        });

        {
            let mut st = self
                .state
                .lock()
                .map_err(|_| "内部状态异常，请重启应用".to_string())?;
            st.running = true;
            st.port = chosen;
            st.pending = None;
            st.last_error = None;
            Self::rotate_code(&mut st);
        }

        let stop = Arc::new(AtomicBool::new(false));
        let mut handles: Vec<JoinHandle<()>> = Vec::new();

        {
            let this = self.clone();
            let stop_flag = stop.clone();
            handles.push(thread::spawn(move || {
                while !stop_flag.load(Ordering::SeqCst) {
                    match listener.accept() {
                        Ok((stream, _)) => {
                            let this2 = this.clone();
                            thread::spawn(move || {
                                this2.handle_conn(stream);
                            });
                        }
                        Err(ref e) if e.kind() == std::io::ErrorKind::WouldBlock => {
                            thread::sleep(Duration::from_millis(40));
                        }
                        Err(_) => thread::sleep(Duration::from_millis(80)),
                    }
                }
            }));
        }

        if let Some(sock) = udp {
            let stop_flag = stop.clone();
            let port = chosen;
            handles.push(thread::spawn(move || {
                let mut buf = [0u8; 512];
                while !stop_flag.load(Ordering::SeqCst) {
                    match sock.recv_from(&mut buf) {
                        Ok((n, addr)) => {
                            let is_probe = std::str::from_utf8(&buf[..n])
                                .map(|s| s.trim() == DISCOVERY_MAGIC)
                                .unwrap_or(false);
                            if is_probe {
                                let reply = json!({
                                    "app": "vaultbox", "proto": SYNC_PROTO, "port": port, "name": host_name()
                                })
                                .to_string();
                                let _ = sock.send_to(reply.as_bytes(), addr);
                            }
                        }
                        Err(ref e)
                            if e.kind() == std::io::ErrorKind::WouldBlock
                                || e.kind() == std::io::ErrorKind::TimedOut =>
                        {
                            continue;
                        }
                        Err(_) => thread::sleep(Duration::from_millis(50)),
                    }
                }
            }));
        }

        {
            let mut ctl = self
                .ctl
                .lock()
                .map_err(|_| "内部状态异常，请重启应用".to_string())?;
            *ctl = Some(ServerCtl { stop, handles });
        }
        Ok(self.status(0))
    }

    pub fn stop(&self) {
        if let Ok(mut st) = self.state.lock() {
            st.running = false;
            st.port = 0;
            st.pending = None;
            st.code = String::new();
            st.last_merged = None;
            st.last_error = None;
        }
        let ctl = self.ctl.lock().ok().and_then(|mut g| g.take());
        if let Some(c) = ctl {
            c.stop.store(true, Ordering::SeqCst);
            for h in c.handles {
                let _ = h.join();
            }
        }
    }

    fn handle_conn(self: &Arc<Self>, mut stream: TcpStream) {
        let _ = stream.set_read_timeout(Some(Duration::from_secs(10)));
        let _ = stream.set_write_timeout(Some(Duration::from_secs(30)));
        let (method, path, body) = match read_http_request(&mut stream) {
            Ok(v) => v,
            Err((status, msg)) => {
                write_json(&mut stream, status, &json!({ "ok": false, "error": msg }));
                return;
            }
        };
        match (method.as_str(), path.as_str()) {
            ("GET", "/vaultbox-sync/ping") => write_json(
                &mut stream,
                200,
                &json!({ "ok": true, "app": "vaultbox", "proto": SYNC_PROTO, "name": host_name() }),
            ),
            ("POST", "/vaultbox-sync/hello") => self.handle_hello(&mut stream, &body),
            ("POST", "/vaultbox-sync/exchange") => self.handle_exchange(&mut stream, &body),
            (_, "/vaultbox-sync/ping")
            | (_, "/vaultbox-sync/hello")
            | (_, "/vaultbox-sync/exchange") => {
                write_json(&mut stream, 405, &json!({ "ok": false, "error": "method not allowed" }))
            }
            _ => write_json(&mut stream, 404, &json!({ "ok": false, "error": "not found" })),
        }
    }

    fn handle_hello(&self, stream: &mut TcpStream, body: &[u8]) {
        if body.len() > MAX_SMALL_BODY {
            write_json(stream, 413, &json!({ "ok": false, "error": "请求内容过大" }));
            return;
        }
        let req: Value = match serde_json::from_slice::<Value>(body) {
            Ok(v) if v.is_object() => v,
            _ => {
                write_json(stream, 400, &json!({ "ok": false, "error": "请求格式无效" }));
                return;
            }
        };
        let nonce_phone = B64
            .decode(req.get("nonce").and_then(|v| v.as_str()).unwrap_or(""))
            .unwrap_or_default();
        if nonce_phone.len() != 16 {
            write_json(stream, 400, &json!({ "ok": false, "error": "握手参数无效" }));
            return;
        }
        let vault_data = match self.current_vault_data() {
            Ok(d) => d,
            Err(_) => {
                write_json(
                    stream,
                    423,
                    &json!({ "ok": false, "error": "电脑端保险库已锁定，请先在电脑上解锁" }),
                );
                return;
            }
        };
        let vault_name = vault_data
            .get("vaultName")
            .and_then(|v| v.as_str())
            .unwrap_or("我的保险库")
            .to_string();
        let mut nonce_pc = [0u8; 16];
        OsRng.fill_bytes(&mut nonce_pc);
        let kdf = KdfParams::with_cost(PAIR_M_COST, PAIR_T_COST, PAIR_P_COST);
        {
            let mut st = match self.state.lock() {
                Ok(g) => g,
                Err(_) => {
                    write_json(stream, 500, &json!({ "ok": false, "error": "内部状态异常" }));
                    return;
                }
            };
            if !st.running {
                drop(st);
                write_json(stream, 409, &json!({ "ok": false, "error": "电脑端同步已关闭" }));
                return;
            }
            Self::ensure_fresh(&mut st);
            st.pending = Some(Pending {
                nonce_phone,
                nonce_pc: nonce_pc.to_vec(),
                kdf: kdf.clone(),
                expires_at: Instant::now() + PENDING_TTL,
                attempts: 0,
            });
            st.last_error = None;
        }
        write_json(
            stream,
            200,
            &json!({
                "ok": true,
                "proto": SYNC_PROTO,
                "noncePC": B64.encode(nonce_pc),
                "salt": kdf.salt,
                "kdf": { "mCost": kdf.m_cost, "tCost": kdf.t_cost, "pCost": kdf.p_cost },
                "name": host_name(),
                "vaultName": vault_name
            }),
        );
    }

    fn handle_exchange(&self, stream: &mut TcpStream, body: &[u8]) {
        let req: Value = match serde_json::from_slice::<Value>(body) {
            Ok(v) if v.is_object() => v,
            _ => {
                write_json(stream, 400, &json!({ "ok": false, "error": "请求格式无效" }));
                return;
            }
        };
        let proof = req
            .get("proof")
            .and_then(|v| v.as_str())
            .unwrap_or("")
            .to_string();
        let sealed_in: Sealed = match serde_json::from_value(req.get("payload").cloned().unwrap_or(Value::Null)) {
            Ok(s) => s,
            Err(_) => {
                write_json(stream, 400, &json!({ "ok": false, "error": "同步数据无效或已损坏，请重试" }));
                return;
            }
        };

        let mut st = match self.state.lock() {
            Ok(g) => g,
            Err(_) => {
                write_json(stream, 500, &json!({ "ok": false, "error": "内部状态异常" }));
                return;
            }
        };
        let expired = match &st.pending {
            Some(p) => Instant::now() > p.expires_at,
            None => true,
        };
        if expired {
            st.pending = None;
            st.last_error = Some("配对已过期，请在电脑上刷新配对码后重试".to_string());
            Self::rotate_code(&mut st);
            drop(st);
            write_json(
                stream,
                409,
                &json!({ "ok": false, "error": "配对已过期，请在电脑上刷新配对码后重试" }),
            );
            return;
        }
        let pending = match st.pending.as_ref() {
            Some(p) => p.clone(),
            None => {
                drop(st);
                write_json(stream, 409, &json!({ "ok": false, "error": "配对已过期，请在电脑上刷新配对码后重试" }));
                return;
            }
        };
        let auth_key = match crypto::derive_kek(normalize_code(&st.code).as_bytes(), &pending.kdf) {
            Ok(k) => k,
            Err(_) => {
                drop(st);
                write_json(stream, 500, &json!({ "ok": false, "error": "密钥派生失败" }));
                return;
            }
        };
        let np_b64 = B64.encode(&pending.nonce_phone);
        let nc_b64 = B64.encode(&pending.nonce_pc);
        let expected = phone_proof(&auth_key, &np_b64, &nc_b64);
        if !ct_eq(proof.as_bytes(), expected.as_bytes()) {
            let mut attempts = 0u32;
            if let Some(p) = st.pending.as_mut() {
                p.attempts += 1;
                attempts = p.attempts;
            }
            if attempts >= MAX_ATTEMPTS {
                Self::rotate_code(&mut st);
                st.last_error = Some("配对码错误次数过多，已刷新配对码".to_string());
                drop(st);
                write_json(
                    stream,
                    403,
                    &json!({ "ok": false, "error": "配对码错误次数过多，电脑端已刷新配对码" }),
                );
            } else {
                st.last_error = Some("配对码不正确".to_string());
                drop(st);
                write_json(
                    stream,
                    403,
                    &json!({ "ok": false, "error": "配对码不正确，请核对电脑上显示的配对码" }),
                );
            }
            return;
        }

        let session_key = derive_session_key(&auth_key, &pending.nonce_phone, &pending.nonce_pc);
        let raw = match crypto::open_with_key(&session_key, &sealed_in, SYNC_AAD) {
            Ok(r) => r,
            Err(_) => {
                let mut attempts = 0u32;
                if let Some(p) = st.pending.as_mut() {
                    p.attempts += 1;
                    attempts = p.attempts;
                }
                if attempts >= MAX_ATTEMPTS {
                    Self::rotate_code(&mut st);
                }
                st.last_error = Some("同步数据校验失败".to_string());
                drop(st);
                write_json(
                    stream,
                    400,
                    &json!({ "ok": false, "error": "同步数据无效或已损坏，请重试" }),
                );
                return;
            }
        };
        let parsed: Value = match serde_json::from_slice(&raw) {
            Ok(v) => v,
            Err(_) => {
                drop(st);
                write_json(
                    stream,
                    400,
                    &json!({ "ok": false, "error": "同步数据无效或已损坏，请重试" }),
                );
                return;
            }
        };
        let incoming = match parsed.get("data") {
            Some(d) if d.get("items").map(|i| i.is_array()).unwrap_or(false) => d.clone(),
            _ => {
                drop(st);
                write_json(
                    stream,
                    400,
                    &json!({ "ok": false, "error": "同步数据无效或已损坏，请重试" }),
                );
                return;
            }
        };
        let local = match self.current_vault_data() {
            Ok(d) => d,
            Err(_) => {
                st.pending = None;
                Self::rotate_code(&mut st);
                drop(st);
                write_json(
                    stream,
                    423,
                    &json!({ "ok": false, "error": "电脑端保险库已锁定，请先在电脑上解锁" }),
                );
                return;
            }
        };
        let (merged, stats) = merge_vault_data(&local, &incoming);
        let saved = match self.apply_merged(&merged) {
            Ok(v) => v,
            Err(e) => {
                drop(st);
                write_json(stream, 500, &json!({ "ok": false, "error": e }));
                return;
            }
        };
        let reply_plain = match serde_json::to_vec(&json!({ "data": saved })) {
            Ok(v) => v,
            Err(_) => {
                drop(st);
                write_json(stream, 500, &json!({ "ok": false, "error": "同步数据序列化失败" }));
                return;
            }
        };
        let reply_sealed = match crypto::seal_with_key(&session_key, &reply_plain, SYNC_AAD) {
            Ok(s) => s,
            Err(_) => {
                drop(st);
                write_json(stream, 500, &json!({ "ok": false, "error": "加密失败" }));
                return;
            }
        };
        let proof_pc = pc_proof(&auth_key, &np_b64, &nc_b64);
        st.revision += 1;
        st.last_sync_at = Some(chrono::Utc::now().to_rfc3339_opts(chrono::SecondsFormat::Secs, true));
        st.last_stats = Some(stats.clone());
        st.last_merged = Some(saved);
        st.last_error = None;
        st.pending = None;
        Self::rotate_code(&mut st);
        drop(st);
        write_json(
            stream,
            200,
            &json!({ "ok": true, "proofPC": proof_pc, "payload": reply_sealed, "stats": stats }),
        );
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::fs;

    use crate::crypto::{self, KdfParams, Sealed};
    use crate::storage::{self, Envelope, KeyWrap};
    use crate::{Session, UnlockVia};

    fn http_post(port: u16, path: &str, body: &Value) -> (u16, Value) {
        let mut stream = TcpStream::connect(("127.0.0.1", port)).expect("connect");
        stream
            .set_read_timeout(Some(Duration::from_secs(15)))
            .unwrap();
        let body_bytes = serde_json::to_vec(body).unwrap();
        let req = format!(
            "POST {} HTTP/1.1\r\nHost: 127.0.0.1\r\nContent-Type: application/json\r\nContent-Length: {}\r\nConnection: close\r\n\r\n",
            path,
            body_bytes.len()
        );
        stream.write_all(req.as_bytes()).unwrap();
        stream.write_all(&body_bytes).unwrap();
        stream.flush().unwrap();
        let mut buf = Vec::new();
        stream.read_to_end(&mut buf).unwrap();
        let pos = find_header_end(&buf).expect("response headers");
        let head = String::from_utf8_lossy(&buf[..pos]).to_string();
        let status = head
            .split_whitespace()
            .nth(1)
            .and_then(|s| s.parse::<u16>().ok())
            .unwrap_or(0);
        let json: Value = serde_json::from_slice(&buf[pos + 4..]).unwrap_or(Value::Null);
        (status, json)
    }

    #[test]
    fn lan_sync_roundtrip_merges_and_rotates() {
        let dir = std::env::temp_dir().join(format!(
            "vaultbox-lansync-test-{}-{}",
            std::process::id(),
            chrono::Utc::now().timestamp_nanos_opt().unwrap_or(0)
        ));
        fs::create_dir_all(&dir).unwrap();
        let vault_path = storage::vault_path(&dir);
        let dek = crypto::random_dek();
        let local_data = json!({
            "vaultName": "RustSync",
            "items": [
                { "id": "local-1", "title": "电脑条目", "updatedAt": "2026-01-01T00:00:00+08:00", "tags": ["电脑"] },
                { "id": "shared-1", "title": "旧标题", "updatedAt": "2026-01-01T00:00:00+08:00", "tags": [] }
            ],
            "templates": [],
            "categories": [],
            "tags": [],
            "settings": {},
            "meta": {}
        });
        let kdf = KdfParams::with_cost(8, 1, 1);
        let sealed_dummy = crypto::seal_with_key(&dek, b"x", crypto::AAD_DEK).unwrap();
        let env = Envelope {
            format: storage::VAULT_FORMAT.to_string(),
            version: storage::VAULT_VERSION,
            pw: KeyWrap {
                kdf: kdf.clone(),
                sealed: sealed_dummy.clone(),
            },
            recovery: KeyWrap {
                kdf,
                sealed: sealed_dummy,
            },
            payload: crypto::seal_with_key(&dek, &serde_json::to_vec(&local_data).unwrap(), crypto::AAD_PAYLOAD)
                .unwrap(),
        };
        storage::save_envelope_atomic(&vault_path, &env).unwrap();

        let inner = Arc::new(Mutex::new(Inner {
            session: Some(Session {
                dek: dek.clone(),
                via: UnlockVia::Password,
            }),
        }));
        let sync = Arc::new(LanSync::new(inner.clone(), vault_path.clone()));
        let st0 = sync.start().expect("start sync");
        assert_eq!(st0["active"], json!(true));
        let port = st0["port"].as_u64().unwrap() as u16;
        assert!(port >= HTTP_PORT_START);
        let code = st0["code"].as_str().unwrap().to_string();
        assert_eq!(code.len(), 9);
        assert_eq!(code.as_bytes()[4], b'-');

        // Simulated phone: hello
        let nonce_phone = [7u8; 16];
        let np_b64 = B64.encode(nonce_phone);
        let (status, hello) = http_post(
            port,
            "/vaultbox-sync/hello",
            &json!({ "client": "RustTestPhone", "nonce": np_b64 }),
        );
        assert_eq!(status, 200, "hello failed: {hello}");
        assert_eq!(hello["ok"], json!(true));
        assert_eq!(hello["vaultName"], json!("RustSync"));
        let salt = B64.decode(hello["salt"].as_str().unwrap()).unwrap();
        let nonce_pc = B64.decode(hello["noncePC"].as_str().unwrap()).unwrap();
        assert_eq!(salt.len(), 16);
        assert_eq!(nonce_pc.len(), 16);
        let nc_b64 = hello["noncePC"].as_str().unwrap().to_string();
        let pair_kdf = KdfParams {
            algo: "argon2id".to_string(),
            salt: hello["salt"].as_str().unwrap().to_string(),
            m_cost: hello["kdf"]["mCost"].as_u64().unwrap() as u32,
            t_cost: hello["kdf"]["tCost"].as_u64().unwrap() as u32,
            p_cost: hello["kdf"]["pCost"].as_u64().unwrap() as u32,
        };
        let auth_key = crypto::derive_kek(normalize_code(&code).as_bytes(), &pair_kdf).unwrap();
        let session_key = derive_session_key(&auth_key, &nonce_phone, &nonce_pc);
        let phone_data = json!({
            "vaultName": "手机上的名字",
            "items": [
                { "id": "phone-1", "title": "手机条目", "updatedAt": "2026-01-03T00:00:00+08:00", "tags": ["手机"] },
                { "id": "shared-1", "title": "手机更新的标题", "updatedAt": "2026-01-05T00:00:00+08:00", "tags": [] }
            ],
            "templates": [],
            "categories": [],
            "tags": [],
            "settings": {},
            "meta": {}
        });
        let sealed_phone = crypto::seal_with_key(
            &session_key,
            &serde_json::to_vec(&json!({ "data": phone_data })).unwrap(),
            SYNC_AAD,
        )
        .unwrap();
        let proof = phone_proof(&auth_key, &np_b64, &nc_b64);

        // Wrong proof is rejected without consuming the pending pairing.
        let (bad_status, _) = http_post(
            port,
            "/vaultbox-sync/exchange",
            &json!({ "proof": "00".repeat(32), "payload": sealed_phone }),
        );
        assert_eq!(bad_status, 403);

        let (ex_status, ex) = http_post(
            port,
            "/vaultbox-sync/exchange",
            &json!({ "proof": proof, "payload": sealed_phone }),
        );
        assert_eq!(ex_status, 200, "exchange failed: {ex}");
        assert_eq!(ex["ok"], json!(true));
        assert_eq!(
            ex["proofPC"].as_str().unwrap(),
            pc_proof(&auth_key, &np_b64, &nc_b64)
        );
        let sealed_reply: Sealed = serde_json::from_value(ex["payload"].clone()).unwrap();
        let reply_raw = crypto::open_with_key(&session_key, &sealed_reply, SYNC_AAD).unwrap();
        let reply: Value = serde_json::from_slice(&reply_raw).unwrap();
        let merged = &reply["data"];
        let ids: Vec<String> = merged["items"]
            .as_array()
            .unwrap()
            .iter()
            .map(|i| i["id"].as_str().unwrap().to_string())
            .collect();
        assert_eq!(ids.len(), 3);
        assert!(ids.contains(&"local-1".to_string()));
        assert!(ids.contains(&"phone-1".to_string()));
        assert_eq!(
            merged["items"]
                .as_array()
                .unwrap()
                .iter()
                .find(|i| i["id"] == json!("shared-1"))
                .unwrap()["title"],
            json!("手机更新的标题")
        );
        assert_eq!(ex["stats"]["addedItems"], json!(1));
        assert_eq!(ex["stats"]["updatedItems"], json!(1));
        assert_eq!(merged["vaultName"], json!("RustSync"));

        // Vault file on disk now contains the merged data; status exposes it once.
        let on_disk = sync.current_vault_data().unwrap();
        assert_eq!(on_disk["items"].as_array().unwrap().len(), 3);
        let st1 = sync.status(0);
        assert_eq!(st1["revision"], json!(1));
        assert_eq!(st1["data"]["items"].as_array().unwrap().len(), 3);
        assert_ne!(st1["code"].as_str().unwrap(), code);
        assert_eq!(sync.status(1)["data"], Value::Null);

        // Pending pairing is one-time: replay fails with 409.
        let (replay_status, _) = http_post(
            port,
            "/vaultbox-sync/exchange",
            &json!({ "proof": proof, "payload": sealed_phone }),
        );
        assert_eq!(replay_status, 409);

        // Locked vault refuses pairing with 423 and stop() closes the server.
        inner.lock().unwrap().session = None;
        let (locked_status, locked) = http_post(
            port,
            "/vaultbox-sync/hello",
            &json!({ "client": "x", "nonce": B64.encode([1u8; 16]) }),
        );
        assert_eq!(locked_status, 423, "locked hello: {locked}");
        sync.stop();
        assert_eq!(sync.status(0)["active"], json!(false));
        assert!(TcpStream::connect(("127.0.0.1", port)).is_err());

        let _ = fs::remove_dir_all(&dir);
    }
}
