package com.vaultbox.mobile

import android.accessibilityservice.AccessibilityService
import android.content.Context
import android.content.Intent
import android.graphics.Color
import android.graphics.PixelFormat
import android.graphics.Rect
import android.graphics.Typeface
import android.graphics.drawable.GradientDrawable
import android.os.Bundle
import android.os.Handler
import android.os.Looper
import android.text.InputType
import android.text.TextUtils
import android.util.Log
import android.view.Gravity
import android.view.View
import android.view.WindowManager
import android.view.accessibility.AccessibilityEvent
import android.view.accessibility.AccessibilityNodeInfo
import android.view.accessibility.AccessibilityWindowInfo
import android.widget.LinearLayout
import android.widget.TextView
import android.widget.Toast
import java.util.ArrayDeque
import java.util.Locale

/**
 * Optional accessibility fallback for browsers: shows a small local overlay
 * bar when a password field is focused and fills the account on tap. It is
 * disabled by default and only handles known browser packages. Screen content
 * is inspected transiently and never stored or sent anywhere.
 */
class VaultAccessibilityService : AccessibilityService() {
    private var windowManager: WindowManager? = null
    private var overlay: View? = null
    private val handler = Handler(Looper.getMainLooper())
    private val hideRunnable = Runnable { hideOverlay() }
    private val contentCheckRunnable = Runnable { runContentCheck() }
    private var focusedPassword: AccessibilityNodeInfo? = null
    private var focusedPackage: String = ""
    private var focusedWindowId: Int = -1
    private var focusedHost: String = ""
    private var focusedApp: Boolean = false
    private var lastContentPkg: String = ""
    private var lastContentWindowId: Int = -1

    private val store: VaultStore
        get() = (application as VaultBoxApp).store

    override fun onServiceConnected() {
        super.onServiceConnected()
        windowManager = getSystemService(Context.WINDOW_SERVICE) as? WindowManager
    }

    override fun onInterrupt() {
        hideOverlay()
    }

    override fun onDestroy() {
        hideOverlay()
        super.onDestroy()
    }

    override fun onAccessibilityEvent(event: AccessibilityEvent?) {
        if (event == null) return
        val pkg = event.packageName?.toString() ?: return
        if (pkg == packageName) {
            // Adding our own TYPE_ACCESSIBILITY_OVERLAY window emits a window-state event
            // for this package; ignore that one so the overlay does not immediately close itself.
            val cls = event.className?.toString() ?: ""
            if (event.eventType == AccessibilityEvent.TYPE_WINDOW_STATE_CHANGED && !cls.contains("LinearLayout")) {
                hideOverlay()
            }
            return
        }
        if (isImePackage(pkg) || pkg == "com.android.systemui" || pkg == "android") return
        val isBrowser = pkg in BROWSER_PACKAGES
        if (!isBrowser) {
            // Native app: only react to password fields; unlock/disabled prompts are only
            // shown for explicitly bound apps, and change/signup forms stay with AutofillService.
            when (event.eventType) {
                AccessibilityEvent.TYPE_WINDOW_STATE_CHANGED -> hideOverlay()
                AccessibilityEvent.TYPE_VIEW_FOCUSED -> {
                    val src = event.source
                    if (src != null && isPasswordNode(src)) onPasswordFocused(src, pkg)
                    else if (src != null && src.isEditable) hideOverlay()
                    else if (overlay == null) checkFocusedPassword(pkg, event.windowId)
                }
                AccessibilityEvent.TYPE_VIEW_CLICKED -> {
                    val src = event.source
                    if (src != null && isPasswordNode(src)) onPasswordFocused(src, pkg)
                    else if (!checkFocusedPassword(pkg, event.windowId) && pkg != focusedPackage) hideOverlay()
                }
            }
            return
        }
        when (event.eventType) {
            AccessibilityEvent.TYPE_VIEW_FOCUSED -> {
                val src = event.source
                if (src != null && isPasswordNode(src)) {
                    onPasswordFocused(src, pkg)
                } else if (src != null && src.isEditable && !isAddressBar(src)) {
                    hideOverlay()
                } else if (overlay == null) {
                    checkFocusedPassword(pkg, event.windowId)
                }
            }
            AccessibilityEvent.TYPE_VIEW_CLICKED -> {
                val src = event.source
                if (src != null && isPasswordNode(src)) {
                    onPasswordFocused(src, pkg)
                } else if (!checkFocusedPassword(pkg, event.windowId)) {
                    hideOverlay()
                }
            }
            AccessibilityEvent.TYPE_WINDOW_CONTENT_CHANGED -> {
                // Some browsers (and Android 15+ web views) only report content changes when a
                // web password field gains focus; debounce and inspect the browser's own window.
                if (overlay == null) {
                    lastContentPkg = pkg
                    lastContentWindowId = event.windowId
                    handler.removeCallbacks(contentCheckRunnable)
                    handler.postDelayed(contentCheckRunnable, 180L)
                }
            }
            AccessibilityEvent.TYPE_WINDOW_STATE_CHANGED -> hideOverlay()
        }
    }

    private fun runContentCheck() {
        val pkg = lastContentPkg
        if (pkg.isEmpty() || overlay != null) return
        checkFocusedPassword(pkg, lastContentWindowId)
    }

    /**
     * Returns the root node of [pkg]'s application window. Do not use rootInActiveWindow
     * directly: when the system autofill suggestion popup or the IME is focused, the active
     * window is the popup (package "android" / IME), not the browser, which previously made
     * the overlay silently disappear on real browsers.
     */
    private fun appRootFor(pkg: String, preferredWindowId: Int = -1): AccessibilityNodeInfo? {
        var best: AccessibilityNodeInfo? = null
        var bestScore = Int.MIN_VALUE
        var bestArea = -1L
        try {
            val list = windows
            if (list != null) {
                for (w in list) {
                    if (w.type != AccessibilityWindowInfo.TYPE_APPLICATION) continue
                    val root = try { w.root } catch (_: Exception) { null } ?: continue
                    val rpkg = root.packageName?.toString() ?: ""
                    if (rpkg != pkg) continue
                    val b = Rect()
                    w.getBoundsInScreen(b)
                    val area = b.width().toLong() * b.height().toLong()
                    var score = 0
                    if (w.id == preferredWindowId) score += 100
                    if (w.isFocused) score += 10
                    if (w.isActive) score += 10
                    if (score > bestScore || (score == bestScore && area > bestArea)) {
                        best = root
                        bestScore = score
                        bestArea = area
                    }
                }
            }
        } catch (_: Exception) {
        }
        if (best != null) return best
        val active = rootInActiveWindow
        return if (active != null && active.packageName?.toString() == pkg) active else null
    }

    /** Inspect the focused input node of [pkg]'s window; used when events carry no source node. */
    private fun checkFocusedPassword(pkg: String, windowId: Int = -1): Boolean {
        val root = appRootFor(pkg, windowId) ?: return false
        var focused: AccessibilityNodeInfo? = null
        try {
            focused = root.findFocus(AccessibilityNodeInfo.FOCUS_INPUT)
        } catch (_: Exception) {
        }
        if (focused == null) {
            focused = collectEditableNodes(root).firstOrNull { it.isFocused }
        }
        if (focused != null && isPasswordNode(focused)) {
            onPasswordFocused(focused, pkg)
            return true
        }
        return false
    }

    private fun isImePackage(pkg: String): Boolean {
        val p = pkg.lowercase(Locale.ROOT)
        return p.contains("inputmethod") || p.contains(".ime") || p.contains("keyboard") ||
            p.contains("sogou") || p.contains("gboard") || p.contains("swiftkey")
    }

    private fun isPasswordNode(node: AccessibilityNodeInfo?): Boolean {
        if (node == null || !node.isEditable) return false
        if (node.isPassword) return true
        val variation = node.inputType and InputType.TYPE_MASK_VARIATION
        return variation == InputType.TYPE_TEXT_VARIATION_PASSWORD ||
            variation == InputType.TYPE_TEXT_VARIATION_WEB_PASSWORD ||
            variation == InputType.TYPE_TEXT_VARIATION_VISIBLE_PASSWORD
    }

    private fun isAddressBar(node: AccessibilityNodeInfo): Boolean {
        val id = (node.viewIdResourceName ?: "").lowercase(Locale.ROOT)
        return id.contains("url_bar") || id.contains("urlbar") || id.contains("location_bar") ||
            id.contains("search_box") || id.contains("search_bar") || id.contains("toolbar") ||
            id.contains("omnibox") || id.contains("address")
    }

    private fun sameNode(a: AccessibilityNodeInfo?, b: AccessibilityNodeInfo?): Boolean {
        if (a == null || b == null) return false
        if (a == b) return true
        val ra = Rect()
        val rb = Rect()
        try {
            a.getBoundsInScreen(ra)
            b.getBoundsInScreen(rb)
        } catch (_: Exception) {
            return false
        }
        return a.windowId == b.windowId && ra == rb && ra.width() > 0 && ra.height() > 0
    }

    private fun collectEditableNodes(root: AccessibilityNodeInfo): List<AccessibilityNodeInfo> {
        val out = ArrayList<AccessibilityNodeInfo>()
        val stack = ArrayDeque<AccessibilityNodeInfo>()
        stack.addLast(root)
        var steps = 0
        while (stack.isNotEmpty() && steps < 5000) {
            val n = stack.removeLast()
            steps++
            try {
                if (n.isEditable) out.add(n)
                for (i in n.childCount - 1 downTo 0) {
                    val c = n.getChild(i) ?: continue
                    stack.addLast(c)
                }
            } catch (_: Exception) {
            }
        }
        return out
    }

    private fun currentBrowserHost(pkg: String, root: AccessibilityNodeInfo): String? {
        for (id in ADDRESS_BAR_IDS) {
            val nodes = try {
                root.findAccessibilityNodeInfosByViewId("$pkg:id/$id")
            } catch (_: Exception) {
                null
            } ?: continue
            for (n in nodes) {
                val t = (n.text?.toString() ?: "").ifBlank { n.contentDescription?.toString() ?: "" }
                val host = extractHostFromAddressText(t)
                if (host != null) return host
            }
        }
        for (n in collectEditableNodes(root)) {
            if (!isAddressBar(n)) continue
            val t = (n.text?.toString() ?: "").ifBlank { n.contentDescription?.toString() ?: "" }
            val host = extractHostFromAddressText(t)
            if (host != null) return host
        }
        return null
    }

    private fun appLabel(pkg: String): String {
        return try {
            val info = packageManager.getApplicationInfo(pkg, 0)
            packageManager.getApplicationLabel(info).toString().ifBlank { pkg }
        } catch (_: Exception) {
            pkg
        }
    }

    private fun onPasswordFocused(node: AccessibilityNodeInfo, pkg: String) {
        val root = appRootFor(pkg, node.windowId) ?: run { hideOverlay(); return }
        val isBrowser = pkg in BROWSER_PACKAGES
        val key = if (isBrowser) {
            currentBrowserHost(pkg, root) ?: run { hideOverlay(); return }
        } else {
            pkg
        }
        val pwNodes = collectEditableNodes(root).filter { isPasswordNode(it) && !isAddressBar(it) }
        if (!isBrowser) {
            // Native change/signup forms with several password fields are handled by the
            // standard AutofillService; the overlay only fills simple login forms.
            if (pwNodes.size != 1) {
                hideOverlay()
                return
            }
        } else if (pwNodes.size > 1) {
            val first = pwNodes.firstOrNull()
            if (first == null || !sameNode(first, node)) {
                // New-password / confirm fields are never auto-filled.
                hideOverlay()
                return
            }
        }
        focusedPassword = node
        focusedPackage = pkg
        focusedWindowId = node.windowId
        focusedHost = key
        focusedApp = !isBrowser
        showStateOverlay()
    }

    private fun openVaultApp(unlockHint: Boolean) {
        try {
            val i = Intent(this, MainActivity::class.java).apply {
                addFlags(Intent.FLAG_ACTIVITY_NEW_TASK or Intent.FLAG_ACTIVITY_SINGLE_TOP)
                if (unlockHint) putExtra(MainActivity.EXTRA_AUTOFILL_UNLOCK, true)
            }
            startActivity(i)
        } catch (_: Exception) {
        }
        hideOverlay()
    }

    private fun showStateOverlay() {
        val s = store
        if (!s.hasVault() || s.phase == Phase.SETUP) {
            hideOverlay()
            return
        }
        if (focusedApp) {
            if (!s.appAutofillEnabledCached()) {
                hideOverlay()
                return
            }
            if (s.phase != Phase.VAULT) {
                if (!s.hasBoundAppCached(focusedPackage)) {
                    hideOverlay()
                    return
                }
                buildOverlay(
                    header = "VaultBox 已锁定",
                    subtitle = "解锁后回到该应用即可填充",
                    rows = listOf(
                        "点按解锁保险库" to { openVaultApp(true) },
                        "关闭" to { hideOverlay() },
                    ),
                )
                return
            }
            val matches = s.autofillLookupApp(focusedPackage)
            if (matches.isEmpty()) {
                hideOverlay()
                return
            }
            val rows = ArrayList<Pair<String, () -> Unit>>()
            for (m in matches.take(5)) {
                val t = m.title.ifEmpty { "（未命名）" }
                val label = if (m.username.isNotEmpty()) "$t · ${m.username}" else t
                rows.add(label to { fillFromOverlay(m) })
            }
            rows.add("关闭" to { hideOverlay() })
            buildOverlay(header = "VaultBox 填充 · ${appLabel(focusedPackage)}", subtitle = "点按账号填入用户名和密码", rows = rows)
            return
        }
        if (!s.autofillEnabledCached()) {
            buildOverlay(
                header = "VaultBox 自动填充已关闭",
                subtitle = null,
                rows = listOf(
                    "打开 VaultBox" to { openVaultApp(false) },
                    "关闭" to { hideOverlay() },
                ),
            )
            return
        }
        if (s.phase != Phase.VAULT) {
            buildOverlay(
                header = "VaultBox 已锁定",
                subtitle = "解锁后回到浏览器即可填充",
                rows = listOf(
                    "点按解锁保险库" to { openVaultApp(true) },
                    "关闭" to { hideOverlay() },
                ),
            )
            return
        }
        val matches = s.autofillLookup(focusedHost)
        if (matches.isEmpty()) {
            buildOverlay(
                header = "此网站没有匹配的已保存账号",
                subtitle = focusedHost,
                rows = listOf("知道了" to { hideOverlay() }),
            )
            return
        }
        val rows = ArrayList<Pair<String, () -> Unit>>()
        for (m in matches.take(5)) {
            val t = m.title.ifEmpty { "（未命名）" }
            val label = if (m.username.isNotEmpty()) "$t · ${m.username}" else t
            rows.add(label to { fillFromOverlay(m) })
        }
        rows.add("关闭" to { hideOverlay() })
        buildOverlay(header = "VaultBox 填充 · $focusedHost", subtitle = "点按账号填入用户名和密码", rows = rows)
    }

    private fun dp(v: Int): Int = (v * resources.displayMetrics.density).toInt()

    private fun buildOverlay(header: String, subtitle: String?, rows: List<Pair<String, () -> Unit>>) {
        hideOverlay()
        val wm = windowManager ?: return
        val root = LinearLayout(this).apply {
            orientation = LinearLayout.VERTICAL
            setPadding(dp(14), dp(10), dp(14), dp(8))
            background = GradientDrawable().apply {
                setColor(0xF21B1914.toInt())
                cornerRadius = dp(14).toFloat()
                setStroke(dp(1).coerceAtLeast(1), 0xFFD4AF37.toInt())
            }
            elevation = dp(8).toFloat()
        }
        val title = TextView(this).apply {
            text = header
            setTextColor(0xFFF5EFE0.toInt())
            textSize = 13f
            setTypeface(typeface, Typeface.BOLD)
            maxLines = 1
            ellipsize = TextUtils.TruncateAt.END
        }
        root.addView(title, LinearLayout.LayoutParams(LinearLayout.LayoutParams.MATCH_PARENT, LinearLayout.LayoutParams.WRAP_CONTENT))
        if (!subtitle.isNullOrEmpty()) {
            val st = TextView(this).apply {
                text = subtitle
                setTextColor(0xFFC3B795.toInt())
                textSize = 11f
                maxLines = 1
                ellipsize = TextUtils.TruncateAt.END
            }
            root.addView(st, LinearLayout.LayoutParams(LinearLayout.LayoutParams.MATCH_PARENT, LinearLayout.LayoutParams.WRAP_CONTENT))
        }
        for ((label, action) in rows) {
            val row = TextView(this).apply {
                text = label
                setTextColor(0xFFE2C153.toInt())
                textSize = 14f
                setPadding(dp(4), dp(9), dp(4), dp(7))
                maxLines = 1
                ellipsize = TextUtils.TruncateAt.END
                setOnClickListener { action() }
            }
            val lp = LinearLayout.LayoutParams(LinearLayout.LayoutParams.MATCH_PARENT, LinearLayout.LayoutParams.WRAP_CONTENT)
            lp.topMargin = dp(2)
            root.addView(row, lp)
        }
        val width = minOf((resources.displayMetrics.widthPixels * 0.86f).toInt(), dp(350))
        val params = WindowManager.LayoutParams(
            width,
            WindowManager.LayoutParams.WRAP_CONTENT,
            WindowManager.LayoutParams.TYPE_ACCESSIBILITY_OVERLAY,
            WindowManager.LayoutParams.FLAG_NOT_FOCUSABLE or WindowManager.LayoutParams.FLAG_NOT_TOUCH_MODAL,
            PixelFormat.TRANSLUCENT,
        ).apply {
            gravity = Gravity.TOP or Gravity.CENTER_HORIZONTAL
            y = dp(72)
        }
        try {
            wm.addView(root, params)
            overlay = root
        } catch (e: Exception) {
            Log.w(TAG, "overlay add failed: ${e.javaClass.simpleName}")
            overlay = null
            return
        }
        handler.removeCallbacks(hideRunnable)
        handler.postDelayed(hideRunnable, 12000L)
    }

    private fun hideOverlay() {
        handler.removeCallbacks(hideRunnable)
        handler.removeCallbacks(contentCheckRunnable)
        val v = overlay
        overlay = null
        focusedPassword = null
        if (v != null) {
            try {
                windowManager?.removeView(v)
            } catch (_: Exception) {
            }
        }
    }

    private fun setNodeText(node: AccessibilityNodeInfo, text: String): Boolean {
        return try {
            node.performAction(AccessibilityNodeInfo.ACTION_FOCUS)
            val args = Bundle().apply {
                putCharSequence(AccessibilityNodeInfo.ACTION_ARGUMENT_SET_TEXT_CHARSEQUENCE, text)
            }
            node.performAction(AccessibilityNodeInfo.ACTION_SET_TEXT, args)
        } catch (_: Exception) {
            false
        }
    }

    private fun fillFromOverlay(match: AutofillMatch) {
        val pkg = focusedPackage
        val root = appRootFor(pkg, focusedWindowId)
        if (root == null) {
            hideOverlay()
            return
        }
        val edits = collectEditableNodes(root)
        val pwNodes = edits.filter { isPasswordNode(it) && !isAddressBar(it) }
        val targetPw = pwNodes.firstOrNull { sameNode(it, focusedPassword) } ?: pwNodes.firstOrNull()
        if (targetPw == null) {
            hideOverlay()
            return
        }
        val userNode: AccessibilityNodeInfo? = if (pwNodes.size == 1) {
            val idx = edits.indexOfFirst { sameNode(it, targetPw) }
            var found: AccessibilityNodeInfo? = null
            if (idx > 0) {
                for (i in idx - 1 downTo 0) {
                    val n = edits[i]
                    if (isPasswordNode(n) || isAddressBar(n)) continue
                    val id = (n.viewIdResourceName ?: "").lowercase(Locale.ROOT)
                    if (id.contains("url_bar") || id.contains("location_bar") || id.contains("search")) continue
                    found = n
                    break
                }
            }
            found
        } else {
            null
        }
        if (userNode != null) setNodeText(userNode, match.username)
        val ok = setNodeText(targetPw, match.password)
        if (ok) {
            store.markItemUsed(match.id)
            hideOverlay()
            try {
                Toast.makeText(this, "VaultBox 已填充「${match.title.ifEmpty { "账号" }}」", Toast.LENGTH_SHORT).show()
            } catch (_: Exception) {
            }
        } else {
            hideOverlay()
            try {
                Toast.makeText(this, "VaultBox 无法写入此输入框，请使用系统自动填充或手动复制", Toast.LENGTH_LONG).show()
            } catch (_: Exception) {
            }
        }
    }

    companion object {
        private const val TAG = "VaultBoxA11y"
        private val BROWSER_PACKAGES = setOf(
            "com.android.chrome", "com.chrome.beta", "com.chrome.dev", "com.chrome.canary",
            "com.android.chromium", "com.google.android.apps.chrome", "org.chromium.chrome",
            "com.microsoft.emmx", "com.microsoft.emmx.beta", "com.microsoft.emmx.dev",
            "com.brave.browser", "org.mozilla.firefox", "org.mozilla.firefox_beta", "org.mozilla.focus",
            "com.sec.android.app.sbrowser", "com.opera.browser", "com.opera.mini.native",
            "com.kiwibrowser.browser", "com.tencent.mtt", "com.UCMobile", "com.quark.browser",
            "com.baidu.browser", "com.android.browser", "com.mi.globalbrowser", "com.heytap.browser",
            "com.vivo.browser", "com.huawei.browser", "com.ecosia.android", "com.duckduckgo.mobile.android",
            "com.vivaldi.browser", "com.alpha.browser",
        )
        private val ADDRESS_BAR_IDS = listOf(
            "url_bar", "location_bar", "mozac_browser_toolbar_url_view", "search_box_text",
            "search_box", "address_bar", "address_text", "browser_url", "search_bar",
            "url_bar_text", "urlbar", "omnibox",
        )
    }
}
