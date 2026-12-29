import { open } from "@tauri-apps/plugin-dialog";
import { LockSimple } from "@phosphor-icons/react/LockSimple";
import { useEffect, useRef, useState } from "react";
import * as v from "valibot";
import { Icon } from "../../components/Icon";
import { ImeInput, ImeTextarea } from "../../components/ImeTextField";
import { MarkdownView } from "../../components/MarkdownView";
import { backendErrorMessage } from "../../lib/backend";
import { AgentSkillCreateChoices } from "./CreateAgentSkillSelect";
import { agentSkillInstructionLimit, customAgentSkillSchema, filterAgentSkills, isAgentSkillNameAllowed, isLibTvSkillId, type AgentSkill, type CustomAgentSkill } from "./createAgentModel";
import type { MarketSkillImport } from "./createSkillMarketData";
import { JimengIcon } from "./JimengIcon";
import { discardCreateSkillImport, importCreateSkillPackage, importedSkillDraft, readCreateSkillPackage, skillPackageDisplayPath } from "./createSkillPackages";

export type AgentSkillLibraryView = "browse" | "manage" | "manual" | "agent" | "upload" | "download";
export function newAgentSkill(): CustomAgentSkill {
  return { id: crypto.randomUUID(), name: "", description: "", instructions: "", enabled: true };
}

export function parseAgentSkillDraft(raw: string): CustomAgentSkill {
  const text = raw.trim().replace(/^```(?:json)?\s*|\s*```$/gi, "");
  const parsed = v.parse(customAgentSkillSchema, { ...JSON.parse(text), id: crypto.randomUUID(), enabled: true });
  return parsed;
}

const formats = [["加粗", "B", "**", "**"], ["删除线", "S", "~~", "~~"], ["斜体", "I", "*", "*"],
  ["下划线", "U", "<u>", "</u>"], ["项目列表", "☷", "\n- ", ""], ["编号列表", "☰", "\n1. ", ""],
  ["引用", "❝", "\n> ", ""], ["表格", "▦", "\n| 列一 | 列二 |\n| --- | --- |\n| ", " | |\n"],
  ["代码", "</>", "\n```\n", "\n```\n"]] as const;

export function CreateSkillLibrary({ view, initialDraft, marketImport, skills, customSkills, onSave, onDelete, onSelect, onCreateWithAgent, onClose }: {
  readonly view: AgentSkillLibraryView;
  readonly initialDraft?: CustomAgentSkill | undefined;
  readonly marketImport?: MarketSkillImport | undefined;
  readonly skills: readonly AgentSkill[];
  readonly customSkills: readonly CustomAgentSkill[];
  readonly onSave: (skill: CustomAgentSkill) => Promise<void>;
  readonly onDelete: (id: string) => Promise<void>;
  readonly onSelect: (skill: AgentSkill) => void;
  readonly onCreateWithAgent: () => void;
  readonly onClose: () => void;
}) {
  const dialog = useRef<HTMLDialogElement>(null);
  const editor = useRef<HTMLTextAreaElement>(null);
  const [query, setQuery] = useState("");
  const [selected, setSelected] = useState<string | null>(skills[0]?.id ?? null);
  const [draft, setDraft] = useState<CustomAgentSkill | null>(() => initialDraft ?? (view === "manual" ? newAgentSkill() : null));
  const [importTarget, setImportTarget] = useState(view === "upload" ? marketImport : undefined);
  const [packageAction, setPackageAction] = useState<"upload" | "download" | null>(
    view === "upload" || view === "download" ? view : null,
  );
  const [url, setUrl] = useState("");
  const [packageFiles, setPackageFiles] = useState<{ id: string; files: readonly string[] } | null>(null);
  const stagedPackage = useRef<string | null>(null);
  const mounted = useRef(false);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState("");
  const [preview, setPreview] = useState(false);
  const [expanded, setExpanded] = useState(false);
  const [creating, setCreating] = useState(false);
  const [confirmDelete, setConfirmDelete] = useState(false);
  const current = skills.find(item => item.id === selected);
  const visible = filterAgentSkills(skills, query);
  const checked = draft ? v.safeParse(customAgentSkillSchema, draft) : null;
  const exists = Boolean(draft && customSkills.some(skill => skill.id === draft.id));

  useEffect(() => {
    mounted.current = true;
    if (!dialog.current?.open) dialog.current?.showModal();
    return () => {
      mounted.current = false;
      releaseStagedPackage();
    };
  }, []);

  const packageId = draft?.packageId;
  useEffect(() => {
    if (!packageId) return;
    let live = true;
    void readCreateSkillPackage(packageId).then(
      pack => { if (live) setPackageFiles({ id: packageId, files: pack.files.map(file => file.path) }); },
      error => { if (live) setError(backendErrorMessage(error)); },
    );
    return () => { live = false; };
  }, [packageId]);

  function releaseStagedPackage() {
    const id = stagedPackage.current;
    stagedPackage.current = null;
    if (id) void discardCreateSkillImport(id).catch(() => undefined);
  }

  function select(id: string) {
    releaseStagedPackage();
    setSelected(id);
    setDraft(customSkills.find(item => item.id === id) ?? null);
    setPackageAction(null);
    setImportTarget(undefined);
    setPreview(false);
    setExpanded(false);
    setError("");
    setConfirmDelete(false);
  }

  function openDraft(value: CustomAgentSkill) {
    releaseStagedPackage();
    setDraft(value);
    setPackageAction(null);
    setImportTarget(undefined);
    setPreview(false);
    setExpanded(false);
    setCreating(false);
    setError("");
    setConfirmDelete(false);
  }

  function openPackage(action: "upload" | "download") {
    releaseStagedPackage();
    setDraft(null);
    setPackageAction(action);
    setImportTarget(undefined);
    setCreating(false);
    setError("");
  }

  async function loadPackage(action: "upload" | "download") {
    setSaving(true);
    setError("");
    let unclaimed: string | null = null;
    try {
      const source = action === "download" ? { kind: "download" as const, url: url.trim() } : null;
      const requiresPackage = importTarget?.requiresPackage;
      const path = source ? null : await open({ title: "导入技能包", multiple: false, filters: requiresPackage
        ? [{ name: "ZIP 技能包", extensions: ["zip"] }]
        : [{ name: "Markdown 或技能压缩包", extensions: ["md", "zip"] }] });
      if (!source && typeof path !== "string") return;
      const pack = source ? await importCreateSkillPackage(source)
        : await importCreateSkillPackage({ kind: "file", path: path as string });
      unclaimed = pack.packageId;
      if (requiresPackage && (await readCreateSkillPackage(pack.packageId)).files.length <= 1) {
        throw new Error("请选择包含 SKILL.md 和所需资源文件的完整 ZIP 技能包。");
      }
      if (!mounted.current) return;
      const value = importedSkillDraft(pack);
      openDraft(importTarget ? { ...value, id: importTarget.id, name: importTarget.name, description: importTarget.description } : value);
      stagedPackage.current = unclaimed;
      unclaimed = null;
    } catch (error) {
      if (mounted.current) setError(backendErrorMessage(error));
    } finally {
      if (unclaimed) void discardCreateSkillImport(unclaimed).catch(() => undefined);
      if (mounted.current) setSaving(false);
    }
  }

  async function save() {
    if (!checked?.success) return;
    setSaving(true); setError("");
    const output = checked.output;
    const pending = stagedPackage.current === output.packageId ? stagedPackage.current : null;
    if (pending) stagedPackage.current = null;
    try {
      await onSave(output);
      select(output.id);
      setDraft(output);
    } catch (error) {
      if (pending && mounted.current) stagedPackage.current = pending;
      setError(backendErrorMessage(error));
    }
    finally { setSaving(false); }
  }

  async function remove() {
    if (!draft || !exists) return;
    setSaving(true); setError("");
    try { await onDelete(draft.id); select(skills.find(item => item.official)?.id ?? ""); }
    catch (error) { setError(backendErrorMessage(error)); }
    finally { setSaving(false); }
  }

  function wrap(before: string, after: string) {
    const element = editor.current;
    if (!element || !draft) return;
    const { selectionStart: start, selectionEnd: end } = element;
    const content = draft.instructions.slice(0, start) + before + draft.instructions.slice(start, end) + after + draft.instructions.slice(end);
    if (content.length > agentSkillInstructionLimit(draft)) return;
    setDraft({ ...draft, instructions: content });
    requestAnimationFrame(() => { element.focus(); element.setSelectionRange(start + before.length, end + before.length); });
  }

  return <dialog ref={dialog} className="create-skill-library" aria-label="技能" onCancel={event => { event.preventDefault(); if (!saving) onClose(); }}>
    <div className="create-skill-library__layout">
      <aside className="create-skill-library__sidebar">
        <label className="create-skill-library__search"><Icon name="magnifying-glass" size="xs" />
          <ImeInput type="search" value={query} onValueChange={setQuery} aria-label="搜索技能" placeholder="搜索技能" />
        </label>
        <div className="create-skill-library__new" onMouseEnter={() => setCreating(true)} onMouseLeave={() => setCreating(false)}>
          <button type="button" aria-expanded={creating} disabled={saving} onClick={() => setCreating(true)}>
            <Icon name="plus" size="xs" />新建技能<Icon name="caret-right" size="xs" />
          </button>
          {creating && <div className="create-skill-library__create">
            <AgentSkillCreateChoices onChoose={action => {
              if (action === "agent") onCreateWithAgent();
              else if (action === "manual") openDraft(newAgentSkill());
              else openPackage("upload");
            }} />
          </div>}
        </div>
        <div className="create-skill-library__sections">
        {([true, false] as const).map(official => {
          const items = visible.filter(item => item.official === official);
          return items.length > 0 && <details open key={String(official)}>
            <summary>{official ? "内置" : "我的技能"}</summary>
            {items.map(item => <button type="button" key={item.id} aria-pressed={item.id === selected && (draft === null || draft.id === item.id)}
              disabled={saving} onClick={() => select(item.id)}><JimengIcon name="skill" />{item.name}{!item.enabled && <small>已停用</small>}</button>)}
          </details>;
        })}
        {visible.length === 0 && <p>没有匹配的技能</p>}
        </div>
      </aside>
      <main className="create-skill-library__main" data-expanded={expanded || undefined}>
        <header><h2>{draft ? exists ? "编辑技能" : "创建技能"
          : packageAction === "upload" ? importTarget ? "导入技能包" : "上传技能"
          : packageAction === "download" ? "下载技能包" : current?.name ?? "本地技能库"}</h2>
          <div className="create-skill-library__header-actions">
            {!draft && !packageAction && current && <button type="button" className="create-skill-library__use"
              onClick={() => onSelect(current)} disabled={!current.enabled}>去使用</button>}
            <button type="button" disabled={saving} onClick={onClose} aria-label="关闭技能"><Icon name="x" size="sm" /></button>
          </div></header>
        {draft ? <>
          <label className="create-skill-library__field"><span>技能名称<span aria-hidden="true">*</span></span>
              <ImeInput required value={draft.name} maxLength={30} placeholder={isLibTvSkillId(draft.id) ? "请输入技能名称" : '请输入技能名称（推荐中文），仅支持中英文、数字和特殊符号 "-"'} disabled={saving}
              onValueChange={name => setDraft({ ...draft, name })} />
            <small aria-hidden="true">{draft.name.length}/30</small></label>
          <label className="create-skill-library__field"><span>技能描述<span aria-hidden="true">*</span></span>
            <ImeTextarea required value={draft.description} maxLength={500} placeholder="请输入清晰、明确的技能描述" disabled={saving}
              onValueChange={description => setDraft({ ...draft, description })} />
            <small aria-hidden="true">{draft.description.length}/500</small></label>
          <section aria-label="技能内容"><h3>技能内容<span aria-hidden="true">*</span></h3>
            <div className="create-skill-library__formats">
              {formats.map(([label, glyph, before, after]) => <button type="button" aria-label={label} data-tooltip={label} key={label}
                disabled={saving || preview} onClick={() => wrap(before, after)}>{glyph}</button>)}
              <button type="button" aria-pressed={preview} onClick={() => setPreview(value => !value)}>预览</button>
              <button type="button" aria-label={expanded ? "还原技能编辑区" : "展开技能编辑区"}
                data-tooltip={expanded ? "还原编辑区" : "展开编辑区"} onClick={() => setExpanded(value => !value)}>⤢</button>
            </div>
            {preview ? <div className="create-skill-library__preview">{isLibTvSkillId(draft.id)
              ? <pre>{draft.instructions}</pre> : <MarkdownView content={draft.instructions} />}</div>
              : <ImeTextarea required ref={editor} className="create-skill-library__instructions" aria-label="技能内容" value={draft.instructions}
                maxLength={agentSkillInstructionLimit(draft)} placeholder="请输入具体的技能内容，支持一键复制粘贴" disabled={saving}
                onValueChange={instructions => setDraft({ ...draft, instructions })} />}
          </section>
          {packageId && packageFiles?.id === packageId && <details className="create-skill-library__files">
            <summary>本地技能包文件（{packageFiles.files.length}）</summary>
            <ul>{packageFiles.files.map(path => <li key={path}>{skillPackageDisplayPath(draft.id, path)}</li>)}</ul>
          </details>}
          {confirmDelete && <p role="alert">从技能库移除「{draft.name}」？<button type="button" onClick={() => void remove()} disabled={saving}>确认删除</button>
            <button type="button" onClick={() => setConfirmDelete(false)}>取消</button></p>}
          <footer>
            {exists && <><label><input type="checkbox" checked={draft.enabled} disabled={saving}
              onChange={event => setDraft({ ...draft, enabled: event.target.checked })} />启用技能</label>
              <button type="button" disabled={saving} onClick={() => setConfirmDelete(true)}>删除</button>
              <button type="button" disabled={saving || !current?.enabled} onClick={() => { if (current?.enabled) onSelect(current); }}>使用技能</button></>}
            <button type="button" disabled={saving || !checked?.success} onClick={() => void save()}>{saving ? "正在保存…" : exists ? "保存" : "创建"}</button>
          </footer>
          {draft.name && !isAgentSkillNameAllowed(draft.id, draft.name.trim()) && <p role="status">技能名称含不支持的字符。</p>}
        </> : packageAction === "upload" ? <><p>{importTarget
          ? `选择「${importTarget.name}」的${importTarget.requiresPackage ? "完整 ZIP 技能包" : "本地技能文件"}。`
          : "选择 Markdown 或包含主 SKILL.md 的 ZIP 技能包。"}</p>
          <div className="create-skill-library__header-actions">
            <button type="button" disabled={saving} onClick={() => void loadPackage("upload")}>选择技能文件</button>
            {!importTarget && <button type="button" disabled={saving} onClick={() => openPackage("download")}>下载技能包</button>}
          </div></>
          : packageAction === "download" ? <form className="create-skill-library__download"
            onSubmit={event => { event.preventDefault(); void loadPackage("download"); }}>
            <label className="create-skill-library__field"><span>技能包直链</span>
              <ImeInput required type="url" value={url} onValueChange={setUrl} placeholder="https://…" disabled={saving} />
            </label>
            <button type="submit" disabled={saving || !url.trim()}>{saving ? "正在下载…" : "下载到本地"}</button>
          </form>
          : current && <div className="create-skill-library__official">
            <section><h3>技能描述</h3><p>{current.description}</p></section>
            <section><h3>技能内容</h3>
              <div className="create-skill-library__private"><LockSimple size={20} aria-hidden="true" />内容已设置不公开</div>
            </section>
          </div>}
        {error && <p role="alert">{error}</p>}
      </main>
    </div>
  </dialog>;
}
