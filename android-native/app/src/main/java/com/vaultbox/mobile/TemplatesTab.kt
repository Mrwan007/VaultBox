package com.vaultbox.mobile

import androidx.compose.foundation.background
import androidx.compose.foundation.border
import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.PaddingValues
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.width
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.getValue
import androidx.compose.runtime.key
import androidx.compose.runtime.mutableStateListOf
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import org.json.JSONArray
import org.json.JSONObject

data class TemplateFieldDraft(
    val id: String,
    val label: String,
    val type: String,
    val sensitive: Boolean,
    val optionsText: String,
)

private fun splitOptions(text: String): List<String> =
    text.split(Regex("[,，\\n]")).map { it.trim() }.filter { it.isNotEmpty() }

private fun toDrafts(fields: JSONArray): List<TemplateFieldDraft> = fields.objects().map { f ->
    TemplateFieldDraft(
        id = f.str("id"),
        label = f.str("label"),
        type = f.str("type", "text"),
        sensitive = f.bool("sensitive"),
        optionsText = (f.optJSONArray("options")?.strings() ?: emptyList()).joinToString("，"),
    )
}

@Composable
fun TemplatesTabContent(store: VaultStore, data: JSONObject) {
    val p = LocalPalette.current
    val sorted = data.categories().sortedBy { it.optDouble("order", 0.0) }
    var selId by remember { mutableStateOf(sorted.firstOrNull()?.str("id") ?: "") }
    var rev by remember { mutableStateOf(0) }
    var delErr by remember { mutableStateOf("") }
    val sel = sorted.firstOrNull { it.str("id") == selId } ?: sorted.firstOrNull()

    fun addCategory() {
        val tplId = uid("tpl")
        val catId = uid("cat")
        val color = TAG_COLORS[sorted.size % TAG_COLORS.size]
        val order = (data.categories().maxOfOrNull { it.optDouble("order", 0.0) } ?: 0.0) + 1.0
        store.commit { d ->
            val tpls = d.arr("templates")
            tpls.put(
                JSONObject().put("id", tplId).put("name", "新分类模板").put("fields", JSONArray()).put("builtin", false),
            )
            d.put("templates", tpls)
            val cats = d.arr("categories")
            cats.put(
                JSONObject().put("id", catId).put("name", "新分类").put("icon", "📁").put("color", color)
                    .put("templateId", tplId).put("builtin", false).put("order", order),
            )
            d.put("categories", cats)
        }
        delErr = ""
        selId = catId
        rev++
        store.toast(ToastKind.OK, "已新增分类，请在下方修改名称、图标与字段模板后点击「保存分类与模板」")
    }

    Row(Modifier.fillMaxWidth(), verticalAlignment = Alignment.CenterVertically) {
        Text("分类（${sorted.size}）", color = p.muted, fontSize = 13.sp, fontWeight = FontWeight.SemiBold, modifier = Modifier.weight(1f))
        VButton("＋ 新增", { addCategory() }, kind = BtnKind.Secondary, small = true)
    }
    FlowRowSimple {
        for (c in sorted) {
            val active = sel?.str("id") == c.str("id")
            val count = data.items().count { it.str("categoryId") == c.str("id") && it.str("deletedAt").isEmpty() }
            val shape = RoundedCornerShape(p.radius)
            Row(
                Modifier.clip(shape).background(if (active) p.accentSoft else p.panel2, shape)
                    .border(1.dp, if (active) p.accent.copy(alpha = 0.5f) else p.border, shape)
                    .clickable {
                        selId = c.str("id")
                        delErr = ""
                    }
                    .padding(horizontal = 10.dp, vertical = 7.dp),
                verticalAlignment = Alignment.CenterVertically,
            ) {
                Text(c.str("icon").ifEmpty { "📁" }, fontSize = 13.sp)
                Spacer(Modifier.width(4.dp))
                Text(c.str("name"), color = if (active) p.accentStrong else p.text2, fontSize = 13.sp, fontWeight = if (active) FontWeight.SemiBold else FontWeight.Normal)
                Spacer(Modifier.width(5.dp))
                Text("$count", color = p.muted, fontSize = 11.sp)
            }
        }
    }
    Hint("字段模板决定新建账号时自动出现的额外字段；内置的「标题、用户名、密码、网址、分类、标签、备注」始终存在。")
    if (delErr.isNotEmpty()) ErrorBox(delErr)

    if (sel != null) {
        key("${sel.str("id")}:$rev:${sel.str("templateId")}") {
            CategoryEditor(
                store = store,
                data = data,
                cat = sel,
                categories = sorted,
                onSaved = { rev++ },
                onDeleted = {
                    selId = ""
                    rev++
                },
                onError = { delErr = it },
            )
        }
    } else {
        Hint("没有分类。请点击上方「新增」创建一个分类。")
    }
}

@Composable
private fun CategoryEditor(
    store: VaultStore,
    data: JSONObject,
    cat: JSONObject,
    categories: List<JSONObject>,
    onSaved: () -> Unit,
    onDeleted: () -> Unit,
    onError: (String) -> Unit,
) {
    val p = LocalPalette.current
    val catId = cat.str("id")
    val tpl = templateOf(data, cat.str("templateId"))
    var name by remember { mutableStateOf(cat.str("name")) }
    var icon by remember { mutableStateOf(cat.str("icon").ifEmpty { "📁" }) }
    var color by remember { mutableStateOf(cat.str("color").ifEmpty { "#22d3ee" }) }
    var templateId by remember { mutableStateOf(cat.str("templateId")) }
    var tplName by remember { mutableStateOf(tpl?.str("name") ?: "模板") }
    val fields = remember { mutableStateListOf<TemplateFieldDraft>().apply { addAll(toDrafts(tpl?.arr("fields") ?: JSONArray())) } }
    var err by remember { mutableStateOf("") }
    var confirm by remember { mutableStateOf<ConfirmSpec?>(null) }

    val sharedWith = categories.filter { it.str("templateId") == templateId && it.str("id") != catId }
    val itemsInCat = data.items().filter { it.str("categoryId") == catId }
    val activeCount = itemsInCat.count { it.str("deletedAt").isEmpty() }
    val recycledCount = itemsInCat.size - activeCount

    fun patchField(id: String, transform: (TemplateFieldDraft) -> TemplateFieldDraft) {
        val idx = fields.indexOfFirst { it.id == id }
        if (idx >= 0) fields[idx] = transform(fields[idx])
    }

    fun moveField(index: Int, dir: Int) {
        val j = index + dir
        if (j < 0 || j >= fields.size) return
        val tmp = fields[index]
        fields[index] = fields[j]
        fields[j] = tmp
    }

    fun addField() {
        fields.add(TemplateFieldDraft(uid("f"), "", "text", false, ""))
    }

    fun chooseTemplate(id: String) {
        templateId = id
        val t = templateOf(data, id)
        tplName = t?.str("name") ?: ""
        fields.clear()
        fields.addAll(toDrafts(t?.arr("fields") ?: JSONArray()))
    }

    fun save() {
        err = ""
        val n = name.trim()
        if (n.isEmpty()) {
            err = "分类名称不能为空"
            return
        }
        if (fields.any { it.label.trim().isEmpty() }) {
            err = "存在未填写名称的字段，请填写名称或删除该字段"
            return
        }
        val labels = fields.map { it.label.trim() }
        val dup = labels.firstOrNull { l -> labels.count { it == l } > 1 }
        if (dup != null) {
            err = "字段名称重复：「$dup」。请使用不同名称。"
            return
        }
        val nextFields = JSONArray()
        for (f in fields) {
            val o = JSONObject().put("id", f.id).put("label", f.label.trim()).put("type", f.type).put("sensitive", f.sensitive)
            if (f.type == "select" || f.type == "multiselect") o.put("options", JSONArray(splitOptions(f.optionsText)))
            nextFields.put(o)
        }
        val nextTplName = tplName.trim().ifEmpty { "${n}模板" }
        val nextIcon = icon.trim().ifEmpty { "📁" }
        store.commit { d ->
            val cats = d.arr("categories")
            for (i in 0 until cats.length()) {
                val c = cats.optJSONObject(i) ?: continue
                if (c.str("id") == catId) {
                    val copy = JSONObject(c.toString())
                    copy.put("name", n).put("icon", nextIcon).put("color", color).put("templateId", templateId)
                    cats.put(i, copy)
                }
            }
            d.put("categories", cats)
            val tpls = d.arr("templates")
            for (i in 0 until tpls.length()) {
                val t = tpls.optJSONObject(i) ?: continue
                if (t.str("id") == templateId) {
                    val copy = JSONObject(t.toString())
                    copy.put("name", nextTplName).put("fields", nextFields)
                    tpls.put(i, copy)
                }
            }
            d.put("templates", tpls)
        }
        onError("")
        store.toast(ToastKind.OK, "分类与字段模板已保存（对之后新建的账号和点击「同步模板字段」时生效）")
        onSaved()
    }

    fun delete() {
        onError("")
        err = ""
        if (categories.size <= 1) {
            err = "至少需要保留一个分类"
            return
        }
        val fallback = categories.firstOrNull { it.str("id") != catId } ?: return
        val n = activeCount
        val recycled = recycledCount
        val msg = buildString {
            append("将删除分类「${cat.str("name")}」。")
            if (n + recycled > 0) {
                append("其中 ")
                if (n > 0) append("$n 个账号")
                if (n > 0 && recycled > 0) append("及")
                if (recycled > 0) append("回收站中的 $recycled 个账号")
                append("会移到「${fallback.str("name")}」，不会丢失。")
            } else append("该分类下没有账号。")
            append("\n字段模板与已有账号中的自定义字段会保留。此操作无法撤销（可从备份恢复）。")
        }
        confirm = ConfirmSpec(title = "删除分类", message = msg, confirmLabel = "删除分类", danger = true) {
            store.commit { d ->
                val cats = d.arr("categories")
                val nextCats = JSONArray()
                for (i in 0 until cats.length()) {
                    val c = cats.optJSONObject(i)
                    if (c != null && c.str("id") != catId) nextCats.put(c)
                }
                d.put("categories", nextCats)
                val items = d.arr("items")
                for (i in 0 until items.length()) {
                    val it = items.optJSONObject(i) ?: continue
                    if (it.str("categoryId") == catId) {
                        val copy = JSONObject(it.toString())
                        copy.put("categoryId", fallback.str("id"))
                        items.put(i, copy)
                    }
                }
                d.put("items", items)
            }
            store.toast(ToastKind.OK, "分类「${cat.str("name")}」已删除")
            onDeleted()
        }
    }

    // ------------------------------------------------------ basic info card
    PanelBox(Modifier.fillMaxWidth(), p = p, background = p.panel.copy(alpha = if (p.gradientBg) 0.72f else 1f), contentPadding = PaddingValues(12.dp)) {
        Column(Modifier.fillMaxWidth(), verticalArrangement = Arrangement.spacedBy(8.dp)) {
            Column {
                FormLabel("分类名称")
                AppTextField(name, { name = it }, placeholder = "分类名称", maxLength = 20)
            }
            Row(verticalAlignment = Alignment.Bottom) {
                Column(Modifier.width(110.dp)) {
                    FormLabel("图标")
                    AppTextField(icon, { icon = it }, placeholder = "📁", maxLength = 4, fontSize = 17.sp)
                }
                Spacer(Modifier.width(10.dp))
                Column(Modifier.weight(1f)) {
                    FormLabel("颜色")
                    FlowRowSimple(horizontalArrangement = Arrangement.spacedBy(6.dp), verticalArrangement = Arrangement.spacedBy(6.dp)) {
                        for (c in TAG_COLORS) {
                            val selected = color.equals(c, ignoreCase = true)
                            Box(
                                Modifier.size(24.dp).clip(CircleShape).background(parseHexColor(c))
                                    .border(if (selected) 2.dp else 0.dp, if (selected) p.text else Color.Transparent, CircleShape)
                                    .clickable { color = c },
                            )
                        }
                    }
                }
            }
            Hint("该分类当前有 $activeCount 个账号（回收站中 $recycledCount 个）。")
        }
    }

    // -------------------------------------------------------- template card
    PanelBox(Modifier.fillMaxWidth(), p = p, background = p.panel.copy(alpha = if (p.gradientBg) 0.72f else 1f), contentPadding = PaddingValues(12.dp)) {
        Column(Modifier.fillMaxWidth(), verticalArrangement = Arrangement.spacedBy(8.dp)) {
            Column {
                FormLabel("使用的字段模板")
                val tpls = data.templates()
                val opts = tpls.map { it.str("id") to "${it.str("name")}（${it.arr("fields").length()} 个字段）" }
                    .let { list ->
                        if (tpls.none { it.str("id") == templateId }) list + (templateId to (tplName.ifEmpty { "模板" })) else list
                    }
                val label = opts.firstOrNull { it.first == templateId }?.second ?: (tplName.ifEmpty { "模板" })
                Selector(label, opts, templateId, { chooseTemplate(it) })
            }
            Column {
                FormLabel("模板名称")
                AppTextField(tplName, { tplName = it }, placeholder = "模板名称", maxLength = 30)
            }
            if (sharedWith.isNotEmpty()) {
                InfoBox("该模板同时被 ${sharedWith.size} 个其他分类使用（${sharedWith.joinToString("、") { it.str("name") }}）。修改字段与模板名称会同时影响这些分类之后新建的账号。")
            }
            Row(Modifier.fillMaxWidth(), verticalAlignment = Alignment.CenterVertically) {
                Text("模板字段（${fields.size}）", color = p.text, fontSize = 14.sp, fontWeight = FontWeight.Bold, modifier = Modifier.weight(1f))
                VButton("＋ 添加字段", { addField() }, kind = BtnKind.Secondary, small = true)
            }
            if (fields.isEmpty()) {
                Hint("该模板没有额外字段，新建账号时只显示标题、用户名、密码、网址、分类、标签和备注。可点击「添加字段」增加，例如「区服」「绑定手机」「二级密码」。")
            }
            for (i in fields.indices) {
                val f = fields[i]
                key(f.id) {
                    PanelBox(Modifier.fillMaxWidth(), p = p, background = p.panel2, contentPadding = PaddingValues(10.dp)) {
                        Column(Modifier.fillMaxWidth(), verticalArrangement = Arrangement.spacedBy(6.dp)) {
                            Row(verticalAlignment = Alignment.CenterVertically) {
                                AppTextField(
                                    f.label,
                                    { v -> patchField(f.id) { it.copy(label = v) } },
                                    modifier = Modifier.weight(1f),
                                    placeholder = "字段名称（例如：区服/服务器）",
                                    maxLength = 30,
                                    fontSize = 13.sp,
                                )
                                Spacer(Modifier.width(4.dp))
                                MiniButton("↑", "上移", { moveField(i, -1) }, enabled = i > 0)
                                Spacer(Modifier.width(3.dp))
                                MiniButton("↓", "下移", { moveField(i, 1) }, enabled = i < fields.size - 1)
                                Spacer(Modifier.width(3.dp))
                                MiniButton("✕", "删除字段", { fields.removeAt(i) }, danger = true)
                            }
                            Row(verticalAlignment = Alignment.CenterVertically) {
                                Selector(
                                    label = FIELD_TYPE_LABELS[f.type] ?: f.type,
                                    options = FIELD_TYPES.map { it to (FIELD_TYPE_LABELS[it] ?: it) },
                                    selectedKey = f.type,
                                    onSelect = { v -> patchField(f.id) { it.copy(type = v) } },
                                    modifier = Modifier.weight(1f),
                                )
                                Spacer(Modifier.width(6.dp))
                                ToggleChip("敏感", f.sensitive, { v -> patchField(f.id) { it.copy(sensitive = v) } })
                            }
                            if (f.type == "select" || f.type == "multiselect") {
                                Column {
                                    Hint("可选项（逗号分隔）")
                                    AppTextField(
                                        f.optionsText,
                                        { v -> patchField(f.id) { it.copy(optionsText = v) } },
                                        placeholder = "例如：未实名，已实名，未成年限制",
                                        fontSize = 13.sp,
                                    )
                                }
                            }
                        }
                    }
                }
            }
        }
    }

    if (err.isNotEmpty()) ErrorBox(err)

    Row(Modifier.fillMaxWidth(), verticalAlignment = Alignment.CenterVertically) {
        VButton("删除此分类", { delete() }, kind = BtnKind.Danger, small = true, leading = "🗑")
        Spacer(Modifier.weight(1f))
        VButton("保存分类与模板", { save() }, leading = "💾")
    }
    ConfirmDialog(confirm, onDismiss = { confirm = null })
}
