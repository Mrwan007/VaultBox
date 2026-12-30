import type { Settings, UnlockMode, VaultData } from "../../types";
import type { RestoreOutcome } from "../RestoreBackupDialog";
import type { ConfirmState, ToastKind } from "../ui";

export type SettingsTab =
  | "security"
  | "autofill"
  | "appearance"
  | "templates"
  | "backup"
  | "data"
  | "sync";

export interface SettingsCtx {
  data: VaultData;
  /** Update vault data; `content: false` marks bookkeeping changes (e.g. lastBackupAt) that must not trigger on-change backups. */
  commit: (updater: (d: VaultData) => VaultData, opts?: { content?: boolean }) => void;
  /** Persist pending edits to disk right now (required before backup/export, which read vault.vbx). */
  flushSave: () => Promise<boolean>;
  /** Pause scheduled saves, drain any pending save, run `fn`, then resume scheduling. */
  withSavesPaused: <T>(fn: () => Promise<T>) => Promise<T>;
  /** Tell the shell that the current data revision has just been backed up. */
  markBackedUp: (targetId: string) => void;
  /** The backend session's unlock method changed (e.g. after a password change in a recovery session). */
  notifyViaChanged: (via: UnlockMode) => void;
  dataDir: string;
  vaultPath: string;
  via: UnlockMode;
  pushToast: (kind: ToastKind, text: string) => void;
  copy: (text: string, label?: string) => void;
  confirm: (state: ConfirmState) => void;
  onRestoreOverwrite: (outcome: RestoreOutcome) => void;
  onMerge: (merged: VaultData) => Promise<void>;
  /** Merge data received from the paired phone over LAN sync into the local vault. */
  onLanSyncData: (remote: VaultData) => Promise<void>;
  goto: (tab: SettingsTab) => void;
}

export function updateSettings(d: VaultData, patch: Partial<Settings>): VaultData {
  return { ...d, settings: { ...d.settings, ...patch } };
}
