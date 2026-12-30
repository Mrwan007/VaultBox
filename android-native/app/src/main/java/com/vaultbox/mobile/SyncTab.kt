package com.vaultbox.mobile

import androidx.compose.foundation.background
import androidx.compose.foundation.border
import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.PaddingValues
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.width
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.rememberCoroutineScope
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.launch
import kotlinx.coroutines.withContext
import org.json.JSONObject

@Composable
fun PhoneSyncTabContent(store: VaultStore, data: JSONObject) {
    val p = LocalPalette.current
    val scope = rememberCoroutineScope()
    var pcs by remember { mutableStateOf<List<LanSync.PcInfo>?>(null) }
    var scanning by remember { mutableStateOf(false) }
    var selected by remember { mutableStateOf<LanSync.PcInfo?>(null) }
    var manual by remember { mutableStateOf("") }
    var code by remember { mutableStateOf("") }
    var busy by remember { mutableStateOf(false) }
    var error by remember { mutableStateOf("") }
    var done by remember { mutableStateOf("") }

    fun scan() {
        if (scanning) return
        scanning = true
        error = ""
        done = ""
        scope.launch {
            try {
                val list = withContext(Dispatchers.IO) { LanSync.discover() }
                pcs = list
                if (list.size == 1) selected = list[0]
                if (list.isEmpty()) {
                    error = "没有发现电脑。请确认电脑端已开启「设置 → 手机同步」、手机和电脑连接同一个 Wi-Fi，并允许 Windows 防火墙的「专用网络」访问；也可以在下方手动输入电脑地址。"
                }
            } catch (e: Exception) {
                error = e.message ?: "扫描失败"
            } finally {
                scanning = false
            }
        }
    }

    fun useManual() {
        val raw = manual.trim().replace(Regex("^https?://", RegexOption.IGNORE_CASE), "")
        val m = Regex("^([^:/\\s]+)(?::(\\d+))?$").matchEntire(raw)
        if (m == null) {
            error = "请输入电脑地址，例如 192.168.1.10:17895"
            return
        }
        val portStr = m.groupValues.getOrNull(2).orEmpty()
        val port = if (portStr.isEmpty()) LanSync.DEFAULT_PORT else portStr.toIntOrNull() ?: -1
        if (port < 1 || port > 65535) {
            error = "端口无效，例如 192.168.1.10:17895"
            return
        }
        selected = LanSync.PcInfo(m.groupValues[1], port, "手动输入的电脑")
        error = ""
        done = ""
    }

    val normalizedCode = code.uppercase().filter { it in '0'..'9' || it in 'A'..'Z' }

    fun doSync() {
        val sel = selected ?: return
        if (busy) return
        if (normalizedCode.length != 8) {
            error = "请输入电脑上显示的 8 位配对码（XXXX-XXXX）"
            return
        }
        busy = true
        error = ""
        done = ""
        scope.launch {
            try {
                val ok = store.flushSave()
                if (!ok) throw VaultException("保存当前更改失败，请稍后重试")
                val local = store.data
                val remote = withContext(Dispatchers.IO) { LanSync.syncWithPc(sel.host, sel.port, normalizedCode, local) }
                val (merged, stats) = mergeBackupData(store.data, remote)
                store.commit { d ->
                    val keys = ArrayList<String>()
                    val kit = d.keys()
                    while (kit.hasNext()) keys.add(kit.next())
                    for (k in keys) d.remove(k)
                    val it = merged.keys()
                    while (it.hasNext()) {
                        val k = it.next()
                        d.put(k, merged.get(k))
                    }
                }
                store.flushSave()
                done = "同步完成：已把本机与电脑的账号合并，并保存到本机。"
                code = ""
                store.toast(
                    ToastKind.OK,
                    if (stats.addedItems + stats.updatedItems > 0) "已与电脑同步：新增 ${stats.addedItems} 个账号，更新 ${stats.updatedItems} 个账号"
                    else "已与电脑同步，数据已是最新",
                )
            } catch (e: Exception) {
                error = e.message ?: "同步失败，请重试"
            } finally {
                busy = false
            }
        }
    }

    SectionHeading(
        "手机同步（同一 Wi-Fi 直连）",
        "让这台手机与电脑版 VaultBox 通过同一 Wi-Fi 直连同步。数据只在局域网内点对点传输，使用配对码协商出的临时密钥端到端加密，不经过任何服务器或互联网。",
        "📱",
    )

    PanelBox(Modifier.fillMaxWidth(), p = p, background = p.panel.copy(alpha = if (p.gradientBg) 0.72f else 1f), contentPadding = PaddingValues(14.dp)) {
        Column(Modifier.fillMaxWidth(), verticalArrangement = Arrangement.spacedBy(8.dp)) {
            Text("① 找到电脑", color = p.text, fontSize = 14.sp, fontWeight = FontWeight.Bold)
            Row(verticalAlignment = Alignment.CenterVertically) {
                VButton(
                    if (scanning) "正在扫描局域网…" else "扫描电脑",
                    { scan() },
                    loading = scanning,
                    enabled = !scanning,
                    leading = "🔍",
                )
                Spacer(Modifier.width(10.dp))
                Hint("先在电脑端打开「设置 → 手机同步」并点「开启手机同步」。", modifier = Modifier.weight(1f))
            }
            val list = pcs
            if (list != null && list.isNotEmpty()) {
                Column(verticalArrangement = Arrangement.spacedBy(6.dp)) {
                    for (pc in list) {
                        val active = selected?.host == pc.host && selected?.port == pc.port
                        val shape = RoundedCornerShape(p.radius)
                        Row(
                            Modifier.fillMaxWidth().clip(shape)
                                .background(if (active) p.accentSoft else p.panel2, shape)
                                .border(1.dp, if (active) p.accent.copy(alpha = 0.55f) else p.border, shape)
                                .clickable {
                                    selected = pc
                                    error = ""
                                    done = ""
                                }
                                .padding(horizontal = 12.dp, vertical = 10.dp),
                            verticalAlignment = Alignment.CenterVertically,
                        ) {
                            Text("🖥", fontSize = 17.sp)
                            Spacer(Modifier.width(10.dp))
                            Column(Modifier.weight(1f)) {
                                Text(pc.name.ifEmpty { "电脑" }, color = if (active) p.accentStrong else p.text, fontSize = 14.sp, fontWeight = FontWeight.SemiBold)
                                Text("${pc.host}:${pc.port}", color = p.muted, fontSize = 12.sp)
                            }
                            if (active) Text("✓", color = p.accentStrong, fontSize = 15.sp, fontWeight = FontWeight.Bold)
                        }
                    }
                }
            }
            Column {
                FormLabel("扫描不到？手动输入电脑地址")
                Row(verticalAlignment = Alignment.CenterVertically) {
                    AppTextField(
                        manual, { manual = it },
                        modifier = Modifier.weight(1f),
                        placeholder = "例如 192.168.1.10:17895",
                        mono = true, fontSize = 13.sp,
                    )
                    Spacer(Modifier.width(6.dp))
                    VButton("使用此地址", { useManual() }, kind = BtnKind.Secondary, small = true)
                }
            }
        }
    }

    val sel = selected
    if (sel == null && error.isNotEmpty()) {
        WarnBox(error)
    }
    if (sel != null) {
        PanelBox(Modifier.fillMaxWidth(), p = p, background = p.panel.copy(alpha = if (p.gradientBg) 0.72f else 1f), contentPadding = PaddingValues(14.dp)) {
            Column(Modifier.fillMaxWidth(), verticalArrangement = Arrangement.spacedBy(8.dp)) {
                Text("② 输入电脑上的配对码", color = p.text, fontSize = 14.sp, fontWeight = FontWeight.Bold)
                val shape = RoundedCornerShape(p.radius)
                Row(
                    Modifier.fillMaxWidth().clip(shape).background(p.accentSoft, shape).border(1.dp, p.accent.copy(alpha = 0.5f), shape)
                        .padding(horizontal = 12.dp, vertical = 10.dp),
                    verticalAlignment = Alignment.CenterVertically,
                ) {
                    Text("🖥", fontSize = 17.sp)
                    Spacer(Modifier.width(10.dp))
                    Column(Modifier.weight(1f)) {
                        Text(sel.name.ifEmpty { "电脑" }, color = p.accentStrong, fontSize = 14.sp, fontWeight = FontWeight.SemiBold)
                        Text("${sel.host}:${sel.port}", color = p.muted, fontSize = 12.sp)
                    }
                }
                Column {
                    FormLabel("配对码（显示在电脑端「设置 → 手机同步」）")
                    AppTextField(
                        value = code,
                        onValueChange = { v ->
                            code = v.uppercase().filter { it in '0'..'9' || it in 'A'..'Z' || it == '-' }.take(9)
                        },
                        placeholder = "XXXX-XXXX",
                        mono = true,
                        fontSize = 17.sp,
                    )
                    Spacer(Modifier.height(4.dp))
                    Hint("配对码 2 分钟内有效、一次性使用，每次同步后电脑端会自动更换；不区分大小写，横杠可省略。")
                }
                if (error.isNotEmpty()) ErrorBox(error)
                if (done.isNotEmpty()) OkBox(done)
                Row(Modifier.fillMaxWidth()) {
                    VButton(
                        if (busy) "正在加密传输并合并…" else "开始同步",
                        { doSync() },
                        loading = busy,
                        enabled = !busy && normalizedCode.length == 8,
                        leading = "📶",
                    )
                }
            }
        }
    }

    PanelBox(Modifier.fillMaxWidth(), p = p, background = p.panel.copy(alpha = if (p.gradientBg) 0.72f else 1f), contentPadding = PaddingValues(14.dp)) {
        Column(Modifier.fillMaxWidth(), verticalArrangement = Arrangement.spacedBy(6.dp)) {
            Text("同步规则与安全说明", color = p.text, fontSize = 14.sp, fontWeight = FontWeight.Bold)
            val bullets = listOf(
                "电脑端和手机端都需要先解锁保险库；电脑端保险库锁定时会拒绝同步。",
                "同一账号两边都有修改时，保留更新时间较新的一份；两边各自新增的账号都会保留，不会互相覆盖。",
                "传输内容用配对码派生的临时密钥（Argon2id + XChaCha20-Poly1305）加密并校验，配对码不通过网络发送。",
                "请只在你自己信任的家庭 / 个人 Wi-Fi 下使用；同步完成后可在电脑端停止同步，手机会立即断开。",
            )
            for (b in bullets) {
                Row(verticalAlignment = Alignment.Top) {
                    Text("•", color = p.muted, fontSize = 13.sp)
                    Spacer(Modifier.width(7.dp))
                    Text(b, color = p.text2, fontSize = 12.sp, lineHeight = 18.sp, modifier = Modifier.weight(1f))
                }
            }
        }
    }
}
