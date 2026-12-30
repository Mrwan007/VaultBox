// VaultBox 页面脚本：按域名匹配已保存账号并填入登录表单；检测改密表单并在
// 网站确认修改成功后把新密码回传给本机 VaultBox，旧密码由 VaultBox 存入
// 「密码历史」。页面脚本不直接访问磁盘或网络，只通过扩展后台与 VaultBox 通信。

(() => {
  "use strict";

  if (window.top !== window) return;
  if (location.protocol !== "http:" && location.protocol !== "https:") return;
  if (window.__vaultboxAutofillLoaded) return;
  window.__vaultboxAutofillLoaded = true;

  // -------------------------------------------------------------------------
  // 状态
  // -------------------------------------------------------------------------
  const state = {
    rawHost: location.hostname || "",
    status: null, // 最近一次 lookup 响应 { ok, enabled, unlocked, matches, ... }
    statusAt: 0,
    lookupInFlight: null,
    attemptedAuto: new WeakSet(),
    attemptedOld: new WeakSet(),
    reportedFills: new Set(),
    filledItemId: null,
    dismissed: new Set(),
    unlockRequested: false,
    pending: null,
    pendingTimer: null,
    lastAttemptAt: 0,
    lastAttemptSig: "",
    lastBlockedToastAt: 0,
    lastFocusLookupAt: 0,
    scanTimer: null,
    scanInterval: null,
    started: false,
    // 登录成功自动保存
    login: null,
    loginTimer: null,
    lastLoginSig: "",
    lastLoginAttemptAt: 0,
    lastLoginDisabledToastAt: 0,
    lastUsername: "",
    rememberedUsername: "",
  };

  // -------------------------------------------------------------------------
  // 与扩展后台通信
  // -------------------------------------------------------------------------
  function vbxRequest(payload) {
    return new Promise((resolve) => {
      try {
        chrome.runtime.sendMessage({ type: "vbx:req", payload }, (res) => {
          const le = chrome.runtime.lastError;
          if (le) {
            resolve({ ok: false, code: "extension_error", error: le.message || "扩展通信失败" });
            return;
          }
          resolve(res || { ok: false, code: "no_response", error: "没有收到 VaultBox 的响应" });
        });
      } catch (e) {
        resolve({ ok: false, code: "extension_error", error: String((e && e.message) || e) });
      }
    });
  }

  /** One-shot message to the background script (session storage helpers). */
  function sendBg(msg) {
    return new Promise((resolve) => {
      try {
        chrome.runtime.sendMessage(msg, (res) => {
          const le = chrome.runtime.lastError;
          resolve(le ? null : res || null);
        });
      } catch {
        resolve(null);
      }
    });
  }

  // -------------------------------------------------------------------------
  // DOM 工具
  // -------------------------------------------------------------------------
  function isVisible(el) {
    if (!el || !el.isConnected) return false;
    if (el.tagName === "INPUT" && (el.type === "hidden" || el.disabled)) return false;
    let cs;
    try {
      cs = getComputedStyle(el);
    } catch {
      return false;
    }
    if (!cs) return false;
    if (cs.display === "none" || cs.visibility === "hidden" || cs.visibility === "collapse") return false;
    if (parseFloat(cs.opacity || "1") === 0) return false;
    let rect;
    try {
      rect = el.getBoundingClientRect();
    } catch {
      return false;
    }
    if (!rect || rect.width < 2 || rect.height < 2) return false;
    // 防蜜罐：定位到文档可见区域之外的输入框（如 left:-9999px）不当作真实表单
    if (rect.right + window.scrollX < -50 || rect.bottom + window.scrollY < -50) return false;
    return true;
  }

  function precedes(a, b) {
    try {
      return !!(a.compareDocumentPosition(b) & Node.DOCUMENT_POSITION_FOLLOWING);
    } catch {
      return false;
    }
  }

  function acTokens(el) {
    return (el.getAttribute("autocomplete") || "")
      .toLowerCase()
      .split(/\s+/)
      .filter(Boolean);
  }

  function isTextLike(el) {
    if (!el || el.tagName !== "INPUT") return false;
    const t = (el.getAttribute("type") || "text").toLowerCase();
    if (!["text", "email", "tel", "number", "username", ""].includes(t)) return false;
    const ac = acTokens(el).join(" ");
    if (ac.includes("one-time-code") || ac.includes("new-password") || ac.includes("current-password")) return false;
    const muted = `${el.name || ""} ${el.id || ""} ${el.placeholder || ""}`.toLowerCase();
    if (/search|captcha|otp|one-time|verify-code/.test(muted) && t !== "email") return false;
    return true;
  }

  /** 密码框所属的容器：优先 <form>，没有 form 时向上找到同时包含用户名框的最小区域。 */
  function containerFor(pw) {
    const form = pw.form || pw.closest("form");
    if (form) return form;
    let el = pw.parentElement;
    for (let i = 0; i < 6 && el && el !== document.body; i++) {
      let hasUser = false;
      try {
        hasUser = Array.from(el.querySelectorAll("input")).some(
          (x) => x !== pw && isTextLike(x) && isVisible(x) && precedes(x, pw),
        );
      } catch {
        hasUser = false;
      }
      if (hasUser) return el;
      el = el.parentElement;
    }
    return pw.closest("[role='dialog'],dialog,main,section,article") || document.body;
  }

  function groupPasswordFields() {
    const pws = Array.from(document.querySelectorAll('input[type="password"]')).filter(isVisible);
    const map = new Map();
    for (const pw of pws) {
      const key = containerFor(pw);
      if (!map.has(key)) map.set(key, []);
      map.get(key).push(pw);
    }
    return Array.from(map.entries()).map(([container, fields]) => ({ container, fields }));
  }

  /**
   * 把一个密码框分组识别为「改密表单」：
   *  - 3 个及以上密码框：默认依次为 当前密码 / 新密码 / 确认新密码（或按 autocomplete 提示定位）
   *  - 2 个密码框且带 autocomplete="current-password" 提示：当前密码 + 新密码
   *  - 其余 2 个密码框视作注册/重置表单，不做改密检测
   */
  function classifyChangeGroup(group) {
    const { fields } = group;
    if (fields.length < 2) return null;
    const oldIdx = fields.findIndex((f) => acTokens(f).includes("current-password"));
    let oldField = null;
    let newField = null;
    let confirmField = null;
    if (fields.length >= 3) {
      if (oldIdx >= 0) {
        oldField = fields[oldIdx];
        const after = fields.filter((f, i) => i > oldIdx);
        newField = after.find((f) => acTokens(f).includes("new-password")) || after[0] || null;
        confirmField = after.find((f) => f !== newField) || null;
      } else {
        oldField = fields[0];
        newField = fields[1];
        confirmField = fields[2] || null;
      }
    } else if (oldIdx >= 0) {
      oldField = fields[oldIdx];
      newField = fields[1 - oldIdx] || null;
    } else {
      return null;
    }
    if (!oldField || !newField || oldField === newField) return null;
    return { container: group.container, oldField, newField, confirmField };
  }

  function findUsernameField(container, pwField) {
    let inputs;
    try {
      inputs = Array.from(container.querySelectorAll("input"));
    } catch {
      return null;
    }
    const before = inputs.filter((x) => x !== pwField && isTextLike(x) && isVisible(x) && precedes(x, pwField));
    if (!before.length) return null;
    const hinted = before.filter((x) => {
      const ac = acTokens(x).join(" ");
      return /username|email/.test(ac) || (x.getAttribute("type") || "").toLowerCase() === "email";
    });
    return hinted[hinted.length - 1] || before[before.length - 1];
  }

  function setNativeValue(el, value) {
    const proto = el.tagName === "TEXTAREA" ? HTMLTextAreaElement.prototype : HTMLInputElement.prototype;
    try {
      const desc = Object.getOwnPropertyDescriptor(proto, "value");
      if (desc && typeof desc.set === "function") desc.set.call(el, value);
      else el.value = value;
    } catch {
      try {
        el.value = value;
      } catch {
        /* ignore */
      }
    }
    try {
      el.dispatchEvent(new Event("input", { bubbles: true, composed: true }));
      el.dispatchEvent(new Event("change", { bubbles: true }));
    } catch {
      /* ignore */
    }
  }

  // -------------------------------------------------------------------------
  // 页面内浮层（Shadow DOM，样式不受网站影响）
  // -------------------------------------------------------------------------
  const STYLE = `
    :host { all: initial; }
    .vbx-stack {
      position: fixed; top: 14px; right: 14px; z-index: 2147483647;
      display: flex; flex-direction: column; gap: 8px; align-items: flex-end;
      max-width: min(390px, calc(100vw - 28px));
      font-family: "Segoe UI", "Microsoft YaHei", system-ui, -apple-system, sans-serif;
      font-size: 13px; line-height: 1.5; color: #f5efe0; pointer-events: none;
      text-align: left; letter-spacing: normal;
    }
    .vbx-card {
      pointer-events: auto; box-sizing: border-box; width: max-content; max-width: 100%;
      display: flex; flex-wrap: wrap; align-items: center; gap: 8px;
      padding: 9px 11px; background: #1b1914;
      border: 1px solid rgba(212,175,55,.65); border-radius: 12px;
      box-shadow: 0 10px 30px rgba(0,0,0,.38); color: #f5efe0;
    }
    .vbx-card * { box-sizing: border-box; font-family: inherit; }
    .vbx-logo { width: 20px; height: 20px; border-radius: 5px; flex: none; display: block; }
    .vbx-msg { flex: 1 1 160px; min-width: 0; word-break: break-word; }
    .vbx-actions { display: flex; gap: 6px; flex: none; flex-wrap: wrap; }
    .vbx-btn {
      appearance: none; -webkit-appearance: none; margin: 0; border: 1px solid rgba(212,175,55,.5);
      background: transparent; color: #f5efe0; border-radius: 8px; padding: 4px 10px;
      font-size: 12px; cursor: pointer; line-height: 1.4; white-space: nowrap;
    }
    .vbx-btn:hover { background: rgba(212,175,55,.16); }
    .vbx-btn.primary { background: #d4af37; border-color: #d4af37; color: #1b1608; font-weight: 600; }
    .vbx-btn.primary:hover { background: #e2c153; }
    .vbx-btn:disabled { opacity: .55; cursor: default; }
    .vbx-x {
      appearance: none; border: 0; background: transparent; color: #b9ad8f; cursor: pointer;
      font-size: 16px; line-height: 1; padding: 0 2px; margin-left: 2px;
    }
    .vbx-x:hover { color: #f5efe0; }
    .vbx-toast.ok { border-color: rgba(74,222,128,.6); }
    .vbx-toast.warn { border-color: rgba(251,191,36,.7); }
    .vbx-toast.err { border-color: rgba(248,113,113,.75); }
    .vbx-toast.muted { border-color: rgba(185,173,143,.45); }
    .vbx-picker {
      flex-direction: column; align-items: stretch; gap: 6px; padding: 10px; width: 290px;
      flex-wrap: nowrap;
    }
    .vbx-head { display: flex; align-items: center; justify-content: space-between; gap: 8px; }
    .vbx-title { font-weight: 600; }
    .vbx-account {
      appearance: none; display: flex; flex-direction: column; align-items: flex-start; gap: 1px;
      width: 100%; text-align: left; background: rgba(255,255,255,.045);
      border: 1px solid rgba(255,255,255,.12); border-radius: 8px; padding: 6px 9px;
      color: #f5efe0; cursor: pointer;
    }
    .vbx-account:hover { background: rgba(212,175,55,.18); border-color: rgba(212,175,55,.6); }
    .vbx-acc-title { font-size: 13px; font-weight: 600; }
    .vbx-acc-sub { font-size: 12px; color: #c3b795; word-break: break-all; }
  `;

  const ui = {
    host: null,
    root: null,
    stack: null,
    chipEl: null,
    chipKey: "",
    toastEl: null,
    toastKey: "",
    toastTimer: null,
    pickerEl: null,
  };

  function el(tag, cls, text) {
    const e = document.createElement(tag);
    if (cls) e.className = cls;
    if (text != null) e.textContent = text;
    return e;
  }

  function ensureUi() {
    if (ui.host && ui.host.isConnected && ui.stack) return ui;
    let host = document.getElementById("vaultbox-autofill-host");
    if (!host) {
      host = document.createElement("div");
      host.id = "vaultbox-autofill-host";
      host.style.cssText =
        "all: initial; position: fixed; top: 0; left: 0; width: 0; height: 0; z-index: 2147483647;";
      (document.documentElement || document.body).appendChild(host);
    }
    let root = host.shadowRoot;
    if (!root) root = host.attachShadow({ mode: "open" });
    root.innerHTML = `<style>${STYLE}</style><div class="vbx-stack" data-slot="stack"></div>`;
    ui.host = host;
    ui.root = root;
    ui.stack = root.querySelector('[data-slot="stack"]');
    ui.chipEl = null;
    ui.chipKey = "";
    ui.toastEl = null;
    ui.toastKey = "";
    ui.pickerEl = null;
    return ui;
  }

  function vbxLogo() {
    const img = document.createElement("img");
    img.className = "vbx-logo";
    img.alt = "";
    try {
      img.src = chrome.runtime.getURL("icons/icon32.png");
    } catch {
      /* ignore */
    }
    return img;
  }

  function hidePicker() {
    if (ui.pickerEl) {
      ui.pickerEl.remove();
      ui.pickerEl = null;
    }
  }

  function hideChip() {
    hidePicker();
    if (ui.chipEl) {
      ui.chipEl.remove();
      ui.chipEl = null;
    }
    ui.chipKey = "";
  }

  function showChip(key, text, actions, opts = {}) {
    if (!key || state.dismissed.has(key)) return;
    const u = ensureUi();
    if (u.chipKey === key && u.chipEl) return;
    hidePicker();
    if (u.chipEl) u.chipEl.remove();
    const card = el("div", "vbx-card vbx-chip");
    card.appendChild(vbxLogo());
    card.appendChild(el("div", "vbx-msg", text));
    if (actions && actions.length) {
      const acts = el("div", "vbx-actions");
      for (const a of actions) {
        if (!a) continue;
        const b = el("button", "vbx-btn" + (a.primary ? " primary" : ""), a.label);
        b.type = "button";
        b.addEventListener("click", (ev) => {
          ev.preventDefault();
          ev.stopPropagation();
          try {
            a.onClick();
          } catch {
            /* ignore */
          }
        });
        acts.appendChild(b);
      }
      if (acts.childNodes.length) card.appendChild(acts);
    }
    if (opts.dismissible) {
      const x = el("button", "vbx-x", "×");
      x.type = "button";
      x.title = "隐藏提示";
      x.addEventListener("click", (ev) => {
        ev.preventDefault();
        ev.stopPropagation();
        state.dismissed.add(key);
        hideChip();
      });
      card.appendChild(x);
    }
    u.stack.insertBefore(card, u.stack.firstChild);
    u.chipEl = card;
    u.chipKey = key;
  }

  function hideToast() {
    if (ui.toastTimer) {
      clearTimeout(ui.toastTimer);
      ui.toastTimer = null;
    }
    if (ui.toastEl) {
      ui.toastEl.remove();
      ui.toastEl = null;
    }
    ui.toastKey = "";
  }

  function showToast(key, tone, text, actions, opts = {}) {
    const u = ensureUi();
    if (u.toastTimer) {
      clearTimeout(u.toastTimer);
      u.toastTimer = null;
    }
    // 同一个通知 key 且文字未变时不重建（避免定时检查导致闪烁）
    if (u.toastKey === key && u.toastEl && u.toastEl.dataset.text === text) {
      if (opts.autoHideMs) {
        u.toastTimer = setTimeout(() => {
          if (ui.toastKey === key) hideToast();
        }, opts.autoHideMs);
      }
      return;
    }
    if (u.toastEl) u.toastEl.remove();
    const card = el("div", "vbx-card vbx-toast " + (tone || "muted"));
    card.dataset.text = text;
    card.appendChild(vbxLogo());
    card.appendChild(el("div", "vbx-msg", text));
    if (actions && actions.length) {
      const acts = el("div", "vbx-actions");
      for (const a of actions) {
        if (!a) continue;
        const b = el("button", "vbx-btn" + (a.primary ? " primary" : ""), a.label);
        b.type = "button";
        b.disabled = !!a.disabled;
        b.addEventListener("click", (ev) => {
          ev.preventDefault();
          ev.stopPropagation();
          try {
            a.onClick();
          } catch {
            /* ignore */
          }
        });
        acts.appendChild(b);
      }
      if (acts.childNodes.length) card.appendChild(acts);
    }
    u.stack.appendChild(card);
    u.toastEl = card;
    u.toastKey = key;
    if (opts.autoHideMs) {
      u.toastTimer = setTimeout(() => {
        if (ui.toastKey === key) hideToast();
      }, opts.autoHideMs);
    }
  }

  function showAccountPicker(matches, onPick) {
    hidePicker();
    const u = ensureUi();
    const card = el("div", "vbx-card vbx-picker");
    const head = el("div", "vbx-head");
    head.appendChild(el("span", "vbx-title", "选择要填充的账号"));
    const x = el("button", "vbx-x", "×");
    x.type = "button";
    x.title = "关闭";
    x.addEventListener("click", (ev) => {
      ev.preventDefault();
      ev.stopPropagation();
      hidePicker();
    });
    head.appendChild(x);
    card.appendChild(head);
    for (const m of matches) {
      const row = el("button", "vbx-account");
      row.type = "button";
      row.appendChild(el("span", "vbx-acc-title", m.title || "未命名"));
      row.appendChild(el("span", "vbx-acc-sub", m.username || "（无用户名）"));
      row.addEventListener("click", (ev) => {
        ev.preventDefault();
        ev.stopPropagation();
        hidePicker();
        onPick(m);
      });
      card.appendChild(row);
    }
    u.stack.appendChild(card);
    ui.pickerEl = card;
  }

  // -------------------------------------------------------------------------
  // 状态查询 / 自动填充
  // -------------------------------------------------------------------------
  function refreshStatus() {
    if (state.lookupInFlight) return state.lookupInFlight;
    const p = (async () => {
      let res;
      try {
        res = await vbxRequest({ op: "lookup", domain: state.rawHost });
      } catch (e) {
        res = { ok: false, code: "extension_error", error: String((e && e.message) || e) };
      }
      if (!res || typeof res !== "object") {
        res = { ok: false, code: "no_response", error: "VaultBox 没有响应" };
      }
      state.status = res;
      state.statusAt = Date.now();
      if (res.ok && Array.isArray(res.matches)) {
        if (state.filledItemId && !res.matches.some((m) => m.id === state.filledItemId)) {
          state.filledItemId = null;
        }
      }
      return res;
    })();
    state.lookupInFlight = p;
    p.finally(() => {
      if (state.lookupInFlight === p) state.lookupInFlight = null;
    });
    return p;
  }

  function usableStatus() {
    const s = state.status;
    return !!(s && s.ok && s.enabled && s.unlocked && Array.isArray(s.matches));
  }

  function matchesNow() {
    return usableStatus() ? state.status.matches : [];
  }

  function reportFillUsed(itemId) {
    if (state.reportedFills.has(itemId)) return;
    state.reportedFills.add(itemId);
    void vbxRequest({ op: "fill_used", itemId }).catch(() => undefined);
  }

  function fillAccount(lf, userField, match, opts = {}) {
    if (!match) return;
    try {
      if (userField && match.username && (opts.overwriteUser || !userField.value.trim())) {
        if (!userField.disabled && !userField.readOnly) setNativeValue(userField, match.username);
      }
      if (match.password && (opts.overwritePassword || !lf.pwField.value)) {
        if (!lf.pwField.disabled && !lf.pwField.readOnly) setNativeValue(lf.pwField, match.password);
      }
    } catch {
      /* ignore */
    }
    state.filledItemId = match.id;
    state.attemptedAuto.add(lf.pwField);
    reportFillUsed(match.id);
    hidePicker();
  }

  async function pickAndFill(lf, userField, itemId) {
    // 手动选择账号也先做一次最新查询，避免用已锁定/过期的密码填充
    state.status = null;
    const res = await refreshStatus();
    const matches = res && res.ok && res.enabled && res.unlocked && Array.isArray(res.matches) ? res.matches : [];
    const m = matches.find((x) => x.id === itemId);
    if (!m) {
      scan();
      return;
    }
    fillAccount(lf, userField, m, { overwriteUser: true, overwritePassword: true });
    scan();
  }

  function openPicker(lf, userField) {
    const matches = matchesNow();
    if (!matches.length) return;
    showAccountPicker(matches, (m) => {
      void pickAndFill(lf, userField, m.id);
    });
  }

  function filledChip(match, matches, lf, userField) {
    const actions = [];
    if (matches.length > 1) {
      actions.push({ label: `切换账号（${matches.length}）`, onClick: () => openPicker(lf, userField) });
    }
    return {
      key: "filled:" + match.id,
      text: `已填入「${match.title || "未命名"}」${match.username ? "（" + match.username + "）" : ""}`,
      actions,
    };
  }

  function actLoginForm(lf, matches) {
    const { container, pwField } = lf;
    const userField = findUsernameField(container, pwField);
    const typedUser = userField ? userField.value.trim() : "";
    const pwVal = pwField.value;

    if (state.filledItemId) {
      const fm = matches.find((m) => m.id === state.filledItemId);
      if (fm && pwVal && pwVal === fm.password) return filledChip(fm, matches, lf, userField);
      if (fm && !pwVal && state.attemptedAuto.has(pwField)) {
        return {
          key: "offer:" + fm.id,
          text: `VaultBox 中保存了「${fm.title || "未命名"}」，可一键填入`,
          actions: [
            {
              label: "填充",
              primary: true,
              onClick: () => {
                void pickAndFill(lf, userField, fm.id);
              },
            },
          ],
        };
      }
    }

    if (pwVal) {
      // 用户已输入密码或浏览器已记住密码：不覆盖
      return null;
    }

    let chosen = null;
    if (typedUser) {
      chosen = matches.find((m) => (m.username || "").toLowerCase() === typedUser.toLowerCase()) || null;
      if (!chosen) {
        if (state.attemptedAuto.has(pwField)) return null;
        return {
          key: "user-mismatch:" + typedUser,
          text: `已保存的账号中没有用户名「${typedUser}」，可点击选择账号填充`,
          actions: [{ label: "选择账号", onClick: () => openPicker(lf, userField) }],
        };
      }
    } else {
      if (state.filledItemId) chosen = matches.find((m) => m.id === state.filledItemId) || null;
      if (!chosen) chosen = matches[0] || null;
    }

    if (state.attemptedAuto.has(pwField)) return null;
    if (!chosen) return null;
    state.attemptedAuto.add(pwField);
    fillAccount(lf, userField, chosen, { overwriteUser: false, overwritePassword: false });
    return filledChip(chosen, matches, lf, userField);
  }

  function actChangeForm(cf, matches) {
    const { container, oldField } = cf;
    const formUserField = findUsernameField(container, oldField);
    const formUser = formUserField ? formUserField.value.trim() : "";
    if (!oldField.value && !state.attemptedOld.has(oldField)) {
      let chosen = null;
      if (formUser) {
        chosen = matches.find((m) => (m.username || "").toLowerCase() === formUser.toLowerCase()) || null;
      }
      if (!chosen && state.filledItemId) chosen = matches.find((m) => m.id === state.filledItemId) || null;
      if (!chosen) chosen = matches[0] || null;
      if (chosen && chosen.password) {
        state.attemptedOld.add(oldField);
        setNativeValue(oldField, chosen.password);
        state.filledItemId = chosen.id;
        reportFillUsed(chosen.id);
      }
    }
    if (state.pending) {
      return { key: "change-pending:" + (state.pending.match.id || ""), text: "正在等待网站确认改密结果…", actions: [] };
    }
    if (oldField.value) {
      const matched = matches.find((m) => m.password === oldField.value);
      if (matched) {
        return {
          key: "change:" + matched.id,
          text: `修改密码成功后，VaultBox 会自动把「${matched.title || "未命名"}」更新为新密码并保留旧密码`,
          actions: [],
        };
      }
    }
    return null;
  }

  function showStatusBlockerChip() {
    const s = state.status;
    if (!s) return;
    if (!s.ok) {
      if (s.code === "app_not_running") {
        showChip(
          "app_not_running",
          "VaultBox 未运行：启动并解锁 VaultBox.exe 后即可自动填充",
          [{ label: "重试", onClick: () => void retryLookup() }],
          { dismissible: true },
        );
      } else if (s.code === "not_installed") {
        showChip(
          "not_installed",
          "VaultBox 扩展尚未注册本机桥接：请在 VaultBox 设置 → 自动填充 中注册",
          [{ label: "重试", onClick: () => void retryLookup() }],
          { dismissible: true },
        );
      } else {
        showChip(
          "err:" + (s.code || "error"),
          "VaultBox 暂不可用" + (s.error ? "：" + s.error : ""),
          [{ label: "重试", onClick: () => void retryLookup() }],
          { dismissible: true },
        );
      }
      return;
    }
    if (!s.enabled) {
      showChip("disabled", "VaultBox 自动填充已关闭（可在 VaultBox 设置 → 自动填充 中开启）", [], {
        dismissible: true,
      });
      return;
    }
    if (!s.unlocked) {
      if (state.unlockRequested) {
        showChip("locked_opened", "已打开 VaultBox：输入主密码解锁后，点击重试即可自动填充", [
          {
            label: "已解锁，重试",
            primary: true,
            onClick: () => {
              state.unlockRequested = false;
              void retryLookup();
            },
          },
        ]);
      } else {
        showChip("locked", "VaultBox 已锁定，解锁后才能自动填充", [
          { label: "解锁", primary: true, onClick: () => void askUnlock() },
        ]);
      }
    }
  }

  async function askUnlock() {
    state.unlockRequested = true;
    state.dismissed.delete("locked");
    state.dismissed.delete("locked_opened");
    const res = await vbxRequest({ op: "show_window" });
    if (res && res.ok) {
      showChip("locked_opened", "已打开 VaultBox：输入主密码解锁后，点击重试即可自动填充", [
        {
          label: "已解锁，重试",
          primary: true,
          onClick: () => {
            state.unlockRequested = false;
            void retryLookup();
          },
        },
      ]);
    } else if (res && (res.code === "app_not_running" || res.code === "not_installed")) {
      state.unlockRequested = false;
      showChip(
        res.code === "not_installed"
          ? "not_installed"
          : "app_not_running",
        res.code === "not_installed"
          ? "VaultBox 扩展尚未注册本机桥接：请在 VaultBox 设置 → 自动填充 中注册"
          : "未能打开 VaultBox：请先启动 VaultBox.exe",
        [{ label: "重试", onClick: () => void retryLookup() }],
        { dismissible: true },
      );
    } else {
      state.unlockRequested = false;
      state.status = null;
      void refreshStatus().then(() => scan());
    }
  }

  async function retryLookup() {
    for (const k of Array.from(state.dismissed)) {
      if (
        k === "app_not_running" ||
        k === "not_installed" ||
        k === "nomatch" ||
        k === "disabled" ||
        k.startsWith("err:")
      ) {
        state.dismissed.delete(k);
      }
    }
    state.unlockRequested = false;
    state.status = null;
    await refreshStatus();
    scan();
  }

  function currentForms() {
    const groups = groupPasswordFields();
    const changeForms = [];
    for (const g of groups) {
      const cf = classifyChangeGroup(g);
      if (cf) changeForms.push(cf);
    }
    const changeContainers = new Set(changeForms.map((c) => c.container));
    const loginForms = [];
    for (const g of groups) {
      if (g.fields.length !== 1) continue;
      if (changeContainers.has(g.container)) continue;
      const pw = g.fields[0];
      // 单密码框但明确标记为 new-password 的多为注册/重置表单，不自动填充
      if (acTokens(pw).includes("new-password")) continue;
      loginForms.push({ container: g.container, pwField: pw });
    }
    return { loginForms, changeForms };
  }

  function scan(opts = {}) {
    if (!document.documentElement) return;
    const { loginForms, changeForms } = currentForms();

    const hasForms = loginForms.length > 0 || changeForms.length > 0;
    if (!hasForms) {
      if (!state.pending) hideChip();
      return;
    }

    checkPending();

    const needsFillWork =
      loginForms.some((lf) => !lf.pwField.value && !state.attemptedAuto.has(lf.pwField)) ||
      changeForms.some((cf) => !cf.oldField.value && !state.attemptedOld.has(cf.oldField));
    const stale = Date.now() - state.statusAt > 1200;
    const needLookup = !state.status || (needsFillWork && stale);

    if (state.lookupInFlight) {
      if (!state.lookupQueued) {
        state.lookupQueued = true;
        state.lookupInFlight.finally(() => {
          state.lookupQueued = false;
          scheduleScan(0);
        });
      }
      return;
    }
    if (needLookup && !opts.noLookup) {
      void refreshStatus().then(() => {
        scheduleScan(0);
      });
      return;
    }

    runScanActions(loginForms, changeForms);
  }

  function runScanActions(loginForms, changeForms) {
    const s = state.status;
    if (!s || !s.ok || !s.enabled || !s.unlocked) {
      showStatusBlockerChip();
      return;
    }
    state.unlockRequested = false;
    const matches = s.matches || [];
    if (!matches.length) {
      showChip(
        "nomatch",
        `此网站没有匹配的已保存账号（在 VaultBox 中为该账号填写网址 ${location.origin}）`,
        [],
        { dismissible: true },
      );
      return;
    }
    let chip = null;
    for (const lf of loginForms) {
      const r = actLoginForm(lf, matches);
      if (r) {
        chip = r;
        break;
      }
    }
    if (!chip) {
      for (const cf of changeForms) {
        const r = actChangeForm(cf, matches);
        if (r) {
          chip = r;
          break;
        }
      }
    }
    if (chip) showChip(chip.key, chip.text, chip.actions);
    else if (ui.chipKey && (ui.chipKey.startsWith("filled:") || ui.chipKey === "nomatch" || ui.chipKey === "disabled")) {
      hideChip();
    }
  }

  // -------------------------------------------------------------------------
  // 改密检测
  // -------------------------------------------------------------------------
  const SUCCESS_RE =
    /(修改|更新|更改|重置|保存|设置)(密码|口令)?(成功|完成)|(密码|口令)(已|修改|更新|更改|重置)(成功|完成)?|密码已(修改|更新|更改|重置)|password\s+(has been|was|successfully)?\s*(changed|updated|reset|saved)|password\s+(change|update)\s+(successful|complete)|successfully\s+(changed|updated|reset)\s+(your\s+)?password|new password (has been )?(saved|set)|(password|passwd)[^.;]{0,24}(changed|updated|reset)\s+successfully/i;
  const FAIL_RE =
    /(密码|口令)?(修改|更新|更改|重置|保存)(失败|出错)|(密码|口令)(不正确|错误|无效|太短|太弱|不符合)|(当前|旧)密码(错误|不正确|无效)|(invalid|incorrect)\s+(current\s+)?password|password\s+(is\s+)?(incorrect|invalid|too\s+weak|too\s+short)|failed\s+to\s+(change|update|reset)/i;

  function regionText(cf) {
    try {
      const root = cf.container && cf.container !== document.body ? cf.container : document.body;
      return (root.innerText || "").replace(/\s+/g, " ").toLowerCase();
    } catch {
      return "";
    }
  }

  function cancelPending(showNotice, why) {
    const p = state.pending;
    state.pending = null;
    if (state.pendingTimer) {
      clearInterval(state.pendingTimer);
      state.pendingTimer = null;
    }
    if (ui.toastKey === "change-pending") hideToast();
    if (showNotice && p) {
      if (why === "failed") {
        showToast("change-failed", "warn", "网站提示改密未成功，VaultBox 未更新密码", [], { autoHideMs: 6000 });
      } else if (why === "timeout") {
        showToast(
          "change-timeout",
          "muted",
          "未能确认网站是否改密成功，VaultBox 未自动更新密码；如果已经改密，请到 VaultBox 中手动修改",
          [],
          { autoHideMs: 10000 },
        );
      }
    }
  }

  function checkPending() {
    const p = state.pending;
    if (!p || p.sent) return;
    const elapsed = Date.now() - p.submittedAt;
    const { cf } = p;
    let anyVisible = false;
    try {
      anyVisible = [cf.oldField, cf.newField, cf.confirmField].some((f) => f && f.isConnected && isVisible(f));
    } catch {
      anyVisible = false;
    }
    let newVisible = false;
    try {
      newVisible = !!(cf.newField && cf.newField.isConnected && isVisible(cf.newField));
    } catch {
      newVisible = false;
    }
    const newCleared = !newVisible || (cf.newField && cf.newField.value === "");
    const hrefChanged = location.href !== p.href;
    const text = regionText(cf);
    const textChanged = text !== p.baselineText;

    let confirmed = null;
    if (elapsed >= 180) {
      if (!anyVisible || !newVisible) confirmed = "fields-gone";
      else if (newCleared && elapsed >= 550) confirmed = "fields-cleared";
      else if (hrefChanged && elapsed >= 450) confirmed = "url";
      else if (!p.baselineHasSuccess && textChanged && SUCCESS_RE.test(text)) confirmed = "text";
    }
    if (confirmed) {
      confirmPending(confirmed);
      return;
    }
    if (elapsed >= 550 && !p.baselineHasFail && textChanged && FAIL_RE.test(text)) {
      cancelPending(true, "failed");
      return;
    }
    if (elapsed >= 8000) {
      cancelPending(true, "timeout");
    }
  }

  function handleSubmitAttempt(cf, trigger) {
    const { oldField, newField, confirmField } = cf;
    const oldVal = oldField.value;
    const newVal = newField.value;
    const confVal = confirmField ? confirmField.value : newVal;
    if (!newVal) return;
    if (confirmField && confVal !== newVal) {
      cancelPending(false);
      return;
    }
    if (oldVal && newVal === oldVal) {
      cancelPending(false);
      return;
    }
    const s = state.status;
    if (!s) {
      void refreshStatus().then(() => scheduleScan(0));
      return;
    }
    if (!s.ok || !s.enabled || !s.unlocked) {
      const now = Date.now();
      if (now - state.lastBlockedToastAt > 1500) {
        state.lastBlockedToastAt = now;
        if (s.ok && s.enabled && !s.unlocked) {
          showToast(
            "blocked-locked",
            "warn",
            "VaultBox 已锁定：解锁后才能自动保存新密码",
            [
              { label: "打开 VaultBox", primary: true, onClick: () => void askUnlock() },
              { label: "知道了", onClick: hideToast },
            ],
            { autoHideMs: 15000 },
          );
        } else if (s.ok && !s.enabled) {
          showToast("blocked-disabled", "warn", "VaultBox 自动填充已关闭：新密码没有保存到保险库", [], {
            autoHideMs: 8000,
          });
        } else if (!s.ok && (s.code === "app_not_running" || s.code === "not_installed")) {
          showToast(
            "blocked-app",
            "warn",
            s.code === "not_installed"
              ? "VaultBox 扩展尚未注册本机桥接：新密码没有保存到保险库"
              : "VaultBox 未运行：新密码没有保存到保险库，启动并解锁后请手动更新",
            [],
            { autoHideMs: 9000 },
          );
        }
      }
      cancelPending(false);
      return;
    }

    const matches = matchesNow();
    if (!matches.length) {
      cancelPending(false);
      return;
    }
    const formUserField = findUsernameField(cf.container, oldField);
    const formUser = (formUserField ? formUserField.value : "").trim().toLowerCase();

    let match = null;
    if (oldVal) {
      match = matches.find((m) => m.password === oldVal) || null;
      if (!match) {
        if (formUser) {
          const byUser = matches.find((m) => (m.username || "").toLowerCase() === formUser);
          if (byUser) {
            showToast(
              "old-mismatch",
              "warn",
              "当前密码与 VaultBox 中保存的不一致，本次改密不会自动更新保险库",
              [],
              { autoHideMs: 6000 },
            );
          }
        }
        cancelPending(false);
        return;
      }
    } else {
      if (formUser) match = matches.find((m) => (m.username || "").toLowerCase() === formUser) || null;
      if (!match && state.filledItemId) match = matches.find((m) => m.id === state.filledItemId) || null;
      if (!match && matches.length === 1) match = matches[0];
      if (!match) {
        cancelPending(false);
        return;
      }
    }
    if (newVal === match.password) {
      cancelPending(false);
      return;
    }

    const sig = `${match.id}|${newVal}`;
    const now = Date.now();
    if (state.pending && state.pending.signature === sig && now - state.pending.submittedAt < 1000) return;
    if (!state.pending && state.lastAttemptSig === sig && now - state.lastAttemptAt < 700) return;
    state.lastAttemptSig = sig;
    state.lastAttemptAt = now;

    const base = regionText(cf);
    cancelPending(false);
    state.pending = {
      cf,
      match,
      oldPw: match.password,
      newPw: newVal,
      signature: sig,
      href: location.href,
      submittedAt: now,
      baselineText: base,
      baselineHasSuccess: SUCCESS_RE.test(base),
      baselineHasFail: FAIL_RE.test(base),
      sent: false,
    };
    state.pendingTimer = setInterval(checkPending, 350);
    showToast("change-pending", "muted", "正在等待网站确认改密结果…", [], { autoHideMs: 0 });
    scheduleScan();
  }

  function confirmPending(reason) {
    const p = state.pending;
    if (!p || p.sent) return;
    p.sent = true;
    cancelPending(false);
    void applyChange(p, reason);
  }

  function showChangeToast(changeId, title) {
    showToast(
      "changed:" + changeId,
      "ok",
      `VaultBox 已把「${title || "账号"}」的密码更新为新密码，旧密码已存入密码历史`,
      [
        { label: "撤销", onClick: () => void undoChange(changeId) },
        {
          label: "知道了",
          onClick: () => {
            if (ui.toastKey === "changed:" + changeId) hideToast();
          },
        },
      ],
      { autoHideMs: 25000 },
    );
  }

  async function undoChange(changeId) {
    showToast("undo-pending", "muted", "正在撤销并恢复旧密码…", [], {});
    const res = await vbxRequest({ op: "undo", changeId });
    if (res && res.ok) {
      showToast(
        "undo-ok",
        "ok",
        `已撤销：${res.title ? "「" + res.title + "」的" : "该账号"}密码已恢复为旧密码`,
        [],
        { autoHideMs: 6000 },
      );
      // 重新查询，刷新本地缓存的账号密码
      state.status = null;
      const r = await refreshStatus();
      if (r && r.ok && r.enabled && r.unlocked) {
        showChip("undo-refreshed", "已恢复为旧密码，后续自动填充会使用旧密码", [], { dismissible: true });
      }
      scan({ noLookup: true });
    } else if (res && res.code === "locked") {
      showToast(
        "undo-locked",
        "warn",
        "保险库已锁定，撤销失败：解锁后可在 VaultBox 账号的「密码历史」中找回旧密码",
        [{ label: "打开 VaultBox", primary: true, onClick: () => void askUnlock() }],
        { autoHideMs: 15000 },
      );
    } else {
      showToast(
        "undo-err",
        "err",
        `撤销失败：${(res && res.error) || "未知错误"}`,
        [{ label: "关闭", onClick: hideToast }],
        { autoHideMs: 15000 },
      );
    }
  }

  function handleChangeError(res, title) {
    const code = res && res.code;
    if (code === "locked") {
      showToast(
        "change-locked",
        "warn",
        "VaultBox 已锁定，新密码没有保存到保险库",
        [
          { label: "打开 VaultBox", primary: true, onClick: () => void askUnlock() },
          { label: "知道了", onClick: hideToast },
        ],
        { autoHideMs: 15000 },
      );
    } else if (code === "disabled") {
      showToast("change-disabled", "warn", "VaultBox 自动填充已关闭，新密码未保存", [], { autoHideMs: 8000 });
    } else if (code === "conflict") {
      showToast(
        "change-conflict",
        "warn",
        `网站上的当前密码与 VaultBox 中保存的不一致，未自动更新「${title || "该账号"}」`,
        [],
        { autoHideMs: 10000 },
      );
    } else if (code === "not_found") {
      showToast("change-notfound", "warn", "保险库中没有匹配此网站的账号，新密码未保存", [], {
        autoHideMs: 8000,
      });
    } else {
      showToast(
        "change-neterr",
        "err",
        "VaultBox 未连接，新密码没有保存到保险库" + (res && res.error ? `：${res.error}` : ""),
        [],
        { autoHideMs: 12000 },
      );
    }
  }

  async function applyChange(p, reason) {
    if (!p.newPw || p.newPw === p.oldPw) return;
    const res = await vbxRequest({
      op: "password_changed",
      itemId: p.match.id,
      domain: state.rawHost,
      url: location.href,
      username: p.match.username || "",
      oldPassword: p.oldPw,
      newPassword: p.newPw,
    });
    if (res && res.ok) {
      if (res.changed === false) return;
      const title = res.title || p.match.title || "账号";
      // 更新本地缓存，后续在本页再次填充时用新密码
      p.match.password = p.newPw;
      p.match.updatedAt = res.updatedAt || p.match.updatedAt || "";
      showChangeToast(res.changeId, title);
      if (res.changeId) {
        try {
          chrome.runtime.sendMessage({ type: "vbx:ack-notice", changeId: res.changeId }, () => {
            void chrome.runtime.lastError;
          });
        } catch {
          /* ignore */
        }
      }
      return;
    }
    handleChangeError(res, p.match.title);
  }

  // -------------------------------------------------------------------------
  // 登录成功自动保存 / 更新
  // -------------------------------------------------------------------------
  const LOGIN_TTL_MS = 25000;
  const LOGIN_FAIL_RE =
    /(密码错误|密码不正确|密码有误|账号或密码|用户名或密码|账号不存在|账户不存在|登录失败|登陆失败|认证失败|验证失败|账号已锁定|账户已锁定|账号被冻结|invalid password|incorrect password|wrong password|invalid credentials|incorrect username|login failed|sign in failed|signin failed|authentication failed|unable to sign in|couldn't sign in|account locked|account has been locked)/i;
  const LOGIN_SUCCESS_RE =
    /(登录成功|登陆成功|欢迎回来|welcome back|signed in successfully|logged in successfully|login successful|successfully logged in|you are now logged in)/i;
  const LOGIN_CHALLENGE_RE =
    /(输入验证码|请输入验证码|短信验证码|动态验证码|校验码|两步验证|二次验证|双重验证|two[- ]factor|two[- ]step|authenticator|verification code|verify your identity|verify your account|one[- ]time (code|password)|人机验证|安全验证|滑块验证|captcha)/i;
  const LOGIN_SUBMIT_RE = /登录|登陆|提交|继续|下一步|确定|完成|sign\s*in|log\s*in|login|submit|continue|next|confirm/i;
  const LOGIN_SIGNUP_BTN_RE = /注册|sign\s*up|signup|create\s+(an?\s+)?account|register/i;
  const LOGIN_RESET_BTN_RE = /重置|找回|忘记密码|reset|forgot|recover/i;

  function loginRegionText() {
    try {
      const body = document.body || document.documentElement;
      if (!body) return "";
      return (body.innerText || "").replace(/\s+/g, " ").slice(0, 20000);
    } catch {
      return "";
    }
  }

  function visiblePasswordFields() {
    try {
      return Array.from(document.querySelectorAll('input[type="password"]')).filter(isVisible);
    } catch {
      return [];
    }
  }

  function hasVisibleLoginError() {
    try {
      const els = document.querySelectorAll(
        '[role="alert"], .error, .error-message, .alert-danger, .form-error, [class*="error-msg"], [class*="errorMsg"], [class*="login-error"], [id*="login-error"], [id*="error-msg"]',
      );
      for (const el of els) {
        if (!isVisible(el)) continue;
        const t = (el.innerText || el.textContent || "").trim();
        if (t && t.length <= 300 && LOGIN_FAIL_RE.test(t)) return true;
      }
    } catch {
      /* ignore */
    }
    return false;
  }

  function hasLogoutIndicator() {
    try {
      const re = /^(退出登录|退出帐号|退出账号|注销|退出|log\s*out|logout|sign\s*out|signout)$/i;
      const els = document.querySelectorAll('a,button,[role="button"]');
      for (const el of els) {
        if (!isVisible(el)) continue;
        const txt = (el.innerText || el.textContent || "").replace(/\s+/g, " ").trim();
        if (txt && txt.length <= 24 && re.test(txt)) return true;
        const href = (el.getAttribute("href") || "").toLowerCase();
        if (href && /\/(logout|signout|sign-out|log-out|exit)(\/|\?|#|$)/.test(href)) return true;
      }
    } catch {
      /* ignore */
    }
    return false;
  }

  function hasChallengeIndicators() {
    // A visible sign-out control means the account is already logged in; pages
    // like an account dashboard may mention "验证码/verify" without being a challenge.
    if (hasLogoutIndicator()) return false;
    const href = location.href.toLowerCase();
    if (
      /(?:^|[/._?=&-])(2fa|mfa|otp|two-?factor|two-?step|verify|verification|challenge|captcha|security-check|authenticator)(?:[/._?=&-]|$)/.test(
        href,
      )
    ) {
      return true;
    }
    try {
      const inputs = Array.from(document.querySelectorAll("input")).filter(isVisible);
      for (const el of inputs) {
        const t = (el.getAttribute("type") || "text").toLowerCase();
        if (t === "password") continue;
        const hint = `${el.name || ""} ${el.id || ""} ${el.placeholder || ""} ${el.getAttribute("autocomplete") || ""} ${el.getAttribute("aria-label") || ""}`.toLowerCase();
        if (hint.includes("one-time-code")) return true;
        const max = Number(el.getAttribute("maxlength") || 0);
        if (max >= 4 && max <= 8 && /code|otp|pin|验证码|校验码|动态码|verify/.test(hint)) return true;
      }
    } catch {
      /* ignore */
    }
    const text = loginRegionText().slice(0, 12000);
    if (text && LOGIN_CHALLENGE_RE.test(text)) return true;
    return false;
  }

  function looksLikeTransitionPage() {
    try {
      const meta = document.querySelector('meta[http-equiv="refresh" i]');
      if (meta) return true;
      const text = (document.body && document.body.innerText ? document.body.innerText : "").trim();
      if (text.length > 0 && text.length <= 240 && /(redirecting|正在跳转|跳转中|正在登录|please wait|just a moment|loading|正在加载)/i.test(text)) {
        return true;
      }
    } catch {
      /* ignore */
    }
    return false;
  }

  function sameSiteHost(a, b) {
    const x = (a || "").trim().toLowerCase().replace(/\.$/, "");
    const y = (b || "").trim().toLowerCase().replace(/\.$/, "");
    if (!x || !y) return false;
    return x === y || x.endsWith("." + y) || y.endsWith("." + x);
  }

  function stopLoginTimer() {
    if (state.loginTimer) {
      clearInterval(state.loginTimer);
      state.loginTimer = null;
    }
  }

  function publicPending(p) {
    return {
      id: p.id,
      host: p.host,
      origin: p.origin,
      href: p.href,
      title: p.title,
      username: p.username,
      password: p.password,
      submittedAt: p.submittedAt,
    };
  }

  function finishLoginCancel(p, why) {
    stopLoginTimer();
    if (p) p.password = "";
    if (state.login === p) state.login = null;
    if (p && p.id) void sendBg({ type: "vbx:login-clear", id: p.id });
    // "failed" is silent: the website already shows its own error message.
    void why;
  }

  function clearLoginPending() {
    const p = state.login;
    stopLoginTimer();
    if (p) {
      p.password = "";
      if (p.id) void sendBg({ type: "vbx:login-clear", id: p.id });
    }
    state.login = null;
  }

  function loginSubmitKind(lf) {
    try {
      const buttons = Array.from(
        lf.container.querySelectorAll('button, input[type="submit"], input[type="button"], [role="button"]'),
      ).filter(isVisible);
      for (const b of buttons) {
        const label = `${b.innerText || b.value || ""} ${b.getAttribute("aria-label") || ""}`
          .replace(/\s+/g, " ")
          .trim()
          .toLowerCase();
        if (!label || label.length > 80) continue;
        if (/已有|已有账号|已有账户|already|have an account|返回登录|back to login/.test(label)) continue;
        if (LOGIN_SIGNUP_BTN_RE.test(label)) return "signup";
        if (LOGIN_RESET_BTN_RE.test(label)) return "reset";
        if (LOGIN_SUBMIT_RE.test(label)) return "login";
      }
    } catch {
      /* ignore */
    }
    return "";
  }

  function isSignupLike(lf) {
    const pw = lf.pwField;
    if (acTokens(pw).includes("new-password")) return true;
    const kind = loginSubmitKind(lf);
    if (kind === "signup" || kind === "reset") return true;
    const hint = `${pw.name || ""} ${pw.id || ""} ${pw.placeholder || ""} ${pw.getAttribute("autocomplete") || ""}`.toLowerCase();
    if (/(new[-_ ]?password|set[-_ ]?password|register|signup|reset)/.test(hint)) return true;
    const title = (document.title || "").toLowerCase();
    if (
      kind !== "login" &&
      /(注册|sign\s*up|signup|create\s+(an?\s+)?account|reset\s+password|找回密码|重置密码)/.test(title)
    ) {
      return true;
    }
    return false;
  }

  function isLoginSubmitClick(target, lf) {
    if (!target || !target.closest) return false;
    const btn = target.closest('button, input[type="submit"], input[type="button"], [role="button"]');
    if (!btn || !lf.container.contains(btn)) return false;
    if (btn.tagName === "BUTTON") {
      const t = (btn.getAttribute("type") || "submit").toLowerCase();
      if (t === "submit") return true;
      if (t === "reset") return false;
      const label = `${btn.innerText || ""} ${btn.getAttribute("aria-label") || ""}`.trim().toLowerCase();
      return LOGIN_SUBMIT_RE.test(label) || LOGIN_SIGNUP_BTN_RE.test(label);
    }
    if (btn.tagName === "INPUT") {
      const t = (btn.getAttribute("type") || "").toLowerCase();
      if (t === "submit") return true;
      const v = `${btn.value || ""}`.toLowerCase();
      return LOGIN_SUBMIT_RE.test(v) || LOGIN_SIGNUP_BTN_RE.test(v);
    }
    const label = `${btn.textContent || ""} ${btn.getAttribute("aria-label") || ""}`.toLowerCase();
    return LOGIN_SUBMIT_RE.test(label) || LOGIN_SIGNUP_BTN_RE.test(label);
  }

  function rememberUsername(value) {
    const v = (value || "").trim();
    if (!v || v.length > 256) return;
    if (state.lastUsername === v) return;
    state.lastUsername = v;
    void sendBg({ type: "vbx:username-set", username: v, host: location.hostname || "" });
  }

  function rememberUsernameFromTarget(target) {
    try {
      const root = target && target.querySelectorAll ? target : document;
      const inputs = Array.from(root.querySelectorAll('input, textarea'));
      for (const el of inputs) {
        if (el.tagName === "INPUT" && isTextLike(el) && isVisible(el)) {
          const v = (el.value || "").trim();
          if (v && v.length <= 256 && !/^[\s*•]+$/.test(v)) {
            rememberUsername(v);
            return;
          }
        }
      }
    } catch {
      /* ignore */
    }
  }

  function handleLoginSubmitAttempt(lf, trigger) {
    if (!lf || !lf.pwField || !lf.pwField.isConnected) return;
    if (state.pending) return; // a change-password flow is being tracked
    const p = state.login;
    if (!p && trigger === "click") {
      // A click on a submit-like button without a pending login is fine; capture now.
    }
    if (p && !p.inherited && p.form === lf.container && p.pwField === lf.pwField) return;
    if (isSignupLike(lf)) return;
    const pwVal = lf.pwField.value;
    if (!pwVal || pwVal.length > 4096) return;
    const userField = findUsernameField(lf.container, lf.pwField);
    let username = userField ? userField.value.trim() : "";
    if (!username) username = (state.lastUsername || state.rememberedUsername || "").trim();
    if (username) username = username.slice(0, 512);

    const s = state.status;
    if (s && s.ok && (!s.enabled || s.loginSave === false)) return;

    const now = Date.now();
    const sig = `${username}|${pwVal}`;
    if (state.lastLoginSig === sig && now - state.lastLoginAttemptAt < 800) return;
    if (p && p.sig === sig && now - p.submittedAt < 800) return;
    state.lastLoginSig = sig;
    state.lastLoginAttemptAt = now;

    const text = loginRegionText();
    const pending = {
      id: `lg-${now}-${Math.random().toString(36).slice(2, 10)}`,
      host: location.hostname || "",
      origin: location.origin,
      href: location.href,
      title: document.title || "",
      username,
      password: pwVal,
      sig,
      submittedAt: now,
      baselineText: text,
      baselineHasFail: LOGIN_FAIL_RE.test(text),
      baselineHasSuccess: LOGIN_SUCCESS_RE.test(text),
      form: lf.container,
      pwField: lf.pwField,
      inherited: false,
      reported: false,
      receivedAt: now,
    };
    clearLoginPending();
    state.login = pending;
    state.loginTimer = setInterval(checkLoginPending, 300);
    // Keep the pending credentials in browser-session memory for a short
    // window so a full-page navigation after login can still confirm success.
    void sendBg({ type: "vbx:login-pending", pending: publicPending(pending) });
    if (!state.status) void refreshStatus().then(() => scheduleScan(0));
    scheduleScan();
  }

  function checkLoginPending() {
    const p = state.login;
    if (!p || p.reported) return;
    const elapsed = Date.now() - p.submittedAt;
    if (elapsed > LOGIN_TTL_MS) {
      finishLoginCancel(p, "timeout");
      return;
    }
    if (p.inherited) {
      checkInheritedLogin(p, elapsed);
      return;
    }
    const fullText = loginRegionText();
    const textChangedRegion = fullText !== p.baselineText;
    if (elapsed >= 350 && textChangedRegion) {
      if (hasVisibleLoginError() || (!p.baselineHasFail && LOGIN_FAIL_RE.test(fullText))) {
        finishLoginCancel(p, "failed");
        return;
      }
    }
    const pwEl = p.pwField;
    const pwVisible = !!(pwEl && pwEl.isConnected && isVisible(pwEl));
    const pwCleared = !pwVisible || pwEl.value === "";
    if (pwVisible && !pwCleared) return; // still on the login form; wait
    if (elapsed < 500) return;
    if (looksLikeTransitionPage()) return;
    if (hasChallengeIndicators()) return; // OTP / 2FA / captcha is not success
    const anyPwVisible = visiblePasswordFields().length > 0;
    const hrefChanged = location.href !== p.href;
    const successText = !p.baselineHasSuccess && LOGIN_SUCCESS_RE.test(fullText);
    const logout = hasLogoutIndicator();
    let confirmed = null;
    if (!anyPwVisible) {
      if (successText || logout) confirmed = "indicator";
      else if (hrefChanged && elapsed >= 600) confirmed = "url+form-gone";
      else if (elapsed >= 1500) confirmed = "form-gone";
    } else if (pwCleared) {
      if ((successText || logout) && elapsed >= 600) confirmed = "cleared+indicator";
    }
    if (confirmed) {
      p.reported = true;
      void confirmLoginSuccess(p, confirmed);
    }
  }

  function checkInheritedLogin(p, elapsed) {
    if (p.reported) return;
    if (Date.now() - p.receivedAt < 450) return;
    if (document.readyState === "loading") return;
    if (looksLikeTransitionPage()) return;
    const text = loginRegionText();
    const successText = LOGIN_SUCCESS_RE.test(text);
    const logout = hasLogoutIndicator();
    if (!successText && !logout) {
      if (hasVisibleLoginError() || LOGIN_FAIL_RE.test(text)) {
        finishLoginCancel(p, "failed");
        return;
      }
    }
    if (hasChallengeIndicators()) return;
    const groups = groupPasswordFields();
    if (groups.length > 0) {
      // Only a change-password form on this page means the account is logged in
      // (e.g. an onboarding/settings page); another login form means we are not.
      const allChange = groups.every((g) => !!classifyChangeGroup(g));
      if (!allChange) return;
      p.reported = true;
      void confirmLoginSuccess(p, "post-login-change-form");
      return;
    }
    if (elapsed < 500) return;
    p.reported = true;
    void confirmLoginSuccess(p, "post-navigation");
  }

  async function confirmLoginSuccess(p, reason) {
    stopLoginTimer();
    const password = p.password;
    const username = p.username || "";
    const host = location.hostname || p.host || "";
    const origin = location.origin || p.origin || "";
    const title = document.title || p.title || "";
    const res = await vbxRequest({
      op: "save_login",
      domain: host,
      origin,
      url: location.href,
      title,
      username,
      password,
    });
    // Never keep the plaintext credential around after the save attempt.
    p.password = "";
    if (state.login === p) state.login = null;
    if (p.id) void sendBg({ type: "vbx:login-clear", id: p.id });
    void reason;
    handleSaveLoginResult(res, username);
  }

  function openVaultBox() {
    hideToast();
    void vbxRequest({ op: "show_window" });
  }

  function showLoginSavedToast(res, username) {
    const title = res.title || "账号";
    const cat = res.categoryName ? `「${res.categoryName}」` : "";
    showToast(
      "login-saved:" + (res.itemId || ""),
      "ok",
      `保存成功：登录成功，已新建账号「${title}」${username ? "（" + username + "）" : ""}并保存到${cat || "保险库"}。`,
      [
        { label: "查看", onClick: openVaultBox },
        { label: "知道了", onClick: hideToast },
      ],
      { autoHideMs: 30000 },
    );
  }

  function showLoginUpdatedToast(res) {
    const title = res.title || "账号";
    const changeId = res.changeId || "";
    showToast(
      "login-updated:" + (changeId || Date.now()),
      "ok",
      `保存成功：登录成功，已把「${title}」的密码更新为新密码，旧密码已存入密码历史。`,
      [
        changeId ? { label: "撤销", onClick: () => void undoChange(changeId) } : null,
        { label: "查看", onClick: openVaultBox },
        { label: "知道了", onClick: hideToast },
      ],
      { autoHideMs: 30000 },
    );
  }

  function handleSaveLoginResult(res, username) {
    if (!res || typeof res !== "object") {
      res = { ok: false, code: "no_response", error: "VaultBox 没有响应" };
    }
    if (res.ok) {
      // Refresh matches/lookup on this page; the saved data is already persisted
      // by the backend and will also be merged into the app through its poll.
      state.status = null;
      state.rawHost = location.hostname || "";
      scheduleScan(0);
      if (res.changed === false || res.action === "unchanged") return;
      if (res.action === "created") showLoginSavedToast(res, username);
      else if (res.action === "updated") showLoginUpdatedToast(res);
      return;
    }
    const code = res.code;
    if (code === "locked") {
      showToast(
        "login-saved-locked",
        "warn",
        "登录成功，但 VaultBox 已锁定，账号信息未保存。解锁后可在 VaultBox 中手动添加，或重新登录尝试自动保存。",
        [
          { label: "打开 VaultBox", primary: true, onClick: openVaultBox },
          { label: "知道了", onClick: hideToast },
        ],
        { autoHideMs: 20000 },
      );
    } else if (code === "disabled") {
      const now = Date.now();
      if (now - state.lastLoginDisabledToastAt > 8000) {
        state.lastLoginDisabledToastAt = now;
        showToast("login-saved-disabled", "muted", "登录成功，但 VaultBox 的登录自动保存已关闭，本次未保存。", [], {
          autoHideMs: 7000,
        });
      }
    } else if (code === "app_not_running" || code === "not_installed" || code === "timeout") {
      showToast(
        "login-saved-app",
        "warn",
        code === "not_installed"
          ? "登录成功，但尚未注册 VaultBox 本机桥接，账号信息未保存。"
          : "登录成功，但 VaultBox 未运行或没有响应，账号信息未保存。请启动并解锁 VaultBox。",
        [],
        { autoHideMs: 15000 },
      );
    } else if (code === "ambiguous") {
      showToast(
        "login-saved-ambiguous",
        "warn",
        `登录成功，但${res.error || "该网站保存了多个账号，无法确定要更新哪一个"}；本次未自动保存。`,
        [],
        { autoHideMs: 12000 },
      );
    } else {
      showToast("login-saved-err", "err", `登录成功，但保存失败：${res.error || "未知错误"}`, [], {
        autoHideMs: 12000,
      });
    }
  }

  function checkInheritedPending() {
    void sendBg({ type: "vbx:login-fetch" }).then((res) => {
      const p = res && res.pending;
      if (!p || !p.id || !p.password) return;
      if (Date.now() - Number(p.submittedAt || 0) > LOGIN_TTL_MS) return;
      if (state.login) return;
      if (!sameSiteHost(p.host, location.hostname || "")) return;
      state.login = {
        ...p,
        inherited: true,
        receivedAt: Date.now(),
        form: null,
        pwField: null,
        baselineText: "",
        baselineHasFail: false,
        baselineHasSuccess: false,
        reported: false,
      };
      stopLoginTimer();
      state.loginTimer = setInterval(checkLoginPending, 300);
    });
  }

  // -------------------------------------------------------------------------
  // 事件监听
  // -------------------------------------------------------------------------
  function changeFormsNow() {
    return currentForms().changeForms;
  }

  function onSubmit(e) {
    const target = e.target;
    const { loginForms, changeForms } = currentForms();
    for (const cf of changeForms) {
      if (target === cf.container || (target && target.contains && target.contains(cf.newField))) {
        handleSubmitAttempt(cf, "submit");
        return;
      }
    }
    rememberUsernameFromTarget(target);
    for (const lf of loginForms) {
      if (target === lf.container || (target && target.contains && target.contains(lf.pwField))) {
        handleLoginSubmitAttempt(lf, "submit");
        return;
      }
    }
  }

  function isSubmitLikeClick(target, cf) {
    if (!target || !target.closest) return false;
    const btn = target.closest('button, input[type="submit"], input[type="button"], [role="button"]');
    if (!btn) return false;
    if (!cf.container.contains(btn)) return false;
    if (btn.tagName === "BUTTON") {
      const t = (btn.getAttribute("type") || "submit").toLowerCase();
      if (t === "submit") return true;
      if (t === "button" || t === "reset") {
        const label = `${btn.textContent || ""} ${btn.getAttribute("aria-label") || ""}`.trim().toLowerCase();
        return /保存|确认|修改|更新|提交|完成|确定|save|change|update|submit|confirm/.test(label);
      }
    }
    if (btn.tagName === "INPUT") {
      const t = (btn.getAttribute("type") || "").toLowerCase();
      if (t === "submit") return true;
      const v = `${btn.value || ""}`.toLowerCase();
      return /保存|确认|修改|更新|提交|完成|save|change|update|submit|confirm/.test(v);
    }
    const label = `${btn.textContent || ""} ${btn.getAttribute("aria-label") || ""}`.toLowerCase();
    return /保存|确认|修改|更新|提交|完成|save|change|update|submit|confirm/.test(label);
  }

  function onClick(e) {
    const { loginForms, changeForms } = currentForms();
    for (const cf of changeForms) {
      if (isSubmitLikeClick(e.target, cf)) {
        handleSubmitAttempt(cf, "click");
        return;
      }
    }
    for (const lf of loginForms) {
      if (isLoginSubmitClick(e.target, lf)) {
        handleLoginSubmitAttempt(lf, "click");
        return;
      }
    }
  }

  function onKeyDown(e) {
    if (e.key !== "Enter") return;
    const t = e.target;
    const { loginForms, changeForms } = currentForms();
    for (const cf of changeForms) {
      if (t === cf.oldField || t === cf.newField || t === cf.confirmField) {
        setTimeout(() => {
          const fresh = changeFormsNow();
          const cur = fresh.find((x) => x.oldField === cf.oldField && x.newField === cf.newField);
          if (cur) handleSubmitAttempt(cur, "keydown");
        }, 30);
        return;
      }
    }
    for (const lf of loginForms) {
      if (t === lf.pwField || (t instanceof HTMLInputElement && isTextLike(t) && lf.container.contains(t))) {
        setTimeout(() => {
          const fresh = currentForms().loginForms.find(
            (x) => x.pwField === lf.pwField || x.container === lf.container,
          );
          if (fresh) handleLoginSubmitAttempt(fresh, "keydown");
        }, 60);
        return;
      }
    }
  }

  function onUsernameChange(e) {
    const t = e.target;
    if (!(t instanceof HTMLInputElement)) return;
    if (!isTextLike(t)) return;
    const v = (t.value || "").trim();
    if (v && v.length <= 256) rememberUsername(v);
  }

  function onFocusIn(e) {
    const t = e.target;
    if (!(t instanceof HTMLInputElement)) return;
    if ((t.getAttribute("type") || "").toLowerCase() !== "password") return;
    if (!usableStatus()) {
      const now = Date.now();
      if (now - state.lastFocusLookupAt > 900) {
        state.lastFocusLookupAt = now;
        state.rawHost = location.hostname || "";
        state.status = null;
        void refreshStatus().then(() => scan({ noLookup: true }));
      }
    } else {
      scheduleScan(0);
    }
  }

  function scheduleScan(delay = 180) {
    if (state.scanTimer) clearTimeout(state.scanTimer);
    state.scanTimer = setTimeout(() => {
      state.scanTimer = null;
      scan();
    }, delay);
  }

  function start() {
    if (!document.documentElement) {
      document.addEventListener("DOMContentLoaded", start, { once: true });
      return;
    }
    if (state.started) return;
    state.started = true;

    // 上一页（整页跳转前）改密成功后留下的撤销通知
    try {
      chrome.runtime.sendMessage({ type: "vbx:take-notice" }, (res) => {
        if (chrome.runtime.lastError) return;
        const n = res && res.notice;
        if (n && n.changeId) showChangeToast(n.changeId, n.title || "账号");
      });
    } catch {
      /* ignore */
    }

    // 上一页登录提交后整页跳转：在有效期内确认是否已登录成功并自动保存/更新。
    checkInheritedPending();
    void sendBg({ type: "vbx:username-get" }).then((res) => {
      if (res && res.username && sameSiteHost(res.host, location.hostname || "")) {
        state.rememberedUsername = res.username;
      }
    });

    // 弹窗里的「填充」按钮：对当前页面第一个登录表单执行手动填充
    try {
      chrome.runtime.onMessage.addListener((msg, sender, sendResponse) => {
        if (!msg || msg.type !== "vbx:fill" || !msg.itemId) return;
        if (sender && sender.id && sender.id !== chrome.runtime.id) return;
        const groups = groupPasswordFields();
        const changeContainers = new Set(
          groups
            .map(classifyChangeGroup)
            .filter(Boolean)
            .map((c) => c.container),
        );
        const g = groups.find(
          (x) =>
            x.fields.length === 1 &&
            !changeContainers.has(x.container) &&
            !acTokens(x.fields[0]).includes("new-password"),
        );
        if (!g) {
          sendResponse({ ok: false, code: "no_login_form" });
          return;
        }
        const lf = { container: g.container, pwField: g.fields[0] };
        const userField = findUsernameField(g.container, g.fields[0]);
        pickAndFill(lf, userField, msg.itemId)
          .then(() => sendResponse({ ok: true }))
          .catch(() => sendResponse({ ok: false, code: "fill_failed" }));
        return true;
      });
    } catch {
      /* ignore */
    }

    document.addEventListener("submit", onSubmit, true);
    document.addEventListener("click", onClick, true);
    document.addEventListener("keydown", onKeyDown, true);
    document.addEventListener("focusin", onFocusIn, true);
    document.addEventListener("change", onUsernameChange, true);
    window.addEventListener("pagehide", () => {
      if (state.pending && !state.pending.sent) confirmPending("pagehide");
    });
    window.addEventListener("beforeunload", () => {
      if (state.pending && !state.pending.sent) confirmPending("beforeunload");
    });
    document.addEventListener("visibilitychange", () => {
      if (document.visibilityState === "hidden") {
        // 页面进入后台时丢弃缓存的密码，回到页面时重新向 VaultBox 查询
        state.status = null;
      } else {
        state.rawHost = location.hostname || "";
        scheduleScan(0);
      }
    });

    try {
      const mo = new MutationObserver(() => scheduleScan());
      mo.observe(document.documentElement, { childList: true, subtree: true });
    } catch {
      /* ignore */
    }

    // 兜底：密码框已存在但被样式隐藏、之后通过 class/style 显示时不会触发 childList 变化
    state.scanInterval = setInterval(() => {
      if (document.visibilityState !== "visible") return;
      try {
        if (document.querySelector('input[type="password"]')) scan();
      } catch {
        /* ignore */
      }
    }, 1000);

    scan();
  }

  start();
})();
