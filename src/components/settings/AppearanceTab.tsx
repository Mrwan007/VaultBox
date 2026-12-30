import { useEffect, useState } from "react";
import { Check, Palette, Save, Sun } from "lucide-react";
import type { SettingsCtx } from "./common";
import { updateSettings } from "./common";
import { THEMES, themePreviewStyle } from "../../themes";
import { cls } from "../../utils";

export function AppearanceTab({ ctx }: { ctx: SettingsCtx }) {
  const { data, commit, pushToast } = ctx;
  const [name, setName] = useState(data.vaultName);

  useEffect(() => {
    setName(data.vaultName);
  }, [data.vaultName]);

  const saveName = () => {
    const next = name.trim().slice(0, 40);
    if (!next) {
      pushToast("err", "保险库名称不能为空");
      return;
    }
    if (next === data.vaultName) return;
    commit((d) => ({ ...d, vaultName: next }));
    pushToast("ok", "保险库名称已更新");
  };

  return (
    <>
      <div>
        <h3>
          <Palette size={17} />
          界面风格
        </h3>
        <div className="sub">
          四种风格全部内置，点选即可立即切换。选择会保存在加密保险库中，换电脑恢复后依然保留；解锁界面会沿用上次使用的风格。
        </div>
      </div>
      <div className="theme-grid" role="radiogroup" aria-label="界面风格">
        {THEMES.map((t) => {
          const active = data.settings.theme === t.id;
          return (
            <button
              key={t.id}
              type="button"
              role="radio"
              aria-checked={active}
              className={cls("theme-card", active && "active")}
              style={themePreviewStyle(t)}
              onClick={() => {
                if (active) return;
                commit((d) => updateSettings(d, { theme: t.id }));
                pushToast("ok", `界面风格已切换为「${t.name}」`);
              }}
            >
              <div className="theme-shot" aria-hidden="true">
                <div className="tp-side">
                  <div className="tp-brand">
                    <span className="tp-logo" />
                    <span className="tp-brandbar" />
                  </div>
                  <div className="tp-nav active" />
                  <div className="tp-nav" />
                  <div className="tp-nav" />
                  <div className="tp-nav short" />
                  <div className="tp-side-foot" />
                </div>
                <div className="tp-main">
                  <div className="tp-top">
                    <span className="tp-search" />
                    <span className="tp-btn" />
                  </div>
                  <div className="tp-title" />
                  <div className="tp-row">
                    <span className="tp-av" />
                    <div className="tp-lines">
                      <span />
                      <span className="short" />
                    </div>
                    <span className="tp-chip" />
                  </div>
                  <div className="tp-row">
                    <span className="tp-av" />
                    <div className="tp-lines">
                      <span />
                      <span className="short" />
                    </div>
                    <span className="tp-chip" />
                  </div>
                  <div className="tp-row">
                    <span className="tp-av" />
                    <div className="tp-lines">
                      <span />
                      <span className="short" />
                    </div>
                    <span className="tp-chip" />
                  </div>
                </div>
              </div>
              <div className="theme-info">
                <div className="row between">
                  <span className="theme-name">{t.name}</span>
                  {active ? (
                    <span className="theme-current">
                      <Check size={13} />
                      使用中
                    </span>
                  ) : (
                    <span className="theme-mood">{t.mood}</span>
                  )}
                </div>
                <div className="theme-tagline">{t.tagline}</div>
                <div className="theme-desc">{t.desc}</div>
              </div>
            </button>
          );
        })}
      </div>

      <div>
        <h3>
          <Save size={17} />
          保险库名称
        </h3>
        <div className="sub">显示在侧边栏顶部，也会用于备份文件名（VaultBox_名称_时间.vaultbox）。</div>
      </div>
      <div className="set-card">
        <div className="set-row">
          <div className="grow">
            <div className="t">名称</div>
            <div className="s">最多 40 个字符，允许中文。</div>
          </div>
          <input
            className="input"
            style={{ width: 260 }}
            value={name}
            maxLength={40}
            onChange={(e) => setName(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === "Enter") saveName();
            }}
          />
        </div>
        <div className="row">
          <button type="button" className="btn sm primary" onClick={saveName} disabled={!name.trim() || name.trim() === data.vaultName}>
            保存名称
          </button>
        </div>
      </div>
    </>
  );
}
