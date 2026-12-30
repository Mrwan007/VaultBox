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
    val prevItem: JSONObject,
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
