import { useMemo, useState } from "react";
import { Clock, LockKeyhole, RefreshCw, ShieldAlert, ShieldCheck, TriangleAlert } from "lucide-react";
import type { Item, VaultData } from "../types";
import { auditVault, OLD_PASSWORD_DAYS } from "../lib/audit";
import { categoryOf, cls, formatDate } from "../utils";

type Focus = "weak" | "reused" | "old" | "expired" | null;

export function SecurityCenter(props: { data: VaultData; onOpenItem: (id: string) => void }) {
  const { data, onOpenItem } = props;
  const audit = useMemo(() => auditVault(data), [data]);
  const [focus, setFocus] = useState<Focus>(null);

  const itemLine = (it: Item, reason: string) => {
    const cat = categoryOf(data, it.categoryId);
    return (
      <button key={it.id + reason} type="button" className="audit-item-link" onClick={() => onOpenItem(it.id)}>
        <span>{cat?.icon ?? "🔐"}</span>
        <b>{it.title || "（未命名）"}</b>
        <span className="muted" style={{ overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap", maxWidth: 200 }}>
          {it.username}
        </span>
        <span className="reason">{reason}</span>
      </button>
    );
  };

  const cards: Array<{
    key: Exclude<Focus, null>;
    label: string;
    num: number;
    tone: string;
    hint: string;
  }> = [
    {
      key: "weak",
      label: "弱密码",
      num: audit.weak.length,
      tone: audit.weak.length ? "danger" : "ok",
      hint: "密码强度为「很弱」或「弱」",
    },
    {
      key: "reused",
      label: "重复使用的密码",
      num: audit.reused.length,
      tone: audit.reused.length ? "warn" : "ok",
      hint: audit.reused.length ? `${audit.reused.length} 组 · 涉及 ${audit.reusedItemCount} 个账号` : "没有多个账号共用同一密码",
    },
    {
      key: "old",
      label: "长期未更换",
      num: audit.old.length,
      tone: audit.old.length ? "warn" : "ok",
      hint: `密码超过 ${OLD_PASSWORD_DAYS} 天未修改`,
    },
    {
      key: "expired",
      label: "已过期",
      num: audit.expired.length,
      tone: audit.expired.length ? "danger" : "ok",
      hint: "「会员/租赁到期日」等日期已过",
    },
  ];

  const show = (k: Exclude<Focus, null>) => focus === null || focus === k;

  return (
    <div>
      <div className="list-head">
        <div>
          <h2>
            <ShieldCheck size={21} color="var(--accent-strong)" />
            安全中心
            <span className="count">{audit.totalActive} 个账号</span>
          </h2>
          <div className="sub">
            全部检测在本机完成，不会上传任何密码或账号信息。点击卡片可筛选对应问题，点击条目可直接编辑。
          </div>
        </div>
        {focus ? (
          <button type="button" className="btn sm" onClick={() => setFocus(null)}>
            <RefreshCw size={13} />
            显示全部问题
          </button>
        ) : null}
      </div>

      <div className="stat-grid">
        {cards.map((c) => (
          <button
            key={c.key}
            type="button"
            className={cls("stat-card", c.num > 0 ? c.tone : "ok")}
            style={focus === c.key ? { borderColor: "var(--accent)", boxShadow: "0 0 0 2px var(--accent-soft)" } : undefined}
            onClick={() => setFocus(focus === c.key ? null : c.key)}
          >
            <span className="num">{c.num}</span>
            <span className="lbl">
              {c.label}
            </span>
            <span className="hint" style={{ fontSize: 11.5 }}>{c.hint}</span>
          </button>
        ))}
      </div>

      {audit.issueCount === 0 ? (
        <div className="ok-box">
          <ShieldCheck size={17} />
          <div>
            <b>很好，没有发现需要处理的常见风险。</b>
            <br />
            当前 {audit.totalActive} 个账号中没有弱密码、重复密码、超过 {OLD_PASSWORD_DAYS} 天未更换的密码或已过期的账号。建议继续保持每个重要账号使用独立强密码，并定期检查备份。
          </div>
        </div>
      ) : (
        <div className="info-box" style={{ marginBottom: 4 }}>
          <TriangleAlert size={16} />
          <div>
            共 {audit.issueCount} 个账号存在一项或多项待改善项。修复后这里会自动更新；回收站中的账号不参与检测。
          </div>
        </div>
      )}

      {show("weak") && audit.weak.length > 0 ? (
        <div className="audit-section">
          <h3>
            <ShieldAlert size={16} color="var(--danger)" />
            弱密码（{audit.weak.length}）
          </h3>
          <div className="audit-reuse-group">
            {audit.weak.map((w) => itemLine(w.item, `强度：${w.label}（约 ${Math.round(w.entropy)} bit）`))}
          </div>
        </div>
      ) : null}

      {show("reused") && audit.reused.length > 0 ? (
        <div className="audit-section">
          <h3>
            <LockKeyhole size={16} color="var(--warning)" />
            重复使用的密码（{audit.reused.length} 组，涉及 {audit.reusedItemCount} 个账号）
          </h3>
          {audit.reused.map((g, i) => (
            <div key={i} className="audit-reuse-group">
              <div className="head">
                <span className="masked">{"•".repeat(Math.min(10, Math.max(4, g.password.length)))}</span>
                <span>（{g.password.length} 位）被 {g.items.length} 个账号共用，建议改成各自独立的密码</span>
              </div>
              {g.items.map((it) => itemLine(it, "共用密码"))}
            </div>
          ))}
        </div>
      ) : null}

      {show("old") && audit.old.length > 0 ? (
        <div className="audit-section">
          <h3>
            <Clock size={16} color="var(--warning)" />
            超过 {OLD_PASSWORD_DAYS} 天未更换的密码（{audit.old.length}）
          </h3>
          <div className="audit-reuse-group">
            {audit.old.map((o) => itemLine(o.item, `已 ${o.days} 天未修改`))}
          </div>
        </div>
      ) : null}

      {show("expired") && audit.expired.length > 0 ? (
        <div className="audit-section">
          <h3>
            <Clock size={16} color="var(--danger)" />
            已过期的账号（{audit.expired.length}）
          </h3>
          <div className="audit-reuse-group">
            {audit.expired.map((e) =>
              itemLine(
                e.item,
                `到期日 ${formatDate(e.item.expireAt)}（已过 ${e.daysOver} 天）`,
              ),
            )}
          </div>
        </div>
      ) : null}

      {audit.totalActive > 0 ? (
        <div className="hint" style={{ marginTop: 16 }}>
          检测逻辑：弱密码按本机熵估算（大小写、数字、符号、重复字符与常见弱口令）判定；重复密码按完全相同比较；
          长期未更换以密码最后修改时间为准（超过 {OLD_PASSWORD_DAYS} 天）；到期判断以本机当前时间为准。
        </div>
      ) : null}
    </div>
  );
}
