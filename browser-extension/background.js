// VaultBox 扩展后台：把 content script / popup 的请求通过 Chrome 本机消息
// （Native Messaging，stdio）转发给正在运行的 VaultBox.exe，由它通过仅限本机
// 当前用户的命名管道完成匹配与保存。扩展本身不访问互联网，也不开放端口。

"use strict";

const NATIVE_HOST = "com.vaultbox.autofill";
const ALLOWED_OPS = new Set([
  "status",
  "lookup",
  "password_changed",
  "save_login",
  "fill_used",
  "undo",
  "show_window",
]);
const NOTICE_KEY = "vbxLastChangeNotice";
const NOTICE_TTL_MS = 120_000;
// Pending login captures live only in chrome.storage.session (browser memory,
// never written to disk) and expire quickly so a full-page navigation right
// after login can still confirm success.
const LOGIN_TTL_MS = 25_000;
const USERNAME_TTL_MS = 10 * 60_000;

function loginKey(tabId) {
  return `vbxLogin:${tabId}`;
}
function userKey(tabId) {
  return `vbxUser:${tabId}`;
}
async function sessionGet(key) {
  try {
    const got = await chrome.storage.session.get(key);
    return got ? got[key] ?? null : null;
  } catch {
    return null;
  }
}
async function sessionSet(key, value) {
  try {
    await chrome.storage.session.set({ [key]: value });
    return true;
  } catch {
    return false;
  }
}
async function sessionRemove(key) {
  try {
    await chrome.storage.session.remove(key);
  } catch {
    /* ignore */
  }
}
function cleanPending(raw) {
  if (!raw || typeof raw !== "object") return null;
  const str = (v) => (typeof v === "string" ? v : "");
  const password = str(raw.password);
  const submittedAt = Number(raw.submittedAt || 0);
  if (!password || password.length > 4096) return null;
  if (!Number.isFinite(submittedAt) || submittedAt <= 0) return null;
  return {
    id: str(raw.id),
    host: str(raw.host),
    origin: str(raw.origin),
    href: str(raw.href),
    title: str(raw.title).slice(0, 300),
    username: str(raw.username).slice(0, 512),
    password,
    submittedAt,
  };
}
function cleanTabId(tabId) {
  return typeof tabId === "number" && Number.isInteger(tabId) && tabId >= 0 ? tabId : null;
}

/** @type {chrome.runtime.Port | null} */
let port = null;
let seq = 0;
/** @type {Map<string, { resolve: (v: any) => void, timer: number }>} */
const pending = new Map();

function unavailable(code, error, detail) {
  return { ok: false, code, error: error || "VaultBox 暂不可用", detail: detail || "" };
}

function isHostMissing(detail) {
  return /not found|forbidden|access is denied|拒绝访问|找不到/i.test(detail || "");
}

function resolveAllWith(err) {
  for (const entry of pending.values()) {
    clearTimeout(entry.timer);
    entry.resolve(err);
  }
  pending.clear();
}

function connectPort() {
  if (port) return port;
  let p;
  try {
    p = chrome.runtime.connectNative(NATIVE_HOST);
  } catch (e) {
    return null;
  }
  port = p;
  p.onMessage.addListener((msg) => {
    if (!msg || typeof msg !== "object") return;
    const entry = pending.get(msg.rid);
    if (!entry) return;
    pending.delete(msg.rid);
    clearTimeout(entry.timer);
    entry.resolve(msg);
  });
  p.onDisconnect.addListener(() => {
    const detail = (chrome.runtime.lastError && chrome.runtime.lastError.message) || "";
    if (port === p) port = null;
    if (isHostMissing(detail)) {
      resolveAllWith(
        unavailable(
          "not_installed",
          "未找到 VaultBox 本机桥接，请在 VaultBox 设置 → 自动填充 中注册本机桥接",
          detail,
        ),
      );
    } else {
      resolveAllWith(
        unavailable("app_not_running", "VaultBox 未运行或连接已断开，请先启动 VaultBox.exe", detail),
      );
    }
  });
  return p;
}

function callNative(payload) {
  return new Promise((resolve) => {
    const p = connectPort();
    if (!p) {
      resolve(
        unavailable(
          "not_installed",
          "未找到 VaultBox 本机桥接，请在 VaultBox 设置 → 自动填充 中注册本机桥接",
        ),
      );
      return;
    }
    const rid = `${Date.now().toString(36)}-${++seq}`;
    const timer = setTimeout(() => {
      if (pending.delete(rid)) {
        resolve(unavailable("timeout", "VaultBox 没有响应，请确认 VaultBox 正在运行"));
      }
    }, 6000);
    pending.set(rid, { resolve, timer });
    try {
      p.postMessage({ ...payload, rid });
    } catch (e) {
      pending.delete(rid);
      clearTimeout(timer);
      if (port === p) port = null;
      resolve(unavailable("app_not_running", "VaultBox 未运行，请先启动 VaultBox.exe"));
    }
  });
}

async function storeNotice(res) {
  if (!res || !res.ok || res.changed === false || !res.changeId) return;
  try {
    await chrome.storage.local.set({
      [NOTICE_KEY]: {
        changeId: res.changeId,
        title: res.title || "账号",
        domain: res.domain || "",
        at: Date.now(),
      },
    });
  } catch {
    /* storage 不可用时忽略：页面内通知仍会显示 */
  }
}

async function takeNotice() {
  try {
    const got = await chrome.storage.local.get(NOTICE_KEY);
    const n = got && got[NOTICE_KEY];
    if (!n) return null;
    await chrome.storage.local.remove(NOTICE_KEY);
    if (Date.now() - Number(n.at || 0) > NOTICE_TTL_MS) return null;
    return n;
  } catch {
    return null;
  }
}

async function ackNotice(changeId) {
  try {
    const got = await chrome.storage.local.get(NOTICE_KEY);
    const n = got && got[NOTICE_KEY];
    if (n && n.changeId === changeId) await chrome.storage.local.remove(NOTICE_KEY);
  } catch {
    /* ignore */
  }
}

chrome.runtime.onMessage.addListener((msg, sender, sendResponse) => {
  if (!msg || typeof msg !== "object") return;
  if (sender && sender.id && sender.id !== chrome.runtime.id) return;

  if (msg.type === "vbx:req") {
    const payload = msg.payload || {};
    if (!ALLOWED_OPS.has(payload.op)) {
      sendResponse({ ok: false, code: "bad_request", error: "不支持的操作" });
      return;
    }
    callNative(payload)
      .then(async (res) => {
        if (payload.op === "password_changed" && res && res.ok) {
          await storeNotice(res);
          sendResponse(res);
          return;
        }
        if (payload.op === "undo" && res && res.ok) {
          try {
            await chrome.storage.local.remove(NOTICE_KEY);
          } catch {
            /* ignore */
          }
        }
        sendResponse(res);
      })
      .catch((e) =>
        sendResponse(unavailable("error", String((e && e.message) || e))),
      );
    return true;
  }

  if (msg.type === "vbx:take-notice") {
    takeNotice().then((n) => sendResponse({ notice: n }));
    return true;
  }

  if (msg.type === "vbx:ack-notice") {
    ackNotice(msg.changeId).then(() => sendResponse({ ok: true }));
    return true;
  }

  // -------------------------------------------------------------------------
  // Login-success capture: pending credentials + last typed username per tab
  // -------------------------------------------------------------------------
  const tabId = cleanTabId(sender && sender.tab ? sender.tab.id : null);

  if (msg.type === "vbx:login-pending") {
    const pending = cleanPending(msg.pending);
    if (tabId === null || !pending || !pending.id) {
      sendResponse({ ok: false });
      return;
    }
    sessionSet(loginKey(tabId), pending).then((ok) => sendResponse({ ok }));
    return true;
  }

  if (msg.type === "vbx:login-fetch") {
    if (tabId === null) {
      sendResponse({ pending: null });
      return;
    }
    sessionGet(loginKey(tabId)).then((raw) => {
      const pending = cleanPending(raw);
      if (!pending || Date.now() - pending.submittedAt > LOGIN_TTL_MS) {
        if (raw) void sessionRemove(loginKey(tabId));
        sendResponse({ pending: null });
        return;
      }
      sendResponse({ pending });
    });
    return true;
  }

  if (msg.type === "vbx:login-clear") {
    if (tabId === null) {
      sendResponse({ ok: false });
      return;
    }
    sessionGet(loginKey(tabId)).then(async (raw) => {
      if (!raw) {
        sendResponse({ ok: true });
        return;
      }
      if (!msg.id || (raw && raw.id === msg.id) || Date.now() - Number(raw.submittedAt || 0) > LOGIN_TTL_MS) {
        await sessionRemove(loginKey(tabId));
      }
      sendResponse({ ok: true });
    });
    return true;
  }

  if (msg.type === "vbx:username-set") {
    const username = typeof msg.username === "string" ? msg.username.trim().slice(0, 256) : "";
    if (tabId === null || !username) {
      sendResponse({ ok: false });
      return;
    }
    sessionSet(userKey(tabId), {
      username,
      host: typeof msg.host === "string" ? msg.host : "",
      at: Date.now(),
    }).then((ok) => sendResponse({ ok }));
    return true;
  }

  if (msg.type === "vbx:username-get") {
    if (tabId === null) {
      sendResponse({ username: "", host: "" });
      return;
    }
    sessionGet(userKey(tabId)).then((raw) => {
      if (!raw || Date.now() - Number(raw.at || 0) > USERNAME_TTL_MS) {
        sendResponse({ username: "", host: "" });
        return;
      }
      sendResponse({
        username: typeof raw.username === "string" ? raw.username : "",
        host: typeof raw.host === "string" ? raw.host : "",
      });
    });
    return true;
  }
});

// Drop per-tab pending credentials when the tab closes (harmless if the event
// is unavailable in a given browser build).
try {
  if (chrome.tabs && chrome.tabs.onRemoved) {
    chrome.tabs.onRemoved.addListener((tabId) => {
      void sessionRemove(loginKey(tabId));
      void sessionRemove(userKey(tabId));
    });
  }
} catch {
  /* ignore */
}
