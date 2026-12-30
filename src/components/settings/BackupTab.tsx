import { useCallback, useEffect, useState } from "react";
import {
  AlertTriangle,
  Archive,
  CheckCircle2,
  FolderOpen,
  HardDrive,
  Plus,
  RefreshCw,
  RotateCcw,
  Trash2,
  Upload,
} from "lucide-react";
import { api, errText } from "../../api";
import type { BackupFileInfo, BackupTarget } from "../../types";
import {
  backupWarning,
  enabledTargets,
  fileStamp,
  folderName,
  formatBytes,
  formatDateTime,
  isInsideDir,
  relativeTime,
  uid,
} from "../../utils";
import { RestoreBackupDialog } from "../RestoreBackupDialog";
import { SecretPromptDialog } from "../SecretPromptDialog";
import type { SettingsCtx } from "./common";
import { updateSettings } from "./common";

type Hist = BackupFileInfo[] | "loading";

const normPath = (p: string) => p.trim().replace(/[\\/]+/g, "\\").replace(/\\+$/, "").toLowerCase();

export function BackupTab({ ctx }: { ctx: SettingsCtx }) {
  const {
    data,
    commit,
    flushSave,
    withSavesPaused,
    markBackedUp,
    dataDir,
    pushToast,
    confirm,
    onRestoreOverwrite,
    onMerge,
  } = ctx;
  const s = data.settings;
  const targets = s.backupTargets;
  const enabled = enabledTargets(s);

  const [hist, setHist] = useState<Record<string, Hist>>({});
  const [busyKey, setBusyKey] = useState<string | null>(null);
  const [manualOpen, setManualOpen] = useState(false);
  const [manualPath, setManualPath] = useState("");
  const [verifyFile, setVerifyFile] = useState<BackupFileInfo | null>(null);
  const [restoreFile, setRestoreFile] = useState<string | null>(null);

  const loadHistory = useCallback(async (p: string) => {
    setHist((h) => ({ ...h, [p]: "loading" }));
    try {
      const list = await api.listBackups(p);
      setHist((h) => ({ ...h, [p]: list }));
    } catch {
      setHist((h) => ({ ...h, [p]: [] }));
    }
  }, []);

  const pathsKey = targets.map((t) => t.path).join("\n");
  useEffect(() => {
    for (const t of data.settings.backupTargets) void loadHistory(t.path);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [pathsKey]);

  const addTarget = (raw: string) => {
    const p = raw.trim().replace(/^"|"$/g, "");
    if (!p) {
      pushToast("err", "请输入备份文件夹路径");
      return;
    }
    if (isInsideDir(p, dataDir)) {
      pushToast("err", "备份文件夹不能位于应用数据目录内，否则备份会和保险库一起丢失");
      return;
    }
    if (targets.some((t) => normPath(t.path) === normPath(p))) {
      pushToast("info", "该文件夹已在备份目标列表中");
      return;
    }
    const t: BackupTarget = { id: uid("bt"), label: folderName(p) || p, path: p, enabled: true };
    commit((d) => updateSettings(d, { backupTargets: [...d.settings.backupTargets, t] }));
    setManualPath("");
    setManualOpen(false);
    pushToast("ok", `已添加备份目标「${t.label}」。建议立即点击「立即备份」验证该文件夹可写。`);
  };

  const pickAndAdd = async () => {
    try {
      const dir = await api.pickFolder("选择备份文件夹（本机磁盘，或 U 盘 / 移动硬盘）");
      if (dir) addTarget(dir);
    } catch (e) {
      pushToast("err", `无法打开文件夹选择框：${errText(e)}。可改用「手动输入路径」。`);
    }
  };

  const removeTarget = (t: BackupTarget) => {
    confirm({
      title: "移除备份目标",
      message: (
        <>
          仅从备份列表中移除「{t.label}」（<span className="mono break">{t.path}</span>）。
          <br />
          不会删除该文件夹里已经存在的备份文件，之后仍可用「从其他备份文件恢复」找回。
        </>
      ),
      confirmLabel: "移除",
      danger: true,
      onConfirm: () => {
        commit((d) =>
          updateSettings(d, {
            backupTargets: d.settings.backupTargets.filter((x) => x.id !== t.id),
          }),
        );
        setHist((h) => {
          const next = { ...h };
          delete next[t.path];
          return next;
        });
        pushToast("ok", `已移除备份目标「${t.label}」`);
      },
    });
  };

  const backupTarget = async (t: BackupTarget): Promise<boolean> => {
    try {
      // The backend builds backups from the encrypted vault.vbx on disk, so
      // pending edits must be persisted first.
      const saved = await flushSave();
      if (!saved) {
        pushToast("err", `保存当前更改失败，已取消备份到「${t.label}」`);
        return false;
      }
      const sum = await api.runBackup(t.path, s.backupRetention);
      commit((d) => updateSettings(d, { lastBackupAt: sum.createdAt }), { content: false });
      markBackedUp(t.id);
      pushToast("ok", `已备份到「${t.label}」：${sum.name}（${formatBytes(sum.size)}，已回读校验）`);
      void loadHistory(t.path);
      return true;
    } catch (e) {
      pushToast("err", `备份到「${t.label}」失败：${errText(e)}`);
      void loadHistory(t.path);
      return false;
    }
  };

  const runOne = async (t: BackupTarget) => {
    if (busyKey) return;
    setBusyKey(t.id);
    try {
      await backupTarget(t);
    } finally {
      setBusyKey(null);
    }
  };

  const runAll = async () => {
    if (busyKey) return;
    if (enabled.length === 0) {
      pushToast("info", "没有启用的备份目标。请先添加并勾选备份文件夹。");
      return;
    }
    setBusyKey("all");
    try {
      let ok = 0;
      for (const t of enabled) {
        if (await backupTarget(t)) ok += 1;
      }
      if (ok === enabled.length) {
        pushToast("ok", `全部备份完成：${ok} / ${enabled.length} 个目标已更新`);
      } else {
        pushToast("err", `本次备份成功 ${ok} / ${enabled.length} 个目标，请查看失败原因（例如移动磁盘未连接）`);
      }
    } finally {
      setBusyKey(null);
    }
  };

  const restoreFromOtherFile = async () => {
    try {
      const info = await api.pickFile("选择要恢复的 VaultBox 备份文件", "backup");
      if (info) setRestoreFile(info.path);
    } catch (e) {
      pushToast("err", `无法打开文件选择框：${errText(e)}`);
    }
  };

  const warn = backupWarning(data, dataDir);
  const lastText = s.lastBackupAt
    ? `${formatDateTime(s.lastBackupAt)}（${relativeTime(s.lastBackupAt)}）`
    : "从未";

  return (
    <>
      <div>
        <h3>
          <Archive size={17} />
          备份与恢复
        </h3>
        <div className="sub">
          备份是自包含的加密 <code>.vaultbox</code> 文件，写入本地磁盘或可移动磁盘。VaultBox 不进行任何网络传输；建议至少保留两份位于不同磁盘的备份（例如本机磁盘 + U 盘/移动硬盘各一份）。
        </div>
      </div>

      {warn ? (
        <div className="warn-box">
          <AlertTriangle size={16} />
          <div>{warn}</div>
        </div>
      ) : (
        <div className="ok-box">
          <CheckCircle2 size={16} />
          <div>备份状态正常 · 上次成功备份：{lastText}</div>
        </div>
      )}

      <div className="set-card">
        <div className="row between wrap">
          <div>
            <h4>备份文件夹（{targets.length}）</h4>
            <div className="sub">上次成功备份：{lastText}</div>
          </div>
          <div className="row wrap">
            <button type="button" className="btn sm primary" onClick={() => void pickAndAdd()} disabled={!!busyKey}>
              <FolderOpen size={14} />
              添加文件夹…
            </button>
            <button type="button" className="btn sm ghost" onClick={() => setManualOpen((v) => !v)} disabled={!!busyKey}>
              手动输入路径
            </button>
            <button type="button" className="btn sm" onClick={() => void runAll()} disabled={!!busyKey || enabled.length === 0}>
              <Upload size={14} />
              {busyKey === "all" ? "正在备份…" : "立即备份全部"}
            </button>
          </div>
        </div>

        {targets.length === 0 ? (
          <div className="hint">
            还没有备份目标。点击「添加文件夹…」选择本机文件夹（例如文档下的 VaultBoxBackups）或 U 盘/移动硬盘中的文件夹。添加后会自动记住；以后插入 U 盘并解锁保险库时，到期或变更后的备份会自动补上。
          </div>
        ) : null}

        {targets.map((t) => (
          <div className="backup-target" key={t.id}>
            <label className="checkbox" title="启用后参与自动备份（变更后 / 定时 / 解锁补备）">
              <input
                type="checkbox"
                checked={t.enabled}
                disabled={!!busyKey}
                onChange={(e) =>
                  commit((d) =>
                    updateSettings(d, {
                      backupTargets: d.settings.backupTargets.map((x) =>
                        x.id === t.id ? { ...x, enabled: e.target.checked } : x,
                      ),
                    }),
                  )
                }
              />
            </label>
            <HardDrive size={17} color={t.enabled ? "var(--accent-strong)" : "var(--muted)"} style={{ flexShrink: 0 }} />
            <div className="grow">
              <div className="t">
                {t.label}
                {!t.enabled ? <span className="chip">已停用</span> : null}
              </div>
              <div className="p" title={t.path}>
                {t.path}
              </div>
            </div>
            <button
              type="button"
              className="btn sm"
              disabled={!!busyKey}
              onClick={() => void runOne(t)}
              title="立即备份到此文件夹"
            >
              <Upload size={13} />
              {busyKey === t.id ? "备份中…" : "立即备份"}
            </button>
            <button
              type="button"
              className="icon-btn danger"
              disabled={!!busyKey}
              onClick={() => removeTarget(t)}
              title="移除备份目标（不会删除文件）"
            >
              <Trash2 size={15} />
            </button>
          </div>
        ))}

        {manualOpen ? (
          <div className="field-row">
            <input
              className="input mono"
              style={{ fontSize: 12.5 }}
              value={manualPath}
              placeholder="例如 E:\VaultBoxBackups 或 D:\备份\VaultBox"
              spellCheck={false}
              onChange={(e) => setManualPath(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === "Enter") addTarget(manualPath);
              }}
            />
            <button type="button" className="btn sm" onClick={() => addTarget(manualPath)} disabled={!manualPath.trim()}>
              <Plus size={14} />
              添加
            </button>
          </div>
        ) : null}

        <div className="hint">
          可移动磁盘（U 盘/移动硬盘）未连接时，对应目标会在备份时报错并跳过，不会影响其他目标；下次到期检查或重新解锁保险库时会自动重试（离线补备）。备份文件按“保留数量”自动轮换旧文件，仅清理本应用命名的 <code>VaultBox_*.vaultbox</code>。
        </div>
      </div>

      <div className="set-card">
        <h4>自动备份策略</h4>
        <div className="set-row">
          <div className="grow">
            <div className="t">启用自动备份</div>
            <div className="s">关闭后仍可手动点击「立即备份」。自动备份仅在保险库解锁期间运行。</div>
          </div>
          <label className="checkbox">
            <input
              type="checkbox"
              checked={s.autoBackup}
              onChange={(e) => commit((d) => updateSettings(d, { autoBackup: e.target.checked }))}
            />
            {s.autoBackup ? "已开启" : "已关闭"}
          </label>
        </div>
        <div className="set-row">
          <div className="grow">
            <div className="t">数据变更后自动备份</div>
            <div className="s">新增/修改/删除账号后约 4 秒，自动向所有启用的目标写入一份新备份。</div>
          </div>
          <label className="checkbox">
            <input
              type="checkbox"
              checked={s.backupOnChange}
              disabled={!s.autoBackup}
              onChange={(e) => commit((d) => updateSettings(d, { backupOnChange: e.target.checked }))}
            />
            {s.backupOnChange ? "已开启" : "已关闭"}
          </label>
        </div>
        <div className="set-row">
          <div className="grow">
            <div className="t">定时备份间隔</div>
            <div className="s">距离上次成功备份超过该间隔时自动备份（解锁后立即检查，之后每 5 分钟检查一次）。</div>
          </div>
          <select
            className="select"
            value={s.backupIntervalHours}
            disabled={!s.autoBackup}
            onChange={(e) => commit((d) => updateSettings(d, { backupIntervalHours: Number(e.target.value) }))}
          >
            <option value={6}>每 6 小时</option>
            <option value={12}>每 12 小时</option>
            <option value={24}>每 24 小时</option>
            <option value={72}>每 3 天</option>
            <option value={168}>每 7 天</option>
          </select>
        </div>
        <div className="set-row">
          <div className="grow">
            <div className="t">每个目标保留的备份数量</div>
            <div className="s">超过数量的最旧备份会被自动清理（仅在目标文件夹内的 VaultBox_*.vaultbox 中轮换）。</div>
          </div>
          <select
            className="select"
            value={s.backupRetention}
            onChange={(e) => commit((d) => updateSettings(d, { backupRetention: Number(e.target.value) }))}
          >
            <option value={3}>保留 3 份</option>
            <option value={5}>保留 5 份</option>
            <option value={10}>保留 10 份</option>
            <option value={20}>保留 20 份</option>
            <option value={30}>保留 30 份</option>
          </select>
        </div>
      </div>

      <div className="set-card">
        <div className="row between wrap">
          <h4>备份历史与恢复</h4>
          <div className="row wrap">
            <button type="button" className="btn sm" onClick={() => void restoreFromOtherFile()} disabled={!!busyKey}>
              <Archive size={14} />
              从其他备份文件恢复…
            </button>
          </div>
        </div>

        {targets.length === 0 ? (
          <div className="hint">添加备份目标并完成一次备份后，这里会列出可校验、可恢复的历史备份文件。</div>
        ) : null}

        {targets.map((t) => {
          const h = hist[t.path];
          return (
            <div key={t.id} style={{ border: "1px solid var(--border)", borderRadius: 12, padding: "10px 12px", background: "rgba(148,178,214,0.03)" }}>
              <div className="row between wrap" style={{ marginBottom: h && h !== "loading" && h.length > 0 ? 8 : 0 }}>
                <div className="grow" style={{ minWidth: 0 }}>
                  <div style={{ fontWeight: 650, fontSize: 13 }}>
                    {t.label}
                    {!t.enabled ? <span className="chip" style={{ marginLeft: 6 }}>已停用</span> : null}
                  </div>
                  <div className="mono" style={{ fontSize: 11.5, color: "var(--muted)", wordBreak: "break-all" }}>
                    {t.path}
                  </div>
                </div>
                <button
                  type="button"
                  className="btn sm ghost"
                  onClick={() => void loadHistory(t.path)}
                  disabled={h === "loading"}
                >
                  <RefreshCw size={13} />
                  刷新
                </button>
              </div>
              {h === undefined || h === "loading" ? (
                <div className="hint">正在读取备份列表…</div>
              ) : h.length === 0 ? (
                <div className="hint">该文件夹中还没有 VaultBox 备份文件（或文件夹当前不存在/未连接）。</div>
              ) : (
                <div className="preview-table-wrap">
                  <table className="backup-table">
                    <thead>
                      <tr>
                        <th>文件名</th>
                        <th>创建时间</th>
                        <th>账号数</th>
                        <th>大小</th>
                        <th style={{ textAlign: "right" }}>操作</th>
                      </tr>
                    </thead>
                    <tbody>
                      {h.map((b) => (
                        <tr key={b.file}>
                          <td className="fname">{b.name}</td>
                          <td style={{ whiteSpace: "nowrap" }}>{formatDateTime(b.createdAt)}</td>
                          <td>{b.itemCount}</td>
                          <td style={{ whiteSpace: "nowrap" }}>{formatBytes(b.size)}</td>
                          <td>
                            <div className="actions">
                              <button type="button" className="btn sm" onClick={() => setVerifyFile(b)}>
                                校验
                              </button>
                              <button
                                type="button"
                                className="btn sm primary"
                                onClick={() => setRestoreFile(b.file)}
                              >
                                <RotateCcw size={12} />
                                恢复
                              </button>
                            </div>
                          </td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              )}
            </div>
          );
        })}

        <div className="hint">
          「校验」需要输入该备份生成时有效的主密码或恢复密钥，只解密校验、不改动任何文件。「恢复」会先验证文件完整性并显示预览，再由你选择“覆盖当前保险库”或“合并到当前保险库”。
          <br />
          覆盖恢复前，当前保险库会自动复制到 <span className="mono">{dataDir}\safety\</span> 作为保护副本（仍然是加密的完整保险库文件）；紧急情况下把保护副本改名为 vault.vbx 覆盖数据目录中的同名文件即可手动回退。
        </div>
      </div>

      {verifyFile ? (
        <SecretPromptDialog
          title="校验备份文件"
          sub={
            <>
              <span className="mono" style={{ fontSize: 11.5, wordBreak: "break-all" }}>{verifyFile.name}</span>
              <br />
              输入备份生成时有效的主密码或恢复密钥，VaultBox 将完整解密并核对 SHA-256 完整性哈希。
            </>
          }
          submitLabel="校验完整性"
          onClose={() => setVerifyFile(null)}
          onSubmit={async (secret, mode) => {
            const r = await api.verifyBackup(verifyFile.file, secret, mode);
            pushToast(
              "ok",
              `校验通过：${r.vaultName} · ${r.itemCount} 个账号 · 创建于 ${formatDateTime(r.createdAt)}（${r.message}）`,
            );
            return true;
          }}
        />
      ) : null}

      {restoreFile ? (
        <RestoreBackupDialog
          initialFile={restoreFile}
          currentData={data}
          runPaused={withSavesPaused}
          onClose={() => setRestoreFile(null)}
          onOverwrite={(outcome) => {
            setRestoreFile(null);
            onRestoreOverwrite(outcome);
          }}
          onMerge={onMerge}
          pushToast={pushToast}
        />
      ) : null}
    </>
  );
}
