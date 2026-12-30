package com.vaultbox.mobile

import android.os.Build
import org.json.JSONObject
import java.net.DatagramPacket
import java.net.DatagramSocket
import java.net.HttpURLConnection
import java.net.InetAddress
import java.net.NetworkInterface
import java.net.SocketTimeoutException
import java.net.URL

/**
 * Android LAN sync client: discovers the desktop VaultBox over UDP broadcast
 * and performs the pairing handshake / encrypted vault exchange. Wire-compatible
 * with server/lansync.mjs and src-tauri/src/lansync.rs (proto 1).
 * All functions are blocking: call from Dispatchers.IO.
 */
object LanSync {
    const val DISCOVERY_PORT = 17896
    const val DISCOVERY_MAGIC = "VAULTBOX_DISCOVER_V1"
    const val DEFAULT_PORT = 17895

    data class PcInfo(val host: String, val port: Int, val name: String)

    private data class HttpResult(val status: Int, val json: JSONObject?)

    fun deviceName(): String {
        val name = (Build.MANUFACTURER + " " + Build.MODEL).trim()
        return if (name.isEmpty()) "Android" else name
    }

    fun normalizeCode(input: String): String =
        input.uppercase()
            .filter { it in '0'..'9' || it in 'A'..'Z' }
            .replace('O', '0')
            .replace('I', '1')
            .replace('L', '1')

    /** Broadcast a UDP discovery probe and collect desktop replies (about 1.9 s). */
    fun discover(): List<PcInfo> {
        val results = ArrayList<PcInfo>()
        val seen = HashSet<String>()
        try {
            DatagramSocket().use { sock ->
                sock.broadcast = true
                sock.soTimeout = 350
                val probe = DISCOVERY_MAGIC.toByteArray(Charsets.UTF_8)
                val targets = HashSet<String>()
                targets.add("255.255.255.255")
                try {
                    val nis = NetworkInterface.getNetworkInterfaces()
                    while (nis != null && nis.hasMoreElements()) {
                        val ni = nis.nextElement()
                        if (!ni.isUp || ni.isLoopback) continue
                        for (ia in ni.interfaceAddresses) {
                            ia.broadcast?.hostAddress?.let { targets.add(it) }
                        }
                    }
                } catch (_: Exception) {
                }
                for (t in targets) {
                    try {
                        sock.send(DatagramPacket(probe, probe.size, InetAddress.getByName(t), DISCOVERY_PORT))
                    } catch (_: Exception) {
                    }
                }
                val deadline = System.currentTimeMillis() + 1900
                val buf = ByteArray(2048)
                while (System.currentTimeMillis() < deadline) {
                    try {
                        val resp = DatagramPacket(buf, buf.size)
                        sock.receive(resp)
                        val txt = String(resp.data, 0, resp.length, Charsets.UTF_8)
                        val j = JSONObject(txt)
                        if (j.optString("app") != "vaultbox") continue
                        val port = j.optInt("port", 0)
                        val host = resp.address?.hostAddress ?: continue
                        if (port <= 0) continue
                        val key = "$host:$port"
                        if (!seen.add(key)) continue
                        val name = j.optString("name", "电脑").ifEmpty { "电脑" }
                        results.add(PcInfo(host, port, name))
                    } catch (_: SocketTimeoutException) {
                        // keep listening until the deadline
                    } catch (_: Exception) {
                    }
                }
            }
        } catch (_: Exception) {
        }
        return results
    }

    private fun httpJson(url: String, method: String, body: JSONObject?): HttpResult {
        var conn: HttpURLConnection? = null
        try {
            conn = URL(url).openConnection() as HttpURLConnection
            conn.requestMethod = method
            conn.connectTimeout = 6000
            conn.readTimeout = 40_000
            conn.useCaches = false
            conn.instanceFollowRedirects = false
            conn.setRequestProperty("Accept", "application/json")
            if (body != null) {
                val bytes = body.toString().toByteArray(Charsets.UTF_8)
                conn.doOutput = true
                conn.setRequestProperty("Content-Type", "application/json; charset=utf-8")
                conn.setFixedLengthStreamingMode(bytes.size)
                conn.outputStream.use { it.write(bytes) }
            }
            val status = conn.responseCode
            val stream = if (status >= 400) conn.errorStream else conn.inputStream
            val text = stream?.bufferedReader(Charsets.UTF_8)?.use { it.readText() } ?: ""
            val json = try {
                if (text.isBlank()) null else JSONObject(text)
            } catch (_: Exception) {
                null
            }
            return HttpResult(status, json)
        } catch (e: Exception) {
            throw VaultException("无法连接电脑：${e.message ?: e.javaClass.simpleName}")
        } finally {
            conn?.disconnect()
        }
    }

    private fun errorOf(json: JSONObject?, fallback: String): String {
        val e = json?.opt("error")
        return if (e is String && e.isNotEmpty()) e else fallback
    }

    /**
     * Pair with the desktop at host:port using the one-time code and exchange
     * vault data. Returns the desktop's merged vault data; the caller merges it
     * into the local vault and saves.
     */
    fun syncWithPc(host: String, port: Int, codeInput: String, localData: JSONObject): JSONObject {
        val code = normalizeCode(codeInput)
        if (code.length != 8) throw VaultException("配对码应为 8 位（XXXX-XXXX）")
        val base = "http://$host:$port"

        val noncePhone = Crypto.randomBytes(16)
        val noncePhoneB64 = Crypto.toB64(noncePhone)
        val hello = httpJson(
            "$base/vaultbox-sync/hello",
            "POST",
            JSONObject().put("client", deviceName()).put("nonce", noncePhoneB64),
        )
        val helloJson = hello.json
        if (hello.status != 200 || helloJson == null || !helloJson.optBoolean("ok", false)) {
            throw VaultException(errorOf(helloJson, "电脑端拒绝配对，请确认电脑端已开启「手机同步」"))
        }
        val saltB64 = helloJson.optString("salt", "")
        val noncePcB64 = helloJson.optString("noncePC", "")
        val salt: ByteArray
        val noncePc: ByteArray
        try {
            salt = Crypto.fromB64(saltB64)
            noncePc = Crypto.fromB64(noncePcB64)
        } catch (e: Exception) {
            throw VaultException("电脑端握手参数无效")
        }
        if (salt.size != 16 || noncePc.size != 16) throw VaultException("电脑端握手参数无效")
        val kdfRaw = helloJson.optJSONObject("kdf") ?: JSONObject()
        val mCost = kdfRaw.optInt("mCost", 19456).takeIf { it > 0 } ?: 19456
        val tCost = kdfRaw.optInt("tCost", 2).takeIf { it > 0 } ?: 2
        val pCost = kdfRaw.optInt("pCost", 1).takeIf { it > 0 } ?: 1
        if (mCost > 262144 || tCost > 10 || pCost > 8) throw VaultException("电脑端握手参数无效")

        val authKey = try {
            Crypto.deriveKek(code.toByteArray(Charsets.UTF_8), Crypto.KdfParams("argon2id", saltB64, mCost, tCost, pCost))
        } catch (e: Exception) {
            throw VaultException("电脑端握手参数无效")
        }
        val sessionKey = Crypto.hkdfSha256(authKey, noncePhone + noncePc, Crypto.SYNC_INFO, 32)

        val phoneProof = Crypto.toHex(
            Crypto.hmacSha256(authKey, "vaultbox-sync-phone:$noncePcB64:$noncePhoneB64".toByteArray(Charsets.UTF_8)),
        )
        val payload = Crypto.sealWithKey(
            sessionKey,
            JSONObject().put("data", localData).toString().toByteArray(Charsets.UTF_8),
            Crypto.AAD_SYNC,
        )
        val ex = httpJson(
            "$base/vaultbox-sync/exchange",
            "POST",
            JSONObject().put("proof", phoneProof).put("payload", payload.toJson()),
        )
        val exJson = ex.json
        if (ex.status != 200 || exJson == null || !exJson.optBoolean("ok", false)) {
            throw VaultException(errorOf(exJson, "同步失败，请重试"))
        }

        val expectedPc = Crypto.toHex(
            Crypto.hmacSha256(authKey, "vaultbox-sync-pc:$noncePhoneB64:$noncePcB64".toByteArray(Charsets.UTF_8)),
        )
        val gotPc = exJson.optString("proofPC", "")
        if (!Crypto.constantTimeEquals(expectedPc.toByteArray(Charsets.UTF_8), gotPc.toByteArray(Charsets.UTF_8))) {
            throw VaultException("电脑端身份校验失败（请核对配对码后重试）")
        }

        val sealedReply = Crypto.Sealed.fromJson(exJson.optJSONObject("payload"))
            ?: throw VaultException("电脑端返回的数据格式无效")
        val raw = try {
            Crypto.openWithKey(sessionKey, sealedReply, Crypto.AAD_SYNC)
        } catch (e: Exception) {
            throw VaultException("同步数据解密失败，请重试")
        }
        val parsed = try {
            JSONObject(String(raw, Charsets.UTF_8))
        } catch (e: Exception) {
            throw VaultException("电脑端返回的数据格式无效")
        }
        val data = parsed.optJSONObject("data")
        if (data == null || data.optJSONArray("items") == null) throw VaultException("电脑端返回的数据格式无效")
        return data
    }
}
