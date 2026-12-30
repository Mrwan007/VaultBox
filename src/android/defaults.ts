// First-run vault data for the Android app. Mirrors server/defaults.mjs and
// src-tauri/src/defaults.rs so a vault created on the phone has the same
// categories, field templates and default settings as the desktop app.

import type { Category, Template, TemplateField, VaultData } from "../types";

const APP_VERSION = "0.1.0";

function field(
  id: string,
  label: string,
  type: TemplateField["type"],
  sensitive = false,
  options?: string[],
): TemplateField {
  const out: TemplateField = { id, label, type, sensitive };
  if (options && options.length) out.options = options;
  return out;
}

function template(id: string, name: string, fields: TemplateField[]): Template {
  return { id, name, fields, builtin: true };
}

function category(
  id: string,
  name: string,
  icon: string,
  color: string,
  templateId: string,
  order: number,
): Category {
  return { id, name, icon, color, templateId, builtin: true, order };
}

export function templates(): Template[] {
  return [
    template("tpl-games", "游戏账号", [
      field("f-game-name", "游戏名称", "text"),
      field("f-platform", "平台/渠道", "select", false, [
        "Steam", "Epic", "PSN", "Xbox", "Switch", "官服", "B 服", "渠道服", "手机号", "邮箱", "其他",
      ]),
      field("f-server", "区服/服务器", "text"),
      field("f-role", "角色名/昵称", "text"),
      field("f-uid", "UID/游戏内ID", "text"),
      field("f-second-pwd", "二级密码/安全码", "password", true),
      field("f-bind-phone", "绑定手机", "text"),
      field("f-bind-email", "绑定邮箱", "text"),
      field("f-sec-question", "密保问题", "text"),
      field("f-sec-answer", "密保答案", "password", true),
      field("f-totp", "二次验证密钥(TOTP)", "password", true),
      field("f-recovery-codes", "恢复码/备用码", "textarea", true),
      field("f-realname", "实名状态", "select", false, ["未实名", "已实名", "未成年限制"]),
      field("f-acquire", "获取方式", "select", false, ["自建", "购买", "租赁", "赠送", "继承"]),
      field("f-acquire-date", "购买/租赁日期", "date"),
      field("f-expire", "会员/租赁到期日", "date"),
      field("f-value", "估值/投入金额", "number"),
      field("f-ban-record", "封禁/申诉记录", "textarea"),
    ]),
    template("tpl-email", "邮箱账号", [
      field("f-email-phone", "绑定手机", "text"),
      field("f-email-backup", "备用邮箱", "text"),
      field("f-email-recovery", "恢复码", "textarea", true),
    ]),
    template("tpl-social", "社交账号", [
      field("f-social-phone", "绑定手机", "text"),
      field("f-social-email", "绑定邮箱", "text"),
      field("f-social-nick", "昵称", "text"),
    ]),
    template("tpl-finance", "金融支付", [
      field("f-fin-org", "开户行/机构", "text"),
      field("f-fin-card", "卡号", "text", true),
      field("f-fin-phone", "绑定手机", "text"),
      field("f-fin-paypwd", "支付密码", "password", true),
      field("f-fin-holder", "预留姓名", "text"),
    ]),
    template("tpl-work", "工作/企业", [
      field("f-work-dept", "部门", "text"),
      field("f-work-no", "工号", "text"),
      field("f-work-email", "工作邮箱", "text"),
      field("f-work-admin", "管理员", "text"),
    ]),
    template("tpl-dev", "开发/服务器", [
      field("f-dev-host", "主机地址", "text"),
      field("f-dev-port", "端口", "text"),
      field("f-dev-user", "登录用户", "text"),
      field("f-dev-token", "密钥/令牌", "password", true),
      field("f-dev-purpose", "用途说明", "textarea"),
    ]),
    template("tpl-software", "软件授权", [
      field("f-soft-type", "授权类型", "select", false, ["个人版", "专业版", "团队版", "终身版", "订阅制"]),
      field("f-soft-expire", "到期日", "date"),
      field("f-soft-machine", "机器码", "text"),
      field("f-soft-order", "订单号", "text"),
    ]),
    template("tpl-shopping", "网站/购物", [
      field("f-shop-phone", "绑定手机", "text"),
      field("f-shop-email", "绑定邮箱", "text"),
      field("f-shop-address", "收货地址", "textarea"),
      field("f-shop-level", "会员等级", "text"),
    ]),
    template("tpl-wifi", "Wi-Fi", [
      field("f-wifi-ssid", "SSID", "text"),
      field("f-wifi-enc", "加密方式", "select", false, ["WPA2", "WPA3", "WPA/WPA2", "WEP", "无"]),
      field("f-wifi-router", "管理地址", "text"),
    ]),
    template("tpl-docs", "证件/文档", [
      field("f-doc-type", "证件类型", "select", false, ["身份证", "护照", "驾驶证", "银行卡", "其他"]),
      field("f-doc-no", "证件号码", "text", true),
      field("f-doc-org", "签发机构", "text"),
      field("f-doc-expire", "有效期至", "date"),
    ]),
    template("tpl-notes", "安全笔记", []),
  ];
}

export function categories(): Category[] {
  return [
    category("cat-games", "游戏", "🎮", "#22d3ee", "tpl-games", 0),
    category("cat-email", "邮箱", "✉️", "#60a5fa", "tpl-email", 1),
    category("cat-social", "社交", "💬", "#a78bfa", "tpl-social", 2),
    category("cat-finance", "金融支付", "💳", "#f59e0b", "tpl-finance", 3),
    category("cat-work", "工作/企业", "💼", "#34d399", "tpl-work", 4),
    category("cat-dev", "开发/服务器", "🖥️", "#38bdf8", "tpl-dev", 5),
    category("cat-software", "软件授权", "🔑", "#fb7185", "tpl-software", 6),
    category("cat-shopping", "网站/购物", "🛒", "#f472b6", "tpl-shopping", 7),
    category("cat-wifi", "Wi-Fi", "📶", "#2dd4bf", "tpl-wifi", 8),
    category("cat-docs", "证件/文档", "🪪", "#94a3b8", "tpl-docs", 9),
    category("cat-notes", "安全笔记", "📝", "#c084fc", "tpl-notes", 10),
  ];
}

export function emptyVaultData(vaultName: string, now: string): VaultData {
  return {
    schemaVersion: 1,
    vaultName,
    items: [],
    categories: categories(),
    templates: templates(),
    tags: [],
    settings: {
      autoLockMinutes: 15,
      clipboardClearSeconds: 20,
      autofillEnabled: true,
      loginSaveEnabled: true,
      desktopAutofillEnabled: true,
      desktopHotkey: "Ctrl+Alt+F",
      backgroundUnlockMinutes: 5,
      closeToTray: true,
      theme: "gold",
      autoBackup: true,
      backupOnChange: true,
      backupIntervalHours: 24,
      backupRetention: 10,
      backupTargets: [],
      lastBackupAt: null,
    },
    meta: {
      createdAt: now,
      updatedAt: now,
      appVersion: APP_VERSION,
    },
  };
}
