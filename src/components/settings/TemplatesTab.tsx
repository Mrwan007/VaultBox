import { useState } from "react";
import { ArrowDown, ArrowUp, Plus, Save, Trash2, X } from "lucide-react";
import type { Category, FieldType, Template, TemplateField } from "../../types";
import { FIELD_TYPE_LABELS, TAG_COLORS, uid } from "../../utils";
import { ErrorBox } from "../ui";
import type { SettingsCtx } from "./common";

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

interface DraftField extends TemplateField {
  optionsText: string;
}

function toDraftFields(fields: TemplateField[]): DraftField[] {
  return fields.map((f) => ({ ...f, optionsText: (f.options ?? []).join("，") }));
}

function splitOptions(text: string): string[] {
  return text
    .split(/[,，\n]/)
    .map((s) => s.trim())
    .filter(Boolean);
}

export function TemplatesTab({ ctx }: { ctx: SettingsCtx }) {
  const { data, commit, pushToast } = ctx;
  const sorted = [...data.categories].sort((a, b) => (a.order ?? 0) - (b.order ?? 0));
  const [selId, setSelId] = useState(sorted[0]?.id ?? "");
  const [rev, setRev] = useState(0);
  const [delErr, setDelErr] = useState("");

  const sel = sorted.find((c) => c.id === selId) ?? sorted[0];
  const selTpl = data.templates.find((t) => t.id === sel?.templateId);

  const addCategory = () => {
    const tplId = uid("tpl");
    const catId = uid("cat");
    const color = TAG_COLORS[sorted.length % TAG_COLORS.length];
    const order = Math.max(0, ...data.categories.map((c) => c.order ?? 0)) + 1;
    commit((d) => ({
      ...d,
      templates: [...d.templates, { id: tplId, name: "新分类模板", fields: [], builtin: false }],
      categories: [
        ...d.categories,
        { id: catId, name: "新分类", icon: "📁", color, templateId: tplId, builtin: false, order },
      ],
    }));
    setDelErr("");
    setSelId(catId);
    setRev((r) => r + 1);
    pushToast("ok", "已新增分类，请在右侧修改名称、图标与字段模板后点击「保存分类与模板」");
  };

  return (
    <div className="tpl-layout">
      <div>
        <div className="row between" style={{ marginBottom: 8 }}>
          <span className="small muted" style={{ fontWeight: 600 }}>
            分类（{sorted.length}）
          </span>
          <button type="button" className="btn sm" onClick={addCategory} title="新增分类">
            <Plus size={14} />
            新增
          </button>
        </div>
        <div className="tpl-cats">
          {sorted.map((c) => {
            const count = data.items.filter((it) => it.categoryId === c.id && !it.deletedAt).length;
            return (
              <button
                key={c.id}
                type="button"
                className={`tpl-cat ${sel?.id === c.id ? "active" : ""}`}
                onClick={() => {
                  setSelId(c.id);
                  setDelErr("");
                }}
              >
                <span>{c.icon || "📁"}</span>
                <span className="n">{c.name}</span>
                <span className="nav-count" style={{ fontSize: 11, color: "var(--muted)" }}>
                  {count}
                </span>
              </button>
            );
          })}
        </div>
        <div className="hint" style={{ marginTop: 10 }}>
          字段模板决定新建账号时自动出现的额外字段；内置的「标题、用户名、密码、网址、分类、标签、备注」始终存在。
        </div>
      </div>

      <div className="tpl-panel">
        {delErr ? <ErrorBox>{delErr}</ErrorBox> : null}
        {sel ? (
          <CategoryEditor
            key={`${sel.id}:${rev}:${sel.templateId}`}
            ctx={ctx}
            cat={sel}
            tpl={selTpl}
            categories={sorted}
            templates={data.templates}
            onSaved={() => setRev((r) => r + 1)}
            onDeleted={() => {
              setDelErr("");
              setSelId("");
              setRev((r) => r + 1);
            }}
            onError={setDelErr}
          />
        ) : (
          <div className="hint">没有分类。请点击左侧「新增」创建一个分类。</div>
        )}
      </div>
    </div>
  );
}

function CategoryEditor(props: {
  ctx: SettingsCtx;
  cat: Category;
  tpl: Template | undefined;
  categories: Category[];
  templates: Template[];
  onSaved: () => void;
  onDeleted: () => void;
  onError: (msg: string) => void;
}) {
  const { ctx, cat, tpl, categories, templates, onSaved, onDeleted, onError } = props;
  const { data, commit, pushToast, confirm } = ctx;
  const [name, setName] = useState(cat.name);
  const [icon, setIcon] = useState(cat.icon || "📁");
  const [color, setColor] = useState(cat.color || "#22d3ee");
  const [templateId, setTemplateId] = useState(cat.templateId);
  const [tplName, setTplName] = useState(tpl?.name ?? "模板");
  const [fields, setFields] = useState<DraftField[]>(toDraftFields(tpl?.fields ?? []));
  const [err, setErr] = useState("");

  const sharedWith = categories.filter((c) => c.templateId === templateId && c.id !== cat.id);
  const itemsInCat = data.items.filter((it) => it.categoryId === cat.id);

  const patchField = (id: string, p: Partial<DraftField>) =>
    setFields((list) => list.map((f) => (f.id === id ? { ...f, ...p } : f)));

  const moveField = (index: number, dir: -1 | 1) => {
    const j = index + dir;
    if (j < 0 || j >= fields.length) return;
    setFields((list) => {
      const next = [...list];
      [next[index], next[j]] = [next[j], next[index]];
      return next;
    });
  };

  const removeField = (id: string) => setFields((list) => list.filter((f) => f.id !== id));

  const addField = () =>
    setFields((list) => [...list, { id: uid("f"), label: "", type: "text", sensitive: false, optionsText: "" }]);

  const chooseTemplate = (id: string) => {
    setTemplateId(id);
    const t = templates.find((x) => x.id === id);
    setTplName(t?.name ?? "");
    setFields(toDraftFields(t?.fields ?? []));
  };

  const save = () => {
    setErr("");
    const n = name.trim();
    if (!n) {
      setErr("分类名称不能为空");
      return;
    }
    const bad = fields.find((f) => !f.label.trim());
    if (bad) {
      setErr("存在未填写名称的字段，请填写名称或删除该字段");
      return;
    }
    const labels = fields.map((f) => f.label.trim());
    const dup = labels.find((l, i) => labels.indexOf(l) !== i);
    if (dup) {
      setErr(`字段名称重复：「${dup}」。请使用不同名称。`);
      return;
    }
    const nextFields: TemplateField[] = fields.map((f) => {
      const base: TemplateField = {
        id: f.id,
        label: f.label.trim(),
        type: f.type,
        sensitive: !!f.sensitive,
      };
      if (f.type === "select" || f.type === "multiselect") base.options = splitOptions(f.optionsText);
      return base;
    });
    const nextTplName = tplName.trim() || `${n}模板`;
    commit((d) => ({
      ...d,
      categories: d.categories.map((c) =>
        c.id === cat.id
          ? { ...c, name: n, icon: icon.trim() || "📁", color, templateId }
          : c,
      ),
      templates: d.templates.map((t) =>
        t.id === templateId ? { ...t, name: nextTplName, fields: nextFields } : t,
      ),
    }));
    onError("");
    pushToast("ok", "分类与字段模板已保存（对之后新建的账号和点击「同步模板字段」时生效）");
    onSaved();
  };

  const del = () => {
    onError("");
    if (categories.length <= 1) {
      setErr("至少需要保留一个分类");
      return;
    }
    const fallback = categories.find((c) => c.id !== cat.id);
    if (!fallback) return;
    const n = itemsInCat.filter((it) => !it.deletedAt).length;
    const recycled = itemsInCat.length - n;
    confirm({
      title: "删除分类",
      danger: true,
      confirmLabel: "删除分类",
      message: (
        <>
          将删除分类「{cat.name}」。
          {n + recycled > 0 ? (
            <>
              其中 {n > 0 ? `${n} 个账号` : ""}
              {n > 0 && recycled > 0 ? "及" : ""}
              {recycled > 0 ? `回收站中的 ${recycled} 个账号` : ""}
              会移到「{fallback.name}」，不会丢失。
            </>
          ) : (
            "该分类下没有账号。"
          )}
          <br />
          字段模板与已有账号中的自定义字段会保留。此操作无法撤销（可从备份恢复）。
        </>
      ),
      onConfirm: () => {
        commit((d) => ({
          ...d,
          categories: d.categories.filter((c) => c.id !== cat.id),
          items: d.items.map((it) => (it.categoryId === cat.id ? { ...it, categoryId: fallback.id } : it)),
        }));
        pushToast("ok", `分类「${cat.name}」已删除`);
        onDeleted();
      },
    });
  };

  return (
    <>
      <div className="set-card">
        <div className="row wrap" style={{ alignItems: "flex-end", gap: 12 }}>
          <div className="field" style={{ flex: "1 1 220px" }}>
            <label>分类名称</label>
            <input className="input" value={name} maxLength={20} onChange={(e) => setName(e.target.value)} />
          </div>
          <div className="field" style={{ width: 84 }}>
            <label>图标</label>
            <input className="input" value={icon} maxLength={4} style={{ textAlign: "center", fontSize: 17 }} onChange={(e) => setIcon(e.target.value)} />
          </div>
          <div className="field" style={{ width: 96 }}>
            <label>颜色</label>
            <input
              type="color"
              value={color}
              onChange={(e) => setColor(e.target.value)}
              style={{ width: "100%", height: 38, padding: 3, borderRadius: 10, border: "1px solid var(--border)", background: "var(--bg-grad-2)", cursor: "pointer" }}
            />
          </div>
          <div className="row" style={{ paddingBottom: 6 }}>
            {TAG_COLORS.map((c) => (
              <button
                key={c}
                type="button"
                title={c}
                onClick={() => setColor(c)}
                style={{
                  width: 20,
                  height: 20,
                  borderRadius: "50%",
                  background: c,
                  border: color.toLowerCase() === c.toLowerCase() ? "2px solid var(--text)" : "2px solid transparent",
                  cursor: "pointer",
                  padding: 0,
                }}
              />
            ))}
          </div>
        </div>
        <div className="hint">
          该分类当前有 {itemsInCat.filter((it) => !it.deletedAt).length} 个账号（回收站中 {itemsInCat.length - itemsInCat.filter((it) => !it.deletedAt).length} 个）。
        </div>
      </div>

      <div className="set-card">
        <div className="row wrap" style={{ alignItems: "flex-end" }}>
          <div className="field" style={{ flex: "1 1 200px" }}>
            <label>使用的字段模板</label>
            <select className="select" value={templateId} onChange={(e) => chooseTemplate(e.target.value)}>
              {!templates.some((t) => t.id === templateId) ? (
                <option value={templateId}>{tplName || "模板"}</option>
              ) : null}
              {templates.map((t) => (
                <option key={t.id} value={t.id}>
                  {t.name}（{t.fields.length} 个字段）
                </option>
              ))}
            </select>
          </div>
          <div className="field" style={{ flex: "1 1 200px" }}>
            <label>模板名称</label>
            <input className="input" value={tplName} maxLength={30} onChange={(e) => setTplName(e.target.value)} />
          </div>
        </div>
        {sharedWith.length > 0 ? (
          <div className="info-box">
            <div>
              该模板同时被 {sharedWith.length} 个其他分类使用（{sharedWith.map((c) => c.name).join("、")}）。修改字段与模板名称会同时影响这些分类之后新建的账号。
            </div>
          </div>
        ) : null}

        <div className="row between">
          <h4>模板字段（{fields.length}）</h4>
          <button type="button" className="btn sm" onClick={addField}>
            <Plus size={14} />
            添加字段
          </button>
        </div>

        {fields.length === 0 ? (
          <div className="hint">
            该模板没有额外字段，新建账号时只显示标题、用户名、密码、网址、分类、标签和备注。可点击「添加字段」增加，例如「区服」「绑定手机」「二级密码」。
          </div>
        ) : null}

        {fields.map((f, i) => (
          <div className="tpl-field-row" key={f.id}>
            <input
              className="input"
              value={f.label}
              placeholder="字段名称（例如：区服/服务器）"
              maxLength={30}
              onChange={(e) => patchField(f.id, { label: e.target.value })}
            />
            <select
              className="select"
              value={f.type}
              onChange={(e) => patchField(f.id, { type: e.target.value as FieldType })}
            >
              {FIELD_TYPES.map((t) => (
                <option key={t} value={t}>
                  {FIELD_TYPE_LABELS[t]}
                </option>
              ))}
            </select>
            <label className="sensitive-label" title="敏感字段在编辑时默认隐藏">
              <input
                type="checkbox"
                checked={!!f.sensitive}
                onChange={(e) => patchField(f.id, { sensitive: e.target.checked })}
              />
              敏感
            </label>
            <div className="tpl-field-mini">
              <button type="button" className="icon-btn" title="上移" disabled={i === 0} onClick={() => moveField(i, -1)}>
                <ArrowUp size={14} />
              </button>
              <button type="button" className="icon-btn" title="下移" disabled={i === fields.length - 1} onClick={() => moveField(i, 1)}>
                <ArrowDown size={14} />
              </button>
              <button type="button" className="icon-btn danger" title="删除字段" onClick={() => removeField(f.id)}>
                <X size={15} />
              </button>
            </div>
            {f.type === "select" || f.type === "multiselect" ? (
              <div className="opts">
                <span className="hint" style={{ whiteSpace: "nowrap" }}>
                  可选项（逗号分隔）
                </span>
                <input
                  className="input"
                  value={f.optionsText}
                  placeholder="例如：未实名，已实名，未成年限制"
                  onChange={(e) => patchField(f.id, { optionsText: e.target.value })}
                />
              </div>
            ) : null}
          </div>
        ))}
      </div>

      {err ? <ErrorBox>{err}</ErrorBox> : null}

      <div className="row between wrap">
        <button type="button" className="btn danger sm" onClick={del}>
          <Trash2 size={14} />
          删除此分类
        </button>
        <button type="button" className="btn primary" onClick={save}>
          <Save size={15} />
          保存分类与模板
        </button>
      </div>
    </>
  );
}
