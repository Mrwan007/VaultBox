import { useEffect, useState, type FormEvent } from "react";
import {
  Archive,
  Check,
  ChevronRight,
  Copy,
  FolderOpen,
  KeyRound,
  ShieldCheck,
} from "lucide-react";
import { api, errText, isAndroidRuntime } from "../api";
import type { CreateResult, VaultData } from "../types";
import { folderName, normalizeVaultData, uid } from "../utils";
import { ErrorBox, PasswordInput, StrengthBar, type ToastKind } from "./ui";
import { BrandMark } from "./BrandMark";

const MIN_LEN = 10;

function StepDots({ step }: { step: 1 | 2 | 3 }) {
  const items = (
    [
      { n: 1, label: "设置主密码" },
      { n: 2, label: "保存恢复密钥" },
      { n: 3, label: "首次备份" },
    ] as const
  ).filter((it) => !isAndroidRuntime || it.n < 3);
  return (
    <div className="steps">
      {items.map((it, i) => (
        <div key={it.n} style={{ display: "flex", alignItems: "center", gap: 8, flex: i < items.length - 1 ? 1 : undefined }}>
          <div
            className={`step ${step === it.n ? "active" : ""} ${step > it.n ? "done" : ""}`}
            style={{ whiteSpace: "nowrap" }}
          >
            <span className="step-dot">{step > it.n ? <Check size={13} /> : it.n}</span>
            <span>{it.label}</span>
          </div>
          {i < items.length - 1 ? <div className="step-line" /> : null}
        </div>
      ))}
    </div>
  );
}

export function SetupWizard(props: {
  onDone: (data: VaultData) => void;
  pushToast: (kind: ToastKind, text: string) => void;
}) {
  const { onDone, pushToast } = props;
  const [step, setStep] = useState<1 | 2 | 3>(1);
  const [vaultName, setVaultName] = useState("我的保险库");
  const [password, setPassword] = useState("");
  const [confirm, setConfirm] = useState("");
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  const [created, setCreated] = useState<CreateResult | null>(null);
  const [savedConfirm, setSavedConfirm] = useState(false);
  const [copiedKey, setCopiedKey] = useState(false);

  const [defaultDir, setDefaultDir] = useState("");
  const [targetDir, setTargetDir] = useState("");
  const [backupError, setBackupError] = useState("");

  useEffect(() => {
    if (isAndroidRuntime) return;
    api
      .defaultBackupDir()
      .then((dir) => {
        setDefaultDir(dir);
        setTargetDir((cur) => cur || dir);
      })
      .catch(() => undefined);
  }, []);

  const submitStep1 = async (e?: FormEvent) => {
    e?.preventDefault();
    setError("");
    if ([...password].length < MIN_LEN) {
      setError(`主密码至少需要 ${MIN_LEN} 个字符`);
      return;
    }
    if (password !== confirm) {
      setError("两次输入的主密码不一致");
      return;
    }
    setBusy(true);
    try {
      const res = await api.createVault(vaultName, password);
      setCreated(res);
      setPassword("");
      setConfirm("");
      setStep(2);
    } catch (err) {
      setError(errText(err));
    } finally {
      setBusy(false);
    }
  };

  const copyRecoveryKey = async () => {
    if (!created) return;
    try {
      await api.copySecret(created.recoveryKey, 60);
      setCopiedKey(true);
      window.setTimeout(() => setCopiedKey(false), 2000);
      pushToast("ok", "恢复密钥已复制，60 秒后自动从剪贴板清除");
    } catch (err) {
      pushToast("err", `复制失败：${errText(err)}`);
    }
  };

  const pickFolder = async () => {
    try {
      const dir = await api.pickFolder("选择首次备份的文件夹（建议 U 盘或移动硬盘）");
      if (dir) setTargetDir(dir);
    } catch (err) {
      pushToast("err", errText(err));
    }
  };

  const finish = async (withBackup: boolean) => {
    if (!created) return;
    setError("");
    setBackupError("");
    const data = normalizeVaultData(created.data);
    if (!withBackup || !targetDir.trim()) {
      pushToast("info", "已跳过首次备份。请尽快在「设置 → 备份与恢复」中配置本地备份目标。");
      onDone(data);
      return;
    }
    setBusy(true);
    try {
      const dir = targetDir.trim();
      data.settings.backupTargets = [
        { id: uid("bt"), label: folderName(dir), path: dir, enabled: true },
      ];
      data.settings.autoBackup = true;
      await api.saveVault(data);
      const summary = await api.runBackup(dir, data.settings.backupRetention);
      data.settings.lastBackupAt = summary.createdAt;
      await api.saveVault(data);
      pushToast("ok", `首次备份已完成：${summary.name}`);
      onDone(data);
    } catch (err) {
      setBusy(false);
      const msg = errText(err);
      setBackupError(
        `首次备份未完成：${msg}。请确认目标文件夹可写（U 盘/移动硬盘已连接），可以重新选择文件夹再试，或暂时跳过，稍后在设置中备份。`,
      );
    }
  };

  return (
    <div className="auth-screen">
      <div className="auth-card wide" style={{ maxWidth: 580 }}>
        <div className="auth-brand">
          <BrandMark />
          <h1>欢迎使用 VaultBox</h1>
          <p>
            {isAndroidRuntime
              ? "本地加密 · 离线运行 · 局域网直连同步"
              : "纯本地 · 离线运行 · 不联网的账号密码保险箱"}
          </p>
        </div>
        <StepDots step={step} />

        {step === 1 ? (
          <form className="auth-form" onSubmit={submitStep1}>
            <div className="auth-title">创建你的保险库</div>
            <div className="auth-sub">
              {isAndroidRuntime
                ? "数据只保存在这台手机应用私有目录的一枚加密文件中。VaultBox 不会上传到任何服务器；只有你在「设置 → 手机同步」中主动开启时，才会在同一 Wi-Fi 下与你的电脑直连同步。"
                : "数据只保存在这台电脑上的一枚加密文件中。VaultBox 不会上传、同步或联网检查任何内容。"}
            </div>
            <div className="field">
              <label htmlFor="setup-vault-name">保险库名称</label>
              <input
                id="setup-vault-name"
                className="input"
                value={vaultName}
                maxLength={40}
                placeholder="例如：我的保险库"
                onChange={(e) => setVaultName(e.target.value)}
                autoFocus
              />
            </div>
            <div className="field">
              <label htmlFor="setup-pw">主密码</label>
              <PasswordInput
                name="setup-pw"
                value={password}
                onChange={setPassword}
                placeholder={`至少 ${MIN_LEN} 个字符，推荐 4 个以上随机单词或 16 位以上混合密码`}
                onEnter={() => void submitStep1()}
              />
              <StrengthBar password={password} />
            </div>
            <div className="field">
              <label htmlFor="setup-pw2">确认主密码</label>
              <PasswordInput
                name="setup-pw2"
                value={confirm}
                onChange={setConfirm}
                placeholder="再次输入主密码"
                onEnter={() => void submitStep1()}
              />
            </div>
            {error ? <ErrorBox>{error}</ErrorBox> : null}
            <div className="warn-box">
              <ShieldCheck size={16} />
              <div>
                主密码是解密数据的唯一钥匙，<b>无法找回、无法重置</b>。请务必牢记，并在下一步妥善保存恢复密钥。忘记主密码时，只能凭恢复密钥或备份文件恢复。
              </div>
            </div>
            <button type="submit" className="btn primary lg block" disabled={busy}>
              {busy ? "正在创建并加密保险库…（Argon2id 密钥派生）" : "创建保险库"}
              {!busy ? <ChevronRight size={17} /> : null}
            </button>
          </form>
        ) : null}

        {step === 2 && created ? (
          <div className="auth-form">
            <div className="auth-title">保存你的恢复密钥</div>
            <div className="auth-sub">
              如果忘记主密码，可以用这串恢复密钥解锁保险库和所有备份文件。它<b>只显示这一次</b>，请立即抄写或打印后离线保存。
            </div>
            <div className="recovery-key">{created.recoveryKey}</div>
            <div className="row wrap">
              <button type="button" className="btn" onClick={() => void copyRecoveryKey()}>
                {copiedKey ? <Check size={15} /> : <Copy size={15} />}
                {copiedKey ? "已复制" : "复制恢复密钥（60 秒后清除剪贴板）"}
              </button>
              <span className="hint">共 13 组，每组 4 位；不区分大小写，可省略横杠。</span>
            </div>
            <div className="warn-box">
              <KeyRound size={16} />
              <div>
                任何同时拿到你的保险库文件和恢复密钥的人都能解密数据。请把恢复密钥与数据文件<b>分开保存</b>（例如写在纸上锁进抽屉），不要拍照发到聊天工具或网盘。
              </div>
            </div>
            <label className="checkbox">
              <input
                type="checkbox"
                checked={savedConfirm}
                onChange={(e) => setSavedConfirm(e.target.checked)}
              />
              我已将恢复密钥记录在离线安全的地方
            </label>
            <button
              type="button"
              className="btn primary lg block"
              disabled={!savedConfirm}
              onClick={() => {
                if (isAndroidRuntime) {
                  pushToast("ok", "保险库已创建并解锁；可在「设置 → 手机同步」中与电脑同步");
                  onDone(normalizeVaultData(created.data));
                } else {
                  setStep(3);
                }
              }}
            >
              {isAndroidRuntime ? "完成并进入保险库" : "下一步：首次备份"}
              {isAndroidRuntime ? <Check size={16} /> : <ChevronRight size={16} />}
            </button>
            <div className="hint" style={{ textAlign: "center" }}>
              {isAndroidRuntime
                ? "恢复密钥不会再次完整显示；如未保存，请留在本页抄写完成后再继续。"
                : "恢复密钥不会再次完整显示；如未保存，请留在本页抄写完成后再继续。"}
            </div>
          </div>
        ) : null}

        {step === 3 && created ? (
          <div className="auth-form">
            <div className="auth-title">做一次首次备份</div>
            <div className="auth-sub">
              VaultBox 只写本地磁盘。备份是一枚独立加密的 <code>.vaultbox</code>{" "}
              文件，用当前主密码或恢复密钥即可在任何一台电脑上恢复，不依赖本机数据目录。
            </div>
            <div className="ok-box">
              <Archive size={16} />
              <div>
                建议采用「3-2-1」思路：至少保留两份备份在不同位置，其中一份放在 <b>U 盘或移动硬盘</b>{" "}
                等可移动磁盘上，平时与电脑分开存放。备份文件本身已加密，但仍请妥善保管。
              </div>
            </div>
            <div className="field">
              <label>备份文件夹</label>
              <div className="field-row">
                <input
                  className="input mono"
                  style={{ fontSize: 12.5 }}
                  value={targetDir}
                  onChange={(e) => setTargetDir(e.target.value)}
                  placeholder="例如 D:\\VaultBoxBackups 或 U 盘上的文件夹"
                />
                <button type="button" className="btn" onClick={() => void pickFolder()}>
                  <FolderOpen size={15} />
                  选择…
                </button>
              </div>
              <div className="hint">
                默认是本机「文档」下的 VaultBoxBackups 文件夹。之后可在设置中添加多个目标（例如 U 盘）。
                {defaultDir && targetDir === defaultDir
                  ? " 当前为默认位置（与数据在同一台电脑上，建议之后增加 U 盘备份）。"
                  : ""}
              </div>
            </div>
            {backupError ? <ErrorBox>{backupError}</ErrorBox> : null}
            <button
              type="button"
              className="btn primary lg block"
              disabled={busy || !targetDir.trim()}
              onClick={() => void finish(true)}
            >
              {busy ? "正在创建并校验首次备份…" : "完成备份并进入保险库"}
              {!busy ? <Check size={17} /> : null}
            </button>
            <div className="row" style={{ justifyContent: "center" }}>
              <button type="button" className="link-btn muted" disabled={busy} onClick={() => void finish(false)}>
                暂时跳过备份，直接进入保险库
              </button>
            </div>
          </div>
        ) : null}
      </div>
    </div>
  );
}
