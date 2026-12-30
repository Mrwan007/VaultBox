package com.vaultbox.mobile

import org.json.JSONArray
import org.json.JSONObject
import java.time.Instant
import java.time.ZoneOffset
import java.time.format.DateTimeFormatter
import java.util.Locale

/**
 * Android autofill domain matching, password history and automatic password
 * change helpers. Mirrors the desktop bridge semantics in
 * src-tauri/src/autofill.rs and src/utils.ts so items stay wire-compatible
 * across LAN sync / backups.
 */

const val MAX_PASSWORD_HISTORY = 20
const val MAX_UNDO_RECORDS = 100

data class AutofillMatch(
    val id: String,
    val title: String,
    val username: String,
    val password: String,
    val url: String,
)

class AutofillOpException(val code: String, message: String) : Exception(message)

data class PendingUndo(
    val changeId: String,
    val itemId: String,
    val title: String,
    /** Snapshot before the automatic update; null when the save created a new item (undo deletes it). */
    val prevItem: JSONObject?,
    val newPassword: String,
)

sealed class ChangeOutcome {
    data class Unchanged(val itemId: String, val title: String) : ChangeOutcome()
    data class Changed(
        val itemId: String,
        val title: String,
        val prevItem: JSONObject,
        val newPassword: String,
        val historyCount: Int,
        val updatedAt: String,
    ) : ChangeOutcome()
}

/** Outcome of saving credentials after a successful login (SaveInfo login-form flow). */
sealed class LoginSaveOutcome {
    data class Unchanged(val itemId: String, val title: String) : LoginSaveOutcome()
    data class Updated(
        val itemId: String,
        val title: String,
        val prevItem: JSONObject,
        val newPassword: String,
        val historyCount: Int,
        val updatedAt: String,
    ) : LoginSaveOutcome()
    data class Created(
        val itemId: String,
        val title: String,
        val categoryId: String,
        val categoryName: String,
        val updatedAt: String,
    ) : LoginSaveOutcome()
}

private val AUTOFILL_ISO = DateTimeFormatter.ofPattern("yyyy-MM-dd'T'HH:mm:ss.SSS'Z'").withZone(ZoneOffset.UTC)

private val COMMON_HOST_SUFFIXES = setOf(
    "com", "net", "org", "edu", "gov", "mil", "int", "co", "ac", "or", "ne", "go",
    "cn", "uk", "jp", "kr", "de", "fr", "io", "ai", "app", "dev", "me", "tv", "cc",
    "xyz", "top", "info", "biz", "us", "hk", "tw", "sg", "au", "ca", "ru",
)

private data class AutofillRow(
    val match: AutofillMatch,
    val lastUsed: Long,
    val updated: Long,
    val titleKey: String,
    val idx: Int,
)

fun isoFromMillis(ms: Long): String = AUTOFILL_ISO.format(Instant.ofEpochMilli(ms))

/**
 * Normalize a saved URL or a page hostname to the comparable host form:
 * lowercase, scheme/userinfo/port/path stripped, trailing dot and a single
 * leading `www.` removed. Returns null for non-http(s) URLs or garbage.
 */
fun normalizeAutofillHost(input: String): String? {
    val trimmed = input.trim()
    if (trimmed.isEmpty()) return null
    val lower = trimmed.lowercase(Locale.ROOT)
    val rest: String
    val schemeAt = lower.indexOf("://")
    if (schemeAt >= 0) {
        val scheme = lower.substring(0, schemeAt)
        if (scheme != "http" && scheme != "https") return null
        rest = lower.substring(schemeAt + 3)
    } else {
        // No scheme: reject things like "javascript:alert(1)" or "mailto:a@b"
        // while accepting "example.com:8443/path".
        val authorityEnd = lower.indexOfFirst { it == '/' || it == '?' || it == '#' }.let { if (it < 0) lower.length else it }
        val authority = lower.substring(0, authorityEnd)
        val hostPart = authority.substringAfterLast('@')
        val colon = hostPart.indexOf(':')
        if (colon >= 0) {
            val after = hostPart.substring(colon + 1)
            if (after.isEmpty() || !after.all { it.isDigit() }) return null
        }
        rest = lower
    }
    val end = rest.indexOfFirst { it == '/' || it == '?' || it == '#' }.let { if (it < 0) rest.length else it }
    var authority = rest.substring(0, end)
    val at = authority.lastIndexOf('@')
    if (at >= 0) authority = authority.substring(at + 1)
    val host = if (authority.startsWith("[")) {
        val close = authority.indexOf(']')
        if (close < 0) return null
        authority.substring(0, close + 1)
    } else {
        val portAt = authority.indexOf(':').let { if (it < 0) authority.length else it }
        authority.substring(0, portAt)
    }
    var h = host.trimEnd('.')
    if (h.startsWith("www.")) h = h.substring(4)
    if (h.isEmpty() || h.any { it.isWhitespace() } || h.contains('/')) return null
    return h
}

/** A page host matches a saved host when equal, or the page is a subdomain on a label boundary. */
fun hostMatches(pageHost: String, savedHost: String): Boolean {
    if (pageHost.isEmpty() || savedHost.isEmpty()) return false
    if (pageHost == savedHost) return true
    return pageHost.length > savedHost.length &&
        pageHost.endsWith(savedHost) &&
        pageHost[pageHost.length - savedHost.length - 1] == '.'
}

private val HOSTNAME_RE = Regex("^[a-z0-9]([a-z0-9-]*[a-z0-9])?(\\.[a-z0-9]([a-z0-9-]*[a-z0-9])?)+$")
private val IPV4_RE = Regex("^\\d{1,3}(\\.\\d{1,3}){3}$")

/** Whether a normalized host looks like a real hostname / IP rather than UI placeholder text. */
fun looksLikeAutofillHost(host: String): Boolean {
    if (host == "localhost") return true
    if (host.matches(HOSTNAME_RE)) return true
    if (host.matches(IPV4_RE)) return true
    return host.startsWith("[") && host.endsWith("]") && host.length > 2
}

/**
 * Parse host info from a browser address-bar label that may include prefixes or suffixes,
 * e.g. "不安全 | example.com", "example.com/login", "https://user@example.com:8443/x".
 * Used by the accessibility overlay (http pages / browsers without AutofillService support).
 */
fun extractHostFromAddressText(raw: String): String? {
    val text = raw.trim()
    if (text.isEmpty()) return null
    val direct = normalizeAutofillHost(text)
    if (direct != null && looksLikeAutofillHost(direct)) return direct
    val tokens = text.split(Regex("[\\s|｜·•,，;；/\\\\]+")).filter { it.isNotBlank() }
    for (tok in tokens) {
        val cleaned = tok.trim().trim('"', '\'', '(', ')', '（', '）', '【', '】', '<', '>', ',', '，', ':', '：')
        val h = normalizeAutofillHost(cleaned) ?: continue
        if (looksLikeAutofillHost(h)) return h
    }
    return null
}

private fun tsOf(raw: String): Long = parseTimeMillis(raw) ?: 0L

fun isActiveItem(item: JSONObject): Boolean = item.str("deletedAt").isEmpty()

fun isExpiredItem(item: JSONObject, nowMs: Long): Boolean {
    val raw = item.str("expireAt").trim()
    if (raw.isEmpty()) return false
    val t = parseTimeMillis(raw) ?: return false
    return t <= nowMs
}

fun passwordHistoryOf(item: JSONObject): List<JSONObject> = normalizeHistory(item.optJSONArray("passwordHistory"))

fun normalizeHistory(v: JSONArray?): List<JSONObject> {
    val out = ArrayList<JSONObject>()
    if (v == null) return out
    for (i in 0 until v.length()) {
        val e = v.optJSONObject(i) ?: continue
        val pw = e.str("password")
        if (pw.isEmpty()) continue
        out.add(JSONObject().put("password", pw).put("changedAt", e.str("changedAt")))
    }
    return out
}

/** Push the retired password to the front of the history list (newest first) and cap it. */
fun pushPasswordHistory(existing: JSONArray?, oldPassword: String, changedAt: String): JSONArray {
    val out = JSONArray()
    if (oldPassword.isNotEmpty()) {
        out.put(JSONObject().put("password", oldPassword).put("changedAt", changedAt))
    }
    for (e in normalizeHistory(existing)) {
        if (out.length() >= MAX_PASSWORD_HISTORY) break
        out.put(e)
    }
    return out
}

/** Brand token(s) derived from a saved URL host, used to auto-associate native apps by package name. */
fun hostAutoTokens(host: String): List<String> {
    val h = normalizeAutofillHost(host) ?: return emptyList()
    if (h.contains(':') || h.all { it.isDigit() || it == '.' }) return emptyList()
    val labels = h.split('.').filter { it.isNotEmpty() }
    if (labels.size == 1) {
        return if (labels[0].length >= 3 && labels[0] != "localhost") listOf(labels[0]) else emptyList()
    }
    for (i in labels.size - 1 downTo 0) {
        val l = labels[i]
        if (l in COMMON_HOST_SUFFIXES) continue
        if (l.length >= 2 && !l.all { it.isDigit() }) return listOf(l)
    }
    return emptyList()
}

/** Package names explicitly bound to an item (stored on the item, synced through backups/LAN sync). */
fun itemAutofillPackages(item: JSONObject): List<String> =
    item.arr("autofillPackages").strings().map { it.trim().lowercase(Locale.ROOT) }.filter { it.isNotEmpty() }

/**
 * Whether an item should be offered inside native app [packageName]:
 * explicit binding wins, otherwise a package segment containing the brand token of the saved URL
 * (e.g. saved `https://taobao.com` → token `taobao` → `com.taobao.taobao`).
 */
fun appMatchesItem(packageName: String, item: JSONObject): Boolean {
    val pkg = packageName.trim().lowercase(Locale.ROOT)
    if (pkg.isEmpty()) return false
    if (itemAutofillPackages(item).contains(pkg)) return true
    val host = normalizeAutofillHost(item.str("url")) ?: return false
    return hostAutoTokens(host).any { pkg.contains(it) }
}

private fun sortedMatchesFor(data: JSONObject, nowIso: String, accept: (JSONObject) -> Boolean): List<AutofillMatch> {
    val nowMs = parseTimeMillis(nowIso) ?: System.currentTimeMillis()
    val rows = ArrayList<AutofillRow>()
    data.items().forEachIndexed { idx, item ->
        if (!isActiveItem(item) || isExpiredItem(item, nowMs)) return@forEachIndexed
        val password = item.str("password")
        if (password.isEmpty()) return@forEachIndexed
        if (!accept(item)) return@forEachIndexed
        val title = item.str("title")
        rows.add(
            AutofillRow(
                match = AutofillMatch(
                    id = item.str("id"),
                    title = title,
                    username = item.str("username"),
                    password = password,
                    url = item.str("url"),
                ),
                lastUsed = tsOf(item.str("lastUsedAt")),
                updated = tsOf(item.str("updatedAt")),
                titleKey = title.lowercase(Locale.ROOT),
                idx = idx,
            ),
        )
    }
    rows.sortWith(
        compareByDescending<AutofillRow> { it.lastUsed }
            .thenByDescending { it.updated }
            .thenBy { it.titleKey }
            .thenBy { it.idx },
    )
    return rows.map { it.match }
}

/** Active, non-expired items whose saved URL matches [domain], sorted by recent use / update / title. */
fun lookupAutofillItems(data: JSONObject, domain: String, nowIso: String): List<AutofillMatch> {
    val pageHost = normalizeAutofillHost(domain) ?: return emptyList()
    return sortedMatchesFor(data, nowIso) { item ->
        val savedHost = normalizeAutofillHost(item.str("url")) ?: return@sortedMatchesFor false
        hostMatches(pageHost, savedHost)
    }
}

/** Active, non-expired items bound to (or auto-matched with) a native Android app package. */
fun lookupAutofillItemsForApp(data: JSONObject, packageName: String, nowIso: String): List<AutofillMatch> {
    if (packageName.trim().isEmpty()) return emptyList()
    return sortedMatchesFor(data, nowIso) { item -> appMatchesItem(packageName, item) }
}

/** Return a timestamp strictly greater than [prev] so updatedAt-based merges always accept the edit. */
fun nextTimestamp(prev: String?, now: String): String {
    val nowMs = parseTimeMillis(now) ?: System.currentTimeMillis()
    val prevMs = parseTimeMillis(prev)
    if (prevMs != null && nowMs <= prevMs) return isoFromMillis(prevMs + 1000L)
    return now
}

/**
 * Apply a detected password change to decrypted vault data in memory.
 * The caller persists [data] when [ChangeOutcome.Changed] is returned.
 */
fun applyPasswordChange(
    data: JSONObject,
    itemId: String?,
    domain: String,
    url: String,
    username: String?,
    oldPassword: String,
    newPassword: String,
    now: String,
    packageName: String = "",
): ChangeOutcome {
    if (newPassword.isEmpty()) throw AutofillOpException("bad_request", "新密码为空")
    val pageHost = normalizeAutofillHost(domain) ?: normalizeAutofillHost(url)
    val appPkg = packageName.trim().lowercase(Locale.ROOT)
    if (pageHost == null && appPkg.isEmpty()) throw AutofillOpException("bad_request", "域名无效")
    val isWeb = pageHost != null
    val where = if (isWeb) "网站" else "应用"
    val arr = data.optJSONArray("items") ?: throw AutofillOpException("error", "保险库内容格式无效")
    val items = arr.objects()

    val chosen: Int
    if (!itemId.isNullOrEmpty()) {
        val pos = items.indexOfFirst { isActiveItem(it) && it.str("id") == itemId }
        if (pos < 0) throw AutofillOpException("not_found", "未找到对应的账号（可能已被删除）")
        if (isWeb) {
            val savedHost = normalizeAutofillHost(items[pos].str("url"))
                ?: throw AutofillOpException("not_found", "该账号没有填写此网站的网址，未自动更新")
            if (!hostMatches(pageHost!!, savedHost)) {
                throw AutofillOpException("not_found", "该账号保存的网址与当前网站不匹配，未自动更新")
            }
        } else if (!appMatchesItem(appPkg, items[pos])) {
            throw AutofillOpException("not_found", "该账号未绑定此应用，未自动更新")
        }
        chosen = pos
    } else {
        val nowMs = parseTimeMillis(now) ?: System.currentTimeMillis()
        val cands = items.indices.filter { i ->
            val it = items[i]
            if (!isActiveItem(it) || isExpiredItem(it, nowMs)) return@filter false
            if (isWeb) {
                val saved = normalizeAutofillHost(it.str("url")) ?: return@filter false
                hostMatches(pageHost!!, saved)
            } else {
                appMatchesItem(appPkg, it)
            }
        }
        if (cands.isEmpty()) {
            throw AutofillOpException("not_found", if (isWeb) "保险库中没有匹配此网站的账号" else "保险库中没有匹配此应用的账号")
        }
        val sorted = cands.sortedWith(
            compareByDescending<Int> { tsOf(items[it].str("lastUsedAt")) }
                .thenByDescending { tsOf(items[it].str("updatedAt")) }
                .thenBy { it },
        )
        val wantUser = (username ?: "").trim().lowercase(Locale.ROOT)
        val exact = sorted.firstOrNull { i ->
            val it = items[i]
            it.str("password") == oldPassword &&
                (wantUser.isEmpty() || it.str("username").trim().lowercase(Locale.ROOT) == wantUser)
        }
        val pwOnly = sorted.firstOrNull { items[it].str("password") == oldPassword }
        chosen = exact ?: pwOnly
        ?: throw AutofillOpException("conflict", "${where}上的当前密码与 VaultBox 中保存的不一致，未自动更新")
    }

    val item = items[chosen]
    val currentPassword = item.str("password")
    val id = item.str("id")
    val title = item.str("title")
    if (currentPassword != oldPassword) {
        throw AutofillOpException("conflict", "${where}上的当前密码与 VaultBox 中保存的不一致，未自动更新")
    }
    if (currentPassword == newPassword) return ChangeOutcome.Unchanged(id, title)

    val prevItem = deepCopy(item)
    val ts = nextTimestamp(item.str("updatedAt"), now)
    val history = pushPasswordHistory(item.optJSONArray("passwordHistory"), currentPassword, ts)
    item.put("password", newPassword)
    item.put("passwordUpdatedAt", ts)
    item.put("updatedAt", ts)
    item.put("lastUsedAt", ts)
    item.put("passwordHistory", history)
    return ChangeOutcome.Changed(id, title, prevItem, newPassword, history.length(), ts)
}

/** Ordered heuristic rules used to auto-categorize a newly saved login (mirrors desktop `LOGIN_CATEGORY_RULES`). */
private val LOGIN_CATEGORY_RULES: List<Pair<String, List<String>>> = listOf(
    "cat-email" to listOf(
        "gmail", "outlook", "hotmail", "yahoo.", "protonmail", "proton.me", "icloud.com",
        "mail.qq.com", "mail.163.com", "mail.126.com", "126.com", "yeah.net", "zoho",
        "fastmail", "gmx.", "webmail", "邮箱", "邮件", "e-mail", "exmail",
    ),
    "cat-finance" to listOf(
        "paypal", "alipay", "支付宝", "微信支付", "微信钱包", "bank", "银行", "icbc",
        "ccb.com", "abchina", "boc.cn", "cmbchina", "bocom", "psbc", "citic", "spdb",
        "wallet", "钱包", "stripe", "wise.com", "visa", "mastercard", "amex", "证券",
        "基金", "保险", "理财", "信用卡", "网银", "ebank", "chase", "citi", "hsbc",
        "wellsfargo", "barclays", "santander", "schwab", "fidelity", "robinhood",
        "binance", "coinbase", "okx", "payoneer", "银联", "unionpay", "支付",
    ),
    "cat-games" to listOf(
        "steam", "steampowered", "epicgames", "unrealengine", "battle.net", "blizzard",
        "riotgames", "riot", "leagueoflegends", "genshin", "mihoyo", "hoyoverse",
        "hoyolab", "xbox", "playstation", "nintendo", "ubisoft", "ea.com", "origin.com",
        "wegame", "wargaming", "worldofwarcraft", "minecraft", "roblox", "taptap",
        "4399", "游戏", "game", "网咖", "顺网",
    ),
    "cat-work" to listOf(
        "slack", "teams", "microsoftonline", "office.com", "office365", "atlassian",
        "jira", "confluence", "dingtalk", "feishu", "larksuite", "lark", "wecom",
        "workday", "bamboohr", "okta", "企业", "工作", "钉钉", "飞书", "企业微信",
    ),
    "cat-dev" to listOf(
        "github", "gitlab", "bitbucket", "gitee", "aws.amazon", "console.aws", "azure",
        "cloudflare", "digitalocean", "heroku", "vercel", "netlify", "aliyun",
        "aliyuncs", "tencentcloud", "huaweicloud", "docker", "npmjs", "pypi",
        "stackoverflow", "coding.net", "开发者", "服务器", "代码", "云服务", "控制台",
        "gitee.com",
    ),
    "cat-software" to listOf(
        "microsoft.com", "apple.com", "adobe", "autodesk", "jetbrains", "vmware",
        "parallels", "microsoft 账户", "microsoft account", "软件", "授权", "激活",
    ),
    "cat-social" to listOf(
        "facebook", "instagram", "twitter", "x.com", "weibo", "zhihu", "douyin",
        "tiktok", "discord", "telegram", "whatsapp", "reddit", "bilibili", "tieba",
        "qq.com", "qzone", "douban", "xiaohongshu", "linkedin", "snapchat", "pinterest",
        "threads.net", "mastodon", "微信", "社交", "论坛", "贴吧", "微博", "抖音",
    ),
    "cat-shopping" to listOf(
        "amazon", "taobao", "tmall", "jd.com", "pinduoduo", "yangkeduo", "shopee", "ebay",
        "walmart", "aliexpress", "1688", "suning", "vip.com", "dangdang", "meituan",
        "ele.me", "ctrip", "trip.com", "booking.com", "airbnb", "拼多多", "淘宝", "天猫",
        "京东", "商城", "购物", "电商", "超市",
    ),
)

fun detectLoginCategoryId(text: String): String {
    val lower = text.lowercase(Locale.ROOT)
    for ((cat, keywords) in LOGIN_CATEGORY_RULES) {
        if (keywords.any { lower.contains(it) }) return cat
    }
    return "cat-shopping"
}

/** Pick the detected category when it exists in the vault, else `cat-shopping`, else the first by `order`. */
private fun pickLoginCategory(data: JSONObject, text: String): JSONObject? {
    val wanted = detectLoginCategoryId(text)
    val cats = data.categories()
    return cats.firstOrNull { it.str("id") == wanted }
        ?: cats.firstOrNull { it.str("id") == "cat-shopping" }
        ?: cats.minByOrNull { it.optInt("order", Int.MAX_VALUE) }
}

private fun loginSaveTitle(raw: String, fallback: String): String {
    val t = raw.trim().ifEmpty { fallback.trim() }.ifEmpty { "新账号" }.replace(Regex("\\s+"), " ")
    return if (t.length > 80) t.take(80).trim() else t
}

/**
 * Apply a login-successful credential save to decrypted vault data in memory.
 * Mirrors the desktop `save_login` bridge operation:
 *  - same site / bound app + same username (case-insensitive): update password + push the old one to history,
 *    or just bump timestamps when the password is unchanged;
 *  - different / unknown username: create a new item with auto-detected category and template fields;
 *  - empty username: pick a password-equal item, or a single matching item, else report ambiguous.
 */
fun applyLoginSave(
    data: JSONObject,
    domain: String,
    url: String,
    username: String,
    password: String,
    title: String,
    now: String,
    packageName: String = "",
): LoginSaveOutcome {
    if (password.isEmpty()) throw AutofillOpException("bad_request", "密码为空")
    val pageHost = normalizeAutofillHost(domain) ?: normalizeAutofillHost(url)
    val appPkg = packageName.trim().lowercase(Locale.ROOT)
    if (pageHost == null && appPkg.isEmpty()) throw AutofillOpException("bad_request", "域名无效")
    val isWeb = pageHost != null
    val arr = data.optJSONArray("items") ?: throw AutofillOpException("error", "保险库内容格式无效")
    val nowMs = parseTimeMillis(now) ?: System.currentTimeMillis()
    val wantUser = username.trim().lowercase(Locale.ROOT)

    val cands = ArrayList<Int>()
    for (i in 0 until arr.length()) {
        val it = arr.optJSONObject(i) ?: continue
        if (!isActiveItem(it) || isExpiredItem(it, nowMs)) continue
        val match = if (isWeb) {
            val savedHost = normalizeAutofillHost(it.str("url")) ?: continue
            hostMatches(pageHost!!, savedHost) || hostMatches(savedHost, pageHost)
        } else {
            appMatchesItem(appPkg, it)
        }
        if (match) cands.add(i)
    }
    cands.sortWith(
        compareByDescending<Int> { tsOf(arr.optJSONObject(it)?.str("lastUsedAt") ?: "") }
            .thenByDescending { tsOf(arr.optJSONObject(it)?.str("updatedAt") ?: "") }
            .thenBy { (arr.optJSONObject(it)?.str("title") ?: "").lowercase(Locale.ROOT) }
            .thenBy { it },
    )

    fun applyTo(existing: JSONObject): LoginSaveOutcome {
        val id = existing.str("id")
        val t = existing.str("title").ifEmpty { "未命名" }
        val currentPassword = existing.str("password")
        if (currentPassword == password) {
            val ts = nextTimestamp(existing.str("updatedAt"), now)
            existing.put("lastUsedAt", ts)
            existing.put("updatedAt", ts)
            return LoginSaveOutcome.Unchanged(id, t)
        }
        val prevItem = deepCopy(existing)
        val ts = nextTimestamp(existing.str("updatedAt"), now)
        val history = pushPasswordHistory(existing.optJSONArray("passwordHistory"), currentPassword, ts)
        existing.put("password", password)
        existing.put("passwordUpdatedAt", ts)
        existing.put("updatedAt", ts)
        existing.put("lastUsedAt", ts)
        existing.put("passwordHistory", history)
        return LoginSaveOutcome.Updated(id, t, prevItem, password, history.length(), ts)
    }

    var chosenIndex = -1
    if (wantUser.isNotEmpty()) {
        chosenIndex = cands.firstOrNull { i ->
            arr.optJSONObject(i)?.str("username")?.trim()?.lowercase(Locale.ROOT) == wantUser
        } ?: -1
    } else {
        val pwEqual = cands.firstOrNull { arr.optJSONObject(it)?.str("password") == password }
        chosenIndex = pwEqual ?: if (cands.size == 1) cands[0] else -1
        if (chosenIndex < 0 && cands.isNotEmpty()) {
            throw AutofillOpException("ambiguous", "存在多个匹配账号，无法确定要保存到哪个账号，未自动保存")
        }
    }
    if (chosenIndex >= 0) {
        val existing = arr.optJSONObject(chosenIndex) ?: throw AutofillOpException("error", "保险库内容格式无效")
        return applyTo(existing)
    }

    // Create a new item with auto-detected category + template fields.
    val ts = isoFromMillis(nowMs)
    val hostLabel = pageHost ?: ""
    val fallbackTitle = if (isWeb) hostLabel else (if (title.isNotBlank()) title else appPkg)
    val finalTitle = loginSaveTitle(title, fallbackTitle)
    val categoryText = listOf(hostLabel, finalTitle, appPkg, username).joinToString(" ").lowercase(Locale.ROOT)
    val cat = pickLoginCategory(data, categoryText)
    val catId = cat?.str("id") ?: ""
    val catName = cat?.str("name") ?: ""
    val tpl = cat?.let { templateOf(data, it.str("templateId")) }
    val savedUrl = if (isWeb) "https://$hostLabel/" else url.trim()
    val packages = JSONArray()
    if (!isWeb && appPkg.isNotEmpty()) packages.put(appPkg)
    val item = JSONObject()
        .put("id", uid("item"))
        .put("title", finalTitle)
        .put("username", username.trim())
        .put("password", password)
        .put("url", savedUrl)
        .put("notes", "")
        .put("categoryId", catId)
        .put("tags", JSONArray())
        .put("favorite", false)
        .put("customFields", fieldsFromTemplate(tpl))
        .put("createdAt", ts)
        .put("updatedAt", ts)
        .put("passwordUpdatedAt", ts)
        .put("lastUsedAt", ts)
        .put("deletedAt", JSONObject.NULL)
        .put("expireAt", JSONObject.NULL)
        .put("passwordHistory", JSONArray())
        .put("autofillPackages", packages)
        .put("desktopProcesses", JSONArray())
    arr.put(item)
    data.put("items", arr)
    return LoginSaveOutcome.Created(item.str("id"), finalTitle, catId, catName, ts)
}

/** Restore the item captured before an automatic password update. */
fun applyUndoToData(
    data: JSONObject,
    itemId: String,
    prevItem: JSONObject,
    expectedPassword: String,
    now: String,
): Pair<String, String> {
    val arr = data.optJSONArray("items") ?: throw AutofillOpException("error", "保险库内容格式无效")
    var pos = -1
    var current: JSONObject? = null
    for (i in 0 until arr.length()) {
        val o = arr.optJSONObject(i) ?: continue
        if (isActiveItem(o) && o.str("id") == itemId) {
            pos = i
            current = o
            break
        }
    }
    if (pos < 0 || current == null) {
        throw AutofillOpException("conflict", "账号已不存在或已被删除，无法撤销")
    }
    if (current.str("password") != expectedPassword) {
        throw AutofillOpException("conflict", "该账号的密码之后又被修改过，无法撤销这次自动更新")
    }
    val ts = nextTimestamp(current.str("updatedAt"), now)
    val restored = deepCopy(prevItem)
    restored.put("updatedAt", ts)
    arr.put(pos, restored)
    return Pair(restored.str("title"), ts)
}

/** Undo of a login-save that created a new item: remove it if it still exists unchanged. */
fun applyUndoCreatedItem(
    data: JSONObject,
    itemId: String,
    expectedPassword: String,
    now: String,
): Pair<String, String> {
    val arr = data.optJSONArray("items") ?: throw AutofillOpException("error", "保险库内容格式无效")
    var pos = -1
    var current: JSONObject? = null
    for (i in 0 until arr.length()) {
        val o = arr.optJSONObject(i) ?: continue
        if (isActiveItem(o) && o.str("id") == itemId) {
            pos = i
            current = o
            break
        }
    }
    if (pos < 0 || current == null) {
        throw AutofillOpException("conflict", "账号已不存在或已被删除，无法撤销这次保存")
    }
    if (expectedPassword.isNotEmpty() && current.str("password") != expectedPassword) {
        throw AutofillOpException("conflict", "该账号之后又被修改过，无法撤销这次保存")
    }
    val ts = nextTimestamp(current.str("updatedAt"), now)
    val out = JSONArray()
    for (i in 0 until arr.length()) {
        if (i == pos) continue
        arr.opt(i)?.let { out.put(it) }
    }
    data.put("items", out)
    return Pair(current.str("title"), ts)
}
