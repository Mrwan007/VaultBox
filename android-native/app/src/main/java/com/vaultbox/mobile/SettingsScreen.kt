package com.vaultbox.mobile

import androidx.activity.compose.BackHandler
import androidx.activity.compose.rememberLauncherForActivityResult
import androidx.activity.result.contract.ActivityResultContracts
import android.content.ComponentName
import android.content.Context
import android.content.Intent
import android.os.Build
import android.provider.Settings
import androidx.compose.foundation.background
import androidx.compose.foundation.border
import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.PaddingValues
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.fillMaxHeight
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.imePadding
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.systemBarsPadding
import androidx.compose.foundation.layout.width
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.foundation.verticalScroll
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.rememberCoroutineScope
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.platform.LocalLifecycleOwner
import androidx.compose.ui.text.font.FontFamily
import androidx.lifecycle.Lifecycle
import androidx.lifecycle.LifecycleEventObserver
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.input.ImeAction
import androidx.compose.ui.text.style.TextAlign
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import kotlinx.coroutines.delay
import kotlinx.coroutines.launch
import org.json.JSONObject

@Composable
fun SettingsScreen(store: VaultStore, data: JSONObject, initialTab: Int, onClose: () -> Unit) {
    val p = LocalPalette.current
    BackHandler { onClose() }
    var tab by remember { mutableStateOf(initialTab.coerceIn(0, 4)) }

    Column(Modifier.fillMaxSize().background(p.backgroundBrush()).systemBarsPadding().imePadding()) {
        TopBarBack("设置", null, "关闭", onClose)
        val tabs = listOf("安全" to "🔒", "外观" to "🎨", "自动填充" to "🪄", "分类与模板" to "🧩", "手机同步" to "📱")
        HorizontalChipRow(Modifier.fillMaxWidth().padding(horizontal = 12.dp, vertical = 8.dp)) {
            tabs.forEachIndexed { i, (name, glyph) ->
                val active = tab == i
                val shape = RoundedCornerShape(p.radius)
                Row(
                    Modifier.clip(shape).background(if (active) p.accentSoft else p.panel2, shape)
                        .border(1.dp, if (active) p.accent.copy(alpha = 0.5f) else p.border, shape)
                        .clickable { tab = i }
                        .padding(horizontal = 12.dp, vertical = 8.dp),
                    verticalAlignment = Alignment.CenterVertically,
                ) {
                    Text(glyph, fontSize = 13.sp)
                    Spacer(Modifier.width(5.dp))
                    Text(name, color = if (active) p.accentStrong else p.text2, fontSize = 13.sp, fontWeight = if (active) FontWeight.SemiBold else FontWeight.Normal)
                }
            }
        }
        Column(
            Modifier.weight(1f).verticalScroll(rememberScrollState()).padding(horizontal = 12.dp).padding(bottom = 28.dp),
            verticalArrangement = Arrangement.spacedBy(12.dp),
        ) {
            when (tab) {
                0 -> SecurityTabContent(store, data)
                1 -> AppearanceTabContent(store, data)
                2 -> AutofillTabContent(store, data)
                3 -> TemplatesTabContent(store, data)
                else -> PhoneSyncTabContent(store, data)
            }
            Hint("手机版数据只保存在本机应用私有目录；仅在同一 Wi-Fi 下与你的电脑直连同步。", modifier = Modifier.padding(top = 4.dp))
        }
    }
}

@Composable
private fun KeyValueRow(t: String, s: String) {
    val p = LocalPalette.current
    Column(Modifier.fillMaxWidth().padding(vertical = 7.dp)) {
        Text(t, color = p.text, fontSize = 14.sp, fontWeight = FontWeight.Medium)
        Spacer(Modifier.height(2.dp))
        Text(s, color = p.muted, fontSize = 12.sp, lineHeight = 18.sp)
    }
}

@Composable
private fun SecurityTabContent(store: VaultStore, data: JSONObject) {
    val p = LocalPalette.current
    val scope = rememberCoroutineScope()
    val s = data.settings()
    var oldPw by remember { mutableStateOf("") }
    var newPw by remember { mutableStateOf("") }
    var confirmPw by remember { mutableStateOf("") }
    var regen by remember { mutableStateOf(true) }
    var busy by remember { mutableStateOf(false) }
    var err by remember { mutableStateOf("") }
    var newKey by remember { mutableStateOf<String?>(null) }
    var keySaved by remember { mutableStateOf(false) }
    var keyCopied by remember { mutableStateOf(false) }

    fun setSetting(key: String, value: Any) {
        store.commit { d ->
            val st = d.obj("settings")
            st.put(key, value)
            d.put("settings", st)
        }
    }

    fun submitChange() {
        if (busy) return
        err = ""
        if (newPw.codePointCount(0, newPw.length) < VaultStore.MIN_PASSWORD_LEN) {
            err = "新主密码至少需要 ${VaultStore.MIN_PASSWORD_LEN} 个字符"
            return
        }
        if (newPw != confirmPw) {
            err = "两次输入的新主密码不一致"
            return
        }
        if (store.via == "password" && oldPw.isEmpty()) {
            err = "请输入当前主密码"
            return
        }
        busy = true
        scope.launch {
            try {
                val rk = store.changePassword(if (store.via == "password") oldPw else "", newPw, regen)
                oldPw = ""
                newPw = ""
                confirmPw = ""
                keySaved = false
                keyCopied = false
                if (rk != null) {
                    newKey = rk
                    store.toast(ToastKind.OK, "主密码已修改，并已生成新的恢复密钥。旧恢复密钥与旧主密码立即失效。")
                } else {
                    newKey = null
                    store.toast(ToastKind.OK, "主密码已修改（仅重新包装数据密钥 DEK，未重新加密全部数据）。旧主密码立即失效。")
                }
            } catch (e: Exception) {
                err = e.message ?: "修改失败"
            } finally {
                busy = false
            }
        }
    }

    LaunchedEffect(keyCopied) {
        if (keyCopied) {
            delay(2000)
            keyCopied = false
        }
    }

    SectionHeading("自动锁定与剪贴板", "所有设置立即生效并加密保存在保险库中。", "🔒")
    PanelBox(Modifier.fillMaxWidth(), p = p, contentPadding = PaddingValues(horizontal = 14.dp, vertical = 10.dp)) {
        Column(Modifier.fillMaxWidth()) {
            Row(verticalAlignment = Alignment.CenterVertically) {
                Column(Modifier.weight(1f)) {
                    Text("无操作自动锁定", color = p.text, fontSize = 14.sp, fontWeight = FontWeight.Medium)
                    Spacer(Modifier.height(3.dp))
                    Text("超过设定时间没有操作时，自动清除内存中的数据密钥并回到解锁界面。", color = p.muted, fontSize = 12.sp, lineHeight = 17.sp)
                }
                Spacer(Modifier.width(10.dp))
                val cur = s.int("autoLockMinutes", 15)
                val opts = listOf(1, 5, 15, 30, 60, 120).map { it.toString() to "$it 分钟" }
                Selector("${cur} 分钟", opts, cur.toString(), { setSetting("autoLockMinutes", it.toInt()) }, Modifier.width(104.dp))
            }
            DividerLine(Modifier.padding(vertical = 10.dp))
            Row(verticalAlignment = Alignment.CenterVertically) {
                Column(Modifier.weight(1f)) {
                    Text("复制后自动清除剪贴板", color = p.text, fontSize = 14.sp, fontWeight = FontWeight.Medium)
                    Spacer(Modifier.height(3.dp))
                    Text("复制密码等敏感内容后，倒计时结束自动清空系统剪贴板；如果期间你复制了别的内容，则不会动你的剪贴板。", color = p.muted, fontSize = 12.sp, lineHeight = 17.sp)
                }
                Spacer(Modifier.width(10.dp))
                val cur = s.int("clipboardClearSeconds", 20)
                val opts = listOf(5 to "5 秒", 10 to "10 秒", 15 to "15 秒", 20 to "20 秒", 30 to "30 秒", 60 to "60 秒", 120 to "120 秒", 0 to "不自动清除（不推荐）")
                val label = opts.firstOrNull { it.first == cur }?.second ?: "$cur 秒"
                Selector(label, opts.map { it.first.toString() to it.second }, cur.toString(), { setSetting("clipboardClearSeconds", it.toInt()) }, Modifier.width(104.dp))
            }
        }
    }

    SectionHeading(
        "修改主密码",
        "VaultBox 采用数据密钥（DEK）体系：修改主密码只会用新密码重新包装 DEK（Argon2id → XChaCha20-Poly1305），不需要重新加密全部数据。",
        "🔑",
    )
    PanelBox(Modifier.fillMaxWidth(), p = p, contentPadding = PaddingValues(14.dp)) {
        Column(Modifier.fillMaxWidth(), verticalArrangement = Arrangement.spacedBy(8.dp)) {
            if (store.via == "recovery") {
                InfoBox("当前会话是通过恢复密钥解锁的，因此重设主密码时无需输入当前主密码。")
            } else {
                Column {
                    FormLabel("当前主密码")
                    PasswordField(oldPw, { oldPw = it }, placeholder = "输入当前主密码", imeAction = ImeAction.Next)
                }
            }
            Column {
                FormLabel("新主密码")
                PasswordField(newPw, { newPw = it }, placeholder = "至少 ${VaultStore.MIN_PASSWORD_LEN} 个字符", imeAction = ImeAction.Next)
                StrengthBar(newPw)
            }
            Column {
                FormLabel("确认新主密码")
                PasswordField(confirmPw, { confirmPw = it }, placeholder = "再次输入新主密码", imeAction = ImeAction.Done, onImeAction = { submitChange() })
            }
            CheckRow(regen, { regen = it }, "同时重新生成恢复密钥（推荐；旧恢复密钥将立即失效，新密钥只显示一次）")
            if (err.isNotEmpty()) ErrorBox(err)
            Row(Modifier.fillMaxWidth()) {
                VButton(
                    if (busy) "正在重新包装数据密钥…" else "修改主密码",
                    { submitChange() },
                    loading = busy,
                    enabled = !busy,
                    leading = "↻",
                )
            }
            val rk = newKey
            if (rk != null) {
                PanelBox(Modifier.fillMaxWidth(), p = p, background = p.panel2, borderColor = p.ok.copy(alpha = 0.45f), contentPadding = PaddingValues(12.dp)) {
                    Column(Modifier.fillMaxWidth(), verticalArrangement = Arrangement.spacedBy(8.dp)) {
                        WarnBox("新的恢复密钥（只显示这一次）：请立即抄写或打印并离线保存。离开本卡片后将不再完整显示。")
                        val shape = RoundedCornerShape(p.radius)
                        Box(Modifier.fillMaxWidth().clip(shape).background(p.panel, shape).border(1.dp, p.border, shape).padding(horizontal = 12.dp, vertical = 12.dp)) {
                            Text(rk, color = p.text, fontSize = 15.sp, lineHeight = 24.sp, letterSpacing = 0.4.sp, fontFamily = FontFamily.Monospace)
                        }
                        VButton(
                            if (keyCopied) "已复制" else "复制新恢复密钥（60 秒后清除）",
                            {
                                try {
                                    store.copyText(rk, 60)
                                    keyCopied = true
                                    store.toast(ToastKind.OK, "新恢复密钥已复制，60 秒后自动清除剪贴板")
                                } catch (e: Exception) {
                                    store.toast(ToastKind.ERR, "复制失败：${e.message ?: "未知错误"}")
                                }
                            },
                            kind = BtnKind.Secondary,
                            small = true,
                            leading = if (keyCopied) "✓" else "⧉",
                        )
                        CheckRow(keySaved, { keySaved = it }, "我已妥善保存新的恢复密钥")
                        if (keySaved) OkBox("已确认保存。可以点击本卡片外任意处继续。")
                    }
                }
            }
        }
    }

    SectionHeading("数据位置与会话", null, "🗄")
    PanelBox(Modifier.fillMaxWidth(), p = p, contentPadding = PaddingValues(horizontal = 14.dp, vertical = 8.dp)) {
        Column(Modifier.fillMaxWidth()) {
            KeyValueRow("数据目录", DATA_DIR_LABEL)
            DividerLine()
            KeyValueRow("保险库文件", VAULT_PATH_LABEL)
            DividerLine()
            KeyValueRow("当前解锁方式", if (store.via == "password") "主密码" else "恢复密钥")
        }
    }
}

@Composable
private fun ThemeMiniPreview(t: Palette) {
    Row(
        Modifier.fillMaxWidth().height(96.dp).clip(RoundedCornerShape(t.radiusLg)).background(t.bg),
    ) {
        Column(
            Modifier.width(58.dp).fillMaxHeight().background(t.sideBg).padding(6.dp),
            verticalArrangement = Arrangement.spacedBy(6.dp),
        ) {
            Row(verticalAlignment = Alignment.CenterVertically) {
                Box(Modifier.size(11.dp).clip(RoundedCornerShape(3.dp)).background(t.accent))
                Spacer(Modifier.width(4.dp))
                Box(Modifier.width(22.dp).height(6.dp).clip(RoundedCornerShape(2.dp)).background(t.sideText.copy(alpha = 0.55f)))
            }
            Box(Modifier.fillMaxWidth().height(9.dp).clip(RoundedCornerShape(2.dp)).background(t.sideActiveBg))
            Box(Modifier.fillMaxWidth(0.82f).height(8.dp).clip(RoundedCornerShape(2.dp)).background(t.sideText.copy(alpha = 0.22f)))
            Box(Modifier.fillMaxWidth(0.9f).height(8.dp).clip(RoundedCornerShape(2.dp)).background(t.sideText.copy(alpha = 0.22f)))
            Box(Modifier.fillMaxWidth(0.6f).height(8.dp).clip(RoundedCornerShape(2.dp)).background(t.sideText.copy(alpha = 0.22f)))
        }
        Column(
            Modifier.weight(1f).fillMaxHeight().padding(8.dp),
            verticalArrangement = Arrangement.spacedBy(6.dp),
        ) {
            Row(verticalAlignment = Alignment.CenterVertically) {
                Box(Modifier.weight(1f).height(13.dp).clip(RoundedCornerShape(3.dp)).background(t.panel))
                Spacer(Modifier.width(6.dp))
                Box(Modifier.width(24.dp).height(13.dp).clip(RoundedCornerShape(3.dp)).background(t.accent))
            }
            Box(Modifier.width(52.dp).height(8.dp).clip(RoundedCornerShape(2.dp)).background(t.text.copy(alpha = 0.5f)))
            repeat(2) {
                Row(verticalAlignment = Alignment.CenterVertically) {
                    Box(Modifier.size(14.dp).clip(RoundedCornerShape(4.dp)).background(t.accent.copy(alpha = 0.22f)))
                    Spacer(Modifier.width(5.dp))
                    Column(Modifier.weight(1f), verticalArrangement = Arrangement.spacedBy(3.dp)) {
                        Box(Modifier.fillMaxWidth(0.7f).height(5.dp).clip(RoundedCornerShape(2.dp)).background(t.text.copy(alpha = 0.4f)))
                        Box(Modifier.fillMaxWidth(0.45f).height(4.dp).clip(RoundedCornerShape(2.dp)).background(t.muted.copy(alpha = 0.55f)))
                    }
                    Spacer(Modifier.width(4.dp))
                    Box(Modifier.width(20.dp).height(9.dp).clip(RoundedCornerShape(2.dp)).background(t.accent.copy(alpha = 0.25f)))
                }
            }
        }
    }
}

@Composable
private fun AppearanceTabContent(store: VaultStore, data: JSONObject) {
    val p = LocalPalette.current
    val activeId = data.themeId()
    val vaultName = data.str("vaultName", "我的保险库")
    var name by remember(vaultName) { mutableStateOf(vaultName) }

    fun saveName() {
        val next = name.trim().let { if (it.codePointCount(0, it.length) > 40) it.substring(0, it.offsetByCodePoints(0, 40)) else it }
        if (next.isEmpty()) {
            store.toast(ToastKind.ERR, "保险库名称不能为空")
            return
        }
        if (next == data.str("vaultName")) return
        store.commit { d -> d.put("vaultName", next) }
        store.toast(ToastKind.OK, "保险库名称已更新")
    }

    SectionHeading("界面风格", "四种风格全部内置，点选即可立即切换。选择会加密保存在保险库中；解锁界面会沿用上次使用的风格。", "🎨")
    for (t in ALL_PALETTES) {
        val active = activeId == t.id
        PanelBox(
            Modifier.fillMaxWidth().clip(RoundedCornerShape(p.radiusLg)).clickable {
                if (!active) {
                    store.commit { d ->
                        val st = d.obj("settings")
                        st.put("theme", t.id)
                        d.put("settings", st)
                    }
                    store.toast(ToastKind.OK, "界面风格已切换为「${t.name}」")
                }
            },
            p = p,
            background = p.panel.copy(alpha = if (p.gradientBg) 0.72f else 1f),
            borderColor = if (active) p.accent else p.border,
            contentPadding = PaddingValues(12.dp),
        ) {
            Column(Modifier.fillMaxWidth(), verticalArrangement = Arrangement.spacedBy(6.dp)) {
                ThemeMiniPreview(t)
                Row(verticalAlignment = Alignment.CenterVertically) {
                    Text(t.name, color = p.text, fontSize = 15.sp, fontWeight = FontWeight.Bold)
                    Spacer(Modifier.weight(1f))
                    if (active) Text("✓ 使用中", color = p.accentStrong, fontSize = 12.sp, fontWeight = FontWeight.SemiBold)
                    else Text(t.mood, color = p.muted, fontSize = 12.sp)
                }
                Text(t.tagline, color = p.text2, fontSize = 12.sp, fontWeight = FontWeight.Medium)
                Text(t.desc, color = p.muted, fontSize = 12.sp, lineHeight = 18.sp)
            }
        }
    }

    SectionHeading("保险库名称", "显示在侧边栏顶部。最多 40 个字符，允许中文。", "💾")
    PanelBox(Modifier.fillMaxWidth(), p = p, contentPadding = PaddingValues(14.dp)) {
        Column(Modifier.fillMaxWidth(), verticalArrangement = Arrangement.spacedBy(8.dp)) {
            AppTextField(name, { name = it }, placeholder = "保险库名称", maxLength = 40, imeAction = ImeAction.Done, onImeAction = { saveName() })
            Row(verticalAlignment = Alignment.CenterVertically) {
                Hint("名称更改后立即保存到本机保险库。", modifier = Modifier.weight(1f))
                VButton("保存名称", { saveName() }, small = true, enabled = name.trim().isNotEmpty() && name.trim() != vaultName)
            }
        }
    }
}

// --------------------------------------------------------------- autofill tab

private const val AUTOFILL_SERVICE_CLASS = "com.vaultbox.mobile.VaultAutofillService"
private const val ACCESSIBILITY_SERVICE_CLASS = "com.vaultbox.mobile.VaultAccessibilityService"

private fun isAutofillServiceEnabled(ctx: Context): Boolean {
    if (Build.VERSION.SDK_INT < Build.VERSION_CODES.O) return false
    val raw = try {
        Settings.Secure.getString(ctx.contentResolver, "autofill_service") ?: ""
    } catch (_: Exception) {
        ""
    }
    if (raw.isEmpty()) return false
    val target = "$AUTOFILL_SERVICE_CLASS"
    return raw.split(':').any { entry ->
        val cn = ComponentName.unflattenFromString(entry.trim())
        cn != null && cn.packageName == ctx.packageName && cn.className == target
    }
}

private fun isAccessibilityServiceEnabled(ctx: Context): Boolean {
    val raw = try {
        Settings.Secure.getString(ctx.contentResolver, Settings.Secure.ENABLED_ACCESSIBILITY_SERVICES) ?: ""
    } catch (_: Exception) {
        ""
    }
    if (raw.isEmpty()) return false
    val target = "$ACCESSIBILITY_SERVICE_CLASS"
    return raw.split(':').any { entry ->
        val cn = ComponentName.unflattenFromString(entry.trim())
        cn != null && cn.packageName == ctx.packageName && cn.className == target
    }
}

@Composable
private fun AutofillTabContent(store: VaultStore, data: JSONObject) {
    val p = LocalPalette.current
    val ctx = LocalContext.current
    val s = data.settings()
    val enabled = s.bool("autofillEnabled", true)
    val appEnabled = s.bool("appAutofillEnabled", true)
    val loginSave = s.bool("loginSaveEnabled", true)
    val lifecycleOwner = LocalLifecycleOwner.current
    var statusTick by remember { mutableStateOf(0) }
    var notifStatus by remember { mutableStateOf(AutofillNotifier.notificationStatus(ctx)) }
    androidx.compose.runtime.DisposableEffect(lifecycleOwner) {
        val obs = LifecycleEventObserver { _, event ->
            if (event == Lifecycle.Event.ON_RESUME) {
                statusTick++
                notifStatus = AutofillNotifier.notificationStatus(ctx)
            }
        }
        lifecycleOwner.lifecycle.addObserver(obs)
        onDispose { lifecycleOwner.lifecycle.removeObserver(obs) }
    }
    val serviceOn = remember(statusTick) { isAutofillServiceEnabled(ctx) }
    val a11yOn = remember(statusTick) { isAccessibilityServiceEnabled(ctx) }

    val notifPermLauncher = rememberLauncherForActivityResult(ActivityResultContracts.RequestPermission()) { granted ->
        notifStatus = AutofillNotifier.notificationStatus(ctx)
        if (granted) store.toast(ToastKind.OK, "已允许通知，自动改密 / 登录保存后会显示可撤销提示")
    }

    fun setSetting(key: String, value: Any) {
        store.commit { d ->
            val st = d.obj("settings")
            st.put(key, value)
            d.put("settings", st)
        }
    }

    SectionHeading("自动填充开关", "网页与手机 App 各有一个独立开关，可分别控制是否提示填充和自动更新密码；设置会加密保存在保险库中，锁定状态也会记住。", "🪄")
    PanelBox(Modifier.fillMaxWidth(), p = p, contentPadding = PaddingValues(horizontal = 14.dp, vertical = 10.dp)) {
        Column(Modifier.fillMaxWidth()) {
            CheckRow(enabled, { on ->
                setSetting("autofillEnabled", on)
                store.toast(ToastKind.OK, if (on) "网页自动填充已开启" else "网页自动填充已关闭（已锁定状态也会记住）")
            }, "网页自动填充（浏览器中的登录 / 改密表单）")
            DividerLine(Modifier.padding(vertical = 10.dp))
            CheckRow(appEnabled, { on ->
                setSetting("appAutofillEnabled", on)
                store.toast(ToastKind.OK, if (on) "App 自动填充已开启" else "App 自动填充已关闭（已锁定状态也会记住）")
            }, "App 自动填充（手机应用中的登录 / 改密表单）")
            DividerLine(Modifier.padding(vertical = 10.dp))
            CheckRow(loginSave, { on ->
                setSetting("loginSaveEnabled", on)
                store.toast(ToastKind.OK, if (on) "登录成功后自动保存已开启" else "登录成功后自动保存已关闭")
            }, "登录成功后自动保存 / 更新账号")
            Spacer(Modifier.height(6.dp))
            Hint("App 自动填充需要先在条目编辑页的「自动填充 App」中选择对应应用；未手动绑定时，若 App 包名包含条目网址域名的主体词（例如 taobao.com → com.taobao.taobao）也会自动匹配。两个开关同时作用于系统自动填充服务和可选的辅助填充（无障碍）。登录自动保存对网页与 App 都生效：登录成功后系统弹出「保存到 VaultBox？」，点「保存」后同网站 / 同 App 且同用户名的账号会更新密码（旧密码进入密码历史），新账号自动分类并带出模板字段，可在通知中撤销。")
            DividerLine(Modifier.padding(vertical = 10.dp))
            Row(verticalAlignment = Alignment.CenterVertically) {
                Column(Modifier.weight(1f)) {
                    Text("退到后台后自动锁定", color = p.text, fontSize = 14.sp, fontWeight = FontWeight.Medium)
                    Spacer(Modifier.height(3.dp))
                    Text("切到后台超过设定时间后自动锁定保险库；设为「永不」则仅在无操作超时或手动锁定时锁定。", color = p.muted, fontSize = 12.sp, lineHeight = 17.sp)
                }
                Spacer(Modifier.width(10.dp))
                val cur = s.int("backgroundUnlockMinutes", 5).coerceAtLeast(0)
                val opts = listOf(1, 5, 15, 30).map { it.toString() to "$it 分钟" } +
                    listOf("0" to "永不")
                val label = if (cur == 0) "永不" else "$cur 分钟"
                Selector(label, opts, cur.toString(), { setSetting("backgroundUnlockMinutes", it.toInt()) }, Modifier.width(96.dp))
            }
        }
    }

    SectionHeading("网页登录没反应？先看这里", "系统自动填充由浏览器决定何时调用 VaultBox；以下情况浏览器根本不会通知 VaultBox，所以不会出现候选，也不会弹出保存提示。", "🌐")
    PanelBox(Modifier.fillMaxWidth(), p = p, contentPadding = PaddingValues(14.dp)) {
        Column(Modifier.fillMaxWidth(), verticalArrangement = Arrangement.spacedBy(6.dp)) {
            Text("① 只支持 https:// 页面（Chrome / Edge 等 Chromium 内核浏览器的限制）", color = p.text, fontSize = 13.sp, fontWeight = FontWeight.SemiBold)
            Text("访问 http:// 开头的网站时，系统不会把登录 / 改密表单交给任何第三方密码管理器，因此既不会自动填充，也不会弹出「保存到 VaultBox」。这是浏览器的安全限制，VaultBox 无法通过设置绕过。请改用 https:// 网站，或开启下方「辅助填充（无障碍）」来手动点按填入。", color = p.muted, fontSize = 12.sp, lineHeight = 17.sp)
            Text("② Chrome 135 及以上需要允许第三方自动填充", color = p.text, fontSize = 13.sp, fontWeight = FontWeight.SemiBold)
            Text("在 Chrome 菜单 → 设置 → 自动填充服务中，把「使用其他服务自动填充」设为开启（不要选「使用 Chrome 自带的密码管理工具」）。否则 Chrome 会只使用自带密码管理，完全不调用 VaultBox；Edge 等 Chromium 浏览器同理。", color = p.muted, fontSize = 12.sp, lineHeight = 17.sp)
            Text("③ 夸克 / UC / 手机自带浏览器等通常不接入系统自动填充", color = p.text, fontSize = 13.sp, fontWeight = FontWeight.SemiBold)
            Text("这些浏览器多数不会触发 Android 的自动填充服务。请开启下方「可选：辅助填充（无障碍）」：聚焦登录页面的密码输入框后，屏幕顶部会出现 VaultBox 小条，点一下账号即可填入用户名和密码（对 http:// 和 https:// 页面都有效）。", color = p.muted, fontSize = 12.sp, lineHeight = 17.sp)
            Text("④ 辅助填充不能代替「登录自动保存」", color = p.text, fontSize = 13.sp, fontWeight = FontWeight.SemiBold)
            Text("系统「保存到 VaultBox？」提示只在 https:// 页面且由系统自动填充触发时才会出现。http:// 网站或仅靠无障碍辅助填充时，浏览器不允许读取你在页面上新输入的密码；在 http 网站修改密码后，请在 VaultBox 中手动编辑账号更新密码（旧密码会进入密码历史）。", color = p.muted, fontSize = 12.sp, lineHeight = 17.sp)
        }
    }

    SectionHeading("系统自动填充服务", "Android 8.0+ 的标准自动填充。开启后，在浏览器或手机 App 的账号/密码输入框获得焦点时，系统会弹出 VaultBox 的账号候选项，解锁状态直接填充，锁定状态会引导先解锁。", "🤖")
    PanelBox(Modifier.fillMaxWidth(), p = p, contentPadding = PaddingValues(14.dp)) {
        Column(Modifier.fillMaxWidth(), verticalArrangement = Arrangement.spacedBy(8.dp)) {
            Row(verticalAlignment = Alignment.CenterVertically) {
                Text("VaultBox 自动填充服务", color = p.text, fontSize = 14.sp, fontWeight = FontWeight.Medium, modifier = Modifier.weight(1f))
                Chip(
                    if (serviceOn) "已开启" else "未开启",
                    if (serviceOn) p.ok else p.muted,
                    if (serviceOn) p.ok.copy(alpha = 0.14f) else p.panel3,
                    if (serviceOn) p.ok.copy(alpha = 0.4f) else p.border,
                )
            }
            Hint("改密表单同样生效：在网站上把旧密码改成新密码并提交成功后，VaultBox 会自动把保险库中对应账号的密码更新为新密码，旧密码存入「密码历史」，并给出带「撤销」按钮的通知；在应用内也会显示撤销提示。")
            Row(horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                VButton(
                    if (serviceOn) "更换/查看系统自动填充设置" else "去系统设置开启自动填充",
                    {
                        try {
                            val intent = if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) {
                                Intent(Settings.ACTION_REQUEST_SET_AUTOFILL_SERVICE, android.net.Uri.parse("package:${ctx.packageName}"))
                            } else {
                                Intent(Settings.ACTION_SETTINGS)
                            }
                            ctx.startActivity(intent)
                        } catch (e: Exception) {
                            try {
                                ctx.startActivity(Intent(Settings.ACTION_SETTINGS))
                            } catch (_: Exception) {
                                store.toast(ToastKind.ERR, "无法打开系统设置")
                            }
                        }
                    },
                    small = true,
                )
                VButton("刷新状态", { statusTick++ }, kind = BtnKind.Secondary, small = true)
            }
            Hint("也可以手动在「系统设置 → 密码、通行密钥与账号 → 自动填充服务」中选择 VaultBox。")
        }
    }

    SectionHeading("可选：辅助填充（无障碍）", "默认关闭。浏览器不支持系统自动填充（夸克、UC、手机自带浏览器等）或访问 http:// 网站时使用：聚焦密码框后在屏幕顶部小条里点账号，即可填入用户名和密码。不依赖自动填充服务，不能自动读取新输入的密码（不提供登录自动保存）。不读取、不保存、不上传页面内容。", "♿")
    PanelBox(Modifier.fillMaxWidth(), p = p, contentPadding = PaddingValues(14.dp)) {
        Column(Modifier.fillMaxWidth(), verticalArrangement = Arrangement.spacedBy(8.dp)) {
            Row(verticalAlignment = Alignment.CenterVertically) {
                Text("VaultBox 辅助填充服务", color = p.text, fontSize = 14.sp, fontWeight = FontWeight.Medium, modifier = Modifier.weight(1f))
                Chip(
                    if (a11yOn) "已开启" else "未开启",
                    if (a11yOn) p.ok else p.muted,
                    if (a11yOn) p.ok.copy(alpha = 0.14f) else p.panel3,
                    if (a11yOn) p.ok.copy(alpha = 0.4f) else p.border,
                )
            }
            Hint("无障碍服务权限较高，因此 VaultBox 不会自动开启它，只在你手动确认后生效；可随时在系统无障碍设置中关闭。")
            Row(horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                VButton(
                    if (a11yOn) "打开系统无障碍设置" else "去开启辅助填充",
                    {
                        try {
                            ctx.startActivity(Intent(Settings.ACTION_ACCESSIBILITY_SETTINGS))
                        } catch (_: Exception) {
                            store.toast(ToastKind.ERR, "无法打开系统无障碍设置")
                        }
                    },
                    kind = BtnKind.Secondary,
                    small = true,
                )
                VButton("刷新状态", { statusTick++ }, kind = BtnKind.Secondary, small = true)
            }
        }
    }

    val nStatus = notifStatus
    val nAllowed = nStatus == AutofillNotifier.Status.ALLOWED
    val nLabel = when (nStatus) {
        AutofillNotifier.Status.ALLOWED -> "已允许"
        AutofillNotifier.Status.PERMISSION_DENIED -> "未授权通知权限"
        AutofillNotifier.Status.DISABLED -> "系统通知已关闭"
        AutofillNotifier.Status.CHANNEL_DISABLED -> "通知渠道被关闭"
    }
    SectionHeading("改密 / 登录保存通知", "自动更新密码或登录成功后保存账号时，VaultBox 会发送一条本机通知（带「撤销」按钮），并在应用内顶部显示同样可撤销的提示。Android 13+ 需要通知权限；未授权或通知被关闭时系统通知不会出现，提示会保留并在下次打开 VaultBox 时在顶部显示。", "🔔")
    PanelBox(Modifier.fillMaxWidth(), p = p, contentPadding = PaddingValues(14.dp)) {
        Column(Modifier.fillMaxWidth(), verticalArrangement = Arrangement.spacedBy(8.dp)) {
            Row(verticalAlignment = Alignment.CenterVertically) {
                Text("通知状态", color = p.text, fontSize = 14.sp, fontWeight = FontWeight.Medium, modifier = Modifier.weight(1f))
                Chip(
                    nLabel,
                    if (nAllowed) p.ok else p.warning,
                    if (nAllowed) p.ok.copy(alpha = 0.14f) else p.warning.copy(alpha = 0.14f),
                    if (nAllowed) p.ok.copy(alpha = 0.4f) else p.warning.copy(alpha = 0.4f),
                )
            }
            when (nStatus) {
                AutofillNotifier.Status.PERMISSION_DENIED ->
                    Hint("尚未授予通知权限（Android 13+ 默认关闭）。点「请求通知权限」并在系统弹窗中选「允许」，否则改密 / 登录保存只会保留应用内提示。")
                AutofillNotifier.Status.DISABLED ->
                    Hint("系统已关闭 VaultBox 的通知。点「打开系统通知设置」重新开启。")
                AutofillNotifier.Status.CHANNEL_DISABLED ->
                    Hint("「自动填充与改密通知」渠道被关闭了。点「打开通知渠道设置」重新开启该渠道。")
                AutofillNotifier.Status.ALLOWED ->
                    Hint("通知已可用：改密更新、登录后更新 / 新建账号时会显示带「撤销」按钮的通知。")
            }
            Row(horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.TIRAMISU && nStatus == AutofillNotifier.Status.PERMISSION_DENIED) {
                    VButton(
                        "请求通知权限",
                        {
                            if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.TIRAMISU) {
                                notifPermLauncher.launch(android.Manifest.permission.POST_NOTIFICATIONS)
                            }
                        },
                        small = true,
                    )
                }
                if (nStatus == AutofillNotifier.Status.CHANNEL_DISABLED && Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) {
                    VButton(
                        "打开通知渠道设置",
                        {
                            try {
                                val i = Intent(Settings.ACTION_CHANNEL_NOTIFICATION_SETTINGS)
                                    .putExtra(Settings.EXTRA_APP_PACKAGE, ctx.packageName)
                                    .putExtra(Settings.EXTRA_CHANNEL_ID, AutofillNotifier.CHANNEL_ID)
                                ctx.startActivity(i)
                            } catch (_: Exception) {
                                store.toast(ToastKind.ERR, "无法打开通知渠道设置")
                            }
                        },
                        small = true,
                    )
                }
                VButton(
                    "打开系统通知设置",
                    {
                        try {
                            val i = Intent(Settings.ACTION_APP_NOTIFICATION_SETTINGS)
                                .putExtra(Settings.EXTRA_APP_PACKAGE, ctx.packageName)
                            ctx.startActivity(i)
                        } catch (_: Exception) {
                            store.toast(ToastKind.ERR, "无法打开通知设置")
                        }
                    },
                    kind = BtnKind.Secondary,
                    small = true,
                )
                VButton("刷新状态", {
                    statusTick++
                    notifStatus = AutofillNotifier.notificationStatus(ctx)
                }, kind = BtnKind.Secondary, small = true)
            }
        }
    }
}
