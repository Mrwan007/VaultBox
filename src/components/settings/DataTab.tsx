import { useMemo, useState } from "react";
import { Download, FileText, Lock, Upload, X } from "lucide-react";
import { api, errText } from "../../api";
import type { Item, UnlockMode, VaultData } from "../../types";
import {
  ensureTags,
  fieldsFromTemplate,
  fileStamp,
  formatBytes,
  formatDateTime,
  nowIso,
  parseCsv,
  templateOf,
  toCsv,
  uid,
} from "../../utils";
import { SecretPromptDialog } from "../SecretPromptDialog";
import type { SettingsCtx } from "./common";

type CsvTarget =
  | "ignore"
  | "title"
  | "username"
  | "password"
  | "url"
  | "notes"
  | "category"
  | "tags";

const CSV_TARGETS: Array<{ value: CsvTarget; label: string }> = [
  { value: "ignore", label: "忽略此列" },
  { value: "title", label: "标题（必填项，缺失时用用户名代替）" },
  { value: "username", label: "用户名 / 账号" },
  { value: "password", label: "密码" },
  { value: "url", label: "网址" },
  { value: "notes", label: "备注" },
  { value: "category", label: "分类（按已有分类名称匹配）" },
  { value: "tags", label: "标签（逗号或分号分隔）" },
];

function guessTarget(header: string): CsvTarget {
  const h = header.trim().toLowerCase();
  if (!h) return "ignore";
  if (/(password|passwd|pwd|密码)/.test(h)) return "password";
  if (/(tag|标签)/.test(h)) return "tags";
  if (/(category|分类|类别|分组)/.test(h)) return "category";
  if (/(title|名称|标题|标题名)/.test(h) && !/user|账号|用户名|账户/.test(h)) return "title";
  if (/(username|user|login|account|账号|用户名|账户|email|邮箱|手机)/.test(h)) return "username";
  if (/(url|website|site|网址|网站|链接|地址)/.test(h)) return "url";
  if (/(note|notes|备注|说明|comment|memo)/.test(h)) return "notes";
  return "ignore";
}

const EMPTY_VALUES: Record<CsvTarget, string> = {
  ignore: "",
  title: "",
  username: "",
  password: "",
  url: "",
  notes: "",
  category: "",
  tags: "",
};

function collectRow(row: string[], mapping: CsvTarget[]): Record<CsvTarget, string> {
  const out: Record<CsvTarget, string> = { ...EMPTY_VALUES };
  mapping.forEach((t, i) => {
    if (t === "ignore") return;
    const v = (row[i] ?? "").trim();
    if (v && !out[t]) out[t] = v;
  });
  return out;
}

interface WizardState {
  file: string;
  headers: string[];
  rows: string[][];
  mapping: CsvTarget[];
  defaultCategoryId: string;
}

function buildCsv(data: VaultData): string {
  const rows: string[][] = [
    [
      "标题",
      "用户名",
      "密码",
      "网址",
      "备注",
      "分类",
      "标签",
      "收藏",
      "创建时间",
      "更新时间",
      "自定义字段",
    ],
  ];
  for (const it of data.items) {
    if (it.deletedAt) continue;
    const cat = data.categories.find((c) => c.id === it.categoryId);
    const custom = it.customFields
      .filter((f) => f.label.trim() || f.value)
      .map((f) => ({ label: f.label, type: f.type, value: f.value }));
    rows.push([
      it.title,
      it.username,
      it.password,
      it.url,
      it.notes,
      cat?.name ?? "",
      it.tags.join("，"),
      it.favorite ? "是" : "否",
      it.createdAt,
      it.updatedAt,
      custom.length ? JSON.stringify(custom) : "",
    ]);
  }
  return toCsv(rows);
}

function buildJson(data: VaultData): string {
  return JSON.stringify(
    {
      exportedAt: nowIso(),
      note: "VaultBox 明文 JSON 导出（未加密）。请妥善保管，用完后及时删除。",
      ...data,
    },
    null,
    2,
  );
}

export function DataTab({ ctx }: { ctx: SettingsCtx }) {
  const { data, commit, flushSave, pushToast } = ctx;
  const [prompt, setPrompt] = useState<"csv" | "json" | null>(null);
  const [wizard, setWizard] = useState<WizardState | null>(null);
  const [busy, setBusy] = useState(false);

  const activeCount = data.items.filter((it) => !it.deletedAt).length;

  // ---- encrypted backup export ------------------------------------------
  const exportEncrypted = async () => {
    try {
      const file = await api.pickSave(
        `VaultBox_加密备份_${fileStamp()}.vaultbox`,
        "导出一份加密备份文件",
        "backup",
      );
      if (!file) return;
      // export_backup reads vault.vbx on disk: persist pending edits first.
      const saved = await flushSave();
      if (!saved) {
        pushToast("err", "保存当前更改失败，已取消导出加密备份");
        return;
      }
      const sum = await api.exportBackup(file);
      pushToast(
        "ok",
        `已导出加密备份：${sum.name}（${formatBytes(sum.size)}，已回读校验；可用当前主密码或恢复密钥恢复）`,
      );
    } catch (e) {
      pushToast("err", `导出加密备份失败：${errText(e)}`);
    }
  };

  // ---- plaintext export (after re-auth) -----------------------------------
  const doExport = async (kind: "csv" | "json", secret: string, mode: UnlockMode): Promise<boolean> => {
    const ok = await api.verifySecret(secret, mode);
    if (!ok) {
      throw new Error(mode === "password" ? "主密码错误，请重试" : "恢复密钥不正确，请重试");
    }
    const stamp = fileStamp();
    const name = `VaultBox_明文导出_${stamp}.${kind}`;
    const file = await api.pickSave(
      name,
      kind === "csv" ? "导出明文 CSV（文件不加密）" : "导出明文 JSON（文件不加密）",
      kind,
    );
    if (!file) return true; // user cancelled the save dialog: close the prompt
    const content = kind === "csv" ? buildCsv(data) : buildJson(data);
    await api.writeTextFile(file, content);
    pushToast(
      "ok",
      `已导出明文${kind === "csv" ? " CSV" : " JSON"}（${activeCount} 个账号，未加密）：${file}。请妥善保管，用完后及时删除。`,
    );
    return true;
  };

  // ---- CSV import wizard ---------------------------------------------------
  const startImport = async () => {
    try {
      const info = await api.pickFile("选择要导入的 CSV 文件（UTF-8）", "csv");
      if (!info) return;
      const text = await api.readTextFile(info.path);
      const parsed = parseCsv(text);
      if (parsed.length === 0) {
        pushToast("err", "CSV 文件为空");
        return;
      }
      const headers = parsed[0].map((h, i) => (h.trim() ? h.trim() : `第 ${i + 1} 列`));
      const rows = parsed.slice(1).filter((r) => r.some((c) => c.trim() !== ""));
      if (rows.length === 0) {
        pushToast("err", "CSV 文件中只有表头，没有数据行");
        return;
      }
      const mapping = headers.map(guessTarget);
      if (!mapping.some((m) => m !== "ignore")) mapping[0] = "title";
      setWizard({
        file: info.path,
        headers,
        rows,
        mapping,
        defaultCategoryId: data.categories[0]?.id ?? "",
      });
    } catch (e) {
      pushToast("err", `读取 CSV 失败：${errText(e)}`);
    }
  };

  const preview = useMemo(() => {
    if (!wizard) return null;
    const samples = wizard.rows.slice(0, 3).map((r) => collectRow(r, wizard.mapping));
    let valid = 0;
    for (const r of wizard.rows) {
      const v = collectRow(r, wizard.mapping);
      if (v.title || v.username || v.password || v.notes) valid += 1;
    }
    return { samples, valid, total: wizard.rows.length };
  }, [wizard]);

  const runImport = () => {
    if (!wizard || !preview) return;
    const now = nowIso();
    const defCat =
      data.categories.find((c) => c.id === wizard.defaultCategoryId) ?? data.categories[0];
    const newItems: Item[] = [];
    const tagNames: string[] = [];
    let skipped = 0;
    for (const row of wizard.rows) {
      const v = collectRow(row, wizard.mapping);
      if (!v.title && !v.username && !v.password && !v.notes) {
        skipped += 1;
        continue;
      }
      const catMatch = v.category
        ? data.categories.find(
            (c) => c.name.trim().toLowerCase() === v.category.trim().toLowerCase(),
          )
        : undefined;
      const cat = catMatch ?? defCat;
      const tpl = cat ? templateOf(data, cat.templateId) : undefined;
      const tags = Array.from(
        new Set(
          v.tags
            .split(/[,，;；|]/)
            .map((s) => s.trim())
            .filter(Boolean),
        ),
      );
      tagNames.push(...tags);
      newItems.push({
        id: uid("item"),
        title: v.title || v.username || "未命名账号（导入）",
        username: v.username,
        password: v.password,
        url: v.url,
        notes: v.notes,
        categoryId: cat?.id ?? "",
        tags,
        favorite: false,
        customFields: fieldsFromTemplate(tpl),
        createdAt: now,
        updatedAt: now,
        passwordUpdatedAt: now,
        passwordHistory: [],
        lastUsedAt: null,
        deletedAt: null,
        expireAt: null,
      });
    }
    if (newItems.length === 0) {
      pushToast("err", "没有可导入的行：请至少把一列映射为标题、用户名、密码或备注");
      return;
    }
    commit((d) => ({
      ...d,
      items: [...d.items, ...newItems],
      tags: ensureTags(d.tags, tagNames),
    }));
    pushToast(
      "ok",
      `已导入 ${newItems.length} 个账号${skipped ? `，跳过 ${skipped} 行空数据` : ""}。可在列表中搜索查看。`,
    );
    setWizard(null);
  };

  return (
    <>
      <div>
        <h3>
          <FileText size={17} />
          导入与导出
        </h3>
        <div className="sub">
          所有导入导出都在本机完成。当前保险库有 {activeCount} 个账号（不含回收站）。
        </div>
      </div>

      <div className="warn-box">
        <Lock size={16} />
        <div>
          <b>明文导出不加密。</b>CSV / JSON 明文文件中的密码任何人用记事本都能看到；导出前需要通过主密码或恢复密钥再次验证身份。明文文件只建议用于迁移到其他密码管理器，使用后请立即安全删除。日常备份请优先使用加密备份（.vaultbox）。
        </div>
      </div>

      <div className="set-card">
        <h4>导出</h4>
        <div className="set-row">
          <div className="grow">
            <div className="t">加密备份文件（.vaultbox）</div>
            <div className="s">推荐。自包含加密备份，用当前主密码或恢复密钥即可在任何电脑上恢复。</div>
          </div>
          <button type="button" className="btn primary" onClick={() => void exportEncrypted()}>
            <Download size={15} />
            导出加密备份…
          </button>
        </div>
        <div className="divider" />
        <div className="set-row">
          <div className="grow">
            <div className="t">明文 CSV（表格软件可读）</div>
            <div className="s">列：标题、用户名、密码、网址、备注、分类、标签、收藏、创建/更新时间、自定义字段（JSON）。需再次验证主密码或恢复密钥。</div>
          </div>
          <button type="button" className="btn" onClick={() => setPrompt("csv")}>
            <Download size={15} />
            导出明文 CSV…
          </button>
        </div>
        <div className="divider" />
        <div className="set-row">
          <div className="grow">
            <div className="t">明文 JSON（完整数据）</div>
            <div className="s">包含全部账号、分类、模板、标签与设置的明文 JSON。需再次验证主密码或恢复密钥。</div>
          </div>
          <button type="button" className="btn" onClick={() => setPrompt("json")}>
            <Download size={15} />
            导出明文 JSON…
          </button>
        </div>
      </div>

      <div className="set-card">
        <div className="row between wrap">
          <div className="grow">
            <h4>从 CSV 导入</h4>
            <div className="sub">
              支持 UTF-8 编码（可带 BOM）的逗号分隔文件，第一行作为表头；导入时会显示列映射向导和预览，确认后才会写入保险库。
            </div>
          </div>
          <button type="button" className="btn primary" onClick={() => void startImport()} disabled={busy}>
            <Upload size={15} />
            选择 CSV 文件…
          </button>
        </div>

        {wizard && preview ? (
          <div style={{ border: "1px solid var(--border-strong)", borderRadius: 13, padding: 14, display: "flex", flexDirection: "column", gap: 12, background: "rgba(148,178,214,0.03)" }}>
            <div className="row between wrap">
              <div className="grow" style={{ minWidth: 0 }}>
                <div style={{ fontWeight: 650, fontSize: 13.5 }}>列映射与预览</div>
                <div className="mono" style={{ fontSize: 11.5, color: "var(--muted)", wordBreak: "break-all" }}>
                  {wizard.file}
                </div>
              </div>
              <button type="button" className="icon-btn" title="取消导入" onClick={() => setWizard(null)}>
                <X size={17} />
              </button>
            </div>

            <div className="hint">
              共 {preview.total} 行数据，其中 {preview.valid} 行可导入{preview.total > preview.valid ? `，${preview.total - preview.valid} 行因未映射到标题/用户名/密码/备注而跳过` : ""}。系统已根据表头自动猜测映射，可手动调整；同一目标映射多列时以第一个非空值为准。
            </div>

            <div className="mapping-grid">
              {wizard.headers.map((h, i) => (
                <div className="map-row" key={i}>
                  <span className="colname" title={h}>
                    {h}
                  </span>
                  <select
                    className="select"
                    value={wizard.mapping[i]}
                    onChange={(e) => {
                      const next = [...wizard.mapping];
                      next[i] = e.target.value as CsvTarget;
                      setWizard({ ...wizard, mapping: next });
                    }}
                  >
                    {CSV_TARGETS.map((t) => (
                      <option key={t.value} value={t.value}>
                        {t.label}
                      </option>
                    ))}
                  </select>
                </div>
              ))}
            </div>

            <div>
              <div className="hint" style={{ marginBottom: 6 }}>
                预览（前 3 行，密码不显示）：
              </div>
              <div className="preview-table-wrap">
                <table className="preview-table">
                  <thead>
                    <tr>
                      <th>标题</th>
                      <th>用户名</th>
                      <th>密码</th>
                      <th>网址</th>
                      <th>分类</th>
                      <th>标签</th>
                      <th>备注</th>
                    </tr>
                  </thead>
                  <tbody>
                    {preview.samples.map((s, i) => (
                      <tr key={i}>
                        <td>{s.title || <span className="muted">（用用户名代替）</span>}</td>
                        <td>{s.username}</td>
                        <td>{s.password ? "••••••（已填写）" : ""}</td>
                        <td>{s.url}</td>
                        <td>{s.category || <span className="muted">（默认分类）</span>}</td>
                        <td>{s.tags}</td>
                        <td>{s.notes}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            </div>

            <div className="row wrap between">
              <div className="row wrap">
                <span className="small muted">分不出类别的行归入：</span>
                <select
                  className="select"
                  style={{ width: 190, height: 34 }}
                  value={wizard.defaultCategoryId}
                  onChange={(e) => setWizard({ ...wizard, defaultCategoryId: e.target.value })}
                >
                  {data.categories.map((c) => (
                    <option key={c.id} value={c.id}>
                      {c.icon} {c.name}
                    </option>
                  ))}
                </select>
              </div>
              <div className="row">
                <button type="button" className="btn" onClick={() => setWizard(null)}>
                  取消
                </button>
                <button type="button" className="btn primary" onClick={runImport} disabled={preview.valid === 0}>
                  <Upload size={15} />
                  导入 {preview.valid} 个账号
                </button>
              </div>
            </div>
          </div>
        ) : (
          <div className="hint">
            导入的账号会生成所选分类的模板字段（留空），不会自动去重；导入前请确认已有一份最新备份。示例表头：<span className="mono">title,username,password,url,notes,category,tags</span>。
          </div>
        )}
      </div>

      {prompt ? (
        <SecretPromptDialog
          title={prompt === "csv" ? "导出明文 CSV 前验证身份" : "导出明文 JSON 前验证身份"}
          icon={<Lock size={18} color="var(--warning)" />}
          sub="导出明文文件会暴露所有密码。请先使用主密码或恢复密钥确认是你本人操作；验证通过后才会弹出保存位置选择框。"
          submitLabel="验证并选择保存位置"
          onClose={() => setPrompt(null)}
          onSubmit={(secret, mode) => doExport(prompt, secret, mode)}
        />
      ) : null}
    </>
  );
}
