package com.vaultbox.mobile

import java.security.SecureRandom
import kotlin.math.log2
import kotlin.math.max
import kotlin.math.min

/** Local password generator & strength estimator (all randomness from SecureRandom). */
object PasswordGen {
    private val rng = SecureRandom()

    private const val SET_LOWER = "abcdefghijklmnopqrstuvwxyz"
    private const val SET_UPPER = "ABCDEFGHIJKLMNOPQRSTUVWXYZ"
    private const val SET_DIGITS = "0123456789"
    private const val SET_SYMBOLS = "!@#$%^&*()-_=+[]{};:,.?"
    private const val AMBIGUOUS = "0O1lI|`'\""

    data class Options(
        val length: Int = 20,
        val upper: Boolean = true,
        val lower: Boolean = true,
        val digits: Boolean = true,
        val symbols: Boolean = true,
        val excludeAmbiguous: Boolean = false,
    )

    data class Strength(val score: Int, val label: String, val entropy: Double, val colorHex: String)

    fun randomInt(maxExclusive: Int): Int {
        if (maxExclusive <= 0) return 0
        val limit = (0xffffffffL / maxExclusive) * maxExclusive
        val buf = ByteArray(4)
        while (true) {
            rng.nextBytes(buf)
            val v = (buf[0].toLong() and 0xff) or ((buf[1].toLong() and 0xff) shl 8) or
                ((buf[2].toLong() and 0xff) shl 16) or ((buf[3].toLong() and 0xff) shl 24)
            if (v < limit) return (v % maxExclusive).toInt()
        }
    }

    private fun charSet(set: String, excludeAmbiguous: Boolean): List<Char> =
        if (!excludeAmbiguous) set.toList() else set.filter { !AMBIGUOUS.contains(it) }.toList()

    fun generate(opts: Options): String {
        val length = max(4, min(128, opts.length))
        val pools = ArrayList<List<Char>>()
        if (opts.lower) pools.add(charSet(SET_LOWER, opts.excludeAmbiguous))
        if (opts.upper) pools.add(charSet(SET_UPPER, opts.excludeAmbiguous))
        if (opts.digits) pools.add(charSet(SET_DIGITS, opts.excludeAmbiguous))
        if (opts.symbols) pools.add(charSet(SET_SYMBOLS, opts.excludeAmbiguous))
        val active = pools.filter { it.isNotEmpty() }
        val fallback = charSet(SET_LOWER + SET_UPPER + SET_DIGITS, opts.excludeAmbiguous)
        if (active.isEmpty()) {
            val sb = StringBuilder()
            repeat(length) { sb.append(fallback[randomInt(fallback.size)]) }
            return sb.toString()
        }
        val all = active.flatten()
        val chars = ArrayList<Char>()
        for (pool in active) chars.add(pool[randomInt(pool.size)])
        while (chars.size < length) chars.add(all[randomInt(all.size)])
        for (i in chars.size - 1 downTo 1) {
            val j = randomInt(i + 1)
            val tmp = chars[i]
            chars[i] = chars[j]
            chars[j] = tmp
        }
        return chars.take(length).joinToString("")
    }

    fun strength(password: String): Strength {
        if (password.isEmpty()) return Strength(0, "空", 0.0, "#5a554f")
        var pool = 0
        if (password.any { it in 'a'..'z' }) pool += 26
        if (password.any { it in 'A'..'Z' }) pool += 26
        if (password.any { it in '0'..'9' }) pool += 10
        if (password.any { !(it in 'a'..'z' || it in 'A'..'Z' || it in '0'..'9') }) pool += 33
        val unique = password.toSet().size
        val effectiveLen = min(
            password.length.toDouble(),
            unique + log2(max(unique, 1).toDouble()) * 1.5,
        )
        var entropy = if (pool > 1) effectiveLen * log2(pool.toDouble()) else 0.0
        if (Regex("^(.)\\1+$").matches(password)) entropy = min(entropy, 10.0)
        if (Regex("^(password|qwerty|123456|admin|abc123|111111|000000|iloveyou)", RegexOption.IGNORE_CASE)
                .containsMatchIn(password)
        ) entropy = min(entropy, 18.0)
        if (password.length < 6) entropy = min(entropy, 24.0)

        val score = when {
            entropy >= 100 -> 4
            entropy >= 75 -> 3
            entropy >= 55 -> 2
            entropy >= 36 -> 1
            else -> 0
        }
        val labels = listOf("很弱", "弱", "一般", "强", "很强")
        val colors = listOf("#f87171", "#fb923c", "#facc15", "#4ade80", "#2dd4bf")
        return Strength(score, labels[score], entropy, colors[score])
    }
}
