import { useCallback, useEffect, useState } from "react";
import {
  AlertTriangle,
  CheckCircle2,
  Clock,
  Copy,
  ExternalLink,
  FolderOpen,
  Globe,
  Keyboard,
  LogIn,
  Monitor,
  Play,
  Power,
  Puzzle,
  RefreshCw,
  RotateCcw,
  Save,
  ShieldAlert,
  ShieldCheck,
  Sparkles,
} from "lucide-react";
import { api, errText, isTauriRuntime } from "../../api";
import type { AutofillBridgeStatus, AutostartStatus, DesktopAutofillStatus } from "../../types";
import { DEFAULT_DESKTOP_HOTKEY, formatDateTime, normalizeDesktopHotkey, relativeTime } from "../../utils";
import type { SettingsCtx } from "./common";
import { updateSettings } from "./common";

function bridgeConnectedRecently(iso: string | null): boolean {
  if (!iso) return false;
  const t = new Date(iso).getTime();
  return Number.isFinite(t) && Date.now() - t < 90_000;
}

function hotkeyFromKeyEvent(e: KeyboardEvent): { ok: true; value: string } | { ok: false; reason: string } {
  const mods: string[] = [];
  if (e.ctrlKey) mods.push("Ctrl");
  if (e.altKey) mods.push("Alt");
  if (e.shiftKey) mods.push("Shift");
  if (e.metaKey) mods.push("Win");
  const code = e.code || "";
  let key = "";
  if (/^Key[A-Z]$/.test(code)) key = code.slice(3);
  else if (/^Digit[0-9]$/.test(code)) key = code.slice(5);
  else if (/^F([1-9]|1\d|2[0-4])$/.test(code)) key = code;
  else if (/^[a-zA-Z0-9]$/.test(e.key)) key = e.key.toUpperCase();
  else if (/^F([1-9]|1\d|2[0-4])$/i.test(e.key)) key = e.key.toUpperCase();
  if (!key) return { ok: false, reason: "不支持的按键：主按键仅支持 A–Z、0–9 或 F1–F24" };
  if (!mods.length) return { ok: false, reason: "快捷键至少需要包含一个修饰键（Ctrl / Alt / Shift / Win）" };
  return { ok: true, value: [...mods, key].join("+") };
}

export function AutofillTab({ ctx }: { ctx: SettingsCtx }) {
  const { data, commit, pushToast } = ctx;
  const s = data.settings;
  const [status, setStatus] = useState<AutofillBridgeStatus | null>(null);
  const [statusErr, setStatusErr] = useState("");
  const [busy, setBusy] = useState(false);
  const [autostart, setAutostart] = useState<AutostartStatus | null>(null);
  const [autostartErr, setAutostartErr] = useState("");
  const [autostartBusy, setAutostartBusy] = useState(false);
  const [deskStatus, setDeskStatus] = useState<DesktopAutofillStatus | null>(null);
  const [deskBusy, setDeskBusy] = useState(false);
  const [elevateBusy, setElevateBusy] = useState(false);
  const [elevateErr, setElevateErr] = useState("");
  const [hotkeyRecording, setHotkeyRecording] = useState(false);
  const [hotkeyErr, setHotkeyErr] = useState("");

  const refresh = useCallback(async () => {
    try {
      const st = await api.autofillBridgeStatus();
      setStatus(st);
      setStatusErr("");
    } catch (e) {
      setStatusErr(errText(e));
    }
    try {
      setAutostart(await api.autostartGet());
      setAutostartErr("");
    } catch (e) {
      setAutostartErr(errText(e));
    }
    try {
      setDeskStatus(await api.desktopAutofillStatus());
    } catch {
      /* status is informational; retry on next poll */
    }
  }, []);

  const toggleAutostart = async (enabled: boolean) => {
    setAutostartBusy(true);
    setAutostartErr("");
    try {
      const st = await api.autostartSet(enabled);
      setAutostart(st);
      pushToast(
        "ok",
        st.enabled
          ? "已开启开机自启：登录 Windows 后 VaultBox 会自动在系统托盘启动"
          : "已关闭开机自启",
      );
    } catch (e) {
      const msg = errText(e);
      setAutostartErr(msg);
      pushToast("err", `设置开机自启失败：${msg}`);
    } finally {
      setAutostartBusy(false);
    }
  };

  const toggleDesktopAutofill = async (enabled: boolean) => {
    commit((d) => updateSettings(d, { desktopAutofillEnabled: enabled }));
    try {
      setDeskStatus(await api.desktopAutofillSetEnabled(enabled));
    } catch {
      /* the shell prefs effect will sync it again */
    }
  };

  const applyHotkey = useCallback(
    async (raw: string) => {
      const canonical = normalizeDesktopHotkey(raw);
      setHotkeyErr("");
      setHotkeyRecording(false);
      commit((d) => updateSettings(d, { desktopHotkey: canonical }));
      if (!isTauriRuntime) {
        pushToast("ok", `桌面自动填充快捷键已设为 ${canonical}（保存在保险库中，在桌面版生效）`);
        return;
      }
      try {
        await api.desktopAutofillSetHotkey(canonical);
        await new Promise((r) => setTimeout(r, 220));
        const st = await api.desktopAutofillStatus();
        setDeskStatus(st);
        if (st.hotkeyRegistered) {
          pushToast("ok", `桌面自动填充快捷键已设为 ${st.hotkey}`);
        } else if (st.lastError) {
          pushToast("err", st.lastError);
        }
      } catch (e) {
        setHotkeyErr(errText(e));
        pushToast("err", `设置快捷键失败：${errText(e)}`);
      }
    },
    [commit, pushToast],
  );

  useEffect(() => {
    if (!hotkeyRecording) return;
    const onKeyDown = (ev: KeyboardEvent) => {
      ev.preventDefault();
      ev.stopPropagation();
      if (["Control", "Alt", "Shift", "Meta", "AltGraph", "CapsLock", "OS"].includes(ev.key)) return;
      if (ev.key === "Escape" && !ev.ctrlKey && !ev.altKey && !ev.shiftKey && !ev.metaKey) {
        setHotkeyRecording(false);
        setHotkeyErr("");
        return;
      }
      const res = hotkeyFromKeyEvent(ev);
      if (!res.ok) {
        setHotkeyErr(res.reason);
        return;
      }
      void applyHotkey(res.value);
    };
    window.addEventListener("keydown", onKeyDown, true);
    return () => window.removeEventListener("keydown", onKeyDown, true);
  }, [hotkeyRecording, applyHotkey]);

  const restartElevated = async () => {
    setElevateBusy(true);
    setElevateErr("");
    try {
      await api.desktopAutofillRestartElevated();
      pushToast("info", "正在以管理员身份重新启动 VaultBox，请在弹出的 Windows 确认框中点击「是」…");
      try {
        await api.exitApp();
      } catch {
        /* the app exits while the invoke is in flight */
      }
    } catch (e) {
      setElevateErr(errText(e));
      setElevateBusy(false);
    }
  };

  const testDesktopFill = async () => {
    setDeskBusy(true);
    try {
      await api.desktopAutofillTrigger();
    } catch (e) {
      pushToast("err", errText(e));
    } finally {
      setDeskBusy(false);
      try {
        setDeskStatus(await api.desktopAutofillStatus());
      } catch {
        /* ignore */
      }
    }
  };

  useEffect(() => {
    void refresh();
    const timer = window.setInterval(() => void refresh(), 3000);
    return () => window.clearInterval(timer);
  }, [refresh]);

  const install = async () => {
    setBusy(true);
    setStatusErr("");
    try {
      const st = await api.autofillInstallBridge();
      setStatus(st);
      pushToast("ok", "本机桥接已注册，浏览器扩展文件已导出");
    } catch (e) {
      const msg = errText(e);
      setStatusErr(msg);
      pushToast("err", `注册失败：${msg}`);
    } finally {
      setBusy(false);
    }
  };

  const openExtDir = async () => {
    try {
      await api.autofillOpenExtensionDir();
    } catch (e) {
      pushToast("err", errText(e));
    }
  };

  const openExtensionsPage = async (browser: "edge" | "chrome") => {
    try {
      await api.autofillOpenExtensionsPage(browser);
    } catch (e) {
      pushToast("err", errText(e));
    }
  };

  const supported = isTauriRuntime && (status?.supported ?? true);
  const registered = !!status && (status.registeredChrome || status.registeredEdge);
  const installedOk = !!status && status.manifestOk && registered && status.extensionReady;
  const connected = bridgeConnectedRecently(status?.lastBridgeAt ?? null);

  return (
    <>
      <div>
        <h3>
          <Sparkles size={17} />
          浏览器自动填充与改密检测
        </h3>
        <div className="sub">
          在 Chrome / Edge 中安装 VaultBox 扩展后，登录网站时会按网址域名精确匹配并自动填入已保存的账号密码；
          当你在网站上修改密码成功后，VaultBox 会自动更新对应账号的新密码，并把旧密码保存在「密码历史」中，可在页面通知里一键撤销。
          扩展与 VaultBox 只通过本机命名管道通信，不开放网络端口，也不访问互联网。
        </div>
      </div>

      <div className="set-card">
        <div className="set-row">
          <div className="grow">
            <div className="t">启用浏览器自动填充</div>
            <div className="s">
              关闭后，扩展不会读取或更新任何账号（扩展仍会显示“已关闭”）。仅对已保存的账号生效，按域名精确匹配（www. 前缀视为同一站点）。
            </div>
          </div>
          <label className="checkbox" style={{ flexShrink: 0 }}>
            <input
              type="checkbox"
              checked={s.autofillEnabled}
              onChange={(e) =>
                commit((d) => updateSettings(d, { autofillEnabled: e.target.checked }))
              }
            />
            {s.autofillEnabled ? "已开启" : "已关闭"}
          </label>
        </div>
        <div className="divider" />
        <div className="set-row">
          <div className="grow">
            <div className="t">登录成功后自动保存 / 更新账号</div>
            <div className="s">
              只有在网站确认登录成功后才会保存：同一网站（域名）且同一用户名会更新密码并保留旧密码到「密码历史」；
              新用户名会新建账号并按网站自动分类；密码未变化时不打扰。仅提交、登录失败、验证码/两步验证页面都不会保存。
            </div>
          </div>
          <label className="checkbox" style={{ flexShrink: 0 }}>
            <input
              type="checkbox"
              checked={s.loginSaveEnabled}
              onChange={(e) =>
                commit((d) => updateSettings(d, { loginSaveEnabled: e.target.checked }))
              }
            />
            {s.loginSaveEnabled ? "已开启" : "已关闭"}
          </label>
        </div>
        <div className="divider" />
        <div className="set-row">
          <div className="grow">
            <div className="t">后台保持解锁</div>
            <div className="s">
              切换到其他窗口或最小化到托盘后，保险库在设定时间内仍保持解锁，扩展可继续填充和更新密码；超时后自动锁定并清除内存中的数据密钥。锁屏或退出时立即锁定。
            </div>
          </div>
          <select
            className="select"
            value={s.backgroundUnlockMinutes}
            onChange={(e) =>
              commit((d) =>
                updateSettings(d, { backgroundUnlockMinutes: Number(e.target.value) }),
              )
            }
          >
            <option value={1}>1 分钟</option>
            <option value={5}>5 分钟</option>
            <option value={15}>15 分钟</option>
            <option value={30}>30 分钟</option>
          </select>
        </div>
        <div className="divider" />
        <div className="set-row">
          <div className="grow">
            <div className="t">关闭窗口时最小化到系统托盘</div>
            <div className="s">
              点击窗口关闭按钮后，VaultBox 继续在托盘运行（否则退出后扩展无法填充）。在托盘图标右键菜单选择「退出 VaultBox」可完全退出；右键菜单也可以随时锁定保险库。
            </div>
          </div>
          <label className="checkbox" style={{ flexShrink: 0 }}>
            <input
              type="checkbox"
              checked={s.closeToTray}
              onChange={(e) =>
                commit((d) => updateSettings(d, { closeToTray: e.target.checked }))
              }
            />
            {s.closeToTray ? "已开启" : "已关闭"}
          </label>
        </div>
      </div>

      <div>
        <h3>
          <Power size={17} />
          开机自启与桌面软件自动填充
        </h3>
        <div className="sub">
          开机自启只写入当前用户的 Windows 启动项，可随时关闭；桌面软件自动填充通过全局快捷键或托盘菜单触发，只在本机使用 Windows UI Automation 填写标准输入框（QQ 等自绘密码框会在确认焦点后模拟键盘键入密码），不安装键盘钩子、不记录键盘、不改动任何软件或系统设置。
        </div>
      </div>

      <div className="set-card">
        <div className="set-row">
          <div className="grow">
            <div className="t">
              <LogIn size={14} style={{ verticalAlign: "-2px", marginRight: 5 }} />
              Windows 开机自启（登录后自动在系统托盘启动）
            </div>
            <div className="s">
              {!isTauriRuntime
                ? "仅在桌面应用版（VaultBox.exe）中可用；当前网页本地服务模式下不修改系统启动项。"
                : autostart?.supported === false
                  ? "当前系统不支持开机自启。"
                  : autostart?.enabled
                    ? `已开启：登录 Windows 后自动启动 ${autostart?.exePath || "VaultBox.exe"} --autostart（隐藏到系统托盘，不弹出窗口）。关闭后只移除 VaultBox 这一条启动项。`
                    : "开启后，登录 Windows 时 VaultBox 会自动隐藏启动到系统托盘；想退出请在托盘图标右键选择「退出 VaultBox」。"}
              {autostart?.supported && !autostart?.enabled && autostart?.value ? (
                <div className="hint">
                  当前启动项指向其他路径：<span className="mono break">{autostart.value}</span>
                  （开启一次即可更新为当前程序）
                </div>
              ) : null}
              {autostartErr ? (
                <div className="error-box" style={{ marginTop: 8 }}>
                  <AlertTriangle size={15} />
                  <div className="break">{autostartErr}</div>
                </div>
              ) : null}
            </div>
          </div>
          <label className="checkbox" style={{ flexShrink: 0 }}>
            <input
              type="checkbox"
              checked={!!autostart?.enabled}
              disabled={!isTauriRuntime || autostartBusy || autostart?.supported === false}
              onChange={(e) => void toggleAutostart(e.target.checked)}
            />
            {autostartBusy ? "处理中…" : autostart?.enabled ? "已开启" : "已关闭"}
          </label>
        </div>
        <div className="divider" />
        <div className="set-row">
          <div className="grow">
            <div className="t">
              <Monitor size={14} style={{ verticalAlign: "-2px", marginRight: 5 }} />
              启用桌面软件自动填充（全局快捷键 {deskStatus?.hotkey || s.desktopHotkey || DEFAULT_DESKTOP_HOTKEY} + 托盘菜单）
            </div>
            <div className="s">
              在任意桌面软件窗口按 <span className="mono">{deskStatus?.hotkey || s.desktopHotkey || DEFAULT_DESKTOP_HOTKEY}</span>
              ，或右键托盘图标选择「填充当前桌面程序」：按前台程序的 exe 文件名匹配账号（在账号编辑页的「桌面软件自动填充」中绑定；未绑定时按网址品牌自动匹配），填入用户名和密码；修改密码表单只填入当前密码。不使用键盘钩子或按键记录，标准
              Win32 / WinForms / WPF 及部分 Electron 输入框可用；QQ 等程序自绘的密码框（例如 QQ 的「账密登录」）会在确认焦点落在该程序的输入框后，模拟键盘键入用户名和密码（仅支持由英文、数字和常见符号组成的密码，且不会自动点击登录）。游戏、完全自绘且无法聚焦输入框的界面、需要管理员权限的程序（Windows UIPI 限制）无法填充。
            </div>
            {deskStatus?.enabled && deskStatus?.supported && !deskStatus?.hotkeyRegistered ? (
              <div className="warn-box" style={{ marginTop: 8 }}>
                <AlertTriangle size={15} />
                <div className="break">
                  {deskStatus.lastError ||
                    `全局快捷键 ${deskStatus.hotkey} 暂未注册（可能被其他程序或系统占用），可在下方更换快捷键，或使用托盘菜单「填充当前桌面程序」。`}
                </div>
              </div>
            ) : null}
          </div>
          <label className="checkbox" style={{ flexShrink: 0 }}>
            <input
              type="checkbox"
              checked={s.desktopAutofillEnabled}
              onChange={(e) => void toggleDesktopAutofill(e.target.checked)}
            />
            {s.desktopAutofillEnabled ? "已开启" : "已关闭"}
          </label>
        </div>
        <div className="divider" />
        <div className="set-row">
          <div className="grow">
            <div className="t">
              <Keyboard size={14} style={{ verticalAlign: "-2px", marginRight: 5 }} />
              全局快捷键（自定义）
            </div>
            <div className="s">
              {!isTauriRuntime
                ? `当前快捷键：${s.desktopHotkey || DEFAULT_DESKTOP_HOTKEY}（保存在保险库中，在桌面应用版 VaultBox.exe 生效）。`
                : !s.desktopAutofillEnabled
                  ? `当前设置：${s.desktopHotkey || DEFAULT_DESKTOP_HOTKEY}（桌面软件自动填充已关闭，快捷键暂未注册）。`
                  : deskStatus?.hotkeyRegistered
                    ? `已生效：${deskStatus.hotkey}。在目标软件窗口按下该组合键即可触发桌面软件自动填充。`
                    : `快捷键 ${deskStatus?.hotkey || s.desktopHotkey || DEFAULT_DESKTOP_HOTKEY} 尚未生效（可能被其他程序或系统占用），请换一个组合。`}
              <br />
              点击右侧按钮后直接按下新的组合键：修饰键（Ctrl / Alt / Shift / Win 至少一个）+ 主按键（A–Z、0–9 或 F1–F24），Esc 取消。改动后托盘菜单文字会同步更新。
            </div>
            {hotkeyErr ? (
              <div className="error-box" style={{ marginTop: 8 }}>
                <AlertTriangle size={15} />
                <div className="break">{hotkeyErr}</div>
              </div>
            ) : null}
          </div>
          <div className="row" style={{ gap: 8, flexShrink: 0 }}>
            <button
              type="button"
              className={`btn ${hotkeyRecording ? "primary" : ""}`}
              onClick={() => {
                setHotkeyErr("");
                setHotkeyRecording((r) => !r);
              }}
            >
              <Keyboard size={14} />
              {hotkeyRecording ? "请按下新快捷键…（Esc 取消）" : s.desktopHotkey || DEFAULT_DESKTOP_HOTKEY}
            </button>
            {(s.desktopHotkey || DEFAULT_DESKTOP_HOTKEY) !== DEFAULT_DESKTOP_HOTKEY ? (
              <button
                type="button"
                className="btn"
                title={`恢复默认快捷键 ${DEFAULT_DESKTOP_HOTKEY}`}
                onClick={() => void applyHotkey(DEFAULT_DESKTOP_HOTKEY)}
              >
                <RotateCcw size={14} />
                默认
              </button>
            ) : null}
          </div>
        </div>
        <div className="divider" />
        <div className="set-row">
          <div className="grow">
            <div className="t">
              <Keyboard size={14} style={{ verticalAlign: "-2px", marginRight: 5 }} />
              最近前台程序与填充测试
            </div>
            <div className="s">
              {!isTauriRuntime
                ? "桌面软件自动填充仅在桌面应用版（VaultBox.exe）中可用。"
                : deskStatus?.hotkeyRegistered
                  ? `全局快捷键 ${deskStatus.hotkey} 已生效。`
                  : s.desktopAutofillEnabled
                    ? `全局快捷键 ${deskStatus?.hotkey || s.desktopHotkey || DEFAULT_DESKTOP_HOTKEY} 尚未生效（可能被其他程序占用），请更换快捷键或使用托盘菜单。`
                    : "桌面软件自动填充已关闭：快捷键已注销，托盘菜单也会提示先开启。"}{" "}
              最近记录的桌面程序：
              {deskStatus?.lastForeground?.exe
                ? `${deskStatus.lastForeground.exe}${
                    deskStatus.lastForeground.title ? " · " + deskStatus.lastForeground.title : ""
                  }`
                : "暂无（切换到目标软件后会自动记录）"}
              。
            </div>
            <div className="hint">
              测试方法：先切换到目标桌面软件的登录窗口（QQ 等自绘密码框请保持在「账密登录」页，不要切到扫码/短信登录），再打开 VaultBox 点击右侧按钮（会填充刚才的前台程序）；填充后输入框会立即出现账号和密码，检查无误后由你点击登录。
            </div>
          </div>
          <button
            type="button"
            className="btn"
            disabled={!isTauriRuntime || deskBusy || !s.desktopAutofillEnabled}
            onClick={() => void testDesktopFill()}
          >
            <Play size={14} />
            {deskBusy ? "正在填充…" : "填充上一个前台程序"}
          </button>
        </div>
        <div className="divider" />
        <div className="set-row">
          <div className="grow">
            <div className="t">
              <ShieldAlert size={14} style={{ verticalAlign: "-2px", marginRight: 5 }} />
              管理员权限程序（如雷神加速器、游戏客户端）
            </div>
            <div className="s">
              {!isTauriRuntime
                ? "以管理员身份重新启动仅在桌面应用版（VaultBox.exe）中可用。"
                : deskStatus?.elevated
                  ? "当前 VaultBox 已以管理员身份运行：可以直接自动填充雷神加速器等以管理员身份运行的程序，普通程序同样可以填充。"
                  : "雷神加速器等程序以管理员身份运行，Windows 会阻止普通权限的 VaultBox 读取或填充它们。点击右侧按钮会弹出 UAC 确认并以管理员身份重新启动 VaultBox（重启后保险库会重新锁定；退出后不会继续保持管理员身份）。"}
            </div>
            {elevateErr ? (
              <div className="error-box" style={{ marginTop: 8 }}>
                <AlertTriangle size={15} />
                <div className="break">{elevateErr}</div>
              </div>
            ) : null}
          </div>
          {isTauriRuntime && !deskStatus?.elevated ? (
            <button
              type="button"
              className="btn"
              disabled={elevateBusy}
              onClick={() => void restartElevated()}
            >
              <ShieldAlert size={14} />
              {elevateBusy ? "正在请求权限…" : "以管理员身份重新启动"}
            </button>
          ) : null}
        </div>
        <div className="divider" />
        <div className="set-row">
          <div className="grow">
            <div className="t">
              <Save size={14} style={{ verticalAlign: "-2px", marginRight: 5 }} />
              桌面软件改密后的同步
            </div>
            <div className="s">
              Windows UI Automation
              出于安全不会向其他程序暴露密码框里的内容，因此桌面软件内修改密码后不会自动回写保险库；请在 VaultBox
              账号编辑页手动更新密码（旧密码会进入密码历史），下次填充即使用新密码。
            </div>
          </div>
        </div>
      </div>

      <div>
        <h3>
          <Puzzle size={17} />
          安装浏览器扩展（Chrome / Edge）
        </h3>
        <div className="sub">
          扩展以「加载解压缩的扩展」方式安装，不上架应用商店、不需要联网。只需注册一次本机桥接，之后更新 VaultBox 时会自动刷新桥接路径（再次点击注册可同时更新导出的扩展文件）。
        </div>
      </div>

      {!supported ? (
        <div className="info-box">
          <AlertTriangle size={16} />
          <div>
            浏览器扩展桥接只在桌面应用版（VaultBox.exe）中可用。当前是网页本地服务模式；这里保存的设置仍会随保险库同步到桌面版。
          </div>
        </div>
      ) : (
        <div className="set-card">
          {statusErr ? (
            <div className="error-box">
              <AlertTriangle size={16} />
              <div className="break">{statusErr}</div>
            </div>
          ) : null}

          {installedOk ? (
            <div className="ok-box">
              <CheckCircle2 size={16} />
              <div>
                本机桥接已注册（{status?.registeredChrome ? "Chrome" : ""}
                {status?.registeredChrome && status?.registeredEdge ? " / " : ""}
                {status?.registeredEdge ? "Edge" : ""}），扩展文件已导出。
                {connected ? (
                  <>
                    {" "}
                    扩展已连接：{formatDateTime(status?.lastBridgeAt)}（{relativeTime(status?.lastBridgeAt)}）。
                  </>
                ) : (
                  <> 尚未检测到扩展连接——请按下方步骤在浏览器中加载扩展。</>
                )}
              </div>
            </div>
          ) : (
            <div className="warn-box">
              <AlertTriangle size={16} />
              <div>
                尚未完成本机桥接注册或扩展文件缺失。点击下面的「注册桥接并导出扩展」，然后按步骤在浏览器中加载扩展。
              </div>
            </div>
          )}

          <div className="set-row">
            <div className="grow">
              <div className="t">VaultBox 程序路径</div>
              <div className="s mono break" style={{ userSelect: "text" }}>
                {status?.exePath || "—"}
              </div>
            </div>
          </div>
          <div className="set-row">
            <div className="grow">
              <div className="t">本机桥接清单（Chrome / Edge 读取）</div>
              <div className="s mono break" style={{ userSelect: "text" }}>
                {status?.manifestPath || "—"}
              </div>
            </div>
          </div>
          <div className="set-row">
            <div className="grow">
              <div className="t">扩展文件夹（加载解压缩的扩展时选择此文件夹）</div>
              <div className="s mono break" style={{ userSelect: "text" }}>
                {status?.extensionDir || "—"}
              </div>
            </div>
            <button
              type="button"
              className="btn sm"
              title="复制扩展文件夹路径"
              onClick={() => ctx.copy(status?.extensionDir ?? "", "扩展文件夹路径")}
            >
              <Copy size={14} />
              复制
            </button>
          </div>
          <div className="set-row">
            <div className="grow">
              <div className="t">最近一次扩展连接</div>
              <div className="s">
                {status?.lastBridgeAt
                  ? `${formatDateTime(status.lastBridgeAt)}（${relativeTime(status.lastBridgeAt)}）`
                  : "尚未收到扩展请求"}
              </div>
            </div>
            <button
              type="button"
              className="btn sm"
              title="刷新桥接状态"
              onClick={() => void refresh()}
            >
              <RefreshCw size={14} />
              刷新
            </button>
          </div>

          <div className="row wrap" style={{ gap: 8 }}>
            <button
              type="button"
              className="btn primary"
              disabled={busy}
              onClick={() => void install()}
            >
              <ShieldCheck size={15} />
              {busy
                ? "正在注册…"
                : installedOk
                  ? "重新注册并更新扩展文件"
                  : "注册桥接并导出扩展"}
            </button>
            <button type="button" className="btn" onClick={() => void openExtDir()}>
              <FolderOpen size={15} />
              打开扩展文件夹
            </button>
            <button
              type="button"
              className="btn"
              onClick={() => void openExtensionsPage("edge")}
            >
              <ExternalLink size={15} />
              打开 Edge 扩展页
            </button>
            <button
              type="button"
              className="btn"
              onClick={() => void openExtensionsPage("chrome")}
            >
              <ExternalLink size={15} />
              打开 Chrome 扩展页
            </button>
          </div>

          <ol className="hint" style={{ margin: 0, paddingLeft: 20, lineHeight: 1.85 }}>
            <li>
              点击「注册桥接并导出扩展」（只需一次），VaultBox 会写入当前用户的 Chrome / Edge 本机桥接注册项，并把扩展文件导出到上面的文件夹。
            </li>
            <li>
              在 Edge 地址栏打开 <span className="mono">edge://extensions</span>（或在 Chrome 打开{" "}
              <span className="mono">chrome://extensions</span>），开启「开发人员模式」。
            </li>
            <li>
              点击「加载解压缩的扩展」，选择上面的扩展文件夹（文件夹内应能看到{" "}
              <span className="mono">manifest.json</span>）。
            </li>
            <li>
              打开任意网站的登录页：VaultBox 会按网址域名精确匹配已保存的账号并自动填充；同一域名有多个账号时，页面右下角会显示 VaultBox
              提示条，可一键切换账号。若保险库已锁定，提示条会引导你打开 VaultBox 解锁。
            </li>
            <li>
              在网站上修改密码成功后，VaultBox 会自动更新对应账号并把旧密码存入「密码历史」；页面右上角的通知条可在发现误判时点击「撤销」恢复旧密码。
            </li>
            <li>
              在网站上登录成功后（仅限网站确认登录成功，提交中/登录失败/验证码页面不会保存），VaultBox
              会自动保存或更新账号：同一网站且同一用户名会更新密码并保留旧密码，新用户名会新建账号并按网站自动分类（游戏、邮箱、社交、金融、购物等）；页面右上角会弹出「保存成功」提示，更新时同样可点「撤销」。
            </li>
          </ol>
          <div className="hint">
            <Globe size={13} style={{ verticalAlign: "-2px", marginRight: 4 }} />
            提示：Chrome / Edge 重新打开后可能提示「已停用开发者模式运行的扩展」，选择保留即可。VaultBox
            未运行时扩展无法连接，先启动 VaultBox 并解锁。更多细节见扩展弹窗。
          </div>
        </div>
      )}

      <div className="set-card" style={{ background: "transparent" }}>
        <div className="set-row" style={{ paddingTop: 0, paddingBottom: 0 }}>
          <Clock size={15} style={{ flexShrink: 0, color: "var(--muted)" }} />
          <div className="grow">
            <div className="s">
              密码历史的读取与撤销：打开账号编辑页即可查看并复制旧密码；改密自动更新的撤销入口在浏览器页面的通知条上（本次运行期间有效；应用重启后仍保留旧密码在历史中）。
            </div>
          </div>
        </div>
      </div>
    </>
  );
}
