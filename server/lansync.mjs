// LAN direct sync between the desktop vault and the VaultBox Android app.
//
// Scope: only listens on the local network (0.0.0.0) while the user explicitly
// starts "手机同步" in Settings, and stops on lock/stop. No internet access,
// no telemetry, no cloud relay. The phone and the desktop must be on the same
// Wi-Fi / LAN.
//
// Pairing protocol (proto 1):
//   1. Desktop shows an 8-char one-time pairing code (Crockford Base32, XXXX-XXXX)
//      valid for 2 minutes; it rotates automatically and after every sync.
//   2. Phone -> POST /vaultbox-sync/hello { client, nonce }
//        Desktop -> { noncePC, salt, kdf:{mCost,tCost,pCost}, name, vaultName }
//   3. Both sides derive:
//        authKey    = Argon2id(normalizedCode, salt, kdf)
//        sessionKey = HKDF-SHA256(authKey, salt = noncePhone || noncePC,
//                                 info = "vaultbox-lan-sync-v1")
//        phoneProof = HMAC-SHA256(authKey, "vaultbox-sync-phone:" + b64(noncePC) + ":" + b64(noncePhone))
//        pcProof    = HMAC-SHA256(authKey, "vaultbox-sync-pc:" + b64(noncePhone) + ":" + b64(noncePC))
//   4. Phone -> POST /vaultbox-sync/exchange { proof, payload }
//        payload = XChaCha20-Poly1305(sessionKey, JSON({ data: phoneVault }), aad)
//        Desktop verifies phoneProof, decrypts, merges with the local vault
//        (by item id + updatedAt), saves the merged vault, and replies:
//        { proofPC, payload: sealed(merged), stats }
//   5. Phone verifies pcProof, decrypts and merges into its local vault.
//
// Wire-compatible with src-tauri/src/lansync.rs and the Android client
// (src/android/sync.ts).

import http from "node:http";
import dgram from "node:dgram";
import os from "node:os";
import nodeCrypto from "node:crypto";
import { VaultError, openWithKey, sealWithKey } from "./crypto.mjs";

export const SYNC_PROTO = 1;
export const SYNC_AAD = Buffer.from("vaultbox:lan-sync:v1", "utf8");
export const SYNC_INFO = "vaultbox-lan-sync-v1";
export const DISCOVERY_MAGIC = "VAULTBOX_DISCOVER_V1";
export const DISCOVERY_PORT = 17896;
const HTTP_PORT_START = 17895;
const HTTP_PORT_TRIES = 10;
const CODE_TTL_MS = 120_000;
const PENDING_TTL_MS = 30_000;
const MAX_ATTEMPTS = 5;
const MAX_SMALL_BODY = 64 * 1024;
const MAX_SYNC_BODY = 32 * 1024 * 1024;
export const PAIR_KDF = { mCost: 19456, tCost: 2, pCost: 1 };

const CROCKFORD = "0123456789ABCDEFGHJKMNPQRSTVWXYZ";
const TAG_COLORS = [
  "#22d3ee",
  "#60a5fa",
  "#a78bfa",
  "#f472b6",
  "#fb7185",
  "#fb923c",
  "#facc15",
  "#4ade80",
  "#2dd4bf",
  "#94a3b8",
];

export function generatePairingCode() {
  const bytes = nodeCrypto.randomBytes(8);
  let raw = "";
  for (let i = 0; i < 8; i++) raw += CROCKFORD[bytes[i] & 31];
  return `${raw.slice(0, 4)}-${raw.slice(4)}`;
}

export function normalizePairingCode(input) {
  return String(input ?? "")
    .toUpperCase()
    .replace(/[^0-9A-Z]/g, "")
    .replace(/O/g, "0")
    .replace(/[IL]/g, "1");
}

export function deriveAuthKey(code, salt, kdf = PAIR_KDF) {
  return Buffer.from(
    nodeCrypto.argon2Sync("argon2id", {
      message: Buffer.from(normalizePairingCode(code), "utf8"),
      nonce: salt,
      parallelism: kdf.pCost,
      tagLength: 32,
      memory: kdf.mCost,
      passes: kdf.tCost,
    }),
  );
}

export function deriveSessionKey(authKey, noncePhone, noncePc) {
  const salt = Buffer.concat([noncePhone, noncePc]);
  return Buffer.from(nodeCrypto.hkdfSync("sha256", authKey, salt, Buffer.from(SYNC_INFO, "utf8"), 32));
}

function hmacHex(key, text) {
  return nodeCrypto.createHmac("sha256", key).update(text, "utf8").digest("hex");
}

export function phoneProofFor(authKey, noncePhoneB64, noncePcB64) {
  return hmacHex(authKey, `vaultbox-sync-phone:${noncePcB64}:${noncePhoneB64}`);
}

export function pcProofFor(authKey, noncePhoneB64, noncePcB64) {
  return hmacHex(authKey, `vaultbox-sync-pc:${noncePhoneB64}:${noncePcB64}`);
}

function safeEqualHex(a, b) {
  if (typeof a !== "string" || typeof b !== "string") return false;
  const ba = Buffer.from(a, "utf8");
  const bb = Buffer.from(b, "utf8");
  if (ba.length !== bb.length) return false;
  return nodeCrypto.timingSafeEqual(ba, bb);
}

const arr = (v) => (Array.isArray(v) ? v : []);
const isObj = (v) => !!v && typeof v === "object" && !Array.isArray(v);
const timeOf = (v) => {
  const t = Date.parse(String(v ?? ""));
  return Number.isFinite(t) ? t : 0;
};

/**
 * Merge two vault data documents. Mirrors mergeBackupData() in src/utils.ts:
 * local settings/meta win, templates/categories/tags are unioned, and items
 * are matched by id with the newer updatedAt winning.
 */
export function mergeVaultData(local, incoming) {
  const stats = { addedItems: 0, updatedItems: 0, addedCategories: 0, addedTemplates: 0, addedTags: 0 };
  const base = isObj(local) ? local : {};
  const inc = isObj(incoming) ? incoming : {};

  const templates = [...arr(base.templates)];
  for (const t of arr(inc.templates)) {
    if (isObj(t) && typeof t.id === "string" && !templates.some((x) => isObj(x) && x.id === t.id)) {
      templates.push(t);
      stats.addedTemplates += 1;
    }
  }

  const categories = [...arr(base.categories)];
  for (const c of arr(inc.categories)) {
    if (isObj(c) && typeof c.id === "string" && !categories.some((x) => isObj(x) && x.id === c.id)) {
      const maxOrder = Math.max(0, ...categories.map((x) => (isObj(x) && Number.isFinite(Number(x.order)) ? Number(x.order) : 0)));
      categories.push({ ...c, order: maxOrder + 1 });
      stats.addedCategories += 1;
    }
  }

  const tags = [...arr(base.tags)];
  for (const t of arr(inc.tags)) {
    if (isObj(t) && typeof t.name === "string" && !tags.some((x) => isObj(x) && x.name === t.name)) {
      tags.push(t);
      stats.addedTags += 1;
    }
  }

  const items = [...arr(base.items)];
  const index = new Map();
  items.forEach((it, i) => {
    if (isObj(it) && typeof it.id === "string") index.set(it.id, i);
  });
  for (const item of arr(inc.items)) {
    if (!isObj(item) || typeof item.id !== "string") continue;
    const idx = index.get(item.id);
    if (idx === undefined) {
      items.push(item);
      index.set(item.id, items.length - 1);
      stats.addedItems += 1;
      continue;
    }
    const cur = items[idx];
    if (timeOf(item.updatedAt) > timeOf(cur && cur.updatedAt)) {
      items[idx] = item;
      stats.updatedItems += 1;
    }
  }

  // ensureTags: make sure every tag name used by an item has a TagDef.
  for (const it of items) {
    for (const raw of arr(it && it.tags)) {
      if (typeof raw !== "string") continue;
      const name = raw.trim();
      if (!name) continue;
      if (!tags.some((t) => isObj(t) && t.name === name)) {
        tags.push({ name, color: TAG_COLORS[tags.length % TAG_COLORS.length] });
      }
    }
  }

  return {
    merged: { ...base, templates, categories, tags, items },
    stats,
  };
}

export function lanAddresses() {
  const out = [];
  const ifs = os.networkInterfaces();
  const isPrivate = (ip) =>
    ip.startsWith("192.168.") ||
    ip.startsWith("10.") ||
    /^172\.(1[6-9]|2\d|3[01])\./.test(ip);
  for (const list of Object.values(ifs)) {
    for (const ni of list || []) {
      const fam = typeof ni.family === "string" ? ni.family : ni.family === 4 ? "IPv4" : "IPv6";
      if (fam !== "IPv4" || ni.internal) continue;
      if (!ni.address || ni.address.startsWith("169.254.")) continue;
      if (!out.includes(ni.address)) out.push(ni.address);
    }
  }
  out.sort((a, b) => Number(isPrivate(b)) - Number(isPrivate(a)));
  return out;
}

function sendJson(res, status, payload) {
  const body = Buffer.from(JSON.stringify(payload), "utf8");
  try {
    res.writeHead(status, {
      "Content-Type": "application/json; charset=utf-8",
      "Content-Length": body.length,
      "Cache-Control": "no-store",
      "X-Content-Type-Options": "nosniff",
    });
    res.end(body);
  } catch {
    /* client went away */
  }
}

function readJsonBody(req, limit) {
  return new Promise((resolve, reject) => {
    const chunks = [];
    let size = 0;
    let done = false;
    req.on("data", (c) => {
      if (done) return;
      size += c.length;
      if (size > limit) {
        done = true;
        reject(Object.assign(new Error("请求内容过大"), { status: 413 }));
        req.destroy();
        return;
      }
      chunks.push(c);
    });
    req.on("end", () => {
      if (done) return;
      done = true;
      try {
        const value = JSON.parse(Buffer.concat(chunks).toString("utf8"));
        if (!isObj(value)) throw new Error("bad");
        resolve(value);
      } catch {
        reject(Object.assign(new Error("请求格式无效"), { status: 400 }));
      }
    });
    req.on("error", () => {
      if (done) return;
      done = true;
      reject(Object.assign(new Error("请求读取失败"), { status: 400 }));
    });
  });
}

function listenServer(server, host, port) {
  return new Promise((resolve, reject) => {
    const onError = (e) => {
      server.removeListener("listening", onListening);
      reject(e);
    };
    const onListening = () => {
      server.removeListener("error", onError);
      resolve();
    };
    server.once("error", onError);
    server.once("listening", onListening);
    server.listen(port, host);
  });
}

/**
 * @param {object} opts
 * @param {() => object} opts.getData   current unlocked vault data (throws if locked)
 * @param {(merged: object) => object} opts.applyMerged  persist merged vault data, returns saved data
 * @param {() => string} [opts.vaultName]
 */
export function createLanSync(opts) {
  const { getData, applyMerged } = opts;
  const getVaultName = () => {
    try {
      const d = getData();
      return isObj(d) && typeof d.vaultName === "string" && d.vaultName ? d.vaultName : "我的保险库";
    } catch {
      return "我的保险库";
    }
  };

  const st = {
    running: false,
    httpServer: null,
    udp: null,
    port: 0,
    code: "",
    codeExpires: 0,
    pending: null,
    revision: 0,
    lastSyncAt: null,
    lastStats: null,
    lastError: null,
    lastMerged: null,
  };

  function rotateCode() {
    st.code = generatePairingCode();
    st.codeExpires = Date.now() + CODE_TTL_MS;
    st.pending = null;
  }

  function ensureFresh() {
    if (!st.running) return;
    const now = Date.now();
    if (st.pending && now > st.pending.expiresAt) st.pending = null;
    if (now > st.codeExpires && !st.pending) rotateCode();
  }

  function status(since = 0) {
    if (!st.running) {
      return {
        active: false,
        proto: SYNC_PROTO,
        port: 0,
        addresses: [],
        code: "",
        codeExpiresAt: null,
        codeTtlSeconds: 0,
        revision: st.revision,
        lastSyncAt: st.lastSyncAt,
        lastStats: st.lastStats,
        lastError: st.lastError,
        data: null,
      };
    }
    ensureFresh();
    return {
      active: true,
      proto: SYNC_PROTO,
      port: st.port,
      addresses: lanAddresses(),
      code: st.code,
      codeExpiresAt: new Date(st.codeExpires).toISOString(),
      codeTtlSeconds: Math.max(0, Math.ceil((st.codeExpires - Date.now()) / 1000)),
      revision: st.revision,
      lastSyncAt: st.lastSyncAt,
      lastStats: st.lastStats,
      lastError: st.lastError,
      data: st.revision > since ? st.lastMerged : null,
    };
  }

  async function handleRequest(req, res) {
    try {
      const url = new URL(req.url || "/", "http://127.0.0.1");
      const pathname = url.pathname;

      if (pathname === "/vaultbox-sync/ping") {
        if (req.method !== "GET") return sendJson(res, 405, { ok: false, error: "method not allowed" });
        return sendJson(res, 200, { ok: true, app: "vaultbox", proto: SYNC_PROTO, name: os.hostname() });
      }

      if (pathname === "/vaultbox-sync/hello") {
        if (req.method !== "POST") return sendJson(res, 405, { ok: false, error: "method not allowed" });
        const body = await readJsonBody(req, MAX_SMALL_BODY);
        const noncePhone = Buffer.from(String(body.nonce ?? ""), "base64");
        if (noncePhone.length !== 16) return sendJson(res, 400, { ok: false, error: "握手参数无效" });
        ensureFresh();
        // Require the desktop vault to be unlocked before pairing.
        let vaultName = "我的保险库";
        try {
          const d = getData();
          if (isObj(d) && typeof d.vaultName === "string" && d.vaultName) vaultName = d.vaultName;
        } catch {
          return sendJson(res, 423, { ok: false, error: "电脑端保险库已锁定，请先在电脑上解锁" });
        }
        const noncePc = nodeCrypto.randomBytes(16);
        const salt = nodeCrypto.randomBytes(16);
        st.pending = {
          noncePhone,
          noncePc,
          salt,
          expiresAt: Date.now() + PENDING_TTL_MS,
          attempts: 0,
        };
        st.lastError = null;
        return sendJson(res, 200, {
          ok: true,
          proto: SYNC_PROTO,
          noncePC: noncePc.toString("base64"),
          salt: salt.toString("base64"),
          kdf: { ...PAIR_KDF },
          name: os.hostname(),
          vaultName,
        });
      }

      if (pathname === "/vaultbox-sync/exchange") {
        if (req.method !== "POST") return sendJson(res, 405, { ok: false, error: "method not allowed" });
        const body = await readJsonBody(req, MAX_SYNC_BODY);
        const pending = st.pending;
        if (!pending || Date.now() > pending.expiresAt) {
          st.pending = null;
          st.lastError = "配对已过期，请在电脑上刷新配对码后重试";
          rotateCode();
          return sendJson(res, 409, { ok: false, error: "配对已过期，请在电脑上刷新配对码后重试" });
        }
        let authKey;
        try {
          authKey = deriveAuthKey(st.code, pending.salt, PAIR_KDF);
        } catch {
          return sendJson(res, 500, { ok: false, error: "密钥派生失败" });
        }
        const noncePhoneB64 = pending.noncePhone.toString("base64");
        const noncePcB64 = pending.noncePc.toString("base64");
        const expected = phoneProofFor(authKey, noncePhoneB64, noncePcB64);
        if (!safeEqualHex(body.proof, expected)) {
          pending.attempts += 1;
          st.lastError = "配对码不正确";
          if (pending.attempts >= MAX_ATTEMPTS) {
            rotateCode();
            st.lastError = "配对码错误次数过多，已刷新配对码";
            return sendJson(res, 403, { ok: false, error: "配对码错误次数过多，电脑端已刷新配对码" });
          }
          return sendJson(res, 403, { ok: false, error: "配对码不正确，请核对电脑上显示的配对码" });
        }
        let incoming;
        try {
          const sessionKey = deriveSessionKey(authKey, pending.noncePhone, pending.noncePc);
          const sealed = body.payload;
          if (!isObj(sealed) || typeof sealed.nonce !== "string" || typeof sealed.ciphertext !== "string") {
            throw new Error("bad payload");
          }
          const raw = openWithKey(sessionKey, sealed, SYNC_AAD);
          const parsed = JSON.parse(raw.toString("utf8"));
          if (!isObj(parsed) || !isObj(parsed.data) || !Array.isArray(parsed.data.items)) {
            throw new Error("bad data");
          }
          incoming = parsed.data;
          const local = getData();
          const { merged, stats } = mergeVaultData(local, incoming);
          const saved = applyMerged(merged);
          const outData = isObj(saved) ? saved : merged;
          const replyPayload = sealWithKey(
            sessionKey,
            Buffer.from(JSON.stringify({ data: outData }), "utf8"),
            SYNC_AAD,
          );
          const proofPC = pcProofFor(authKey, noncePhoneB64, noncePcB64);
          st.revision += 1;
          st.lastSyncAt = new Date().toISOString();
          st.lastStats = stats;
          st.lastMerged = outData;
          st.lastError = null;
          st.pending = null;
          rotateCode();
          return sendJson(res, 200, { ok: true, proofPC, payload: replyPayload, stats });
        } catch (e) {
          if (e && /保险库已锁定/.test(String(e.message))) {
            st.pending = null;
            rotateCode();
            return sendJson(res, 423, { ok: false, error: "电脑端保险库已锁定，请先在电脑上解锁" });
          }
          pending.attempts += 1;
          st.lastError = "同步数据校验失败";
          if (pending.attempts >= MAX_ATTEMPTS) rotateCode();
          return sendJson(res, 400, { ok: false, error: "同步数据无效或已损坏，请重试" });
        }
      }

      return sendJson(res, 404, { ok: false, error: "not found" });
    } catch (e) {
      const status = e && Number.isInteger(e.status) ? e.status : 500;
      return sendJson(res, status, { ok: false, error: e && e.message ? e.message : "同步请求失败" });
    }
  }

  async function start() {
    // Must be unlocked: getData() throws VaultError("保险库已锁定，请先解锁").
    getData();
    if (st.running) return status(0);

    let server = null;
    let port = 0;
    let lastErr = null;
    for (let i = 0; i < HTTP_PORT_TRIES; i++) {
      const candidate = HTTP_PORT_START + i;
      const s = http.createServer((req, res) => {
        void handleRequest(req, res);
      });
      try {
        await listenServer(s, "0.0.0.0", candidate);
        server = s;
        port = candidate;
        break;
      } catch (e) {
        lastErr = e;
        try {
          s.close();
        } catch {
          /* ignore */
        }
      }
    }
    if (!server) {
      throw new VaultError(`无法开启局域网同步（端口 ${HTTP_PORT_START}–${HTTP_PORT_START + HTTP_PORT_TRIES - 1} 被占用）`);
    }
    st.httpServer = server;
    st.port = port;
    st.running = true;
    st.pending = null;
    st.lastError = null;
    rotateCode();

    // UDP discovery responder (best-effort: manual IP entry still works if UDP is blocked).
    try {
      const udp = dgram.createSocket({ type: "udp4", reuseAddr: true });
      udp.on("message", (msg, rinfo) => {
        try {
          if (msg.toString("utf8").trim() !== DISCOVERY_MAGIC) return;
          if (!st.running) return;
          const payload = Buffer.from(
            JSON.stringify({ app: "vaultbox", proto: SYNC_PROTO, port: st.port, name: os.hostname() }),
            "utf8",
          );
          udp.send(payload, rinfo.port, rinfo.address);
        } catch {
          /* ignore malformed datagrams */
        }
      });
      udp.on("error", () => {
        /* discovery is optional */
      });
      await new Promise((resolve) => {
        const timer = setTimeout(resolve, 800);
        udp.once("listening", () => {
          clearTimeout(timer);
          resolve();
        });
        udp.once("error", () => {
          clearTimeout(timer);
          resolve();
        });
        try {
          udp.bind(DISCOVERY_PORT, "0.0.0.0");
        } catch {
          clearTimeout(timer);
          resolve();
        }
      });
      if (udp.address && udp.address()) st.udp = udp;
      else {
        try {
          udp.close();
        } catch {
          /* ignore */
        }
      }
    } catch {
      st.udp = null;
    }

    void lastErr;
    return status(0);
  }

  function stop() {
    const server = st.httpServer;
    const udp = st.udp;
    st.running = false;
    st.httpServer = null;
    st.udp = null;
    st.port = 0;
    st.pending = null;
    st.code = "";
    st.codeExpires = 0;
    st.lastMerged = null;
    st.lastError = null;
    if (server) {
      try {
        server.close();
      } catch {
        /* ignore */
      }
      try {
        if (typeof server.closeAllConnections === "function") server.closeAllConnections();
      } catch {
        /* ignore */
      }
    }
    if (udp) {
      try {
        udp.close();
      } catch {
        /* ignore */
      }
    }
    return null;
  }

  return {
    start,
    stop,
    status,
    _state: st,
  };
}
