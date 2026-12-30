import { useMemo, useState } from "react";
import { Copy, Eye, EyeOff, History, Plus, Trash2, Wand2, X } from "lucide-react";
import { isAndroidRuntime } from "../api";
import type { CustomField, FieldType, Item, PasswordHistoryEntry, VaultData } from "../types";
import {
  FIELD_TYPE_LABELS,
  categoryOf,
  cls,
  fieldsFromTemplate,
  formatDateTime,
  normalizeDesktopProcessName,
  nowIso,
  passwordHistoryOf,
  tagColor,
  templateOf,
  uid,
} from "../utils";
import { PasswordGenerator } from "./PasswordGenerator";
import { ErrorBox, Modal, PasswordInput, StrengthBar } from "./ui";

const FIELD_TYPES: FieldType[] = [
  "text",
  "password",
  "textarea",
  "url",
  "date",
  "number",
  "select",
  "multiselect",
  "checkbox",
];

function AddFieldRow(props: { onAdd: (label: string, type: FieldType) => void }) {
  const [label, setLabel] = useState("");
  const [type, setType] = useState<FieldType>("text");
  const add = () => {
    const t = label.trim();
    if (!t) return;
    props.onAdd(t, type);
    setLabel("");
  };
  return (
    <div
      className="cf-add span-2"
      style={{ gridTemplateColumns: "minmax(0,1fr) 150px auto" }}
    >
      <input
        className="input"
        placeholder="新字段名称，例如：二级密码、区服"
        value={label}
        maxLength={30}
        onChange={(e) => setLabel(e.target.value)}
        onKeyDown={(e) => {
          if (e.key === "Enter") {
            e.preventDefault();
            add();
          }
        }}
      />
      <select className="select" value={type} onChange={(e) => setType(e.target.value as FieldType)}>
        {FIELD_TYPES.map((t) => (
          <option key={t} value={t}>
            {FIELD_TYPE_LABELS[t]}
          </option>
        ))}
      </select>
      <button type="button" className="btn sm" onClick={add} disabled={!label.trim()}>
        <Plus size={14} />
        添加字段
      </button>
    </div>
  );
}

export function ItemEditor(props: {
  data: VaultData;
  item: Item;
  isNew: boolean;
  onSave: (item: Item) => void;
  onDelete: () => void;
  onClose: () => void;
  copy: (text: string, label?: string) => void;
}) {
  const { data, item, isNew, onSave, onDelete, onClose, copy } = props;
  const [draft, setDraft] = useState<Item>({
    ...item,
    tags: [...item.tags],
    customFields: item.customFields.map((f) => ({ ...f })),
    passwordHistory: passwordHistoryOf(item).map((h) => ({ ...h })),
    desktopProcesses: [...(item.desktopProcesses ?? [])],
  });
  const [genOpen, setGenOpen] = useState(false);
  const [error, setError] = useState("");
  const [tagInput, setTagInput] = useState("");
  const [procInput, setProcInput] = useState("");

  const category = categoryOf(data, draft.categoryId);
  const tpl = templateOf(data, category?.templateId ?? "");
  const missing = useMemo(
    () => (tpl?.fields ?? []).filter((tf) => !draft.customFields.some((cf) => cf.id === tf.id)),
    [tpl, draft.customFields],
  );

  const patch = (p: Partial<Item>) => setDraft((d) => ({ ...d, ...p }));

  const changeCategory = (categoryId: string) => {
    const cat = categoryOf(data, categoryId);
    const nextTpl = templateOf(data, cat?.templateId ?? "");
    setDraft((d) => ({
      ...d,
      categoryId,
      // For a brand-new item, start with the new category's template fields.
      customFields: isNew ? fieldsFromTemplate(nextTpl) : d.customFields,
    }));
  };

  const syncTemplate = () => {
    if (!tpl || missing.length === 0) return;
    const additions = fieldsFromTemplate({ ...tpl, fields: missing });
    setDraft((d) => ({ ...d, customFields: [...d.customFields, ...additions] }));
  };

  const updateField = (id: string, p: Partial<CustomField>) =>
    setDraft((d) => ({
      ...d,
      customFields: d.customFields.map((f) => (f.id === id ? { ...f, ...p } : f)),
    }));

  const removeField = (id: string) =>
    setDraft((d) => ({ ...d, customFields: d.customFields.filter((f) => f.id !== id) }));

  const addCustomField = (label: string, type: FieldType) => {
    const f: CustomField = {
      id: uid("cf"),
      label,
      type,
      value: "",
      sensitive: type === "password",
      options: type === "select" || type === "multiselect" ? ["选项一", "选项二", "选项三"] : undefined,
    };
    setDraft((d) => ({ ...d, customFields: [...d.customFields, f] }));
  };

  const addTags = (raw: string) => {
    const parts = raw
      .split(/[,，;；]/)
      .map((s) => s.trim())
      .filter(Boolean);
    if (parts.length === 0) return;
    setDraft((d) => {
      const tags = [...d.tags];
      for (const p of parts) {
        if (!tags.includes(p)) tags.push(p);
      }
      return { ...d, tags };
    });
    setTagInput("");
  };

  const removeTag = (name: string) => setDraft((d) => ({ ...d, tags: d.tags.filter((t) => t !== name) }));

  const addProcs = (raw: string) => {
    const parts = raw
      .split(/[,，;；\n]+/)
      .flatMap((part) => {
        const t = part.trim();
        if (!t) return [];
        // Allow "steam.exe WeChat.exe" on one line while keeping paths with
        // spaces (e.g. "C:\My App\foo.exe") intact.
        const exeCount = (t.match(/\.exe\b/gi) || []).length;
        if (exeCount > 1 || !t.includes("\\") && !t.includes("/") && exeCount === 0 && /\s+/.test(t) && !/\.exe/i.test(t)) {
          return t.split(/\s+/);
        }
        return [t];
      })
      .map((s) => normalizeDesktopProcessName(s))
      .filter(Boolean);
    if (parts.length === 0) {
      setProcInput("");
      return;
    }
    setDraft((d) => {
      const list = [...(d.desktopProcesses ?? [])];
      for (const p of parts) if (!list.includes(p)) list.push(p);
      return { ...d, desktopProcesses: list };
    });
    setProcInput("");
  };

  const removeProc = (name: string) =>
    setDraft((d) => ({ ...d, desktopProcesses: (d.desktopProcesses ?? []).filter((p) => p !== name) }));

  const tagSuggestions = data.tags
    .map((t) => t.name)
    .filter((n) => !draft.tags.includes(n))
    .slice(0, 12);

  const save = () => {
    const title = draft.title.trim();
    if (!title) {
      setError("请填写标题（例如：Steam 账号、某某游戏）");
      return;
    }
    const now = nowIso();
    // Include text still sitting in the tag box (e.g. user typed a tag and
    // clicked 保存 directly without pressing Enter first).
    const pendingTags = tagInput
      .split(/[,，;；]/)
      .map((s) => s.trim())
      .filter(Boolean);
    const tags = [...draft.tags];
    for (const t of pendingTags) if (!tags.includes(t)) tags.push(t);
    const pendingProcs = procInput
      .split(/[,，;；\n]+/)
      .flatMap((part) => {
        const t = part.trim();
        if (!t) return [];
        const exeCount = (t.match(/\.exe\b/gi) || []).length;
        if (exeCount > 1 || (!t.includes("\\") && !t.includes("/") && exeCount === 0 && /\s+/.test(t))) {
          return t.split(/\s+/);
        }
        return [t];
      })
      .map((s) => normalizeDesktopProcessName(s))
      .filter(Boolean);
    const desktopProcesses = [...(draft.desktopProcesses ?? [])];
    for (const p of pendingProcs) if (!desktopProcesses.includes(p)) desktopProcesses.push(p);
    const finalItem: Item = {
      ...draft,
      title,
      tags: tags.map((t) => t.trim()).filter(Boolean),
      desktopProcesses,
      customFields: draft.customFields
        .filter((f) => f.label.trim())
        .map((f) => ({ ...f, label: f.label.trim() })),
      updatedAt: now,
      passwordUpdatedAt:
        draft.password !== item.password ? now : draft.passwordUpdatedAt || now,
    };
    onSave(finalItem);
  };

  return (
    <Modal
      size="wide"
      title={isNew ? "新建账号" : "编辑账号"}
      sub={
        isNew
          ? "选择一个分类会自动带出该分类的模板字段（例如游戏账号的区服、绑定手机、二级密码等）。"
          : `创建于 ${draft.createdAt.slice(0, 10)} · 最近修改 ${draft.updatedAt.slice(0, 10)}`
      }
      onClose={onClose}
      dismissOnBackdrop={false}
      footer={
        <>
          {!isNew ? (
            <button type="button" className="btn danger left" onClick={onDelete}>
              <Trash2 size={15} />
              移到回收站
            </button>
          ) : null}
          <button type="button" className="btn" onClick={onClose}>
            取消
          </button>
          <button type="button" className="btn primary" onClick={save}>
            保存
          </button>
        </>
      }
    >
      {error ? <ErrorBox>{error}</ErrorBox> : null}
      <div className="editor-grid">
        <div className="field span-2">
          <label>
            标题 <span style={{ color: "var(--danger)" }}>*</span>
          </label>
          <input
            className="input"
            value={draft.title}
            maxLength={120}
            placeholder="例如：Steam 主账号、某某游戏官服账号"
            autoFocus={isNew}
            onChange={(e) => patch({ title: e.target.value })}
          />
        </div>

        <div className="field">
          <label>用户名 / 账号 / 邮箱</label>
          <div className="field-row">
            <input
              className="input"
              value={draft.username}
              placeholder="登录用的账号"
              autoComplete="off"
              spellCheck={false}
              onChange={(e) => patch({ username: e.target.value })}
            />
            <button
              type="button"
              className="btn icon"
              title="复制用户名"
              onClick={() => copy(draft.username, "用户名")}
            >
              <Copy size={15} />
            </button>
          </div>
        </div>

        <div className="field">
          <label>密码</label>
          <div className="field-row">
            <PasswordInput
              value={draft.password}
              onChange={(v) => patch({ password: v })}
              placeholder="登录密码"
              mono
            />
            <button
              type="button"
              className={cls("btn icon", genOpen && "primary")}
              title="生成强密码"
              onClick={() => setGenOpen((v) => !v)}
            >
              <Wand2 size={15} />
            </button>
            <button
              type="button"
              className="btn icon"
              title="复制密码"
              onClick={() => copy(draft.password, "密码")}
            >
              <Copy size={15} />
            </button>
          </div>
          {draft.password ? <StrengthBar password={draft.password} /> : null}
          {!isNew && item.password && draft.password !== item.password ? (
            <div className="hint">保存后，原密码会自动保存到下方的「密码历史」中，可随时复制。</div>
          ) : null}
        </div>

        {genOpen ? (
          <div className="span-2">
            <PasswordGenerator
              onUse={(pw) => {
                patch({ password: pw });
                setGenOpen(false);
              }}
              onCopy={(pw) => copy(pw, "生成的密码")}
            />
          </div>
        ) : null}

        <div className="field">
          <label>网址</label>
          <input
            className="input"
            value={draft.url}
            placeholder="https://…"
            spellCheck={false}
            onChange={(e) => patch({ url: e.target.value })}
          />
          <div className="hint">
            浏览器扩展按网址的域名精确匹配并自动填充（www. 前缀视为同一站点）；同一域名有多个账号时可在填充提示中切换。登录成功后，VaultBox 会按「域名 + 用户名」自动新建或更新此账号。
          </div>
        </div>

        {!isAndroidRuntime ? (
          <div className="field span-2">
            <label>桌面软件自动填充（绑定程序文件名，可留空）</label>
            <div className="tags-editor">
              {(draft.desktopProcesses ?? []).map((p) => (
                <span
                  key={p}
                  className="tag-pill"
                  style={{
                    color: "var(--accent-strong)",
                    borderColor: "rgba(212,175,55,.45)",
                    background: "rgba(212,175,55,.12)",
                  }}
                >
                  {p}
                  <button type="button" title={`移除程序 ${p}`} onClick={() => removeProc(p)}>
                    <X size={12} />
                  </button>
                </span>
              ))}
              <input
                value={procInput}
                placeholder={
                  (draft.desktopProcesses ?? []).length
                    ? "继续添加程序名，例如 WeChat.exe…"
                    : "例如：steam.exe、WeChat.exe（回车或逗号添加）"
                }
                onChange={(e) => setProcInput(e.target.value)}
                onKeyDown={(e) => {
                  if (e.key === "Enter" || e.key === "," || e.key === "，" || e.key === ";") {
                    e.preventDefault();
                    addProcs(procInput);
                  } else if (e.key === "Backspace" && !procInput && (draft.desktopProcesses ?? []).length > 0) {
                    removeProc((draft.desktopProcesses ?? [])[(draft.desktopProcesses ?? []).length - 1]);
                  }
                }}
                onBlur={() => addProcs(procInput)}
              />
            </div>
            <div className="hint">
              在桌面软件窗口中按全局快捷键 Ctrl+Alt+F，或右键系统托盘的 VaultBox 图标选择「填充当前桌面程序」时，会按程序文件名（任务管理器中的 xxx.exe）匹配此账号；留空时按网址品牌自动匹配（如网址含 steam 可匹配 steam.exe，qq.com 可匹配 qq.exe）。标准输入框通过 Windows UI Automation 填充；QQ 等程序自绘的密码框会先确认焦点再模拟键盘键入密码（仅支持英文、数字和常见符号组成的密码，不会自动点登录）。不记录键盘、不修改任何软件设置；修改密码表单仅填入当前密码。
            </div>
          </div>
        ) : null}

        <div className="field">
          <label>分类</label>
          <select
            className="select"
            value={draft.categoryId}
            onChange={(e) => changeCategory(e.target.value)}
          >
            {data.categories.map((c) => (
              <option key={c.id} value={c.id}>
                {c.icon} {c.name}
              </option>
            ))}
          </select>
          <div className="hint">
            {tpl && tpl.fields.length > 0 ? `字段模板：${tpl.name}（${tpl.fields.length} 个字段）` : "该分类没有额外的模板字段"}
          </div>
        </div>

        <div className="field span-2">
          <label>标签</label>
          <div className="tags-editor">
            {draft.tags.map((t) => {
              const color = tagColor(t, data.tags);
              return (
                <span
                  key={t}
                  className="tag-pill"
                  style={{ color, borderColor: `${color}55`, background: `${color}18` }}
                >
                  {t}
                  <button type="button" title={`移除标签 ${t}`} onClick={() => removeTag(t)}>
                    <X size={12} />
                  </button>
                </span>
              );
            })}
            <input
              value={tagInput}
              placeholder={draft.tags.length ? "继续添加标签…" : "输入标签后按回车或逗号添加"}
              onChange={(e) => setTagInput(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === "Enter" || e.key === "," || e.key === "，" || e.key === ";") {
                  e.preventDefault();
                  addTags(tagInput);
                } else if (e.key === "Backspace" && !tagInput && draft.tags.length > 0) {
                  removeTag(draft.tags[draft.tags.length - 1]);
                }
              }}
              onBlur={() => addTags(tagInput)}
            />
          </div>
          {tagSuggestions.length > 0 ? (
            <div className="row wrap" style={{ gap: 6 }}>
              <span className="hint">已有标签：</span>
              {tagSuggestions.map((t) => {
                const color = tagColor(t, data.tags);
                return (
                  <button
                    key={t}
                    type="button"
                    className="tag-pill"
                    style={{ color, borderColor: `${color}44`, background: "transparent", cursor: "pointer", padding: "0 9px" }}
                    onClick={() => addTags(t)}
                  >
                    + {t}
                  </button>
                );
              })}
            </div>
          ) : null}
        </div>

        <div className="field span-2">
          <label>备注</label>
          <textarea
            className="textarea"
            rows={3}
            style={{ minHeight: 72 }}
            value={draft.notes}
            placeholder="例如：账号用途、注册时间、客服联系方式、注意事项等"
            onChange={(e) => patch({ notes: e.target.value })}
          />
        </div>

        <div className="section-title span-2">
          <span>自定义字段</span>
          {tpl ? (
            <span className="muted" style={{ textTransform: "none", letterSpacing: 0, fontWeight: 500 }}>
              模板：{tpl.name}
            </span>
          ) : null}
          <span className="grow" />
          {missing.length > 0 ? (
            <button
              type="button"
              className="btn sm"
              style={{ textTransform: "none", letterSpacing: 0 }}
              onClick={syncTemplate}
            >
              <Plus size={13} />
              同步模板字段（+{missing.length}）
            </button>
          ) : null}
        </div>

        {draft.customFields.length === 0 ? (
          <div className="span-2 hint">
            还没有自定义字段。可以在下方手动添加，或到「设置 → 分类与模板」为该分类的模板添加默认字段。
          </div>
        ) : null}

        {draft.customFields.map((f) => (
          <div className="custom-field-row span-2" key={f.id}>
            <div className="cf-label">
              {f.label}
              {f.sensitive ? <span className="muted" style={{ fontWeight: 400 }}> · 敏感</span> : null}
            </div>
            <div className="cf-control">
              <CustomFieldControl
                field={f}
                onChange={(v) => updateField(f.id, { value: v })}
                onCopy={() => copy(f.value, f.label)}
              />
            </div>
            <div className="row" style={{ gap: 2 }}>
              {["password"].includes(f.type) || (f.sensitive && ["text", "url", "number"].includes(f.type)) ? (
                <button
                  type="button"
                  className="icon-btn"
                  title="复制字段内容"
                  onClick={() => copy(f.value, f.label)}
                >
                  <Copy size={15} />
                </button>
              ) : null}
              <button
                type="button"
                className="icon-btn danger"
                title={`移除字段「${f.label}」`}
                onClick={() => removeField(f.id)}
              >
                <X size={16} />
              </button>
            </div>
          </div>
        ))}

        <AddFieldRow onAdd={addCustomField} />

        {draft.passwordHistory && draft.passwordHistory.length > 0 ? (
          <>
            <div className="section-title span-2">
              <span>密码历史</span>
              <span className="muted" style={{ textTransform: "none", letterSpacing: 0, fontWeight: 500 }}>
                共 {draft.passwordHistory.length} 条 · 自动填充检测到改密或手动修改密码时，旧密码会保存在这里
              </span>
            </div>
            {draft.passwordHistory.map((h, i) => (
              <PasswordHistoryRow
                key={`${h.changedAt}-${i}`}
                entry={h}
                onCopy={() => copy(h.password, "历史密码")}
              />
            ))}
          </>
        ) : null}
      </div>
    </Modal>
  );
}

function PasswordHistoryRow(props: { entry: PasswordHistoryEntry; onCopy: () => void }) {
  const { entry, onCopy } = props;
  const [show, setShow] = useState(false);
  return (
    <div className="custom-field-row span-2">
      <div className="cf-label">
        <History size={13} style={{ verticalAlign: "-2px", marginRight: 5 }} />
        {entry.changedAt ? `停用于 ${formatDateTime(entry.changedAt)}` : "旧密码"}
      </div>
      <div className="cf-control">
        <span className="mono" style={{ fontSize: 13, wordBreak: "break-all", userSelect: "text" }}>
          {show ? entry.password : "•".repeat(Math.min(16, Math.max(8, entry.password.length)))}
        </span>
      </div>
      <div className="row" style={{ gap: 2 }}>
        <button
          type="button"
          className="icon-btn"
          title={show ? "隐藏历史密码" : "显示历史密码"}
          onClick={() => setShow((v) => !v)}
        >
          {show ? <EyeOff size={15} /> : <Eye size={15} />}
        </button>
        <button type="button" className="icon-btn" title="复制历史密码" onClick={onCopy}>
          <Copy size={15} />
        </button>
      </div>
    </div>
  );
}

function CustomFieldControl(props: {
  field: CustomField;
  onChange: (value: string) => void;
  onCopy: () => void;
}) {
  const { field, onChange } = props;
  const opts = field.options ?? [];
  switch (field.type) {
    case "password":
      return <PasswordInput value={field.value} onChange={onChange} placeholder="输入密码" mono />;
    case "text":
      return field.sensitive ? (
        <PasswordInput value={field.value} onChange={onChange} placeholder={field.label} mono />
      ) : (
        <input className="input" value={field.value} placeholder={field.label} onChange={(e) => onChange(e.target.value)} />
      );
    case "textarea":
      return (
        <textarea
          className="textarea"
          style={{ minHeight: 64 }}
          rows={2}
          value={field.value}
          placeholder={field.label}
          onChange={(e) => onChange(e.target.value)}
        />
      );
    case "url":
      return (
        <input
          className="input"
          value={field.value}
          placeholder="https://…"
          spellCheck={false}
          onChange={(e) => onChange(e.target.value)}
        />
      );
    case "date":
      return <input className="input" type="date" value={field.value} onChange={(e) => onChange(e.target.value)} />;
    case "number":
      return (
        <input
          className="input"
          type="number"
          value={field.value}
          placeholder="数字"
          onChange={(e) => onChange(e.target.value)}
        />
      );
    case "select":
      return (
        <select className="select" value={field.value} onChange={(e) => onChange(e.target.value)}>
          <option value="">未选择</option>
          {opts.map((o) => (
            <option key={o} value={o}>
              {o}
            </option>
          ))}
          {field.value && !opts.includes(field.value) ? <option value={field.value}>{field.value}（自定义）</option> : null}
        </select>
      );
    case "multiselect": {
      const selected = field.value
        .split("|")
        .map((s) => s.trim())
        .filter(Boolean);
      const toggle = (o: string) => {
        const next = selected.includes(o) ? selected.filter((s) => s !== o) : [...selected, o];
        onChange(next.join(" | "));
      };
      return (
        <div className="cf-options">
          {opts.length === 0 ? <span className="hint">该字段还没有可选项</span> : null}
          {opts.map((o) => (
            <label key={o} className="checkbox">
              <input type="checkbox" checked={selected.includes(o)} onChange={() => toggle(o)} />
              {o}
            </label>
          ))}
        </div>
      );
    }
    case "checkbox":
      return (
        <label className="checkbox" style={{ paddingTop: 6 }}>
          <input
            type="checkbox"
            checked={field.value === "true"}
            onChange={(e) => onChange(e.target.checked ? "true" : "")}
          />
          {field.value === "true" ? "是" : "否"}
        </label>
      );
    default:
      return (
        <input className="input" value={field.value} onChange={(e) => onChange(e.target.value)} />
      );
  }
}
