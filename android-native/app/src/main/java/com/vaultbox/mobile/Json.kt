package com.vaultbox.mobile

import org.json.JSONArray
import org.json.JSONObject
import java.time.Instant
import java.time.LocalDate
import java.time.OffsetDateTime
import java.time.ZoneId
import java.time.ZoneOffset
import java.time.format.DateTimeFormatter
import java.util.UUID

const val APP_VERSION = "0.1.0"
const val DATA_DIR_LABEL = "本机应用私有存储（仅 VaultBox 可访问）"
const val VAULT_PATH_LABEL = "应用私有目录/vault.vbx"

val TAG_COLORS = listOf(
    "#22d3ee", "#60a5fa", "#a78bfa", "#f472b6", "#fb7185",
    "#fb923c", "#facc15", "#4ade80", "#2dd4bf", "#94a3b8",
)

val FIELD_TYPES = listOf("text", "password", "textarea", "url", "date", "number", "select", "multiselect", "checkbox")

val FIELD_TYPE_LABELS = linkedMapOf(
    "text" to "单行文本",
    "password" to "密码（隐藏）",
    "textarea" to "多行文本",
    "url" to "网址",
    "date" to "日期",
    "number" to "数字",
    "select" to "单选下拉",
    "multiselect" to "多选",
    "checkbox" to "复选框",
)

// ---------------------------------------------------------------- JSON helpers

fun JSONObject.str(key: String, def: String = ""): String {
    val v = opt(key)
    return when {
        v == null || v == JSONObject.NULL -> def
        v is String -> v
        else -> v.toString()
    }
}

fun JSONObject.int(key: String, def: Int = 0): Int =
    if (has(key) && !isNull(key)) optInt(key, def) else def

fun JSONObject.bool(key: String, def: Boolean = false): Boolean =
    if (has(key) && !isNull(key)) optBoolean(key, def) else def

fun JSONObject.obj(key: String): JSONObject = optJSONObject(key) ?: JSONObject()
fun JSONObject.arr(key: String): JSONArray = optJSONArray(key) ?: JSONArray()

fun JSONArray.objects(): List<JSONObject> {
    val out = ArrayList<JSONObject>(length())
    for (i in 0 until length()) {
        val o = optJSONObject(i)
        if (o != null) out.add(o)
    }
    return out
}

fun JSONArray.strings(): List<String> {
    val out = ArrayList<String>(length())
    for (i in 0 until length()) {
        val v = opt(i)
        if (v is String) out.add(v)
    }
    return out
}

fun deepCopy(o: JSONObject): JSONObject = JSONObject(o.toString())

// ---------------------------------------------------------------- time helpers

private val ISO_MS = DateTimeFormatter.ofPattern("yyyy-MM-dd'T'HH:mm:ss.SSS'Z'").withZone(ZoneOffset.UTC)
private val RFC_OFFSET = DateTimeFormatter.ofPattern("yyyy-MM-dd'T'HH:mm:ssxxx")
private val DATE_TIME = DateTimeFormatter.ofPattern("yyyy-MM-dd HH:mm")
private val DATE_ONLY = DateTimeFormatter.ofPattern("yyyy-MM-dd")
private val CLOCK = DateTimeFormatter.ofPattern("HH:mm")

fun nowIso(): String = ISO_MS.format(Instant.now())

/** Local time with numeric UTC offset, matching nowRfc3339 in server/vault.mjs. */
fun nowRfc3339(): String = OffsetDateTime.now().format(RFC_OFFSET)

fun parseTimeMillis(iso: String?): Long? {
    if (iso.isNullOrBlank()) return null
    val s = iso.trim()
    try { return OffsetDateTime.parse(s).toInstant().toEpochMilli() } catch (_: Exception) {}
    try { return Instant.parse(s).toEpochMilli() } catch (_: Exception) {}
    try {
        return LocalDate.parse(s).atStartOfDay(ZoneId.systemDefault()).toInstant().toEpochMilli()
    } catch (_: Exception) {}
    return null
}

fun formatDateTime(iso: String?): String {
    val ms = parseTimeMillis(iso) ?: return if (iso.isNullOrBlank()) "—" else iso
    return DATE_TIME.format(Instant.ofEpochMilli(ms).atZone(ZoneId.systemDefault()))
}

fun formatDate(iso: String?): String {
    val ms = parseTimeMillis(iso) ?: return if (iso.isNullOrBlank()) "—" else iso
    return DATE_ONLY.format(Instant.ofEpochMilli(ms).atZone(ZoneId.systemDefault()))
}

fun clockOf(iso: String?): String {
    val ms = parseTimeMillis(iso) ?: return ""
    return CLOCK.format(Instant.ofEpochMilli(ms).atZone(ZoneId.systemDefault()))
}

fun daysSince(iso: String?): Double {
    val t = parseTimeMillis(iso) ?: return Double.POSITIVE_INFINITY
    return (System.currentTimeMillis() - t) / 86_400_000.0
}

fun relativeTime(iso: String?): String {
    if (iso.isNullOrBlank()) return "从未"
    val t = parseTimeMillis(iso) ?: return "—"
    val ms = System.currentTimeMillis() - t
    if (ms < 0) return "刚刚"
    val min = ms / 60_000
    if (min < 1) return "刚刚"
    if (min < 60) return "$min 分钟前"
    val hrs = min / 60
    if (hrs < 24) return "$hrs 小时前"
    val days = hrs / 24
    if (days < 30) return "$days 天前"
    return formatDate(iso)
}

fun uid(prefix: String = ""): String {
    val raw = UUID.randomUUID().toString()
    return if (prefix.isEmpty()) raw else "$prefix-$raw"
}

// ---------------------------------------------------------------- vault helpers

fun normalizeTheme(value: String?): String = when (value) {
    "gold", "paper", "glass", "heritage" -> value
    "light" -> "paper"
    else -> "gold"
}

fun JSONObject.categories(): List<JSONObject> = arr("categories").objects()
fun JSONObject.templates(): List<JSONObject> = arr("templates").objects()
fun JSONObject.items(): List<JSONObject> = arr("items").objects()
fun JSONObject.tags(): List<JSONObject> = arr("tags").objects()
fun JSONObject.settings(): JSONObject = obj("settings")
fun JSONObject.themeId(): String = normalizeTheme(settings().str("theme", "gold"))

fun categoryOf(data: JSONObject, id: String): JSONObject? =
    data.categories().firstOrNull { it.str("id") == id }

fun templateOf(data: JSONObject, tplId: String): JSONObject? =
    data.templates().firstOrNull { it.str("id") == tplId }

fun tagColor(name: String, tags: List<JSONObject>): String {
    tags.firstOrNull { it.str("name") == name }?.let { return it.str("color", TAG_COLORS[0]) }
    var hash = 0
    for (ch in name) hash = hash * 31 + ch.code
    return TAG_COLORS[Integer.remainderUnsigned(hash, TAG_COLORS.size)]
}

fun ensureTags(existing: List<JSONObject>, names: List<String>): JSONArray {
    val out = JSONArray()
    val seen = HashSet<String>()
    for (t in existing) {
        val n = t.str("name")
        if (n.isNotEmpty() && seen.add(n)) out.put(t)
    }
    for (raw in names) {
        val name = raw.trim()
        if (name.isEmpty() || !seen.add(name)) continue
        out.put(JSONObject().put("name", name).put("color", TAG_COLORS[out.length() % TAG_COLORS.size]))
    }
    return out
}

fun fieldsFromTemplate(tpl: JSONObject?): JSONArray {
    val out = JSONArray()
    if (tpl == null) return out
    for (f in tpl.arr("fields").objects()) {
        val cf = JSONObject()
            .put("id", f.str("id"))
            .put("label", f.str("label"))
            .put("type", f.str("type", "text"))
            .put("value", "")
            .put("sensitive", f.bool("sensitive"))
        val opts = f.optJSONArray("options")
        if (opts != null) cf.put("options", JSONArray(opts.toString()))
        out.put(cf)
    }
    return out
}

fun emptyItem(data: JSONObject, categoryId: String): JSONObject {
    val cats = data.categories().sortedBy { it.int("order") }
    val cat = cats.firstOrNull { it.str("id") == categoryId } ?: cats.firstOrNull()
    val tpl = cat?.let { templateOf(data, it.str("templateId")) }
    val now = nowIso()
    return JSONObject()
        .put("id", uid("item"))
        .put("title", "")
        .put("username", "")
        .put("password", "")
        .put("url", "")
        .put("notes", "")
        .put("categoryId", cat?.str("id") ?: "")
        .put("tags", JSONArray())
        .put("favorite", false)
        .put("customFields", fieldsFromTemplate(tpl))
        .put("createdAt", now)
        .put("updatedAt", now)
        .put("passwordUpdatedAt", now)
        .put("passwordHistory", JSONArray())
        .put("autofillPackages", JSONArray())
        .put("lastUsedAt", JSONObject.NULL)
        .put("deletedAt", JSONObject.NULL)
        .put("expireAt", JSONObject.NULL)
}

fun hostOf(url: String): String {
    val raw = url.trim()
    if (raw.isEmpty()) return ""
    val withScheme = if (Regex("^[a-zA-Z][a-zA-Z0-9+.-]*://").containsMatchIn(raw)) raw else "https://$raw"
    return try {
        val uri = java.net.URI(withScheme)
        (uri.host ?: raw).replace(Regex("^www\\.", RegexOption.IGNORE_CASE), "")
    } catch (_: Exception) {
        raw
    }
}

fun buildHaystack(item: JSONObject): String {
    val parts = ArrayList<String>()
    parts.add(item.str("title"))
    parts.add(item.str("username"))
    parts.add(item.str("url"))
    parts.add(item.str("notes"))
    for (t in item.arr("tags").strings()) parts.add(t)
    for (f in item.arr("customFields").objects()) {
        if (f.bool("sensitive") || f.str("type") == "password") continue
        parts.add(f.str("label"))
        parts.add(f.str("value"))
    }
    return parts.joinToString(" ").lowercase()
}

fun matchesQuery(haystack: String, query: String): Boolean {
    val tokens = query.lowercase().trim().split(Regex("\\s+")).filter { it.isNotEmpty() }
    if (tokens.isEmpty()) return true
    return tokens.all { haystack.contains(it) }
}

/** Merge stats used for LAN sync and backup merges. */
data class MergeStats(
    var addedItems: Int = 0,
    var updatedItems: Int = 0,
    var addedCategories: Int = 0,
    var addedTemplates: Int = 0,
    var addedTags: Int = 0,
) {
    fun toJson(): JSONObject = JSONObject()
        .put("addedItems", addedItems)
        .put("updatedItems", updatedItems)
        .put("addedCategories", addedCategories)
        .put("addedTemplates", addedTemplates)
        .put("addedTags", addedTags)
}

/** Mirrors mergeBackupData() in src/utils.ts / mergeVaultData in server/lansync.mjs. */
fun mergeBackupData(local: JSONObject, incoming: JSONObject): Pair<JSONObject, MergeStats> {
    val stats = MergeStats()

    val templates = local.arr("templates").objects().map { JSONObject(it.toString()) }.toMutableList()
    for (t in incoming.templates()) {
        if (templates.none { it.str("id") == t.str("id") }) {
            templates.add(t)
            stats.addedTemplates++
        }
    }

    val categories = local.categories().map { JSONObject(it.toString()) }.toMutableList()
    for (c in incoming.categories()) {
        if (categories.none { it.str("id") == c.str("id") }) {
            val maxOrder = categories.maxOfOrNull { it.optDouble("order", 0.0) }?.takeIf { !it.isNaN() } ?: 0.0
            val copy = JSONObject(c.toString())
            copy.put("order", maxOrder + 1.0)
            categories.add(copy)
            stats.addedCategories++
        }
    }

    val tags = local.tags().map { JSONObject(it.toString()) }.toMutableList()
    for (t in incoming.tags()) {
        if (tags.none { it.str("name") == t.str("name") }) {
            tags.add(t)
            stats.addedTags++
        }
    }

    val items = local.items().toMutableList()
    val index = HashMap<String, Int>()
    items.forEachIndexed { i, it -> index[it.str("id")] = i }
    for (inc in incoming.items()) {
        val id = inc.str("id")
        val existing = index[id]
        if (existing == null) {
            index[id] = items.size
            items.add(inc)
            stats.addedItems++
            continue
        }
        val cur = items[existing]
        val curTime = parseTimeMillis(cur.str("updatedAt")) ?: 0L
        val incTime = parseTimeMillis(inc.str("updatedAt")) ?: 0L
        if (incTime > curTime) {
            items[existing] = inc
            stats.updatedItems++
        }
    }

    val merged = deepCopy(local)
    merged.put("templates", JSONArray(templates))
    merged.put("categories", JSONArray(categories))
    merged.put("items", JSONArray(items))
    merged.put("tags", ensureTags(tags, items.flatMap { it.arr("tags").strings() }))
    return Pair(merged, stats)
}
