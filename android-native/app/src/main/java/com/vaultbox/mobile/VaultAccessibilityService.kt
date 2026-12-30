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
        val isBrowser = isBrowserPackage(pkg)
        when (event.eventType) {
            AccessibilityEvent.TYPE_WINDOW_STATE_CHANGED -> hideOverlay()
            AccessibilityEvent.TYPE_VIEW_FOCUSED -> {
                val src = event.source
                if (src != null && src.isEditable) {
                    if (isAddressBar(src)) {
                        hideOverlay()
                    } else {
                        onLoginFieldFocused(src, pkg, isBrowser)
                    }
                } else if (overlay == null) {
                    checkFocusedLoginField(pkg, event.windowId, isBrowser)
                }
            }
            AccessibilityEvent.TYPE_VIEW_CLICKED -> {
                val src = event.source
                if (src != null && src.isEditable && !isAddressBar(src)) {
                    onLoginFieldFocused(src, pkg, isBrowser)
                } else if (!checkFocusedLoginField(pkg, event.windowId, isBrowser)) {
                    if (isBrowser || pkg != focusedPackage) hideOverlay()
                }
            }
            AccessibilityEvent.TYPE_WINDOW_CONTENT_CHANGED -> {
                // Some browsers only report content changes when a web input gains focus (or the
                // page finishes rendering the login form); debounce and inspect the browser window.
                if (overlay == null) {
                    lastContentPkg = pkg
                    lastContentWindowId = event.windowId
                    handler.removeCallbacks(contentCheckRunnable)
                    handler.postDelayed(contentCheckRunnable, 180L)
                }
            }
        }
    }

    private fun runContentCheck() {
        val pkg = lastContentPkg
        if (pkg.isEmpty() || overlay != null) return
        checkFocusedLoginField(pkg, lastContentWindowId, isBrowserPackage(pkg))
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
    private fun checkFocusedLoginField(pkg: String, windowId: Int = -1, isBrowser: Boolean = false): Boolean {
        val root = appRootFor(pkg, windowId) ?: return false
        var focused: AccessibilityNodeInfo? = null
        try {
            focused = root.findFocus(AccessibilityNodeInfo.FOCUS_INPUT)
        } catch (_: Exception) {
        }
        if (focused == null) {
            focused = collectEditableNodes(root).firstOrNull { it.isFocused }
        }
        if (focused != null && focused.isEditable && !isAddressBar(focused)) {
            return onLoginFieldFocused(focused, pkg, isBrowser)
        }
        return false
    }

    private fun isImePackage(pkg: String): Boolean {
        val p = pkg.lowercase(Locale.ROOT)
        return p.contains("inputmethod") || p.contains(".ime") || p.contains("keyboard") ||
            p.contains("sogou") || p.contains("gboard") || p.contains("swiftkey")
    }

    private fun isBrowserPackage(pkg: String): Boolean {
        val p = pkg.lowercase(Locale.ROOT)
        if (p in BROWSER_PACKAGES) return true
        // Vendor system browsers (Honor, ColorOS, Sogou, 360, etc.) are often named *.browser.
        return p.contains("browser") || p.contains("chrome") || p.contains("chromium") ||
            p.contains("firefox") || p == "com.tencent.mtt" || p == "com.ucmobile" ||
            p == "com.ucmobile.intl" || p == "com.google.android.googlequicksearchbox"
    }

    private fun isPasswordNode(node: AccessibilityNodeInfo?): Boolean {
        if (node == null || !node.isEditable) return false
        if (node.isPassword) return true
        val variation = node.inputType and InputType.TYPE_MASK_VARIATION
        if (variation == InputType.TYPE_TEXT_VARIATION_PASSWORD ||
            variation == InputType.TYPE_TEXT_VARIATION_WEB_PASSWORD ||
            variation == InputType.TYPE_TEXT_VARIATION_VISIBLE_PASSWORD
        ) return true
        val hint = ((node.hintText?.toString() ?: "") + " " + (node.contentDescription?.toString() ?: "")).lowercase(Locale.ROOT)
        if (hint.contains("password") || hint.contains("密码")) {
            val looksUser = hint.contains("username") || hint.contains("账号") || hint.contains("帐号") ||
                hint.contains("用户") || hint.contains("邮箱") || hint.contains("手机") || hint.contains("email")
            if (!looksUser) return true
        }
        return false
    }

    private fun isAddressBar(node: AccessibilityNodeInfo): Boolean {
        val id = (node.viewIdResourceName ?: "").lowercase(Locale.ROOT)
        return id.contains("url_bar") || id.contains("urlbar") || id.contains("location_bar") ||
            id.contains("search_box") || id.contains("search_bar") || id.contains("toolbar") ||
            id.contains("omnibox") || id.contains("address")
    }

    private fun passwordNodesIn(root: AccessibilityNodeInfo): List<AccessibilityNodeInfo> =
        collectEditableNodes(root).filter { isPasswordNode(it) && !isAddressBar(it) }

    /** The account / username input immediately preceding [pw] in the same form, if any. */
    private fun usernameForPassword(edits: List<AccessibilityNodeInfo>, pw: AccessibilityNodeInfo): AccessibilityNodeInfo? {
        val idx = edits.indexOfFirst { sameNode(it, pw) }
        if (idx <= 0) return null
        for (i in idx - 1 downTo 0) {
            val n = edits[i]
            if (isAddressBar(n)) continue
            if (isPasswordNode(n)) return null
            val id = (n.viewIdResourceName ?: "").lowercase(Locale.ROOT)
            val hint = ((n.hintText?.toString() ?: "") + " " + (n.contentDescription?.toString() ?: "")).lowercase(Locale.ROOT)
            if (id.contains("search") || id.contains("url_bar") || id.contains("location_bar") ||
                hint.contains("搜索") || hint.contains("search")
            ) continue
            return n
        }
        return null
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
        // Fallback for browsers with custom toolbars / unknown address-bar IDs (Quark, UC,
        // vendor system browsers): scan native toolbar nodes outside the WebView subtree.
        findHostByScanningWindow(root)?.let { return it }
        try {
            val list = windows
            if (list != null) {
                for (w in list) {
                    if (w.type != AccessibilityWindowInfo.TYPE_APPLICATION) continue
                    val r = try { w.root } catch (_: Exception) { null } ?: continue
                    if ((r.packageName?.toString() ?: "") != pkg) continue
                    if (sameNode(r, root)) continue
                    findHostByScanningWindow(r)?.let { return it }
                }
            }
        } catch (_: Exception) {
        }
        return null
    }

    /**
     * Find the current host from the browser's native toolbar (address bar / title bar) without
     * relying on a fixed resource ID. Nodes inside a WebView subtree are skipped so page text is
     * never mistaken for the address bar.
     */
    private fun findHostByScanningWindow(root: AccessibilityNodeInfo): String? {
        val win = Rect()
        try {
            root.getBoundsInScreen(win)
        } catch (_: Exception) {
            return null
        }
        val topLimit = win.top + (win.height() * 0.30f).toInt()
        val bottomLimit = win.bottom - (win.height() * 0.20f).toInt()
        var fallback: String? = null
        val stack = ArrayDeque<AccessibilityNodeInfo>()
        stack.addLast(root)
        var steps = 0
        while (stack.isNotEmpty() && steps < 4000) {
            val n = stack.removeLast()
            steps++
            try {
                val cls = n.className?.toString() ?: ""
                if (cls.contains("WebView", ignoreCase = true)) continue
                val id = (n.viewIdResourceName ?: "").lowercase(Locale.ROOT)
                val looksToolbar = id.contains("url") || id.contains("address") || id.contains("domain") ||
                    id.contains("omnibox") || id.contains("search") || id.contains("title") || id.contains("host")
                val text = (n.text?.toString() ?: "").ifBlank { n.contentDescription?.toString() ?: "" }.trim()
                if (text.isNotEmpty() && text.length <= 160) {
                    val b = Rect()
                    n.getBoundsInScreen(b)
                    val inEdge = b.top <= topLimit || b.top >= bottomLimit || looksToolbar
                    if (inEdge) {
                        val host = extractHostFromAddressText(text)
                        if (host != null) {
                            if (looksToolbar) return host
                            if (fallback == null) fallback = host
                        }
                    }
                }
                for (i in n.childCount - 1 downTo 0) {
                    val c = n.getChild(i) ?: continue
                    stack.addLast(c)
                }
            } catch (_: Exception) {
            }
        }
        return fallback
    }

    private fun appLabel(pkg: String): String {
        return try {
            val info = packageManager.getApplicationInfo(pkg, 0)
            packageManager.getApplicationLabel(info).toString().ifBlank { pkg }
        } catch (_: Exception) {
            pkg
        }
    }

    /**
     * Show the overlay when a login form field (password box OR the username / account box right
     * before it in a single-password login form) gains focus. Returns true when the overlay was
     * (re)shown for a login field.
     */
    private fun onLoginFieldFocused(field: AccessibilityNodeInfo, pkg: String, isBrowser: Boolean): Boolean {
        val root = appRootFor(pkg, field.windowId) ?: run { hideOverlay(); return false }
        val edits = collectEditableNodes(root)
        val pwNodes = edits.filter { isPasswordNode(it) && !isAddressBar(it) }
        if (pwNodes.isEmpty()) {
            hideOverlay()
            return false
        }
        val pw: AccessibilityNodeInfo
        if (isPasswordNode(field)) {
            if (isBrowser) {
                if (pwNodes.size > 1) {
                    val first = pwNodes.firstOrNull()
                    if (first == null || !sameNode(first, field)) {
                        // New-password / confirm fields are never auto-filled.
                        hideOverlay()
                        return false
                    }
                }
                pw = field
            } else {
                // Native change/signup forms with several password fields are handled by the
                // standard AutofillService; the overlay only fills simple login forms.
                if (pwNodes.size != 1) {
                    hideOverlay()
                    return false
                }
                pw = field
            }
        } else {
            // Username / account box: only when the page has a single password box and this field
            // is the account input immediately preceding it (so search boxes / other inputs do
            // not trigger the overlay).
            if (pwNodes.size != 1) {
                hideOverlay()
                return false
            }
            pw = pwNodes[0]
            val u = usernameForPassword(edits, pw)
            if (u == null || !sameNode(u, field)) {
                hideOverlay()
                return false
            }
        }
        val key = if (isBrowser) {
            currentBrowserHost(pkg, root) ?: run { hideOverlay(); return false }
        } else {
            pkg
        }
        focusedPassword = pw
        focusedPackage = pkg
        focusedWindowId = pw.windowId
        focusedHost = key
        focusedApp = !isBrowser
        showStateOverlay()
        return true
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
            usernameForPassword(edits, targetPw)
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
            "com.google.android.googlequicksearchbox",
            "com.microsoft.emmx", "com.microsoft.emmx.beta", "com.microsoft.emmx.dev",
            "com.brave.browser", "org.mozilla.firefox", "org.mozilla.firefox_beta", "org.mozilla.focus",
            "com.sec.android.app.sbrowser", "com.opera.browser", "com.opera.mini.native",
            "com.kiwibrowser.browser", "com.tencent.mtt", "com.ucmobile", "com.ucmobile.intl",
            "com.quark.browser", "com.baidu.browser", "com.baidu.searchbox", "com.android.browser",
            "com.mi.globalbrowser", "com.miui.browser", "com.heytap.browser", "com.coloros.browser",
            "com.oplus.browser", "com.vivo.browser", "com.huawei.browser", "com.hihonor.browser",
            "com.ecosia.android", "com.duckduckgo.mobile.android", "com.vivaldi.browser",
            "com.alpha.browser", "com.sogou.browser", "com.qihoo.browser", "com.qihoo.contents",
            "com.transsion.browser", "com.zte.browser", "com.lenovo.browser",
        )
        private val ADDRESS_BAR_IDS = listOf(
            "url_bar", "location_bar", "mozac_browser_toolbar_url_view", "search_box_text",
            "search_box", "address_bar", "address_text", "browser_url", "search_bar",
            "url_bar_text", "urlbar", "omnibox",
        )
    }
}
