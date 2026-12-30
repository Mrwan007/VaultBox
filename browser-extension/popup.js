// VaultBox 扩展弹窗：显示连接/锁定状态、当前网站匹配到的账号，并支持一键填充。
"use strict";

const $ = (id) => document.getElementById(id);

function sendMsg(msg) {
  return new Promise((resolve) => {
    try {
      chrome.runtime.sendMessage(msg, (res) => {
        if (chrome.runtime.lastError) {
          resolve({ ok: false, code: "extension_error", error: chrome.runtime.lastError.message || "" });
          return;
        }
        resolve(res || { ok: false, code: "no_response", error: "没有收到响应" });
      });
    } catch (e) {
      resolve({ ok: false, code: "extension_error", error: String((e && e.message) || e) });
    }
  });
}

function req(payload) {
  return sendMsg({ type: "vbx:req", payload });
}

function h(tag, cls, text) {
  const e = document.createElement(tag);
  if (cls) e.className = cls;
  if (text != null) e.textContent = text;
  return e;
}

function setPill(tone, text) {
  const p = $("pill");
  p.className = "pill" + (tone ? " " + tone : "");
  p.textContent = text;
}

let tab = null;
let url = null;
let httpOk = false;
let busy = false;

function card(tone, title, desc, actions) {
  const c = h("div", "card" + (tone ? " " + tone : ""));
  if (title) c.appendChild(h("div", "t", title));
  if (desc) {
    if (typeof desc === "string") c.appendChild(h("div", "d", desc));
    else c.appendChild(desc);
  }
  for (const a of actions || []) {
    const row = h("div", "row");
    row.style.background = "transparent";
    row.style.border = "0";
    row.style.padding = "0";
    const b = h("button", "btn" + (a.primary ? " primary" : ""), a.label);
    b.type = "button";
    b.addEventListener("click", () => {
      try {
        a.onClick();
      } catch {
        /* ignore */
      }
    });
    row.appendChild(b);
    if (a.hint) row.appendChild(h("span", "d", a.hint));
    c.appendChild(row);
  }
  return c;
}

function stepsCard(tone, title, steps) {
  const list = h("ol", "steps");
  for (const s of steps) {
    const li = h("li");
    if (typeof s === "string") li.textContent = s;
    else li.appendChild(s);
    list.appendChild(li);
  }
  return card(tone, title, list);
}

function codeEl(text) {
  const c = h("code", null, text);
  return c;
}

function renderUnavailable(res) {
  const code = (res && res.code) || "error";
  if (code === "not_installed") {
    setPill("err", "桥接未注册");
    const steps = [
      "打开 VaultBox.exe，进入 设置 → 自动填充。",
      "点击「注册桥接并导出扩展」。",
      "回到浏览器的扩展管理页，重新加载 VaultBox 扩展后点击下方「重新检测」。",
    ];
    $("content").appendChild(
      stepsCard("err", "本机桥接未注册或已失效", steps),
    );
    return;
  }
  if (code === "app_not_running") {
    setPill("warn", "VaultBox 未运行");
    $("content").appendChild(
      card(
        "warn",
        "VaultBox 未运行",
        "请先启动 VaultBox.exe 并解锁保险库。关闭 VaultBox 窗口后它会留在系统托盘继续运行，扩展才能填充和更新密码。",
        [{ label: "打开 VaultBox 解锁", primary: true, onClick: openVault }],
      ),
    );
    return;
  }
  if (code === "timeout") {
    setPill("warn", "无响应");
    $("content").appendChild(
      card("warn", "VaultBox 没有响应", "请确认 VaultBox 正在运行且没有卡住，然后重试。"),
    );
    return;
  }
  setPill("err", "不可用");
  $("content").appendChild(
    card("err", "VaultBox 暂不可用", (res && res.error) || "无法连接到本机 VaultBox。"),
  );
}

async function openVault() {
  const res = await req({ op: "show_window" });
  if (res && res.ok) {
    setPill("warn", "等待解锁");
    $("content").innerHTML = "";
    $("content").appendChild(
      card("warn", "已打开 VaultBox", "请输入主密码解锁保险库，然后点击下方「重新检测」。", [
        { label: "重新检测", primary: true, onClick: () => void load() },
      ]),
    );
  } else {
    setPill("warn", "VaultBox 未运行");
    $("content").innerHTML = "";
    $("content").appendChild(
      card("warn", "未能打开 VaultBox", "请手动启动 VaultBox.exe 并解锁保险库。", [
        { label: "重新检测", primary: true, onClick: () => void load() },
      ]),
    );
  }
}

async function fillAccount(itemId) {
  if (busy || !tab) return;
  busy = true;
  try {
    await new Promise((resolve) => {
      chrome.tabs.sendMessage(tab.id, { type: "vbx:fill", itemId }, (res) => {
        const le = chrome.runtime.lastError;
        if (le || !res || !res.ok) {
          setPill("warn", "未填充");
          const hint =
            res && res.code === "no_login_form"
              ? "当前页面没有可填充的登录表单（请先打开登录页或刷新页面）。"
              : "无法操作当前页面：请刷新页面后重试（内部页面或不支持填充的页面除外）。";
          $("content").innerHTML = "";
          $("content").appendChild(card("warn", "未填充账号", hint));
        } else {
          window.close();
        }
        resolve();
      });
    });
  } finally {
    busy = false;
  }
}

function renderLocked(res) {
  setPill("warn", "已锁定");
  $("content").appendChild(
    card("warn", "保险库已锁定", "解锁 VaultBox 后才能自动填充；后台保持解锁到期后会自动锁定并清除密钥。", [
      { label: "打开 VaultBox 解锁", primary: true, onClick: () => void openVault() },
    ]),
  );
}

function renderDisabled() {
  setPill("warn", "已关闭");
  $("content").appendChild(
    card("warn", "自动填充已关闭", "在 VaultBox → 设置 → 自动填充 中开启「启用浏览器自动填充」。"),
  );
}

function renderMatches(res) {
  setPill("ok", "已解锁");
  const matches = Array.isArray(res.matches) ? res.matches : [];
  if (!matches.length) {
    $("content").appendChild(
      card(
        "",
        "此网站没有匹配的账号",
        `在 VaultBox 中把对应账号的「网址」填写为 https://${(url && url.hostname) || "此网站"}，即可按域名精确匹配（www. 前缀视为同一站点，子域名也会匹配）。`,
      ),
    );
    return;
  }
  const box = card("ok", `匹配到 ${matches.length} 个已保存账号`, null, []);
  const rows = h("div", "rows");
  for (const m of matches) {
    const row = h("div", "row");
    const grow = h("div", "grow");
    grow.appendChild(h("div", "title", m.title || "未命名"));
    grow.appendChild(h("div", "user", m.username || "（无用户名）"));
    row.appendChild(grow);
    const b = h("button", "btn primary sm", "填充");
    b.type = "button";
    b.addEventListener("click", () => void fillAccount(m.id));
    row.appendChild(b);
    rows.appendChild(row);
  }
  box.appendChild(rows);
  $("content").appendChild(box);
}

async function load() {
  $("content").innerHTML = "";
  setPill("", "检测中…");
  const domain = httpOk && url ? url.hostname : "";
  const res = domain ? await req({ op: "lookup", domain }) : await req({ op: "status" });
  if (!res || !res.ok) {
    renderUnavailable(res);
    return;
  }
  if (!res.enabled) {
    renderDisabled();
    return;
  }
  if (!res.unlocked) {
    renderLocked(res);
    return;
  }
  if (!domain) {
    setPill("ok", "已解锁");
    $("content").appendChild(
      card("", "当前页面不支持自动填充", "VaultBox 自动填充只对 http:// 和 https:// 网站生效。", []),
    );
    return;
  }
  renderMatches(res);
}

async function init() {
  try {
    const tabs = await chrome.tabs.query({ active: true, currentWindow: true });
    tab = tabs && tabs[0] ? tabs[0] : null;
    if (tab && tab.url) {
      try {
        url = new URL(tab.url);
        httpOk = url.protocol === "http:" || url.protocol === "https:";
      } catch {
        url = null;
        httpOk = false;
      }
    }
  } catch {
    tab = null;
    url = null;
    httpOk = false;
  }
  $("site").textContent = httpOk && url ? url.hostname : tab && tab.url ? "不支持的页面" : "未知页面";
  $("refresh").addEventListener("click", () => void load());
  await load();
}

void init();
