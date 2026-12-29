import { useEffect, useRef, useState } from "react";
import { Bookmark, ImagePlus } from "lucide-react";
import { CanvasSelect } from "../../components/CanvasSelect";
import { ErrorAlert } from "../../components/ErrorAlert";
import { ImeInput, ImeTextarea } from "../../components/ImeTextField";
import { CanvasToolDialog } from "./CanvasToolDialog";
import type { CanvasNodeClipboard } from "./canvasNodeClipboard";
import { canvasToolStorage } from "./canvasToolStorage";
import "./CanvasGroupPresets.css";

export interface GroupPresetCapture {
  readonly name: string;
  readonly snapshot: CanvasNodeClipboard;
}

interface GroupPreset {
  readonly id: string;
  readonly name: string;
  readonly cover: string | null;
  readonly tags: readonly string[];
  readonly note: string;
  readonly snapshot: CanvasNodeClipboard;
  readonly updatedAt: number;
}

interface PresetForm {
  readonly id: string | null;
  readonly name: string;
  readonly cover: string | null;
  readonly tags: string;
  readonly note: string;
}

function editingForm(preset: GroupPreset): PresetForm {
  return { id: preset.id, name: preset.name, cover: preset.cover, tags: preset.tags.join("，"), note: preset.note };
}

async function chooseCover() {
  const [{ open }, { readFile }] = await Promise.all([import("@tauri-apps/plugin-dialog"), import("@tauri-apps/plugin-fs")]);
  const path = await open({ title: "选择预设封面", multiple: false,
    filters: [{ name: "图片", extensions: ["png", "jpg", "jpeg", "webp"] }] });
  if (typeof path !== "string") return null;
  const bytes = await readFile(path);
  const bitmap = await createImageBitmap(new Blob([new Uint8Array(bytes)]));
  try {
    const factor = Math.min(1, 480 / Math.max(bitmap.width, bitmap.height));
    const canvas = document.createElement("canvas");
    canvas.width = Math.max(1, Math.round(bitmap.width * factor));
    canvas.height = Math.max(1, Math.round(bitmap.height * factor));
    const context = canvas.getContext("2d");
    if (!context) throw new Error("无法生成预设封面。");
    context.drawImage(bitmap, 0, 0, canvas.width, canvas.height);
    return canvas.toDataURL("image/webp", .84);
  } finally {
    bitmap.close();
  }
}

export function CanvasGroupPresets({ capture, onInsert, onClose }: {
  readonly capture: GroupPresetCapture | null;
  readonly onInsert: (snapshot: CanvasNodeClipboard) => boolean;
  readonly onClose: () => void;
}) {
  const emptyForm: PresetForm = { id: null, name: capture?.name ?? "", cover: null, tags: "", note: "" };
  const [form, setForm] = useState<PresetForm | null>(() => capture ? emptyForm : null);
  const [presets, setPresets] = useState<GroupPreset[] | null>(null);
  const [query, setQuery] = useState("");
  const [remove, setRemove] = useState<GroupPreset | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<unknown>(null);
  const operation = useRef(false);

  useEffect(() => {
    let active = true;
    void canvasToolStorage<GroupPreset[]>("groupPresets", "readonly", store => store.getAll())
      .then(items => { if (active) setPresets(items.sort((a, b) => b.updatedAt - a.updatedAt)); })
      .catch(failure => { if (active) setError(failure); });
    return () => { active = false; };
  }, []);

  async function run(action: () => Promise<void>) {
    if (operation.current) return;
    operation.current = true;
    setBusy(true);
    setError(null);
    try { await action(); }
    catch (failure) { setError(failure); }
    finally { operation.current = false; setBusy(false); }
  }

  function save() {
    if (!form || !presets || !form.name.trim()) return;
    const existing = presets.find(preset => preset.id === form.id);
    const snapshot = capture?.snapshot ?? existing?.snapshot;
    if (!snapshot) return;
    const tags = [...new Set(form.tags.split(/[,，\n]/).map(tag => tag.trim()).filter(Boolean))];
    if (tags.length > 5 || tags.some(tag => tag.length > 24)) {
      setError(new Error("最多填写 5 个标签，每个标签最多 24 个字符。"));
      return;
    }
    const preset: GroupPreset = { id: form.id ?? crypto.randomUUID(), name: form.name.trim(), cover: form.cover,
      tags, note: form.note.trim(), snapshot, updatedAt: Date.now() };
    void run(async () => {
      await canvasToolStorage("groupPresets", "readwrite", store => store.put(preset));
      if (capture) onClose();
      else {
        setPresets(items => [preset, ...(items ?? []).filter(item => item.id !== preset.id)]);
        setForm(null);
      }
    });
  }

  const filter = query.trim().toLocaleLowerCase();
  const visible = presets?.filter(preset => [preset.name, preset.note, ...preset.tags].some(value => value.toLocaleLowerCase().includes(filter)));
  return <CanvasToolDialog title={capture ? "保存节点组预设" : "我的节点组预设"} busy={busy} onClose={onClose}>
    <div className="canvas-tool-stack">
      {error ? <ErrorAlert error={error} label="预设操作失败" /> : null}
      {!presets && !error ? <p role="status">正在读取预设…</p> : null}
      {form && <form className="canvas-tool-stack" onSubmit={event => { event.preventDefault(); save(); }}>
        {capture && <>
          <CanvasSelect ariaLabel="保存方式" value={form.id ?? ""} disabled={busy || !presets}
            options={[{ value: "", label: "新增预设" }, ...(presets ?? []).map(preset => ({ value: preset.id, label: "更新 " + preset.name }))]}
            onChange={id => {
              const selected = presets?.find(preset => preset.id === id);
              setForm(selected ? editingForm(selected) : emptyForm);
            }} />
          <p className="canvas-tool-muted">{capture.snapshot.nodes.length} 个节点 · {capture.snapshot.edges.length} 条连线
            {capture.snapshot.skippedPendingOutputs ? " · 尚未保存的产物未纳入预设" : ""}</p>
        </>}
        <div className="canvas-tool-bar">
          {form.cover ? <img className="canvas-group-preset-cover" src={form.cover} alt="预设封面预览" /> : null}
          <button type="button" disabled={busy} onClick={() => void run(async () => {
            const cover = await chooseCover();
            if (cover) setForm(current => current && { ...current, cover });
          })}><ImagePlus size={15} aria-hidden />选择封面</button>
          {form.cover ? <button type="button" disabled={busy} onClick={() => setForm({ ...form, cover: null })}>移除封面</button> : null}
        </div>
        <label>预设名称<ImeInput value={form.name} maxLength={80} onValueChange={name => setForm({ ...form, name })} /></label>
        <label>标签（用逗号分隔）<ImeInput value={form.tags} maxLength={130} onValueChange={tags => setForm({ ...form, tags })} /></label>
        <label>备注<ImeTextarea value={form.note} maxLength={500} rows={3} onValueChange={note => setForm({ ...form, note })} /></label>
        <div className="canvas-tool-actions">
          <button type="button" disabled={busy} onClick={() => capture ? onClose() : setForm(null)}>取消</button>
          <button type="submit" data-primary disabled={busy || !presets || !form.name.trim()}>{capture && form.id ? "更新预设及节点组" : "保存预设"}</button>
        </div>
      </form>}
      {!capture && !form && presets && <>
        <ImeInput aria-label="搜索节点组预设" placeholder="按名称、标签或备注搜索" type="search" value={query} onValueChange={setQuery} />
        {!visible?.length ? <p className="canvas-tool-muted">{filter ? "没有匹配的预设。" : "选中画布上的节点组，可以从组工具栏保存预设。"}</p> : null}
        {remove && <div className="canvas-tool-stack canvas-tool-pane">
          <p>删除预设「{remove.name}」？</p>
          <div className="canvas-tool-actions">
            <button type="button" disabled={busy} onClick={() => setRemove(null)}>取消</button>
            <button type="button" data-danger disabled={busy} onClick={() => void run(async () => {
              await canvasToolStorage("groupPresets", "readwrite", store => store.delete(remove.id));
              setPresets(items => (items ?? []).filter(item => item.id !== remove.id));
              setRemove(null);
            })}>确认删除</button>
          </div>
        </div>}
        {visible?.map(preset => <article className="canvas-tool-pane canvas-group-preset-row" key={preset.id}>
          {preset.cover ? <img className="canvas-group-preset-cover" src={preset.cover} alt="" loading="lazy" /> : <Bookmark size={24} aria-hidden />}
          <div className="canvas-group-preset-meta">
            <strong>{preset.name}</strong>
            <p className="canvas-tool-muted">{preset.snapshot.nodes.length} 个节点{preset.tags.length ? " · " + preset.tags.join(" / ") : ""}</p>
            {preset.note ? <p>{preset.note}</p> : null}
          </div>
          <div className="canvas-tool-actions">
            <button type="button" disabled={busy} onClick={() => { setRemove(null); setForm(editingForm(preset)); }}>编辑</button>
            <button type="button" disabled={busy} onClick={() => setRemove(preset)}>删除</button>
            <button type="button" data-primary disabled={busy} onClick={() => {
              try {
                if (onInsert(preset.snapshot)) onClose();
                else setError(new Error("无法将预设插入当前画布。"));
              } catch (failure) { setError(failure); }
            }}>插入画布</button>
          </div>
        </article>)}
      </>}
    </div>
  </CanvasToolDialog>;
}
