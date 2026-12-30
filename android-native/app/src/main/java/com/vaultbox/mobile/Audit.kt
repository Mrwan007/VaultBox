package com.vaultbox.mobile

import org.json.JSONObject
import kotlin.math.floor

const val OLD_PASSWORD_DAYS = 180

data class WeakEntry(val item: JSONObject, val score: Int, val label: String, val entropy: Double)
data class ReuseGroup(val password: String, val items: List<JSONObject>)
data class OldEntry(val item: JSONObject, val days: Int)
data class ExpiredEntry(val item: JSONObject, val daysOver: Int)

/** Purely local vault hygiene checks — nothing leaves the process. */
data class AuditResult(
    val totalActive: Int,
    val weak: List<WeakEntry>,
    val reused: List<ReuseGroup>,
    val reusedItemCount: Int,
    val old: List<OldEntry>,
    val expired: List<ExpiredEntry>,
    val issueItemIds: Set<String>,
) {
    val issueCount: Int get() = issueItemIds.size
}

fun auditVault(data: JSONObject, now: Long = System.currentTimeMillis()): AuditResult {
    val active = data.items().filter { it.isNull("deletedAt") || it.str("deletedAt").isEmpty() }
    val weak = ArrayList<WeakEntry>()
    val old = ArrayList<OldEntry>()
    val expired = ArrayList<ExpiredEntry>()
    val byPassword = LinkedHashMap<String, MutableList<JSONObject>>()

    for (it in active) {
        val pw = it.str("password")
        if (pw.isNotEmpty()) {
            val s = PasswordGen.strength(pw)
            if (s.score <= 1) weak.add(WeakEntry(it, s.score, s.label, s.entropy))
            val days = daysSince(it.str("passwordUpdatedAt").ifEmpty { it.str("createdAt") })
            if (days > OLD_PASSWORD_DAYS) old.add(OldEntry(it, floor(days).toInt()))
            byPassword.getOrPut(pw) { ArrayList() }.add(it)
        }
        val expIso = it.str("expireAt")
        if (expIso.isNotEmpty()) {
            val t = parseTimeMillis(expIso)
            if (t != null && t < now) {
                expired.add(ExpiredEntry(it, maxOf(1, floor((now - t) / 86_400_000.0).toInt())))
            }
        }
    }

    val reused = ArrayList<ReuseGroup>()
    var reusedItemCount = 0
    for ((pw, list) in byPassword) {
        if (list.size > 1) {
            reused.add(ReuseGroup(pw, list))
            reusedItemCount += list.size
        }
    }
    reused.sortByDescending { it.items.size }

    val issueIds = HashSet<String>()
    for (w in weak) issueIds.add(w.item.str("id"))
    for (r in reused) for (it in r.items) issueIds.add(it.str("id"))
    for (o in old) issueIds.add(o.item.str("id"))
    for (e in expired) issueIds.add(e.item.str("id"))

    return AuditResult(active.size, weak, reused, reusedItemCount, old, expired, issueIds)
}
