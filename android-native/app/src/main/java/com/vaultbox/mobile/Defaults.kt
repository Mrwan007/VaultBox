package com.vaultbox.mobile

import org.json.JSONArray
import org.json.JSONObject

/**
 * First-run vault data. Mirrors server/defaults.mjs, src-tauri/src/defaults.rs
 * and src/android/defaults.ts so a vault created on the phone has the same
 * categories, field templates and default settings as the desktop app.
 */
object Defaults {
    private fun field(id: String, label: String, type: String, sensitive: Boolean = false, options: List<String>? = null): JSONObject {
        val o = JSONObject().put("id", id).put("label", label).put("type", type).put("sensitive", sensitive)
        if (options != null && options.isNotEmpty()) o.put("options", JSONArray(options))
        return o
    }

    private fun template(id: String, name: String, fields: List<JSONObject>): JSONObject =
        JSONObject().put("id", id).put("name", name).put("fields", JSONArray(fields)).put("builtin", true)

    private fun category(id: String, name: String, icon: String, color: String, templateId: String, order: Int): JSONObject =
        JSONObject().put("id", id).put("name", name).put("icon", icon).put("color", color)
            .put("templateId", templateId).put("builtin", true).put("order", order)

    fun templates(): List<JSONObject> = listOf(
        template("tpl-games", "游戏账号", listOf(
            field("f-game-name", "游戏名称", "text"),
            field("f-platform", "平台/渠道", "select", false, listOf("Steam", "Epic", "PSN", "Xbox", "Switch", "官服", "B 服", "渠道服", "手机号", "邮箱", "其他")),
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
            field("f-realname", "实名状态", "select", false, listOf("未实名", "已实名", "未成年限制")),
            field("f-acquire", "获取方式", "select", false, listOf("自建", "购买", "租赁", "赠送", "继承")),
            field("f-acquire-date", "购买/租赁日期", "date"),
            field("f-expire", "会员/租赁到期日", "date"),
            field("f-value", "估值/投入金额", "number"),
            field("f-ban-record", "封禁/申诉记录", "textarea"),
        )),
        template("tpl-email", "邮箱账号", listOf(
            field("f-email-phone", "绑定手机", "text"),
            field("f-email-backup", "备用邮箱", "text"),
            field("f-email-recovery", "恢复码", "textarea", true),
        )),
        template("tpl-social", "社交账号", listOf(
            field("f-social-phone", "绑定手机", "text"),
            field("f-social-email", "绑定邮箱", "text"),
            field("f-social-nick", "昵称", "text"),
        )),
        template("tpl-finance", "金融支付", listOf(
            field("f-fin-org", "开户行/机构", "text"),
            field("f-fin-card", "卡号", "text", true),
            field("f-fin-phone", "绑定手机", "text"),
            field("f-fin-paypwd", "支付密码", "password", true),
            field("f-fin-holder", "预留姓名", "text"),
        )),
        template("tpl-work", "工作/企业", listOf(
            field("f-work-dept", "部门", "text"),
            field("f-work-no", "工号", "text"),
            field("f-work-email", "工作邮箱", "text"),
            field("f-work-admin", "管理员", "text"),
        )),
        template("tpl-dev", "开发/服务器", listOf(
            field("f-dev-host", "主机地址", "text"),
            field("f-dev-port", "端口", "text"),
            field("f-dev-user", "登录用户", "text"),
            field("f-dev-token", "密钥/令牌", "password", true),
            field("f-dev-purpose", "用途说明", "textarea"),
        )),
        template("tpl-software", "软件授权", listOf(
            field("f-soft-type", "授权类型", "select", false, listOf("个人版", "专业版", "团队版", "终身版", "订阅制")),
            field("f-soft-expire", "到期日", "date"),
            field("f-soft-machine", "机器码", "text"),
            field("f-soft-order", "订单号", "text"),
        )),
        template("tpl-shopping", "网站/购物", listOf(
            field("f-shop-phone", "绑定手机", "text"),
            field("f-shop-email", "绑定邮箱", "text"),
            field("f-shop-address", "收货地址", "textarea"),
            field("f-shop-level", "会员等级", "text"),
        )),
        template("tpl-wifi", "Wi-Fi", listOf(
            field("f-wifi-ssid", "SSID", "text"),
            field("f-wifi-enc", "加密方式", "select", false, listOf("WPA2", "WPA3", "WPA/WPA2", "WEP", "无")),
            field("f-wifi-router", "管理地址", "text"),
        )),
        template("tpl-docs", "证件/文档", listOf(
            field("f-doc-type", "证件类型", "select", false, listOf("身份证", "护照", "驾驶证", "银行卡", "其他")),
            field("f-doc-no", "证件号码", "text", true),
            field("f-doc-org", "签发机构", "text"),
            field("f-doc-expire", "有效期至", "date"),
        )),
        template("tpl-notes", "安全笔记", emptyList()),
    )

    fun categories(): List<JSONObject> = listOf(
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
    )

    fun emptyVaultData(vaultName: String, now: String): JSONObject {
        val settings = JSONObject()
            .put("autoLockMinutes", 15)
            .put("clipboardClearSeconds", 20)
            .put("theme", "gold")
            .put("autoBackup", true)
            .put("backupOnChange", true)
            .put("backupIntervalHours", 24)
            .put("backupRetention", 10)
            .put("backupTargets", JSONArray())
            .put("lastBackupAt", JSONObject.NULL)
            .put("autofillEnabled", true)
            .put("loginSaveEnabled", true)
            .put("desktopAutofillEnabled", true)
            .put("desktopHotkey", "Ctrl+Alt+F")
            .put("appAutofillEnabled", true)
            .put("backgroundUnlockMinutes", 5)
            .put("closeToTray", true)
        val meta = JSONObject()
            .put("createdAt", now)
            .put("updatedAt", now)
            .put("appVersion", APP_VERSION)
        return JSONObject()
            .put("schemaVersion", 1)
            .put("vaultName", vaultName)
            .put("items", JSONArray())
            .put("categories", JSONArray(categories()))
            .put("templates", JSONArray(templates()))
            .put("tags", JSONArray())
            .put("settings", settings)
            .put("meta", meta)
    }
}
