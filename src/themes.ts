import type { CSSProperties } from "react";

export type ThemeId = "gold" | "paper" | "glass" | "heritage";

export interface ThemeDef {
  id: ThemeId;
  name: string;
  tagline: string;
  desc: string;
  mood: "暗色" | "浅色";
  /** Small palette used to draw the mini preview card in Appearance settings. */
  preview: {
    bg: string;
    side: string;
    sideText: string;
    sideActiveBg: string;
    sideActiveText: string;
    panel: string;
    line: string;
    text: string;
    muted: string;
    accentBg: string;
    accentText: string;
    radius: number;
    glow: string;
  };
}

export const THEME_CACHE_KEY = "vaultbox.theme";

export const THEMES: ThemeDef[] = [
  {
    id: "gold",
    name: "曜夜鎏金",
    tagline: "暗色 · 黑金静奢",
    desc: "黑曜石底色、香槟金细线与衬线标题，稳重而有仪式感。",
    mood: "暗色",
    preview: {
      bg: "#0f0f13",
      side: "#0a0a0e",
      sideText: "#a39d93",
      sideActiveBg: "rgba(216,184,120,.16)",
      sideActiveText: "#ecd3a1",
      panel: "#14141a",
      line: "rgba(255,255,255,.08)",
      text: "#f2ede3",
      muted: "#837d73",
      accentBg: "linear-gradient(180deg,#ecd5a4,#c9a45f)",
      accentText: "#1c1507",
      radius: 5,
      glow: "radial-gradient(120px 80px at 85% 0%, rgba(216,184,120,.22), transparent 70%)",
    },
  },
  {
    id: "paper",
    name: "晨雾纸白",
    tagline: "浅色 · 纸张与朱砂",
    desc: "暖纸底、墨色正文与一点朱砂红，像一本精致的私人账簿。",
    mood: "浅色",
    preview: {
      bg: "#f4f0e8",
      side: "#efe9de",
      sideText: "#5c5447",
      sideActiveBg: "rgba(34,31,26,.06)",
      sideActiveText: "#1f1c17",
      panel: "transparent",
      line: "rgba(36,30,20,.12)",
      text: "#221f1a",
      muted: "#7d7466",
      accentBg: "#c8401f",
      accentText: "#fff8ef",
      radius: 2,
      glow: "radial-gradient(120px 80px at 75% 0%, rgba(255,253,247,.9), transparent 70%)",
    },
  },
  {
    id: "glass",
    name: "极光玻璃",
    tagline: "浅色 · 毛玻璃与极光",
    desc: "柔和极光渐变上的半透明玻璃面板，轻盈通透、圆润现代。",
    mood: "浅色",
    preview: {
      bg: "linear-gradient(135deg,#e4e7ff 0%,#f2e3ff 46%,#ddf4ff 100%)",
      side: "rgba(255,255,255,.55)",
      sideText: "#4b5078",
      sideActiveBg: "linear-gradient(120deg,#6366f1,#8b5cf6)",
      sideActiveText: "#ffffff",
      panel: "rgba(255,255,255,.62)",
      line: "rgba(255,255,255,.9)",
      text: "#1e2244",
      muted: "#767ca6",
      accentBg: "linear-gradient(120deg,#6366f1,#8b5cf6 62%,#a855f7)",
      accentText: "#ffffff",
      radius: 10,
      glow: "radial-gradient(130px 90px at 88% 8%, rgba(232,121,249,.35), transparent 70%)",
    },
  },
  {
    id: "heritage",
    name: "墨绿账簿",
    tagline: "墨绿 · 羊皮纸与黄铜",
    desc: "墨绿侧栏、羊皮纸内容区与黄铜细节，典雅的复古账簿气质。",
    mood: "浅色",
    preview: {
      bg: "#f2ebda",
      side: "#143026",
      sideText: "rgba(233,222,201,.74)",
      sideActiveBg: "rgba(217,180,106,.2)",
      sideActiveText: "#f1d9a5",
      panel: "#faf6ea",
      line: "rgba(64,45,20,.16)",
      text: "#2a2418",
      muted: "#83755a",
      accentBg: "linear-gradient(180deg,#2a5140,#1b3b2e)",
      accentText: "#f6ecd2",
      radius: 4,
      glow: "radial-gradient(120px 80px at 84% 0%, rgba(255,251,238,.9), transparent 70%)",
    },
  },
];

export function isThemeId(v: unknown): v is ThemeId {
  return v === "gold" || v === "paper" || v === "glass" || v === "heritage";
}

export function themeDef(id: ThemeId): ThemeDef {
  return THEMES.find((t) => t.id === id) ?? THEMES[0];
}

/** Resolve a stored theme value (including legacy dark/light/system) to a ThemeId. */
export function normalizeTheme(value: unknown): ThemeId {
  if (isThemeId(value)) return value;
  if (value === "light") return "paper";
  if (value === "system") {
    try {
      return window.matchMedia("(prefers-color-scheme: light)").matches ? "paper" : "gold";
    } catch {
      return "gold";
    }
  }
  return "gold";
}

export function readCachedTheme(): ThemeId {
  try {
    const v = localStorage.getItem(THEME_CACHE_KEY);
    return isThemeId(v) ? v : "gold";
  } catch {
    return "gold";
  }
}

/** Inline style helper for the mini preview inside theme cards. */
export function themePreviewStyle(t: ThemeDef): CSSProperties {
  return {
    ["--tp-bg" as string]: t.preview.bg,
    ["--tp-side" as string]: t.preview.side,
    ["--tp-side-text" as string]: t.preview.sideText,
    ["--tp-side-active-bg" as string]: t.preview.sideActiveBg,
    ["--tp-side-active-text" as string]: t.preview.sideActiveText,
    ["--tp-panel" as string]: t.preview.panel,
    ["--tp-line" as string]: t.preview.line,
    ["--tp-text" as string]: t.preview.text,
    ["--tp-muted" as string]: t.preview.muted,
    ["--tp-accent-bg" as string]: t.preview.accentBg,
    ["--tp-accent-text" as string]: t.preview.accentText,
    ["--tp-radius" as string]: `${t.preview.radius}px`,
    ["--tp-glow" as string]: t.preview.glow,
  };
}
