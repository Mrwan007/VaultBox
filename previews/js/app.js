/* VaultBox style preview — data + tiny renderer (no dependencies) */
(function () {
  "use strict";

  // ---------------------------------------------------------------------------
  // Icons (lucide-style strokes)
  // ---------------------------------------------------------------------------
  const P = {
    shield: '<path d="M12 3 4.5 6v5.2c0 4.6 3.2 8.3 7.5 9.8 4.3-1.5 7.5-5.2 7.5-9.8V6L12 3Z"/>',
    shieldCheck: '<path d="M12 3 4.5 6v5.2c0 4.6 3.2 8.3 7.5 9.8 4.3-1.5 7.5-5.2 7.5-9.8V6L12 3Z"/><path d="m8.8 11.8 2.2 2.2 4.2-4.4"/>',
    star: '<path d="m12 3.2 2.7 5.5 6 .9-4.35 4.25 1.03 6L12 17.05 6.62 19.85l1.03-6L3.3 9.6l6-.9L12 3.2Z"/>',
    trash: '<path d="M4 7h16"/><path d="M9.5 7V4.5h5V7"/><path d="M6.5 7l.8 12.5h9.4L17.5 7"/><path d="M10 11v5M14 11v5"/>',
    plus: '<path d="M12 5v14M5 12h14"/>',
    search: '<circle cx="11" cy="11" r="6.5"/><path d="m16 16 4.5 4.5"/>',
    settings: '<circle cx="12" cy="12" r="3"/><path d="M19.4 15a1.7 1.7 0 0 0 .34 1.87l.06.06-2.83 2.83-.06-.06a1.7 1.7 0 0 0-1.87-.34 1.7 1.7 0 0 0-1.03 1.55V21h-4v-.09A1.7 1.7 0 0 0 9 19.36a1.7 1.7 0 0 0-1.87.34l-.06.06-2.83-2.83.06-.06A1.7 1.7 0 0 0 4.64 15 1.7 1.7 0 0 0 3.09 14H3v-4h.09A1.7 1.7 0 0 0 4.64 9a1.7 1.7 0 0 0-.34-1.87l-.06-.06 2.83-2.83.06.06A1.7 1.7 0 0 0 9 4.64h.01A1.7 1.7 0 0 0 10 3.09V3h4v.09a1.7 1.7 0 0 0 1.03 1.55 1.7 1.7 0 0 0 1.87-.34l.06-.06 2.83 2.83-.06.06A1.7 1.7 0 0 0 19.36 9v.01A1.7 1.7 0 0 0 20.91 10H21v4h-.09a1.7 1.7 0 0 0-1.51 1Z"/>',
    lock: '<rect x="5" y="10.5" width="14" height="10" rx="2"/><path d="M8.5 10.5V8a3.5 3.5 0 0 1 7 0v2.5"/><circle cx="12" cy="15.5" r="1.2"/>',
    key: '<circle cx="8" cy="15" r="4"/><path d="m11 12 8.5-8.5M16.5 6.5l2.5 2.5M14 9l2 2"/>',
    checkCircle: '<circle cx="12" cy="12" r="9"/><path d="m8.3 12.3 2.5 2.5 4.9-5.2"/>',
    chevron: '<path d="m6 9.5 6 6 6-6"/>',
    copy: '<rect x="9" y="9" width="11" height="11" rx="2"/><path d="M5.5 15H5a1.5 1.5 0 0 1-1.5-1.5V5A1.5 1.5 0 0 1 5 3.5h8.5A1.5 1.5 0 0 1 15 5v.5"/>',
    pencil: '<path d="M4 20h4.2L19.5 8.7a2.1 2.1 0 0 0-3-3L5.2 17 4 20Z"/><path d="m14.8 7.4 2.8 2.8"/>',
    x: '<path d="M6 6l12 12M18 6 6 18"/>',
    alert: '<path d="M12 4 2.8 19.5h18.4L12 4Z"/><path d="M12 10v4.5M12 17.2v.3"/>',
    archive: '<rect x="3.5" y="4.5" width="17" height="5" rx="1.2"/><path d="M5 9.5v8.5a1.5 1.5 0 0 0 1.5 1.5h11a1.5 1.5 0 0 0 1.5-1.5V9.5"/><path d="M10 13.5h4"/>',
    folder: '<path d="M3.5 7.5A1.5 1.5 0 0 1 5 6h4l2 2.2h8a1.5 1.5 0 0 1 1.5 1.5v7.8A1.5 1.5 0 0 1 19 19H5a1.5 1.5 0 0 1-1.5-1.5v-10Z"/>',
    drive: '<rect x="3.5" y="5" width="17" height="6.5" rx="2"/><rect x="3.5" y="12.5" width="17" height="6.5" rx="2"/><path d="M7 8.2h.01M7 15.8h.01"/>',
    fileText: '<path d="M6.5 3.5h7l4.5 4.5v12.5h-11.5V3.5Z"/><path d="M13.5 3.5V8H18"/><path d="M9 12.5h6M9 16h6"/>',
    layoutGrid: '<rect x="4" y="4" width="7" height="7" rx="1.5"/><rect x="13" y="4" width="7" height="7" rx="1.5"/><rect x="4" y="13" width="7" height="7" rx="1.5"/><rect x="13" y="13" width="7" height="7" rx="1.5"/>',
    sun: '<circle cx="12" cy="12" r="4"/><path d="M12 2.5v2.2M12 19.3v2.2M4.5 4.5l1.6 1.6M17.9 17.9l1.6 1.6M2.5 12h2.2M19.3 12h2.2M4.5 19.5l1.6-1.6M17.9 6.1l1.6-1.6"/>',
    clock: '<circle cx="12" cy="12" r="8.5"/><path d="M12 7.5V12l3 2"/>',
    refresh: '<path d="M20 11a8 8 0 0 0-14.5-3.8L4 9"/><path d="M4 4v5h5"/><path d="M4 13a8 8 0 0 0 14.5 3.8L20 15"/><path d="M20 20v-5h-5"/>',
    check: '<path d="m5 12.5 4.5 4.5L19 7"/>',
    eye: '<path d="M2.8 12S6.2 5.8 12 5.8 21.2 12 21.2 12 17.8 18.2 12 18.2 2.8 12 2.8 12Z"/><circle cx="12" cy="12" r="2.8"/>',
    wand: '<path d="m4 20 11-11M14 4l.8 2.2L17 7l-2.2.8L14 10l-.8-2.2L11 7l2.2-.8L14 4ZM19.5 12l.5 1.5 1.5.5-1.5.5-.5 1.5-.5-1.5-1.5-.5 1.5-.5.5-1.5Z"/>',
    lockKeyhole: '<circle cx="12" cy="12" r="9"/><circle cx="12" cy="11" r="2.3"/><path d="M12 13.3V16"/>',
    monitor: '<rect x="3.5" y="4.5" width="17" height="11.5" rx="2"/><path d="M9 20h6M12 16v4"/>',
    rotate: '<path d="M4 10a8 8 0 1 1 2 6.5"/><path d="M4 5v5h5"/>',
  };

  function ic(name, cls, size) {
    const s = size || 18;
    return (
      '<svg class="' + (cls || "") + '" width="' + s + '" height="' + s + '" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">' +
      (P[name] || "") +
      "</svg>"
    );
  }

  // ---------------------------------------------------------------------------
  // Mock vault data
  // ---------------------------------------------------------------------------
  const CATS = {
    social: { name: "社交", emoji: "💬", color: "#3b82f6" },
    mail: { name: "邮箱", emoji: "✉️", color: "#d97706" },
    finance: { name: "金融", emoji: "🏦", color: "#0d9488" },
    game: { name: "游戏", emoji: "🎮", color: "#8b5cf6" },
    work: { name: "工作", emoji: "💼", color: "#4f46e5" },
    shop: { name: "购物", emoji: "🛍️", color: "#db2777" },
  };
  const TAG_COLORS = { 工作: "#5b6cf0", 游戏: "#8b5cf6", 重要: "#d97706", 国外: "#0d9488", 购物: "#db2777" };

  const ITEMS = [
    { title: "GitHub", mono: "G", user: "dev@example.com", host: "github.com", cat: "work", tags: ["工作", "重要"], fav: true, flags: [] },
    { title: "支付宝", mono: "支", user: "138 **** 5678", host: "alipay.com", cat: "finance", tags: ["重要"], fav: true, flags: [["danger", "弱密码"]], hot: true },
    { title: "Steam", mono: "S", user: "steam_user_2024", host: "store.steampowered.com", cat: "game", tags: ["游戏", "国外"], fav: false, flags: [["warn", "重复密码"]] },
    { title: "网易邮箱", mono: "邮", user: "name@163.com", host: "mail.163.com", cat: "mail", tags: ["重要"], fav: false, flags: [] },
    { title: "米哈游通行证", mono: "米", user: "miHoYo_Player", host: "account.mihoyo.com", cat: "game", tags: ["游戏"], fav: true, flags: [] },
    { title: "公司 VPN", mono: "V", user: "zhangsan@corp.cn", host: "vpn.corp.cn", cat: "work", tags: ["工作"], fav: false, flags: [["warn", "重复密码"]] },
    { title: "京东", mono: "京", user: "138 **** 5678", host: "jd.com", cat: "shop", tags: ["购物"], fav: false, flags: [] },
    { title: "微博", mono: "微", user: "weibo_2026", host: "weibo.com", cat: "social", tags: [], fav: false, flags: [["warn", "180+ 天未换"]] },
  ];

  function brandSVG(style) {
    if (style === "paper") {
      return (
        '<svg viewBox="0 0 40 40" aria-hidden="true">' +
        '<rect x="2" y="2" width="36" height="36" rx="6" fill="#c8401f"/>' +
        '<rect x="4.4" y="4.4" width="31.2" height="31.2" rx="4" fill="none" stroke="#fbf3e4" stroke-opacity=".55" stroke-width=".9"/>' +
        '<text x="20" y="27.6" text-anchor="middle" font-family="Palatino Linotype, Georgia, SimSun, serif" font-size="23" font-weight="700" fill="#fbf3e4">V</text>' +
        "</svg>"
      );
    }
    const theme = {
      gold: { tile: '<rect x="1.6" y="1.6" width="36.8" height="36.8" rx="8" fill="#131118" stroke="#c9a45f" stroke-opacity=".65"/>', g: "#e6c98f" },
      glass: {
        tile:
          '<defs><linearGradient id="vbGlassGrad" x1="0" y1="0" x2="1" y2="1"><stop offset="0" stop-color="#6366f1"/><stop offset="1" stop-color="#a855f7"/></linearGradient></defs>' +
          '<rect x="1.6" y="1.6" width="36.8" height="36.8" rx="12" fill="url(#vbGlassGrad)"/>',
        g: "#ffffff",
      },
      heritage: { tile: '<rect x="1.6" y="1.6" width="36.8" height="36.8" rx="4" fill="#17362b" stroke="#c9a45c" stroke-opacity=".85"/>', g: "#e3c586" },
    };
    const t = theme[style] || theme.gold;
    return (
      '<svg viewBox="0 0 40 40" aria-hidden="true">' +
      t.tile +
      '<path d="M20 9.2 29.2 12.8v6.6c0 5.2-3.8 9.3-9.2 11.4-5.4-2.1-9.2-6.2-9.2-11.4v-6.6L20 9.2Z" fill="none" stroke="' + t.g + '" stroke-width="1.6" stroke-linejoin="round"/>' +
      '<circle cx="20" cy="18.2" r="2.5" fill="none" stroke="' + t.g + '" stroke-width="1.6"/>' +
      '<path d="M20 20.7v3.5" stroke="' + t.g + '" stroke-width="1.9" stroke-linecap="round"/>' +
      "</svg>"
    );
  }

  // ---------------------------------------------------------------------------
  // Pieces
  // ---------------------------------------------------------------------------
  function sideNavItems() {
    return [
      { ico: "shield", label: "全部账号", count: 8, active: true },
      { ico: "star", label: "收藏夹", count: 3 },
      { ico: "shieldCheck", label: "安全中心", count: 3, warn: true },
      { ico: "trash", label: "回收站", count: 1 },
    ];
  }

  function renderSidebar() {
    const main = sideNavItems()
      .map(
        (n) =>
          '<button class="nav-item' + (n.active ? " active" : "") + '">' +
          '<span class="nav-ico">' + ic(n.ico, "", 15) + "</span>" +
          '<span class="nav-text">' + n.label + "</span>" +
          '<span class="nav-count' + (n.warn ? " warn" : "") + '">' + n.count + "</span>" +
          "</button>"
      )
      .join("");
    const cats = Object.entries(CATS)
      .map(([id, c], i) => {
        const counts = [1, 1, 1, 2, 2, 1];
        return (
          '<button class="nav-item">' +
          '<span class="nav-ico" style="font-size:14px">' + c.emoji + "</span>" +
          '<span class="nav-text">' + c.name + "</span>" +
          '<span class="nav-count">' + counts[i] + "</span></button>"
        );
      })
      .join("");
    const tagCounts = { 工作: 2, 游戏: 2, 重要: 3, 国外: 1 };
    const tags = Object.entries(tagCounts)
      .map(
        ([t, n]) =>
          '<button class="nav-item"><span class="dot" style="background:' + TAG_COLORS[t] + '"></span>' +
          '<span class="nav-text">' + t + '</span><span class="nav-count">' + n + "</span></button>"
      )
      .join("");
    return (
      '<aside class="sidebar">' +
      '<div class="brand"><div class="brand-mark">' + brandSVG(state.style) + "</div>" +
      '<div><div class="brand-name">VaultBox</div><div class="brand-vault">我的保险库</div></div></div>' +
      '<div class="side-scroll">' +
      '<nav class="nav">' + main + "</nav>" +
      '<div class="side-section"><div class="side-label"><span>分类</span><button class="side-add">' + ic("plus", "", 13) + "</button></div>" + cats + "</div>" +
      '<div class="side-section"><div class="side-label"><span>标签</span></div>' + tags + "</div>" +
      "</div>" +
      '<div class="side-foot">' +
      '<button class="backup-pill"><span class="ico">' + ic("shieldCheck", "", 15) + "</span>" +
      '<span class="grow"><span class="t">备份状态正常</span><span class="s">上次备份 12 分钟前 · 1 个目标</span></span></button>' +
      '<div class="side-actions"><button class="btn sm">' + ic("settings") + "设置</button><button class=\"btn sm\">" + ic("lock") + "锁定</button></div>" +
      "</div></aside>"
    );
  }

  function renderTopbar() {
    return (
      '<header class="topbar">' +
      '<div class="search">' + ic("search") +
      '<input readonly placeholder="搜索标题、用户名、网址、标签、备注或拼音（如 zhifubao、zfb）" /></div>' +
      '<button class="save-state">' + ic("checkCircle") + "已保存 14:32</button>" +
      '<div class="spacer"></div>' +
      '<span class="sort">最近修改' + ic("chevron") + "</span>" +
      '<button class="btn primary">' + ic("plus") + "新建账号</button>" +
      "</header>"
    );
  }

  function renderList() {
    const rows = ITEMS.map((it) => {
      const c = CATS[it.cat];
      const flags = it.flags
        .map(([tone, label]) => '<span class="chip ' + tone + '">' + label + "</span>")
        .join("");
      const tags = it.tags
        .map((t) => '<span class="chip tag" style="color:' + TAG_COLORS[t] + '">#' + t + "</span>")
        .join("");
      return (
        '<div class="item-row' + (it.hot ? " show-actions" : "") + '">' +
        '<span class="avatar" style="--c:' + c.color + '"><span class="av-emoji">' + c.emoji + '</span><span class="av-mono">' + it.mono + "</span></span>" +
        '<div class="item-main">' +
        '<div class="item-title-line">' + (it.fav ? '<span class="item-star">' + ic("star") + "</span>" : "") +
        '<span class="item-title">' + it.title + "</span></div>" +
        '<div class="item-sub"><span class="username">' + it.user + '</span><span class="sep">·</span><span class="username">' + it.host + "</span></div>" +
        "</div>" +
        '<div class="item-meta">' + flags + tags + '<span class="chip cat" style="color:' + c.color + '">' + c.name + "</span></div>" +
        '<div class="item-actions">' +
        '<button class="icon-btn' + (it.fav ? " star-on" : "") + '">' + ic("star") + "</button>" +
        '<button class="icon-btn">' + ic("copy") + "</button>" +
        '<button class="icon-btn">' + ic("key") + "</button>" +
        '<button class="icon-btn">' + ic("pencil") + "</button>" +
        "</div></div>"
      );
    }).join("");
    return (
      '<div class="list-head"><div><h2>全部账号 <span class="count">8</span></h2>' +
      '<div class="sub">共 8 个账号 · 收藏 3 个 · 安全中心待处理 3 个</div></div></div>' +
      '<div class="item-list">' + rows + "</div>" +
      '<div class="list-foot">小提示：Ctrl+N 新建账号，Ctrl+F 搜索，Ctrl+S 立即保存；悬停条目可快速复制用户名或密码，复制后剪贴板会在 30 秒后自动清除。</div>'
    );
  }

  function renderSecurity() {
    const cards = [
      { tone: "danger", num: 1, label: "弱密码", hint: "密码强度为「很弱」或「弱」" },
      { tone: "warn", num: 2, label: "重复使用的密码", hint: "2 组 · 涉及 2 个账号" },
      { tone: "warn", num: 1, label: "长期未更换", hint: "密码超过 180 天未修改" },
      { tone: "ok", num: 0, label: "已过期", hint: "「会员/租赁到期日」等日期已过" },
    ]
      .map(
        (c) =>
          '<button class="stat-card ' + c.tone + '"><span class="num">' + c.num + '</span><span class="lbl">' + c.label + '</span><span class="hint">' + c.hint + "</span></button>"
      )
      .join("");

    const group = (title, tag, rows) =>
      '<div class="audit-group"><div class="audit-head"><b>' + title + "</b><span>" + rows.length + ' 个账号</span><span class="tag">' + tag + "</span></div>" +
      rows
        .map(
          (r) =>
            '<div class="audit-row"><span class="ico">' + r.emoji + "</span><b>" + r.title + '</b><span class="user">' + r.user + '</span><span class="reason' + (r.danger ? " danger" : "") + '">' + r.reason + "</span></div>"
        )
        .join("") +
      "</div>";

    return (
      '<div class="list-head"><div><h2><span class="h2-ico">' + ic("shieldCheck") + '</span>安全中心 <span class="count">8 个账号</span></h2>' +
      '<div class="sub">全部检测在本机完成，不会上传任何密码或账号信息。点击卡片可筛选对应问题，点击条目可直接编辑。</div></div></div>' +
      '<div class="stat-grid">' + cards + "</div>" +
      group("弱密码", "弱密码", [{ emoji: "🏦", title: "支付宝", user: "138 **** 5678", reason: "强度：弱", danger: true }]) +
      group("重复使用的密码", "重复密码", [
        { emoji: "🎮", title: "Steam", user: "steam_user_2024", reason: "与「公司 VPN」共用密码" },
        { emoji: "💼", title: "公司 VPN", user: "zhangsan@corp.cn", reason: "与「Steam」共用密码" },
      ]) +
      group("长期未更换", "超过 180 天", [{ emoji: "💬", title: "微博", user: "weibo_2026", reason: "最后修改于 2026-04-02" }])
    );
  }

  function mockSelect(text) {
    return '<span class="input mock-select"><span>' + text + "</span>" + ic("chevron") + "</span>";
  }

  function renderEditor() {
    return (
      '<div class="overlay"><div class="modal wide" role="dialog" aria-label="编辑账号">' +
      '<div class="modal-head"><div class="grow"><div class="modal-title">编辑账号</div>' +
      '<div class="modal-sub">创建于 2025-11-08 · 最近修改 2026-12-26</div></div>' +
      '<button class="modal-close">' + ic("x") + "</button></div>" +
      '<div class="modal-body"><div class="editor-grid">' +
      '<div class="field span-2"><label>标题<span class="req">*</span></label><input class="input" value="GitHub" readonly /></div>' +
      '<div class="field"><label>用户名 / 账号 / 邮箱</label><div class="input-row"><input class="input" value="dev@example.com" readonly /><button class="btn icon">' + ic("copy") + "</button></div></div>" +
      '<div class="field"><label>密码</label><div class="input-row"><input class="input mono" type="password" value="Vb!2026-strong-pass" readonly /><button class="btn icon">' + ic("eye") + "</button></div>" +
      '<div class="strength"><div class="strength-bars"><span class="on"></span><span class="on"></span><span class="on"></span><span class="on"></span></div><span class="strength-text">强度：很强</span></div></div>' +
      '<div class="field"><label>网址</label><input class="input" value="https://github.com" readonly /></div>' +
      '<div class="field"><label>分类</label>' + mockSelect("💼　工作") + '<div class="hint">字段模板：工作账号（2 个字段）</div></div>' +
      '<div class="field span-2"><label>标签</label><div class="tags-editor">' +
      '<span class="tag-pill" style="color:#5b6cf0;border-color:#5b6cf055;background:#5b6cf018">工作</span>' +
      '<span class="tag-pill" style="color:#d97706;border-color:#d9770655;background:#d9770618">重要</span>' +
      '<span class="ghost-input">继续添加标签…</span></div>' +
      '<div class="field-hint-row"><span class="hint">已有标签：</span><span class="tag-pill sm" style="color:#8b5cf6;border-color:#8b5cf644">+ 游戏</span><span class="tag-pill sm" style="color:#0d9488;border-color:#0d948844">+ 国外</span></div></div>' +
      '<div class="field span-2"><label>备注</label><textarea class="input textarea" rows="2" readonly>公司代码仓库与 CI 使用同一个账号，已开启两步验证。恢复代码保存在离线纸质备份中。</textarea></div>' +
      '<div class="section-title span-2"><span>自定义字段</span><span class="muted">模板：工作账号</span><span class="grow"></span><button class="btn sm">' + ic("plus") + "同步模板字段（+1）</button></div>" +
      '<div class="custom-field-row span-2"><div class="cf-label">两步验证方式</div>' + mockSelect("身份验证器 App") + "</div>" +
      '<div class="custom-field-row span-2"><div class="cf-label">备用邮箱</div><input class="input" value="dev.backup@example.com" readonly /></div>' +
      '<div class="fav-row span-2"><span class="fav-check">' + ic("check") + '</span>收藏此账号（显示在收藏夹与列表星标）</div>' +
      "</div></div>" +
      '<div class="modal-foot"><button class="btn danger left">' + ic("trash") + '移到回收站</button><button class="btn">取消</button><button class="btn primary">保存</button></div>' +
      "</div></div>"
    );
  }

  function renderBackup() {
    const nav = [
      { ico: "lock", label: "安全" },
      { ico: "sun", label: "外观" },
      { ico: "layoutGrid", label: "分类与模板" },
      { ico: "archive", label: "备份与恢复", active: true },
      { ico: "fileText", label: "导入导出" },
    ]
      .map((n) => '<button class="' + (n.active ? "active" : "") + '">' + ic(n.ico) + "<span>" + n.label + "</span></button>")
      .join("");

    const row = (fname, time, count, size) =>
      '<tr><td class="fname">' + fname + '</td><td>' + time + '</td><td>' + count + '</td><td>' + size + '</td><td class="acts"><span>校验</span><span>恢复</span></td></tr>';

    return (
      '<div class="overlay"><div class="modal settings-modal" role="dialog" aria-label="设置">' +
      '<div class="modal-head"><div class="grow"><div class="modal-title">' + ic("settings", "title-ico") + "设置</div></div>" +
      '<button class="modal-close">' + ic("x") + "</button></div>" +
      '<div class="settings-layout">' +
      '<nav class="settings-nav">' + nav + '<div class="grow"></div><div class="nav-note">VaultBox 完全离线运行，所有设置与数据只保存在本机。</div></nav>' +
      '<div class="settings-content">' +
      '<div><h3>' + ic("archive") + '备份与恢复</h3><div class="lead">备份是自包含的加密 <code>.vaultbox</code> 文件，写入本地磁盘或可移动磁盘。VaultBox 不进行任何网络传输；建议至少保留两份位于不同磁盘的备份。</div></div>' +
      '<div class="set-card"><h4>备份文件夹（2）<span class="spacer"></span><button class="btn sm">' + ic("plus") + "添加文件夹</button></h4>" +
      '<div class="backup-target"><span class="ico">' + ic("folder") + '</span><div class="grow"><div class="t">文档备份 <span class="chip ok">启用</span></div><div class="p">C:\\Users\\me\\Documents\\VaultBoxBackups</div></div><button class="btn sm">立即备份</button></div>' +
      '<div class="backup-target"><span class="ico">' + ic("drive") + '</span><div class="grow"><div class="t">U 盘备份 <span class="chip ok">启用</span></div><div class="p">E:\\VaultBox-Backup</div></div><button class="btn sm">立即备份</button></div>' +
      "</div>" +
      '<div class="set-card"><h4>自动备份策略</h4>' +
      '<div class="set-row"><div><div class="t">启用自动备份</div><div class="s">关闭后仍可手动点击「立即备份」。自动备份仅在保险库解锁期间运行。</div></div><span class="toggle"></span></div>' +
      '<div class="set-row"><div><div class="t">数据变更后自动备份</div><div class="s">新增 / 修改 / 删除账号后约 4 秒，自动向所有启用的目标写入一份新备份。</div></div><span class="toggle"></span></div>' +
      '<div class="set-row"><div><div class="t">定时备份间隔</div><div class="s">距上次成功备份超过该间隔时自动补备一次。</div></div><span class="value">每 24 小时' + ic("chevron") + "</span></div>" +
      "</div>" +
      '<div class="set-card"><h4>备份历史与恢复<span class="spacer"></span><button class="btn sm">' + ic("refresh") + "刷新列表</button></h4>" +
      '<table class="backup-table"><thead><tr><th>文件名</th><th>创建时间</th><th>账号数</th><th>大小</th><th style="text-align:right">操作</th></tr></thead><tbody>' +
      row("VaultBox_我的保险库_2026-12-26_1432.vaultbox", "今天 14:32", "8", "1.8 MB") +
      row("VaultBox_我的保险库_2026-12-25_2210.vaultbox", "昨天 22:10", "8", "1.8 MB") +
      row("VaultBox_我的保险库_2026-12-24_0915.vaultbox", "12-24 09:15", "7", "1.6 MB") +
      "</tbody></table></div>" +
      "</div></div></div></div>"
    );
  }

  function renderAuth() {
    return (
      '<div class="auth"><div class="auth-card">' +
      '<div class="auth-brand"><div class="auth-mark">' + brandSVG(state.style) + "</div>" +
      '<div class="auth-word">VaultBox</div>' +
      '<div class="auth-tagline">' + ic("shieldCheck") + "纯本地 · 离线运行 · 不联网</div></div>" +
      '<div class="auth-title">解锁保险库</div>' +
      '<div class="auth-sub">输入主密码以解密本机上的保险库文件。主密码只在本机内存中用于 Argon2id 密钥派生，不会被保存。</div>' +
      '<div class="auth-form">' +
      '<div class="mode-switch"><button class="mode-pill active">' + ic("lockKeyhole") + '主密码</button><button class="mode-pill">' + ic("key") + "恢复密钥</button></div>" +
      '<input class="input" type="password" value="" placeholder="主密码" readonly />' +
      '<button class="btn primary lg block">解锁</button>' +
      "</div>" +
      '<div class="auth-foot">' +
      '<button class="auth-link">' + ic("key") + "忘记主密码？用恢复密钥解锁</button>" +
      '<button class="auth-link muted">' + ic("archive") + "从备份文件恢复保险库…</button>" +
      '<div class="auth-path">保险库文件：C:\\Users\\me\\AppData\\Roaming\\com.vaultbox.app\\vault.vbx</div>' +
      "</div></div></div>"
    );
  }

  // ---------------------------------------------------------------------------
  // Shell per screen
  // ---------------------------------------------------------------------------
  function appShell(content) {
    return (
      '<div class="app">' + renderSidebar() +
      '<main class="main">' + renderTopbar() + '<div class="content">' + content + "</div></main>" +
      "</div>"
    );
  }

  function renderStage() {
    const s = state.screen;
    if (s === "unlock") return renderAuth();
    if (s === "security") return appShell(renderSecurity());
    if (s === "editor") return appShell(renderList()) + renderEditor();
    if (s === "backup") return appShell(renderList()) + renderBackup();
    return appShell(renderList());
  }

  // ---------------------------------------------------------------------------
  // Switcher + state
  // ---------------------------------------------------------------------------
  const STYLES = [
    { id: "gold", key: "1", name: "曜夜鎏金", tip: "暗色 · 黑金静奢", swatch: "linear-gradient(135deg,#14131a 45%,#d8b878 46%)" },
    { id: "paper", key: "2", name: "晨雾纸白", tip: "浅色 · 纸张与朱砂印章", swatch: "linear-gradient(135deg,#f4f0e8 55%,#c8401f 56%)" },
    { id: "glass", key: "3", name: "极光玻璃", tip: "浅色 · 毛玻璃与靛紫极光", swatch: "linear-gradient(135deg,#c7d2fe,#a78bfa 55%,#67e8f9)" },
    { id: "heritage", key: "4", name: "墨绿账簿", tip: "墨绿 + 羊皮纸 + 黄铜", swatch: "linear-gradient(135deg,#143026 55%,#d9b46a 56%)" },
  ];
  const SCREENS = [
    { id: "unlock", name: "解锁界面" },
    { id: "vault", name: "账号列表" },
    { id: "editor", name: "编辑条目" },
    { id: "security", name: "安全中心" },
    { id: "backup", name: "备份设置" },
  ];

  const params = new URLSearchParams(location.search);
  const state = {
    style: STYLES.some((s) => s.id === params.get("style")) ? params.get("style") : "gold",
    screen: SCREENS.some((s) => s.id === params.get("screen")) ? params.get("screen") : "vault",
  };

  if (params.get("clean") === "1") document.body.classList.add("clean");

  function buildTabs() {
    document.getElementById("styleTabs").innerHTML = STYLES.map(
      (s) =>
        '<button class="chrome-pill" data-style="' + s.id + '" title="' + s.tip + '"><span class="swatch" style="background:' + s.swatch + '"></span>' +
        '<span class="key">' + s.key + "</span>" + s.name + "</button>"
    ).join("");
    document.getElementById("screenTabs").innerHTML = SCREENS.map(
      (s, i) => '<button class="chrome-pill plain" data-screen="' + s.id + '">' + s.name + "</button>"
    ).join("");
  }

  function paint() {
    state.style = STYLES.some((s) => s.id === state.style) ? state.style : "gold";
    state.screen = SCREENS.some((s) => s.id === state.screen) ? state.screen : "vault";
    document.documentElement.dataset.style = state.style;
    document.documentElement.dataset.screen = state.screen;
    document.querySelectorAll("#styleTabs .chrome-pill").forEach((b) => {
      const on = b.dataset.style === state.style;
      b.classList.toggle("active", on);
      b.setAttribute("aria-selected", on ? "true" : "false");
    });
    document.querySelectorAll("#screenTabs .chrome-pill").forEach((b) => {
      const on = b.dataset.screen === state.screen;
      b.classList.toggle("active", on);
      b.setAttribute("aria-selected", on ? "true" : "false");
    });
    const stage = document.getElementById("stage");
    stage.innerHTML = renderStage();
    stage.scrollTop = 0;
    try {
      const q = new URLSearchParams(location.search);
      q.set("style", state.style);
      q.set("screen", state.screen);
      history.replaceState(null, "", location.pathname + "?" + q.toString());
    } catch (_) {}
  }

  function setState(patch) {
    Object.assign(state, patch);
    paint();
  }

  buildTabs();
  paint();

  document.getElementById("chrome").addEventListener("click", (e) => {
    const b = e.target.closest(".chrome-pill");
    if (!b) return;
    if (b.dataset.style) {
      // switching style returns to the same screen; keep unlock/vault/others
      setState({ style: b.dataset.style });
    } else if (b.dataset.screen) {
      setState({ screen: b.dataset.screen });
    }
  });

  document.getElementById("stage").addEventListener("click", (e) => {
    const mode = e.target.closest(".mode-pill");
    if (mode) {
      mode.parentElement.querySelectorAll(".mode-pill").forEach((m) => m.classList.remove("active"));
      mode.classList.add("active");
      return;
    }
    const nav = e.target.closest(".settings-nav button");
    if (nav) {
      nav.parentElement.querySelectorAll("button").forEach((m) => m.classList.remove("active"));
      nav.classList.add("active");
    }
  });

  window.addEventListener("keydown", (e) => {
    if (e.altKey || e.ctrlKey || e.metaKey) return;
    const si = SCREENS.findIndex((s) => s.id === state.screen);
    const st = STYLES.findIndex((s) => s.id === state.style);
    if (e.key === "ArrowRight") setState({ screen: SCREENS[(si + 1) % SCREENS.length].id });
    else if (e.key === "ArrowLeft") setState({ screen: SCREENS[(si - 1 + SCREENS.length) % SCREENS.length].id });
    else if (e.key === "ArrowDown") setState({ style: STYLES[(st + 1) % STYLES.length].id });
    else if (e.key === "ArrowUp") setState({ style: STYLES[(st - 1 + STYLES.length) % STYLES.length].id });
    else if (e.key >= "1" && e.key <= "4") setState({ style: STYLES[Number(e.key) - 1].id });
    else return;
    e.preventDefault();
  });
})();
