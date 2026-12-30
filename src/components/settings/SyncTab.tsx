import { useEffect, useRef, useState } from "react";
import {
  AlertTriangle,
  CheckCircle2,
  Copy,
  Monitor,
  RefreshCw,
  Search,
  ShieldCheck,
  Smartphone,
  Unplug,
  Wifi,
} from "lucide-react";
import { api, errText, runtime } from "../../api";
import type { LanSyncStatus } from "../../types";
import { formatDateTime } from "../../utils";
import type { SettingsCtx } from "./common";

interface PcInfo {
  host: string;
  port: number;
  name: string;
}

function fmtTtl(seconds: number): string {
  const s = Math.max(0, Math.floor(seconds));
  return `${String(Math.floor(s / 60)).padStart(2, "0")}:${String(s % 60).padStart(2, "0")}`;
}

// ---------------------------------------------------------------------------
// Desktop panel: start a temporary LAN sync server, show pairing code + address
// ---------------------------------------------------------------------------

function DesktopSyncPanel({ ctx }: { ctx: SettingsCtx }) {
  const [status, setStatus] = useState<LanSyncStatus | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [syncNote, setSyncNote] = useState("");
  const [now, setNow] = useState(() => Date.now());
  const sinceRef = useRef(0);
  const activeRef = useRef(false);
  const pollingRef = useRef(false);
  const aliveRef = useRef(true);
  const ctxRef = useRef(ctx);
  ctxRef.current = ctx;

  // Stop the LAN server when the settings dialog closes or the panel unmounts.
  useEffect(() => {
    aliveRef.current = true;
    return () => {
      aliveRef.current = false;
      if (activeRef.current) {
        activeRef.current = false;
        void api.lanSyncStop().catch(() => undefined);
      }
    };
  }, []);

  const isActive = !!status?.active;

  useEffect(() => {
    if (!isActive) return;
    const t = window.setInterval(() => setNow(Date.now()), 500);
    return () => window.clearInterval(t);
  }, [isActive]);

  useEffect(() => {
    if (!isActive) return;
    let cancelled = false;
    const poll = async () => {
      if (pollingRef.current) return;
      pollingRef.current = true;
      try {
        const st = await api.lanSyncStatus(sinceRef.current);
        if (cancelled || !aliveRef.current) return;
        if (!st.active) {
          activeRef.current = false;
          setStatus(st);
          return;
        }
        setStatus(st);
        if (st.revision > sinceRef.current && st.data) {
          sinceRef.current = st.revision;
          const s = st.lastStats;
          setSyncNote(
            s
              ? `新增 ${s.addedItems} 个账号、更新 ${s.updatedItems} 个账号`
              : "",
          );
          try {
            await ctxRef.current.onLanSyncData(st.data);
          } catch (e) {
            setError(`同步数据合并失败：${errText(e)}`);
          }
        }
      } catch {
        /* transient polling failure: keep trying while the session is active */
      } finally {
        pollingRef.current = false;
      }
    };
    const timer = window.setInterval(() => void poll(), 1000);
    void poll();
    return () => {
      cancelled = true;
      window.clearInterval(timer);
    };
  }, [isActive]);

  const start = async () => {
    setBusy(true);
    setError("");
    setSyncNote("");
    try {
      const ok = await ctx.flushSave();
      if (!ok) throw new Error("保存当前更改失败，请稍后重试");
      const st = await api.lanSyncStart();
      sinceRef.current = st.revision;
      activeRef.current = true;
      setStatus(st);
      setNow(Date.now());
    } catch (e) {
      setError(errText(e));
    } finally {
      setBusy(false);
    }
  };

  const stop = async () => {
    setBusy(true);
    try {
      await api.lanSyncStop();
    } catch {
      /* ignore */
    }
    activeRef.current = false;
    setStatus(null);
    setError("");
    setBusy(false);
  };

  const ttl = status?.codeExpiresAt
    ? Math.max(0, Math.ceil((Date.parse(status.codeExpiresAt) - now) / 1000))
    : 0;

  return (
    <div className="stack">
      <div>
        <h3>
          <Smartphone size={18} />
          手机同步（同一 Wi-Fi 直连）
        </h3>
        <div className="sub">
          让手机版 VaultBox 通过同一 Wi-Fi 与这台电脑直连同步。数据只在局域网内点对点传输，使用配对码协商出的临时密钥端到端加密，不经过任何服务器或互联网；保险库锁定、关闭设置或点「停止同步」后立即关闭。
        </div>
      </div>

      {!isActive ? (
        <div className="set-card">
          <h4>开启一次局域网同步</h4>
          <ul className="sync-steps">
            <li>让手机和电脑连接同一个 Wi-Fi（同一路由器）。</li>
            <li>点下方「开启手机同步」，电脑会显示一个 8 位一次性配对码和本机地址。</li>
            <li>在手机 VaultBox 打开「设置 → 手机同步」→「扫描电脑」→ 选择本机 → 输入配对码。</li>
            <li>手机把数据加密发来，电脑按条目更新时间自动合并并保存，再把合并结果加密发回手机；两边最终一致。</li>
          </ul>
          <div className="warn-box">
            <ShieldCheck size={16} />
            <div>
              首次开启时 Windows 防火墙可能弹出提示，请勾选「专用网络」并允许访问，否则手机无法连接。配对码一次性使用、2
              分钟自动刷新、每次同步后立即更换；错误次数过多也会自动刷新。
            </div>
          </div>
          {error ? (
            <div className="error-box">
              <AlertTriangle size={16} />
              <div className="break">{error}</div>
            </div>
          ) : null}
          <div className="row">
            <button type="button" className="btn primary" disabled={busy} onClick={() => void start()}>
              {busy ? <RefreshCw size={15} className="spin" /> : <Wifi size={15} />}
              {busy ? "正在开启…" : "开启手机同步"}
            </button>
          </div>
        </div>
      ) : (
        <div className="set-card">
          <h4>等待手机连接</h4>
          <div className="sync-code-box">
            <div className="sync-code" title="在手机上输入此配对码">
              {status?.code}
            </div>
            <div className="sync-code-ttl">
              配对码 {fmtTtl(ttl)} 后自动刷新 · 一次性使用，每次同步后立即更换
            </div>
            <button
              type="button"
              className="btn sm"
              onClick={() => status && ctx.copy(status.code, "配对码")}
            >
              <Copy size={13} />
              复制配对码
            </button>
          </div>

          <div className="field">
            <label>电脑地址（手机端可手动输入）</label>
            <div className="sync-addr-list">
              {status && status.addresses.length > 0 ? (
                status.addresses.map((a) => (
                  <button
                    key={a}
                    type="button"
                    className="sync-addr"
                    title="点击复制"
                    onClick={() => ctx.copy(`http://${a}:${status.port}`, "电脑地址")}
                  >
                    {a}:{status.port}
                  </button>
                ))
              ) : (
                <span className="hint">未检测到局域网 IPv4 地址，请检查电脑的 Wi-Fi 连接。</span>
              )}
            </div>
            <div className="hint">
              在手机端打开「设置 → 手机同步」→「扫描电脑」→ 选择本机 → 输入上面的配对码。扫描不到时，可在手机端手动输入这里的地址（例如
              192.168.1.10:17895）。
            </div>
          </div>

          <div className="sync-wait">
            <RefreshCw size={14} className="spin" />
            等待手机发起连接… 请保持此页面开启，且电脑端保险库处于解锁状态。
          </div>

          {status?.lastSyncAt ? (
            <div className="ok-box">
              <CheckCircle2 size={16} />
              <div>
                上次同步：{formatDateTime(status.lastSyncAt)}
                {syncNote ? `（${syncNote}）` : ""}。合并结果已保存到当前保险库。
              </div>
            </div>
          ) : null}
          {status?.lastError ? (
            <div className="warn-box">
              <AlertTriangle size={16} />
              <div>{status.lastError}</div>
            </div>
          ) : null}
          {error ? (
            <div className="error-box">
              <AlertTriangle size={16} />
              <div className="break">{error}</div>
            </div>
          ) : null}

          <div className="row">
            <button type="button" className="btn" disabled={busy} onClick={() => void stop()}>
              <Unplug size={15} />
              停止同步
            </button>
          </div>
        </div>
      )}
    </div>
  );
}

// ---------------------------------------------------------------------------
// Android panel: discover the PC, enter the pairing code, sync over Wi-Fi
// ---------------------------------------------------------------------------

function PhoneSyncPanel({ ctx }: { ctx: SettingsCtx }) {
  const [pcs, setPcs] = useState<PcInfo[] | null>(null);
  const [scanning, setScanning] = useState(false);
  const [selected, setSelected] = useState<PcInfo | null>(null);
  const [manual, setManual] = useState("");
  const [code, setCode] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [done, setDone] = useState("");

  const scan = async () => {
    setScanning(true);
    setError("");
    setDone("");
    try {
      const mod = await import("../../android/sync");
      const list = (await mod.discoverPCs()) as PcInfo[];
      setPcs(list);
      if (list.length === 1) setSelected(list[0]);
      if (list.length === 0) {
        setError(
          "没有发现电脑。请确认电脑端已开启「设置 → 手机同步」、手机和电脑连接同一个 Wi-Fi，并允许 Windows 防火墙的「专用网络」访问；也可以在下方手动输入电脑地址。",
        );
      }
    } catch (e) {
      setError(errText(e));
    } finally {
      setScanning(false);
    }
  };

  const useManual = () => {
    const raw = manual.trim().replace(/^https?:\/\//i, "");
    const m = raw.match(/^([^:/\s]+)(?::(\d+))?$/);
    if (!m) {
      setError("请输入电脑地址，例如 192.168.1.10:17895");
      return;
    }
    const port = m[2] ? Number(m[2]) : 17895;
    if (!Number.isInteger(port) || port < 1 || port > 65535) {
      setError("端口无效，例如 192.168.1.10:17895");
      return;
    }
    setSelected({ host: m[1], port, name: "手动输入的电脑" });
    setError("");
    setDone("");
  };

  const normalizedCode = code.toUpperCase().replace(/[^0-9A-Z]/g, "");

  const doSync = async () => {
    if (!selected) return;
    if (normalizedCode.length !== 8) {
      setError("请输入电脑上显示的 8 位配对码（XXXX-XXXX）");
      return;
    }
    setBusy(true);
    setError("");
    setDone("");
    try {
      const ok = await ctx.flushSave();
      if (!ok) throw new Error("保存当前更改失败，请稍后重试");
      const mod = await import("../../android/sync");
      const remote = await mod.syncWithPc(selected.host, selected.port, normalizedCode, ctx.data);
      await ctx.onLanSyncData(remote);
      setDone("同步完成：已把本机与电脑的账号合并，并保存到本机。");
      setCode("");
    } catch (e) {
      setError(errText(e));
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="stack">
      <div>
        <h3>
          <Smartphone size={18} />
          手机同步（同一 Wi-Fi 直连）
        </h3>
        <div className="sub">
          让这台手机与电脑版 VaultBox 通过同一 Wi-Fi 直连同步。数据只在局域网内点对点传输，使用配对码协商出的临时密钥端到端加密，不经过任何服务器或互联网。
        </div>
      </div>

      <div className="set-card">
        <h4>① 找到电脑</h4>
        <div className="row wrap">
          <button type="button" className="btn primary" disabled={scanning} onClick={() => void scan()}>
            {scanning ? <RefreshCw size={15} className="spin" /> : <Search size={15} />}
            {scanning ? "正在扫描局域网…" : "扫描电脑"}
          </button>
          <span className="hint">先在电脑端打开「设置 → 手机同步」并点「开启手机同步」。</span>
        </div>

        {pcs && pcs.length > 0 ? (
          <div className="sync-pc-list">
            {pcs.map((p) => {
              const active = selected && selected.host === p.host && selected.port === p.port;
              return (
                <button
                  key={`${p.host}:${p.port}`}
                  type="button"
                  className={`sync-pc-item${active ? " active" : ""}`}
                  onClick={() => {
                    setSelected(p);
                    setError("");
                    setDone("");
                  }}
                >
                  <Monitor size={18} />
                  <span className="grow">
                    <span className="sync-pc-name">{p.name || "电脑"}</span>
                    <span className="sync-pc-addr">
                      {p.host}:{p.port}
                    </span>
                  </span>
                  {active ? <CheckCircle2 size={16} color="var(--accent-strong)" /> : null}
                </button>
              );
            })}
          </div>
        ) : null}

        <div className="field">
          <label htmlFor="sync-manual">扫描不到？手动输入电脑地址</label>
          <div className="field-row">
            <input
              id="sync-manual"
              className="input mono"
              value={manual}
              onChange={(e) => setManual(e.target.value)}
              placeholder="例如 192.168.1.10:17895"
              autoCapitalize="off"
              autoCorrect="off"
              spellCheck={false}
            />
            <button type="button" className="btn" onClick={useManual}>
              使用此地址
            </button>
          </div>
        </div>
      </div>

      {selected ? (
        <div className="set-card">
          <h4>② 输入电脑上的配对码</h4>
          <div className="sync-pc-item active" style={{ cursor: "default" }}>
            <Monitor size={18} />
            <span className="grow">
              <span className="sync-pc-name">{selected.name || "电脑"}</span>
              <span className="sync-pc-addr">
                {selected.host}:{selected.port}
              </span>
            </span>
          </div>
          <div className="field">
            <label htmlFor="sync-code">配对码（显示在电脑端「设置 → 手机同步」）</label>
            <input
              id="sync-code"
              className="input mono sync-code-input"
              value={code}
              onChange={(e) => setCode(e.target.value.toUpperCase().replace(/[^0-9A-Z-]/g, "").slice(0, 9))}
              placeholder="XXXX-XXXX"
              autoCapitalize="characters"
              autoCorrect="off"
              autoComplete="off"
              spellCheck={false}
              onKeyDown={(e) => {
                if (e.key === "Enter") void doSync();
              }}
            />
            <div className="hint">
              配对码 2 分钟内有效、一次性使用，每次同步后电脑端会自动更换；不区分大小写，横杠可省略。
            </div>
          </div>
          {error ? (
            <div className="error-box">
              <AlertTriangle size={16} />
              <div className="break">{error}</div>
            </div>
          ) : null}
          {done ? (
            <div className="ok-box">
              <CheckCircle2 size={16} />
              <div>{done}</div>
            </div>
          ) : null}
          <div className="row">
            <button
              type="button"
              className="btn primary"
              disabled={busy || normalizedCode.length !== 8}
              onClick={() => void doSync()}
            >
              {busy ? <RefreshCw size={15} className="spin" /> : <Wifi size={15} />}
              {busy ? "正在加密传输并合并…" : "开始同步"}
            </button>
          </div>
        </div>
      ) : null}

      {!selected && error ? (
        <div className="warn-box">
          <AlertTriangle size={16} />
          <div className="break">{error}</div>
        </div>
      ) : null}

      <div className="set-card">
        <h4>同步规则与安全说明</h4>
        <ul className="sync-steps">
          <li>电脑端和手机端都需要先解锁保险库；电脑端保险库锁定时会拒绝同步。</li>
          <li>同一账号两边都有修改时，保留更新时间较新的一份；两边各自新增的账号都会保留，不会互相覆盖。</li>
          <li>传输内容用配对码派生的临时密钥（Argon2id + XChaCha20-Poly1305）加密并校验，配对码不通过网络发送。</li>
          <li>请只在你自己信任的家庭 / 个人 Wi-Fi 下使用；同步完成后可在电脑端停止同步，手机会立即断开。</li>
        </ul>
      </div>
    </div>
  );
}

export function SyncTab({ ctx }: { ctx: SettingsCtx }) {
  if (runtime === "android") return <PhoneSyncPanel ctx={ctx} />;
  return <DesktopSyncPanel ctx={ctx} />;
}
