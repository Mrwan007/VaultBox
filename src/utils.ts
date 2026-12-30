import { pinyin } from "pinyin-pro";
import type {
  BackupTarget,
  Category,
  CustomField,
  FieldType,
  Item,
  PasswordHistoryEntry,
  Settings,
  TagDef,
  Template,
  VaultData,
} from "./types";

// ---------------------------------------------------------------------------
// IDs & small helpers
// ---------------------------------------------------------------------------

export function uid(prefix = ""): string {
  const c = globalThis.crypto as Crypto | undefined;
  const raw =
    c && typeof c.randomUUID === "function"
      ? c.randomUUID()
      : `${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 10)}-${Math.random()
          .toString(36)
          .slice(2, 10)}`;
  return prefix ? `${prefix}-${raw}` : raw;
}

export function nowIso(): string {
  return new Date().toISOString();
}

export function cls(...parts: Array<string | false | null | undefined>): string {
  return parts.filter(Boolean).join(" ");
}

export function formatDateTime(iso?: string | null): string {
  if (!iso) return "—";
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return iso;
  const p = (n: number) => String(n).padStart(2, "0");
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())} ${p(d.getHours())}:${p(
    d.getMinutes(),
  )}`;
}

export function formatDate(iso?: string | null): string {
  if (!iso) return "—";
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return iso;
  const p = (n: number) => String(n).padStart(2, "0");
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}`;
}

export function formatBytes(bytes: number): string {
  if (!Number.isFinite(bytes) || bytes < 0) return "—";
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / 1024 / 1024).toFixed(2)} MB`;
}

export function relativeTime(iso?: string | null): string {
  if (!iso) return "从未";
  const d = new Date(iso);
  const ms = Date.now() - d.getTime();
  if (Number.isNaN(ms)) return "—";
  if (ms < 0) return "刚刚";
  const min = Math.floor(ms / 60000);
  if (min < 1) return "刚刚";
  if (min < 60) return `${min} 分钟前`;
  const hrs = Math.floor(min / 60);
  if (hrs < 24) return `${hrs} 小时前`;
  const days = Math.floor(hrs / 24);
  if (days < 30) return `${days} 天前`;
  return formatDate(iso);
}

export function daysSince(iso?: string | null): number {
  if (!iso) return Number.POSITIVE_INFINITY;
  const t = new Date(iso).getTime();
  if (Number.isNaN(t)) return Number.POSITIVE_INFINITY;
  return (Date.now() - t) / 86400000;
}

// ---------------------------------------------------------------------------
// Data normalisation (defensive: tolerate older/partial vault payloads)
// ---------------------------------------------------------------------------

import { normalizeTheme } from "./themes";

export const MAX_PASSWORD_HISTORY = 20;

/** Normalised password history of an item (tolerates older vaults without the field). */
export function passwordHistoryOf(item: { passwordHistory?: PasswordHistoryEntry[] } | null | undefined): PasswordHistoryEntry[] {
  const raw = item?.passwordHistory;
  if (!Array.isArray(raw)) return [];
  return raw
    .filter((h): h is PasswordHistoryEntry => !!h && typeof h.password === "string" && h.password !== "")
    .map((h) => ({
      password: h.password,
      changedAt: typeof h.changedAt === "string" ? h.changedAt : "",
    }));
}

export function desktopProcessesOf(
  item: { desktopProcesses?: string[] } | null | undefined,
): string[] {
  const raw = item?.desktopProcesses;
  if (!Array.isArray(raw)) return [];
  const out: string[] = [];
  for (const r of raw) {
    if (typeof r !== "string") continue;
    const n = normalizeDesktopProcessName(r);
    if (n && !out.includes(n)) out.push(n);
  }
  return out;
}

/** Normalize a desktop program name to a lowercase file name with `.exe`. */
export function normalizeDesktopProcessName(raw: string): string {
  let name = (raw || "").trim().replace(/^["']+|["']+$/g, "");
  if (!name) return "";
  const parts = name.split(/[\\/]/);
  name = parts[parts.length - 1].trim().toLowerCase();
  if (!name) return "";
  if (!name.endsWith(".exe")) name += ".exe";
  return name;
}

/** Retire an old password into the history list (newest first, capped). */
export function pushPasswordHistory(
  existing: PasswordHistoryEntry[] | undefined,
  oldPassword: string,
  changedAt: string,
): PasswordHistoryEntry[] {
  const list = passwordHistoryOf({ passwordHistory: existing });
  if (oldPassword) list.unshift({ password: oldPassword, changedAt });
  return list.slice(0, MAX_PASSWORD_HISTORY);
}

/** Default global hotkey for desktop software autofill. */
export const DEFAULT_DESKTOP_HOTKEY = "Ctrl+Alt+F";

/**
 * Canonicalize a desktop autofill hotkey string such as "ctrl + shift + g"
 * or "Alt+Win+F12". Returns "" when the value is not a valid hotkey.
 */
export function parseDesktopHotkey(raw: unknown): string {
  if (typeof raw !== "string") return "";
  const text = raw.trim();
  if (!text || text.length > 64) return "";
  let mods = 0;
  let key = "";
  for (const part of text.split("+")) {
    const token = part.trim();
    if (!token) return "";
    const lower = token.toLowerCase();
    if (["ctrl", "control", "ctl"].includes(lower)) mods |= 1;
    else if (["alt", "option"].includes(lower)) mods |= 2;
    else if (lower === "shift") mods |= 4;
    else if (["win", "windows", "super", "meta", "cmd"].includes(lower)) mods |= 8;
    else {
      if (key) return "";
      if (token.length === 1 && /[a-zA-Z0-9]/.test(token)) key = token.toUpperCase();
      else if (/^f([1-9]|1\d|2[0-4])$/i.test(token)) key = token.toUpperCase();
      else return "";
    }
  }
  if (!mods || !key) return "";
  const parts: string[] = [];
  if (mods & 1) parts.push("Ctrl");
  if (mods & 2) parts.push("Alt");
  if (mods & 4) parts.push("Shift");
  if (mods & 8) parts.push("Win");
  parts.push(key);
  return parts.join("+");
}

export function normalizeDesktopHotkey(raw: unknown): string {
  return parseDesktopHotkey(raw) || DEFAULT_DESKTOP_HOTKEY;
}

export function normalizeVaultData(raw: Partial<VaultData> | null | undefined): VaultData {
  const d = raw ?? {};
  const rawSettings = (d.settings ?? {}) as Partial<Settings>;
  const settings: Settings = {
    autoLockMinutes: 15,
    clipboardClearSeconds: 20,
    theme: "gold",
    autoBackup: true,
    backupOnChange: true,
    backupIntervalHours: 24,
    backupRetention: 10,
    backupTargets: [],
    lastBackupAt: null,
    autofillEnabled: true,
    loginSaveEnabled: true,
    desktopAutofillEnabled: true,
    desktopHotkey: DEFAULT_DESKTOP_HOTKEY,
    backgroundUnlockMinutes: 5,
    closeToTray: true,
    ...rawSettings,
  };
  // Older vaults stored "dark" | "light" | "system"; map them to a visual style.
  settings.theme = normalizeTheme(settings.theme);
  settings.backupTargets = Array.isArray(settings.backupTargets) ? settings.backupTargets : [];
  settings.autofillEnabled = typeof rawSettings.autofillEnabled === "boolean" ? rawSettings.autofillEnabled : true;
  settings.loginSaveEnabled = typeof rawSettings.loginSaveEnabled === "boolean" ? rawSettings.loginSaveEnabled : true;
  settings.desktopAutofillEnabled =
    typeof rawSettings.desktopAutofillEnabled === "boolean" ? rawSettings.desktopAutofillEnabled : true;
  settings.desktopHotkey = normalizeDesktopHotkey(rawSettings.desktopHotkey);
  settings.closeToTray = typeof rawSettings.closeToTray === "boolean" ? rawSettings.closeToTray : true;
  const bgMinutes = Number(rawSettings.backgroundUnlockMinutes);
  settings.backgroundUnlockMinutes = Number.isFinite(bgMinutes) && bgMinutes >= 0 ? bgMinutes : 5;
  const items = Array.isArray(d.items) ? d.items : [];
  return {
    schemaVersion: d.schemaVersion ?? 1,
    vaultName: d.vaultName ?? "我的保险库",
    items: items.map((it) => ({
      ...it,
      passwordHistory: passwordHistoryOf(it),
      desktopProcesses: desktopProcessesOf(it),
    })),
    categories: Array.isArray(d.categories) ? d.categories : [],
    templates: Array.isArray(d.templates) ? d.templates : [],
    tags: Array.isArray(d.tags) ? d.tags : [],
    settings,
    meta: {
      createdAt: d.meta?.createdAt ?? nowIso(),
      updatedAt: d.meta?.updatedAt ?? nowIso(),
      appVersion: d.meta?.appVersion ?? "0.1.0",
    },
  };
}

// ---------------------------------------------------------------------------
// Password generation & strength (all local, crypto.getRandomValues)
// ---------------------------------------------------------------------------

export interface GeneratorOptions {
  length: number;
  upper: boolean;
  lower: boolean;
  digits: boolean;
  symbols: boolean;
  excludeAmbiguous: boolean;
}

export const DEFAULT_GENERATOR_OPTIONS: GeneratorOptions = {
  length: 20,
  upper: true,
  lower: true,
  digits: true,
  symbols: true,
  excludeAmbiguous: false,
};

const SET_LOWER = "abcdefghijklmnopqrstuvwxyz";
const SET_UPPER = "ABCDEFGHIJKLMNOPQRSTUVWXYZ";
const SET_DIGITS = "0123456789";
const SET_SYMBOLS = "!@#$%^&*()-_=+[]{};:,.?";
const AMBIGUOUS = "0O1lI|`'\"";

function charSet(set: string, excludeAmbiguous: boolean): string[] {
  const chars = [...set];
  if (!excludeAmbiguous) return chars;
  return chars.filter((c) => !AMBIGUOUS.includes(c));
}

/** Unbiased random integer in [0, max) using rejection sampling. */
export function randomInt(max: number): number {
  if (max <= 0) return 0;
  const limit = Math.floor(0xffffffff / max) * max;
  const buf = new Uint32Array(1);
  for (;;) {
    globalThis.crypto.getRandomValues(buf);
    if (buf[0] < limit) return buf[0] % max;
  }
}

export function generatePassword(opts: GeneratorOptions): string {
  const length = Math.max(4, Math.min(128, Math.floor(opts.length) || 16));
  const pools: string[][] = [];
  if (opts.lower) pools.push(charSet(SET_LOWER, opts.excludeAmbiguous));
  if (opts.upper) pools.push(charSet(SET_UPPER, opts.excludeAmbiguous));
  if (opts.digits) pools.push(charSet(SET_DIGITS, opts.excludeAmbiguous));
  if (opts.symbols) pools.push(charSet(SET_SYMBOLS, opts.excludeAmbiguous));
  const active = pools.filter((p) => p.length > 0);
  const fallback = charSet(SET_LOWER + SET_UPPER + SET_DIGITS, opts.excludeAmbiguous);
  if (active.length === 0) {
    let out = "";
    for (let i = 0; i < length; i++) out += fallback[randomInt(fallback.length)];
    return out;
  }
  const all = active.flat();
  const chars: string[] = [];
  // Guarantee at least one character from every selected class.
  for (const pool of active) chars.push(pool[randomInt(pool.length)]);
  while (chars.length < length) chars.push(all[randomInt(all.length)]);
  // Fisher–Yates shuffle.
  for (let i = chars.length - 1; i > 0; i--) {
    const j = randomInt(i + 1);
    [chars[i], chars[j]] = [chars[j], chars[i]];
  }
  return chars.slice(0, length).join("");
}

export interface StrengthResult {
  score: 0 | 1 | 2 | 3 | 4;
  label: string;
  entropy: number;
  color: string;
}

export function passwordStrength(password: string): StrengthResult {
  const pw = password ?? "";
  if (!pw) {
    return { score: 0, label: "空", entropy: 0, color: "var(--muted-2)" };
  }
  let pool = 0;
  if (/[a-z]/.test(pw)) pool += 26;
  if (/[A-Z]/.test(pw)) pool += 26;
  if (/[0-9]/.test(pw)) pool += 10;
  if (/[^a-zA-Z0-9]/.test(pw)) pool += 33;
  const unique = new Set(pw).size;
  // Repeated characters reduce effective entropy.
  const effectiveLen = Math.min(pw.length, unique + Math.log2(Math.max(unique, 1)) * 1.5);
  let entropy = pool > 1 ? effectiveLen * Math.log2(pool) : 0;
  if (/^(.)\1+$/.test(pw)) entropy = Math.min(entropy, 10);
  if (/^(password|qwerty|123456|admin|abc123|111111|000000|iloveyou)/i.test(pw)) entropy = Math.min(entropy, 18);
  if (pw.length < 6) entropy = Math.min(entropy, 24);

  let score: StrengthResult["score"] = 0;
  if (entropy >= 100) score = 4;
  else if (entropy >= 75) score = 3;
  else if (entropy >= 55) score = 2;
  else if (entropy >= 36) score = 1;
  const labels = ["很弱", "弱", "一般", "强", "很强"];
  const colors = ["#f87171", "#fb923c", "#facc15", "#4ade80", "#2dd4bf"];
  return { score, label: labels[score], entropy, color: colors[score] };
}

// ---------------------------------------------------------------------------
// Search
// ---------------------------------------------------------------------------

const pinyinCache = new Map<string, string>();

function pinyinHaystack(text: string): string {
  const key = text.slice(0, 400);
  const cached = pinyinCache.get(key);
  if (cached !== undefined) return cached;
  let out = "";
  try {
    const arr = pinyin(key, { toneType: "none", type: "array" }) as string[];
    const full = arr.join("").toLowerCase();
    const initials = arr
      .map((s) => (s ? s[0] : ""))
      .join("")
      .toLowerCase();
    out = `${full} ${initials}`;
  } catch {
    out = "";
  }
  if (pinyinCache.size > 5000) pinyinCache.clear();
  pinyinCache.set(key, out);
  return out;
}

/** Build a lowercase haystack including pinyin full spellings and initials. */
export function buildHaystack(item: Item): string {
  const visibleFields = item.customFields
    .filter((f) => !f.sensitive && f.type !== "password")
    .map((f) => `${f.label} ${f.value}`);
  const base = [item.title, item.username, item.url, item.notes, ...item.tags, ...visibleFields].join(" ");
  return `${base.toLowerCase()} ${pinyinHaystack(item.title)} ${pinyinHaystack(item.tags.join(" "))}`;
}

export function matchesQuery(haystack: string, query: string): boolean {
  const tokens = query.toLowerCase().trim().split(/\s+/).filter(Boolean);
  if (tokens.length === 0) return true;
  return tokens.every((t) => haystack.includes(t));
}

// ---------------------------------------------------------------------------
// CSV (RFC 4180 style, local only)
// ---------------------------------------------------------------------------

export function parseCsv(input: string): string[][] {
  const text = input.replace(/^\uFEFF/, "");
  const rows: string[][] = [];
  let row: string[] = [];
  let field = "";
  let inQuotes = false;
  for (let i = 0; i < text.length; i++) {
    const ch = text[i];
    if (inQuotes) {
      if (ch === '"') {
        if (text[i + 1] === '"') {
          field += '"';
          i++;
        } else {
          inQuotes = false;
        }
      } else {
        field += ch;
      }
    } else if (ch === '"') {
      inQuotes = true;
    } else if (ch === ",") {
      row.push(field);
      field = "";
    } else if (ch === "\n" || ch === "\r") {
      if (ch === "\r" && text[i + 1] === "\n") i++;
      row.push(field);
      field = "";
      if (row.some((c) => c.trim() !== "")) rows.push(row);
      row = [];
    } else {
      field += ch;
    }
  }
  if (field !== "" || row.length > 0) {
    row.push(field);
    if (row.some((c) => c.trim() !== "")) rows.push(row);
  }
  return rows;
}

export function csvCell(value: string): string {
  const s = value ?? "";
  if (/[",\r\n]/.test(s)) return `"${s.replace(/"/g, '""')}"`;
  return s;
}

export function toCsv(rows: string[][]): string {
  return "\uFEFF" + rows.map((r) => r.map(csvCell).join(",")).join("\r\n") + "\r\n";
}

// ---------------------------------------------------------------------------
// Tags & categories
// ---------------------------------------------------------------------------

export const TAG_COLORS = [
  "#22d3ee",
  "#60a5fa",
  "#a78bfa",
  "#f472b6",
  "#fb7185",
  "#fb923c",
  "#facc15",
  "#4ade80",
  "#2dd4bf",
  "#94a3b8",
];

export function tagColor(name: string, tags: TagDef[]): string {
  const found = tags.find((t) => t.name === name);
  if (found) return found.color;
  let hash = 0;
  for (const ch of name) hash = (hash * 31 + ch.charCodeAt(0)) >>> 0;
  return TAG_COLORS[hash % TAG_COLORS.length];
}

export function ensureTags(existing: TagDef[], names: string[]): TagDef[] {
  const out = [...existing];
  for (const raw of names) {
    const name = raw.trim();
    if (!name) continue;
    if (!out.some((t) => t.name === name)) {
      out.push({ name, color: TAG_COLORS[out.length % TAG_COLORS.length] });
    }
  }
  return out;
}

export function categoryOf(data: VaultData, id: string): Category | undefined {
  return data.categories.find((c) => c.id === id);
}

/** Last path segment of a Windows or POSIX path, for display labels. */
export function folderName(p: string): string {
  const parts = p.trim().split(/[\\/]+/).filter(Boolean);
  return parts.length ? parts[parts.length - 1] : p;
}

/** Sortable local timestamp for file names: YYYYMMDD-HHmmss. */
export function fileStamp(d = new Date()): string {
  const p = (n: number) => String(n).padStart(2, "0");
  return `${d.getFullYear()}${p(d.getMonth() + 1)}${p(d.getDate())}-${p(d.getHours())}${p(
    d.getMinutes(),
  )}${p(d.getSeconds())}`;
}

/** Whether `child` is the same as, or inside, `parent` (case-insensitive on Windows). */
export function isInsideDir(child: string, parent: string): boolean {
  const norm = (s: string) => s.replace(/[\\/]+/g, "\\").replace(/\\+$/, "").toLowerCase();
  const c = norm(child);
  const p = norm(parent);
  return c === p || c.startsWith(`${p}\\`);
}

export function templateOf(data: VaultData, tplId: string): Template | undefined {
  return data.templates.find((t) => t.id === tplId);
}

export function fieldsFromTemplate(tpl: Template | undefined): CustomField[] {
  if (!tpl) return [];
  return tpl.fields.map((f) => ({
    id: f.id,
    label: f.label,
    type: f.type,
    value: "",
    sensitive: f.sensitive,
    options: f.options ? [...f.options] : undefined,
  }));
}

export const FIELD_TYPE_LABELS: Record<FieldType, string> = {
  text: "单行文本",
  password: "密码（隐藏）",
  textarea: "多行文本",
  url: "网址",
  date: "日期",
  number: "数字",
  select: "单选下拉",
  multiselect: "多选",
  checkbox: "复选框",
};

export function emptyItem(data: VaultData, categoryId: string): Item {
  const cat = categoryOf(data, categoryId) ?? data.categories[0];
  const tpl = templateOf(data, cat?.templateId ?? "");
  const now = nowIso();
  return {
    id: uid("item"),
    title: "",
    username: "",
    password: "",
    url: "",
    notes: "",
    categoryId: cat?.id ?? "",
    tags: [],
    favorite: false,
    customFields: fieldsFromTemplate(tpl),
    createdAt: now,
    updatedAt: now,
    passwordUpdatedAt: now,
    passwordHistory: [],
    desktopProcesses: [],
    lastUsedAt: null,
    deletedAt: null,
    expireAt: null,
  };
}

// ---------------------------------------------------------------------------
// Backup helpers
// ---------------------------------------------------------------------------

export function enabledTargets(settings: Settings): BackupTarget[] {
  return (settings.backupTargets ?? []).filter((t) => t.enabled && t.path.trim() !== "");
}

export function driveOf(path: string): string {
  const m = /^([a-zA-Z]):/.exec(path.trim());
  return m ? m[1].toLowerCase() : path.slice(0, 3).toLowerCase();
}

export function backupWarning(data: VaultData, dataDir: string): string | null {
  const targets = enabledTargets(data.settings);
  if (targets.length === 0) {
    return data.settings.autoBackup
      ? "尚未配置备份文件夹：数据只在本机一份，硬盘故障会一起丢失。请到「设置 → 备份与恢复」添加本地或可移动磁盘备份目标。"
      : "自动备份已关闭，且未配置备份文件夹。";
  }
  const dataDrive = driveOf(dataDir);
  if (targets.length === 1 && dataDrive && driveOf(targets[0].path) === dataDrive) {
    return "当前只有一个备份目标，且与数据位于同一磁盘。建议增加 U 盘/移动硬盘作为第二目标，避免硬盘故障时数据和备份一起丢失。";
  }
  const last = data.settings.lastBackupAt;
  const hours = daysSince(last) * 24;
  if (!last) return "还没有成功完成过备份，建议立即在「设置 → 备份与恢复」中手动备份一次。";
  if (hours > Math.max(48, data.settings.backupIntervalHours * 2)) {
    return "距离上次成功备份已超过设定周期。请检查备份目标是否已连接，并手动备份一次。";
  }
  return null;
}

// ---------------------------------------------------------------------------
// Merging backup data into the current vault (for in-app merge restore)
// ---------------------------------------------------------------------------

export interface MergeStats {
  addedItems: number;
  updatedItems: number;
  addedCategories: number;
  addedTemplates: number;
  addedTags: number;
}

export function mergeBackupData(local: VaultData, incoming: VaultData): { merged: VaultData; stats: MergeStats } {
  const stats: MergeStats = {
    addedItems: 0,
    updatedItems: 0,
    addedCategories: 0,
    addedTemplates: 0,
    addedTags: 0,
  };

  const templates = [...local.templates];
  for (const t of incoming.templates) {
    if (!templates.some((x) => x.id === t.id)) {
      templates.push(t);
      stats.addedTemplates++;
    }
  }

  const categories = [...local.categories];
  for (const c of incoming.categories) {
    if (!categories.some((x) => x.id === c.id)) {
      categories.push({ ...c, order: Math.max(0, ...categories.map((x) => x.order ?? 0)) + 1 });
      stats.addedCategories++;
    }
  }

  const tags = [...local.tags];
  for (const t of incoming.tags) {
    if (!tags.some((x) => x.name === t.name)) {
      tags.push(t);
      stats.addedTags++;
    }
  }

  const items = [...local.items];
  const index = new Map(items.map((it, i) => [it.id, i]));
  for (const inc of incoming.items) {
    const existingIdx = index.get(inc.id);
    if (existingIdx === undefined) {
      // Avoid resurrecting a recycled item id collision (not expected, but safe).
      if (!items.some((it) => it.id === inc.id)) {
        items.push(inc);
        index.set(inc.id, items.length - 1);
        stats.addedItems++;
      }
      continue;
    }
    const cur = items[existingIdx];
    const curTime = new Date(cur.updatedAt || 0).getTime();
    const incTime = new Date(inc.updatedAt || 0).getTime();
    if (incTime > curTime) {
      items[existingIdx] = inc;
      stats.updatedItems++;
    }
  }

  return {
    merged: {
      ...local,
      templates,
      categories,
      tags: ensureTags(tags, items.flatMap((it) => it.tags)),
      items,
    },
    stats,
  };
}
