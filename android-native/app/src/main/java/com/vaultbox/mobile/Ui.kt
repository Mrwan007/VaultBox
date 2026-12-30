package com.vaultbox.mobile

import androidx.compose.foundation.background
import androidx.compose.foundation.border
import androidx.compose.foundation.clickable
import androidx.compose.foundation.horizontalScroll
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
import androidx.compose.foundation.layout.widthIn
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.foundation.text.KeyboardActions
import androidx.compose.foundation.text.KeyboardOptions
import androidx.compose.material3.AlertDialog
import androidx.compose.material3.Checkbox
import androidx.compose.material3.CheckboxDefaults
import androidx.compose.material3.CircularProgressIndicator
import androidx.compose.material3.DropdownMenu
import androidx.compose.material3.DropdownMenuItem
import androidx.compose.material3.OutlinedTextField
import androidx.compose.material3.OutlinedTextFieldDefaults
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.graphics.Brush
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.text.TextStyle
import androidx.compose.ui.text.font.FontFamily
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.input.ImeAction
import androidx.compose.ui.text.input.KeyboardType
import androidx.compose.ui.text.input.PasswordVisualTransformation
import androidx.compose.ui.text.input.VisualTransformation
import androidx.compose.ui.text.style.TextAlign
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.Dp
import androidx.compose.ui.unit.TextUnit
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import androidx.compose.foundation.layout.FlowRow
import androidx.compose.foundation.layout.ExperimentalLayoutApi
import kotlinx.coroutines.delay
import org.json.JSONObject
import kotlin.math.roundToInt

enum class BtnKind { Primary, Secondary, Danger, Ghost }

@Composable
fun VButton(
    text: String,
    onClick: () -> Unit,
    modifier: Modifier = Modifier,
    kind: BtnKind = BtnKind.Primary,
    enabled: Boolean = true,
    small: Boolean = false,
    leading: String? = null,
    loading: Boolean = false,
    contentColorOverride: Color? = null,
) {
    val p = LocalPalette.current
    val bg: Color
    val fg: Color
    val borderColor: Color
    when (kind) {
        BtnKind.Primary -> {
            bg = p.accent
            fg = contentColorOverride ?: p.accentInk
            borderColor = p.accent
        }
        BtnKind.Secondary -> {
            bg = p.panel3
            fg = contentColorOverride ?: p.text
            borderColor = p.border
        }
        BtnKind.Danger -> {
            bg = p.dangerSoft
            fg = p.danger
            borderColor = p.danger.copy(alpha = 0.35f)
        }
        BtnKind.Ghost -> {
            bg = Color.Transparent
            fg = contentColorOverride ?: p.accent
            borderColor = Color.Transparent
        }
    }
    val shape = RoundedCornerShape(p.radius)
    val alpha = if (enabled && !loading) 1f else 0.45f
    Box(
        modifier
            .clip(shape)
            .background(if (enabled && !loading) bg else bg.copy(alpha = bg.alpha * 0.55f), shape)
            .border(1.dp, if (enabled && !loading) borderColor else borderColor.copy(alpha = 0.5f), shape)
            .clickable(enabled = enabled && !loading) { onClick() }
            .padding(horizontal = if (small) 10.dp else 16.dp, vertical = if (small) 6.dp else 10.dp),
        contentAlignment = Alignment.Center,
    ) {
        Row(verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.Center) {
            if (loading) {
                CircularProgressIndicator(Modifier.size(14.dp), color = fg.copy(alpha = 0.8f), strokeWidth = 2.dp)
                Spacer(Modifier.width(6.dp))
            } else if (leading != null) {
                Text(leading, color = if (enabled) fg else fg.copy(alpha = 0.45f), fontSize = if (small) 12.sp else 14.sp)
                Spacer(Modifier.width(6.dp))
            }
            Text(
                text,
                color = if (enabled) fg else fg.copy(alpha = 0.45f),
                fontSize = if (small) 13.sp else 14.sp,
                fontWeight = FontWeight.Medium,
                maxLines = 2,
                textAlign = TextAlign.Center,
            )
        }
    }
}

@Composable
fun LinkButton(text: String, onClick: () -> Unit, modifier: Modifier = Modifier, enabled: Boolean = true) {
    val p = LocalPalette.current
    Text(
        text,
        color = if (enabled) p.accent else p.muted,
        fontSize = 13.sp,
        modifier = modifier
            .clip(RoundedCornerShape(p.radiusSm))
            .clickable(enabled = enabled) { onClick() }
            .padding(horizontal = 6.dp, vertical = 6.dp),
    )
}

@Composable
fun AppTextField(
    value: String,
    onValueChange: (String) -> Unit,
    modifier: Modifier = Modifier,
    placeholder: String = "",
    singleLine: Boolean = true,
    mono: Boolean = false,
    enabled: Boolean = true,
    keyboardType: KeyboardType = KeyboardType.Text,
    imeAction: ImeAction = ImeAction.Default,
    onImeAction: (() -> Unit)? = null,
    visualTransformation: VisualTransformation = VisualTransformation.None,
    trailing: String? = null,
    onTrailingClick: (() -> Unit)? = null,
    maxLength: Int? = null,
    minLines: Int = 1,
    fontSize: TextUnit = 14.sp,
) {
    val p = LocalPalette.current
    val shape = RoundedCornerShape(p.radius)
    val textStyle = TextStyle(
        color = p.text,
        fontSize = fontSize,
        fontFamily = if (mono) FontFamily.Monospace else FontFamily.Default,
    )
    OutlinedTextField(
        value = value,
        onValueChange = { next ->
            if (maxLength == null) onValueChange(next)
            else if (next.codePointCount(0, next.length) <= maxLength) onValueChange(next)
        },
        modifier = modifier.fillMaxWidth(),
        enabled = enabled,
        placeholder = if (placeholder.isEmpty()) null else {
            { Text(placeholder, color = p.muted, fontSize = fontSize, maxLines = 1, overflow = TextOverflow.Ellipsis) }
        },
        textStyle = textStyle,
        singleLine = singleLine,
        minLines = minLines,
        maxLines = if (singleLine) 1 else 8,
        visualTransformation = visualTransformation,
        keyboardOptions = KeyboardOptions(keyboardType = keyboardType, imeAction = imeAction),
        keyboardActions = KeyboardActions(onAny = { onImeAction?.invoke() }),
        shape = shape,
        trailingIcon = if (trailing == null) null else {
            {
                Text(
                    trailing,
                    color = p.accent,
                    fontSize = 13.sp,
                    modifier = Modifier
                        .clip(RoundedCornerShape(p.radiusSm))
                        .clickable { onTrailingClick?.invoke() }
                        .padding(horizontal = 10.dp, vertical = 8.dp),
                )
            }
        },
        colors = OutlinedTextFieldDefaults.colors(
            focusedTextColor = p.text,
            unfocusedTextColor = p.text,
            disabledTextColor = p.muted,
            cursorColor = p.accent,
            focusedBorderColor = p.accent,
            unfocusedBorderColor = if (p.dark) p.borderStrong.copy(alpha = 0.45f) else p.border,
            disabledBorderColor = p.border,
            focusedContainerColor = p.panel2,
            unfocusedContainerColor = p.panel2,
            disabledContainerColor = p.panel2,
            focusedPlaceholderColor = p.muted,
            unfocusedPlaceholderColor = p.muted,
        ),
    )
}

@Composable
fun PasswordField(
    value: String,
    onValueChange: (String) -> Unit,
    modifier: Modifier = Modifier,
    placeholder: String = "",
    imeAction: ImeAction = ImeAction.Default,
    onImeAction: (() -> Unit)? = null,
    mono: Boolean = true,
) {
    var visible by remember { mutableStateOf(false) }
    AppTextField(
        value = value,
        onValueChange = onValueChange,
        modifier = modifier,
        placeholder = placeholder,
        mono = mono,
        keyboardType = KeyboardType.Password,
        imeAction = imeAction,
        onImeAction = onImeAction,
        visualTransformation = if (visible) VisualTransformation.None else PasswordVisualTransformation(),
        trailing = if (visible) "隐藏" else "显示",
        onTrailingClick = { visible = !visible },
    )
}

@Composable
fun Selector(
    label: String,
    options: List<Pair<String, String>>,
    selectedKey: String,
    onSelect: (String) -> Unit,
    modifier: Modifier = Modifier,
) {
    val p = LocalPalette.current
    var expanded by remember { mutableStateOf(false) }
    val shape = RoundedCornerShape(p.radius)
    Box(modifier) {
        Row(
            Modifier
                .fillMaxWidth()
                .clip(shape)
                .background(p.panel2, shape)
                .border(1.dp, p.border, shape)
                .clickable { expanded = true }
                .padding(horizontal = 12.dp, vertical = 11.dp),
            verticalAlignment = Alignment.CenterVertically,
        ) {
            Text(
                label,
                color = p.text,
                fontSize = 14.sp,
                maxLines = 1,
                overflow = TextOverflow.Ellipsis,
                modifier = Modifier.weight(1f),
            )
            Spacer(Modifier.width(6.dp))
            Text("▾", color = p.muted, fontSize = 14.sp)
        }
        DropdownMenu(
            expanded = expanded,
            onDismissRequest = { expanded = false },
            containerColor = p.panel,
            modifier = Modifier.background(p.panel).border(1.dp, p.border, RoundedCornerShape(p.radius)),
        ) {
            for ((key, name) in options) {
                DropdownMenuItem(
                    text = {
                        Text(
                            name,
                            color = if (key == selectedKey) p.accentStrong else p.text,
                            fontSize = 14.sp,
                            fontWeight = if (key == selectedKey) FontWeight.SemiBold else FontWeight.Normal,
                        )
                    },
                    onClick = {
                        expanded = false
                        onSelect(key)
                    },
                )
            }
        }
    }
}

@Composable
fun StrengthBar(password: String) {
    val p = LocalPalette.current
    if (password.isEmpty()) {
        Row(verticalAlignment = Alignment.CenterVertically) {
            Text("密码强度", color = p.muted, fontSize = 12.sp)
        }
        return
    }
    val s = PasswordGen.strength(password)
    val color = parseHexColor(s.colorHex)
    Row(verticalAlignment = Alignment.CenterVertically, modifier = Modifier.padding(top = 4.dp)) {
        Row(Modifier.weight(1f), horizontalArrangement = Arrangement.spacedBy(4.dp)) {
            for (i in 0 until 4) {
                Box(
                    Modifier
                        .weight(1f)
                        .height(4.dp)
                        .clip(RoundedCornerShape(2.dp))
                        .background(if (i < maxOf(1, s.score)) color else p.panel3),
                )
            }
        }
        Spacer(Modifier.width(8.dp))
        Text("${s.label} · 约 ${s.entropy.roundToInt()} bit", color = color, fontSize = 12.sp)
    }
}

@Composable
fun MessageBox(text: String, fg: Color, bg: Color, border: Color, symbol: String? = null) {
    val p = LocalPalette.current
    val shape = RoundedCornerShape(p.radius)
    Row(
        Modifier
            .fillMaxWidth()
            .clip(shape)
            .background(bg, shape)
            .border(1.dp, border, shape)
            .padding(horizontal = 12.dp, vertical = 10.dp),
        verticalAlignment = Alignment.Top,
    ) {
        if (symbol != null) {
            Text(symbol, color = fg, fontSize = 13.sp)
            Spacer(Modifier.width(8.dp))
        }
        Text(text, color = fg, fontSize = 13.sp, lineHeight = 19.sp, modifier = Modifier.weight(1f))
    }
}

@Composable
fun ErrorBox(text: String) {
    val p = LocalPalette.current
    MessageBox(text, p.danger, p.dangerSoft, p.danger.copy(alpha = 0.35f), "⚠")
}

@Composable
fun WarnBox(text: String) {
    val p = LocalPalette.current
    MessageBox(text, p.warning, p.warningSoft, p.warning.copy(alpha = 0.3f), "⚠")
}

@Composable
fun OkBox(text: String) {
    val p = LocalPalette.current
    MessageBox(text, p.ok, p.okSoft, p.ok.copy(alpha = 0.3f), "✓")
}

@Composable
fun InfoBox(text: String) {
    val p = LocalPalette.current
    MessageBox(text, p.info, p.infoSoft, p.info.copy(alpha = 0.3f), "ℹ")
}

@Composable
fun Hint(text: String, modifier: Modifier = Modifier, color: Color? = null) {
    val p = LocalPalette.current
    Text(text, color = color ?: p.muted, fontSize = 12.sp, lineHeight = 18.sp, modifier = modifier)
}

@Composable
fun SectionHeading(title: String, sub: String? = null, leading: String? = null) {
    val p = LocalPalette.current
    Column(Modifier.fillMaxWidth()) {
        Row(verticalAlignment = Alignment.CenterVertically) {
            if (leading != null) {
                Text(leading, fontSize = 16.sp, color = p.accentStrong)
                Spacer(Modifier.width(6.dp))
            }
            Text(title, color = p.text, fontSize = 16.sp, fontWeight = FontWeight.Bold)
        }
        if (!sub.isNullOrEmpty()) {
            Spacer(Modifier.height(4.dp))
            Text(sub, color = p.muted, fontSize = 13.sp, lineHeight = 19.sp)
        }
    }
}

@Composable
fun CheckRow(checked: Boolean, onCheckedChange: (Boolean) -> Unit, text: String, modifier: Modifier = Modifier) {
    val p = LocalPalette.current
    Row(
        modifier
            .fillMaxWidth()
            .clip(RoundedCornerShape(p.radiusSm))
            .clickable { onCheckedChange(!checked) }
            .padding(vertical = 2.dp),
        verticalAlignment = Alignment.CenterVertically,
    ) {
        Checkbox(
            checked = checked,
            onCheckedChange = onCheckedChange,
            colors = CheckboxDefaults.colors(
                checkedColor = p.accent,
                uncheckedColor = p.muted,
                checkmarkColor = p.accentInk,
            ),
        )
        Text(text, color = p.text2, fontSize = 13.sp, lineHeight = 18.sp, modifier = Modifier.weight(1f))
    }
}

@Composable
fun BrandMark(size: Dp = 52.dp) {
    val p = LocalPalette.current
    val outer = RoundedCornerShape(p.radiusLg * 1.4f)
    Box(
        Modifier
            .size(size)
            .clip(outer)
            .background(Brush.linearGradient(listOf(p.accentStrong, p.accent2)), outer)
            .border(1.dp, p.accent.copy(alpha = 0.6f), outer)
            .padding(4.dp),
        contentAlignment = Alignment.Center,
    ) {
        Box(
            Modifier
                .size(size - 8.dp)
                .border(1.dp, p.accentInk.copy(alpha = 0.35f), RoundedCornerShape(p.radiusLg)),
            contentAlignment = Alignment.Center,
        ) {
            Text("V", color = p.accentInk, fontWeight = FontWeight.Black, fontSize = (size.value * 0.4f).sp)
        }
    }
}

@Composable
fun TopBarBack(title: String, sub: String? = null, closeLabel: String = "关闭", onClose: () -> Unit) {
    val p = LocalPalette.current
    Row(
        Modifier
            .fillMaxWidth()
            .background(p.panel.copy(alpha = if (p.gradientBg) 0.7f else 1f))
            .border(1.dp, p.border, RoundedCornerShape(0.dp))
            .padding(horizontal = 14.dp, vertical = 10.dp),
        verticalAlignment = Alignment.CenterVertically,
    ) {
        Column(Modifier.weight(1f)) {
            Text(title, color = p.text, fontSize = 18.sp, fontWeight = FontWeight.Bold)
            if (!sub.isNullOrEmpty()) {
                Text(sub, color = p.muted, fontSize = 12.sp, lineHeight = 17.sp, maxLines = 3, overflow = TextOverflow.Ellipsis)
            }
        }
        Spacer(Modifier.width(8.dp))
        VButton(closeLabel, onClose, kind = BtnKind.Secondary, small = true)
    }
}

data class ConfirmSpec(
    val title: String,
    val message: String,
    val confirmLabel: String,
    val danger: Boolean = false,
    val onConfirm: () -> Unit,
)

@Composable
fun ConfirmDialog(spec: ConfirmSpec?, onDismiss: () -> Unit) {
    val p = LocalPalette.current
    if (spec == null) return
    AlertDialog(
        onDismissRequest = onDismiss,
        containerColor = p.panel,
        titleContentColor = p.text,
        textContentColor = p.text2,
        shape = RoundedCornerShape(p.radiusLg),
        title = { Text(spec.title, color = p.text, fontSize = 17.sp, fontWeight = FontWeight.Bold) },
        text = { Text(spec.message, color = p.text2, fontSize = 14.sp, lineHeight = 21.sp) },
        confirmButton = {
            VButton(
                spec.confirmLabel,
                {
                    onDismiss()
                    spec.onConfirm()
                },
                kind = if (spec.danger) BtnKind.Danger else BtnKind.Primary,
            )
        },
        dismissButton = { VButton("取消", onDismiss, kind = BtnKind.Secondary) },
    )
}

@Composable
fun ToastHost(toast: Toast?, onDismiss: (Long) -> Unit, modifier: Modifier = Modifier) {
    val p = LocalPalette.current
    if (toast == null) return
    LaunchedEffect(toast.id) {
        delay(3200)
        onDismiss(toast.id)
    }
    val border = when (toast.kind) {
        ToastKind.OK -> p.ok
        ToastKind.ERR -> p.danger
        ToastKind.INFO -> p.accent
    }
    val shape = RoundedCornerShape(p.radiusLg)
    Box(
        modifier
            .padding(horizontal = 16.dp)
            .widthIn(max = 460.dp)
            .clip(shape)
            .background(p.panel3, shape)
            .border(1.dp, border.copy(alpha = 0.55f), shape)
            .padding(horizontal = 14.dp, vertical = 10.dp),
    ) {
        Text(toast.text, color = p.text, fontSize = 13.sp, lineHeight = 18.sp, textAlign = TextAlign.Center)
    }
}

@Composable
fun Chip(text: String, fg: Color, bg: Color = Color.Transparent, border: Color = Color.Transparent, modifier: Modifier = Modifier) {
    val p = LocalPalette.current
    val shape = RoundedCornerShape(p.radiusSm)
    Box(
        modifier
            .clip(shape)
            .background(bg, shape)
            .border(1.dp, border, shape)
            .padding(horizontal = 6.dp, vertical = 2.dp),
    ) {
        Text(text, color = fg, fontSize = 11.sp, maxLines = 1)
    }
}

@OptIn(ExperimentalLayoutApi::class)
@Composable
fun FlowRowSimple(
    modifier: Modifier = Modifier,
    horizontalArrangement: Arrangement.Horizontal = Arrangement.spacedBy(6.dp),
    verticalArrangement: Arrangement.Vertical = Arrangement.spacedBy(6.dp),
    content: @Composable () -> Unit,
) {
    FlowRow(modifier = modifier, horizontalArrangement = horizontalArrangement, verticalArrangement = verticalArrangement) {
        content()
    }
}

@Composable
fun HorizontalChipRow(modifier: Modifier = Modifier, content: @Composable () -> Unit) {
    Row(
        modifier.horizontalScroll(rememberScrollState()),
        horizontalArrangement = Arrangement.spacedBy(8.dp),
        verticalAlignment = Alignment.CenterVertically,
    ) { content() }
}

@Composable
fun DividerLine(modifier: Modifier = Modifier) {
    val p = LocalPalette.current
    Box(modifier.fillMaxWidth().height(1.dp).background(p.border))
}

@Composable
fun Dot(color: Color, size: Dp = 8.dp) {
    Box(Modifier.size(size).clip(CircleShape).background(color))
}

/** Small colored label used for "标签" on item rows. */
@Composable
fun TagChip(name: String, color: Color, modifier: Modifier = Modifier) {
    Chip("#$name", color, color.copy(alpha = 0.10f), color.copy(alpha = 0.35f), modifier)
}

@Composable
fun FormLabel(text: String, required: Boolean = false) {
    val p = LocalPalette.current
    Row(verticalAlignment = Alignment.CenterVertically, modifier = Modifier.padding(bottom = 4.dp, top = 2.dp)) {
        Text(text, color = p.text2, fontSize = 13.sp, fontWeight = FontWeight.Medium)
        if (required) Text(" *", color = p.danger, fontSize = 13.sp, fontWeight = FontWeight.Bold)
    }
}

@Composable
fun ToggleChip(text: String, checked: Boolean, onChange: (Boolean) -> Unit, modifier: Modifier = Modifier) {
    val p = LocalPalette.current
    val shape = RoundedCornerShape(p.radius)
    Row(
        modifier.clip(shape).background(if (checked) p.accentSoft else Color.Transparent, shape)
            .border(1.dp, if (checked) p.accent.copy(alpha = 0.45f) else p.border, shape)
            .clickable { onChange(!checked) }
            .padding(horizontal = 8.dp, vertical = 6.dp),
        verticalAlignment = Alignment.CenterVertically,
    ) {
        Text(if (checked) "☑" else "☐", color = if (checked) p.accent else p.muted, fontSize = 13.sp)
        Spacer(Modifier.width(4.dp))
        Text(text, color = if (checked) p.text else p.text2, fontSize = 12.sp, maxLines = 1)
    }
}

@Composable
fun MiniButton(glyph: String, desc: String, onClick: () -> Unit, enabled: Boolean = true, danger: Boolean = false, tint: Color? = null, sizeDp: Int = 36) {
    val p = LocalPalette.current
    val shape = RoundedCornerShape(p.radius)
    Box(
        Modifier.size(sizeDp.dp).clip(shape).background(if (danger) p.dangerSoft else p.panel3, shape)
            .border(1.dp, if (danger) p.danger.copy(alpha = 0.3f) else p.border, shape)
            .clickable(enabled = enabled) { onClick() }
            .semantics { contentDescription = desc },
        contentAlignment = Alignment.Center,
    ) {
        Text(
            glyph,
            color = if (!enabled) p.muted2.copy(alpha = 0.6f) else (tint ?: if (danger) p.danger else p.text2),
            fontSize = 14.sp,
        )
    }
}

fun android.content.Context.dp(v: Int): Dp = v.dp
fun dp(v: Int): Dp = v.dp
fun itemFields(item: JSONObject): List<JSONObject> = item.arr("customFields").objects()
