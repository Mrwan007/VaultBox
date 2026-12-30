import { useState } from "react";
import { Check, Copy, Database, KeyRound, LockKeyhole, RefreshCw, ShieldCheck } from "lucide-react";
import { api, errText } from "../../api";
import { ErrorBox, PasswordInput, StrengthBar } from "../ui";
import type { SettingsCtx } from "./common";
import { updateSettings } from "./common";

const MIN_LEN = 10;

export function SecurityTab({ ctx }: { ctx: SettingsCtx }) {
  const { data, commit, dataDir, vaultPath, via, pushToast } = ctx;
  const s = data.settings;

  const [oldPw, setOldPw] = useState("");
  const [newPw, setNewPw] = useState("");
  const [confirmPw, setConfirmPw] = useState("");
  const [regen, setRegen] = useState(true);
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState("");
  const [newKey, setNewKey] = useState<string | null>(null);
  const [keySaved, setKeySaved] = useState(false);
  const [keyCopied, setKeyCopied] = useState(false);

  const submitChange = async () => {
    setErr("");
    if ([...newPw].length < MIN_LEN) {
      setErr(`新主密码至少需要 ${MIN_LEN} 个字符`);
      return;
    }
    if (newPw !== confirmPw) {
      setErr("两次输入的新主密码不一致");
      return;
    }
    if (via === "password" && !oldPw) {
      setErr("请输入当前主密码");
      return;
    }
    setBusy(true);
    try {
      const res = await api.changePassword(via === "password" ? oldPw : "", newPw, regen);
      if (res && "recoveryKey" in res) ctx.notifyViaChanged("password");
      setOldPw("");
      setNewPw("");
      setConfirmPw("");
      setKeySaved(false);
      setKeyCopied(false);
      if (res.recoveryKey) {
        setNewKey(res.recoveryKey);
        pushToast("ok", "主密码已修改，并已生成新的恢复密钥。旧恢复密钥与旧主密码立即失效。");
      } else {
        setNewKey(null);
        pushToast("ok", "主密码已修改（仅重新包装数据密钥 DEK，未重新加密全部数据）。旧主密码立即失效。");
      }
    } catch (e) {
      setErr(errText(e));
    } finally {
      setBusy(false);
    }
  };

  const copyNewKey = async () => {
    if (!newKey) return;
    try {
      await api.copySecret(newKey, 60);
      setKeyCopied(true);
      window.setTimeout(() => setKeyCopied(false), 2000);
      pushToast("ok", "新恢复密钥已复制，60 秒后自动清除剪贴板");
    } catch (e) {
      pushToast("err", `复制失败：${errText(e)}`);
    }
  };

  return (
    <>
      <div>
        <h3>
          <LockKeyhole size={17} />
          自动锁定与剪贴板
        </h3>
        <div className="sub">所有设置立即生效并加密保存在保险库中。</div>
      </div>

      <div className="set-card">
        <div className="set-row">
          <div className="grow">
            <div className="t">无操作自动锁定</div>
            <div className="s">超过设定时间没有键盘或鼠标操作时，自动清除内存中的数据密钥并回到解锁界面。</div>
          </div>
          <select
            className="select"
            value={s.autoLockMinutes}
            onChange={(e) => commit((d) => updateSettings(d, { autoLockMinutes: Number(e.target.value) }))}
          >
            <option value={1}>1 分钟</option>
            <option value={5}>5 分钟</option>
            <option value={15}>15 分钟</option>
            <option value={30}>30 分钟</option>
            <option value={60}>60 分钟</option>
            <option value={120}>120 分钟</option>
          </select>
        </div>
        <div className="divider" />
        <div className="set-row">
          <div className="grow">
            <div className="t">复制后自动清除剪贴板</div>
            <div className="s">
              复制密码等敏感内容后，倒计时结束自动清空系统剪贴板；如果期间你复制了别的内容，则不会动你的剪贴板。
            </div>
          </div>
          <select
            className="select"
            value={s.clipboardClearSeconds}
            onChange={(e) => commit((d) => updateSettings(d, { clipboardClearSeconds: Number(e.target.value) }))}
          >
            <option value={5}>5 秒</option>
            <option value={10}>10 秒</option>
            <option value={15}>15 秒</option>
            <option value={20}>20 秒</option>
            <option value={30}>30 秒</option>
            <option value={60}>60 秒</option>
            <option value={120}>120 秒</option>
            <option value={0}>不自动清除（不推荐）</option>
          </select>
        </div>
      </div>

      <div>
        <h3>
          <KeyRound size={17} />
          修改主密码
        </h3>
        <div className="sub">
          VaultBox 采用数据密钥（DEK）体系：修改主密码只会用新密码重新包装 DEK（Argon2id → XChaCha20-Poly1305），
          不需要重新加密全部数据。已生成的旧备份仍然使用备份当时的主密码或当时的恢复密钥解密。
        </div>
      </div>

      <div className="set-card">
        {via === "recovery" ? (
          <div className="info-box">
            <ShieldCheck size={16} />
            <div>当前会话是通过恢复密钥解锁的，因此重设主密码时无需输入当前主密码。</div>
          </div>
        ) : (
          <div className="field">
            <label>当前主密码</label>
            <PasswordInput value={oldPw} onChange={setOldPw} placeholder="输入当前主密码" />
          </div>
        )}
        <div className="set-grid-2">
          <div className="field">
            <label>新主密码</label>
            <PasswordInput value={newPw} onChange={setNewPw} placeholder={`至少 ${MIN_LEN} 个字符`} />
            <StrengthBar password={newPw} />
          </div>
          <div className="field">
            <label>确认新主密码</label>
            <PasswordInput value={confirmPw} onChange={setConfirmPw} placeholder="再次输入新主密码" />
          </div>
        </div>
        <label className="checkbox">
          <input type="checkbox" checked={regen} onChange={(e) => setRegen(e.target.checked)} />
          同时重新生成恢复密钥（推荐；旧恢复密钥将立即失效，新密钥只显示一次）
        </label>
        {err ? <ErrorBox>{err}</ErrorBox> : null}
        <div className="row">
          <button
            type="button"
            className="btn primary"
            disabled={busy}
            onClick={() => void submitChange()}
          >
            <RefreshCw size={15} />
            {busy ? "正在重新包装数据密钥…" : "修改主密码"}
          </button>
        </div>

        {newKey ? (
          <div className="set-card" style={{ background: "var(--bg-grad-2)", borderColor: "rgba(45, 212, 191, 0.4)" }}>
            <div className="warn-box">
              <KeyRound size={16} />
              <div>
                <b>新的恢复密钥（只显示这一次）：</b>请立即抄写或打印并离线保存。离开本卡片后将不再完整显示。
              </div>
            </div>
            <div className="recovery-key" style={{ fontSize: 14.5, padding: "13px 12px" }}>
              {newKey}
            </div>
            <div className="row wrap">
              <button type="button" className="btn sm" onClick={() => void copyNewKey()}>
                {keyCopied ? <Check size={14} /> : <Copy size={14} />}
                {keyCopied ? "已复制" : "复制新恢复密钥（60 秒后清除）"}
              </button>
            </div>
            <label className="checkbox">
              <input type="checkbox" checked={keySaved} onChange={(e) => setKeySaved(e.target.checked)} />
              我已妥善保存新的恢复密钥
            </label>
            {keySaved ? (
              <div className="ok-box">
                <Check size={15} />
                <div>已确认保存。可以点击本卡片外任意处继续。</div>
              </div>
            ) : null}
          </div>
        ) : null}
      </div>

      <div>
        <h3>
          <Database size={17} />
          数据位置与会话
        </h3>
      </div>
      <div className="set-card">
        <div className="set-row">
          <div className="grow">
            <div className="t">数据目录</div>
            <div className="s mono break" style={{ userSelect: "text" }}>{dataDir}</div>
          </div>
        </div>
        <div className="set-row">
          <div className="grow">
            <div className="t">保险库文件</div>
            <div className="s mono break" style={{ userSelect: "text" }}>{vaultPath}</div>
          </div>
        </div>
        <div className="set-row">
          <div className="grow">
            <div className="t">当前解锁方式</div>
            <div className="s">{via === "password" ? "主密码" : "恢复密钥"}</div>
          </div>
        </div>
        <div className="set-row">
          <div className="grow">
            <div className="t">恢复前保护副本</div>
            <div className="s">覆盖恢复保险库前，旧文件会自动复制到数据目录下的 safety 子文件夹。</div>
          </div>
        </div>
      </div>
    </>
  );
}
