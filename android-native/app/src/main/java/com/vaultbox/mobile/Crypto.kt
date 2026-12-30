package com.vaultbox.mobile

import org.bouncycastle.crypto.digests.SHA256Digest
import org.bouncycastle.crypto.generators.Argon2BytesGenerator
import org.bouncycastle.crypto.modes.ChaCha20Poly1305
import org.bouncycastle.crypto.params.AEADParameters
import org.bouncycastle.crypto.params.Argon2Parameters
import org.bouncycastle.crypto.params.KeyParameter
import org.json.JSONObject
import java.security.SecureRandom
import javax.crypto.Mac
import javax.crypto.spec.SecretKeySpec

/**
 * Pure-Java crypto for the native VaultBox Android app. Wire-compatible with
 * server/crypto.mjs, src-tauri/src/crypto.rs and the previous WebView backend:
 *   - Argon2id via BouncyCastle (m/t/p from the envelope)
 *   - XChaCha20-Poly1305 = HChaCha20 subkey + ChaCha20-Poly1305 (BouncyCastle)
 *   - HKDF-SHA256 / HMAC-SHA256 for LAN sync
 *   - Crockford Base32 recovery keys (52 chars, 13 groups of 4)
 */
object Crypto {
    const val KDF_M_COST = 65536
    const val KDF_T_COST = 3
    const val KDF_P_COST = 1

    const val DEK_LEN = 32
    const val KEY_LEN = 32
    const val SALT_LEN = 16
    const val NONCE_LEN = 24

    val AAD_DEK = "vaultbox:dek:v1".toByteArray(Charsets.UTF_8)
    val AAD_PAYLOAD = "vaultbox:payload:v1".toByteArray(Charsets.UTF_8)
    val AAD_SYNC = "vaultbox:lan-sync:v1".toByteArray(Charsets.UTF_8)
    val SYNC_INFO = "vaultbox-lan-sync-v1".toByteArray(Charsets.UTF_8)

    private val rng = SecureRandom()
    private const val B64_ALPHABET = "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/"
    private val B64_DECODE = IntArray(128) { -1 }.also { table ->
        for (i in B64_ALPHABET.indices) table[B64_ALPHABET[i].code] = i
    }
    private const val CROCKFORD = "0123456789ABCDEFGHJKMNPQRSTVWXYZ"

    data class Sealed(val nonce: String, val ciphertext: String) {
        fun toJson(): JSONObject = JSONObject().put("nonce", nonce).put("ciphertext", ciphertext)
        companion object {
            fun fromJson(o: JSONObject?): Sealed? {
                if (o == null) return null
                val n = o.opt("nonce")
                val c = o.opt("ciphertext")
                if (n !is String || c !is String) return null
                return Sealed(n, c)
            }
        }
    }

    data class KdfParams(
        val algo: String = "argon2id",
        val salt: String,
        val mCost: Int,
        val tCost: Int,
        val pCost: Int,
    ) {
        fun toJson(): JSONObject = JSONObject()
            .put("algo", algo)
            .put("salt", salt)
            .put("m_cost", mCost)
            .put("t_cost", tCost)
            .put("p_cost", pCost)

        companion object {
            fun fromJson(o: JSONObject): KdfParams = KdfParams(
                algo = o.optString("algo", "argon2id"),
                salt = o.optString("salt", ""),
                mCost = o.optInt("m_cost", 0),
                tCost = o.optInt("t_cost", 0),
                pCost = o.optInt("p_cost", 0),
            )

            fun generate(): KdfParams = KdfParams(
                salt = toB64(randomBytes(SALT_LEN)),
                mCost = KDF_M_COST,
                tCost = KDF_T_COST,
                pCost = KDF_P_COST,
            )
        }
    }

    // ------------------------------------------------------------------ bytes

    fun randomBytes(n: Int): ByteArray {
        val out = ByteArray(n)
        rng.nextBytes(out)
        return out
    }

    fun toB64(bytes: ByteArray): String {
        val sb = StringBuilder((bytes.size + 2) / 3 * 4)
        var i = 0
        while (i < bytes.size) {
            val b0 = bytes[i++].toInt() and 0xff
            val b1 = if (i < bytes.size) bytes[i++].toInt() and 0xff else -1
            val b2 = if (i < bytes.size) bytes[i++].toInt() and 0xff else -1
            sb.append(B64_ALPHABET[b0 ushr 2])
            sb.append(B64_ALPHABET[((b0 and 3) shl 4) or (if (b1 >= 0) b1 ushr 4 else 0)])
            sb.append(if (b1 >= 0) B64_ALPHABET[((b1 and 15) shl 2) or (if (b2 >= 0) b2 ushr 6 else 0)] else '=')
            sb.append(if (b2 >= 0) B64_ALPHABET[b2 and 63] else '=')
        }
        return sb.toString()
    }

    fun fromB64(text: String): ByteArray {
        val clean = text.trim()
        val out = java.io.ByteArrayOutputStream(clean.length * 3 / 4)
        var acc = 0
        var bits = 0
        for (c in clean) {
            if (c == '=' || c == '\n' || c == '\r') continue
            val v = if (c.code < 128) B64_DECODE[c.code] else -1
            if (v < 0) throw IllegalArgumentException("Base64 格式无效")
            acc = (acc shl 6) or v
            bits += 6
            if (bits >= 8) {
                bits -= 8
                out.write((acc ushr bits) and 0xff)
            }
        }
        return out.toByteArray()
    }

    fun toHex(bytes: ByteArray): String {
        val chars = CharArray(bytes.size * 2)
        for (i in bytes.indices) {
            val v = bytes[i].toInt() and 0xff
            chars[i * 2] = "0123456789abcdef"[v ushr 4]
            chars[i * 2 + 1] = "0123456789abcdef"[v and 15]
        }
        return String(chars)
    }

    fun constantTimeEquals(a: ByteArray, b: ByteArray): Boolean {
        if (a.size != b.size) return false
        var diff = 0
        for (i in a.indices) diff = diff or (a[i].toInt() xor b[i].toInt())
        return diff == 0
    }

    // ----------------------------------------------------------------- Argon2

    fun validateKdf(kdf: KdfParams) {
        if (kdf.algo != "argon2id") throw VaultException("不支持的密钥派生算法")
        if (kdf.mCost < 8 || kdf.mCost > 1024 * 1024) throw VaultException("密钥派生内存参数无效")
        if (kdf.tCost < 1 || kdf.tCost > 20) throw VaultException("密钥派生迭代参数无效")
        if (kdf.pCost < 1 || kdf.pCost > 16) throw VaultException("密钥派生迭代参数无效")
    }

    /** Argon2id -> 32-byte key. Blocking CPU work: call from a background dispatcher. */
    fun deriveKek(secret: ByteArray, kdf: KdfParams): ByteArray {
        validateKdf(kdf)
        val salt = try { fromB64(kdf.salt) } catch (e: Exception) { throw VaultException("盐值格式无效") }
        if (salt.size < 8) throw VaultException("盐值长度不足")
        val params = Argon2Parameters.Builder(Argon2Parameters.ARGON2_id)
            .withSalt(salt)
            .withParallelism(kdf.pCost)
            .withIterations(kdf.tCost)
            .withMemoryAsKB(kdf.mCost)
            .withVersion(Argon2Parameters.ARGON2_VERSION_13)
            .build()
        val gen = Argon2BytesGenerator()
        gen.init(params)
        val out = ByteArray(KEY_LEN)
        gen.generateBytes(secret, out, 0, out.size)
        return out
    }

    // ------------------------------------------------- XChaCha20-Poly1305

    private fun rotl(v: Int, n: Int): Int = (v shl n) or (v ushr (32 - n))

    private fun quarterRound(s: IntArray, a: Int, b: Int, c: Int, d: Int) {
        s[a] += s[b]; s[d] = rotl(s[d] xor s[a], 16)
        s[c] += s[d]; s[b] = rotl(s[b] xor s[c], 12)
        s[a] += s[b]; s[d] = rotl(s[d] xor s[a], 8)
        s[c] += s[d]; s[b] = rotl(s[b] xor s[c], 7)
    }

    private fun leInt(b: ByteArray, off: Int): Int =
        (b[off].toInt() and 0xff) or ((b[off + 1].toInt() and 0xff) shl 8) or
            ((b[off + 2].toInt() and 0xff) shl 16) or ((b[off + 3].toInt() and 0xff) shl 24)

    /** HChaCha20(key, nonce16) -> 32-byte subkey (draft-irtf-cfrg-xchacha). */
    fun hChaCha20(key: ByteArray, nonce16: ByteArray): ByteArray {
        require(key.size == 32 && nonce16.size == 16)
        val s = IntArray(16)
        s[0] = 0x61707865; s[1] = 0x3320646e; s[2] = 0x79622d32; s[3] = 0x6b206574
        for (i in 0 until 8) s[4 + i] = leInt(key, i * 4)
        for (i in 0 until 4) s[12 + i] = leInt(nonce16, i * 4)
        repeat(10) {
            quarterRound(s, 0, 4, 8, 12)
            quarterRound(s, 1, 5, 9, 13)
            quarterRound(s, 2, 6, 10, 14)
            quarterRound(s, 3, 7, 11, 15)
            quarterRound(s, 0, 5, 10, 15)
            quarterRound(s, 1, 6, 11, 12)
            quarterRound(s, 2, 7, 8, 13)
            quarterRound(s, 3, 4, 9, 14)
        }
        val out = ByteArray(32)
        val words = intArrayOf(s[0], s[1], s[2], s[3], s[12], s[13], s[14], s[15])
        for (i in 0 until 8) {
            out[i * 4] = (words[i] and 0xff).toByte()
            out[i * 4 + 1] = ((words[i] ushr 8) and 0xff).toByte()
            out[i * 4 + 2] = ((words[i] ushr 16) and 0xff).toByte()
            out[i * 4 + 3] = ((words[i] ushr 24) and 0xff).toByte()
        }
        return out
    }

    private fun aeadCipher(encrypt: Boolean, key: ByteArray, nonce24: ByteArray, aad: ByteArray): ChaCha20Poly1305 {
        val subkey = hChaCha20(key, nonce24.copyOfRange(0, 16))
        val n12 = ByteArray(12)
        System.arraycopy(nonce24, 16, n12, 4, 8)
        val cipher = ChaCha20Poly1305()
        cipher.init(encrypt, AEADParameters(KeyParameter(subkey), 128, n12, aad))
        return cipher
    }

    fun sealWithKey(key: ByteArray, plaintext: ByteArray, aad: ByteArray): Sealed {
        if (key.size != KEY_LEN) throw VaultException("密钥长度无效")
        val nonce = randomBytes(NONCE_LEN)
        val cipher = aeadCipher(true, key, nonce, aad)
        val out = ByteArray(cipher.getOutputSize(plaintext.size))
        var len = cipher.processBytes(plaintext, 0, plaintext.size, out, 0)
        len += try {
            cipher.doFinal(out, len)
        } catch (e: Exception) {
            throw VaultException("加密失败")
        }
        return Sealed(toB64(nonce), toB64(out.copyOf(len)))
    }

    fun openWithKey(key: ByteArray, sealed: Sealed, aad: ByteArray): ByteArray {
        val nonce = try { fromB64(sealed.nonce) } catch (e: Exception) { throw VaultException("随机数长度无效") }
        if (nonce.size != NONCE_LEN) throw VaultException("随机数长度无效")
        val ct = try { fromB64(sealed.ciphertext) } catch (e: Exception) { throw VaultException("密文格式无效") }
        if (ct.size < 16) throw VaultException("密文格式无效")
        val cipher = aeadCipher(false, key, nonce, aad)
        val out = ByteArray(cipher.getOutputSize(ct.size))
        var len = cipher.processBytes(ct, 0, ct.size, out, 0)
        len += try {
            cipher.doFinal(out, len)
        } catch (e: Exception) {
            throw VaultException("解密失败（密钥错误或数据已损坏）")
        }
        return out.copyOf(len)
    }

    /** Derive KEK and wrap the 32-byte DEK. Blocking: background dispatcher. */
    fun wrapDek(secret: ByteArray, kdf: KdfParams, dek: ByteArray, aad: ByteArray): Sealed {
        val kek = deriveKek(secret, kdf)
        try {
            return sealWithKey(kek, dek, aad)
        } finally {
            kek.fill(0)
        }
    }

    /** Derive KEK and unwrap the DEK. Blocking: background dispatcher. */
    fun unwrapDek(secret: ByteArray, kdf: KdfParams, sealed: Sealed, aad: ByteArray): ByteArray {
        val kek = deriveKek(secret, kdf)
        try {
            val raw = openWithKey(kek, sealed, aad)
            if (raw.size != DEK_LEN) throw VaultException("密钥长度异常")
            return raw
        } finally {
            kek.fill(0)
        }
    }

    // ------------------------------------------------------- HKDF / HMAC

    fun hmacSha256(key: ByteArray, data: ByteArray): ByteArray {
        val mac = Mac.getInstance("HmacSHA256")
        mac.init(SecretKeySpec(key, "HmacSHA256"))
        return mac.doFinal(data)
    }

    fun hkdfSha256(ikm: ByteArray, salt: ByteArray, info: ByteArray, len: Int): ByteArray {
        val actualSalt = if (salt.isEmpty()) ByteArray(32) else salt
        val prk = hmacSha256(actualSalt, ikm)
        val out = ByteArray(len)
        var t = ByteArray(0)
        var pos = 0
        var counter = 1
        while (pos < len) {
            val mac = Mac.getInstance("HmacSHA256")
            mac.init(SecretKeySpec(prk, "HmacSHA256"))
            mac.update(t)
            mac.update(info)
            mac.update(counter.toByte())
            t = mac.doFinal()
            val take = minOf(t.size, len - pos)
            System.arraycopy(t, 0, out, pos, take)
            pos += take
            counter++
        }
        return out
    }

    // --------------------------------------------------------- Recovery key

    private fun encodeBase32(data: ByteArray): String {
        val sb = StringBuilder()
        var buffer = 0
        var bits = 0
        for (b in data) {
            buffer = (buffer shl 8) or (b.toInt() and 0xff)
            bits += 8
            while (bits >= 5) {
                bits -= 5
                sb.append(CROCKFORD[(buffer ushr bits) and 31])
            }
        }
        if (bits > 0) sb.append(CROCKFORD[(buffer shl (5 - bits)) and 31])
        return sb.toString()
    }

    data class RecoveryKey(val display: String, val raw: ByteArray)

    fun generateRecoveryKey(): RecoveryKey {
        val raw = randomBytes(DEK_LEN)
        val encoded = encodeBase32(raw)
        val groups = mutableListOf<String>()
        var i = 0
        while (i < encoded.length) {
            groups.add(encoded.substring(i, minOf(i + 4, encoded.length)))
            i += 4
        }
        return RecoveryKey(groups.joinToString("-"), raw)
    }

    fun parseRecoveryKey(input: String): ByteArray {
        val cleaned = input.filter { it.isLetterOrDigit() && it.code < 128 }.uppercase()
        if (cleaned.isEmpty()) throw VaultException("请输入恢复密钥")
        var acc = 0
        var bits = 0
        val out = java.io.ByteArrayOutputStream(DEK_LEN)
        for (orig in cleaned) {
            val ch = when (orig) {
                'O' -> '0'
                'I', 'L' -> '1'
                else -> orig
            }
            val value = CROCKFORD.indexOf(ch)
            if (value < 0) throw VaultException("恢复密钥包含无效字符")
            acc = (acc shl 5) or value
            bits += 5
            if (bits >= 8) {
                bits -= 8
                out.write((acc ushr bits) and 0xff)
            }
        }
        val bytes = out.toByteArray()
        if (bytes.size != DEK_LEN) throw VaultException("恢复密钥长度不正确")
        return bytes
    }
}

/** User-facing error carrying a message shown directly in the UI. */
class VaultException(message: String) : Exception(message)
