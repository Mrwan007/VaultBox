package com.vaultbox.mobile

import androidx.compose.foundation.background
import androidx.compose.foundation.border
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.imePadding
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.systemBarsPadding
import androidx.compose.foundation.layout.width
import androidx.compose.foundation.layout.widthIn
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.shape.CircleShape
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
import androidx.compose.ui.graphics.SolidColor
import androidx.compose.ui.text.font.FontFamily
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.input.ImeAction
import androidx.compose.ui.text.input.KeyboardCapitalization
import androidx.compose.ui.text.style.TextAlign
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import androidx.compose.foundation.text.KeyboardOptions
import kotlinx.coroutines.delay
import kotlinx.coroutines.launch

@Composable
private fun FieldLabel(text: String) {
    val p = LocalPalette.current
    Text(text, color = p.text2, fontSize = 13.sp, fontWeight = FontWeight.Medium, modifier = Modifier.padding(bottom = 4.dp))
}

@Composable
private fun AuthHeader(title: String, subtitle: String, badge: Boolean = false, markSize: Int = 54) {
    val p = LocalPalette.current
    Column(horizontalAlignment = Alignment.CenterHorizontally, modifier = Modifier.fillMaxWidth()) {
        BrandMark(markSize.dp)
        Spacer(Modifier.height(10.dp))
        Text(title, color = p.text, fontSize = 23.sp, fontWeight = FontWeight.Bold)
        Spacer(Modifier.height(6.dp))
        if (badge) {
            val shape = RoundedCornerShape(50)
            Row(
                Modifier.clip(shape).background(p.accentSoft, shape).border(1.dp, p.accent.copy(alpha = 0.3f), shape)
                    .padding(horizontal = 12.dp, vertical = 5.dp),
                verticalAlignment = Alignment.CenterVertically,
            ) {
                Text("✓", color = p.accentStrong, fontSize = 11.sp)
                Spacer(Modifier.width(5.dp))
                Text(subtitle, color = p.accentStrong, fontSize = 12.sp)
            }
        } else {
            Text(subtitle, color = p.muted, fontSize = 13.sp)
        }
    }
}

@Composable
private fun StepChip(n: Int, label: String, current: Int) {
    val p = LocalPalette.current
    val active = current == n
    val done = current > n
    Row(verticalAlignment = Alignment.CenterVertically) {
        Box(
            Modifier
                .size(22.dp)
                .clip(CircleShape)
                .background(if (done) p.ok else if (active) p.accent else p.panel3)
                .border(1.dp, if (active) p.accent else p.border, CircleShape),
            contentAlignment = Alignment.Center,
        ) {
            Text(
                if (done) "✓" else "$n",
                color = if (done || active) if (done) p.accentInk else p.accentInk else p.muted,
                fontSize = 11.sp,
                fontWeight = FontWeight.Bold,
            )
        }
        Spacer(Modifier.width(6.dp))
        Text(
            label,
            color = if (active) p.text else p.muted,
            fontSize = 13.sp,
            fontWeight = if (active) FontWeight.SemiBold else FontWeight.Normal,
            maxLines = 1,
        )
    }
}

@Composable
fun SetupWizard(store: VaultStore) {
    val p = LocalPalette.current
    val scope = rememberCoroutineScope()
    var step by remember { mutableStateOf(1) }
    var vaultName by remember { mutableStateOf("我的保险库") }
    var password by remember { mutableStateOf("") }
    var confirm by remember { mutableStateOf("") }
    var error by remember { mutableStateOf("") }
    var busy by remember { mutableStateOf(false) }
    var recoveryKey by remember { mutableStateOf<String?>(null) }
    var savedConfirm by remember { mutableStateOf(false) }
    var copied by remember { mutableStateOf(false) }

    fun submitStep1() {
        if (busy) return
        error = ""
        if (password.codePointCount(0, password.length) < VaultStore.MIN_PASSWORD_LEN) {
            error = "主密码至少需要 ${VaultStore.MIN_PASSWORD_LEN} 个字符"
            return
        }
        if (password != confirm) {
            error = "两次输入的主密码不一致"
            return
        }
        busy = true
        scope.launch {
            try {
                val created = store.createVault(vaultName, password)
                recoveryKey = created.display
                password = ""
                confirm = ""
                step = 2
            } catch (e: Exception) {
                error = e.message ?: "创建失败"
            } finally {
                busy = false
            }
        }
    }

    LaunchedEffect(copied) {
        if (copied) {
            delay(2000)
            copied = false
        }
    }

    Column(
        Modifier
            .fillMaxSize()
            .background(p.backgroundBrush())
            .systemBarsPadding()
            .imePadding()
            .verticalScroll(rememberScrollState())
            .padding(horizontal = 18.dp, vertical = 18.dp),
        horizontalAlignment = Alignment.CenterHorizontally,
    ) {
        Column(Modifier.fillMaxWidth().widthIn(max = 560.dp)) {
            AuthHeader("欢迎使用 VaultBox", "本地加密 · 离线运行 · 局域网直连同步")
            Spacer(Modifier.height(18.dp))
            Row(Modifier.fillMaxWidth().padding(horizontal = 4.dp), verticalAlignment = Alignment.CenterVertically) {
                StepChip(1, "设置主密码", step)
                Box(
                    Modifier.weight(1f).padding(horizontal = 8.dp).height(1.dp).background(p.border),
                )
                StepChip(2, "保存恢复密钥", step)
            }
            Spacer(Modifier.height(16.dp))

            if (step == 1) {
                PanelBox(Modifier.fillMaxWidth(), p = p, contentPadding = androidx.compose.foundation.layout.PaddingValues(18.dp)) {
                    Column(Modifier.fillMaxWidth()) {
                        Text("创建你的保险库", color = p.text, fontSize = 19.sp, fontWeight = FontWeight.Bold)
                        Spacer(Modifier.height(6.dp))
                        Text(
                            "数据只保存在这台手机应用私有目录的一枚加密文件中。VaultBox 不会上传到任何服务器；只有你在「设置 → 手机同步」中主动开启时，才会在同一 Wi-Fi 下与你的电脑直连同步。",
                            color = p.muted, fontSize = 13.sp, lineHeight = 19.sp,
                        )
                        Spacer(Modifier.height(14.dp))
                        FieldLabel("保险库名称")
                        AppTextField(vaultName, { vaultName = it }, placeholder = "例如：我的保险库", maxLength = 40)
                        Spacer(Modifier.height(12.dp))
                        FieldLabel("主密码")
                        PasswordField(password, { password = it }, placeholder = "至少 10 个字符，推荐 4 个以上随机单词或 16 位以上混合密码", imeAction = ImeAction.Next)
                        StrengthBar(password)
                        Spacer(Modifier.height(12.dp))
                        FieldLabel("确认主密码")
                        PasswordField(confirm, { confirm = it }, placeholder = "再次输入主密码", imeAction = ImeAction.Done, onImeAction = { submitStep1() })
                        if (error.isNotEmpty()) {
                            Spacer(Modifier.height(10.dp))
                            ErrorBox(error)
                        }
                        Spacer(Modifier.height(12.dp))
                        WarnBox("主密码是解密数据的唯一钥匙，无法找回、无法重置。请务必牢记，并在下一步妥善保存恢复密钥。忘记主密码时，只能凭恢复密钥或备份文件恢复。")
                        Spacer(Modifier.height(14.dp))
                        VButton(
                            if (busy) "正在创建并加密保险库…（Argon2id 密钥派生）" else "创建保险库",
                            { submitStep1() },
                            modifier = Modifier.fillMaxWidth(),
                            loading = busy,
                            enabled = !busy,
                        )
                    }
                }
            } else {
                val rk = recoveryKey ?: ""
                PanelBox(Modifier.fillMaxWidth(), p = p, contentPadding = androidx.compose.foundation.layout.PaddingValues(18.dp)) {
                    Column(Modifier.fillMaxWidth()) {
                        Text("保存你的恢复密钥", color = p.text, fontSize = 19.sp, fontWeight = FontWeight.Bold)
                        Spacer(Modifier.height(6.dp))
                        Text(
                            "如果忘记主密码，可以用这串恢复密钥解锁保险库和所有备份文件。它只显示这一次，请立即抄写或打印后离线保存。",
                            color = p.muted, fontSize = 13.sp, lineHeight = 19.sp,
                        )
                        Spacer(Modifier.height(12.dp))
                        val shape = RoundedCornerShape(p.radius)
                        Box(
                            Modifier.fillMaxWidth().clip(shape).background(p.panel2, shape).border(1.dp, p.border, shape)
                                .padding(horizontal = 14.dp, vertical = 14.dp),
                        ) {
                            Text(
                                rk,
                                color = p.text,
                                fontSize = 18.sp,
                                lineHeight = 28.sp,
                                letterSpacing = 0.6.sp,
                                fontFamily = FontFamily.Monospace,
                                fontWeight = FontWeight.Medium,
                            )
                        }
                        Spacer(Modifier.height(10.dp))
                        Row(verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                            VButton(
                                if (copied) "已复制" else "复制恢复密钥（60 秒后清除剪贴板）",
                                {
                                    if (rk.isNotEmpty()) {
                                        try {
                                            store.copyText(rk, 60)
                                            copied = true
                                            store.toast(ToastKind.OK, "恢复密钥已复制，60 秒后自动从剪贴板清除")
                                        } catch (e: Exception) {
                                            store.toast(ToastKind.ERR, "复制失败：${e.message ?: "未知错误"}")
                                        }
                                    }
                                },
                                kind = BtnKind.Secondary,
                                small = true,
                                leading = if (copied) "✓" else "⧉",
                            )
                        }
                        Spacer(Modifier.height(8.dp))
                        Hint("共 13 组，每组 4 位；不区分大小写，可省略横杠。")
                        Spacer(Modifier.height(12.dp))
                        WarnBox("任何同时拿到你的保险库文件和恢复密钥的人都能解密数据。请把恢复密钥与数据文件分开保存（例如写在纸上锁进抽屉），不要拍照发到聊天工具或网盘。")
                        Spacer(Modifier.height(8.dp))
                        CheckRow(savedConfirm, { savedConfirm = it }, "我已将恢复密钥记录在离线安全的地方")
                        Spacer(Modifier.height(12.dp))
                        VButton(
                            "完成并进入保险库",
                            {
                                store.toast(ToastKind.OK, "保险库已创建并解锁；可在「设置 → 手机同步」中与电脑同步")
                                store.finishSetup()
                            },
                            modifier = Modifier.fillMaxWidth(),
                            enabled = savedConfirm,
                            leading = "✓",
                        )
                        Spacer(Modifier.height(10.dp))
                        Text(
                            "恢复密钥不会再次完整显示；如未保存，请留在本页抄写完成后再继续。",
                            color = p.muted, fontSize = 12.sp, lineHeight = 18.sp,
                            textAlign = TextAlign.Center, modifier = Modifier.fillMaxWidth(),
                        )
                    }
                }
            }
        }
    }
}

@Composable
fun UnlockScreen(store: VaultStore) {
    val p = LocalPalette.current
    val scope = rememberCoroutineScope()
    var mode by remember { mutableStateOf("password") }
    var secret by remember { mutableStateOf("") }
    var busy by remember { mutableStateOf(false) }
    var error by remember { mutableStateOf("") }

    fun switchMode(m: String) {
        mode = m
        secret = ""
        error = ""
    }

    fun submit() {
        if (busy) return
        error = ""
        if (secret.trim().isEmpty()) {
            error = if (mode == "password") "请输入主密码" else "请输入恢复密钥"
            return
        }
        busy = true
        scope.launch {
            val err = store.unlock(mode, if (mode == "password") secret else secret.trim())
            if (err != null) {
                error = err
            } else {
                secret = ""
            }
            busy = false
        }
    }

    Column(
        Modifier
            .fillMaxSize()
            .background(p.backgroundBrush())
            .systemBarsPadding()
            .imePadding()
            .verticalScroll(rememberScrollState())
            .padding(horizontal = 18.dp, vertical = 24.dp),
        horizontalAlignment = Alignment.CenterHorizontally,
    ) {
        Spacer(Modifier.height(28.dp))
        AuthHeader("VaultBox", "本地加密 · 离线运行 · 数据只存本机", badge = true)
        Spacer(Modifier.height(22.dp))
        if (store.autofillUnlockHint) {
            InfoBox("自动填充需要先解锁保险库：解锁后返回刚才的浏览器/应用页面，重新点按用户名或密码输入框即可看到 VaultBox 的填充候选项。")
            Spacer(Modifier.height(12.dp))
        }
        PanelBox(
            Modifier.fillMaxWidth().widthIn(max = 460.dp),
            p = p,
            contentPadding = androidx.compose.foundation.layout.PaddingValues(20.dp),
        ) {
            Column(Modifier.fillMaxWidth()) {
                Text(
                    if (mode == "password") "解锁保险库" else "使用恢复密钥解锁",
                    color = p.text, fontSize = 18.sp, fontWeight = FontWeight.Bold,
                )
                Spacer(Modifier.height(6.dp))
                Text(
                    if (mode == "password") "输入主密码以解密本机上的保险库文件。主密码只在本机内存中用于 Argon2id 密钥派生，不会被保存。"
                    else "输入创建保险库时保存的恢复密钥（52 位，不区分大小写，可省略横杠与空格）。解锁后可在「设置 → 安全」中重设主密码。",
                    color = p.muted, fontSize = 13.sp, lineHeight = 19.sp,
                )
                Spacer(Modifier.height(12.dp))
                Row(horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                    VButton(
                        "主密码",
                        { switchMode("password") },
                        kind = if (mode == "password") BtnKind.Primary else BtnKind.Secondary,
                        small = true,
                    )
                    VButton(
                        "恢复密钥",
                        { switchMode("recovery") },
                        kind = if (mode == "recovery") BtnKind.Primary else BtnKind.Secondary,
                        small = true,
                    )
                }
                Spacer(Modifier.height(12.dp))
                if (mode == "password") {
                    PasswordField(secret, { secret = it }, placeholder = "主密码", imeAction = ImeAction.Done, onImeAction = { submit() })
                } else {
                    val shape = RoundedCornerShape(p.radius)
                    androidx.compose.foundation.text.BasicTextField(
                        value = secret,
                        onValueChange = { secret = it },
                        singleLine = true,
                        textStyle = androidx.compose.ui.text.TextStyle(
                            color = p.text, fontSize = 14.sp, fontFamily = FontFamily.Monospace,
                        ),
                        cursorBrush = SolidColor(p.accent),
                        keyboardOptions = KeyboardOptions(
                            capitalization = KeyboardCapitalization.None,
                            autoCorrectEnabled = false,
                            imeAction = ImeAction.Done,
                        ),
                        keyboardActions = androidx.compose.foundation.text.KeyboardActions(onDone = { submit() }),
                        modifier = Modifier.fillMaxWidth(),
                        decorationBox = { inner ->
                            Box(
                                Modifier.fillMaxWidth().clip(shape).background(p.panel2, shape)
                                    .border(1.dp, p.border, shape).padding(horizontal = 14.dp, vertical = 13.dp),
                            ) {
                                if (secret.isEmpty()) {
                                    Text("XXXX-XXXX-XXXX-XXXX-…", color = p.muted, fontSize = 14.sp, fontFamily = FontFamily.Monospace)
                                }
                                inner()
                            }
                        },
                    )
                }
                if (error.isNotEmpty()) {
                    Spacer(Modifier.height(10.dp))
                    ErrorBox(error)
                }
                Spacer(Modifier.height(14.dp))
                VButton(
                    if (busy) "正在解密并校验…（Argon2id）" else if (mode == "password") "解锁" else "用恢复密钥解锁",
                    { submit() },
                    modifier = Modifier.fillMaxWidth(),
                    loading = busy,
                    enabled = !busy,
                )
            }
        }
        Spacer(Modifier.height(14.dp))
        LinkButton(
            if (mode == "password") "忘记主密码？用恢复密钥解锁" else "改用主密码解锁",
            { switchMode(if (mode == "password") "recovery" else "password") },
        )
        Spacer(Modifier.height(8.dp))
        Hint("保险库文件：$VAULT_PATH_LABEL", modifier = Modifier.fillMaxWidth(), color = p.muted)
    }
}
