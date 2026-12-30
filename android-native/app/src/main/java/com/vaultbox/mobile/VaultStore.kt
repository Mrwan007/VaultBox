package com.vaultbox.mobile

import android.content.ClipData
import android.content.ClipboardManager
import android.content.Context
import android.os.Build
import android.os.Handler
import android.os.Looper
import android.os.SystemClock
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.setValue
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.Job
import kotlinx.coroutines.SupervisorJob
import kotlinx.coroutines.delay
import kotlinx.coroutines.launch
import kotlinx.coroutines.sync.Mutex
import kotlinx.coroutines.sync.withLock
import kotlinx.coroutines.withContext
import org.json.JSONObject
import java.io.File
import java.io.FileOutputStream
import java.util.concurrent.CountDownLatch
import java.util.concurrent.TimeUnit
import java.util.concurrent.atomic.AtomicLong

enum class Phase { INIT, SETUP, UNLOCK, VAULT }
enum class SaveState { SAVED, DIRTY, SAVING, ERROR }
enum class ToastKind { OK, ERR, INFO }
data class Toast(val id: Long, val kind: ToastKind, val text: String)
enum class AutoNoticeKind { OK, WARN, ERR }
data class AutoNotice(
    val id: Long,
    val kind: AutoNoticeKind,
    val text: String,
    val changeId: String? = null,
    val canUndo: Boolean = false,
)
data class AutoChangeResult(
    val ok: Boolean,
    val changed: Boolean = false,
    val code: String = "",
    val message: String = "",
    val itemId: String = "",
    val title: String = "",
    val changeId: String = "",
    val updatedAt: String = "",
    val historyCount: Int = 0,
)
data class AutoLoginSaveResult(
    val ok: Boolean,
    val changed: Boolean = false,
    val created: Boolean = false,
    val code: String = "",
    val message: String = "",
    val itemId: String = "",
    val title: String = "",
    val categoryName: String = "",
    val changeId: String = "",
    val updatedAt: String = "",
    val historyCount: Int = 0,
)
data class AutoUndoResult(
    val ok: Boolean,
    val code: String = "",
    val message: String = "",
    val title: String = "",
    val updatedAt: String = "",
)

/**
 * In-memory session + encrypted vault storage (app-private files/vault.vbx)
 * for the native Android app. Vault format and crypto are identical to the
 * desktop Node/Rust backends, so files and LAN sync stay wire-compatible.
 */
class VaultStore(context: Context) {
    private val appContext = context.applicationContext
    private val prefs = appContext.getSharedPreferences("vaultbox", Context.MODE_PRIVATE)
    private val vaultFile = File(appContext.filesDir, "vault.vbx")
    private val scope = CoroutineScope(SupervisorJob() + Dispatchers.Main.immediate)
    private val mainHandler = Handler(Looper.getMainLooper())
    private val saveMutex = Mutex()
    private val toastIds = AtomicLong(0)

    var phase by mutableStateOf(Phase.INIT)
        private set
    var data by mutableStateOf(JSONObject())
        private set
    var via by mutableStateOf("password")
        private set
    var cachedTheme by mutableStateOf(normalizeTheme(prefs.getString("theme", "gold")))
        private set
    var saveState by mutableStateOf(SaveState.SAVED)
        private set
    var saveError by mutableStateOf("")
        private set
    var lastSavedAt by mutableStateOf<String?>(null)
        private set
    var toast by mutableStateOf<Toast?>(null)
        private set
    var autoNotice by mutableStateOf<AutoNotice?>(null)
        private set
    var autofillUnlockHint by mutableStateOf(false)
    var lastActivity: Long = SystemClock.elapsedRealtime()
        private set

    private var dek: ByteArray? = null
    private var saveJob: Job? = null
    private var dirty = false
    private var lockInProgress = false
    private val undoRecords = LinkedHashMap<String, PendingUndo>()
    private val noticeIds = AtomicLong(0)
    private val undoCounter = AtomicLong(0)

    val themeId: String
        get() = if (phase == Phase.VAULT) data.themeId() else cachedTheme

    // ------------------------------------------------------------- lifecycle

    fun init() {
        if (phase != Phase.INIT) return
        phase = if (vaultFile.exists() && vaultFile.length() > 0) Phase.UNLOCK else Phase.SETUP
    }

    fun touch() {
        lastActivity = SystemClock.elapsedRealtime()
    }

    fun checkIdle() {
        if (phase != Phase.VAULT || lockInProgress) return
        val minutes = data.settings().int("autoLockMinutes", 15)
        if (minutes <= 0) return
        if (SystemClock.elapsedRealtime() - lastActivity >= minutes * 60_000L) {
            lastActivity = SystemClock.elapsedRealtime()
            requestLock("长时间无操作，保险库已自动锁定")
        }
    }

    fun lockManual() {
        if (phase == Phase.VAULT) requestLock("保险库已锁定")
    }

    fun backgroundUnlockMinutes(): Int =
        if (phase == Phase.VAULT) data.settings().int("backgroundUnlockMinutes", 5).coerceAtLeast(0) else 5

    fun lockFromBackground(minutes: Int) {
        if (phase != Phase.VAULT) return
        val label = if (minutes == 1) "1 分钟" else "$minutes 分钟"
        requestLock("应用退到后台超过 $label，保险库已自动锁定")
    }

    private fun requestLock(message: String) {
        if (lockInProgress) return
        lockInProgress = true
        scope.launch {
            val ok = flushSave()
            if (!ok) {
                lockInProgress = false
                toast(ToastKind.ERR, "锁定前保存更改失败，已取消锁定。请先解决保存问题（例如磁盘空间不足）后重试。")
                return@launch
            }
            dropSession()
            phase = Phase.UNLOCK
            lockInProgress = false
            toast(ToastKind.INFO, message)
        }
    }

    private fun dropSession() {
        saveJob?.cancel()
        saveJob = null
        dek?.fill(0)
        dek = null
        dirty = false
        data = JSONObject()
        via = "password"
        saveState = SaveState.SAVED
        saveError = ""
        undoRecords.clear()
        autoNotice = null
        AutofillNotifier.cancelChangeNotification(appContext)
    }

    private fun cacheAutofillEnabled(d: JSONObject) {
        val enabled = d.settings().bool("autofillEnabled", true)
        val appEnabled = d.settings().bool("appAutofillEnabled", true)
        val loginSave = d.settings().bool("loginSaveEnabled", true)
        val bound = HashSet<String>()
        for (it in d.items()) {
            if (!isActiveItem(it)) continue
            bound.addAll(itemAutofillPackages(it))
        }
        val editor = prefs.edit()
        if (prefs.getBoolean("autofillEnabled", true) != enabled) editor.putBoolean("autofillEnabled", enabled)
        if (prefs.getBoolean("appAutofillEnabled", true) != appEnabled) editor.putBoolean("appAutofillEnabled", appEnabled)
        if (prefs.getBoolean("loginSaveEnabled", true) != loginSave) editor.putBoolean("loginSaveEnabled", loginSave)
        if (prefs.getStringSet("autofillBoundApps", emptySet()) != bound) editor.putStringSet("autofillBoundApps", bound)
        editor.apply()
    }

    /** Whether login-success auto-save is enabled (cached while locked; default true). */
    fun loginSaveEnabledCached(): Boolean {
        return if (phase == Phase.VAULT) {
            data.settings().bool("loginSaveEnabled", true)
        } else {
            prefs.getBoolean("loginSaveEnabled", true)
        }
    }

    fun hasVault(): Boolean = vaultFile.exists() && vaultFile.length() > 0

    /** Whether browser/web autofill is enabled in the vault settings (cached while locked). */
    fun autofillEnabledCached(): Boolean {
        return if (phase == Phase.VAULT) {
            data.settings().bool("autofillEnabled", true)
        } else {
            prefs.getBoolean("autofillEnabled", true)
        }
    }

    /** Whether native app autofill is enabled in the vault settings (cached while locked). */
    fun appAutofillEnabledCached(): Boolean {
        return if (phase == Phase.VAULT) {
            data.settings().bool("appAutofillEnabled", true)
        } else {
            prefs.getBoolean("appAutofillEnabled", true)
        }
    }

    /** True when at least one active item explicitly binds [packageName] (cached while locked). */
    fun hasBoundAppCached(packageName: String): Boolean {
        val pkg = packageName.trim().lowercase()
        if (pkg.isEmpty()) return false
        return prefs.getStringSet("autofillBoundApps", emptySet())?.contains(pkg) == true
    }

    fun autofillLookup(domain: String): List<AutofillMatch> {
        if (phase != Phase.VAULT) return emptyList()
        if (!autofillEnabledCached()) return emptyList()
        return lookupAutofillItems(data, domain, nowIso())
    }

    fun autofillLookupApp(packageName: String): List<AutofillMatch> {
        if (phase != Phase.VAULT) return emptyList()
        if (!appAutofillEnabledCached()) return emptyList()
        return lookupAutofillItemsForApp(data, packageName, nowIso())
    }

    // ----------------------------------------------------------------- toast

    fun toast(kind: ToastKind, text: String) {
        toast = Toast(toastIds.incrementAndGet(), kind, text)
    }

    fun dismissToast(id: Long) {
        if (toast?.id == id) toast = null
    }

    // -------------------------------------------------------------- envelope

    private fun readEnvelopeFromDisk(): JSONObject {
        if (!vaultFile.exists()) throw VaultException("尚未创建保险库")
        val text = try { vaultFile.readText(Charsets.UTF_8) } catch (e: Exception) {
            throw VaultException("读取保险库文件失败")
        }
        if (text.isEmpty()) throw VaultException("尚未创建保险库")
        val env = try { JSONObject(text) } catch (e: Exception) {
            throw VaultException("保险库文件格式无效或已损坏")
        }
        if (env.str("format") != "vaultbox-vault") throw VaultException("不是有效的 VaultBox 保险库文件")
        val ver = env.opt("version")
        val verNum = when (ver) {
            is Number -> ver.toInt()
            else -> -1
        }
        if (verNum != 1) throw VaultException("不支持的保险库版本: ${if (ver is Number) verNum else env.str("version")}")
        if (env.optJSONObject("pw") == null || env.optJSONObject("recovery") == null || env.optJSONObject("payload") == null) {
            throw VaultException("保险库文件格式无效或已损坏")
        }
        return env
    }

    private fun writeEnvelope(env: JSONObject) {
        val target = vaultFile
        target.parentFile?.mkdirs()
        val tmp = File(target.parentFile, ".vault.vbx.${System.nanoTime()}.tmp")
        try {
            FileOutputStream(tmp).use { out ->
                out.write(env.toString().toByteArray(Charsets.UTF_8))
                out.flush()
                try { out.fd.sync() } catch (_: Exception) {}
            }
        } catch (e: Exception) {
            try { tmp.delete() } catch (_: Exception) {}
            throw VaultException("写入保险库文件失败")
        }
        if (tmp.renameTo(target)) return
        try {
            FileOutputStream(target).use { out ->
                out.write(env.toString().toByteArray(Charsets.UTF_8))
                out.flush()
            }
        } catch (e: Exception) {
            throw VaultException("写入保险库文件失败")
        } finally {
            try { tmp.delete() } catch (_: Exception) {}
        }
    }

    private fun unwrapForMode(env: JSONObject, secret: String, mode: String): ByteArray {
        if (mode == "password") {
            val wrap = env.obj("pw")
            return try {
                Crypto.unwrapDek(
                    secret.toByteArray(Charsets.UTF_8),
                    Crypto.KdfParams.fromJson(wrap.obj("kdf")),
                    wrap.obj("sealed").let { Crypto.Sealed.fromJson(it) ?: throw VaultException("密文格式无效") },
                    Crypto.AAD_DEK,
                )
            } catch (e: VaultException) {
                throw VaultException("主密码错误，请重试")
            } catch (e: Exception) {
                throw VaultException("主密码错误，请重试")
            }
        }
        if (mode != "recovery") throw VaultException("不支持的解锁方式")
        val raw = Crypto.parseRecoveryKey(secret)
        try {
            val wrap = env.obj("recovery")
            return try {
                Crypto.unwrapDek(
                    raw,
                    Crypto.KdfParams.fromJson(wrap.obj("kdf")),
                    wrap.obj("sealed").let { Crypto.Sealed.fromJson(it) ?: throw VaultException("密文格式无效") },
                    Crypto.AAD_DEK,
                )
            } catch (e: VaultException) {
                throw VaultException("恢复密钥不正确，请重试")
            } catch (e: Exception) {
                throw VaultException("恢复密钥不正确，请重试")
            }
        } finally {
            raw.fill(0)
        }
    }

    private fun decryptPayload(env: JSONObject, dek: ByteArray): JSONObject {
        val sealed = Crypto.Sealed.fromJson(env.optJSONObject("payload")) ?: throw VaultException("密文格式无效")
        val raw = try {
            Crypto.openWithKey(dek, sealed, Crypto.AAD_PAYLOAD)
        } catch (e: Exception) {
            throw VaultException("保险库数据解密失败，文件可能已损坏")
        }
        return try {
            JSONObject(String(raw, Charsets.UTF_8))
        } catch (e: Exception) {
            throw VaultException("保险库内容格式无效")
        }
    }

    // ---------------------------------------------------------------- create

    /** Creates the vault and unlocks it. Blocking crypto runs on Dispatchers.Default. */
    suspend fun createVault(vaultName: String, password: String): Crypto.RecoveryKey {
        if (vaultFile.exists() && vaultFile.length() > 0) throw VaultException("保险库已存在，请直接解锁")
        validatePassword(password, "主密码")
        val name = vaultName.trim().let { if (it.isEmpty()) "我的保险库" else it.takeCodePoints(40) }
        return withContext(Dispatchers.Default) {
            val kdfPw = Crypto.KdfParams.generate()
            val kdfRec = Crypto.KdfParams.generate()
            val newDek = Crypto.randomBytes(Crypto.DEK_LEN)
            val recovery = Crypto.generateRecoveryKey()
            val pwSealed = Crypto.wrapDek(password.toByteArray(Charsets.UTF_8), kdfPw, newDek, Crypto.AAD_DEK)
            val recSealed = Crypto.wrapDek(recovery.raw, kdfRec, newDek, Crypto.AAD_DEK)
            recovery.raw.fill(0)
            val newData = Defaults.emptyVaultData(name, nowRfc3339())
            val payload = Crypto.sealWithKey(newDek, newData.toString().toByteArray(Charsets.UTF_8), Crypto.AAD_PAYLOAD)
            val env = JSONObject()
                .put("format", "vaultbox-vault")
                .put("version", 1)
                .put("pw", JSONObject().put("kdf", kdfPw.toJson()).put("sealed", pwSealed.toJson()))
                .put("recovery", JSONObject().put("kdf", kdfRec.toJson()).put("sealed", recSealed.toJson()))
                .put("payload", payload.toJson())
            withContext(Dispatchers.IO) { writeEnvelope(env) }
            dek?.fill(0)
            dek = newDek
            via = "password"
            data = newData
            cacheAutofillEnabled(newData)
            dirty = false
            saveState = SaveState.SAVED
            saveError = ""
            lastSavedAt = nowIso()
            Crypto.RecoveryKey(recovery.display, ByteArray(0))
        }
    }

    fun finishSetup() {
        phase = Phase.VAULT
        touch()
        flushPendingNotice()
    }

    // ---------------------------------------------------------------- unlock

    /** Returns null on success, or a user-facing error message. */
    suspend fun unlock(mode: String, secret: String): String? {
        return try {
            withContext(Dispatchers.Default) {
                val env = withContext(Dispatchers.IO) { readEnvelopeFromDisk() }
                val newDek = unwrapForMode(env, secret, mode)
                val newData = try {
                    decryptPayload(env, newDek)
                } catch (e: Exception) {
                    newDek.fill(0)
                    throw e
                }
                dek?.fill(0)
                dek = newDek
                via = mode
                data = newData
                cacheAutofillEnabled(newData)
                dirty = false
                saveState = SaveState.SAVED
                saveError = ""
                lastSavedAt = newData.obj("meta").str("updatedAt").ifEmpty { null }
                val theme = newData.themeId()
                if (theme != cachedTheme) {
                    cachedTheme = theme
                    prefs.edit().putString("theme", theme).apply()
                }
            }
            phase = Phase.VAULT
            autofillUnlockHint = false
            touch()
            flushPendingNotice()
            null
        } catch (e: VaultException) {
            e.message ?: "解锁失败"
        } catch (e: Exception) {
            e.message ?: "解锁失败"
        }
    }

    // ------------------------------------------------------------ commit/save

    /** Mutates a copy of the vault data and schedules an encrypted save. */
    fun commit(mutate: (JSONObject) -> Unit) {
        if (phase != Phase.VAULT) return
        val next = deepCopy(data)
        mutate(next)
        applyNextData(next, immediateSave = false)
    }

    private fun applyNextData(next: JSONObject, immediateSave: Boolean) {
        val meta = next.obj("meta")
        meta.put("updatedAt", nowIso())
        meta.put("appVersion", APP_VERSION)
        next.put("meta", meta)
        data = next
        val theme = next.themeId()
        if (theme != cachedTheme) {
            cachedTheme = theme
            prefs.edit().putString("theme", theme).apply()
        }
        cacheAutofillEnabled(next)
        dirty = true
        saveState = SaveState.DIRTY
        if (immediateSave) {
            saveJob?.cancel()
            saveJob = null
            scope.launch { saveNow() }
        } else {
            scheduleSave()
        }
    }

    private fun <T> runOnMainSync(block: () -> T): T {
        if (Looper.myLooper() == Looper.getMainLooper()) return block()
        var result: T? = null
        var error: Throwable? = null
        val latch = CountDownLatch(1)
        mainHandler.post {
            try {
                result = block()
            } catch (t: Throwable) {
                error = t
            } finally {
                latch.countDown()
            }
        }
        latch.await(8, TimeUnit.SECONDS)
        error?.let { throw it }
        @Suppress("UNCHECKED_CAST")
        return result as T
    }

    private fun setAutoNotice(kind: AutoNoticeKind, text: String, changeId: String? = null, canUndo: Boolean = false) {
        autoNotice = AutoNotice(noticeIds.incrementAndGet(), kind, text, changeId, canUndo)
    }

    /**
     * When the system notification cannot be posted (Android 13+ permission denied,
     * notifications disabled, or the notification channel turned off), remember the
     * notice so it is shown in-app the next time the vault is open/unlocked.
     */
    private fun persistPendingNotice(kind: AutoNoticeKind, text: String, changeId: String?) {
        try {
            val o = JSONObject().put("kind", kind.name).put("text", text).put("changeId", changeId ?: "")
            prefs.edit().putString("pending_auto_notice", o.toString()).apply()
        } catch (_: Exception) {
        }
    }

    private fun flushPendingNotice() {
        val raw = prefs.getString("pending_auto_notice", null) ?: return
        prefs.edit().remove("pending_auto_notice").apply()
        try {
            val o = JSONObject(raw)
            val kind = when (o.str("kind")) {
                AutoNoticeKind.WARN.name -> AutoNoticeKind.WARN
                AutoNoticeKind.ERR.name -> AutoNoticeKind.ERR
                else -> AutoNoticeKind.OK
            }
            val changeId = o.str("changeId")
            val canUndo = changeId.isNotEmpty() && undoRecords.containsKey(changeId)
            autoNotice = AutoNotice(
                noticeIds.incrementAndGet(),
                kind,
                o.str("text"),
                if (canUndo) changeId else null,
                canUndo,
            )
        } catch (_: Exception) {
        }
    }

    fun dismissAutoNotice(id: Long) {
        if (autoNotice?.id == id) autoNotice = null
    }

    private fun showImmediateToast(text: String) {
        try {
            android.widget.Toast.makeText(appContext, text, android.widget.Toast.LENGTH_LONG).show()
        } catch (_: Exception) {
        }
    }

    // ------------------------------------------------------------- autofill

    /** Bump lastUsedAt / updatedAt when an account is filled via the accessibility overlay. */
    fun markItemUsed(itemId: String) {
        if (itemId.isEmpty()) return
        runCatching {
            runOnMainSync {
                if (phase != Phase.VAULT) return@runOnMainSync
                val next = deepCopy(data)
                val arr = next.arr("items")
                var changed = false
                for (i in 0 until arr.length()) {
                    val o = arr.optJSONObject(i) ?: continue
                    if (o.str("id") == itemId && isActiveItem(o)) {
                        val ts = nextTimestamp(o.str("updatedAt"), nowIso())
                        o.put("lastUsedAt", ts)
                        o.put("updatedAt", ts)
                        changed = true
                        break
                    }
                }
                if (changed) applyNextData(next, immediateSave = false)
            }
        }
    }

    /**
     * Apply a password change detected by the Android autofill save flow.
     * Mirrors the desktop bridge's password_changed operation.
     */
    fun tryAutoPasswordChange(
        itemId: String?,
        domain: String,
        url: String,
        username: String?,
        oldPassword: String,
        newPassword: String,
        packageName: String = "",
    ): AutoChangeResult = runOnMainSync {
        if (phase != Phase.VAULT) {
            val msg = "VaultBox 已锁定，新密码没有保存到保险库"
            setAutoNotice(AutoNoticeKind.WARN, msg)
            showImmediateToast(msg)
            persistPendingNotice(AutoNoticeKind.WARN, msg, null)
            return@runOnMainSync AutoChangeResult(false, code = "locked", message = msg)
        }
        val isWeb = domain.isNotBlank() || url.isNotBlank()
        val enabled = if (isWeb) autofillEnabledCached() else appAutofillEnabledCached()
        if (!enabled) {
            val msg = if (isWeb) "VaultBox 自动填充已关闭，新密码未保存" else "VaultBox App 自动填充已关闭，新密码未保存"
            setAutoNotice(AutoNoticeKind.WARN, msg)
            showImmediateToast(msg)
            return@runOnMainSync AutoChangeResult(false, code = "disabled", message = msg)
        }
        val next = deepCopy(data)
        val outcome = try {
            applyPasswordChange(next, itemId, domain, url, username, oldPassword, newPassword, nowIso(), packageName)
        } catch (e: AutofillOpException) {
            setAutoNotice(AutoNoticeKind.WARN, e.message ?: "无法自动更新密码")
            showImmediateToast(e.message ?: "无法自动更新密码")
            return@runOnMainSync AutoChangeResult(false, code = e.code, message = e.message ?: "")
        } catch (e: Exception) {
            val msg = "无法自动更新密码：${e.message ?: "未知错误"}"
            setAutoNotice(AutoNoticeKind.ERR, msg)
            return@runOnMainSync AutoChangeResult(false, code = "error", message = msg)
        }
        when (outcome) {
            is ChangeOutcome.Unchanged -> AutoChangeResult(
                ok = true, changed = false, itemId = outcome.itemId, title = outcome.title,
            )
            is ChangeOutcome.Changed -> {
                applyNextData(next, immediateSave = true)
                val changeId = "chg-${undoCounter.incrementAndGet()}-${System.currentTimeMillis().toString(36)}"
                undoRecords[changeId] = PendingUndo(changeId, outcome.itemId, outcome.title, outcome.prevItem, outcome.newPassword)
                while (undoRecords.size > MAX_UNDO_RECORDS) {
                    val oldest = undoRecords.keys.firstOrNull() ?: break
                    undoRecords.remove(oldest)
                }
                val safeTitle = outcome.title.ifEmpty { "账号" }
                val msg = "VaultBox 已把「$safeTitle」的密码更新为新密码，旧密码已存入密码历史"
                setAutoNotice(AutoNoticeKind.OK, msg, changeId, true)
                val posted = AutofillNotifier.showChangeNotification(appContext, changeId, safeTitle)
                if (!posted) persistPendingNotice(AutoNoticeKind.OK, msg, changeId)
                AutoChangeResult(
                    ok = true, changed = true, itemId = outcome.itemId, title = outcome.title,
                    changeId = changeId, updatedAt = outcome.updatedAt, historyCount = outcome.historyCount,
                )
            }
        }
    }

    /**
     * Apply a login-successful credential save detected by the Android autofill SaveInfo flow.
     * Mirrors the desktop bridge's save_login operation: update an existing item's password
     * (old password pushed to history) or create a new auto-categorized item.
     */
    fun tryAutoLoginSave(
        domain: String,
        url: String,
        packageName: String,
        title: String,
        username: String,
        password: String,
    ): AutoLoginSaveResult = runOnMainSync {
        if (phase != Phase.VAULT) {
            val msg = "VaultBox 已锁定，登录信息没有保存到保险库"
            setAutoNotice(AutoNoticeKind.WARN, msg)
            showImmediateToast(msg)
            persistPendingNotice(AutoNoticeKind.WARN, msg, null)
            return@runOnMainSync AutoLoginSaveResult(false, code = "locked", message = msg)
        }
        if (!loginSaveEnabledCached()) {
            val msg = "登录自动保存已关闭，登录信息未保存"
            setAutoNotice(AutoNoticeKind.WARN, msg)
            showImmediateToast(msg)
            return@runOnMainSync AutoLoginSaveResult(false, code = "disabled", message = msg)
        }
        val isWeb = domain.isNotBlank() || url.isNotBlank()
        val enabled = if (isWeb) autofillEnabledCached() else appAutofillEnabledCached()
        if (!enabled) {
            val msg = if (isWeb) "VaultBox 自动填充已关闭，登录信息未保存" else "VaultBox App 自动填充已关闭，登录信息未保存"
            setAutoNotice(AutoNoticeKind.WARN, msg)
            showImmediateToast(msg)
            return@runOnMainSync AutoLoginSaveResult(false, code = "disabled", message = msg)
        }
        val next = deepCopy(data)
        val outcome = try {
            applyLoginSave(next, domain, url, username, password, title, nowIso(), packageName)
        } catch (e: AutofillOpException) {
            setAutoNotice(AutoNoticeKind.WARN, e.message ?: "无法保存登录信息")
            showImmediateToast(e.message ?: "无法保存登录信息")
            return@runOnMainSync AutoLoginSaveResult(false, code = e.code, message = e.message ?: "")
        } catch (e: Exception) {
            val msg = "无法保存登录信息：${e.message ?: "未知错误"}"
            setAutoNotice(AutoNoticeKind.ERR, msg)
            return@runOnMainSync AutoLoginSaveResult(false, code = "error", message = msg)
        }
        when (outcome) {
            is LoginSaveOutcome.Unchanged -> {
                applyNextData(next, immediateSave = true)
                AutoLoginSaveResult(ok = true, changed = false, itemId = outcome.itemId, title = outcome.title)
            }
            is LoginSaveOutcome.Updated -> {
                applyNextData(next, immediateSave = true)
                val changeId = "chg-${undoCounter.incrementAndGet()}-${System.currentTimeMillis().toString(36)}"
                undoRecords[changeId] = PendingUndo(changeId, outcome.itemId, outcome.title, outcome.prevItem, outcome.newPassword)
                while (undoRecords.size > MAX_UNDO_RECORDS) {
                    val oldest = undoRecords.keys.firstOrNull() ?: break
                    undoRecords.remove(oldest)
                }
                val safeTitle = outcome.title.ifEmpty { "账号" }
                val msg = "VaultBox 已更新「$safeTitle」的登录密码，旧密码已存入密码历史"
                setAutoNotice(AutoNoticeKind.OK, msg, changeId, true)
                val posted = AutofillNotifier.showLoginUpdatedNotification(appContext, changeId, safeTitle)
                if (!posted) persistPendingNotice(AutoNoticeKind.OK, msg, changeId)
                AutoLoginSaveResult(
                    ok = true, changed = true, created = false, itemId = outcome.itemId, title = outcome.title,
                    changeId = changeId, updatedAt = outcome.updatedAt, historyCount = outcome.historyCount,
                )
            }
            is LoginSaveOutcome.Created -> {
                applyNextData(next, immediateSave = true)
                val changeId = "chg-${undoCounter.incrementAndGet()}-${System.currentTimeMillis().toString(36)}"
                undoRecords[changeId] = PendingUndo(changeId, outcome.itemId, outcome.title, null, password)
                while (undoRecords.size > MAX_UNDO_RECORDS) {
                    val oldest = undoRecords.keys.firstOrNull() ?: break
                    undoRecords.remove(oldest)
                }
                val safeTitle = outcome.title.ifEmpty { "新账号" }
                val cat = outcome.categoryName.ifEmpty { "未分类" }
                val msg = "已保存新账号「$safeTitle」到「$cat」"
                setAutoNotice(AutoNoticeKind.OK, msg, changeId, true)
                val posted = AutofillNotifier.showLoginCreatedNotification(appContext, changeId, safeTitle, outcome.categoryName)
                if (!posted) persistPendingNotice(AutoNoticeKind.OK, msg, changeId)
                AutoLoginSaveResult(
                    ok = true, changed = true, created = true, itemId = outcome.itemId, title = outcome.title,
                    categoryName = outcome.categoryName, changeId = changeId, updatedAt = outcome.updatedAt,
                )
            }
        }
    }

    /** Undo a previous automatic password update (in-memory record, cleared on lock). */
    fun undoAutoChange(changeId: String): AutoUndoResult = runOnMainSync {
        if (phase != Phase.VAULT) {
            val msg = "保险库已锁定，撤销失败：解锁后可在 VaultBox 账号的「密码历史」中找回旧密码"
            setAutoNotice(AutoNoticeKind.WARN, msg)
            showImmediateToast(msg)
            return@runOnMainSync AutoUndoResult(false, code = "locked", message = msg)
        }
        val rec = undoRecords[changeId]
        if (rec == null) {
            val msg = "撤销失败：撤销记录不存在或已过期（保险库锁定后撤销记录会清除）"
            setAutoNotice(AutoNoticeKind.WARN, msg)
            showImmediateToast(msg)
            return@runOnMainSync AutoUndoResult(false, code = "not_found", message = msg)
        }
        val next = deepCopy(data)
        try {
            val title: String
            val updatedAt: String
            val msg: String
            if (rec.prevItem == null) {
                val r = applyUndoCreatedItem(next, rec.itemId, rec.newPassword, nowIso())
                title = r.first
                updatedAt = r.second
                msg = "已撤销：已删除新建账号${if (title.isNotEmpty()) "「$title」" else ""}"
            } else {
                val r = applyUndoToData(next, rec.itemId, rec.prevItem, rec.newPassword, nowIso())
                title = r.first
                updatedAt = r.second
                msg = "已撤销：${if (title.isNotEmpty()) "「$title」的" else "该账号"}密码已恢复为旧密码"
            }
            applyNextData(next, immediateSave = true)
            undoRecords.remove(changeId)
            setAutoNotice(AutoNoticeKind.OK, msg)
            AutofillNotifier.cancelChangeNotification(appContext)
            toast(ToastKind.OK, msg)
            AutoUndoResult(true, message = msg, title = title, updatedAt = updatedAt)
        } catch (e: AutofillOpException) {
            if (e.code == "conflict") undoRecords.remove(changeId)
            val msg = "撤销失败：${e.message ?: "未知错误"}"
            setAutoNotice(AutoNoticeKind.WARN, msg)
            AutofillNotifier.cancelChangeNotification(appContext)
            showImmediateToast(msg)
            AutoUndoResult(false, code = e.code, message = msg)
        }
    }

    private fun scheduleSave() {
        saveJob?.cancel()
        saveJob = scope.launch {
            delay(600)
            saveJob = null
            // Note: never cancel the calling job from inside saveNow(); the timer
            // job clears its own reference before saving.
            saveNow()
        }
    }

    private fun writeData(d: ByteArray, snapshot: JSONObject) {
        val env = readEnvelopeFromDisk()
        env.put("payload", Crypto.sealWithKey(d, snapshot.toString().toByteArray(Charsets.UTF_8), Crypto.AAD_PAYLOAD).toJson())
        writeEnvelope(env)
    }

    /** Saves immediately if there are unsaved changes. Returns true when everything is on disk. */
    suspend fun saveNow(): Boolean {
        return saveMutex.withLock {
            var ok = true
            while (dirty) {
                val snapshot = data
                val d = dek
                if (d == null) { ok = false; break }
                dirty = false
                saveState = SaveState.SAVING
                try {
                    withContext(Dispatchers.IO) { writeData(d, snapshot) }
                    lastSavedAt = nowRfc3339()
                    saveError = ""
                } catch (e: CancellationException) {
                    // Caller was cancelled (e.g. the debounce timer was replaced by a newer
                    // commit). Keep the data dirty so the next save writes it; never report
                    // a cancellation as a save failure.
                    dirty = true
                    saveState = SaveState.DIRTY
                    throw e
                } catch (e: Exception) {
                    dirty = true
                    ok = false
                    saveError = e.message ?: "保存失败"
                    saveState = SaveState.ERROR
                    break
                }
            }
            if (ok && !dirty) saveState = SaveState.SAVED
            ok
        }
    }

    /** Cancels any pending debounce timer and saves immediately. */
    suspend fun flushSave(): Boolean {
        saveJob?.cancel()
        saveJob = null
        return saveNow()
    }

    // ---------------------------------------------------------- change password

    /** Re-wraps the DEK with a new password; returns a new recovery key when regenerated. */
    suspend fun changePassword(oldPassword: String, newPassword: String, regen: Boolean): String? {
        validatePassword(newPassword, "新主密码")
        val d = dek ?: throw VaultException("保险库已锁定，请先解锁")
        return withContext(Dispatchers.Default) {
            val env = withContext(Dispatchers.IO) { readEnvelopeFromDisk() }
            if (via == "password") {
                if (oldPassword.isEmpty()) throw VaultException("请输入当前主密码")
                val check = try {
                    val wrap = env.obj("pw")
                    Crypto.unwrapDek(
                        oldPassword.toByteArray(Charsets.UTF_8),
                        Crypto.KdfParams.fromJson(wrap.obj("kdf")),
                        Crypto.Sealed.fromJson(wrap.obj("sealed")) ?: throw VaultException("x"),
                        Crypto.AAD_DEK,
                    )
                } catch (e: Exception) {
                    throw VaultException("当前主密码不正确")
                }
                val same = Crypto.constantTimeEquals(check, d)
                check.fill(0)
                if (!same) throw VaultException("当前主密码不正确")
            }
            val kdfPw = Crypto.KdfParams.generate()
            val pwSealed = Crypto.wrapDek(newPassword.toByteArray(Charsets.UTF_8), kdfPw, d, Crypto.AAD_DEK)
            env.put("pw", JSONObject().put("kdf", kdfPw.toJson()).put("sealed", pwSealed.toJson()))
            var recoveryKey: String? = null
            if (regen) {
                val kdfRec = Crypto.KdfParams.generate()
                val recovery = Crypto.generateRecoveryKey()
                val recSealed = Crypto.wrapDek(recovery.raw, kdfRec, d, Crypto.AAD_DEK)
                recovery.raw.fill(0)
                env.put("recovery", JSONObject().put("kdf", kdfRec.toJson()).put("sealed", recSealed.toJson()))
                recoveryKey = recovery.display
            }
            withContext(Dispatchers.IO) { writeEnvelope(env) }
            via = "password"
            recoveryKey
        }
    }

    // --------------------------------------------------------------- clipboard

    fun copyText(text: String, seconds: Int) {
        val cm = appContext.getSystemService(Context.CLIPBOARD_SERVICE) as? ClipboardManager
            ?: throw VaultException("无法访问系统剪贴板")
        cm.setPrimaryClip(ClipData.newPlainText("VaultBox", text))
        if (seconds > 0) {
            mainHandler.postDelayed({
                try {
                    if (!cm.hasPrimaryClip()) return@postDelayed
                    val clip = cm.primaryClip ?: return@postDelayed
                    if (clip.itemCount == 0) return@postDelayed
                    val cur = clip.getItemAt(0).coerceToText(appContext)?.toString()
                    if (cur == text) {
                        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.P) {
                            cm.clearPrimaryClip()
                        } else {
                            cm.setPrimaryClip(ClipData.newPlainText("", ""))
                        }
                    }
                } catch (_: Exception) {
                }
            }, seconds * 1000L)
        }
    }

    fun copy(text: String, label: String = "内容") {
        if (text.isEmpty()) {
            toast(ToastKind.INFO, "没有可复制的$label")
            return
        }
        val secs = data.settings().int("clipboardClearSeconds", 20)
        try {
            copyText(text, secs)
            toast(
                ToastKind.OK,
                if (secs > 0) "已复制$label，$secs 秒后自动清除剪贴板" else "已复制$label（未开启自动清除）",
            )
        } catch (e: Exception) {
            toast(ToastKind.ERR, "复制失败：${e.message ?: "未知错误"}")
        }
    }

    companion object {
        const val MIN_PASSWORD_LEN = 10
        const val MAX_PASSWORD_LEN = 1024

        fun validatePassword(password: String, label: String) {
            val len = password.codePointCount(0, password.length)
            if (len < MIN_PASSWORD_LEN) throw VaultException("${label}至少需要 $MIN_PASSWORD_LEN 个字符")
            if (len > MAX_PASSWORD_LEN) throw VaultException("${label}过长")
        }

        fun String.takeCodePoints(n: Int): String {
            val cpCount = codePointCount(0, length)
            if (cpCount <= n) return this
            val end = offsetByCodePoints(0, n)
            return substring(0, end)
        }
    }
}
