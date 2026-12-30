import { useEffect, useMemo, useState } from "react";
import { Check, Copy, RefreshCw } from "lucide-react";
import {
  DEFAULT_GENERATOR_OPTIONS,
  generatePassword,
  passwordStrength,
  type GeneratorOptions,
} from "../utils";
import { StrengthBar } from "./ui";

/**
 * Local password generator popover. Uses crypto.getRandomValues only; never
 * talks to the backend or network.
 */
export function PasswordGenerator(props: {
  onUse: (password: string) => void;
  onCopy: (password: string) => void;
  initial?: Partial<GeneratorOptions>;
}) {
  const { onUse, onCopy, initial } = props;
  const [opts, setOpts] = useState<GeneratorOptions>({ ...DEFAULT_GENERATOR_OPTIONS, ...(initial ?? {}) });
  const [password, setPassword] = useState("");

  const patch = (p: Partial<GeneratorOptions>) => setOpts((o) => ({ ...o, ...p }));
  // Regenerate whenever the options change (and once on mount).
  const optsKey = `${opts.length}|${opts.upper}|${opts.lower}|${opts.digits}|${opts.symbols}|${opts.excludeAmbiguous}`;
  useEffect(() => {
    setPassword(generatePassword(opts));
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [optsKey]);

  const strength = useMemo(() => passwordStrength(password), [password]);
  const noneSelected = !opts.upper && !opts.lower && !opts.digits && !opts.symbols;

  return (
    <div className="generator" onClick={(e) => e.stopPropagation()}>
      <div className="gen-out">
        <span className="pw">{password}</span>
        <button
          type="button"
          className="icon-btn accent"
          title="重新生成"
          onClick={() => setPassword(generatePassword(opts))}
        >
          <RefreshCw size={15} />
        </button>
        <button type="button" className="icon-btn accent" title="复制" onClick={() => onCopy(password)}>
          <Copy size={15} />
        </button>
      </div>
      <StrengthBar password={password} />
      <div className="gen-row">
        <span className="small muted" style={{ width: 44 }}>
          长度
        </span>
        <input
          type="range"
          min={8}
          max={64}
          value={opts.length}
          onChange={(e) => patch({ length: Number(e.target.value) })}
        />
        <span className="len-val">{opts.length}</span>
      </div>
      <div className="gen-row">
        <label className="checkbox">
          <input type="checkbox" checked={opts.upper} onChange={(e) => patch({ upper: e.target.checked })} />
          大写 A-Z
        </label>
        <label className="checkbox">
          <input type="checkbox" checked={opts.lower} onChange={(e) => patch({ lower: e.target.checked })} />
          小写 a-z
        </label>
        <label className="checkbox">
          <input type="checkbox" checked={opts.digits} onChange={(e) => patch({ digits: e.target.checked })} />
          数字 0-9
        </label>
        <label className="checkbox">
          <input type="checkbox" checked={opts.symbols} onChange={(e) => patch({ symbols: e.target.checked })} />
          符号 !@#$
        </label>
      </div>
      <div className="gen-row">
        <label className="checkbox">
          <input
            type="checkbox"
            checked={opts.excludeAmbiguous}
            onChange={(e) => patch({ excludeAmbiguous: e.target.checked })}
          />
          排除易混淆字符（0 O 1 l I）
        </label>
        <span className="grow" />
        <button
          type="button"
          className="btn sm primary"
          onClick={() => onUse(password)}
          disabled={!password}
          title="填入密码字段"
        >
          <Check size={14} />
          使用此密码
        </button>
      </div>
      {noneSelected ? (
        <div className="hint">未选择任何字符类型，将回退为大小写字母与数字混合。</div>
      ) : (
        <div className="hint">
          预计强度：{strength.label}（约 {Math.round(strength.entropy)} bit 熵）。密码在本机浏览器内核中生成。
        </div>
      )}
    </div>
  );
}
