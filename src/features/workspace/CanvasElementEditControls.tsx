import { useEffect, useId, useLayoutEffect, useRef, useState, type ReactNode, type Ref } from "react";
import { CanvasSelect } from "../../components/CanvasSelect";
import { useEscapeHandler } from "../../components/escapeArbiter";
import { toMediaProxyUrl } from "../../lib/mediaProxy";
import { prepareCanvasMediaSource } from "../../lib/videoLocalEdit";
import { useDismissOnOutside } from "../create/useFloatingLayerAnchor";
import { LibTVMediaIcon, type LibTVMediaIconName } from "./LibTVMediaIcon";
import { ELEMENT_BRUSH, type ElementEditRecord, type ElementRect, type ElementReference } from "./imageElementEdit";

export interface ElementPreviewImage {
  readonly src: string;
  readonly width: number;
  readonly height: number;
}

const TOOLS = [
  { tool: "point", label: "点选", icon: "element-edit-point" },
  { tool: "box", label: "框选", icon: "image-region-rectangle" },
  { tool: "brush", label: "画笔", icon: "pencil" },
] as const satisfies readonly { tool: ElementEditRecord["selection"]; label: string; icon: LibTVMediaIconName }[];

export function ElementEditToolbar({ layerRef, tool, brushSize, canUndo, busy, onTool, onBrushSize, onUndo, onClose }: {
  readonly layerRef: Ref<HTMLDivElement>;
  readonly tool: ElementEditRecord["selection"];
  readonly brushSize: number;
  readonly canUndo: boolean;
  readonly busy: boolean;
  readonly onTool: (tool: ElementEditRecord["selection"]) => void;
  readonly onBrushSize: (size: number) => void;
  readonly onUndo: () => void;
  readonly onClose: () => void;
}) {
  return <div ref={layerRef} className="canvas-element-toolbar canvas-element-float" role="toolbar" aria-label="元素编辑工具">
    <button type="button" className="canvas-element-toolbar__close" aria-label="关闭元素编辑" disabled={busy} onClick={onClose}>
      <LibTVMediaIcon name="close" size={12} />元素编辑
    </button>
    <i aria-hidden="true" />
    {TOOLS.map(item => <button key={item.tool} type="button" aria-label={item.label} data-tooltip={item.label}
      aria-pressed={tool === item.tool} disabled={busy} onClick={() => onTool(item.tool)}>
      <LibTVMediaIcon name={item.icon} size={20} />
    </button>)}
    {tool === "brush" ? <>
      <i aria-hidden="true" />
      <span className="canvas-element-toolbar__brush"><LibTVMediaIcon name="element-edit-width" size={16} />
        <input type="range" min={ELEMENT_BRUSH.min} max={ELEMENT_BRUSH.max} value={brushSize}
          aria-label="画笔大小" disabled={busy} onChange={event => onBrushSize(event.currentTarget.valueAsNumber)} />
      </span>
    </> : null}
    <i aria-hidden="true" />
    <button type="button" aria-label="撤销" data-tooltip="撤销" disabled={busy || !canUndo} onClick={onUndo}>
      <LibTVMediaIcon name="undo" size={20} />
    </button>
  </div>;
}

function RegionThumbnail({ image, bounds }: { readonly image: ElementPreviewImage; readonly bounds: ElementRect }) {
  const { src, width, height } = image;
  return <svg className="canvas-element-thumbnail" aria-hidden="true"
    viewBox={`${bounds.x * width} ${bounds.y * height} ${Math.max(1, bounds.width * width)} ${Math.max(1, bounds.height * height)}`}>
    <image href={src} x={0} y={0} width={width} height={height} />
  </svg>;
}

function SelectionChip({ image, draft, onCandidate }: {
  readonly image: ElementPreviewImage;
  readonly draft: ElementEditRecord;
  readonly onCandidate: (index: number) => void;
}) {
  const candidates = draft.candidates;
  if (draft.selection === "point" && candidates && candidates.length > 1) {
    const current = Math.max(0, candidates.findIndex(candidate => candidate.label === draft.label));
    return <CanvasSelect className="canvas-element-subject-select" menuClassName="canvas-element-subject-menu"
      ariaLabel={draft.label} value={String(current)} preferAbove={false}
      triggerValue={{ label: draft.label, icon: <RegionThumbnail image={image} bounds={draft.rect} /> }}
      options={candidates.map((candidate, index) => ({ value: String(index), label: candidate.label,
        icon: <RegionThumbnail image={image} bounds={candidate.bbox} /> }))}
      onChange={value => onCandidate(Number(value))} />;
  }
  return <span className="canvas-element-chip">
    <RegionThumbnail image={image} bounds={draft.rect} /><span>{draft.label}</span>
  </span>;
}

function ReferenceThumbnail({ reference }: { readonly reference: ElementReference }) {
  const preview = reference.previewUrl;
  const [src, setSrc] = useState<string | null>(() => preview ? toMediaProxyUrl(preview) ?? preview : null);
  useEffect(() => {
    if (preview) return;
    let disposed = false;
    let release: (() => Promise<void>) | undefined;
    void prepareCanvasMediaSource(reference.target).then(async source => {
      if (disposed) { await source.release(); return; }
      release = source.release;
      setSrc(toMediaProxyUrl(source.src) ?? source.src);
    }).catch(() => {});
    return () => { disposed = true; void release?.(); };
  }, [preview, reference.target]);
  return src ? <img src={src} alt="" draggable={false} />
    : <LibTVMediaIcon name="element-edit-reference" size={16} />;
}

function ReferenceMenu({ busy, onLocal, onHistory }: {
  readonly busy: boolean;
  readonly onLocal: () => void;
  readonly onHistory: () => void;
}) {
  const [open, setOpen] = useState(false);
  const [above, setAbove] = useState(false);
  const anchor = useRef<HTMLButtonElement>(null), menu = useRef<HTMLDivElement>(null);
  const id = useId();
  const close = () => setOpen(false);
  useDismissOnOutside(open, menu, anchor, close);
  useEscapeHandler({ canHandle: () => open, handle: () => { close(); anchor.current?.focus(); }, priority: 1 }, open);
  useLayoutEffect(() => {
    if (!open || !anchor.current || !menu.current) return;
    const rect = anchor.current.getBoundingClientRect();
    setAbove(rect.bottom + menu.current.offsetHeight > window.innerHeight - 8 && rect.top > menu.current.offsetHeight);
  }, [open]);
  return <div className="canvas-element-reference-menu"
    onPointerEnter={event => { if (!busy && event.pointerType === "mouse") setOpen(true); }}
    onPointerLeave={event => { if (event.pointerType === "mouse" && !menu.current?.contains(document.activeElement)) close(); }}>
    <button ref={anchor} type="button" aria-label="上传图片" data-tooltip="上传图片" aria-haspopup="menu"
      aria-expanded={open} aria-controls={open ? id : undefined} aria-busy={busy} disabled={busy}
      onClick={() => setOpen(true)} onKeyDown={event => {
        if (event.key === "ArrowDown") { event.preventDefault(); setOpen(true); }
      }}>
      {busy ? <span className="canvas-element-spinner" /> : <LibTVMediaIcon name="element-edit-reference" size={18} />}
    </button>
    {open ? <div ref={menu} role="menu" id={id} data-above={above || undefined} aria-label="参考图来源" onKeyDown={event => {
      if (event.key !== "ArrowDown" && event.key !== "ArrowUp") return;
      event.preventDefault();
      const items = Array.from(menu.current?.querySelectorAll<HTMLButtonElement>('[role="menuitem"]') ?? []);
      const current = items.indexOf(document.activeElement as HTMLButtonElement);
      items[(current + (event.key === "ArrowDown" ? 1 : -1) + items.length) % items.length]?.focus();
    }}>
      <button type="button" role="menuitem" onClick={() => { close(); onLocal(); }}>
        <LibTVMediaIcon name="upload" size={14} />本地上传
      </button>
      <button type="button" role="menuitem" onClick={() => { close(); onHistory(); }}>
        <LibTVMediaIcon name="library-q4-history" size={14} />历史图库
      </button>
    </div> : null}
  </div>;
}

export function ElementEditDraftCard({ layerRef, image, draft, editing, error, referenceBusy, onAction, onCandidate, onPrompt,
  onSave, onDelete, onLocal, onHistory, onRemoveReference }: {
  readonly layerRef: Ref<HTMLDivElement>;
  readonly image: ElementPreviewImage;
  readonly draft: ElementEditRecord;
  readonly editing: boolean;
  readonly error: string | null;
  readonly referenceBusy: boolean;
  readonly onAction: (action: "modify" | "move") => void;
  readonly onCandidate: (index: number) => void;
  readonly onPrompt: (prompt: string) => void;
  readonly onSave: () => void;
  readonly onDelete: () => void;
  readonly onLocal: () => void;
  readonly onHistory: () => void;
  readonly onRemoveReference: () => void;
}) {
  const field = useRef<HTMLInputElement | HTMLTextAreaElement>(null);
  const action = draft.action;
  const id = useId();
  useEffect(() => { field.current?.focus({ preventScroll: true }); }, [draft.id, action]);
  const compact = action === "modify" && !draft.reference && draft.prompt.length === 0;
  const save = <button type="button" className="is-primary" disabled={referenceBusy} onClick={onSave}>{editing ? "保存" : "添加"}</button>;
  const remove = editing ? <button type="button" aria-label="删除" data-tooltip="删除此处编辑" onClick={onDelete}>
    <LibTVMediaIcon name="trash" size={16} />
  </button> : null;
  const chip = <SelectionChip image={image} draft={draft} onCandidate={onCandidate} />;

  if (!action) return <div ref={layerRef} data-placement="actions" data-brush={draft.selection === "brush" || undefined}
    data-approximate={draft.approximate || undefined}
    className="canvas-element-popup canvas-element-float" role="group" aria-label="选区操作">
    {chip}
    <div className="canvas-element-popup__actions">
      <button type="button" onClick={() => onAction("modify")}><LibTVMediaIcon name="pencil" size={18} />修改</button>
      {draft.selection !== "brush" ? <button type="button" onClick={() => onAction("move")}>
        <LibTVMediaIcon name="element-edit-move" size={20} />移动
      </button> : null}
    </div>
    {draft.approximate ? <small className="canvas-element-popup__note">请确认选区，可拖动四角调整。</small> : null}
  </div>;

  return <div ref={layerRef} data-placement={action === "move" ? "move" : compact ? "compact" : "expanded"}
    className="canvas-element-popup canvas-element-float" role="group" aria-label={action === "move" ? "移动所选元素" : "修改所选元素"}>
    {action === "move" ? <div className="canvas-element-popup__move">
      <input ref={node => { field.current = node; }} type="text" aria-label="补充移动说明" placeholder="补充移动说明"
        value={draft.prompt} onChange={event => onPrompt(event.currentTarget.value)} onKeyDown={event => {
          if (event.key === "Enter" && !event.nativeEvent.isComposing && event.keyCode !== 229) {
            event.preventDefault(); onSave();
          }
        }} />
      {remove}{save}
    </div> : <>
      {draft.reference ? <div className="canvas-element-popup__reference" key={draft.reference.name}>
        <ReferenceThumbnail reference={draft.reference} />
        <button type="button" aria-label="移除参考图" data-tooltip="移除参考图" onClick={onRemoveReference}>
          <LibTVMediaIcon name="trash" size={14} />
        </button>
      </div> : null}
      <div className="canvas-element-popup__prompt">{chip}
        <textarea ref={node => { field.current = node; }} rows={compact || draft.reference ? 1 : 2}
          aria-label="描述你想如何修改" aria-describedby={error ? id : undefined}
          placeholder="描述你想如何修改" value={draft.prompt} onChange={event => onPrompt(event.currentTarget.value)}
          onKeyDown={event => {
            if (compact && event.key === "Enter" && !event.nativeEvent.isComposing && event.keyCode !== 229) event.preventDefault();
          }} />
      </div>
      {!compact ? <footer>
        <ReferenceMenu busy={referenceBusy} onLocal={onLocal} onHistory={onHistory} />
        <div>{remove}{save}</div>
      </footer> : null}
    </>}
    {error ? <p id={id} role="alert">{error}</p> : null}
  </div>;
}

export function ElementEditRecords({ layerRef, image, records, draftActive, submitting, issue, failed, modelPicker,
  onEdit, onDelete, onClose, onGenerate }: {
  readonly layerRef: Ref<HTMLDivElement>;
  readonly image: ElementPreviewImage;
  readonly records: readonly ElementEditRecord[];
  readonly draftActive: boolean;
  readonly submitting: boolean;
  readonly issue: string | null;
  readonly failed: boolean;
  readonly modelPicker: ReactNode;
  readonly onEdit: (record: ElementEditRecord) => void;
  readonly onDelete: (id: string) => void;
  readonly onClose: () => void;
  readonly onGenerate: () => void;
}) {
  const id = useId();
  const locked = submitting || draftActive;
  return <div ref={layerRef} className="canvas-element-records canvas-element-float" role="region" aria-label="编辑内容">
    <header><span><LibTVMediaIcon name="list-detail" size={16} />编辑内容</span>
      <small>{records.length ? `${records.length} 处` : "待添加"}</small></header>
    {records.length ? <div className="canvas-element-records__list">{records.map(record => (
      <div key={record.id} className="canvas-element-records__row">
        <button type="button" className="canvas-element-records__record" disabled={locked} onClick={() => onEdit(record)}>
          <span className="canvas-element-chip"><RegionThumbnail image={image} bounds={record.rect} /><span>{record.label}</span></span>
          {record.reference ? <span className="canvas-element-chip">
            <ReferenceThumbnail reference={record.reference} /><span>{record.reference.name}</span>
          </span> : null}
          <span>{record.prompt || (record.action === "move" ? "移动" : "修改")}</span>
        </button>
        {!locked ? <div className="canvas-element-records__actions">
          <button type="button" aria-label="编辑" data-tooltip="编辑" onClick={() => onEdit(record)}><LibTVMediaIcon name="pencil" size={16} /></button>
          <button type="button" aria-label="删除" data-tooltip="删除" onClick={() => onDelete(record.id)}><LibTVMediaIcon name="trash" size={14} /></button>
        </div> : null}
      </div>
    ))}</div> : null}
    {records.length && modelPicker ? <div className="canvas-element-records__model">{modelPicker}</div> : null}
    {issue ? <p id={id} role="alert">{issue}</p> : null}
    {records.length ? <footer>
      <button type="button" disabled={submitting} onClick={onClose}>取消</button>
      <button type="button" className="is-primary" aria-describedby={issue ? id : undefined}
        disabled={locked || Boolean(issue && !failed)} onClick={onGenerate}>
        <LibTVMediaIcon name="icon-lightning-filled" size={12} />{submitting ? "生成中…" : failed ? "重试" : "生成"}
      </button>
    </footer> : null}
  </div>;
}
