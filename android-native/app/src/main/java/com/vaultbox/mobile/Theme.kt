package com.vaultbox.mobile

import androidx.compose.foundation.background
import androidx.compose.foundation.border
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.PaddingValues
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.darkColorScheme
import androidx.compose.material3.lightColorScheme
import androidx.compose.runtime.Composable
import androidx.compose.runtime.CompositionLocalProvider
import androidx.compose.runtime.staticCompositionLocalOf
import androidx.compose.ui.Modifier
import androidx.compose.ui.graphics.Brush
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.unit.Dp
import androidx.compose.ui.unit.dp

data class Palette(
    val id: String,
    val name: String,
    val tagline: String,
    val desc: String,
    val mood: String,
    val dark: Boolean,
    val bg: Color,
    val bg1: Color,
    val bg2: Color,
    val panel: Color,
    val panel2: Color,
    val panel3: Color,
    val border: Color,
    val borderStrong: Color,
    val text: Color,
    val text2: Color,
    val muted: Color,
    val muted2: Color,
    val accent: Color,
    val accent2: Color,
    val accentStrong: Color,
    val accentSoft: Color,
    val accentInk: Color,
    val danger: Color,
    val dangerSoft: Color,
    val warning: Color,
    val warningSoft: Color,
    val ok: Color,
    val okSoft: Color,
    val info: Color,
    val infoSoft: Color,
    val radius: Dp,
    val radiusLg: Dp,
    val radiusSm: Dp,
    val sideBg: Color,
    val sideText: Color,
    val sideMuted: Color,
    val sideActiveBg: Color,
    val sideActiveText: Color,
    val gradientBg: Boolean = false,
)

private fun c(hex: Long): Color = Color(hex)

object Palettes {
    val gold = Palette(
        id = "gold", name = "曜夜鎏金", tagline = "暗色 · 黑金静奢",
        desc = "黑曜石底色、香槟金细线与衬线标题，稳重而有仪式感。", mood = "暗色", dark = true,
        bg = c(0xFF0F0F13), bg1 = c(0xFF131218), bg2 = c(0xFF0C0C11),
        panel = c(0xFF14141A), panel2 = c(0xFF191920), panel3 = c(0xFF22222C),
        border = c(0x13FFFFFF), borderStrong = c(0x61D8B878),
        text = c(0xFFF2EDE3), text2 = c(0xFFC2BAAB), muted = c(0xFF837D73), muted2 = c(0xFF5A554F),
        accent = c(0xFFD8B878), accent2 = c(0xFFB8934F), accentStrong = c(0xFFE6C98F),
        accentSoft = c(0x1CD8B878), accentInk = c(0xFF1D1608),
        danger = c(0xFFE58A7E), dangerSoft = c(0x1AE58A7E),
        warning = c(0xFFD9A95E), warningSoft = c(0x1AD9A95E),
        ok = c(0xFF97B892), okSoft = c(0x1A97B892),
        info = c(0xFF9FB4CF), infoSoft = c(0x1A9FB4CF),
        radius = 6.dp, radiusLg = 8.dp, radiusSm = 4.dp,
        sideBg = c(0xFF0A0A0E), sideText = c(0xFFA39D93), sideMuted = c(0xFF837D73),
        sideActiveBg = c(0x29D8B878), sideActiveText = c(0xFFECD3A1),
    )

    val paper = Palette(
        id = "paper", name = "晨雾纸白", tagline = "浅色 · 纸张与朱砂",
        desc = "暖纸底、墨色正文与一点朱砂红，像一本精致的私人账簿。", mood = "浅色", dark = false,
        bg = c(0xFFF4F0E8), bg1 = c(0xFFF6F2EA), bg2 = c(0xFFFFFDF9),
        panel = c(0xFFFBF8F2), panel2 = c(0xFFF0EBE1), panel3 = c(0xFFE9E2D5),
        border = c(0x1F241E14), borderStrong = c(0x47241E14),
        text = c(0xFF221F1A), text2 = c(0xFF4F483C), muted = c(0xFF7D7466), muted2 = c(0xFFA79D8D),
        accent = c(0xFFC8401F), accent2 = c(0xFFA8331A), accentStrong = c(0xFFB53A1C),
        accentSoft = c(0x14C8401F), accentInk = c(0xFFFFF8EF),
        danger = c(0xFFB8361F), dangerSoft = c(0x14B8361F),
        warning = c(0xFF9C6712), warningSoft = c(0x179C6712),
        ok = c(0xFF3E7550), okSoft = c(0x1A3E7550),
        info = c(0xFF2F5F8A), infoSoft = c(0x142F5F8A),
        radius = 6.dp, radiusLg = 10.dp, radiusSm = 4.dp,
        sideBg = c(0xFFEFE9DE), sideText = c(0xFF5C5447), sideMuted = c(0xFF7D7466),
        sideActiveBg = c(0x0F221F1A), sideActiveText = c(0xFF1F1C17),
    )

    val glass = Palette(
        id = "glass", name = "极光玻璃", tagline = "浅色 · 毛玻璃与极光",
        desc = "柔和极光渐变上的半透明玻璃面板，轻盈通透、圆润现代。", mood = "浅色", dark = false,
        bg = c(0xFFE9EBFF), bg1 = c(0xFFEEF0FF), bg2 = c(0xFFDDF4FF),
        panel = c(0x9EFFFFFF), panel2 = c(0x73FFFFFF), panel3 = c(0xB3FFFFFF),
        border = c(0xB8FFFFFF), borderStrong = c(0xF2FFFFFF),
        text = c(0xFF1E2244), text2 = c(0xFF4B5078), muted = c(0xFF767CA6), muted2 = c(0xFFA2A7C9),
        accent = c(0xFF6366F1), accent2 = c(0xFF8B5CF6), accentStrong = c(0xFF5458EE),
        accentSoft = c(0x1C6366F1), accentInk = c(0xFFFFFFFF),
        danger = c(0xFFE0434A), dangerSoft = c(0x1CE0434A),
        warning = c(0xFFCF7A05), warningSoft = c(0x26F59E0B),
        ok = c(0xFF0C9C72), okSoft = c(0x2110B981),
        info = c(0xFF2563EB), infoSoft = c(0x1C3B82F6),
        radius = 14.dp, radiusLg = 24.dp, radiusSm = 10.dp,
        sideBg = c(0x8CFFFFFF), sideText = c(0xFF4B5078), sideMuted = c(0xFF767CA6),
        sideActiveBg = c(0xFF6D6CF6), sideActiveText = c(0xFFFFFFFF),
        gradientBg = true,
    )

    val heritage = Palette(
        id = "heritage", name = "墨绿账簿", tagline = "墨绿 · 羊皮纸与黄铜",
        desc = "墨绿侧栏、羊皮纸内容区与黄铜细节，典雅的复古账簿气质。", mood = "浅色", dark = false,
        bg = c(0xFFF2EBDA), bg1 = c(0xFFF5EFDF), bg2 = c(0xFFFBF7EC),
        panel = c(0xFFFAF6EA), panel2 = c(0xFFECE3CF), panel3 = c(0xFFE3D8C0),
        border = c(0x262D4014), borderStrong = c(0x5C2D4014),
        text = c(0xFF2A2418), text2 = c(0xFF53482F), muted = c(0xFF83755A), muted2 = c(0xFFA69A80),
        accent = c(0xFFA87C2C), accent2 = c(0xFF8A6420), accentStrong = c(0xFF8A6420),
        accentSoft = c(0x21A87C2C), accentInk = c(0xFFFFF9EC),
        danger = c(0xFFB4432B), dangerSoft = c(0x1AB4432B),
        warning = c(0xFF96650F), warningSoft = c(0x1F96650F),
        ok = c(0xFF3C7A55), okSoft = c(0x1F3C7A55),
        info = c(0xFF2F5F8A), infoSoft = c(0x172F5F8A),
        radius = 5.dp, radiusLg = 8.dp, radiusSm = 3.dp,
        sideBg = c(0xFF143026), sideText = c(0xBDE9DEC9), sideMuted = c(0x99E9DEC9),
        sideActiveBg = c(0x33D9B46A), sideActiveText = c(0xFFF1D9A5),
    )
}

val ALL_PALETTES: List<Palette> = listOf(Palettes.gold, Palettes.paper, Palettes.glass, Palettes.heritage)

fun paletteOf(id: String?): Palette = when (normalizeTheme(id)) {
    "paper" -> Palettes.paper
    "glass" -> Palettes.glass
    "heritage" -> Palettes.heritage
    else -> Palettes.gold
}

val LocalPalette = staticCompositionLocalOf { Palettes.gold }

fun Palette.backgroundBrush(): Brush =
    if (gradientBg) {
        Brush.linearGradient(listOf(Color(0xFFE4E7FF), Color(0xFFF2E3FF), Color(0xFFDDF4FF)))
    } else {
        Brush.verticalGradient(listOf(bg1, bg, bg2))
    }

@Composable
fun VaultTheme(p: Palette, content: @Composable () -> Unit) {
    val scheme = if (p.dark) {
        darkColorScheme(
            primary = p.accent, onPrimary = p.accentInk, primaryContainer = p.accentSoft, onPrimaryContainer = p.accentStrong,
            secondary = p.accent2, onSecondary = p.accentInk,
            background = p.bg, onBackground = p.text, surface = p.panel, onSurface = p.text,
            surfaceVariant = p.panel2, onSurfaceVariant = p.text2,
            outline = p.borderStrong, error = p.danger, onError = p.accentInk,
        )
    } else {
        lightColorScheme(
            primary = p.accent, onPrimary = p.accentInk, primaryContainer = p.accentSoft, onPrimaryContainer = p.accentStrong,
            secondary = p.accent2, onSecondary = p.accentInk,
            background = p.bg, onBackground = p.text, surface = p.panel, onSurface = p.text,
            surfaceVariant = p.panel2, onSurfaceVariant = p.text2,
            outline = p.borderStrong, error = p.danger, onError = Color.White,
        )
    }
    CompositionLocalProvider(LocalPalette provides p) {
        MaterialTheme(colorScheme = scheme, content = content)
    }
}

// ------------------------------------------------------------------ color utils

fun parseHexColor(hex: String, fallback: Color = Color(0xFF22D3EE)): Color {
    return try {
        val s = hex.trim().removePrefix("#")
        when (s.length) {
            6 -> Color(0xFF000000 or s.toLong(16))
            8 -> Color(s.toLong(16))
            else -> fallback
        }
    } catch (_: Exception) {
        fallback
    }
}

/** Reusable styled surface (card) matching the web themes. */
@Composable
fun PanelBox(
    modifier: Modifier = Modifier,
    p: Palette = LocalPalette.current,
    background: Color = p.panel,
    borderColor: Color = p.border,
    contentPadding: PaddingValues = PaddingValues(16.dp),
    radius: Dp = p.radiusLg,
    content: @Composable () -> Unit,
) {
    val shape = RoundedCornerShape(radius)
    Box(
        modifier
            .background(background, shape)
            .border(1.dp, borderColor, shape),
    ) {
        Box(Modifier.padding(contentPadding)) { content() }
    }
}
