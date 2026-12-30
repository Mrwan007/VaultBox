import { useState, type FormEvent } from "react";
import { Archive, KeyRound, LockKeyhole, ShieldCheck } from "lucide-react";
import { api, errText, isAndroidRuntime } from "../api";
import type { UnlockMode, VaultData } from "../types";
import { normalizeVaultData } from "../utils";
import { RestoreBackupDialog } from "./RestoreBackupDialog";
import { BrandMark } from "./BrandMark";
import { ErrorBox, PasswordInput, type ToastKind } from "./ui";

export function UnlockScreen(props: {
  vaultPath: string;
  onUnlocked: (data: VaultData, via: UnlockMode) => void;
  pushToast: (kind: ToastKind, text: string) => void;
}) {
  const { vaultPath, onUnlocked, pushToast } = props;
  const [mode, setMode] = useState<UnlockMode>("password");
  const [secret, setSecret] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [restoreOpen, setRestoreOpen] = useState(false);

  const switchMode = (m: UnlockMode) => {
    setMode(m);
    setSecret("");
    setError("");
  };

  const submit = async (e?: FormEvent) => {
    e?.preventDefault();
    setError("");
    if (!secret.trim()) {
      setError(mode === "password" ? "请输入主密码" : "请输入恢复密钥");
      return;
    }
    setBusy(true);
    try {
      const data = await api.unlockVault(mode === "password" ? secret : secret.trim(), mode);
      setSecret("");
      onUnlocked(normalizeVaultData(data), mode);
    } catch (err) {
      setError(errText(err));
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="auth-screen">
      <div className="auth-card">
        <div className="auth-brand">
          <BrandMark />
          <h1>VaultBox</h1>
          <p>
            <span className="badge-offline">
              <ShieldCheck size={12} />
              {isAndroidRuntime ? "本地加密 · 离线运行 · 数据只存本机" : "纯本地 · 离线运行 · 不联网"}
            </span>
          </p>
        </div>

        <form className="auth-form" onSubmit={submit}>
          <div className="auth-title">{mode === "password" ? "解锁保险库" : "使用恢复密钥解锁"}</div>
          <div className="auth-sub">
            {mode === "password"
              ? "输入主密码以解密本机上的保险库文件。主密码只在本机内存中用于 Argon2id 密钥派生，不会被保存。"
              : "输入创建保险库时保存的恢复密钥（52 位，不区分大小写，可省略横杠与空格）。解锁后可在「设置 → 安全」中重设主密码。"}
          </div>

          <div className="row">
            <button
              type="button"
              className={`btn sm ${mode === "password" ? "primary" : ""}`}
              onClick={() => switchMode("password")}
            >
              <LockKeyhole size={14} />
              主密码
            </button>
            <button
              type="button"
              className={`btn sm ${mode === "recovery" ? "primary" : ""}`}
              onClick={() => switchMode("recovery")}
            >
              <KeyRound size={14} />
              恢复密钥
            </button>
          </div>

          {mode === "password" ? (
            <PasswordInput
              value={secret}
              onChange={setSecret}
              placeholder="主密码"
              autoFocus
              onEnter={() => void submit()}
            />
          ) : (
            <input
              className="input mono"
              value={secret}
              onChange={(e) => setSecret(e.target.value)}
              placeholder="XXXX-XXXX-XXXX-XXXX-…"
              autoFocus
              spellCheck={false}
              autoComplete="off"
              autoCapitalize="off"
              onKeyDown={(e) => {
                if (e.key === "Enter") void submit();
              }}
            />
          )}

          {error ? <ErrorBox>{error}</ErrorBox> : null}

          <button type="submit" className="btn primary lg block" disabled={busy}>
            {busy ? "正在解密并校验…（Argon2id）" : mode === "password" ? "解锁" : "用恢复密钥解锁"}
          </button>
        </form>

        <div className="auth-foot">
          <div className="auth-links">
            {mode === "password" ? (
              <button type="button" className="link-btn" onClick={() => switchMode("recovery")}>
                <KeyRound size={14} />
                忘记主密码？用恢复密钥解锁
              </button>
            ) : (
              <button type="button" className="link-btn" onClick={() => switchMode("password")}>
                <LockKeyhole size={14} />
                改用主密码解锁
              </button>
            )}
          </div>
          {!isAndroidRuntime ? (
            <div className="auth-links">
              <button type="button" className="link-btn muted" onClick={() => setRestoreOpen(true)}>
                <Archive size={14} />
                从备份文件恢复保险库…
              </button>
            </div>
          ) : null}
          <div className="vault-file-line" title={vaultPath}>
            保险库文件：{vaultPath}
          </div>
        </div>
      </div>

      {restoreOpen && !isAndroidRuntime ? (
        <RestoreBackupDialog
          onClose={() => setRestoreOpen(false)}
          onOverwrite={(outcome) => {
            setRestoreOpen(false);
            pushToast(
              "ok",
              outcome.safetyBackup
                ? "已从备份恢复保险库；恢复前的旧保险库已保存为保护副本（数据目录 safety 文件夹）"
                : "已从备份恢复保险库",
            );
            onUnlocked(outcome.data, outcome.via);
          }}
          pushToast={pushToast}
        />
      ) : null}
    </div>
  );
}
