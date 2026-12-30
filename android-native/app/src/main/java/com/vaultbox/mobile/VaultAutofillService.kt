package com.vaultbox.mobile

import android.app.PendingIntent
import android.app.assist.AssistStructure
import android.app.assist.AssistStructure.ViewNode
import android.content.Intent
import android.os.Build
import android.os.CancellationSignal
import android.service.autofill.AutofillService
import android.service.autofill.Dataset
import android.service.autofill.FillCallback
import android.service.autofill.FillRequest
import android.service.autofill.FillResponse
import android.service.autofill.SaveCallback
import android.service.autofill.SaveInfo
import android.service.autofill.SaveRequest
import android.text.InputType
import android.util.Log
import android.view.autofill.AutofillId
import android.view.autofill.AutofillValue
import android.widget.RemoteViews
import androidx.annotation.RequiresApi
import java.util.Locale

@RequiresApi(Build.VERSION_CODES.O)
data class AutofillField(
    val id: AutofillId,
    val order: Int,
    val hints: List<String>,
    val hintText: String,
    val idEntry: String,
    val inputType: Int,
    val currentValue: String,
    val isPassword: Boolean,
    val isNewPassword: Boolean,
    val isCurrentPassword: Boolean,
    val isTextLike: Boolean,
)

@RequiresApi(Build.VERSION_CODES.O)
data class ParsedAutofillForm(
    val host: String?,
    val packageName: String,
    val fields: List<AutofillField>,
    val username: AutofillField?,
    val oldPassword: AutofillField?,
    val newPassword: AutofillField?,
    val confirmPassword: AutofillField?,
    val loginPassword: AutofillField?,
) {
    val isChangeForm: Boolean get() = oldPassword != null && newPassword != null
    val isLoginForm: Boolean get() = loginPassword != null
}

@RequiresApi(Build.VERSION_CODES.O)
private fun valueTextOf(node: ViewNode): String {
    return try {
        val v = node.autofillValue
        if (v != null && v.isText) v.textValue?.toString() ?: "" else ""
    } catch (_: Exception) {
        ""
    }
}

@RequiresApi(Build.VERSION_CODES.O)
fun parseAutofillStructure(structure: AssistStructure): ParsedAutofillForm? {
    var webDomain = ""
    val fields = ArrayList<AutofillField>()
    var order = 0
    var visited = 0

    fun visit(node: ViewNode) {
        if (visited++ > 6000) return
        if (webDomain.isEmpty()) {
            val wd = node.webDomain
            if (!wd.isNullOrBlank()) webDomain = wd
        }
        val className = node.className?.toString() ?: ""
        val inputType = node.inputType
        val hints = (node.autofillHints ?: emptyArray()).mapNotNull { it?.toString() }.filter { it.isNotBlank() }
        val hintText = (node.hint?.toString() ?: "") + " " + (node.contentDescription?.toString() ?: "")
        val idEntry = node.idEntry?.toString() ?: ""
        val clsText = (inputType and InputType.TYPE_MASK_CLASS) == InputType.TYPE_CLASS_TEXT
        val editLike = className.contains("EditText") || className.contains("AutoCompleteTextView") || clsText || hints.isNotEmpty()
        val autofillId = node.autofillId
        if (autofillId != null && editLike) {
            val variation = inputType and InputType.TYPE_MASK_VARIATION
            val hintJoined = hints.joinToString(" ").lowercase(Locale.ROOT)
            val metaLower = (hintJoined + " " + hintText + " " + idEntry).lowercase(Locale.ROOT)
            val isPassword = hintJoined.contains("password") ||
                variation == InputType.TYPE_TEXT_VARIATION_PASSWORD ||
                variation == InputType.TYPE_TEXT_VARIATION_WEB_PASSWORD ||
                variation == InputType.TYPE_TEXT_VARIATION_VISIBLE_PASSWORD
            val isNewPassword = hintJoined.contains("newpassword") || hintJoined.contains("new-password") ||
                Regex("(^|[^a-z])new[-_ ]?password([^a-z]|$)").containsMatchIn(metaLower)
            val isCurrentPassword = hintJoined.contains("currentpassword") || hintJoined.contains("current-password") ||
                hintJoined.contains("current_password")
            val emailHint = hintJoined.contains("username") || hintJoined.contains("email") ||
                variation == InputType.TYPE_TEXT_VARIATION_EMAIL_ADDRESS ||
                variation == InputType.TYPE_TEXT_VARIATION_WEB_EMAIL_ADDRESS
            val muted = Regex("search|captcha|otp|one-time|verify-code|verification|sms").containsMatchIn(metaLower) && !emailHint
            val isTextLike = !isPassword && !isNewPassword && !muted
            fields.add(
                AutofillField(
                    id = autofillId,
                    order = order,
                    hints = hints,
                    hintText = hintText.trim(),
                    idEntry = idEntry,
                    inputType = inputType,
                    currentValue = valueTextOf(node),
                    isPassword = isPassword,
                    isNewPassword = isPassword && isNewPassword,
                    isCurrentPassword = isPassword && isCurrentPassword,
                    isTextLike = isTextLike,
                ),
            )
            order++
        }
        for (i in 0 until node.childCount) {
            val child = node.getChildAt(i) ?: continue
            visit(child)
        }
    }

    for (i in 0 until structure.windowNodeCount) {
        val root = structure.getWindowNodeAt(i)?.rootViewNode ?: continue
        visit(root)
    }

    val host = normalizeAutofillHost(webDomain)
    val activityPackage = try { structure.activityComponent?.packageName ?: "" } catch (_: Exception) { "" }
    val pws = fields.filter { it.isPassword }
    var oldPw: AutofillField? = null
    var newPw: AutofillField? = null
    var confirmPw: AutofillField? = null
    var loginPw: AutofillField? = null
    val currentHint = pws.firstOrNull { it.isCurrentPassword }
    if (pws.size >= 3) {
        if (currentHint != null) {
            oldPw = currentHint
            val after = pws.filter { it.order > currentHint.order }
            newPw = after.firstOrNull { it.isNewPassword } ?: after.firstOrNull()
            confirmPw = after.firstOrNull { it !== newPw }
        } else {
            oldPw = pws[0]
            newPw = pws[1]
            confirmPw = pws[2]
        }
    } else if (pws.size == 2) {
        if (currentHint != null) {
            oldPw = currentHint
            newPw = pws.firstOrNull { it !== oldPw }
        } else if (!pws[0].isNewPassword && pws[1].isNewPassword) {
            oldPw = pws[0]
            newPw = pws[1]
        }
    } else if (pws.size == 1 && !pws[0].isNewPassword) {
        loginPw = pws[0]
    }

    fun usernameBefore(target: AutofillField?): AutofillField? {
        if (target == null) return null
        val before = fields.filter { it.isTextLike && it.order < target.order }
        if (before.isEmpty()) return null
        val hinted = before.filter {
            val j = it.hints.joinToString(" ").lowercase(Locale.ROOT)
            j.contains("username") || j.contains("email")
        }
        return hinted.lastOrNull() ?: before.lastOrNull()
    }

    val username = if (oldPw != null) usernameBefore(oldPw) else usernameBefore(loginPw)
    return ParsedAutofillForm(
        host = host,
        packageName = activityPackage,
        fields = fields,
        username = username,
        oldPassword = oldPw,
        newPassword = newPw,
        confirmPassword = confirmPw,
        loginPassword = loginPw,
    )
}

@RequiresApi(Build.VERSION_CODES.O)
class VaultAutofillService : AutofillService() {
    private val store: VaultStore
        get() = (application as VaultBoxApp).store

    override fun onFillRequest(request: FillRequest, cancellationSignal: CancellationSignal, callback: FillCallback) {
        try {
            val structure = request.fillContexts.lastOrNull()?.structure
            if (structure == null) {
                callback.onSuccess(null)
                return
            }
            val form = parseAutofillStructure(structure)
            val host = form?.host
            val appPkg = form?.packageName?.trim() ?: ""
            if (form == null || (host == null && appPkg.isEmpty())) {
                callback.onSuccess(null)
                return
            }
            val isApp = host == null
            if (isApp && appPkg == packageName) {
                callback.onSuccess(null)
                return
            }
            val hasTarget = if (form.isChangeForm) form.oldPassword != null else form.isLoginForm
            if (!hasTarget) {
                callback.onSuccess(null)
                return
            }
            if (isApp) {
                if (!store.appAutofillEnabledCached()) {
                    callback.onSuccess(null)
                    return
                }
            } else if (!store.autofillEnabledCached()) {
                callback.onSuccess(null)
                return
            }
            val builder = FillResponse.Builder()
            // Only offer the login-save prompt while unlocked: a locked vault cannot save and
            // prompting to save only to report "locked" afterwards would be confusing.
            val loginSave = store.loginSaveEnabledCached() && store.phase == Phase.VAULT

            if (store.phase != Phase.VAULT) {
                if (!store.hasVault() || store.phase == Phase.SETUP) {
                    callback.onSuccess(null)
                    return
                }
                // Native apps only prompt to unlock when an account is explicitly bound to them,
                // so random apps with a password field do not get a VaultBox prompt.
                if (isApp && !store.hasBoundAppCached(appPkg)) {
                    callback.onSuccess(null)
                    return
                }
                val ids = ArrayList<AutofillId>()
                form.username?.let { ids.add(it.id) }
                if (form.isChangeForm) form.oldPassword?.let { ids.add(it.id) } else form.loginPassword?.let { ids.add(it.id) }
                if (ids.isEmpty()) {
                    callback.onSuccess(null)
                    return
                }
                val presentation = RemoteViews(packageName, R.layout.autofill_dataset).apply {
                    setTextViewText(R.id.autofill_text, "解锁 VaultBox 以自动填充")
                }
                val unlockIntent = Intent(this, MainActivity::class.java).apply {
                    addFlags(Intent.FLAG_ACTIVITY_NEW_TASK or Intent.FLAG_ACTIVITY_SINGLE_TOP)
                    putExtra(MainActivity.EXTRA_AUTOFILL_UNLOCK, true)
                }
                val pi = PendingIntent.getActivity(
                    this,
                    1001,
                    unlockIntent,
                    PendingIntent.FLAG_UPDATE_CURRENT or PendingIntent.FLAG_IMMUTABLE,
                )
                builder.setAuthentication(ids.toTypedArray(), pi.intentSender, presentation)
                if (form.isChangeForm) addChangeSaveInfo(builder, form)
                else if (form.isLoginForm && loginSave) addLoginSaveInfo(builder, form)
                callback.onSuccess(builder.build())
                return
            }

            val matches = if (isApp) store.autofillLookupApp(appPkg) else store.autofillLookup(host!!)
            if (matches.isEmpty()) {
                // No saved account yet: still offer the system "save to VaultBox?" prompt after login
                // so a new login can be saved (mirrors desktop login auto-save).
                if (form.isLoginForm && loginSave) {
                    addLoginSaveInfo(builder, form)
                    callback.onSuccess(builder.build())
                } else {
                    callback.onSuccess(null)
                }
                return
            }
            if (form.isChangeForm) {
                val old = form.oldPassword ?: run { callback.onSuccess(null); return }
                for (m in matches.take(MAX_DATASETS)) {
                    val ds = Dataset.Builder(presentationFor(m))
                    ds.setValue(old.id, AutofillValue.forText(m.password))
                    builder.addDataset(ds.build())
                }
                addChangeSaveInfo(builder, form)
            } else {
                val pw = form.loginPassword ?: run { callback.onSuccess(null); return }
                for (m in matches.take(MAX_DATASETS)) {
                    val ds = Dataset.Builder(presentationFor(m))
                    form.username?.let { ds.setValue(it.id, AutofillValue.forText(m.username)) }
                    ds.setValue(pw.id, AutofillValue.forText(m.password))
                    builder.addDataset(ds.build())
                }
                if (loginSave) addLoginSaveInfo(builder, form)
            }
            callback.onSuccess(builder.build())
        } catch (e: Exception) {
            Log.w(TAG, "onFillRequest failed: ${e.javaClass.simpleName}")
            callback.onFailure("VaultBox 无法处理此表单")
        }
    }

    override fun onSaveRequest(request: SaveRequest, callback: SaveCallback) {
        try {
            val structure = request.fillContexts.lastOrNull()?.structure
            val form = structure?.let { parseAutofillStructure(it) }
            if (form == null) {
                callback.onSuccess()
                return
            }
            if (!form.isChangeForm) {
                if (!form.isLoginForm) {
                    callback.onSuccess()
                    return
                }
                val pw = form.loginPassword?.currentValue ?: ""
                val user = form.username?.currentValue ?: ""
                if (pw.isEmpty()) {
                    callback.onSuccess()
                    return
                }
                val host = form.host ?: ""
                val appPkg = if (host.isEmpty()) form.packageName.trim() else ""
                if (host.isEmpty() && appPkg.isEmpty()) {
                    callback.onSuccess()
                    return
                }
                store.tryAutoLoginSave(
                    domain = host,
                    url = if (host.isNotEmpty()) "https://$host/" else "",
                    packageName = appPkg,
                    title = if (host.isNotEmpty()) host else appLabel(appPkg),
                    username = user,
                    password = pw,
                )
                callback.onSuccess()
                return
            }
            val old = form.oldPassword?.currentValue ?: ""
            val new = form.newPassword?.currentValue ?: ""
            val confirm = form.confirmPassword?.currentValue ?: ""
            val host = form.host ?: ""
            val appPkg = if (host.isEmpty()) form.packageName.trim() else ""
            if (new.isEmpty() || (confirm.isNotEmpty() && confirm != new) || old.isEmpty() || old == new) {
                callback.onSuccess()
                return
            }
            if (host.isEmpty() && appPkg.isEmpty()) {
                callback.onSuccess()
                return
            }
            store.tryAutoPasswordChange(
                itemId = null,
                domain = host,
                url = "",
                username = form.username?.currentValue ?: "",
                oldPassword = old,
                newPassword = new,
                packageName = appPkg,
            )
            callback.onSuccess()
        } catch (e: Exception) {
            Log.w(TAG, "onSaveRequest failed: ${e.javaClass.simpleName}")
            callback.onFailure("VaultBox 处理保存结果失败")
        }
    }

    private fun appLabel(pkg: String): String {
        if (pkg.isEmpty()) return "App"
        return try {
            val ai = packageManager.getApplicationInfo(pkg, 0)
            packageManager.getApplicationLabel(ai).toString().ifBlank { pkg }
        } catch (_: Exception) {
            pkg
        }
    }

    private fun addLoginSaveInfo(builder: FillResponse.Builder, form: ParsedAutofillForm) {
        val pw = form.loginPassword ?: return
        try {
            val ids = ArrayList<AutofillId>()
            var types = SaveInfo.SAVE_DATA_TYPE_PASSWORD
            form.username?.let {
                ids.add(it.id)
                types = types or SaveInfo.SAVE_DATA_TYPE_USERNAME
            }
            ids.add(pw.id)
            // Browsers do not always call AutofillManager.commit() on HTML form submit;
            // save-on-all-views-invisible also fires after the page navigates away on success.
            val saveInfo = SaveInfo.Builder(types, ids.toTypedArray())
                .setFlags(SaveInfo.FLAG_SAVE_ON_ALL_VIEWS_INVISIBLE)
                .build()
            builder.setSaveInfo(saveInfo)
        } catch (e: Exception) {
            Log.w(TAG, "login saveInfo failed: ${e.javaClass.simpleName}")
        }
    }

    private fun presentationFor(m: AutofillMatch): RemoteViews {
        val title = m.title.ifEmpty { "（未命名）" }
        val label = if (m.username.isNotEmpty()) "$title · ${m.username}" else title
        return RemoteViews(packageName, R.layout.autofill_dataset).apply {
            setTextViewText(R.id.autofill_text, label)
        }
    }

    private fun addChangeSaveInfo(builder: FillResponse.Builder, form: ParsedAutofillForm) {
        val old = form.oldPassword ?: return
        val new = form.newPassword ?: return
        try {
            // Browsers do not always call AutofillManager.commit() on HTML form submit;
            // save-on-all-views-invisible also fires after the page navigates away on success.
            val ids = ArrayList<AutofillId>()
            ids.add(old.id)
            ids.add(new.id)
            form.confirmPassword?.let { ids.add(it.id) }
            val saveInfo = SaveInfo.Builder(SaveInfo.SAVE_DATA_TYPE_PASSWORD, ids.toTypedArray())
                .setFlags(SaveInfo.FLAG_SAVE_ON_ALL_VIEWS_INVISIBLE)
                .build()
            builder.setSaveInfo(saveInfo)
        } catch (e: Exception) {
            Log.w(TAG, "saveInfo failed: ${e.javaClass.simpleName}")
        }
    }

    companion object {
        private const val TAG = "VaultBoxAutofill"
        private const val MAX_DATASETS = 12
    }
}
