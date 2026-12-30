package com.vaultbox.mobile

import androidx.activity.compose.BackHandler
import android.content.Context
import android.content.Intent
import androidx.compose.foundation.background
import androidx.compose.foundation.border
import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.PaddingValues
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
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.foundation.verticalScroll
import androidx.compose.material3.AlertDialog
import androidx.compose.material3.Slider
import androidx.compose.material3.SliderDefaults
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateListOf
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.input.ImeAction
import androidx.compose.ui.text.input.KeyboardType
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import org.json.JSONArray
import org.json.JSONObject
import kotlin.math.roundToInt

data class InstalledApp(val label: String, val pkg: String)

private fun loadInstalledApps(context: Context): List<InstalledApp> {
    val out = LinkedHashMap<String, String>()
    try {
        val pm = context.packageManager
        val intent = Intent(Intent.ACTION_MAIN).addCategory(Intent.CATEGORY_LAUNCHER)
        val resolved = pm.queryIntentActivities(intent, 0)
        for (ri in resolved) {
            val ai = ri.activityInfo?.applicationInfo ?: continue
            val pkg = ai.packageName ?: continue
            if (pkg == context.packageName) continue
            val label = try {
                pm.getApplicationLabel(ai).toString()
            } catch (_: Exception) {
                pkg
            }
            if (!out.containsKey(pkg) || label.isNotBlank()) out[pkg] = label.ifBlank { pkg }
        }
    } catch (_: Exception) {
    }
    return out.entries.map { InstalledApp(it.value, it.key) }
        .sortedWith(compareBy(String.CASE_INSENSITIVE_ORDER) { it.label })
}

data class FieldDraft(
    val id: String,
    val label: String,
    val type: String,
    val value: String,
    val sensitive: Boolean,
    val options: List<String>,
    val orig: JSONObject? = null,
) {
    fun toJson(): JSONObject {
        val o = if (orig != null) JSONObject(orig.toString()) else JSONObject()
        o.put("id", id).put("label", label.trim()).put("type", type).put("value", value).put("sensitive", sensitive)
        if ((type == "select" || type == "multiselect") && options.isNotEmpty()) {
            o.put("options", JSONArray(options))
        }
        return o
    }
}

fun parseFieldDrafts(arr: JSONArray): List<FieldDraft> = arr.objects().map { o ->
    FieldDraft(
        id = o.str("id"),
        label = o.str("label"),
        type = o.str("type", "text"),
        value = o.str("value"),
        sensitive = o.bool("sensitive"),
        options = o.optJSONArray("options")?.strings() ?: emptyList(),
        orig = o,
    )
}

@Composable
private fun SmallGlyph(glyph: String, desc: String, onClick: () -> Unit, tint: Color? = null, danger: Boolean = false) {
    val p = LocalPalette.current
    val shape = RoundedCornerShape(p.radius)
    Box(
        Modifier.size(40.dp).clip(shape).background(if (danger) p.dangerSoft else p.panel3, shape)
            .border(1.dp, if (danger) p.danger.copy(alpha = 0.3f) else p.border, shape)
            .clickable { onClick() }
            .semantics { contentDescription = desc },
        contentAlignment = Alignment.Center,
    ) {
        Text(glyph, color = tint ?: if (danger) p.danger else p.text2, fontSize = 15.sp)
    }
}

@Composable
fun ItemEditorScreen(
    store: VaultStore,
    data: JSONObject,
    item: JSONObject,
    isNew: Boolean,
    onSave: (JSONObject) -> Unit,
    onDelete: () -> Unit,
    onClose: () -> Unit,
) {
    val p = LocalPalette.current
    val context = LocalContext.current
    BackHandler { onClose() }
    val originalPassword = item.str("password")
    val installedApps = remember { loadInstalledApps(context) }
    val selectedApps = remember { mutableStateListOf<String>().apply { addAll(item.arr("autofillPackages").strings()) } }
    var appPickerOpen by remember { mutableStateOf(false) }
    var appQuery by remember { mutableStateOf("") }
    var title by remember { mutableStateOf(item.str("title")) }
    var username by remember { mutableStateOf(item.str("username")) }
    var password by remember { mutableStateOf(originalPassword) }
    var url by remember { mutableStateOf(item.str("url")) }
    var notes by remember { mutableStateOf(item.str("notes")) }
    var categoryId by remember { mutableStateOf(item.str("categoryId")) }
    var favorite by remember { mutableStateOf(item.bool("favorite")) }
    val tags = remember { mutableStateListOf<String>().apply { addAll(item.arr("tags").strings()) } }
    var tagInput by remember { mutableStateOf("") }
    val customFields = remember { mutableStateListOf<FieldDraft>().apply { addAll(parseFieldDrafts(item.arr("customFields"))) } }
    var genOpen by remember { mutableStateOf(false) }
    var error by remember { mutableStateOf("") }
    var addLabel by remember { mutableStateOf("") }
    var addType by remember { mutableStateOf("text") }

    val category = categoryOf(data, categoryId)
    val tpl = category?.let { templateOf(data, it.str("templateId")) }
    val missing = (tpl?.arr("fields")?.objects() ?: emptyList()).filter { tf -> customFields.none { it.id == tf.str("id") } }

    fun changeCategory(newId: String) {
        categoryId = newId
        if (isNew) {
            val newTpl = categoryOf(data, newId)?.let { templateOf(data, it.str("templateId")) }
            customFields.clear()
            customFields.addAll(parseFieldDrafts(fieldsFromTemplate(newTpl)))
        }
    }

    fun syncTemplate() {
        if (tpl == null || missing.isEmpty()) return
        val additions = JSONArray()
        for (f in missing) additions.put(f)
        customFields.addAll(parseFieldDrafts(fieldsFromTemplate(JSONObject().put("fields", additions))))
    }

    fun updateField(updated: FieldDraft) {
        val idx = customFields.indexOfFirst { it.id == updated.id }
        if (idx >= 0) customFields[idx] = updated
    }

    fun addTags(raw: String) {
        val parts = raw.split(Regex("[,，;；]")).map { it.trim() }.filter { it.isNotEmpty() }
        if (parts.isEmpty()) {
            tagInput = ""
            return
        }
        for (part in parts) if (part !in tags) tags.add(part)
        tagInput = ""
    }

    fun save() {
        val t = title.trim()
        if (t.isEmpty()) {
            error = "请填写标题（例如：Steam 账号、某某游戏）"
            return
        }
        val now = nowIso()
        val pending = tagInput.split(Regex("[,，;；]")).map { it.trim() }.filter { it.isNotEmpty() }
        val finalTags = (tags + pending).map { it.trim() }.filter { it.isNotEmpty() }.distinct()
        val fieldsArr = JSONArray()
        for (f in customFields) {
            if (f.label.trim().isNotEmpty()) fieldsArr.put(f.toJson())
        }
        val out = JSONObject(item.toString())
        out.put("title", t)
        out.put("username", username)
        out.put("password", password)
        out.put("url", url)
        out.put("notes", notes)
        out.put("categoryId", categoryId)
        out.put("favorite", favorite)
        out.put("tags", JSONArray(finalTags))
        out.put("customFields", fieldsArr)
        out.put("autofillPackages", JSONArray(selectedApps.toList()))
        out.put("updatedAt", now)
        if (password != originalPassword) {
            out.put("passwordUpdatedAt", now)
            if (!isNew && originalPassword.isNotEmpty()) {
                out.put("passwordHistory", pushPasswordHistory(item.optJSONArray("passwordHistory"), originalPassword, now))
            }
        } else {
            out.put("passwordUpdatedAt", item.str("passwordUpdatedAt").ifEmpty { now })
        }
        if (out.str("createdAt").isEmpty()) out.put("createdAt", now)
        onSave(out)
    }

    Column(Modifier.fillMaxSize().background(p.backgroundBrush()).systemBarsPadding().imePadding()) {
        TopBarBack(
            title = if (isNew) "新建账号" else "编辑账号",
            sub = if (isNew) "选择一个分类会自动带出该分类的模板字段（例如游戏账号的区服、绑定手机、二级密码等）。"
            else "创建于 ${item.str("createdAt").take(10)} · 最近修改 ${item.str("updatedAt").take(10)}",
            closeLabel = "关闭",
            onClose = onClose,
        )
        Column(
            Modifier.weight(1f).verticalScroll(rememberScrollState()).padding(horizontal = 14.dp, vertical = 10.dp),
            verticalArrangement = Arrangement.spacedBy(10.dp),
        ) {
            if (error.isNotEmpty()) ErrorBox(error)

            // ------------------------------------------------------ basics
            PanelBox(Modifier.fillMaxWidth(), p = p, background = p.panel.copy(alpha = if (p.gradientBg) 0.72f else 1f), contentPadding = PaddingValues(12.dp)) {
                Column(Modifier.fillMaxWidth(), verticalArrangement = Arrangement.spacedBy(10.dp)) {
                    Column {
                        FormLabel("标题", required = true)
                        AppTextField(title, { title = it }, placeholder = "例如：Steam 主账号、某某游戏官服账号", maxLength = 120)
                    }
                    Column {
                        FormLabel("用户名 / 账号 / 邮箱")
                        Row(verticalAlignment = Alignment.CenterVertically) {
                            AppTextField(username, { username = it }, modifier = Modifier.weight(1f), placeholder = "登录用的账号")
                            Spacer(Modifier.width(6.dp))
                            SmallGlyph("⧉", "复制用户名", { store.copy(username, "用户名") })
                        }
                    }
                    Column {
                        FormLabel("密码")
                        Row(verticalAlignment = Alignment.CenterVertically) {
                            PasswordField(password, { password = it }, modifier = Modifier.weight(1f), placeholder = "登录密码")
                            Spacer(Modifier.width(6.dp))
                            SmallGlyph("✨", "生成强密码", { genOpen = !genOpen }, tint = if (genOpen) p.accent else null)
                            Spacer(Modifier.width(4.dp))
                            SmallGlyph("⧉", "复制密码", { store.copy(password, "密码") })
                        }
                        if (password.isNotEmpty()) StrengthBar(password)
                    }
                    if (genOpen) {
                        PasswordGeneratorCard(
                            onUse = {
                                password = it
                                genOpen = false
                            },
                            onCopy = { store.copy(it, "生成的密码") },
                        )
                    }
                    if (!isNew && originalPassword.isNotEmpty() && password != originalPassword) {
                        Hint("保存后，原密码会自动保存到下方的「密码历史」中，可随时复制。")
                    }
                    Column {
                        FormLabel("网址")
                        AppTextField(url, { url = it }, placeholder = "https://…", keyboardType = KeyboardType.Uri)
                    }
                    Column {
                        FormLabel("分类")
                        val catOptions = data.categories().map { it.str("id") to "${it.str("icon").ifEmpty { "📁" }} ${it.str("name")}" }
                        val catLabel = catOptions.firstOrNull { it.first == categoryId }?.second
                            ?: (category?.let { "${it.str("icon")} ${it.str("name")}" } ?: "选择分类")
                        Selector(catLabel, catOptions, categoryId, { changeCategory(it) })
                        Spacer(Modifier.height(4.dp))
                        Hint(
                            if (tpl != null && tpl.arr("fields").length() > 0) "字段模板：${tpl.str("name")}（${tpl.arr("fields").length()} 个字段）"
                            else "该分类没有额外的模板字段",
                        )
                    }
                    Column {
                        FormLabel("自动填充 App")
                        Hint("选择使用该账号登录的手机 App；在对应 App 的登录/改密表单中会显示这个账号。未绑定时，网址域名主体词与 App 包名一致（如 taobao.com → com.taobao.taobao）也会自动匹配。")
                        if (selectedApps.isNotEmpty()) {
                            Spacer(Modifier.height(6.dp))
                            FlowRowSimple {
                                for (pkg in selectedApps.toList()) {
                                    val label = installedApps.firstOrNull { it.pkg == pkg }?.label ?: pkg
                                    val shape = RoundedCornerShape(50)
                                    Row(
                                        Modifier.clip(shape).background(p.accentSoft, shape)
                                            .border(1.dp, p.accent.copy(alpha = 0.35f), shape)
                                            .padding(start = 9.dp, end = 4.dp, top = 4.dp, bottom = 4.dp),
                                        verticalAlignment = Alignment.CenterVertically,
                                    ) {
                                        Text(label, color = p.accentStrong, fontSize = 12.sp)
                                        Spacer(Modifier.width(4.dp))
                                        Text(
                                            "✕", color = p.accentStrong, fontSize = 11.sp,
                                            modifier = Modifier
                                                .clip(RoundedCornerShape(50))
                                                .clickable { selectedApps.remove(pkg) }
                                                .semantics { contentDescription = "移除 App $label" }
                                                .padding(horizontal = 3.dp, vertical = 2.dp),
                                        )
                                    }
                                }
                            }
                        }
                        Spacer(Modifier.height(6.dp))
                        VButton(
                            "选择 App（已选 ${selectedApps.size}）",
                            { appQuery = ""; appPickerOpen = true },
                            kind = BtnKind.Secondary,
                            small = true,
                            leading = "📱",
                        )
                    }
                    Column {
                        FormLabel("标签")
                        FlowRowSimple {
                            for (t in tags.toList()) {
                                val color = parseHexColor(tagColor(t, data.tags()))
                                val shape = RoundedCornerShape(50)
                                Row(
                                    Modifier.clip(shape).background(color.copy(alpha = 0.10f), shape)
                                        .border(1.dp, color.copy(alpha = 0.35f), shape)
                                        .padding(start = 9.dp, end = 4.dp, top = 4.dp, bottom = 4.dp),
                                    verticalAlignment = Alignment.CenterVertically,
                                ) {
                                    Text(t, color = color, fontSize = 12.sp)
                                    Spacer(Modifier.width(4.dp))
                                    Text(
                                        "✕", color = color, fontSize = 11.sp,
                                        modifier = Modifier
                                            .clip(RoundedCornerShape(50))
                                            .clickable { tags.remove(t) }
                                            .semantics { contentDescription = "移除标签 $t" }
                                            .padding(horizontal = 3.dp, vertical = 2.dp),
                                    )
                                }
                            }
                        }
                        Spacer(Modifier.height(6.dp))
                        AppTextField(
                            value = tagInput,
                            onValueChange = { v ->
                                if (v.any { it in ",，;；" }) addTags(tagInput + v) else tagInput = v
                            },
                            placeholder = if (tags.isEmpty()) "输入标签后按回车或逗号添加" else "继续添加标签…",
                            trailing = "添加",
                            onTrailingClick = { addTags(tagInput) },
                            imeAction = ImeAction.Done,
                            onImeAction = { addTags(tagInput) },
                        )
                        val suggestions = data.tags().map { it.str("name") }.filter { it.isNotEmpty() && it !in tags }.take(12)
                        if (suggestions.isNotEmpty()) {
                            Spacer(Modifier.height(6.dp))
                            FlowRowSimple {
                                Text("已有标签：", color = p.muted, fontSize = 12.sp)
                                for (s in suggestions) {
                                    val color = parseHexColor(tagColor(s, data.tags()))
                                    val shape = RoundedCornerShape(50)
                                    Text(
                                        "+ $s", color = color, fontSize = 12.sp,
                                        modifier = Modifier
                                            .clip(shape).border(1.dp, color.copy(alpha = 0.3f), shape)
                                            .clickable { addTags(s) }
                                            .padding(horizontal = 9.dp, vertical = 4.dp),
                                    )
                                }
                            }
                        }
                    }
                    Column {
                        FormLabel("备注")
                        AppTextField(notes, { notes = it }, placeholder = "例如：账号用途、注册时间、客服联系方式、注意事项等", singleLine = false, minLines = 3)
                    }
                    CheckRow(favorite, { favorite = it }, if (favorite) "★ 已收藏（显示在收藏夹）" else "☆ 收藏此账号")
                }
            }

            // ------------------------------------------------ custom fields
            Row(verticalAlignment = Alignment.CenterVertically, modifier = Modifier.fillMaxWidth().padding(top = 4.dp)) {
                Text("自定义字段", color = p.text, fontSize = 15.sp, fontWeight = FontWeight.Bold)
                if (tpl != null) {
                    Spacer(Modifier.width(8.dp))
                    Text("模板：${tpl.str("name")}", color = p.muted, fontSize = 12.sp, maxLines = 1, overflow = androidx.compose.ui.text.style.TextOverflow.Ellipsis, modifier = Modifier.weight(1f, fill = false))
                }
                Spacer(Modifier.weight(1f))
                if (missing.isNotEmpty()) {
                    VButton("同步模板字段（+${missing.size}）", { syncTemplate() }, kind = BtnKind.Secondary, small = true)
                }
            }
            if (customFields.isEmpty()) {
                Hint("还没有自定义字段。可以在下方手动添加，或到「设置 → 分类与模板」为该分类的模板添加默认字段。")
            }
            for (f in customFields.toList()) {
                androidx.compose.runtime.key(f.id) {
                    FieldEditorCard(
                        field = f,
                        onChange = { updateField(it) },
                        onRemove = { customFields.removeAll { it.id == f.id } },
                        onCopy = { store.copy(f.value, f.label) },
                    )
                }
            }
            PanelBox(Modifier.fillMaxWidth(), p = p, background = p.panel2, contentPadding = PaddingValues(10.dp)) {
                Column(Modifier.fillMaxWidth()) {
                    AppTextField(addLabel, { addLabel = it }, placeholder = "新字段名称，例如：二级密码、区服", maxLength = 30)
                    Spacer(Modifier.height(6.dp))
                    Row(verticalAlignment = Alignment.CenterVertically) {
                        Selector(
                            label = FIELD_TYPE_LABELS[addType] ?: "单行文本",
                            options = FIELD_TYPES.map { it to (FIELD_TYPE_LABELS[it] ?: it) },
                            selectedKey = addType,
                            onSelect = { addType = it },
                            modifier = Modifier.weight(1f),
                        )
                        Spacer(Modifier.width(6.dp))
                        VButton(
                            "添加字段",
                            {
                                val label = addLabel.trim()
                                if (label.isNotEmpty()) {
                                    val opts = if (addType == "select" || addType == "multiselect") listOf("选项一", "选项二", "选项三") else emptyList()
                                    customFields.add(
                                        FieldDraft(
                                            id = uid("cf"), label = label, type = addType, value = "",
                                            sensitive = addType == "password", options = opts, orig = null,
                                        ),
                                    )
                                    addLabel = ""
                                }
                            },
                            kind = BtnKind.Secondary,
                            small = true,
                            enabled = addLabel.trim().isNotEmpty(),
                        )
                    }
                }
            }
            val history = normalizeHistory(item.optJSONArray("passwordHistory"))
            if (history.isNotEmpty()) {
                Spacer(Modifier.height(4.dp))
                Text("密码历史", color = p.text, fontSize = 15.sp, fontWeight = FontWeight.Bold)
                Hint("共 ${history.size} 条 · 自动填充检测到改密或手动修改密码时，旧密码会保存在这里（最新在前，最多 $MAX_PASSWORD_HISTORY 条）。")
                for (entry in history) {
                    PasswordHistoryCard(store, entry)
                }
            }
            Spacer(Modifier.height(6.dp))
        }

        // --------------------------------------------------------- footer
        Row(
            Modifier.fillMaxWidth().background(p.panel).padding(horizontal = 14.dp, vertical = 10.dp),
            verticalAlignment = Alignment.CenterVertically,
            horizontalArrangement = Arrangement.spacedBy(8.dp),
        ) {
            if (!isNew) {
                VButton("移到回收站", onDelete, kind = BtnKind.Danger, small = true, leading = "🗑")
            }
            Spacer(Modifier.weight(1f))
            VButton("取消", onClose, kind = BtnKind.Secondary, small = true)
            VButton("保存", { save() })
        }
    }

    if (appPickerOpen) {
        val query = appQuery.trim().lowercase()
        val filtered = installedApps.filter {
            query.isEmpty() || it.label.lowercase().contains(query) || it.pkg.lowercase().contains(query)
        }
        AlertDialog(
            onDismissRequest = { appPickerOpen = false },
            containerColor = p.panel,
            title = {
                Text("选择自动填充 App", color = p.text, fontSize = 16.sp, fontWeight = FontWeight.Bold)
            },
            text = {
                Column(Modifier.fillMaxWidth()) {
                    AppTextField(
                        value = appQuery,
                        onValueChange = { appQuery = it },
                        placeholder = "搜索应用名称或包名",
                        trailing = if (appQuery.isNotEmpty()) "✕" else null,
                        onTrailingClick = { appQuery = "" },
                    )
                    Spacer(Modifier.height(8.dp))
                    when {
                        installedApps.isEmpty() -> Hint("未找到可选择的已安装应用（需要带桌面入口的应用）。")
                        filtered.isEmpty() -> Hint("没有匹配的应用，换个关键词试试。")
                        else -> Column(
                            Modifier.fillMaxWidth().height(340.dp).verticalScroll(rememberScrollState()),
                        ) {
                            for (app in filtered) {
                                val checked = app.pkg in selectedApps
                                Row(
                                    Modifier.fillMaxWidth()
                                        .clip(RoundedCornerShape(p.radius))
                                        .clickable {
                                            if (checked) selectedApps.remove(app.pkg) else selectedApps.add(app.pkg)
                                        }
                                        .padding(horizontal = 6.dp, vertical = 8.dp),
                                    verticalAlignment = Alignment.CenterVertically,
                                ) {
                                    Text(
                                        if (checked) "☑" else "☐",
                                        color = if (checked) p.accent else p.muted,
                                        fontSize = 16.sp,
                                    )
                                    Spacer(Modifier.width(8.dp))
                                    Column(Modifier.weight(1f)) {
                                        Text(app.label, color = p.text, fontSize = 14.sp, fontWeight = if (checked) FontWeight.SemiBold else FontWeight.Normal)
                                        Text(app.pkg, color = p.muted, fontSize = 11.sp)
                                    }
                                }
                            }
                        }
                    }
                }
            },
            confirmButton = {
                VButton("完成", { appPickerOpen = false }, small = true)
            },
            dismissButton = {
                VButton("取消", { appPickerOpen = false }, kind = BtnKind.Secondary, small = true)
            },
        )
    }
}

@Composable
private fun PasswordHistoryCard(store: VaultStore, entry: JSONObject) {
    val p = LocalPalette.current
    val password = entry.str("password")
    val changedAt = entry.str("changedAt")
    var show by remember { mutableStateOf(false) }
    PanelBox(Modifier.fillMaxWidth(), p = p, background = p.panel2, contentPadding = PaddingValues(10.dp)) {
        Column(Modifier.fillMaxWidth()) {
            Row(verticalAlignment = Alignment.CenterVertically) {
                Text(
                    if (changedAt.isNotEmpty()) "停用于 ${formatDateTime(changedAt)}" else "旧密码",
                    color = p.text2, fontSize = 12.sp, fontWeight = FontWeight.Medium,
                    modifier = Modifier.weight(1f),
                )
                SmallGlyph(if (show) "🙈" else "👁", if (show) "隐藏历史密码" else "显示历史密码", { show = !show })
                Spacer(Modifier.width(4.dp))
                SmallGlyph("⧉", "复制历史密码", { store.copy(password, "历史密码") }, tint = p.accent)
            }
            Spacer(Modifier.height(6.dp))
            Text(
                if (show) password else "•".repeat(password.length.coerceIn(8, 16)),
                color = p.text,
                fontSize = 13.sp,
                fontFamily = androidx.compose.ui.text.font.FontFamily.Monospace,
            )
        }
    }
}

@Composable
private fun PasswordGeneratorCard(onUse: (String) -> Unit, onCopy: (String) -> Unit) {
    val p = LocalPalette.current
    var opts by remember { mutableStateOf(PasswordGen.Options()) }
    var pw by remember { mutableStateOf(PasswordGen.generate(opts)) }
    LaunchedEffect(opts) { pw = PasswordGen.generate(opts) }
    val strength = PasswordGen.strength(pw)
    val noneSelected = !opts.upper && !opts.lower && !opts.digits && !opts.symbols
    val shape = RoundedCornerShape(p.radiusLg)
    Column(
        Modifier.fillMaxWidth().clip(shape).background(p.panel2, shape).border(1.dp, p.border, shape)
            .padding(12.dp),
        verticalArrangement = Arrangement.spacedBy(8.dp),
    ) {
        Row(verticalAlignment = Alignment.CenterVertically) {
            Text(
                pw,
                color = p.text,
                fontSize = 16.sp,
                fontFamily = androidx.compose.ui.text.font.FontFamily.Monospace,
                fontWeight = FontWeight.Medium,
                modifier = Modifier.weight(1f),
            )
            SmallGlyph("↻", "重新生成", { pw = PasswordGen.generate(opts) }, tint = p.accent)
            Spacer(Modifier.width(4.dp))
            SmallGlyph("⧉", "复制", { onCopy(pw) }, tint = p.accent)
        }
        StrengthBar(pw)
        Row(verticalAlignment = Alignment.CenterVertically) {
            Text("长度", color = p.muted, fontSize = 12.sp, modifier = Modifier.width(36.dp))
            Slider(
                value = opts.length.toFloat(),
                onValueChange = { opts = opts.copy(length = it.roundToInt()) },
                valueRange = 8f..64f,
                steps = 55,
                modifier = Modifier.weight(1f),
                colors = SliderDefaults.colors(thumbColor = p.accent, activeTrackColor = p.accent, inactiveTrackColor = p.panel3),
            )
            Text("${opts.length}", color = p.text, fontSize = 13.sp, fontWeight = FontWeight.SemiBold, modifier = Modifier.width(28.dp))
        }
        FlowRowSimple {
            GenCheck("大写 A-Z", opts.upper) { opts = opts.copy(upper = it) }
            GenCheck("小写 a-z", opts.lower) { opts = opts.copy(lower = it) }
            GenCheck("数字 0-9", opts.digits) { opts = opts.copy(digits = it) }
            GenCheck("符号 !@#$", opts.symbols) { opts = opts.copy(symbols = it) }
        }
        Row(verticalAlignment = Alignment.CenterVertically) {
            GenCheck("排除易混淆字符（0 O 1 l I）", opts.excludeAmbiguous) { opts = opts.copy(excludeAmbiguous = it) }
            Spacer(Modifier.weight(1f))
            VButton("使用此密码", { onUse(pw) }, small = true, enabled = pw.isNotEmpty(), leading = "✓")
        }
        Hint(
            if (noneSelected) "未选择任何字符类型，将回退为大小写字母与数字混合。"
            else "预计强度：${strength.label}（约 ${strength.entropy.roundToInt()} bit 熵）。密码在本机生成。",
        )
    }
}

@Composable
private fun GenCheck(text: String, checked: Boolean, onChange: (Boolean) -> Unit) {
    val p = LocalPalette.current
    val shape = RoundedCornerShape(p.radius)
    Row(
        Modifier.clip(shape).background(if (checked) p.accentSoft else Color.Transparent, shape)
            .border(1.dp, if (checked) p.accent.copy(alpha = 0.45f) else p.border, shape)
            .clickable { onChange(!checked) }
            .padding(horizontal = 8.dp, vertical = 5.dp),
        verticalAlignment = Alignment.CenterVertically,
    ) {
        Text(if (checked) "☑" else "☐", color = if (checked) p.accent else p.muted, fontSize = 13.sp)
        Spacer(Modifier.width(4.dp))
        Text(text, color = if (checked) p.text else p.text2, fontSize = 12.sp)
    }
}

@Composable
private fun FieldEditorCard(field: FieldDraft, onChange: (FieldDraft) -> Unit, onRemove: () -> Unit, onCopy: () -> Unit) {
    val p = LocalPalette.current
    val opts = field.options
    val copyable = field.type == "password" || (field.sensitive && field.type in listOf("text", "url", "number"))
    PanelBox(Modifier.fillMaxWidth(), p = p, background = p.panel2, contentPadding = PaddingValues(10.dp)) {
        Column(Modifier.fillMaxWidth()) {
            Row(verticalAlignment = Alignment.CenterVertically) {
                Text(
                    field.label.ifEmpty { "（未命名字段）" } + if (field.sensitive) " · 敏感" else "",
                    color = p.text2, fontSize = 13.sp, fontWeight = FontWeight.Medium,
                    modifier = Modifier.weight(1f),
                )
                if (copyable) {
                    SmallGlyph("⧉", "复制字段内容", onCopy, tint = p.accent)
                    Spacer(Modifier.width(4.dp))
                }
                SmallGlyph("✕", "移除字段「${field.label}」", onRemove, danger = true)
            }
            Spacer(Modifier.height(6.dp))
            when (field.type) {
                "password" -> PasswordField(field.value, { onChange(field.copy(value = it)) }, placeholder = "输入密码")
                "text" -> if (field.sensitive) {
                    PasswordField(field.value, { onChange(field.copy(value = it)) }, placeholder = field.label)
                } else {
                    AppTextField(field.value, { onChange(field.copy(value = it)) }, placeholder = field.label)
                }
                "textarea" -> AppTextField(field.value, { onChange(field.copy(value = it)) }, placeholder = field.label, singleLine = false, minLines = 2)
                "url" -> AppTextField(field.value, { onChange(field.copy(value = it)) }, placeholder = "https://…", keyboardType = KeyboardType.Uri)
                "date" -> AppTextField(field.value, { onChange(field.copy(value = it)) }, placeholder = "YYYY-MM-DD")
                "number" -> AppTextField(field.value, { onChange(field.copy(value = it)) }, placeholder = "数字", keyboardType = KeyboardType.Number)
                "select" -> {
                    val options = listOf("" to "未选择") + opts.map { it to it } +
                        (if (field.value.isNotEmpty() && field.value !in opts) listOf(field.value to "${field.value}（自定义）") else emptyList())
                    val label = options.firstOrNull { it.first == field.value }?.second ?: "未选择"
                    Selector(label, options, field.value, { onChange(field.copy(value = it)) })
                }
                "multiselect" -> {
                    if (opts.isEmpty()) Hint("该字段还没有可选项")
                    val selected = field.value.split("|").map { it.trim() }.filter { it.isNotEmpty() }
                    FlowRowSimple {
                        for (o in opts) {
                            val on = o in selected
                            val shape = RoundedCornerShape(p.radius)
                            Row(
                                Modifier.clip(shape).background(if (on) p.accentSoft else Color.Transparent, shape)
                                    .border(1.dp, if (on) p.accent.copy(alpha = 0.45f) else p.border, shape)
                                    .clickable {
                                        val next = if (on) selected.filter { it != o } else selected + o
                                        onChange(field.copy(value = next.joinToString(" | ")))
                                    }
                                    .padding(horizontal = 8.dp, vertical = 5.dp),
                                verticalAlignment = Alignment.CenterVertically,
                            ) {
                                Text(if (on) "☑" else "☐", color = if (on) p.accent else p.muted, fontSize = 13.sp)
                                Spacer(Modifier.width(4.dp))
                                Text(o, color = if (on) p.text else p.text2, fontSize = 12.sp)
                            }
                        }
                    }
                }
                "checkbox" -> CheckRow(field.value == "true", { onChange(field.copy(value = if (it) "true" else "")) }, if (field.value == "true") "是" else "否")
                else -> AppTextField(field.value, { onChange(field.copy(value = it)) }, placeholder = field.label)
            }
        }
    }
}
