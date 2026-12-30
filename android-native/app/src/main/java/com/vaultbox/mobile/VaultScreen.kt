package com.vaultbox.mobile

import androidx.compose.foundation.background
import androidx.compose.foundation.border
import androidx.compose.foundation.clickable
import androidx.compose.foundation.interaction.MutableInteractionSource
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
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.foundation.lazy.items
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.foundation.verticalScroll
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
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.style.TextAlign
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import org.json.JSONArray
import org.json.JSONObject
import kotlinx.coroutines.launch

sealed class MainView {
    object All : MainView()
    object Favorites : MainView()
    object Security : MainView()
    object Trash : MainView()
    data class Category(val id: String) : MainView()
    data class Tag(val name: String) : MainView()
}

data class EditorTarget(val item: JSONObject, val isNew: Boolean)

@Composable
fun GlyphButton(glyph: String, desc: String, onClick: () -> Unit, modifier: Modifier = Modifier, tint: Color? = null, enabled: Boolean = true, sizeDp: Int = 40) {
    val p = LocalPalette.current
    val shape = RoundedCornerShape(p.radius)
    Box(
        modifier
            .size(sizeDp.dp)
            .clip(shape)
            .background(p.panel3, shape)
            .border(1.dp, p.border, shape)
            .clickable(enabled = enabled) { onClick() }
            .semantics { contentDescription = desc },
        contentAlignment = Alignment.Center,
    ) {
        Text(glyph, color = tint ?: if (enabled) p.text else p.muted, fontSize = (if (sizeDp >= 40) 17 else 14).sp)
    }
}

private fun JSONArray.putOrReplace(item: JSONObject, id: String) {
    for (i in 0 until length()) {
        val o = optJSONObject(i) ?: continue
        if (o.str("id") == id) {
            put(i, item)
            return
        }
    }
    put(item)
}

@Composable
fun VaultScreen(store: VaultStore) {
    val p = LocalPalette.current
    val data = store.data
    var view by remember { mutableStateOf<MainView>(MainView.All) }
    var query by remember { mutableStateOf("") }
    var sort by remember { mutableStateOf("updated") }
    var navOpen by remember { mutableStateOf(false) }
    var settingsOpen by remember { mutableStateOf(false) }
    var settingsTab by remember { mutableStateOf(0) }
    var editor by remember { mutableStateOf<EditorTarget?>(null) }
    var confirm by remember { mutableStateOf<ConfirmSpec?>(null) }

    val allItems = data.items()
    val activeItems = allItems.filter { it.str("deletedAt").isEmpty() }
    val trashItems = allItems.filter { it.str("deletedAt").isNotEmpty() }
    val favoriteCount = activeItems.count { it.bool("favorite") }
    val audit = auditVault(data)
    val sortedCategories = data.categories().sortedBy { it.optDouble("order", 0.0) }
    val categoryCounts = activeItems.groupingBy { it.str("categoryId") }.eachCount()
    val tagCounts = HashMap<String, Int>()
    for (it in activeItems) for (t in it.arr("tags").strings()) tagCounts[t] = (tagCounts[t] ?: 0) + 1
    val allTagNames = (data.tags().map { it.str("name") } + tagCounts.keys)
        .filter { it.isNotEmpty() }
        .distinct()
        .sortedWith(compareByDescending<String> { tagCounts[it] ?: 0 }.thenBy { it.lowercase() })

    val q = query.trim()
    val visibleItems: List<JSONObject> = run {
        if (view is MainView.Security) return@run emptyList()
        val base = when (val v = view) {
            is MainView.All -> activeItems
            is MainView.Favorites -> activeItems.filter { it.bool("favorite") }
            is MainView.Category -> activeItems.filter { it.str("categoryId") == v.id }
            is MainView.Tag -> activeItems.filter { v.name in it.arr("tags").strings() }
            is MainView.Trash -> trashItems
            else -> emptyList()
        }
        val filtered = if (q.isEmpty()) base else base.filter { matchesQuery(buildHaystack(it), q) }
        when {
            view is MainView.Trash -> filtered.sortedByDescending { it.str("deletedAt") }
            sort == "title" -> filtered.sortedBy { it.str("title").lowercase() }
            sort == "created" -> filtered.sortedByDescending { it.str("createdAt") }
            else -> filtered.sortedByDescending { it.str("updatedAt") }
        }
    }

    fun openNew() {
        navOpen = false
        val catId = (view as? MainView.Category)?.id ?: data.categories().sortedBy { it.optDouble("order", 0.0) }.firstOrNull()?.str("id") ?: ""
        val it = emptyItem(data, catId)
        if (view is MainView.Tag) it.put("tags", JSONArray().put((view as MainView.Tag).name))
        editor = EditorTarget(it, true)
    }

    fun toggleFavorite(item: JSONObject) {
        val id = item.str("id")
        val now = nowIso()
        store.commit { d ->
            val arr = d.arr("items")
            for (i in 0 until arr.length()) {
                val o = arr.optJSONObject(i) ?: continue
                if (o.str("id") == id) {
                    val copy = JSONObject(o.toString())
                    copy.put("favorite", !o.bool("favorite"))
                    copy.put("updatedAt", now)
                    arr.put(i, copy)
                }
            }
            d.put("items", arr)
        }
    }

    fun handleSaveItem(item: JSONObject, isNew: Boolean) {
        store.commit { d ->
            val arr = d.arr("items")
            arr.putOrReplace(item, item.str("id"))
            d.put("items", arr)
            d.put("tags", ensureTags(d.tags(), item.arr("tags").strings()))
        }
        editor = null
        val title = item.str("title")
        store.toast(ToastKind.OK, if (isNew) "已添加「$title」" else "已保存「$title」")
        if (isNew) {
            val v = view
            if (v is MainView.Favorites && !item.bool("favorite")) view = MainView.All
            else if (v is MainView.Security || v is MainView.Trash) view = MainView.All
            else if (v is MainView.Category && v.id != item.str("categoryId")) view = MainView.Category(item.str("categoryId"))
            else if (v is MainView.Tag && v.name !in item.arr("tags").strings()) view = MainView.All
            if (q.isNotEmpty() && !matchesQuery(buildHaystack(item), q)) query = ""
        }
    }

    fun confirmMoveToTrash(item: JSONObject) {
        val title = item.str("title").ifEmpty { "（未命名）" }
        confirm = ConfirmSpec(
            title = "移到回收站",
            message = "将「$title」移到回收站？\n它不会出现在账号列表和安全检测中，可以随时在回收站中还原，或彻底删除。",
            confirmLabel = "移到回收站",
            danger = true,
        ) {
            val now = nowIso()
            val id = item.str("id")
            store.commit { d ->
                val arr = d.arr("items")
                for (i in 0 until arr.length()) {
                    val o = arr.optJSONObject(i) ?: continue
                    if (o.str("id") == id) {
                        val copy = JSONObject(o.toString())
                        copy.put("deletedAt", now)
                        copy.put("updatedAt", now)
                        arr.put(i, copy)
                    }
                }
                d.put("items", arr)
            }
            editor = null
            store.toast(ToastKind.OK, "已将「${item.str("title").ifEmpty { "未命名" }}」移到回收站")
        }
    }

    fun restoreFromTrash(item: JSONObject) {
        val now = nowIso()
        val id = item.str("id")
        store.commit { d ->
            val arr = d.arr("items")
            for (i in 0 until arr.length()) {
                val o = arr.optJSONObject(i) ?: continue
                if (o.str("id") == id) {
                    val copy = JSONObject(o.toString())
                    copy.put("deletedAt", JSONObject.NULL)
                    copy.put("updatedAt", now)
                    arr.put(i, copy)
                }
            }
            d.put("items", arr)
        }
        store.toast(ToastKind.OK, "已还原「${item.str("title").ifEmpty { "未命名" }}」")
    }

    fun confirmPurge(item: JSONObject) {
        val title = item.str("title").ifEmpty { "（未命名）" }
        confirm = ConfirmSpec(
            title = "彻底删除账号",
            message = "确定要彻底删除「$title」吗？\n此操作不可撤销，账号及其自定义字段将从保险库中永久移除（已有备份不受影响）。",
            confirmLabel = "彻底删除",
            danger = true,
        ) {
            val id = item.str("id")
            store.commit { d ->
                val arr = d.arr("items")
                val next = JSONArray()
                for (i in 0 until arr.length()) {
                    val o = arr.optJSONObject(i)
                    if (o != null && o.str("id") != id) next.put(o)
                }
                d.put("items", next)
            }
            store.toast(ToastKind.OK, "已彻底删除「${item.str("title").ifEmpty { "未命名" }}」")
        }
    }

    fun confirmEmptyTrash() {
        val count = trashItems.size
        confirm = ConfirmSpec(
            title = "清空回收站",
            message = "确定要清空回收站吗？其中 $count 个账号将被永久删除，此操作不可撤销（已有备份不受影响）。",
            confirmLabel = "彻底删除 $count 个账号",
            danger = true,
        ) {
            store.commit { d ->
                val arr = d.arr("items")
                val next = JSONArray()
                for (i in 0 until arr.length()) {
                    val o = arr.optJSONObject(i)
                    if (o != null && o.str("deletedAt").isEmpty()) next.put(o)
                }
                d.put("items", next)
            }
            store.toast(ToastKind.OK, "回收站已清空（$count 个账号被永久删除）")
        }
    }

    Box(Modifier.fillMaxSize()) {
        Column(Modifier.fillMaxSize().systemBarsPadding().imePadding()) {
            // ------------------------------------------------------- top bar
            Row(
                Modifier.fillMaxWidth().padding(start = 8.dp, end = 8.dp, top = 6.dp, bottom = 2.dp),
                verticalAlignment = Alignment.CenterVertically,
                horizontalArrangement = Arrangement.spacedBy(6.dp),
            ) {
                GlyphButton("☰", "打开导航", { navOpen = true })
                if (view !is MainView.Security) {
                    AppTextField(
                        value = query,
                        onValueChange = { query = it },
                        modifier = Modifier.weight(1f),
                        placeholder = if (view is MainView.Trash) "在回收站中搜索…" else "搜索标题、用户名、网址、标签…",
                        fontSize = 13.sp,
                        trailing = if (query.isNotEmpty()) "✕" else null,
                        onTrailingClick = { query = "" },
                    )
                } else {
                    Spacer(Modifier.weight(1f))
                }
                GlyphButton("⚙", "设置", { settingsTab = 0; settingsOpen = true })
                GlyphButton("🔒", "锁定保险库", { store.lockManual() })
            }

            // --------------------------------------------------------- content
            if (view is MainView.Security) {
                SecurityCenterContent(data, audit) { id ->
                    data.items().firstOrNull { it.str("id") == id }?.let { editor = EditorTarget(it, false) }
                }
            } else {
                val v = view
                var headTitle = "全部账号"
                var headSub = ""
                when (v) {
                    is MainView.All -> {
                        headSub = buildString {
                            append("共 ${activeItems.size} 个账号 · 收藏 $favoriteCount 个")
                            if (q.isNotEmpty()) append(" · 搜索匹配 ${visibleItems.size} 个")
                            if (audit.issueCount > 0) append(" · 安全中心待处理 ${audit.issueCount} 个")
                        }
                    }
                    is MainView.Favorites -> {
                        headTitle = "收藏夹"
                        headSub = if (q.isNotEmpty()) "收藏中搜索匹配 ${visibleItems.size} 个" else "标记了星标的常用账号会集中显示在这里。"
                    }
                    is MainView.Category -> {
                        val cat = categoryOf(data, v.id)
                        headTitle = "${cat?.str("icon")?.ifEmpty { "📁" } ?: "📁"} ${cat?.str("name") ?: "未知分类"}"
                        val tpl = cat?.let { templateOf(data, it.str("templateId")) }
                        headSub = if (q.isNotEmpty()) "分类内搜索匹配 ${visibleItems.size} 个"
                        else if (tpl != null && tpl.str("name").isNotEmpty()) {
                            val labels = tpl.arr("fields").objects().map { it.str("label") }
                            "字段模板：${tpl.str("name")}（${labels.size} 个字段" +
                                (if (labels.isNotEmpty()) "：${labels.take(6).joinToString("、")}${if (labels.size > 6) "…" else ""}" else "") + "）"
                        } else "该分类没有字段模板。"
                    }
                    is MainView.Tag -> {
                        headTitle = "#${v.name}"
                        headSub = if (q.isNotEmpty()) "标签内搜索匹配 ${visibleItems.size} 个" else "带有此标签的全部账号。"
                    }
                    is MainView.Trash -> {
                        headTitle = "回收站"
                        headSub = "回收站中的账号不会出现在其他列表和安全检测中；可随时还原或彻底删除。"
                    }
                    else -> {}
                }
                val showSort = v !is MainView.Trash

                LazyColumn(
                    Modifier.fillMaxSize(),
                    contentPadding = PaddingValues(start = 12.dp, end = 12.dp, top = 4.dp, bottom = 24.dp),
                    verticalArrangement = Arrangement.spacedBy(8.dp),
                ) {
                    item(key = "head") {
                        Column(Modifier.fillMaxWidth()) {
                            Row(verticalAlignment = Alignment.CenterVertically) {
                                Text(headTitle, color = p.text, fontSize = 21.sp, fontWeight = FontWeight.Bold, modifier = Modifier.weight(1f), maxLines = 1, overflow = TextOverflow.Ellipsis)
                                if (v is MainView.Trash && trashItems.isNotEmpty()) {
                                    VButton("清空回收站", { confirmEmptyTrash() }, kind = BtnKind.Danger, small = true)
                                    Spacer(Modifier.width(6.dp))
                                }
                                VButton("＋ 新建账号", { openNew() }, small = true)
                            }
                            Spacer(Modifier.height(4.dp))
                            Text(headSub, color = p.muted, fontSize = 12.sp, lineHeight = 17.sp)
                            Spacer(Modifier.height(6.dp))
                            Row(verticalAlignment = Alignment.CenterVertically) {
                                SaveChip(store)
                                Spacer(Modifier.weight(1f))
                                if (showSort) {
                                    val sortLabels = mapOf("updated" to "最近修改", "title" to "按名称", "created" to "最近创建")
                                    Selector(
                                        label = sortLabels[sort] ?: "最近修改",
                                        options = listOf("updated" to "最近修改", "title" to "按名称", "created" to "最近创建"),
                                        selectedKey = sort,
                                        onSelect = { sort = it },
                                        modifier = Modifier.width(116.dp),
                                    )
                                }
                            }
                        }
                    }

                    if (visibleItems.isEmpty()) {
                        item(key = "empty") {
                            EmptyState(v, data, q, catName = (v as? MainView.Category)?.let { categoryOf(data, it.id)?.str("name") } ?: "",
                                onNew = { openNew() }, onClearSearch = { query = "" },
                                onGoAll = { view = MainView.All })
                        }
                    } else {
                        items(visibleItems, key = { it.str("id") }) { item ->
                            if (v is MainView.Trash) {
                                TrashRow(
                                    item, categoryOf(data, item.str("categoryId")),
                                    onRestore = { restoreFromTrash(item) },
                                    onPurge = { confirmPurge(item) },
                                )
                            } else {
                                ItemRow(
                                    item = item,
                                    cat = categoryOf(data, item.str("categoryId")),
                                    tags = data.tags(),
                                    audit = audit,
                                    onOpen = { editor = EditorTarget(item, false) },
                                    onToggleFav = { toggleFavorite(item) },
                                    onCopyUser = { store.copy(item.str("username"), "用户名") },
                                    onCopyPass = { store.copy(item.str("password"), "密码") },
                                    onEdit = { editor = EditorTarget(item, false) },
                                )
                            }
                        }
                        if (v is MainView.All) {
                            item(key = "tip") {
                                val secs = data.settings().int("clipboardClearSeconds", 20)
                                Hint(
                                    "小提示：点击条目可编辑；条目下方可快速复制用户名或密码，复制后剪贴板会" +
                                        (if (secs > 0) "在 $secs 秒后自动清除" else "按设置不自动清除（建议开启自动清除）") + "。",
                                    modifier = Modifier.padding(top = 4.dp),
                                )
                            }
                        }
                    }
                }
            }
        }

        // ------------------------------------------------------------ drawer
        if (navOpen) {
            Box(
                Modifier.fillMaxSize().background(Color.Black.copy(alpha = 0.45f))
                    .clickable(interactionSource = remember { MutableInteractionSource() }, indication = null) { navOpen = false },
            )
            Box(
                Modifier.align(Alignment.CenterStart).fillMaxHeight().width(312.dp).background(p.sideBg)
                    .clickable(interactionSource = remember { MutableInteractionSource() }, indication = null) {},
            ) {
                DrawerContent(
                    store = store,
                    data = data,
                    view = view,
                    activeCount = activeItems.size,
                    favoriteCount = favoriteCount,
                    issueCount = audit.issueCount,
                    trashCount = trashItems.size,
                    categories = sortedCategories,
                    categoryCounts = categoryCounts,
                    tagNames = allTagNames,
                    tagCounts = tagCounts,
                    onSelect = { v ->
                        view = v
                        query = ""
                        navOpen = false
                    },
                    onOpenTemplates = {
                        navOpen = false
                        settingsTab = 3
                        settingsOpen = true
                    },
                    onOpenSettings = {
                        navOpen = false
                        settingsTab = 0
                        settingsOpen = true
                    },
                    onLock = {
                        navOpen = false
                        store.lockManual()
                    },
                )
            }
        }

        // ------------------------------------------------- editor / settings
        if (editor != null) {
            val target = editor!!
            ItemEditorScreen(
                store = store,
                data = data,
                item = target.item,
                isNew = target.isNew,
                onSave = { saved -> handleSaveItem(saved, target.isNew) },
                onDelete = { confirmMoveToTrash(target.item) },
                onClose = { editor = null },
            )
        }
        if (settingsOpen) {
            SettingsScreen(store = store, data = data, initialTab = settingsTab, onClose = { settingsOpen = false })
        }
        ConfirmDialog(confirm, onDismiss = { confirm = null })
    }
}

@Composable
private fun SaveChip(store: VaultStore) {
    val p = LocalPalette.current
    val state = store.saveState
    val scope = androidx.compose.runtime.rememberCoroutineScope()
    val label = when (state) {
        SaveState.SAVED -> store.lastSavedAt?.let { "已保存 ${clockOf(it)}" } ?: "已保存"
        SaveState.DIRTY -> "有未保存更改"
        SaveState.SAVING -> "正在保存…"
        SaveState.ERROR -> "保存失败，点击重试"
    }
    val color = when (state) {
        SaveState.SAVED -> p.ok
        SaveState.DIRTY -> p.warning
        SaveState.SAVING -> p.muted
        SaveState.ERROR -> p.danger
    }
    val glyph = when (state) {
        SaveState.SAVED -> "✓"
        SaveState.DIRTY -> "◷"
        SaveState.SAVING -> "…"
        SaveState.ERROR -> "✕"
    }
    Row(
        Modifier
            .clip(RoundedCornerShape(p.radius))
            .clickable {
                if (state == SaveState.ERROR || state == SaveState.DIRTY) {
                    scope.launch {
                        val ok = store.saveNow()
                        if (ok) store.toast(ToastKind.OK, "已保存到本机保险库") else store.toast(ToastKind.ERR, "保存失败，请稍后重试")
                    }
                }
            }
            .padding(horizontal = 4.dp, vertical = 6.dp),
        verticalAlignment = Alignment.CenterVertically,
    ) {
        Text(glyph, color = color, fontSize = 11.sp)
        Spacer(Modifier.width(4.dp))
        Text(label, color = color, fontSize = 12.sp, maxLines = 1)
    }
}

// ----------------------------------------------------------------- drawer view

@Composable
private fun DrawerContent(
    store: VaultStore,
    data: JSONObject,
    view: MainView,
    activeCount: Int,
    favoriteCount: Int,
    issueCount: Int,
    trashCount: Int,
    categories: List<JSONObject>,
    categoryCounts: Map<String, Int>,
    tagNames: List<String>,
    tagCounts: Map<String, Int>,
    onSelect: (MainView) -> Unit,
    onOpenTemplates: () -> Unit,
    onOpenSettings: () -> Unit,
    onLock: () -> Unit,
) {
    val p = LocalPalette.current
    Column(Modifier.fillMaxSize().systemBarsPadding().verticalScroll(rememberScrollState()).padding(horizontal = 10.dp, vertical = 8.dp)) {
        Row(verticalAlignment = Alignment.CenterVertically, modifier = Modifier.padding(horizontal = 6.dp, vertical = 6.dp)) {
            BrandMark(36.dp)
            Spacer(Modifier.width(10.dp))
            Column(Modifier.weight(1f)) {
                Text("VaultBox", color = p.sideActiveText, fontSize = 17.sp, fontWeight = FontWeight.Bold)
                Text(data.str("vaultName", "我的保险库"), color = p.sideMuted, fontSize = 12.sp, maxLines = 1, overflow = TextOverflow.Ellipsis)
            }
        }
        Spacer(Modifier.height(6.dp))
        DrawerNavItem("🛡", "全部账号", activeCount, view is MainView.All) { onSelect(MainView.All) }
        DrawerNavItem("★", "收藏夹", favoriteCount, view is MainView.Favorites) { onSelect(MainView.Favorites) }
        DrawerNavItem("✓", "安全中心", issueCount, view is MainView.Security, highlightCount = issueCount > 0) { onSelect(MainView.Security) }
        DrawerNavItem("🗑", "回收站", trashCount, view is MainView.Trash) { onSelect(MainView.Trash) }

        Spacer(Modifier.height(10.dp))
        Row(Modifier.fillMaxWidth().padding(horizontal = 8.dp), verticalAlignment = Alignment.CenterVertically) {
            Text("分类", color = p.sideMuted, fontSize = 12.sp, fontWeight = FontWeight.SemiBold, modifier = Modifier.weight(1f))
            Text(
                "＋",
                color = p.sideText,
                fontSize = 16.sp,
                modifier = Modifier
                    .clip(RoundedCornerShape(p.radiusSm))
                    .clickable { onOpenTemplates() }
                    .semantics { contentDescription = "管理分类与字段模板" }
                    .padding(horizontal = 8.dp, vertical = 2.dp),
            )
        }
        for (c in categories) {
            val active = (view as? MainView.Category)?.id == c.str("id")
            DrawerNavItem(c.str("icon").ifEmpty { "📁" }, c.str("name"), categoryCounts[c.str("id")] ?: 0, active) { onSelect(MainView.Category(c.str("id"))) }
        }

        Spacer(Modifier.height(10.dp))
        Text("标签", color = p.sideMuted, fontSize = 12.sp, fontWeight = FontWeight.SemiBold, modifier = Modifier.padding(horizontal = 8.dp))
        if (tagNames.isEmpty()) {
            Hint("还没有标签。编辑账号时可添加标签（如「游戏」「工作」）。", modifier = Modifier.padding(horizontal = 8.dp, vertical = 4.dp), color = p.sideMuted)
        } else {
            for (name in tagNames) {
                val active = (view as? MainView.Tag)?.name == name
                val color = parseHexColor(tagColor(name, data.tags()))
                Row(
                    Modifier.fillMaxWidth()
                        .clip(RoundedCornerShape(p.radius))
                        .background(if (active) p.sideActiveBg else Color.Transparent, RoundedCornerShape(p.radius))
                        .clickable { onSelect(MainView.Tag(name)) }
                        .padding(horizontal = 10.dp, vertical = 9.dp),
                    verticalAlignment = Alignment.CenterVertically,
                ) {
                    Box(Modifier.size(8.dp).clip(RoundedCornerShape(50)).background(color))
                    Spacer(Modifier.width(10.dp))
                    Text(name, color = if (active) p.sideActiveText else p.sideText, fontSize = 14.sp, modifier = Modifier.weight(1f), maxLines = 1, overflow = TextOverflow.Ellipsis)
                    Text("${tagCounts[name] ?: 0}", color = p.sideMuted, fontSize = 12.sp)
                }
            }
        }
        Spacer(Modifier.height(14.dp))
        Row(Modifier.fillMaxWidth(), horizontalArrangement = Arrangement.spacedBy(8.dp)) {
            VButton("⚙ 设置", onOpenSettings, kind = BtnKind.Secondary, small = true, modifier = Modifier.weight(1f))
            VButton("🔒 锁定", onLock, kind = BtnKind.Secondary, small = true, modifier = Modifier.weight(1f))
        }
        Spacer(Modifier.height(8.dp))
    }
}

@Composable
private fun DrawerNavItem(glyph: String, label: String, count: Int, active: Boolean, highlightCount: Boolean = false, onClick: () -> Unit) {
    val p = LocalPalette.current
    Row(
        Modifier.fillMaxWidth()
            .clip(RoundedCornerShape(p.radius))
            .background(if (active) p.sideActiveBg else Color.Transparent, RoundedCornerShape(p.radius))
            .clickable { onClick() }
            .padding(horizontal = 10.dp, vertical = 9.dp),
        verticalAlignment = Alignment.CenterVertically,
    ) {
        Text(glyph, color = p.sideText, fontSize = 14.sp, modifier = Modifier.width(24.dp), textAlign = TextAlign.Center)
        Spacer(Modifier.width(4.dp))
        Text(
            label,
            color = if (active) p.sideActiveText else p.sideText,
            fontSize = 14.sp,
            fontWeight = if (active) FontWeight.SemiBold else FontWeight.Normal,
            modifier = Modifier.weight(1f),
            maxLines = 1,
        )
        if (highlightCount) {
            Chip("$count", p.warning, p.warning.copy(alpha = 0.16f), p.warning.copy(alpha = 0.3f))
        } else {
            Text("$count", color = p.sideMuted, fontSize = 12.sp)
        }
    }
}

// --------------------------------------------------------------------- rows

@Composable
private fun AvatarBox(cat: JSONObject?, alpha: Float = 1f) {
    val p = LocalPalette.current
    val color = cat?.let { parseHexColor(it.str("color"), p.accent) } ?: p.accent
    val shape = RoundedCornerShape(p.radius)
    Box(
        Modifier.size(46.dp).clip(shape).background(color.copy(alpha = 0.12f * alpha), shape)
            .border(1.dp, color.copy(alpha = 0.3f * alpha), shape),
        contentAlignment = Alignment.Center,
    ) {
        Text(cat?.str("icon")?.ifEmpty { "🔐" } ?: "🔐", fontSize = 20.sp)
    }
}

@Composable
private fun RowAction(text: String, onClick: (() -> Unit)?, color: Color, enabled: Boolean = true, desc: String? = null) {
    val p = LocalPalette.current
    Text(
        text,
        color = if (enabled) color else p.muted2.copy(alpha = 0.7f),
        fontSize = 12.sp,
        fontWeight = FontWeight.Medium,
        maxLines = 1,
        modifier = Modifier
            .clip(RoundedCornerShape(p.radiusSm))
            .clickable(enabled = enabled && onClick != null) { onClick?.invoke() }
            .let { if (desc != null) it.semantics { contentDescription = desc } else it }
            .padding(horizontal = 7.dp, vertical = 6.dp),
    )
}

@Composable
private fun ItemRow(
    item: JSONObject,
    cat: JSONObject?,
    tags: List<JSONObject>,
    audit: AuditResult,
    onOpen: () -> Unit,
    onToggleFav: () -> Unit,
    onCopyUser: () -> Unit,
    onCopyPass: () -> Unit,
    onEdit: () -> Unit,
) {
    val p = LocalPalette.current
    val id = item.str("id")
    val title = item.str("title").ifEmpty { "（未命名）" }
    val username = item.str("username")
    val host = hostOf(item.str("url"))
    val favorite = item.bool("favorite")
    val weak = audit.weak.any { it.item.str("id") == id }
    val reused = audit.reused.any { g -> g.items.any { it.str("id") == id } }
    val old = audit.old.any { it.item.str("id") == id }
    val expired = audit.expired.any { it.item.str("id") == id }
    val tagList = item.arr("tags").strings()

    PanelBox(
        Modifier.fillMaxWidth().clip(RoundedCornerShape(p.radiusLg)).clickable { onOpen() },
        p = p,
        background = p.panel.copy(alpha = if (p.gradientBg) 0.72f else 1f),
        contentPadding = PaddingValues(12.dp),
    ) {
        Column(Modifier.fillMaxWidth()) {
            Row(verticalAlignment = Alignment.Top) {
                AvatarBox(cat)
                Spacer(Modifier.width(10.dp))
                Column(Modifier.weight(1f)) {
                    Row(verticalAlignment = Alignment.CenterVertically) {
                        if (favorite) {
                            Text("★", color = p.warning, fontSize = 12.sp)
                            Spacer(Modifier.width(4.dp))
                        }
                        Text(title, color = p.text, fontSize = 15.sp, fontWeight = FontWeight.SemiBold, maxLines = 1, overflow = TextOverflow.Ellipsis)
                    }
                    Spacer(Modifier.height(3.dp))
                    Row(verticalAlignment = Alignment.CenterVertically) {
                        Text(
                            if (username.isEmpty()) "（无用户名）" else username,
                            color = if (username.isEmpty()) p.muted else p.text2,
                            fontSize = 12.sp, maxLines = 1, overflow = TextOverflow.Ellipsis,
                            modifier = Modifier.weight(1f, fill = false),
                        )
                        if (host.isNotEmpty()) {
                            Text(" · ", color = p.muted, fontSize = 12.sp)
                            Text(host, color = p.text2, fontSize = 12.sp, maxLines = 1, overflow = TextOverflow.Ellipsis, modifier = Modifier.weight(1f, fill = false))
                        }
                    }
                    Spacer(Modifier.height(6.dp))
                    FlowRowSimple {
                        if (expired) Chip("已过期", p.danger, p.dangerSoft, p.danger.copy(alpha = 0.3f))
                        if (weak) Chip("弱密码", p.danger, p.dangerSoft, p.danger.copy(alpha = 0.3f))
                        if (reused) Chip("重复密码", p.warning, p.warningSoft, p.warning.copy(alpha = 0.3f))
                        if (old) Chip("${OLD_PASSWORD_DAYS}+ 天未换", p.warning, p.warningSoft, p.warning.copy(alpha = 0.3f))
                        for (t in tagList.take(2)) {
                            val tc = parseHexColor(tagColor(t, tags))
                            TagChip(t, tc)
                        }
                        if (tagList.size > 2) Chip("+${tagList.size - 2}", p.muted, p.panel2, p.border)
                        if (cat != null) {
                            val cc = parseHexColor(cat.str("color"), p.accent)
                            Chip(cat.str("name"), cc, Color.Transparent, cc.copy(alpha = 0.35f))
                        }
                    }
                }
            }
            Spacer(Modifier.height(4.dp))
            Row(Modifier.fillMaxWidth(), horizontalArrangement = Arrangement.End, verticalAlignment = Alignment.CenterVertically) {
                RowAction(if (favorite) "★ 已收藏" else "☆ 收藏", onToggleFav, if (favorite) p.warning else p.muted, desc = if (favorite) "取消收藏" else "收藏")
                RowAction("复制用户名", onCopyUser, p.accent, enabled = username.isNotEmpty())
                RowAction("复制密码", onCopyPass, p.accent, enabled = item.str("password").isNotEmpty())
                RowAction("编辑", onEdit, p.text2)
            }
        }
    }
}

@Composable
private fun TrashRow(item: JSONObject, cat: JSONObject?, onRestore: () -> Unit, onPurge: () -> Unit) {
    val p = LocalPalette.current
    val title = item.str("title").ifEmpty { "（未命名）" }
    val username = item.str("username")
    PanelBox(Modifier.fillMaxWidth(), p = p, contentPadding = PaddingValues(12.dp)) {
        Column(Modifier.fillMaxWidth()) {
            Row(verticalAlignment = Alignment.Top) {
                AvatarBox(cat, alpha = 0.75f)
                Spacer(Modifier.width(10.dp))
                Column(Modifier.weight(1f)) {
                    Text(title, color = p.text.copy(alpha = 0.86f), fontSize = 15.sp, fontWeight = FontWeight.SemiBold, maxLines = 1, overflow = TextOverflow.Ellipsis)
                    Spacer(Modifier.height(3.dp))
                    Text(
                        (if (username.isNotEmpty()) "$username · " else "") + "删除于 ${formatDateTime(item.str("deletedAt"))}",
                        color = p.muted, fontSize = 12.sp, maxLines = 1, overflow = TextOverflow.Ellipsis,
                    )
                    if (cat != null) {
                        Spacer(Modifier.height(6.dp))
                        val cc = parseHexColor(cat.str("color"), p.accent)
                        Chip(cat.str("name"), cc, Color.Transparent, cc.copy(alpha = 0.35f))
                    }
                }
            }
            Spacer(Modifier.height(8.dp))
            Row(Modifier.fillMaxWidth(), horizontalArrangement = Arrangement.End, verticalAlignment = Alignment.CenterVertically) {
                VButton("还原", onRestore, kind = BtnKind.Secondary, small = true, leading = "↺")
                Spacer(Modifier.width(8.dp))
                VButton("彻底删除", onPurge, kind = BtnKind.Danger, small = true, leading = "🗑")
            }
        }
    }
}

@Composable
private fun EmptyState(
    view: MainView,
    data: JSONObject,
    q: String,
    catName: String,
    onNew: () -> Unit,
    onClearSearch: () -> Unit,
    onGoAll: () -> Unit,
) {
    val p = LocalPalette.current
    val v = view
    var icon = "🛡"
    var title = ""
    var text = ""
    var action1Label: String? = null
    var action1: (() -> Unit)? = null
    var action2Label: String? = null
    var action2: (() -> Unit)? = null

    when (v) {
        is MainView.All -> {
            if (q.isEmpty()) {
                icon = "🛡"; title = "保险库还是空的"
                text = "点击「新建账号」添加第一个账号；也可以在「设置 → 手机同步」中与电脑版合并数据，或到「设置 → 分类与模板」调整游戏账号等分类的字段模板。"
                action1Label = "新建第一个账号"; action1 = onNew
            } else {
                icon = "🔍"; title = "没有找到匹配的账号"
                text = "换个关键词试试。支持按标题、用户名、网址、备注、标签、自定义文本字段搜索。"
                action1Label = "清除搜索"; action1 = onClearSearch
            }
        }
        is MainView.Favorites -> {
            if (q.isNotEmpty()) {
                icon = "🔍"; title = "收藏夹中没有匹配的账号"; text = "换个关键词，或清除搜索查看全部收藏。"
                action1Label = "清除搜索"; action1 = onClearSearch
            } else {
                icon = "★"; title = "还没有收藏的账号"
                text = "在账号上点击「收藏」，或在编辑账号时勾选收藏，常用的账号就会出现在这里。"
                action1Label = "查看全部账号"; action1 = onGoAll
            }
        }
        is MainView.Category -> {
            if (q.isNotEmpty()) {
                icon = "🔍"; title = "此分类中没有匹配的账号"; text = "换个关键词，或清除搜索查看此分类的全部账号。"
                action1Label = "清除搜索"; action1 = onClearSearch
            } else {
                icon = categoryOf(data, v.id)?.str("icon")?.ifEmpty { "📁" } ?: "📁"
                title = "「${catName.ifEmpty { "该分类" }}」还没有账号"
                text = "新建账号时会自动带出该分类的模板字段（例如游戏账号的区服、绑定手机、二级密码、会员到期日等）。"
                action1Label = "在「${catName.ifEmpty { "此分类" }}」新建账号"; action1 = onNew
            }
        }
        is MainView.Tag -> {
            icon = "🔍"; title = "没有带「${v.name}」标签的账号"; text = "可以在编辑账号时为它添加标签，或换一个标签查看。"
            action1Label = "查看全部账号"; action1 = onGoAll
        }
        is MainView.Trash -> {
            if (q.isNotEmpty()) {
                icon = "🔍"; title = "回收站中没有匹配的账号"; text = "换个关键词，或清除搜索。"
                action1Label = "清除搜索"; action1 = onClearSearch
            } else {
                icon = "🗑"; title = "回收站是空的"
                text = "在编辑账号时点击「移到回收站」，删除的账号会先来到这里，确认不再需要后再彻底删除。"
            }
        }
        else -> {}
    }

    Column(
        Modifier.fillMaxWidth().padding(horizontal = 24.dp, vertical = 36.dp),
        horizontalAlignment = Alignment.CenterHorizontally,
    ) {
        Text(icon, fontSize = 34.sp)
        Spacer(Modifier.height(10.dp))
        Text(title, color = p.text, fontSize = 17.sp, fontWeight = FontWeight.Bold, textAlign = TextAlign.Center)
        Spacer(Modifier.height(6.dp))
        Text(text, color = p.muted, fontSize = 13.sp, lineHeight = 19.sp, textAlign = TextAlign.Center)
        if (action1Label != null && action1 != null) {
            Spacer(Modifier.height(14.dp))
            VButton(action1Label, action1!!, kind = BtnKind.Secondary)
        }
        if (action2Label != null && action2 != null) {
            Spacer(Modifier.height(8.dp))
            VButton(action2Label, action2!!, kind = BtnKind.Secondary)
        }
    }
}

// ------------------------------------------------------------ security center

@Composable
private fun SecurityCenterContent(data: JSONObject, audit: AuditResult, onOpenItem: (String) -> Unit) {
    val p = LocalPalette.current
    var focus by remember { mutableStateOf<String?>(null) }
    fun show(k: String) = focus == null || focus == k

    Column(Modifier.fillMaxSize().verticalScroll(rememberScrollState()).padding(horizontal = 12.dp).padding(bottom = 28.dp)) {
        Row(verticalAlignment = Alignment.CenterVertically) {
            Column(Modifier.weight(1f)) {
                Row(verticalAlignment = Alignment.CenterVertically) {
                    Text("🛡", fontSize = 19.sp, color = p.accentStrong)
                    Spacer(Modifier.width(6.dp))
                    Text("安全中心", color = p.text, fontSize = 21.sp, fontWeight = FontWeight.Bold)
                    Spacer(Modifier.width(8.dp))
                    Text("${audit.totalActive} 个账号", color = p.muted, fontSize = 12.sp)
                }
                Spacer(Modifier.height(4.dp))
                Text("全部检测在本机完成，不会上传任何密码或账号信息。点击卡片可筛选对应问题，点击条目可直接编辑。", color = p.muted, fontSize = 12.sp, lineHeight = 17.sp)
            }
            if (focus != null) {
                Spacer(Modifier.width(8.dp))
                VButton("显示全部问题", { focus = null }, kind = BtnKind.Secondary, small = true)
            }
        }
        Spacer(Modifier.height(10.dp))

        val cards = listOf(
            listOf("weak", "弱密码", audit.weak.size, "密码强度为「很弱」或「弱」"),
            listOf("reused", "重复使用的密码", audit.reused.size, if (audit.reused.isNotEmpty()) "${audit.reused.size} 组 · 涉及 ${audit.reusedItemCount} 个账号" else "没有多个账号共用同一密码"),
            listOf("old", "长期未更换", audit.old.size, "密码超过 $OLD_PASSWORD_DAYS 天未修改"),
            listOf("expired", "已过期", audit.expired.size, "「会员/租赁到期日」等日期已过"),
        )
        for (r in 0 until 2) {
            Row(Modifier.fillMaxWidth(), horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                for (c in 0 until 2) {
                    val card = cards[r * 2 + c]
                    val key = card[0] as String
                    val num = card[2] as Int
                    val tone = when {
                        num == 0 -> p.ok
                        key == "weak" || key == "expired" -> p.danger
                        else -> p.warning
                    }
                    val selected = focus == key
                    PanelBox(
                        Modifier.weight(1f).clip(RoundedCornerShape(p.radiusLg)).clickable { focus = if (selected) null else key },
                        p = p,
                        background = p.panel.copy(alpha = if (p.gradientBg) 0.72f else 1f),
                        borderColor = if (selected) p.accent else p.border,
                        contentPadding = PaddingValues(12.dp),
                    ) {
                        Column(Modifier.fillMaxWidth()) {
                            Text("$num", color = if (num > 0) tone else p.text2, fontSize = 24.sp, fontWeight = FontWeight.Bold)
                            Spacer(Modifier.height(2.dp))
                            Text(card[1] as String, color = p.text2, fontSize = 13.sp, fontWeight = FontWeight.Medium)
                            Spacer(Modifier.height(3.dp))
                            Text(card[3] as String, color = p.muted, fontSize = 11.sp, lineHeight = 15.sp)
                        }
                    }
                }
            }
            if (r == 0) Spacer(Modifier.height(8.dp))
        }
        Spacer(Modifier.height(12.dp))

        if (audit.issueCount == 0) {
            OkBox("很好，没有发现需要处理的常见风险。\n当前 ${audit.totalActive} 个账号中没有弱密码、重复密码、超过 $OLD_PASSWORD_DAYS 天未更换的密码或已过期的账号。建议继续保持每个重要账号使用独立强密码，并定期检查备份。")
        } else {
            InfoBox("共 ${audit.issueCount} 个账号存在一项或多项待改善项。修复后这里会自动更新；回收站中的账号不参与检测。")
        }

        if (show("weak") && audit.weak.isNotEmpty()) {
            Spacer(Modifier.height(12.dp))
            Text("弱密码（${audit.weak.size}）", color = p.danger, fontSize = 14.sp, fontWeight = FontWeight.Bold)
            Spacer(Modifier.height(4.dp))
            for (w in audit.weak) AuditItemLink(data, w.item, "强度：${w.label}（约 ${Math.round(w.entropy)} bit）", p.warning, onOpenItem)
        }
        if (show("reused") && audit.reused.isNotEmpty()) {
            Spacer(Modifier.height(12.dp))
            Text("重复使用的密码（${audit.reused.size} 组，涉及 ${audit.reusedItemCount} 个账号）", color = p.warning, fontSize = 14.sp, fontWeight = FontWeight.Bold)
            for (g in audit.reused) {
                Spacer(Modifier.height(6.dp))
                Text(
                    "${"•".repeat(minOf(10, maxOf(4, g.password.length)))}（${g.password.length} 位）被 ${g.items.size} 个账号共用，建议改成各自独立的密码",
                    color = p.text2, fontSize = 12.sp, lineHeight = 17.sp,
                )
                for (it in g.items) AuditItemLink(data, it, "共用密码", p.warning, onOpenItem)
            }
        }
        if (show("old") && audit.old.isNotEmpty()) {
            Spacer(Modifier.height(12.dp))
            Text("超过 $OLD_PASSWORD_DAYS 天未更换的密码（${audit.old.size}）", color = p.warning, fontSize = 14.sp, fontWeight = FontWeight.Bold)
            Spacer(Modifier.height(4.dp))
            for (o in audit.old) AuditItemLink(data, o.item, "已 ${o.days} 天未修改", p.warning, onOpenItem)
        }
        if (show("expired") && audit.expired.isNotEmpty()) {
            Spacer(Modifier.height(12.dp))
            Text("已过期的账号（${audit.expired.size}）", color = p.danger, fontSize = 14.sp, fontWeight = FontWeight.Bold)
            Spacer(Modifier.height(4.dp))
            for (e in audit.expired) AuditItemLink(data, e.item, "到期日 ${formatDate(e.item.str("expireAt"))}（已过 ${e.daysOver} 天）", p.warning, onOpenItem)
        }
        if (audit.totalActive > 0) {
            Spacer(Modifier.height(14.dp))
            Hint("检测逻辑：弱密码按本机熵估算（大小写、数字、符号、重复字符与常见弱口令）判定；重复密码按完全相同比较；长期未更换以密码最后修改时间为准（超过 $OLD_PASSWORD_DAYS 天）；到期判断以本机当前时间为准。")
        }
    }
}

@Composable
private fun AuditItemLink(data: JSONObject, item: JSONObject, reason: String, reasonColor: Color, onOpenItem: (String) -> Unit) {
    val p = LocalPalette.current
    val cat = categoryOf(data, item.str("categoryId"))
    Row(
        Modifier.fillMaxWidth().padding(vertical = 5.dp)
            .clip(RoundedCornerShape(p.radius))
            .clickable { onOpenItem(item.str("id")) }
            .background(p.panel2, RoundedCornerShape(p.radius))
            .padding(horizontal = 10.dp, vertical = 8.dp),
        verticalAlignment = Alignment.CenterVertically,
    ) {
        Text(cat?.str("icon")?.ifEmpty { "🔐" } ?: "🔐", fontSize = 14.sp)
        Spacer(Modifier.width(6.dp))
        Text(item.str("title").ifEmpty { "（未命名）" }, color = p.text, fontSize = 13.sp, fontWeight = FontWeight.SemiBold, maxLines = 1, overflow = TextOverflow.Ellipsis, modifier = Modifier.weight(1f, fill = false))
        val u = item.str("username")
        if (u.isNotEmpty()) {
            Spacer(Modifier.width(6.dp))
            Text(u, color = p.muted, fontSize = 12.sp, maxLines = 1, overflow = TextOverflow.Ellipsis, modifier = Modifier.weight(1f, fill = false))
        }
        Spacer(Modifier.width(8.dp))
        Text(reason, color = reasonColor, fontSize = 11.sp, maxLines = 2, textAlign = TextAlign.End)
    }
}
