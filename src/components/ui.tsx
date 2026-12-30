import React, { useCallback, useEffect, useRef, useState } from "react";
import {
  AlertTriangle,
  CheckCircle2,
  Eye,
  EyeOff,
  Info,
  X,
  XCircle,
} from "lucide-react";
import { cls, passwordStrength } from "../utils";

// ---------------------------------------------------------------------------
// Modal with a stack so Escape only closes the top-most dialog
// ---------------------------------------------------------------------------

const modalStack: symbol[] = [];

export function Modal(props: {
  title: React.ReactNode;
  sub?: React.ReactNode;
  icon?: React.ReactNode;
  size?: "sm" | "" | "wide" | "xl";
  onClose: () => void;
  children: React.ReactNode;
  footer?: React.ReactNode;
  bodyClass?: string;
  dialogClass?: string;
  hideClose?: boolean;
  /** Set false for data-entry dialogs so an accidental outside click does not discard the draft. */
  dismissOnBackdrop?: boolean;
}) {
  const { title, sub, icon, size, onClose, children, footer, bodyClass, dialogClass, hideClose, dismissOnBackdrop = true } = props;
  const closeRef = useRef(onClose);
  closeRef.current = onClose;

  useEffect(() => {
    const id = Symbol("modal");
    modalStack.push(id);
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape" && modalStack[modalStack.length - 1] === id) {
        e.preventDefault();
        closeRef.current();
      }
    };
    window.addEventListener("keydown", onKey);
    return () => {
      window.removeEventListener("keydown", onKey);
      const i = modalStack.indexOf(id);
      if (i >= 0) modalStack.splice(i, 1);
    };
  }, []);

  return (
    <div
      className="modal-backdrop"
      onMouseDown={(e) => {
        if (dismissOnBackdrop && e.target === e.currentTarget) closeRef.current();
      }}
    >
      <div className={cls("modal", size, dialogClass)} role="dialog" aria-modal="true">
        <div className="modal-head">
          <div className="grow">
            <div className="modal-title">
              {icon}
              <span>{title}</span>
            </div>
            {sub ? <div className="modal-sub">{sub}</div> : null}
          </div>
          {hideClose ? null : (
            <button type="button" className="icon-btn" onClick={onClose} title="关闭 (Esc)">
              <X size={18} />
            </button>
          )}
        </div>
        <div className={cls("modal-body", bodyClass)}>{children}</div>
        {footer ? <div className="modal-foot">{footer}</div> : null}
      </div>
    </div>
  );
}

// ---------------------------------------------------------------------------
// Confirm dialog
// ---------------------------------------------------------------------------

export interface ConfirmState {
  title: string;
  message: React.ReactNode;
  confirmLabel?: string;
  cancelLabel?: string;
  danger?: boolean;
  onConfirm: () => void | Promise<void>;
}

export function ConfirmDialog({
  state,
  onClose,
}: {
  state: ConfirmState | null;
  onClose: () => void;
}) {
  const [busy, setBusy] = useState(false);
  if (!state) return null;
  const run = async () => {
    setBusy(true);
    try {
      await state.onConfirm();
    } catch {
      /* callers report errors themselves */
    } finally {
      setBusy(false);
      onClose();
    }
  };
  return (
    <Modal
      size="sm"
      title={state.title}
      icon={<AlertTriangle size={18} color={state.danger ? "var(--danger)" : "var(--warning)"} />}
      onClose={() => {
        if (!busy) onClose();
      }}
      footer={
        <>
          <button type="button" className="btn" onClick={onClose} disabled={busy}>
            {state.cancelLabel ?? "取消"}
          </button>
          <button
            type="button"
            className={cls("btn", state.danger ? "danger" : "primary")}
            onClick={run}
            disabled={busy}
          >
            {busy ? "处理中…" : (state.confirmLabel ?? "确定")}
          </button>
        </>
      }
    >
      <div style={{ fontSize: 13.5, lineHeight: 1.7, color: "var(--text-2)" }}>{state.message}</div>
    </Modal>
  );
}

// ---------------------------------------------------------------------------
// Toasts
// ---------------------------------------------------------------------------

export type ToastKind = "ok" | "err" | "info";
export interface ToastItem {
  id: number;
  kind: ToastKind;
  text: string;
}

let toastSeq = 0;

export function useToasts() {
  const [toasts, setToasts] = useState<ToastItem[]>([]);
  const dismiss = useCallback((id: number) => {
    setToasts((list) => list.filter((t) => t.id !== id));
  }, []);
  const push = useCallback(
    (kind: ToastKind, text: string) => {
      const id = ++toastSeq;
      setToasts((list) => [...list.slice(-4), { id, kind, text }]);
      window.setTimeout(() => dismiss(id), kind === "err" ? 6500 : 3800);
    },
    [dismiss],
  );
  return { toasts, push, dismiss };
}

export function ToastHost({
  toasts,
  onDismiss,
}: {
  toasts: ToastItem[];
  onDismiss: (id: number) => void;
}) {
  return (
    <div className="toasts">
      {toasts.map((t) => (
        <div key={t.id} className={cls("toast", t.kind)} onClick={() => onDismiss(t.id)}>
          {t.kind === "ok" ? (
            <CheckCircle2 size={17} />
          ) : t.kind === "err" ? (
            <XCircle size={17} />
          ) : (
            <Info size={17} />
          )}
          <div style={{ wordBreak: "break-word" }}>{t.text}</div>
        </div>
      ))}
    </div>
  );
}

// ---------------------------------------------------------------------------
// Inputs
// ---------------------------------------------------------------------------

export function PasswordInput(props: {
  value: string;
  onChange: (v: string) => void;
  placeholder?: string;
  autoFocus?: boolean;
  onEnter?: () => void;
  inputClassName?: string;
  disabled?: boolean;
  mono?: boolean;
  name?: string;
}) {
  const { value, onChange, placeholder, autoFocus, onEnter, inputClassName, disabled, mono, name } = props;
  const [show, setShow] = useState(false);
  return (
    <div className="password-wrap">
      <input
        className={cls("input", mono && "mono", inputClassName)}
        type={show ? "text" : "password"}
        value={value}
        placeholder={placeholder}
        autoFocus={autoFocus}
        disabled={disabled}
        name={name}
        autoComplete="off"
        autoCapitalize="off"
        spellCheck={false}
        onChange={(e) => onChange(e.target.value)}
        onKeyDown={(e) => {
          if (e.key === "Enter" && onEnter) {
            e.preventDefault();
            onEnter();
          }
        }}
      />
      <div className="pw-actions">
        <button
          type="button"
          className="icon-btn"
          tabIndex={-1}
          title={show ? "隐藏" : "显示"}
          onClick={() => setShow((s) => !s)}
        >
          {show ? <EyeOff size={16} /> : <Eye size={16} />}
        </button>
      </div>
    </div>
  );
}

export function StrengthBar({ password }: { password: string }) {
  const strength = passwordStrength(password);
  return (
    <div className="strength">
      <div className="strength-bars">
        {[0, 1, 2, 3].map((i) => (
          <span
            key={i}
            style={{ background: password && i < strength.score ? strength.color : undefined }}
          />
        ))}
      </div>
      <div className="strength-text">
        {password
          ? `${strength.label}${strength.entropy >= 10 ? ` · 约 ${Math.round(strength.entropy)} bit` : ""}`
          : "密码强度"}
      </div>
    </div>
  );
}

export function EmptyState(props: {
  icon: React.ReactNode;
  title: string;
  text?: React.ReactNode;
  action?: React.ReactNode;
}) {
  return (
    <div className="empty">
      <div className="empty-icon">{props.icon}</div>
      <h3>{props.title}</h3>
      {props.text ? <p>{props.text}</p> : null}
      {props.action ? <div className="mt-8">{props.action}</div> : null}
    </div>
  );
}

export function ErrorBox({ children }: { children: React.ReactNode }) {
  return (
    <div className="error-box">
      <XCircle size={16} style={{ marginTop: 2 }} />
      <div style={{ flex: 1, wordBreak: "break-word" }}>{children}</div>
    </div>
  );
}
