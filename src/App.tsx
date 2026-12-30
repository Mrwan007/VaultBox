import { useCallback, useEffect, useState } from "react";
import { AlertTriangle, RefreshCw, ShieldCheck } from "lucide-react";
import { api, errText, runtime } from "./api";
import type { UnlockMode, VaultData } from "./types";
import { normalizeVaultData } from "./utils";
import { SetupWizard } from "./components/SetupWizard";
import { UnlockScreen } from "./components/UnlockScreen";
import { VaultApp } from "./components/VaultApp";
import { ToastHost, useToasts } from "./components/ui";
import { BrandMark } from "./components/BrandMark";
import { THEME_CACHE_KEY, normalizeTheme, readCachedTheme, type ThemeId } from "./themes";

type Phase = "loading" | "error" | "setup" | "unlock" | "vault";

interface Session {
  data: VaultData;
  via: UnlockMode;
}

export default function App() {
  const { toasts, push, dismiss } = useToasts();
  const [phase, setPhase] = useState<Phase>("loading");
  const [bootError, setBootError] = useState("");
  const [meta, setMeta] = useState({ dataDir: "", vaultPath: "" });
  const [session, setSession] = useState<Session | null>(null);
  // Bumped whenever a new unlocked shell session starts (unlock, setup, restore).
  const [epoch, setEpoch] = useState(0);

  const boot = useCallback(async () => {
    setPhase("loading");
    setBootError("");
    try {
      const st = await api.sessionStatus();
      setMeta({ dataDir: st.dataDir, vaultPath: st.vaultPath });
      if (st.exists && st.unlocked && st.data) {
        setSession({ data: normalizeVaultData(st.data), via: st.via ?? "password" });
        setEpoch((e) => e + 1);
        setPhase("vault");
      } else {
        setSession(null);
        setPhase(st.exists ? "unlock" : "setup");
      }
    } catch (e) {
      setBootError(errText(e));
      setPhase("error");
    }
  }, []);

  useEffect(() => {
    void boot();
  }, [boot]);

  // Apply visual style: vault setting when unlocked, last used style on lock/setup screens.
  const [cachedTheme, setCachedTheme] = useState<ThemeId>(() => readCachedTheme());
  const activeTheme: ThemeId = session ? normalizeTheme(session.data.settings.theme) : cachedTheme;
  useEffect(() => {
    document.documentElement.dataset.theme = activeTheme;
    try {
      localStorage.setItem(THEME_CACHE_KEY, activeTheme);
    } catch {
      /* local UI preference only; ignore storage failures */
    }
    setCachedTheme((cur) => (cur === activeTheme ? cur : activeTheme));
  }, [activeTheme]);

  const handleSetupDone = useCallback(
    async (data: VaultData) => {
      try {
        const st = await api.vaultStatus();
        setMeta({ dataDir: st.dataDir, vaultPath: st.vaultPath });
      } catch {
        /* keep whatever paths we already know */
      }
      setSession({ data: normalizeVaultData(data), via: "password" });
      setEpoch((e) => e + 1);
      setPhase("vault");
      push("ok", "保险库已创建并解锁，数据已加密保存到本机");
    },
    [push],
  );

  const handleUnlocked = useCallback((data: VaultData, via: UnlockMode) => {
    setSession({ data: normalizeVaultData(data), via });
    setEpoch((e) => e + 1);
    setPhase("vault");
  }, []);

  const handleDataChange = useCallback((next: VaultData) => {
    setSession((cur) => (cur ? { ...cur, data: next } : cur));
  }, []);

  const handleLocked = useCallback(() => {
    setSession(null);
    setPhase("unlock");
  }, []);

  return (
    <>
      {phase === "loading" ? (
        <div className="auth-screen">
          <div className="auth-card" style={{ maxWidth: 420 }}>
            <div className="auth-brand">
              <BrandMark />
              <h1>VaultBox</h1>
              <p>纯本地 · 离线运行 · 不联网的账号密码保险箱</p>
            </div>
            <div className="row" style={{ justifyContent: "center", color: "var(--muted)" }}>
              <RefreshCw size={16} className="spin" />
              正在打开本机保险库…
            </div>
          </div>
        </div>
      ) : null}

      {phase === "error" ? (
        <div className="auth-screen">
          <div className="auth-card" style={{ maxWidth: 460 }}>
            <div className="auth-brand">
              <BrandMark />
              <h1>无法启动 VaultBox</h1>
              <p>没有连接到本机的 VaultBox 服务，或本地数据暂时无法读取。</p>
            </div>
            <div className="error-box" style={{ textAlign: "left" }}>
              <AlertTriangle size={17} style={{ marginTop: 2, flexShrink: 0 }} />
              <div className="break">
                {bootError || "未知错误"}
                <br />
                <span className="small" style={{ opacity: 0.85 }}>
                  运行方式：
                  {runtime === "tauri"
                    ? "桌面应用（Tauri）"
                    : runtime === "android"
                      ? "手机应用（Android）"
                      : "本地 Web 运行时"}
                  。
                  {runtime === "android"
                    ? "请重新打开 VaultBox 应用后重试。"
                    : "请确认 VaultBox 服务仍在运行，然后重试。"}
                </span>
              </div>
            </div>
            <button type="button" className="btn primary lg block" onClick={() => void boot()}>
              <RefreshCw size={16} />
              重试
            </button>
            <div className="hint" style={{ textAlign: "center" }}>
              <ShieldCheck size={13} style={{ verticalAlign: "-2px", marginRight: 4 }} />
              {runtime === "android"
                ? "VaultBox 不会上传任何数据；仅在你主动开启「手机同步」时与同一 Wi-Fi 下的电脑直连。"
                : "VaultBox 不会联网，也不会自动上传或同步任何数据。"}
            </div>
          </div>
        </div>
      ) : null}

      {phase === "setup" ? <SetupWizard onDone={handleSetupDone} pushToast={push} /> : null}

      {phase === "unlock" ? (
        <UnlockScreen vaultPath={meta.vaultPath} onUnlocked={handleUnlocked} pushToast={push} />
      ) : null}

      {phase === "vault" && session ? (
        <VaultApp
          key={epoch}
          initialData={session.data}
          initialVia={session.via}
          dataDir={meta.dataDir}
          vaultPath={meta.vaultPath}
          pushToast={push}
          onDataChange={handleDataChange}
          onLocked={handleLocked}
        />
      ) : null}

      <ToastHost toasts={toasts} onDismiss={dismiss} />
    </>
  );
}
