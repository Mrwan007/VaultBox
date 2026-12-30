import { useCallback, useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { listen } from "@tauri-apps/api/event";
import {
  AlertTriangle,
  CheckCircle2,
  Clock,
  Copy,
  KeyRound,
  LockKeyhole,
  Menu,
  Pencil,
  Plus,
  RefreshCw,
  RotateCcw,
  Search,
  Settings,
  Shield,
  ShieldAlert,
  ShieldCheck,
  Star,
  Trash2,
  X,
  XCircle,
} from "lucide-react";
import { api, errText, isAndroidRuntime, isTauriRuntime } from "../api";
import { OLD_PASSWORD_DAYS, auditVault } from "../lib/audit";
import type {
  AutofillEvent,
  DesktopAutofillResult,
  Item,
  MainView,
  UnlockMode,
  VaultData,
} from "../types";
import {
  backupWarning,
  buildHaystack,
  categoryOf,
  cls,
  daysSince,
  emptyItem,
  enabledTargets,
  ensureTags,
  formatDateTime,
  matchesQuery,
  mergeBackupData,
  normalizeVaultData,
  nowIso,
  passwordHistoryOf,
  pushPasswordHistory,
  relativeTime,
  tagColor,
  templateOf,
} from "../utils";
import { ItemEditor } from "./ItemEditor";
import { BrandMark } from "./BrandMark";
import type { RestoreOutcome } from "./RestoreBackupDialog";
import { SecurityCenter } from "./SecurityCenter";
import { SettingsModal } from "./SettingsModal";
import type { SettingsCtx, SettingsTab } from "./settings/common";
import { ConfirmDialog, EmptyState, type ConfirmState, type ToastKind } from "./ui";

const AUTO_SAVE_DELAY = 600;
const AUTO_BACKUP_DELAY = 3500;
const BACKUP_CHECK_INTERVAL = 5 * 60 * 1000;
const IDLE_CHECK_INTERVAL = 10 * 1000;

type SaveState = "saved" | "dirty" | "saving" | "error";
type SortKey = "updated" | "title" | "created";
type BackupReason = "change" | "catch-up" | "interval" | "focus" | "settings";
type LockReason = "user" | "idle" | "background" | "tray" | "screen";

const LOCK_TOAST: Record<LockReason, string> = {
  user: "保险库已锁定",
  idle: "长时间无操作，保险库已自动锁定",
  background: "已切换到后台较长时间，保险库已自动锁定",
  tray: "已从托盘锁定保险库",
  screen: "系统已锁屏，保险库已自动锁定",
};

const AUTOFILL_POLL_INTERVAL = 800;

function autofillToast(ev: AutofillEvent): { kind: ToastKind; text: string } {
  const title = ev.title || "未命名";
  if (ev.kind === "undo") {
    return { kind: "info", text: `已撤销自动填充对「${title}」的密码更新，密码已恢复为旧密码` };
  }
  if (ev.kind === "login_update") {
    return {
      kind: "ok",
      text: `登录成功：已把「${title}」的密码更新为新密码，旧密码已存入密码历史`,
    };
  }
  if (ev.kind === "login_created") {
    const cat = ev.categoryName ? `「${ev.categoryName}」` : "保险库";
    return { kind: "ok", text: `登录成功：已新建账号「${title}」并保存到${cat}` };
  }
  return {
    kind: "ok",
    text: `自动填充已把「${title}」的密码更新为新密码，旧密码已存入密码历史`,
  };
}

function clockOf(iso: string | null): string {
  if (!iso) return "";
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return "";
  const p = (n: number) => String(n).padStart(2, "0");
  return `${p(d.getHours())}:${p(d.getMinutes())}`;
}

function hostOf(url: string): string {
  const raw = url.trim();
  if (!raw) return "";
  try {
    const u = new URL(/^[a-z][a-z0-9+.-]*:\/\//i.test(raw) ? raw : `https://${raw}`);
    return u.hostname.replace(/^www\./i, "");
  } catch {
    return raw;
  }
}

export function VaultApp(props: {
  initialData: VaultData;
  initialVia: UnlockMode;
  dataDir: string;
  vaultPath: string;
  pushToast: (kind: ToastKind, text: string) => void;
  onDataChange: (data: VaultData) => void;
  onLocked: (auto: boolean) => void;
}) {
  const { initialVia, dataDir, vaultPath, pushToast, onDataChange, onLocked } = props;

  // -------------------------------------------------------------------------
  // Core state
  // -------------------------------------------------------------------------
  const [data, setData] = useState<VaultData>(() => normalizeVaultData(props.initialData));
  const dataRef = useRef(data);
  const [via, setVia] = useState<UnlockMode>(initialVia);

  const [view, setView] = useState<MainView>({ kind: "all" });
  const [query, setQuery] = useState("");
  const [sort, setSort] = useState<SortKey>("updated");
  const searchRef = useRef<HTMLInputElement>(null);

  const [editor, setEditor] = useState<{ item: Item; isNew: boolean } | null>(null);
  const [settingsOpen, setSettingsOpen] = useState(false);
  const [settingsTab, setSettingsTab] = useState<SettingsTab>("security");
  const [confirmState, setConfirmState] = useState<ConfirmState | null>(null);
  const [locking, setLocking] = useState(false);
  const [navOpen, setNavOpen] = useState(false);

  const [saveState, setSaveState] = useState<SaveState>("saved");
  const [saveError, setSaveError] = useState("");
  const [lastSavedAt, setLastSavedAt] = useState<string | null>(
    props.initialData.meta?.updatedAt ?? null,
  );

  // -------------------------------------------------------------------------
  // Refs used by timers / async loops
  // -------------------------------------------------------------------------
  const aliveRef = useRef(true);
  const dirtyRef = useRef(false);
  const saveTimerRef = useRef<number | null>(null);
  const saveChainRef = useRef<Promise<unknown>>(Promise.resolve());
  const saveGenRef = useRef(0);
  const saveInFlightRef = useRef(0);
  const savePausedRef = useRef(false);
  const lockingRef = useRef(false);
  const lastActivityRef = useRef(Date.now());
  const autofillRevRef = useRef(0);

  const contentRevRef = useRef(0);
  const targetRevRef = useRef<Map<string, number>>(
    new Map(enabledTargets(dataRef.current.settings).map((t) => [t.id, 0])),
  );
  const pendingTargetsRef = useRef<Set<string>>(new Set());
  const backupTimerRef = useRef<number | null>(null);
  const autoRunningRef = useRef(false);
  const autoAgainRef = useRef(false);
  const failedNotifiedRef = useRef<Set<string>>(new Set());

  const commitRef = useRef<(updater: (d: VaultData) => VaultData, opts?: { content?: boolean }) => void>(
    () => undefined,
  );
  const scheduleAutoBackupRef = useRef<(delay?: number) => void>(() => undefined);
  const doLockRef = useRef<(auto: boolean, reason?: LockReason) => void>(() => undefined);

  // -------------------------------------------------------------------------
  // Saving (debounced, serialized, with flush + pause for restore)
  // -------------------------------------------------------------------------
  const syncSave = useCallback((force = false): Promise<boolean> => {
    if (saveTimerRef.current !== null) {
      window.clearTimeout(saveTimerRef.current);
      saveTimerRef.current = null;
    }
    if (savePausedRef.current && !force) return Promise.resolve(true);

    const run = async (): Promise<boolean> => {
      let ok = true;
      while (dirtyRef.current && (force || !savePausedRef.current)) {
        const gen = saveGenRef.current;
        const snapshot = dataRef.current;
        dirtyRef.current = false;
        if (aliveRef.current) setSaveState("saving");
        saveInFlightRef.current += 1;
        try {
          const res = await api.saveVault(snapshot, autofillRevRef.current);
          if (gen !== saveGenRef.current) return false; // superseded by a restore
          if (aliveRef.current) {
            setLastSavedAt(res?.savedAt ?? nowIso());
            setSaveError("");
          }
        } catch (e) {
          if (gen !== saveGenRef.current) return false;
          dirtyRef.current = true;
          ok = false;
          if (aliveRef.current) {
            setSaveError(errText(e));
            setSaveState("error");
          }
          break;
        } finally {
          saveInFlightRef.current = Math.max(0, saveInFlightRef.current - 1);
        }
      }
      if (aliveRef.current && ok && !dirtyRef.current) setSaveState("saved");
      return ok;
    };

    // Every caller is queued behind the previous drain so requests never race.
    const p = saveChainRef.current.then(run, run);
    saveChainRef.current = p.catch(() => false);
    return p;
  }, []);

  const syncSaveRef = useRef(syncSave);
  syncSaveRef.current = syncSave;

  const scheduleSave = useCallback(() => {
    if (savePausedRef.current) return;
    if (saveTimerRef.current !== null) window.clearTimeout(saveTimerRef.current);
    saveTimerRef.current = window.setTimeout(() => {
      saveTimerRef.current = null;
      void syncSave();
    }, AUTO_SAVE_DELAY);
  }, [syncSave]);

  const flushSave = useCallback(async (): Promise<boolean> => {
    const ok = await syncSave();
    return ok;
  }, [syncSave]);

  const withSavesPaused = useCallback(
    async <T,>(fn: () => Promise<T>): Promise<T> => {
      savePausedRef.current = true;
      if (saveTimerRef.current !== null) {
        window.clearTimeout(saveTimerRef.current);
        saveTimerRef.current = null;
      }
      try {
        const saved = await syncSave(true);
        if (!saved) {
          throw new Error("保存当前更改失败，已取消恢复操作。请先解决保存问题（例如磁盘空间不足）后重试。");
        }
        return await fn();
      } finally {
        savePausedRef.current = false;
        if (dirtyRef.current && aliveRef.current) {
          setSaveState("dirty");
          scheduleSave();
        }
      }
    },
    [syncSave, scheduleSave],
  );

  // -------------------------------------------------------------------------
  // Auto backup engine (offline queue + catch-up)
  // -------------------------------------------------------------------------
  const attemptAutoBackup = useCallback(
    async (reason: BackupReason) => {
      if (!aliveRef.current) return;
      const s0 = dataRef.current.settings;
      if (!s0.autoBackup) return;
      if (enabledTargets(s0).length === 0) return;
      if (autoRunningRef.current) {
        autoAgainRef.current = true;
        return;
      }

      const revNow = contentRevRef.current;
      const intervalDue =
        !s0.lastBackupAt || daysSince(s0.lastBackupAt) * 24 >= s0.backupIntervalHours;
      const targetRev = targetRevRef.current;
      const pending = pendingTargetsRef.current;

      const targets = enabledTargets(s0).filter((t) => {
        const known = targetRev.has(t.id);
        const rev = targetRev.get(t.id) ?? 0;
        const isPending = pending.has(t.id);
        if (reason === "change") {
          return s0.backupOnChange && (revNow > rev || isPending);
        }
        if (isPending) return true;
        if (!known) return true; // newly added target
        if (intervalDue) return true;
        if (s0.backupOnChange && revNow > rev) return true;
        return false;
      });
      if (targets.length === 0) return;

      autoRunningRef.current = true;
      autoAgainRef.current = false;
      const revAtStart = contentRevRef.current;
      try {
        const saved = await syncSave();
        if (!saved) {
          for (const t of targets) pending.add(t.id);
          return;
        }
        if (!aliveRef.current) return;

        let okCount = 0;
        let latest: string | null = null;
        for (const t of targets) {
          if (!aliveRef.current) break;
          const retention = dataRef.current.settings.backupRetention;
          try {
            const sum = await api.runBackup(t.path, retention);
            okCount += 1;
            if (!latest || sum.createdAt > latest) latest = sum.createdAt;
            targetRev.set(t.id, revAtStart);
            pending.delete(t.id);
            if (failedNotifiedRef.current.delete(t.id)) {
              pushToast(
                "ok",
                `备份目标「${t.label}」已恢复可用，离线期间的更改已自动补备`,
              );
            }
          } catch (e) {
            pending.add(t.id);
            if (!failedNotifiedRef.current.has(t.id)) {
              failedNotifiedRef.current.add(t.id);
              pushToast(
                "err",
                `自动备份到「${t.label}」未完成：${errText(e)}。目标恢复可用后会自动补备，也可以稍后在「设置 → 备份与恢复」中手动备份。`,
              );
            }
          }
        }
        if (okCount > 0 && aliveRef.current) {
          commitRef.current(
            (d) => ({ ...d, settings: { ...d.settings, lastBackupAt: latest ?? nowIso() } }),
            { content: false },
          );
        }
      } finally {
        autoRunningRef.current = false;
        if (aliveRef.current && autoAgainRef.current) {
          autoAgainRef.current = false;
          scheduleAutoBackupRef.current(1500);
        }
      }
    },
    [syncSave, pushToast],
  );

  const scheduleAutoBackup = useCallback(
    (delay = AUTO_BACKUP_DELAY) => {
      if (!aliveRef.current) return;
      if (backupTimerRef.current !== null) window.clearTimeout(backupTimerRef.current);
      backupTimerRef.current = window.setTimeout(() => {
        backupTimerRef.current = null;
        void attemptAutoBackup("change");
      }, delay);
    },
    [attemptAutoBackup],
  );
  scheduleAutoBackupRef.current = scheduleAutoBackup;

  const markBackedUp = useCallback((targetId: string) => {
    targetRevRef.current.set(targetId, contentRevRef.current);
    pendingTargetsRef.current.delete(targetId);
    failedNotifiedRef.current.delete(targetId);
  }, []);

  // -------------------------------------------------------------------------
  // Commit (mutate vault data + schedule save/backup)
  // -------------------------------------------------------------------------
  const commit = useCallback(
    (updater: (d: VaultData) => VaultData, opts?: { content?: boolean }) => {
      const prev = dataRef.current;
      const next = updater(prev);
      const stamped: VaultData = { ...next, meta: { ...next.meta, updatedAt: nowIso() } };
      dataRef.current = stamped;
      setData(stamped);
      onDataChange(stamped);
      dirtyRef.current = true;
      setSaveState((s) => (s === "saving" ? s : "dirty"));
      if (savePausedRef.current) {
        // Draining is handled by withSavesPaused' finally block.
      } else {
        scheduleSave();
      }
      if (opts?.content !== false) {
        contentRevRef.current += 1;
        const s = stamped.settings;
        if (s.autoBackup && s.backupOnChange) scheduleAutoBackup(AUTO_BACKUP_DELAY);
      }
    },
    [onDataChange, scheduleSave, scheduleAutoBackup],
  );
  commitRef.current = commit;

  // -------------------------------------------------------------------------
  // Restore / merge handlers (from Settings → 备份与恢复)
  // -------------------------------------------------------------------------
  const applyRestored = useCallback(
    (outcome: RestoreOutcome) => {
      const next = normalizeVaultData(outcome.data);
      // Invalidate any save that was in flight for the old data.
      saveGenRef.current += 1;
      dirtyRef.current = false;
      if (saveTimerRef.current !== null) {
        window.clearTimeout(saveTimerRef.current);
        saveTimerRef.current = null;
      }
      if (backupTimerRef.current !== null) {
        window.clearTimeout(backupTimerRef.current);
        backupTimerRef.current = null;
      }
      dataRef.current = next;
      setData(next);
      onDataChange(next);
      setVia(outcome.via);
      setSaveState("saved");
      setSaveError("");
      setLastSavedAt(nowIso());
      contentRevRef.current = 0;
      targetRevRef.current = new Map(enabledTargets(next.settings).map((t) => [t.id, 0]));
      pendingTargetsRef.current.clear();
      failedNotifiedRef.current.clear();
      autoAgainRef.current = false;
      setEditor(null);
      setView({ kind: "all" });
      setQuery("");
      pushToast(
        "ok",
        outcome.safetyBackup
          ? `已从备份恢复保险库。恢复前的旧保险库已保存为保护副本（数据目录下的 safety 文件夹）。`
          : "已从备份恢复保险库。",
      );
    },
    [onDataChange, pushToast],
  );

  const mergeIncoming = useCallback(
    async (merged: VaultData) => {
      const norm = normalizeVaultData(merged);
      commit(() => norm);
      setView({ kind: "all" });
      setQuery("");
      pushToast("ok", "已把备份中的账号合并到当前保险库（本机数据与较新的修改均已保留）");
    },
    [commit, pushToast],
  );

  // LAN sync: the backend already merged the phone's data with the vault file;
  // merge again with the live in-memory data so unsaved local edits survive.
  const applyLanSync = useCallback(
    async (remote: VaultData) => {
      const { merged, stats } = mergeBackupData(dataRef.current, remote);
      const norm = normalizeVaultData(merged);
      commit(() => norm);
      pushToast(
        "ok",
        stats.addedItems || stats.updatedItems
          ? `已与手机同步：新增 ${stats.addedItems} 个账号，更新 ${stats.updatedItems} 个账号`
          : "已与手机同步，数据已是最新",
      );
    },
    [commit, pushToast],
  );

  // -------------------------------------------------------------------------
  // Locking
  // -------------------------------------------------------------------------
  const doLock = useCallback(
    async (auto: boolean, reason?: LockReason) => {
      if (lockingRef.current) return;
      lockingRef.current = true;
      setLocking(true);
      if (backupTimerRef.current !== null) {
        window.clearTimeout(backupTimerRef.current);
        backupTimerRef.current = null;
      }
      try {
        const saved = await syncSave();
        if (!saved) {
          pushToast(
            "err",
            "锁定前保存更改失败，已取消锁定。请先解决保存问题（例如磁盘空间不足）后重试。",
          );
          lockingRef.current = false;
          setLocking(false);
          return;
        }
        await api.lockVault();
      } catch (e) {
        if (!auto) pushToast("err", `锁定失败：${errText(e)}`);
        lockingRef.current = false;
        setLocking(false);
        return;
      }
      pushToast("info", LOCK_TOAST[reason ?? (auto ? "idle" : "user")]);
      onLocked(auto);
    },
    [syncSave, pushToast, onLocked],
  );
  doLockRef.current = (auto: boolean, reason?: LockReason) => {
    void doLock(auto, reason);
  };

  // -------------------------------------------------------------------------
  // Lifecycle: timers, idle auto-lock, focus/interval catch-up, shortcuts
  // -------------------------------------------------------------------------
  useEffect(() => {
    aliveRef.current = true;
    return () => {
      aliveRef.current = false;
      if (saveTimerRef.current !== null) window.clearTimeout(saveTimerRef.current);
      if (backupTimerRef.current !== null) window.clearTimeout(backupTimerRef.current);
    };
  }, []);

  // Android shell asks the vault to lock after the app has been in background.
  useEffect(() => {
    if (!isAndroidRuntime) return;
    const onForce = () => doLockRef.current(true);
    window.addEventListener("vaultbox-force-lock", onForce);
    window.__vaultboxForceLock = () => window.dispatchEvent(new Event("vaultbox-force-lock"));
    return () => {
      window.removeEventListener("vaultbox-force-lock", onForce);
      delete window.__vaultboxForceLock;
    };
  }, []);

  // Unlock catch-up: if a backup is due (never backed up, interval passed, or a
  // target was queued while offline), back up right away.
  useEffect(() => {
    void attemptAutoBackup("catch-up");
    const onFocus = () => void attemptAutoBackup("focus");
    const onInterval = () => void attemptAutoBackup("interval");
    const onVisible = () => {
      if (document.visibilityState === "visible") void attemptAutoBackup("focus");
    };
    window.addEventListener("focus", onFocus);
    document.addEventListener("visibilitychange", onVisible);
    window.addEventListener("online", onFocus); // harmless: no network is ever used
    const timer = window.setInterval(onInterval, BACKUP_CHECK_INTERVAL);
    return () => {
      window.removeEventListener("focus", onFocus);
      document.removeEventListener("visibilitychange", onVisible);
      window.removeEventListener("online", onFocus);
      window.clearInterval(timer);
    };
  }, [attemptAutoBackup]);

  // Backup settings / target list changes trigger a catch-up check.
  const autoKey = `${data.settings.autoBackup}|${data.settings.backupOnChange}|${data.settings.backupIntervalHours}|${data.settings.backupRetention}|${data.settings.backupTargets
    .map((t) => `${t.id}:${t.enabled ? 1 : 0}`)
    .join(",")}`;
  const autoKeyRef = useRef(autoKey);
  useEffect(() => {
    if (autoKeyRef.current === autoKey) return;
    autoKeyRef.current = autoKey;
    void attemptAutoBackup("settings");
  }, [autoKey, attemptAutoBackup]);

  // Idle auto-lock (only while the window is focused and visible; while it is
  // in the background the `backgroundUnlockMinutes` timer below takes over).
  useEffect(() => {
    const bump = () => {
      lastActivityRef.current = Date.now();
    };
    const events = ["mousemove", "mousedown", "keydown", "wheel", "touchstart", "focus"] as const;
    for (const ev of events) window.addEventListener(ev, bump, { passive: true });
    const timer = window.setInterval(() => {
      if (document.visibilityState !== "visible" || !document.hasFocus()) return;
      const minutes = dataRef.current.settings.autoLockMinutes;
      if (minutes > 0 && Date.now() - lastActivityRef.current >= minutes * 60_000) {
        lastActivityRef.current = Date.now();
        doLockRef.current(true, "idle");
      }
    }, IDLE_CHECK_INTERVAL);
    return () => {
      for (const ev of events) window.removeEventListener(ev, bump);
      window.clearInterval(timer);
    };
  }, []);

  // Background unlock window: after the window loses focus (switching to the
  // browser, minimizing to tray, locking the screen) the session stays unlocked
  // for `backgroundUnlockMinutes` so the extension can still fill credentials,
  // then locks automatically and drops the key from memory.
  useEffect(() => {
    let backgroundSince: number | null = null;
    let shellHidden = false;
    const isBackground = () =>
      shellHidden || document.visibilityState !== "visible" || !document.hasFocus();
    const markBackground = () => {
      if (backgroundSince === null) backgroundSince = Date.now();
    };
    const onBlur = () => markBackground();
    const onFocus = () => {
      if (!isBackground()) backgroundSince = null;
    };
    const onVis = () => {
      if (isBackground()) markBackground();
      else backgroundSince = null;
    };
    window.addEventListener("blur", onBlur);
    window.addEventListener("focus", onFocus);
    document.addEventListener("visibilitychange", onVis);
    // The desktop shell hides the window to the tray without necessarily
    // firing DOM focus events, so it tells us explicitly when it is hidden or
    // shown again.
    let disposed = false;
    const unlisteners: Array<() => void> = [];
    if (isTauriRuntime) {
      void (async () => {
        try {
          const offHidden = await listen("vaultbox-window-hidden", () => {
            shellHidden = true;
            markBackground();
          });
          if (disposed) {
            offHidden();
            return;
          }
          unlisteners.push(offHidden);
          const offShown = await listen("vaultbox-window-shown", () => {
            shellHidden = false;
            if (!isBackground()) backgroundSince = null;
          });
          if (disposed) {
            offShown();
            return;
          }
          unlisteners.push(offShown);
        } catch {
          /* shell events unavailable */
        }
      })();
    }
    const timer = window.setInterval(() => {
      if (!isBackground()) {
        backgroundSince = null;
        return;
      }
      if (backgroundSince === null) {
        backgroundSince = Date.now();
        return;
      }
      const minutes = dataRef.current.settings.backgroundUnlockMinutes;
      if (minutes > 0 && Date.now() - backgroundSince >= minutes * 60_000) {
        backgroundSince = null;
        doLockRef.current(true, "background");
      }
    }, 5000);
    return () => {
      disposed = true;
      for (const off of unlisteners) off();
      window.removeEventListener("blur", onBlur);
      window.removeEventListener("focus", onFocus);
      document.removeEventListener("visibilitychange", onVis);
      window.clearInterval(timer);
    };
  }, []);

  // Desktop shell requests (tray menu / Windows screen lock). The Rust side
  // asks the UI to lock first so pending edits get flushed; if nothing answers
  // it clears the session itself and emits `vaultbox-session-locked`.
  useEffect(() => {
    if (!isTauriRuntime) return;
    let disposed = false;
    const unlisteners: Array<() => void> = [];
    void (async () => {
      try {
        const offRequest = await listen<{ reason?: string }>("vaultbox-request-lock", (e) => {
          const reason: LockReason = e.payload?.reason === "screen-lock" ? "screen" : "tray";
          doLockRef.current(true, reason);
        });
        if (disposed) {
          offRequest();
          return;
        }
        unlisteners.push(offRequest);
        const offLocked = await listen("vaultbox-session-locked", () => {
          pushToast("info", "保险库已自动锁定");
          onLocked(true);
        });
        if (disposed) {
          offLocked();
          return;
        }
        unlisteners.push(offLocked);
        const offExit = await listen("vaultbox-request-exit", () => {
          void (async () => {
            try {
              await syncSaveRef.current();
            } finally {
              void api.exitApp().catch(() => undefined);
            }
          })();
        });
        if (disposed) {
          offExit();
          return;
        }
        unlisteners.push(offExit);
        const offDesktop = await listen<DesktopAutofillResult>("vaultbox-desktop-autofill", (e) => {
          const r = e.payload;
          if (!r) return;
          if (r.ok) {
            pushToast("ok", r.message || "已填充当前桌面程序");
          } else if (r.code === "set_failed" || r.code === "error" || r.code === "uia_unavailable") {
            pushToast("err", r.message || "桌面软件自动填充失败");
          } else {
            pushToast("info", r.message || "桌面软件自动填充未完成");
          }
        });
        if (disposed) {
          offDesktop();
          return;
        }
        unlisteners.push(offDesktop);
      } catch {
        /* event bridge unavailable: nothing to do */
      }
    })();
    return () => {
      disposed = true;
      for (const off of unlisteners) off();
    };
  }, [pushToast, onLocked]);

  // Tell the desktop shell whether closing the window should hide it to the
  // tray (default) or really exit, and whether the desktop-fill hotkey is on.
  useEffect(() => {
    void api
      .shellSetPrefs({
        closeToTray: data.settings.closeToTray,
        desktopAutofillEnabled: data.settings.desktopAutofillEnabled,
        desktopHotkey: data.settings.desktopHotkey,
      })
      .catch(() => undefined);
  }, [data.settings.closeToTray, data.settings.desktopAutofillEnabled, data.settings.desktopHotkey]);

  // Browser-extension bridge: absorb password updates applied by the backend
  // while this window was in the background and surface notices. Works with
  // either a visible window or one hidden in the tray.
  useEffect(() => {
    if (!isTauriRuntime) return;
    let alive = true;
    let timer: number | null = null;
    const tick = async () => {
      try {
        const res = await api.autofillPoll(autofillRevRef.current);
        if (!alive) return;
        autofillRevRef.current = res.revision;
        for (const ev of res.events ?? []) {
          const t = autofillToast(ev);
          pushToast(t.kind, t.text);
        }
        if (res.data) {
          const incoming = normalizeVaultData(res.data);
          const { merged, stats } = mergeBackupData(dataRef.current, incoming);
          if (stats.addedItems > 0 || stats.updatedItems > 0) {
            // The bridge already persisted this snapshot to disk, so only
            // refresh the live copy here. Writing it back would mark the vault
            // dirty and race with newer bridge-side edits (lost update).
            const next = normalizeVaultData(merged);
            dataRef.current = next;
            setData(next);
            onDataChange(next);
          }
        }
      } catch {
        /* backend busy or locked: retry on the next tick */
      } finally {
        if (alive) timer = window.setTimeout(() => void tick(), AUTOFILL_POLL_INTERVAL);
      }
    };
    timer = window.setTimeout(() => void tick(), 300);
    return () => {
      alive = false;
      if (timer !== null) window.clearTimeout(timer);
    };
  }, [pushToast, onDataChange]);

  // Warn if the window is closed with unsaved edits.
  useEffect(() => {
    const onBeforeUnload = (e: BeforeUnloadEvent) => {
      // Prompt while a change is queued OR a save is still in flight: the local
      // save needs a moment to finish, and leaving mid-request could lose it.
      if (dirtyRef.current || saveInFlightRef.current > 0) {
        if (dirtyRef.current) void syncSave();
        e.preventDefault();
        e.returnValue = "";
      }
    };
    window.addEventListener("beforeunload", onBeforeUnload);
    return () => window.removeEventListener("beforeunload", onBeforeUnload);
  }, [syncSave]);

  // -------------------------------------------------------------------------
  // Derived data
  // -------------------------------------------------------------------------
  const s = data.settings;
  const activeItems = useMemo(() => data.items.filter((it) => !it.deletedAt), [data.items]);
  const trashItems = useMemo(() => data.items.filter((it) => !!it.deletedAt), [data.items]);
  const favoriteCount = useMemo(() => activeItems.filter((it) => it.favorite).length, [activeItems]);
  const audit = useMemo(() => auditVault(data), [data]);
  const auditFlags = useMemo(() => {
    const weak = new Set<string>();
    const reused = new Set<string>();
    const old = new Set<string>();
    const expired = new Set<string>();
    for (const w of audit.weak) weak.add(w.item.id);
    for (const g of audit.reused) for (const it of g.items) reused.add(it.id);
    for (const o of audit.old) old.add(o.item.id);
    for (const e of audit.expired) expired.add(e.item.id);
    return { weak, reused, old, expired };
  }, [audit]);

  const sortedCategories = useMemo(
    () => [...data.categories].sort((a, b) => (a.order ?? 0) - (b.order ?? 0)),
    [data.categories],
  );
  const categoryCounts = useMemo(() => {
    const m = new Map<string, number>();
    for (const it of activeItems) m.set(it.categoryId, (m.get(it.categoryId) ?? 0) + 1);
    return m;
  }, [activeItems]);
  const tagCounts = useMemo(() => {
    const m = new Map<string, number>();
    for (const it of activeItems) for (const t of it.tags) m.set(t, (m.get(t) ?? 0) + 1);
    return m;
  }, [activeItems]);
  const allTagNames = useMemo(() => {
    const names = new Set<string>([...data.tags.map((t) => t.name), ...tagCounts.keys()]);
    return Array.from(names).sort((a, b) => (tagCounts.get(b) ?? 0) - (tagCounts.get(a) ?? 0) || a.localeCompare(b, "zh-Hans-CN"));
  }, [data.tags, tagCounts]);

  const haystacks = useMemo(() => {
    const m = new Map<string, string>();
    for (const it of data.items) m.set(it.id, buildHaystack(it));
    return m;
  }, [data.items]);

  const visibleItems = useMemo(() => {
    if (view.kind === "security") return [] as Item[];
    let list: Item[];
    switch (view.kind) {
      case "all":
        list = activeItems;
        break;
      case "favorites":
        list = activeItems.filter((i) => i.favorite);
        break;
      case "category":
        list = activeItems.filter((i) => i.categoryId === view.id);
        break;
      case "tag":
        list = activeItems.filter((i) => i.tags.includes(view.name));
        break;
      case "trash":
        list = trashItems;
        break;
    }
    const q = query.trim();
    if (q) list = list.filter((i) => matchesQuery(haystacks.get(i.id) ?? "", q));
    const sorted = [...list];
    if (view.kind === "trash") {
      sorted.sort((a, b) => (b.deletedAt ?? "").localeCompare(a.deletedAt ?? ""));
      return sorted;
    }
    if (sort === "title") sorted.sort((a, b) => a.title.localeCompare(b.title, "zh-Hans-CN"));
    else if (sort === "created") sorted.sort((a, b) => b.createdAt.localeCompare(a.createdAt));
    else sorted.sort((a, b) => b.updatedAt.localeCompare(a.updatedAt));
    return sorted;
  }, [view, activeItems, trashItems, query, sort, haystacks]);

  const backupWarn = isAndroidRuntime ? null : backupWarning(data, dataDir);
  const enabledBackupTargets = enabledTargets(s);

  // -------------------------------------------------------------------------
  // UI actions
  // -------------------------------------------------------------------------
  const selectView = useCallback((v: MainView) => {
    setView(v);
    setQuery("");
    setNavOpen(false);
  }, []);

  const openSettings = useCallback((tab: SettingsTab) => {
    setSettingsTab(tab);
    setSettingsOpen(true);
    setNavOpen(false);
  }, []);

  const openNew = useCallback(() => {
    setNavOpen(false);
    const d = dataRef.current;
    const catId = view.kind === "category" ? view.id : d.categories[0]?.id ?? "";
    const it = emptyItem(d, catId);
    if (view.kind === "tag") it.tags = [view.name];
    setEditor({ item: it, isNew: true });
  }, [view]);

  const openEdit = useCallback((item: Item) => {
    setEditor({ item, isNew: false });
  }, []);

  const copy = useCallback(
    async (text: string, label = "内容") => {
      const value = text ?? "";
      if (!value) {
        pushToast("info", `没有可复制的${label}`);
        return;
      }
      const secs = dataRef.current.settings.clipboardClearSeconds;
      try {
        await api.copySecret(value, secs);
        pushToast(
          "ok",
          secs > 0 ? `已复制${label}，${secs} 秒后自动清除剪贴板` : `已复制${label}（未开启自动清除）`,
        );
        return;
      } catch (e) {
        // Fallback for environments where the native clipboard helper fails.
        try {
          await navigator.clipboard.writeText(value);
          pushToast("ok", `已复制${label}`);
        } catch {
          pushToast("err", `复制失败：${errText(e)}`);
        }
      }
    },
    [pushToast],
  );

  const toggleFavorite = useCallback(
    (item: Item) => {
      const now = nowIso();
      commit((d) => ({
        ...d,
        items: d.items.map((x) =>
          x.id === item.id ? { ...x, favorite: !x.favorite, updatedAt: now } : x,
        ),
      }));
    },
    [commit],
  );

  const handleSaveItem = useCallback(
    (item: Item) => {
      const isNew = editor?.isNew ?? false;
      commit((d) => {
        const prev = d.items.find((x) => x.id === item.id);
        const now = nowIso();
        let finalItem: Item;
        if (prev) {
          if (item.password !== prev.password) {
            // Keep the retired password in history whenever the password changes.
            finalItem = {
              ...item,
              passwordHistory: pushPasswordHistory(prev.passwordHistory, prev.password, now),
              passwordUpdatedAt: now,
              updatedAt: now,
            };
          } else {
            finalItem = { ...item, passwordHistory: passwordHistoryOf(prev) };
          }
        } else {
          finalItem = { ...item, passwordHistory: passwordHistoryOf(item) };
        }
        return {
          ...d,
          items: prev
            ? d.items.map((x) => (x.id === item.id ? finalItem : x))
            : [...d.items, finalItem],
          tags: ensureTags(d.tags, item.tags),
        };
      });
      setEditor(null);
      pushToast("ok", isNew ? `已添加「${item.title}」` : `已保存「${item.title}」`);
      if (isNew) {
        // Keep the newly created item visible in the current view.
        if (view.kind === "favorites" && !item.favorite) setView({ kind: "all" });
        else if (view.kind === "security" || view.kind === "trash") setView({ kind: "all" });
        else if (view.kind === "category" && view.id !== item.categoryId)
          setView({ kind: "category", id: item.categoryId });
        else if (view.kind === "tag" && !item.tags.includes(view.name)) setView({ kind: "all" });
        if (query.trim() && !matchesQuery(haystacks.get(item.id) ?? buildHaystack(item), query)) {
          setQuery("");
        }
      }
    },
    [editor, commit, pushToast, view, query, haystacks],
  );

  const confirmMoveToTrash = useCallback(
    (item: Item) => {
      setConfirmState({
        title: "移到回收站",
        confirmLabel: "移到回收站",
        danger: true,
        message: (
          <>
            将「{item.title || "（未命名）"}」移到回收站？
            <br />
            它不会出现在账号列表和安全检测中，可以随时在回收站中还原，或彻底删除。
          </>
        ),
        onConfirm: () => {
          const now = nowIso();
          commit((d) => ({
            ...d,
            items: d.items.map((x) =>
              x.id === item.id ? { ...x, deletedAt: now, updatedAt: now } : x,
            ),
          }));
          setEditor(null);
          pushToast("ok", `已将「${item.title || "未命名"}」移到回收站`);
        },
      });
    },
    [commit, pushToast],
  );

  const restoreFromTrash = useCallback(
    (item: Item) => {
      const now = nowIso();
      commit((d) => ({
        ...d,
        items: d.items.map((x) =>
          x.id === item.id ? { ...x, deletedAt: null, updatedAt: now } : x,
        ),
      }));
      pushToast("ok", `已还原「${item.title || "未命名"}」`);
    },
    [commit, pushToast],
  );

  const confirmPurge = useCallback(
    (item: Item) => {
      setConfirmState({
        title: "彻底删除账号",
        confirmLabel: "彻底删除",
        danger: true,
        message: (
          <>
            确定要<b>彻底删除</b>「{item.title || "（未命名）"}」吗？
            <br />
            此操作不可撤销，账号及其自定义字段将从保险库中永久移除（已有备份不受影响）。
          </>
        ),
        onConfirm: () => {
          commit((d) => ({ ...d, items: d.items.filter((x) => x.id !== item.id) }));
          pushToast("ok", `已彻底删除「${item.title || "未命名"}」`);
        },
      });
    },
    [commit, pushToast],
  );

  const confirmEmptyTrash = useCallback(() => {
    const count = trashItems.length;
    setConfirmState({
      title: "清空回收站",
      confirmLabel: `彻底删除 ${count} 个账号`,
      danger: true,
      message: (
        <>
          确定要清空回收站吗？其中 <b>{count}</b> 个账号将被永久删除，此操作不可撤销（已有备份不受影响）。
        </>
      ),
      onConfirm: () => {
        commit((d) => ({ ...d, items: d.items.filter((x) => !x.deletedAt) }));
        pushToast("ok", `回收站已清空（${count} 个账号被永久删除）`);
      },
    });
  }, [trashItems.length, commit, pushToast]);

  const handleSaveClick = useCallback(() => {
    if (saveState === "saved" || saveState === "saving") return;
    void syncSave().then((ok) => {
      if (ok) pushToast("ok", "已保存到本机保险库");
      else pushToast("err", "保存失败，请稍后重试");
    });
  }, [saveState, syncSave, pushToast]);

  const selectTrash = useCallback(() => selectView({ kind: "trash" }), [selectView]);

  // Keyboard shortcuts.
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      const mod = e.ctrlKey || e.metaKey;
      if (!mod) return;
      const key = e.key.toLowerCase();
      if (key === "s") {
        e.preventDefault();
        void syncSave().then((ok) => {
          if (ok) pushToast("ok", "已保存到本机保险库");
          else pushToast("err", "保存失败，请稍后重试");
        });
      } else if (key === "n" && !e.shiftKey && !editor && !settingsOpen && !confirmState) {
        e.preventDefault();
        openNew();
      } else if (key === "f" && !e.shiftKey && !editor) {
        if (view.kind === "security") return;
        e.preventDefault();
        searchRef.current?.focus();
        searchRef.current?.select();
      } else if (key === "l" && e.shiftKey) {
        e.preventDefault();
        doLockRef.current(false);
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [syncSave, pushToast, editor, settingsOpen, confirmState, openNew, view.kind]);

  // -------------------------------------------------------------------------
  // Settings context
  // -------------------------------------------------------------------------
  const settingsCtx: SettingsCtx = {
    data,
    commit,
    flushSave,
    withSavesPaused,
    markBackedUp,
    notifyViaChanged: setVia,
    dataDir,
    vaultPath,
    via,
    pushToast,
    copy: (text, label) => {
      void copy(text, label);
    },
    confirm: setConfirmState,
    onRestoreOverwrite: applyRestored,
    onMerge: mergeIncoming,
    onLanSyncData: applyLanSync,
    goto: setSettingsTab,
  };

  // -------------------------------------------------------------------------
  // Header + list rendering helpers
  // -------------------------------------------------------------------------
  const saveLabel =
    saveState === "saved"
      ? lastSavedAt
        ? `已保存 ${clockOf(lastSavedAt)}`
        : "已保存"
      : saveState === "dirty"
        ? "有未保存更改"
        : saveState === "saving"
          ? "正在保存…"
          : "保存失败，点击重试";

  const q = query.trim();
  let headTitle: ReactNode = "全部账号";
  let headSub: ReactNode = "";
  let headActions: ReactNode = null;
  let emptyState: ReactNode = null;

  const newButton = (label = "新建账号") => (
    <button type="button" className="btn primary" onClick={openNew}>
      <Plus size={16} />
      {label}
    </button>
  );

  if (view.kind === "all") {
    headTitle = "全部账号";
    headSub = (
      <>
        共 {activeItems.length} 个账号 · 收藏 {favoriteCount} 个
        {q ? ` · 搜索匹配 ${visibleItems.length} 个` : ""}
        {audit.issueCount > 0 ? ` · 安全中心待处理 ${audit.issueCount} 个` : ""}
      </>
    );
    if (activeItems.length === 0 && !q) {
      emptyState = (
        <EmptyState
          icon={<Shield size={27} />}
          title="保险库还是空的"
          text={
            isAndroidRuntime
              ? "点击「新建账号」添加第一个账号；也可以在「设置 → 手机同步」中与电脑版合并数据，或到「设置 → 分类与模板」调整游戏账号等分类的字段模板。"
              : "点击「新建账号」添加第一个账号；也可以到「设置 → 导入导出」从 CSV 批量导入，或到「设置 → 分类与模板」调整游戏账号等分类的字段模板。"
          }
          action={newButton("新建第一个账号")}
        />
      );
    } else if (visibleItems.length === 0) {
      emptyState = (
        <EmptyState
          icon={<Search size={26} />}
          title="没有找到匹配的账号"
          text="换个关键词试试。支持按标题、用户名、网址、备注、标签、自定义文本字段搜索，也支持拼音全拼和首字母（例如 zhifubao、zfb）。"
          action={
            <button type="button" className="btn" onClick={() => setQuery("")}>
              清除搜索
            </button>
          }
        />
      );
    }
  } else if (view.kind === "favorites") {
    headTitle = (
      <>
        <Star size={20} color="var(--warning)" fill="currentColor" />
        收藏夹
        <span className="count">{favoriteCount}</span>
      </>
    );
    headSub = q
      ? `收藏中搜索匹配 ${visibleItems.length} 个`
      : "标记了星标的常用账号会集中显示在这里。";
    if (visibleItems.length === 0) {
      emptyState = q ? (
        <EmptyState
          icon={<Search size={26} />}
          title="收藏夹中没有匹配的账号"
          text="换个关键词，或清除搜索查看全部收藏。"
          action={
            <button type="button" className="btn" onClick={() => setQuery("")}>
              清除搜索
            </button>
          }
        />
      ) : (
        <EmptyState
          icon={<Star size={27} />}
          title="还没有收藏的账号"
          text="在账号列表右侧点击星标，或在编辑账号时勾选「收藏」，常用的账号就会出现在这里。"
          action={
            <button type="button" className="btn" onClick={() => selectView({ kind: "all" })}>
              查看全部账号
            </button>
          }
        />
      );
    }
  } else if (view.kind === "category") {
    const cat = categoryOf(data, view.id);
    const tpl = cat ? templateOf(data, cat.templateId) : undefined;
    headTitle = (
      <>
        <span>{cat?.icon ?? "📁"}</span>
        {cat?.name ?? "未知分类"}
        <span className="count">{categoryCounts.get(view.id) ?? 0}</span>
      </>
    );
    headSub = q
      ? `分类内搜索匹配 ${visibleItems.length} 个`
      : tpl
        ? `字段模板：${tpl.name}（${tpl.fields.length} 个字段${tpl.fields.length ? `：${tpl.fields
            .slice(0, 6)
            .map((f) => f.label)
            .join("、")}${tpl.fields.length > 6 ? "…" : ""}` : ""}）`
        : "该分类没有字段模板。";
    if (visibleItems.length === 0) {
      emptyState = q ? (
        <EmptyState
          icon={<Search size={26} />}
          title="此分类中没有匹配的账号"
          text="换个关键词，或清除搜索查看此分类的全部账号。"
          action={
            <button type="button" className="btn" onClick={() => setQuery("")}>
              清除搜索
            </button>
          }
        />
      ) : (
        <EmptyState
          icon={<span style={{ fontSize: 28 }}>{cat?.icon ?? "📁"}</span>}
          title={`「${cat?.name ?? "该分类"}」还没有账号`}
          text="新建账号时会自动带出该分类的模板字段（例如游戏账号的区服、绑定手机、二级密码、会员到期日等）。"
          action={newButton(`在「${cat?.name ?? "此分类"}」新建账号`)}
        />
      );
    }
  } else if (view.kind === "tag") {
    headTitle = (
      <>
        <span style={{ color: tagColor(view.name, data.tags) }}>#</span>
        {view.name}
        <span className="count">{tagCounts.get(view.name) ?? 0}</span>
      </>
    );
    headSub = q ? `标签内搜索匹配 ${visibleItems.length} 个` : "带有此标签的全部账号。";
    if (visibleItems.length === 0) {
      emptyState = (
        <EmptyState
          icon={<Search size={26} />}
          title={`没有带「${view.name}」标签的账号`}
          text="可以在编辑账号时为它添加标签，或换一个标签查看。"
          action={
            <button type="button" className="btn" onClick={() => selectView({ kind: "all" })}>
              查看全部账号
            </button>
          }
        />
      );
    }
  } else if (view.kind === "trash") {
    headTitle = (
      <>
        <Trash2 size={20} />
        回收站
        <span className="count">{trashItems.length}</span>
      </>
    );
    headSub = "回收站中的账号不会出现在其他列表和安全检测中；可随时还原或彻底删除。";
    headActions = trashItems.length > 0 ? (
      <button type="button" className="btn sm danger" onClick={confirmEmptyTrash}>
        <Trash2 size={14} />
        清空回收站
      </button>
    ) : null;
    if (visibleItems.length === 0) {
      emptyState = q ? (
        <EmptyState
          icon={<Search size={26} />}
          title="回收站中没有匹配的账号"
          text="换个关键词，或清除搜索。"
          action={
            <button type="button" className="btn" onClick={() => setQuery("")}>
              清除搜索
            </button>
          }
        />
      ) : (
        <EmptyState
          icon={<Trash2 size={27} />}
          title="回收站是空的"
          text="在编辑账号时点击「移到回收站」，删除的账号会先来到这里，确认不再需要后再彻底删除。"
        />
      );
    }
  }

  // -------------------------------------------------------------------------
  // Render helpers
  // -------------------------------------------------------------------------
  const renderRow = (it: Item) => {
    const cat = categoryOf(data, it.categoryId);
    const host = hostOf(it.url);
    const weak = auditFlags.weak.has(it.id);
    const reused = auditFlags.reused.has(it.id);
    const old = auditFlags.old.has(it.id);
    const expired = auditFlags.expired.has(it.id);
    const extraTags = it.tags.length > 2 ? it.tags.length - 2 : 0;
    return (
      <div
        key={it.id}
        className="item-row"
        role="button"
        tabIndex={0}
        onClick={() => openEdit(it)}
        onKeyDown={(e) => {
          if (e.target !== e.currentTarget) return;
          if (e.key === "Enter" || e.key === " ") {
            e.preventDefault();
            openEdit(it);
          }
        }}
      >
        <div
          className="item-avatar"
          style={
            cat
              ? { background: `${cat.color}1f`, borderColor: `${cat.color}44` }
              : undefined
          }
          title={cat ? cat.name : undefined}
        >
          <span className="av-emoji">{cat?.icon ?? "🔐"}</span>
          <span className="av-mono">{(it.title.trim()[0] ?? "·").toUpperCase()}</span>
        </div>
        <div className="item-main">
          <div className="item-title-line">
            {it.favorite ? (
              <span className="item-star" title="已收藏">
                <Star size={13} fill="currentColor" />
              </span>
            ) : null}
            <span className="item-title">{it.title || "（未命名）"}</span>
          </div>
          <div className="item-sub">
            {it.username ? (
              <span className="username" title={it.username}>
                {it.username}
              </span>
            ) : (
              <span className="muted">（无用户名）</span>
            )}
            {host ? (
              <>
                <span className="sep">·</span>
                <span className="username" title={it.url}>
                  {host}
                </span>
              </>
            ) : null}
          </div>
        </div>
        <div className="item-meta">
          {expired ? <span className="chip danger">已过期</span> : null}
          {weak ? <span className="chip danger">弱密码</span> : null}
          {reused ? <span className="chip warn">重复密码</span> : null}
          {old ? <span className="chip warn">{OLD_PASSWORD_DAYS}+ 天未换</span> : null}
          {it.tags.slice(0, 2).map((t) => (
            <span
              key={t}
              className="chip tag"
              style={{ color: tagColor(t, data.tags) }}
              title={`标签：${t}`}
            >
              #{t}
            </span>
          ))}
          {extraTags > 0 ? (
            <span className="chip tag muted" title={it.tags.slice(2).join("、")}>
              +{extraTags}
            </span>
          ) : null}
          {cat ? (
            <span
              className="chip cat"
              style={{ color: cat.color, borderColor: `${cat.color}55` }}
              title={`分类：${cat.name}`}
            >
              {cat.name}
            </span>
          ) : null}
        </div>
        <div className="item-actions" onClick={(e) => e.stopPropagation()}>
          <button
            type="button"
            className={cls("icon-btn", it.favorite && "star-on")}
            title={it.favorite ? "取消收藏" : "收藏"}
            onClick={() => toggleFavorite(it)}
          >
            <Star size={16} fill={it.favorite ? "currentColor" : "none"} />
          </button>
          <button
            type="button"
            className="icon-btn accent"
            title="复制用户名"
            disabled={!it.username}
            onClick={() => void copy(it.username, "用户名")}
          >
            <Copy size={15} />
          </button>
          <button
            type="button"
            className="icon-btn accent"
            title="复制密码"
            disabled={!it.password}
            onClick={() => void copy(it.password, "密码")}
          >
            <KeyRound size={15} />
          </button>
          <button
            type="button"
            className="icon-btn"
            title="编辑"
            onClick={() => openEdit(it)}
          >
            <Pencil size={15} />
          </button>
        </div>
      </div>
    );
  };

  const renderTrashRow = (it: Item) => {
    const cat = categoryOf(data, it.categoryId);
    return (
      <div className="item-row" key={it.id} style={{ cursor: "default" }}>
        <div
          className="item-avatar"
          style={cat ? { background: `${cat.color}1f`, borderColor: `${cat.color}44`, opacity: 0.75 } : { opacity: 0.75 }}
        >
          <span className="av-emoji">{cat?.icon ?? "🔐"}</span>
          <span className="av-mono">{(it.title.trim()[0] ?? "·").toUpperCase()}</span>
        </div>
        <div className="item-main">
          <div className="item-title-line">
            <span className="item-title">{it.title || "（未命名）"}</span>
          </div>
          <div className="item-sub">
            {it.username ? <span className="username">{it.username}</span> : null}
            {it.username ? <span className="sep">·</span> : null}
            <span>删除于 {formatDateTime(it.deletedAt)}</span>
          </div>
        </div>
        <div className="item-meta">
          {cat ? (
            <span className="chip cat" style={{ color: cat.color, borderColor: `${cat.color}55` }}>
              {cat.name}
            </span>
          ) : null}
        </div>
        <div className="item-actions" style={{ opacity: 1 }}>
          <button
            type="button"
            className="btn sm"
            title="还原到账号列表"
            onClick={() => restoreFromTrash(it)}
          >
            <RotateCcw size={13} />
            还原
          </button>
          <button
            type="button"
            className="btn sm danger"
            title="永久删除，不可撤销"
            onClick={() => confirmPurge(it)}
          >
            <Trash2 size={13} />
            彻底删除
          </button>
        </div>
      </div>
    );
  };

  const showTopbarSearch = view.kind !== "security";
  const showSort = view.kind !== "security" && view.kind !== "trash";

  return (
    <>
      <div className="app-shell">
        {/* ------------------------------------------------------------ Sidebar */}
        <aside className={cls("sidebar", navOpen && "open")}>
          <div className="side-brand">
            <BrandMark />
            <div className="grow">
              <div className="name">VaultBox</div>
              <div className="vault" title={data.vaultName}>
                {data.vaultName}
              </div>
            </div>
          </div>

          <div className="side-scroll">
            <button
              type="button"
              className={cls("nav-item", view.kind === "all" && "active")}
              onClick={() => selectView({ kind: "all" })}
            >
              <span className="nav-emoji" style={{ display: "inline-flex", justifyContent: "center" }}>
                <Shield size={16} />
              </span>
              <span className="nav-text">全部账号</span>
              <span className="nav-count">{activeItems.length}</span>
            </button>
            <button
              type="button"
              className={cls("nav-item", view.kind === "favorites" && "active")}
              onClick={() => selectView({ kind: "favorites" })}
            >
              <span className="nav-emoji" style={{ display: "inline-flex", justifyContent: "center" }}>
                <Star size={16} />
              </span>
              <span className="nav-text">收藏夹</span>
              <span className="nav-count">{favoriteCount}</span>
            </button>
            <button
              type="button"
              className={cls("nav-item", view.kind === "security" && "active")}
              onClick={() => selectView({ kind: "security" })}
            >
              <span className="nav-emoji" style={{ display: "inline-flex", justifyContent: "center" }}>
                <ShieldCheck size={16} />
              </span>
              <span className="nav-text">安全中心</span>
              <span
                className="nav-count"
                style={
                  audit.issueCount > 0
                    ? { background: "var(--warning-soft)", color: "var(--warning)" }
                    : undefined
                }
                title={`${audit.issueCount} 个账号有待改善项`}
              >
                {audit.issueCount}
              </span>
            </button>
            <button
              type="button"
              className={cls("nav-item", view.kind === "trash" && "active")}
              onClick={selectTrash}
            >
              <span className="nav-emoji" style={{ display: "inline-flex", justifyContent: "center" }}>
                <Trash2 size={16} />
              </span>
              <span className="nav-text">回收站</span>
              <span className="nav-count">{trashItems.length}</span>
            </button>

            <div className="side-section">
              <div className="side-label">
                <span>分类</span>
                <button
                  type="button"
                  title="管理分类与字段模板"
                  onClick={() => openSettings("templates")}
                >
                  <Plus size={14} />
                </button>
              </div>
              {sortedCategories.map((c) => (
                <button
                  key={c.id}
                  type="button"
                  className={cls(
                    "nav-item",
                    view.kind === "category" && view.id === c.id && "active",
                  )}
                  onClick={() => selectView({ kind: "category", id: c.id })}
                  title={c.name}
                >
                  <span className="nav-emoji">{c.icon || "📁"}</span>
                  <span className="nav-text">{c.name}</span>
                  <span className="nav-count">{categoryCounts.get(c.id) ?? 0}</span>
                </button>
              ))}
            </div>

            <div className="side-section">
              <div className="side-label">
                <span>标签</span>
              </div>
              {allTagNames.length === 0 ? (
                <div className="hint" style={{ padding: "2px 10px 6px" }}>
                  还没有标签。编辑账号时可添加标签（如「游戏」「工作」）。
                </div>
              ) : (
                allTagNames.map((name) => (
                  <button
                    key={name}
                    type="button"
                    className={cls(
                      "nav-item",
                      view.kind === "tag" && view.name === name && "active",
                    )}
                    onClick={() => selectView({ kind: "tag", name })}
                    title={`标签：${name}`}
                  >
                    <span
                      className="dot"
                      style={{ background: tagColor(name, data.tags), margin: "0 6px" }}
                    />
                    <span className="nav-text">{name}</span>
                    <span className="nav-count">{tagCounts.get(name) ?? 0}</span>
                  </button>
                ))
              )}
            </div>
          </div>

          <div className="side-foot">
            {!isAndroidRuntime ? (
              <button
                type="button"
                className={cls("backup-pill", backupWarn && "warn")}
                onClick={() => openSettings("backup")}
                title={backupWarn ?? "备份状态正常"}
              >
                {backupWarn ? (
                  <AlertTriangle size={17} style={{ flexShrink: 0, marginTop: 2 }} />
                ) : (
                  <ShieldCheck size={17} color="var(--ok)" style={{ flexShrink: 0 }} />
                )}
                <span className="grow">
                  <span className="t">{backupWarn ? "备份需要关注" : "备份状态正常"}</span>
                  <span className="s">
                    {s.lastBackupAt
                      ? `上次备份 ${relativeTime(s.lastBackupAt)} · ${enabledBackupTargets.length} 个目标`
                      : enabledBackupTargets.length > 0
                        ? `${enabledBackupTargets.length} 个目标 · 尚未备份`
                        : "尚未配置备份文件夹"}
                  </span>
                </span>
              </button>
            ) : null}
            <div className="side-actions">
              <button
                type="button"
                className="btn"
                onClick={() => openSettings("security")}
                title="设置"
              >
                <Settings size={15} />
                设置
              </button>
              <button
                type="button"
                className="btn"
                onClick={() => void doLock(false)}
                disabled={locking}
                title="锁定保险库 (Ctrl+Shift+L)"
              >
                <LockKeyhole size={15} />
                {locking ? "锁定中…" : "锁定"}
              </button>
            </div>
          </div>
        </aside>
        {navOpen ? (
          <div className="nav-scrim" aria-hidden="true" onClick={() => setNavOpen(false)} />
        ) : null}

        {/* --------------------------------------------------------------- Main */}
        <main className="main">
          <header className="topbar">
            <button
              type="button"
              className="btn icon nav-toggle"
              onClick={() => setNavOpen(true)}
              title="打开导航"
              aria-label="打开导航"
            >
              <Menu size={17} />
            </button>
            {showTopbarSearch ? (
              <div className="search-box">
                <Search size={17} className="search-icon" />
                <input
                  ref={searchRef}
                  className="input"
                  value={query}
                  placeholder={
                    view.kind === "trash"
                      ? "在回收站中搜索标题、用户名、标签或拼音…"
                      : "搜索标题、用户名、网址、标签、备注或拼音（如 zhifubao、zfb）"
                  }
                  spellCheck={false}
                  autoComplete="off"
                  onChange={(e) => setQuery(e.target.value)}
                  onKeyDown={(e) => {
                    if (e.key === "Escape" && query) {
                      e.preventDefault();
                      setQuery("");
                    }
                  }}
                />
                {query ? (
                  <button
                    type="button"
                    className="search-clear"
                    title="清除搜索"
                    onClick={() => {
                      setQuery("");
                      searchRef.current?.focus();
                    }}
                  >
                    <X size={16} />
                  </button>
                ) : null}
              </div>
            ) : null}

            <button
              type="button"
              className={cls("save-state", saveState)}
              onClick={handleSaveClick}
              title={
                saveState === "error"
                  ? `${saveError || "保存失败"}（点击重试）`
                  : "所有更改会自动加密保存到本机；点击可立即保存 (Ctrl+S)"
              }
              style={showTopbarSearch ? undefined : { marginLeft: 0 }}
            >
              {saveState === "saved" ? (
                <CheckCircle2 size={14} />
              ) : saveState === "saving" ? (
                <RefreshCw size={14} className="spin" />
              ) : saveState === "error" ? (
                <XCircle size={14} />
              ) : (
                <Clock size={14} />
              )}
              {saveLabel}
            </button>

            <div className="topbar-spacer" />

            {showSort ? (
              <select
                className="select sort-select"
                value={sort}
                onChange={(e) => setSort(e.target.value as SortKey)}
                title="排序方式"
                aria-label="排序方式"
              >
                <option value="updated">最近修改</option>
                <option value="title">按名称</option>
                <option value="created">最近创建</option>
              </select>
            ) : null}

            <button
              type="button"
              className="btn primary"
              onClick={openNew}
              title="新建账号 (Ctrl+N)"
            >
              <Plus size={16} />
              新建账号
            </button>
            <button
              type="button"
              className="btn icon mobile-only"
              onClick={() => openSettings(backupWarn ? "backup" : "security")}
              title={backupWarn ? "设置（备份需要关注）" : "设置"}
              style={backupWarn ? { borderColor: "var(--warning)", color: "var(--warning)" } : undefined}
            >
              <Settings size={16} />
            </button>
            <button
              type="button"
              className="btn icon mobile-only"
              onClick={() => void doLock(false)}
              disabled={locking}
              title="锁定保险库 (Ctrl+Shift+L)"
            >
              <LockKeyhole size={16} />
            </button>
          </header>

          <div className="content">
            {view.kind === "security" ? (
              <SecurityCenter
                data={data}
                onOpenItem={(id) => {
                  const it = dataRef.current.items.find((x) => x.id === id);
                  if (it) setEditor({ item: it, isNew: false });
                }}
              />
            ) : (
              <>
                <div className="list-head">
                  <div>
                    <h2>{headTitle}</h2>
                    <div className="sub">{headSub}</div>
                  </div>
                  {headActions ? <div className="list-head-actions">{headActions}</div> : null}
                </div>

                {emptyState ? (
                  emptyState
                ) : (
                  <div className="item-list">
                    {view.kind === "trash"
                      ? visibleItems.map(renderTrashRow)
                      : visibleItems.map(renderRow)}
                  </div>
                )}

                {view.kind === "all" && visibleItems.length > 0 ? (
                  <div className="hint" style={{ marginTop: 12 }}>
                    小提示：Ctrl+N 新建账号，Ctrl+F 搜索，Ctrl+S 立即保存；悬停条目可快速复制用户名或密码，复制后剪贴板会
                    {s.clipboardClearSeconds > 0
                      ? `在 ${s.clipboardClearSeconds} 秒后自动清除`
                      : "按设置不自动清除（建议开启自动清除）"}
                    。
                  </div>
                ) : null}
              </>
            )}
          </div>
        </main>
      </div>

      {editor ? (
        <ItemEditor
          key={editor.item.id}
          data={data}
          item={editor.item}
          isNew={editor.isNew}
          onSave={handleSaveItem}
          onDelete={() => confirmMoveToTrash(editor.item)}
          onClose={() => setEditor(null)}
          copy={(text, label) => {
            void copy(text, label);
          }}
        />
      ) : null}

      {settingsOpen ? (
        <SettingsModal
          ctx={settingsCtx}
          tab={settingsTab}
          onTab={setSettingsTab}
          backupNeedsAttention={backupWarn !== null}
          onClose={() => setSettingsOpen(false)}
        />
      ) : null}

      <ConfirmDialog state={confirmState} onClose={() => setConfirmState(null)} />
    </>
  );
}
