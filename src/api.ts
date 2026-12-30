import { invoke as tauriInvoke } from "@tauri-apps/api/core";
import type {
  AutofillBridgeStatus,
  AutofillPollResult,
  AutostartStatus,
  BackupDataResult,
  BackupFileInfo,
  BackupSummary,
  BackupVerifyResult,
  CreateResult,
  DesktopAutofillResult,
  DesktopAutofillStatus,
  FileInfo,
  LanSyncStatus,
  RestoreResult,
  SessionData,
  UnlockMode,
  VaultData,
  VaultStatus,
} from "./types";

/**
 * The frontend can run on three local backends that expose the exact same
 * command surface:
 *   - Tauri (native shell): commands are called through `invoke`.
 *   - Web runtime (server/index.mjs): commands are POSTed to the loopback-only
 *     API on the same origin, protected by a per-process random token.
 *   - Android app: commands run in JavaScript inside the app's WebView, backed
 *     by the native bridge (app-private vault file, clipboard, LAN sockets).
 * Desktop transports never talk to a remote host; the Android build only uses
 * the local network for the opt-in "手机同步" pairing with the user's PC.
 */
const isAndroid =
  typeof window !== "undefined" &&
  !!(window as unknown as { VaultBoxAndroid?: unknown }).VaultBoxAndroid;
const isTauri =
  !isAndroid &&
  typeof window !== "undefined" &&
  ("__TAURI_INTERNALS__" in window || "__TAURI__" in window);

export const runtime: "tauri" | "web" | "android" = isAndroid ? "android" : isTauri ? "tauri" : "web";
export const isAndroidRuntime = isAndroid;
export const isTauriRuntime = isTauri;

const EMPTY_AUTOFILL_POLL: AutofillPollResult = { revision: 0, events: [], data: null };
const NO_AUTOFILL_BRIDGE: AutofillBridgeStatus = {
  supported: false,
  exePath: "",
  manifestPath: "",
  extensionDir: "",
  extensionReady: false,
  registeredChrome: false,
  registeredEdge: false,
  manifestOk: false,
  pipeRunning: false,
  lastBridgeAt: null,
};
const NO_AUTOSTART: AutostartStatus = {
  supported: false,
  enabled: false,
  value: "",
  exePath: "",
};
const NO_DESKTOP_AUTOFILL: DesktopAutofillStatus = {
  supported: false,
  enabled: false,
  hotkey: "Ctrl+Alt+F",
  hotkeyRegistered: false,
  elevated: false,
  exePath: "",
  selfPid: 0,
  lastForeground: null,
  lastError: "",
};

let tokenCache: string | null = null;

async function getToken(force = false): Promise<string> {
  if (!force && tokenCache) return tokenCache;
  const res = await fetch("/api/token", { cache: "no-store" });
  if (!res.ok) throw new Error("无法连接到本地 VaultBox 服务");
  const data = (await res.json()) as { ok?: boolean; token?: string };
  if (!data.ok || !data.token) throw new Error("无法获取本地访问令牌");
  tokenCache = data.token;
  return data.token;
}

async function webInvoke<T>(cmd: string, args: Record<string, unknown>): Promise<T> {
  const send = async (token: string) =>
    fetch("/api/cmd", {
      method: "POST",
      headers: {
        "content-type": "application/json",
        "x-vaultbox-token": token,
      },
      body: JSON.stringify({ cmd, args }),
      cache: "no-store",
    });

  let token = await getToken();
  let res = await send(token);
  if (res.status === 403) {
    // Server restarted: fetch a fresh token once.
    token = await getToken(true);
    res = await send(token);
  }
  if (!res.ok) throw new Error(`本地服务请求失败 (${res.status})`);
  const data = (await res.json()) as { ok: boolean; result?: T; error?: string };
  if (!data.ok) throw new Error(data.error || "操作失败");
  return data.result as T;
}

async function androidInvoke<T>(cmd: string, args: Record<string, unknown>): Promise<T> {
  const mod = await import("./android/backend");
  return mod.androidInvoke<T>(cmd, args);
}

function call<T>(cmd: string, args: Record<string, unknown> = {}): Promise<T> {
  if (isAndroid) return androidInvoke<T>(cmd, args);
  return isTauri ? tauriInvoke<T>(cmd, args) : webInvoke<T>(cmd, args);
}

/**
 * Thin typed wrapper around backend commands. Every command executes locally;
 * none of them performs network I/O.
 */
export const api = {
  vaultStatus: () => call<VaultStatus>("vault_status"),
  sessionStatus: () => call<SessionData>("session_status"),

  createVault: (name: string, password: string) =>
    call<CreateResult>("create_vault", { name, password }),
  unlockVault: (secret: string, mode: UnlockMode) => call<VaultData>("unlock_vault", { secret, mode }),
  lockVault: () => call<void>("lock_vault"),
  // `autofillSince` is the last bridge revision this frontend has observed.
  // The Tauri backend merges any newer bridge-side item changes (password
  // updates / undos) into a whole-vault save so they can never be overwritten
  // by a background poll or a slightly stale editor buffer.
  saveVault: (data: VaultData, autofillSince?: number) =>
    isTauri && autofillSince !== undefined
      ? call<{ savedAt: string }>("save_vault", { data, autofillSince })
      : call<{ savedAt: string }>("save_vault", { data }),
  changePassword: (oldPw: string, newPw: string, regen: boolean) =>
    call<{ recoveryKey: string | null }>("change_password", {
      old: oldPw ? oldPw : null,
      new: newPw,
      regen,
    }),
  verifySecret: (secret: string, mode: UnlockMode) => call<boolean>("verify_secret", { secret, mode }),

  runBackup: (target: string, retention: number) =>
    call<BackupSummary>("run_backup", { target, retention }),
  exportBackup: (file: string) => call<BackupSummary>("export_backup", { file }),
  listBackups: (target: string) => call<BackupFileInfo[]>("list_backups", { target }),
  verifyBackup: (file: string, secret: string, mode: UnlockMode) =>
    call<BackupVerifyResult>("verify_backup", { file, secret, mode }),
  readBackup: (file: string, secret: string, mode: UnlockMode) =>
    call<BackupDataResult>("read_backup", { file, secret, mode }),
  restoreBackup: (file: string, secret: string, mode: UnlockMode) =>
    call<RestoreResult>("restore_backup", { file, secret, mode }),

  defaultBackupDir: () => call<string>("default_backup_dir"),
  pickFolder: (title?: string) => call<string | null>("pick_folder", { title: title ?? null }),
  pickFile: (title?: string, kind?: string) =>
    call<FileInfo | null>("pick_file", { title: title ?? null, kind: kind ?? null }),
  pickSave: (name: string, title?: string, kind?: string) =>
    call<string | null>("pick_save", { title: title ?? null, name, kind: kind ?? null }),
  readTextFile: (file: string) => call<string>("read_text_file", { file }),
  writeTextFile: (file: string, content: string) => call<string>("write_text_file", { file, content }),
  copySecret: (text: string, seconds: number) => call<void>("copy_secret", { text, seconds }),

  // LAN direct sync with the Android app (desktop backend starts a temporary
  // local-network server; the Android client talks to it over the same Wi-Fi).
  lanSyncStart: () => call<LanSyncStatus>("lan_sync_start"),
  lanSyncStatus: (since: number) => call<LanSyncStatus>("lan_sync_status", { since }),
  lanSyncStop: () => call<null>("lan_sync_stop"),

  // Browser extension bridge (desktop Tauri app only; the extension talks to the
  // running VaultBox.exe over a local named pipe — no TCP port, no internet).
  autofillPoll: (since: number): Promise<AutofillPollResult> => {
    if (!isTauri) return Promise.resolve(EMPTY_AUTOFILL_POLL);
    return call<AutofillPollResult>("autofill_poll", { since });
  },
  autofillBridgeStatus: (): Promise<AutofillBridgeStatus> => {
    if (!isTauri) return Promise.resolve(NO_AUTOFILL_BRIDGE);
    return call<AutofillBridgeStatus>("autofill_bridge_status");
  },
  autofillInstallBridge: (): Promise<AutofillBridgeStatus> => {
    if (!isTauri) throw new Error("浏览器扩展桥接仅在桌面应用版（VaultBox.exe）中可用");
    return call<AutofillBridgeStatus>("autofill_install_bridge");
  },
  autofillOpenExtensionDir: (): Promise<void> => {
    if (!isTauri) throw new Error("浏览器扩展桥接仅在桌面应用版（VaultBox.exe）中可用");
    return call<void>("autofill_open_extension_dir");
  },
  autofillOpenExtensionsPage: (browser: "edge" | "chrome"): Promise<void> => {
    if (!isTauri) throw new Error("浏览器扩展桥接仅在桌面应用版（VaultBox.exe）中可用");
    return call<void>("autofill_open_extensions_page", { browser });
  },

  // Windows start-at-sign-in (machine-local HKCU Run entry, never synced).
  autostartGet: (): Promise<AutostartStatus> => {
    if (!isTauri) return Promise.resolve(NO_AUTOSTART);
    return call<AutostartStatus>("autostart_get");
  },
  autostartSet: (enabled: boolean): Promise<AutostartStatus> => {
    if (!isTauri) return Promise.reject(new Error("开机自启仅在桌面应用版（VaultBox.exe）中可用"));
    return call<AutostartStatus>("autostart_set", { enabled });
  },

  // Desktop software autofill (global hotkey + tray menu, UI Automation).
  desktopAutofillStatus: (): Promise<DesktopAutofillStatus> => {
    if (!isTauri) return Promise.resolve(NO_DESKTOP_AUTOFILL);
    return call<DesktopAutofillStatus>("desktop_autofill_status");
  },
  desktopAutofillSetEnabled: (enabled: boolean): Promise<DesktopAutofillStatus> => {
    if (!isTauri) return Promise.resolve(NO_DESKTOP_AUTOFILL);
    return call<DesktopAutofillStatus>("desktop_autofill_set_enabled", { enabled });
  },
  desktopAutofillSetHotkey: (hotkey: string): Promise<DesktopAutofillStatus> => {
    if (!isTauri) return Promise.resolve(NO_DESKTOP_AUTOFILL);
    return call<DesktopAutofillStatus>("desktop_autofill_set_hotkey", { hotkey });
  },
  desktopAutofillRestartElevated: (): Promise<{ ok: boolean; restarting?: boolean }> => {
    if (!isTauri) {
      return Promise.reject(new Error("以管理员身份重新启动仅在桌面应用版（VaultBox.exe）中可用"));
    }
    return call<{ ok: boolean; restarting?: boolean }>("desktop_autofill_restart_elevated");
  },
  desktopAutofillTrigger: (): Promise<DesktopAutofillResult> => {
    if (!isTauri) {
      return Promise.resolve({
        ok: false,
        code: "unsupported",
        message: "桌面软件自动填充仅在桌面应用版（VaultBox.exe）中可用",
      });
    }
    return call<DesktopAutofillResult>("desktop_autofill_trigger");
  },

  // Desktop shell preferences (tray / window close / desktop fill hotkey). No-op on web.
  shellSetPrefs: (prefs: { closeToTray: boolean; desktopAutofillEnabled?: boolean; desktopHotkey?: string }): Promise<void> => {
    if (!isTauri) return Promise.resolve();
    return call<void>("shell_set_prefs", {
      closeToTray: prefs.closeToTray,
      desktopAutofillEnabled: prefs.desktopAutofillEnabled ?? null,
      desktopHotkey: prefs.desktopHotkey ?? null,
    });
  },
  exitApp: (): Promise<void> => {
    if (!isTauri) return Promise.resolve();
    return call<void>("exit_app");
  },
};

export function errText(e: unknown): string {
  if (typeof e === "string") return e;
  if (e instanceof Error) return e.message;
  try {
    return JSON.stringify(e);
  } catch {
    return "未知错误";
  }
}
