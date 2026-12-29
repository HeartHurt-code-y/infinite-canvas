import { generateHTML, generateJSON } from "@tiptap/core";
import { useCallback, useEffect, useId, useMemo, useRef, useState, type ComponentProps } from "react";
import { createPortal } from "react-dom";
import { NodeToolbar, Position } from "@xyflow/react";
import { CanvasSelect } from "../../components/CanvasSelect";
import { useEscapeHandler } from "../../components/escapeArbiter";
import { Icon } from "../../components/Icon";
import { MarkdownView } from "../../components/MarkdownView";
import { useModalFocusTrap } from "../../components/useModalFocusTrap";
import { toast } from "sonner";
import { backendErrorMessage } from "../../lib/backend";
import type { PromptBlockKind, PromptContentDocumentV1, PromptContentEditorSession, PromptContentModule } from "../../lib/promptContent";
import { createPromptTiptapExtensions, promptDocumentFromTiptapJson, promptDocumentToTiptapJson } from "../../lib/promptTiptap";
import { PromptMentionInput } from "./PromptNodeViews";
import { CanvasFeatureAssetPicker } from "./CanvasFeatureAssetPicker";
import { LibTVMediaIcon } from "./LibTVMediaIcon";
import { saveTextDocumentToDesktop } from "./desktopActions";

const TEXT_COLORS = [
  ["", "默认", "#7a7a7a"], ["red", "红色", "#e74c3c"], ["orange", "橙色", "#f28a2e"],
  ["yellow", "黄色", "#f4b740"], ["green", "绿色", "#2ecc71"], ["cyan", "青色", "#08b6dd"],
  ["blue", "蓝色", "#3b82f6"], ["purple", "紫色", "#8b5cf6"], ["pink", "粉色", "#f63b97"],
  ["gray", "灰色", "#7a7a7a"],
] as const;

export function canvasTextBackground(background: string | undefined) {
  const color = background && TEXT_COLORS.find(([value]) => value === background)?.[2];
  return color ? `color-mix(in srgb, ${color} 10%, var(--canvas-node-media-bg))` : undefined;
}

const TEXT_FORMATS = [
  { value: "paragraph", label: "正文" },
  { value: "heading1", label: "标题" },
  { value: "heading2", label: "小标题" },
  { value: "heading3", label: "副标题" },
  { value: "ordered", label: "有序列表" },
  { value: "bullet", label: "无序列表" },
] as const;

function TextResourceToolbar({ session, background, onBackgroundChange, onExpand }: {
  readonly session: PromptContentEditorSession | null;
  readonly background: string | undefined;
  readonly onBackgroundChange: (color: string | undefined) => void;
  readonly onExpand?: () => void;
}) {
  const [formats, setFormats] = useState(() => session?.activeFormats());
  useEffect(() => {
    setFormats(session?.activeFormats());
    return session?.subscribeFormatChanges(() => setFormats(session.activeFormats()));
  }, [session]);
  const colors = TEXT_COLORS.map(([value, label, color]) => ({
    value, label, icon: <span className="canvas-text-resource__swatch" style={{ backgroundColor: color }} />,
  }));
  return <div className="canvas-text-resource__toolbar nodrag nopan" role="group" aria-label="正文格式"
    onMouseDown={event => event.stopPropagation()} onClick={event => event.stopPropagation()}>
    <CanvasSelect ariaLabel="背景色" className="canvas-text-resource__color"
      menuClassName="canvas-text-resource__menu canvas-text-resource__palette" menuWidth={176}
      value={background ?? ""} options={colors}
      triggerValue={{ label: "", icon: colors.find(option => option.value === (background ?? ""))?.icon ?? colors[0]?.icon }}
      chevronIcon={<span hidden />}
      onChange={value => { onBackgroundChange(value || undefined); requestAnimationFrame(() => session?.focus()); }} />
    <CanvasSelect ariaLabel="段落格式" className="canvas-text-resource__format" menuClassName="canvas-text-resource__menu"
      value={formats?.block ?? "paragraph"} options={TEXT_FORMATS}
      onChange={value => requestAnimationFrame(() => session?.toggleBlockFormat(value as PromptBlockKind | "paragraph"))} />
    <button type="button" aria-label="粗体" data-tooltip="粗体" aria-pressed={formats?.marks.includes("bold") ?? false}
      onMouseDown={event => event.preventDefault()} onClick={() => session?.toggleInlineMark("bold")}><b>B</b></button>
    <button type="button" aria-label="斜体" data-tooltip="斜体" aria-pressed={formats?.marks.includes("italic") ?? false}
      onMouseDown={event => event.preventDefault()} onClick={() => session?.toggleInlineMark("italic")}><i>I</i></button>
    <button type="button" aria-label="分割线" data-tooltip="分割线"
      onMouseDown={event => event.preventDefault()} onClick={() => session?.toggleBlockFormat("hr")}><Icon name="minus" size="sm" /></button>
    {onExpand ? <button type="button" aria-label="展开编辑" data-tooltip="展开编辑" onClick={onExpand}>
      <LibTVMediaIcon name="icon-arrow-expand" size={16} />
    </button> : null}
  </div>;
}

export function CanvasTextResource({ editor, text, contents, active, focus, onFocusHandled, title, background, onBackgroundChange }: {
  readonly editor: ComponentProps<typeof PromptMentionInput>;
  readonly text: string;
  readonly contents: PromptContentModule;
  readonly active: boolean;
  readonly focus: boolean;
  readonly onFocusHandled: (key: string) => void;
  readonly title: string;
  readonly background: string | undefined;
  readonly onBackgroundChange: (color: string | undefined) => void;
}) {
  const root = useRef<HTMLDivElement>(null);
  const reading = useRef<HTMLDivElement>(null);
  const [session, setEditorSession] = useState<PromptContentEditorSession | null>(null);
  const [editing, setEditing] = useState(false);
  const [expanded, setExpanded] = useState(false);
  const titleId = useId();
  const trap = useModalFocusTrap({ active: expanded, onEscape: () => setExpanded(false) });
  const focusPoint = useRef<{ x: number; y: number } | null>(null);
  const focusRequest = useRef(focus);
  focusRequest.current = focus;
  const setSession = useCallback((value: PromptContentEditorSession | null) => {
    setEditorSession(value);
    if (!value) return;
    const point = focusPoint.current;
    focusPoint.current = null;
    if (point) value.focusAtCoordinates(point.x, point.y);
    else value.focus();
    if (focusRequest.current) onFocusHandled(editor.nodeKey);
  }, [editor.nodeKey, onFocusHandled]);

  const beginEditing = useCallback((point?: { x: number; y: number }) => {
    if (editing) return;
    const current = contents.read(editor.nodeKey);
    const markdown = reading.current?.querySelector(".markdown-view");
    // Generated text historically stores literal Markdown. Import the already rendered,
    // sanitized content once; keep existing rich documents, references and attachments intact.
    if (markdown && current?.plainText === text && current.document.items.every(item =>
      item.kind === "text" && !item.block && !item.marks?.length) && !markdown.querySelector("a, img, table")) {
      const document = promptDocumentFromTiptapJson(generateJSON(markdown.innerHTML, createPromptTiptapExtensions("")));
      contents.restoreDocument(editor.nodeKey, document);
      editor.onTextChange?.(contents.read(editor.nodeKey)?.plainText ?? text);
    }
    focusPoint.current = point ?? null;
    setEditing(true);
  }, [contents, editor.nodeKey, editor.onTextChange, editing, text]);

  useEffect(() => {
    const current = contents.read(editor.nodeKey);
    if (text && (!current || (!current.plainText && current.attachmentCount === 0))) {
      contents.replaceText(editor.nodeKey, text, editor.candidates);
    }
    if (focus) beginEditing();
    else if (!active) setEditing(false);
  }, [active, beginEditing, contents, editor.nodeKey, editor.candidates, focus, text]);

  useEffect(() => {
    if (!editing || expanded) return;
    const outside = (event: PointerEvent) => {
      const target = event.target;
      if (!(target instanceof Node) || root.current?.contains(target)) return;
      if (target instanceof Element && target.closest(
        ".prompt-mention__menu, .prompt-ambiguity__menu, .prompt-reference-menu, .canvas-text-resource__toolbar, .canvas-text-resource__menu",
      )) return;
      setEditing(false);
    };
    document.addEventListener("pointerdown", outside, true);
    return () => document.removeEventListener("pointerdown", outside, true);
  }, [editing, expanded]);

  const bodyEditor = <PromptMentionInput {...editor} placeholder="输入内容…" onSession={setSession} />;
  const toolbar = { session, background, onBackgroundChange };
  const downloadText = () => {
    const fileName = (title.replace(/[<>:"/\\|?*\u0000-\u001f]/g, "_").trim() || "文本节点") + ".txt";
    void saveTextDocumentToDesktop(text, fileName, "纯文本", ["txt"]).catch(error => {
      toast.error("下载正文失败", { description: backendErrorMessage(error) });
    });
  };
  return <div ref={root} className={`canvas-text-resource${editing ? " is-editing nodrag nopan nowheel" : active ? " nowheel" : ""}`}
    role={editing ? undefined : "document"} tabIndex={editing || !active ? -1 : 0}
    aria-label={editing ? undefined : "文本正文，双击或按 Enter 编辑"}
    onDoubleClick={event => { event.stopPropagation(); if (!editing) { event.preventDefault(); beginEditing({ x: event.clientX, y: event.clientY }); } }}
    onMouseDown={event => { if (editing) event.stopPropagation(); }}
    onKeyDown={event => {
      if (event.nativeEvent.isComposing || event.keyCode === 229) return;
      if (event.target instanceof Node && !event.currentTarget.contains(event.target)) return;
      // Tiptap consumes Escape by default. Reference menus stop propagation first,
      // so an Escape reaching this card still exits its editor (as in CanvasNodeEditor).
      if (editing && !expanded && event.key === "Escape") {
        event.preventDefault(); event.stopPropagation(); setEditing(false); root.current?.focus({ preventScroll: true });
        return;
      }
      if (event.defaultPrevented) return;
      if (!editing && (event.key === "Enter" || event.key === "F2")) {
        event.preventDefault(); event.stopPropagation(); beginEditing();
      }
    }}>
    {editing && active && !expanded ? <NodeToolbar isVisible position={Position.Top} offset={24} className="canvas-text-resource__toolbar-anchor">
      <TextResourceToolbar {...toolbar} onExpand={() => setExpanded(true)} />
    </NodeToolbar> : active && !expanded && text.trim() ? <NodeToolbar isVisible position={Position.Top} offset={24} className="canvas-text-resource__toolbar-anchor">
      <div className="canvas-text-resource__toolbar nodrag nopan">
        <button type="button" aria-label="下载正文" data-tooltip="下载正文" onClick={downloadText}>
          <Icon name="download-simple" size="sm" />
        </button>
      </div>
    </NodeToolbar> : null}
    {editing && !expanded ? bodyEditor
      : !text.trim() && !contents.read(editor.nodeKey)?.document.items.length
        ? <div className="canvas-text-resource__empty">
            <span>请编写内容，开始你的创作。</span><LibTVMediaIcon name="list-detail" size={90} />
          </div>
        : <div ref={reading}><CanvasTextReading text={text} contentDocument={contents.read(editor.nodeKey)?.document} /></div>}
    {expanded ? createPortal(<section ref={trap.ref} {...trap.containerProps} role="dialog" aria-modal="true"
      aria-labelledby={titleId} className="canvas-text-resource__fullscreen" onKeyDown={event => {
        if (event.key !== "Escape" || event.nativeEvent.isComposing || event.keyCode === 229 ||
          !(event.target instanceof Node) || !event.currentTarget.contains(event.target)) return;
        event.preventDefault();
        event.stopPropagation();
        setExpanded(false);
      }}>
      <header><strong id={titleId}>{title}</strong>
        <button type="button" aria-label="关闭正文编辑" data-tooltip="关闭" onClick={() => setExpanded(false)}><Icon name="x" size="sm" /></button>
      </header>
      <div className="canvas-text-resource__page">
        <TextResourceToolbar {...toolbar} />
        {bodyEditor}
      </div>
    </section>, document.body) : null}
  </div>;
}

export function CanvasTextReading({ text, contentDocument }: {
  readonly text: string;
  readonly contentDocument?: PromptContentDocumentV1 | undefined;
}) {
  const richHtml = useMemo(() => {
    if (!contentDocument?.items.some(item => item.kind !== "text" || item.block || item.marks?.length)) return null;
    // Render canonical block boundaries directly. Its flattened text mirror has no
    // inter-item separators and cannot reconstruct lists after leaving the editor.
    // HTML comes only from Tiptap's schema serializer, which escapes text and attributes.
    return generateHTML(promptDocumentToTiptapJson(contentDocument), createPromptTiptapExtensions(""));
  }, [contentDocument]);
  return <div className="canvas-text-reading">{richHtml == null ? <MarkdownView content={text} />
    : <div className="markdown-view" dangerouslySetInnerHTML={{ __html: richHtml }} />}</div>;
}

export function CanvasTextImagePicker({ onBack, kind = "image", ...props }: Omit<ComponentProps<typeof CanvasFeatureAssetPicker>, "titleId" | "kind"> & {
  readonly kind?: ComponentProps<typeof CanvasFeatureAssetPicker>["kind"];
}) {
  const ref = useRef<HTMLDialogElement>(null);
  const titleId = useId();
  useEscapeHandler({ canHandle: () => ref.current?.open === true, handle: onBack }, props.historyOnly === true);
  useEffect(() => {
    const dialog = ref.current;
    const previous = document.activeElement;
    dialog?.showModal();
    return () => {
      dialog?.close();
      if (previous instanceof HTMLElement && previous.isConnected) previous.focus({ preventScroll: true });
    };
  }, []);
  return createPortal(<dialog ref={ref} className={props.historyOnly
    ? "canvas-text-image-picker canvas-all-features canvas-text-image-picker--element"
    : "canvas-text-image-picker"} aria-labelledby={titleId}
    onCancel={event => { event.preventDefault(); onBack(); }}>
    <CanvasFeatureAssetPicker {...props} kind={kind} titleId={titleId} onBack={onBack} />
  </dialog>, document.body);
}
