import { useState, type ReactNode } from "react";
import { Archive, CheckCircle2, FileSearch, FolderOpen, GitMerge, ShieldAlert } from "lucide-react";
import { api, errText } from "../api";
import type {
  BackupDataResult,
  BackupVerifyResult,
  UnlockMode,
  VaultData,
} from "../types";
import {
  formatDateTime,
  mergeBackupData,
  normalizeVaultData,
  type MergeStats,
} from "../utils";
import { ErrorBox, Modal, PasswordInput, type ToastKind } from "./ui";

export interface RestoreOutcome {
  data: VaultData;
  via: UnlockMode;
  safetyBackup: string | null;
  manifest: BackupVerifyResult;
}

export function RestoreBackupDialog(props: {
  onClose: () => void;
  initialFile?: string;
  /** Current vault data when the vault is unlocked (enables the merge option). */
  currentData?: VaultData | null;
  /** Optional wrapper that pauses/drains pending vault saves around the overwrite (used when unlocked). */
  runPaused?: <T>(fn: () => Promise<T>) => Promise<T>;
  onOverwrite: (outcome: RestoreOutcome) => void;
  onMerge?: (merged: VaultData) => void | Promise<void>;
  pushToast: (kind: ToastKind, text: string) => void;
}) {
  const { onClose, initialFile, currentData, runPaused, onOverwrite, onMerge, pushToast } = props;
  const [file, setFile] = useState(initialFile ?? "");
  const [mode, setMode] = useState<UnlockMode>("password");
  const [secret, setSecret] = useState("");
  const [busy, setBusy] = useState<"" | "verify" | "restore" | "merge">("");
  const [error, setError] = useState("");
  const [preview, setPreview] = useState<{
    result: BackupDataResult;
    merged: VaultData | null;
    stats: MergeStats | null;
    mergedIncomingCount: number;
  } | null>(null);
  const [confirmOverwrite, setConfirmOverwrite] = useState(false);

  const resetPreview = () => {
    setPreview(null);
    setConfirmOverwrite(false);
    setError("");
  };

  const chooseFile = async () => {
    try {
      const info = await api.pickFile("选择 VaultBox 备份文件", "backup");
      if (info) {
        setFile(info.path);
        resetPreview();
      }
    } catch (err) {
      setError(errText(err));
    }
  };

  const verify = async () => {
    setError("");
    setConfirmOverwrite(false);
    if (!file.trim()) {
      setError("请先选择备份文件");
      return;
    }
    if (!secret.trim()) {
      setError(mode === "password" ? "请输入备份时的主密码" : "请输入恢复密钥");
      return;
    }
    setBusy("verify");
    try {
      const result = await api.readBackup(file.trim(), secret, mode);
      const incoming = normalizeVaultData(result.data);
      let merged: VaultData | null = null;
      let stats: MergeStats | null = null;
      if (currentData && onMerge) {
        const m = mergeBackupData(currentData, incoming);
        merged = normalizeVaultData(m.merged);
        stats = m.stats;
      }
      setPreview({ result, merged, stats, mergedIncomingCount: incoming.items.length });
    } catch (err) {
      setPreview(null);
      setError(errText(err));
    } finally {
      setBusy("");
    }
  };

  const doOverwrite = async () => {
    if (!preview) return;
    setError("");
    setBusy("restore");
    try {
      const run = async () => {
        const res = await api.restoreBackup(file.trim(), secret, mode);
        onOverwrite({
          data: normalizeVaultData(res.data),
          via: res.via,
          safetyBackup: res.safetyBackup,
          manifest: res.manifest,
        });
      };
      if (runPaused) await runPaused(run);
      else await run();
    } catch (err) {
      setError(errText(err));
      setConfirmOverwrite(false);
    } finally {
      setBusy("");
    }
  };

  const doMerge = async () => {
    if (!preview?.merged || !onMerge) return;
    setError("");
    setBusy("merge");
    try {
      await onMerge(preview.merged);
      onClose();
    } catch (err) {
      setError(errText(err));
      pushToast("err", `合并失败：${errText(err)}`);
    } finally {
      setBusy("");
    }
  };

  const m = preview?.result.manifest;

  let footer: ReactNode;
  if (confirmOverwrite) {
    footer = (
      <>
        <button type="button" className="btn" onClick={() => setConfirmOverwrite(false)} disabled={!!busy}>
          返回
        </button>
        <button type="button" className="btn danger" onClick={() => void doOverwrite()} disabled={!!busy}>
          {busy === "restore" ? "正在恢复并校验…" : "确认覆盖当前保险库"}
        </button>
      </>
    );
  } else if (preview) {
    footer = (
      <>
        <button type="button" className="btn ghost" onClick={() => setPreview(null)} disabled={!!busy}>
          更换密钥
        </button>
        <span className="grow" />
        {preview.merged && onMerge ? (
          <button type="button" className="btn" onClick={() => void doMerge()} disabled={!!busy}>
            <GitMerge size={15} />
            {busy === "merge" ? "正在合并…" : "合并到当前保险库"}
          </button>
        ) : null}
        <button
          type="button"
          className="btn primary"
          onClick={() => setConfirmOverwrite(true)}
          disabled={!!busy}
        >
          覆盖恢复当前保险库
        </button>
      </>
    );
  } else {
    footer = (
      <>
        <button type="button" className="btn" onClick={onClose} disabled={!!busy}>
          取消
        </button>
        <button type="button" className="btn primary" onClick={() => void verify()} disabled={!!busy}>
          <FileSearch size={15} />
          {busy === "verify" ? "正在解密并校验…" : "验证并预览"}
        </button>
      </>
    );
  }

  return (
    <Modal
      title="从备份文件恢复"
      icon={<Archive size={18} color="var(--accent-strong)" />}
      sub="备份文件是自包含的加密包，可凭备份时的主密码或恢复密钥解密。VaultBox 会先验证文件完整性，再让你选择恢复方式。"
      onClose={() => {
        if (!busy) onClose();
      }}
      footer={footer}
    >
      <div className="field">
        <label>备份文件 (.vaultbox)</label>
        <div className="field-row">
          <input
            className="input mono"
            style={{ fontSize: 12.5 }}
            value={file}
            onChange={(e) => {
              setFile(e.target.value);
              resetPreview();
            }}
            placeholder="例如 D:\VaultBoxBackups\VaultBox_我的保险库_20261226-101500.vaultbox"
            spellCheck={false}
          />
          <button type="button" className="btn" onClick={() => void chooseFile()} disabled={!!busy}>
            <FolderOpen size={15} />
            选择文件…
          </button>
        </div>
      </div>

      {!confirmOverwrite ? (
        <>
          <div className="field">
            <label>使用哪种凭据解密该备份</label>
            <div className="row">
              <button
                type="button"
                className={`btn sm ${mode === "password" ? "primary" : ""}`}
                onClick={() => {
                  setMode("password");
                  resetPreview();
                }}
              >
                备份时的主密码
              </button>
              <button
                type="button"
                className={`btn sm ${mode === "recovery" ? "primary" : ""}`}
                onClick={() => {
                  setMode("recovery");
                  resetPreview();
                }}
              >
                恢复密钥
              </button>
            </div>
          </div>
          <div className="field">
            <label>{mode === "password" ? "主密码" : "恢复密钥（52 位，可不带横杠）"}</label>
            {mode === "password" ? (
              <PasswordInput
                value={secret}
                onChange={(v) => {
                  setSecret(v);
                  resetPreview();
                }}
                placeholder="输入创建该备份时使用的主密码"
                onEnter={() => void verify()}
              />
            ) : (
              <input
                className="input mono"
                value={secret}
                onChange={(e) => {
                  setSecret(e.target.value);
                  resetPreview();
                }}
                placeholder="XXXX-XXXX-XXXX-…（不区分大小写）"
                spellCheck={false}
                autoComplete="off"
                onKeyDown={(e) => {
                  if (e.key === "Enter") void verify();
                }}
              />
            )}
            <div className="hint">
              主密码按备份创建时的版本校验：如果备份之后改过主密码，请使用改密码之前的主密码，或改用恢复密钥。
            </div>
          </div>
        </>
      ) : null}

      {error ? <ErrorBox>{error}</ErrorBox> : null}

      {preview && m ? (
        <>
          <div className="ok-box">
            <CheckCircle2 size={16} />
            <div>
              <b>校验通过</b> · {m.message}
            </div>
          </div>
          <div className="preview-table-wrap">
            <table className="preview-table">
              <tbody>
                <tr>
                  <th style={{ width: 110 }}>保险库名称</th>
                  <td>{m.vaultName}</td>
                </tr>
                <tr>
                  <th>备份创建时间</th>
                  <td>{formatDateTime(m.createdAt)}</td>
                </tr>
                <tr>
                  <th>备份内条目</th>
                  <td>
                    {m.itemCount} 个账号 · {m.categoryCount} 个分类 · {m.templateCount} 个模板
                  </td>
                </tr>
                <tr>
                  <th>生成版本</th>
                  <td>VaultBox {m.appVersion}</td>
                </tr>
                <tr>
                  <th>文件</th>
                  <td className="mono" style={{ fontSize: 11.5 }}>
                    {file}
                  </td>
                </tr>
              </tbody>
            </table>
          </div>

          {preview.stats ? (
            <div className="info-box">
              <GitMerge size={16} />
              <div>
                <b>合并预览（不影响当前数据，直到你点击合并）：</b>
                <br />
                备份中共 {preview.mergedIncomingCount} 个账号。合并后将新增 {preview.stats.addedItems} 个账号、
                按较新修改时间更新 {preview.stats.updatedItems} 个账号；新增 {preview.stats.addedCategories} 个分类、
                {preview.stats.addedTemplates} 个模板、{preview.stats.addedTags} 个标签。本机独有的数据保持不变，
                较旧的一方不会覆盖较新的一方。
              </div>
            </div>
          ) : (
            <div className="warn-box">
              <ShieldAlert size={16} />
              <div>
                从备份恢复适用于当前保险库无法解锁或数据损坏的情况。{" "}
                {currentData
                  ? "也可以取消本窗口，在「设置 → 备份与恢复」中选择「合并到当前保险库」，把备份中的账号合并进来而保留现有数据。"
                  : "如果本机还留有其他数据，覆盖前请先确认已经另行备份。"}
              </div>
            </div>
          )}

          {confirmOverwrite ? (
            <div className="warn-box">
              <ShieldAlert size={16} />
              <div>
                确认要用该备份<b>覆盖</b>当前保险库吗？覆盖前 VaultBox 会自动把现有的{" "}
                <code>vault.vbx</code> 复制到数据目录下的 <code>safety</code> 子文件夹作为保护副本；覆盖后，
                当前保险库中未包含在此备份里的改动将不再出现在保险库中（仍可从保护副本找回）。
              </div>
            </div>
          ) : null}
        </>
      ) : null}
    </Modal>
  );
}
