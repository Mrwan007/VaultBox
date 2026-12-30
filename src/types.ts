import type { ThemeId } from "./themes";

export type FieldType =
  | "text"
  | "password"
  | "textarea"
  | "url"
  | "date"
  | "number"
  | "select"
  | "multiselect"
  | "checkbox";

export interface TemplateField {
  id: string;
  label: string;
  type: FieldType;
  sensitive?: boolean;
  options?: string[];
}

export interface Template {
  id: string;
  name: string;
  fields: TemplateField[];
  builtin?: boolean;
}

export interface Category {
  id: string;
  name: string;
  icon: string;
  color: string;
  templateId: string;
  builtin?: boolean;
  order: number;
}

export interface CustomField {
  id: string;
  label: string;
  type: FieldType;
  value: string;
  sensitive?: boolean;
  options?: string[];
}

export interface PasswordHistoryEntry {
  /** The previous password (kept so it can be copied or restored). */
  password: string;
  /** When this password was retired (replaced by a newer one). */
  changedAt: string;
}

export interface Item {
  id: string;
  title: string;
  username: string;
  password: string;
  url: string;
  notes: string;
  categoryId: string;
  tags: string[];
  favorite: boolean;
  customFields: CustomField[];
  createdAt: string;
  updatedAt: string;
  passwordUpdatedAt: string;
  /** Retired passwords, newest first. Older vaults / other devices may omit it. */
  passwordHistory?: PasswordHistoryEntry[];
  /** Desktop program file names this item fills (e.g. "steam.exe"), desktop only. */
  desktopProcesses?: string[];
  lastUsedAt?: string | null;
  deletedAt?: string | null;
  expireAt?: string | null;
}

export interface TagDef {
  name: string;
  color: string;
}

export interface BackupTarget {
  id: string;
  label: string;
  path: string;
  enabled: boolean;
}

export interface Settings {
  autoLockMinutes: number;
  clipboardClearSeconds: number;
  theme: ThemeId;
  autoBackup: boolean;
  backupOnChange: boolean;
  backupIntervalHours: number;
  backupRetention: number;
  backupTargets: BackupTarget[];
  lastBackupAt: string | null;
  /** Browser-extension autofill + password-change detection (desktop only). */
  autofillEnabled: boolean;
  /** Auto-save/update credentials after a successful login on a website (desktop extension). */
  loginSaveEnabled: boolean;
  /** Fill the foreground desktop program via global hotkey / tray menu (desktop only). */
  desktopAutofillEnabled: boolean;
  /** Global hotkey for desktop software autofill (e.g. "Ctrl+Alt+F"). */
  desktopHotkey: string;
  /** Keep the session unlocked for N minutes after the window goes to background. */
  backgroundUnlockMinutes: number;
  /** Closing the main window hides it to the tray instead of exiting. */
  closeToTray: boolean;
}

export interface VaultData {
  schemaVersion: number;
  vaultName: string;
  items: Item[];
  categories: Category[];
  templates: Template[];
  tags: TagDef[];
  settings: Settings;
  meta: {
    createdAt: string;
    updatedAt: string;
    appVersion: string;
  };
}

export type UnlockMode = "password" | "recovery";

export type MainView =
  | { kind: "all" }
  | { kind: "favorites" }
  | { kind: "security" }
  | { kind: "trash" }
  | { kind: "category"; id: string }
  | { kind: "tag"; name: string };

export interface VaultStatus {
  exists: boolean;
  unlocked: boolean;
  dataDir: string;
  vaultPath: string;
}

export interface SessionData {
  exists: boolean;
  unlocked: boolean;
  via: UnlockMode | null;
  data: VaultData | null;
  dataDir: string;
  vaultPath: string;
}

export interface CreateResult {
  recoveryKey: string;
  data: VaultData;
  dataDir: string;
  vaultPath: string;
}

export interface BackupSummary {
  file: string;
  name: string;
  createdAt: string;
  size: number;
  itemCount: number;
  verified: boolean;
  plaintextSha256: string;
}

export interface BackupFileInfo {
  file: string;
  name: string;
  createdAt: string;
  size: number;
  itemCount: number;
  vaultName: string;
  appVersion: string;
}

export interface BackupVerifyResult {
  ok: boolean;
  createdAt: string;
  vaultName: string;
  itemCount: number;
  categoryCount: number;
  templateCount: number;
  appVersion: string;
  message: string;
}

export interface BackupDataResult {
  manifest: BackupVerifyResult;
  data: VaultData;
}

export interface RestoreResult {
  manifest: BackupVerifyResult;
  data: VaultData;
  via: UnlockMode;
  safetyBackup: string | null;
}

export interface FileInfo {
  path: string;
  name: string;
}

export interface LanSyncStats {
  addedItems: number;
  updatedItems: number;
  addedCategories: number;
  addedTemplates: number;
  addedTags: number;
}

export interface LanSyncStatus {
  active: boolean;
  proto: number;
  port: number;
  addresses: string[];
  code: string;
  codeExpiresAt: string | null;
  codeTtlSeconds: number;
  revision: number;
  lastSyncAt: string | null;
  lastStats: LanSyncStats | null;
  lastError: string | null;
  data: VaultData | null;
}

export interface AutofillEvent {
  seq: number;
  kind: "update" | "undo" | "login_update" | "login_created" | string;
  itemId: string;
  title: string;
  at: string;
  categoryName?: string;
}

export interface AutostartStatus {
  supported: boolean;
  /** True when the current VaultBox.exe is registered to start at sign-in. */
  enabled: boolean;
  /** Current value stored under HKCU Run (empty when absent). */
  value: string;
  exePath: string;
  /** Raw error from the registry operation, if any. */
  error?: string;
}

export interface DesktopForegroundInfo {
  hwnd: number;
  pid: number;
  exe: string;
  title: string;
}

export interface DesktopAutofillStatus {
  supported: boolean;
  enabled: boolean;
  hotkey: string;
  hotkeyRegistered: boolean;
  elevated: boolean;
  exePath: string;
  selfPid: number;
  lastForeground: DesktopForegroundInfo | null;
  lastError: string;
}

export interface DesktopAutofillResult {
  ok: boolean;
  code: string;
  message: string;
  source?: string;
  itemId?: string;
  title?: string;
  username?: string;
  process?: string;
  appTitle?: string;
  form?: string;
  filledUsername?: boolean;
  filledPassword?: boolean;
  matches?: number;
}

export interface AutofillPollResult {
  revision: number;
  events: AutofillEvent[];
  data: VaultData | null;
  locked?: boolean;
}

export interface AutofillBridgeStatus {
  supported: boolean;
  exePath: string;
  manifestPath: string;
  extensionDir: string;
  extensionReady: boolean;
  registeredChrome: boolean;
  registeredEdge: boolean;
  manifestOk: boolean;
  pipeRunning: boolean;
  lastBridgeAt: string | null;
}
