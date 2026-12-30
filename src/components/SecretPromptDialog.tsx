import { useState, type ReactNode } from "react";
import { ShieldCheck } from "lucide-react";
import type { UnlockMode } from "../types";
import { errText } from "../api";
import { ErrorBox, Modal, PasswordInput } from "./ui";

/**
 * Re-authentication dialog used before sensitive actions (plaintext export,
 * verifying a backup, etc.). The secret is passed straight to the backend
 * command and never stored.
 */
export function SecretPromptDialog(props: {
  title: string;
  sub?: ReactNode;
  icon?: ReactNode;
  defaultMode?: UnlockMode;
  mode?: "both" | "password";
  submitLabel?: string;
  onClose: () => void;
  /** Return `false` to keep the dialog open (e.g. user cancelled the next step). */
  onSubmit: (secret: string, mode: UnlockMode) => Promise<boolean | void>;
}) {
  const { title, sub, icon, defaultMode, mode: allowed = "both", submitLabel, onClose, onSubmit } = props;
  const [mode, setMode] = useState<UnlockMode>(defaultMode ?? "password");
  const [secret, setSecret] = useState("");
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);

  const submit = async () => {
    setError("");
    if (!secret.trim()) {
      setError(mode === "password" ? "请输入主密码" : "请输入恢复密钥");
      return;
    }
    setBusy(true);
    try {
      const keepOpen = await onSubmit(secret, mode);
      if (keepOpen !== false) onClose();
    } catch (err) {
      setError(errText(err));
    } finally {
      setBusy(false);
    }
  };

  return (
    <Modal
      size="sm"
      title={title}
      sub={sub}
      icon={icon ?? <ShieldCheck size={18} color="var(--accent-strong)" />}
      onClose={() => {
        if (!busy) onClose();
      }}
      footer={
        <>
          <button type="button" className="btn" onClick={onClose} disabled={busy}>
            取消
          </button>
          <button type="button" className="btn primary" onClick={() => void submit()} disabled={busy}>
            {busy ? "正在验证…" : (submitLabel ?? "确认")}
          </button>
        </>
      }
    >
      {allowed === "both" ? (
        <div className="row">
          <button
            type="button"
            className={`btn sm ${mode === "password" ? "primary" : ""}`}
            onClick={() => {
              setMode("password");
              setSecret("");
              setError("");
            }}
          >
            主密码
          </button>
          <button
            type="button"
            className={`btn sm ${mode === "recovery" ? "primary" : ""}`}
            onClick={() => {
              setMode("recovery");
              setSecret("");
              setError("");
            }}
          >
            恢复密钥
          </button>
        </div>
      ) : null}
      <div className="field">
        <label>{mode === "password" ? "当前主密码" : "恢复密钥"}</label>
        {mode === "password" ? (
          <PasswordInput value={secret} onChange={setSecret} placeholder="输入主密码以确认身份" autoFocus onEnter={() => void submit()} />
        ) : (
          <input
            className="input mono"
            value={secret}
            onChange={(e) => setSecret(e.target.value)}
            placeholder="XXXX-XXXX-XXXX-…（不区分大小写）"
            autoFocus
            spellCheck={false}
            autoComplete="off"
            onKeyDown={(e) => {
              if (e.key === "Enter") void submit();
            }}
          />
        )}
        <div className="hint">仅用于本次确认，不会写入磁盘；连续输错不会锁定保险库，但每次验证都会完整执行 Argon2id。</div>
      </div>
      {error ? <ErrorBox>{error}</ErrorBox> : null}
    </Modal>
  );
}
