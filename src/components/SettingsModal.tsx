import type { ReactNode } from "react";
import {
  Archive,
  FileText,
  LayoutGrid,
  LockKeyhole,
  Settings,
  Smartphone,
  Sparkles,
  Sun,
} from "lucide-react";
import { isAndroidRuntime } from "../api";
import { Modal } from "./ui";
import type { SettingsCtx, SettingsTab } from "./settings/common";
import { AppearanceTab } from "./settings/AppearanceTab";
import { AutofillTab } from "./settings/AutofillTab";
import { BackupTab } from "./settings/BackupTab";
import { DataTab } from "./settings/DataTab";
import { SecurityTab } from "./settings/SecurityTab";
import { SyncTab } from "./settings/SyncTab";
import { TemplatesTab } from "./settings/TemplatesTab";

const ALL_TABS: Array<{ id: SettingsTab; label: string; icon: ReactNode }> = [
  { id: "security", label: "安全", icon: <LockKeyhole size={16} /> },
  { id: "autofill", label: "自动填充", icon: <Sparkles size={16} /> },
  { id: "appearance", label: "外观", icon: <Sun size={16} /> },
  { id: "templates", label: "分类与模板", icon: <LayoutGrid size={16} /> },
  { id: "sync", label: "手机同步", icon: <Smartphone size={16} /> },
  { id: "backup", label: "备份与恢复", icon: <Archive size={16} /> },
  { id: "data", label: "导入导出", icon: <FileText size={16} /> },
];

export function SettingsModal(props: {
  ctx: SettingsCtx;
  tab: SettingsTab;
  onTab: (tab: SettingsTab) => void;
  backupNeedsAttention: boolean;
  onClose: () => void;
}) {
  const { ctx, tab, onTab, backupNeedsAttention, onClose } = props;
  // The Android app keeps its vault in app-private storage and syncs with the
  // PC over LAN, so the desktop-only tabs (browser extension bridge, backup
  // folders, CSV import/export) are hidden there.
  const tabs = isAndroidRuntime
    ? ALL_TABS.filter((t) => t.id !== "backup" && t.id !== "data" && t.id !== "autofill")
    : ALL_TABS;

  return (
    <Modal
      title="设置"
      icon={<Settings size={18} color="var(--accent-strong)" />}
      dialogClass="settings-modal"
      bodyClass="settings-body"
      onClose={onClose}
    >
      <div className="settings-layout">
        <nav className="settings-nav" aria-label="设置分类">
          {tabs.map((t) => (
            <button
              key={t.id}
              type="button"
              className={tab === t.id ? "active" : ""}
              onClick={() => onTab(t.id)}
            >
              {t.icon}
              <span>{t.label}</span>
              {t.id === "backup" && backupNeedsAttention ? (
                <span className="tab-badge" title="备份需要关注">
                  !
                </span>
              ) : null}
            </button>
          ))}
          <div className="grow" />
          <div className="hint" style={{ padding: "8px 10px 2px" }}>
            {isAndroidRuntime
              ? "手机版数据只保存在本机应用私有目录；仅在同一 Wi-Fi 下与你的电脑直连同步。"
              : "VaultBox 完全离线运行，所有设置与数据只保存在本机；局域网同步仅在同一 Wi-Fi 下与你的手机直连。"}
          </div>
        </nav>

        <div className="settings-content">
          {/* All tabs stay mounted so drafts and one-time secrets survive tab switches. */}
          <div style={{ display: tab === "security" ? "flex" : "none", flexDirection: "column", gap: 18, minWidth: 0 }}>
            <SecurityTab ctx={ctx} />
          </div>
          {!isAndroidRuntime ? (
            <div style={{ display: tab === "autofill" ? "flex" : "none", flexDirection: "column", gap: 18, minWidth: 0 }}>
              <AutofillTab ctx={ctx} />
            </div>
          ) : null}
          <div style={{ display: tab === "appearance" ? "flex" : "none", flexDirection: "column", gap: 18, minWidth: 0 }}>
            <AppearanceTab ctx={ctx} />
          </div>
          <div style={{ display: tab === "templates" ? "flex" : "none", flexDirection: "column", gap: 18, minWidth: 0 }}>
            <TemplatesTab ctx={ctx} />
          </div>
          <div style={{ display: tab === "sync" ? "flex" : "none", flexDirection: "column", gap: 18, minWidth: 0 }}>
            <SyncTab ctx={ctx} />
          </div>
          {!isAndroidRuntime ? (
            <>
              <div style={{ display: tab === "backup" ? "flex" : "none", flexDirection: "column", gap: 18, minWidth: 0 }}>
                <BackupTab ctx={ctx} />
              </div>
              <div style={{ display: tab === "data" ? "flex" : "none", flexDirection: "column", gap: 18, minWidth: 0 }}>
                <DataTab ctx={ctx} />
              </div>
            </>
          ) : null}
        </div>
      </div>
    </Modal>
  );
}
