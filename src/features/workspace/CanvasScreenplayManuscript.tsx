import { Editor } from "@tiptap/core";
import { Image } from "@tiptap/extension-image";
import { TaskItem, TaskList } from "@tiptap/extension-list";
import { TableKit } from "@tiptap/extension-table";
import { Markdown } from "@tiptap/markdown";
import { StarterKit } from "@tiptap/starter-kit";
import type { Node as ProseMirrorNode } from "@tiptap/pm/model";
import { useEffect, useId, useRef, useState, type FormEvent } from "react";
import { createPortal } from "react-dom";
import { CanvasSelect } from "../../components/CanvasSelect";
import { ImeInput } from "../../components/ImeTextField";
import { MarkdownView } from "../../components/MarkdownView";
import { backendErrorMessage } from "../../lib/backend";
import { LibTVMediaIcon } from "./LibTVMediaIcon";
import {
  isManuscriptEpisode, manuscriptSections, manuscriptTitle,
  type ManuscriptAction, type ManuscriptRewrite,
} from "./screenplayManuscript";
import type { CanvasNodeDimensions, ScreenplayNodeData } from "./workspaceModel";
import "./CanvasScreenplayManuscript.css";

const imageActions = [
  { value: "character", label: "生成角色图", instruction: "根据这份剧本的人物小传，为主要角色准备独立的角色设定图草稿。" },
  { value: "scene", label: "生成场景图", instruction: "根据这份剧本的场景设计，为主要场景准备独立的场景图草稿。" },
  { value: "prop", label: "生成道具图", instruction: "根据这份剧本的道具设计，为主要道具准备独立的道具图草稿。" },
] as const;

export function CanvasScreenplayManuscript({ node, selected, onEdit, onSizeChange, onExport, onChat }: {
  readonly node: ScreenplayNodeData;
  readonly selected: boolean;
  readonly onEdit: (key: string) => void;
  readonly onSizeChange: (key: string, size: CanvasNodeDimensions) => void;
  readonly onExport: (key: string) => Promise<void>;
  readonly onChat: (action: ManuscriptAction) => void;
}) {
  const card = useRef<HTMLElement>(null);
  const preview = useRef<HTMLDivElement>(null);
  const [active, setActive] = useState(0);
  const [imageAction, setImageAction] = useState<typeof imageActions[number]["value"]>("character");
  const sections = node.config.currentDocument.trim() ? manuscriptSections(node.config.currentDocument) : [];
  const firstEpisode = sections.findIndex(item => isManuscriptEpisode(item.title));
  if (firstEpisode >= 0 && !sections.some(item => item.title === "分集剧本")) {
    sections.splice(firstEpisode, 0, { title: "分集剧本", markdown: "" });
  }
  const index = Math.max(0, Math.min(active, sections.length - 1));
  const section = sections[index];
  const title = manuscriptTitle(node);
  const date = node.config.manuscriptCreatedAt ? new Date(node.config.manuscriptCreatedAt) : null;
  const [downloading, setDownloading] = useState(false);
  useEffect(() => {
    const element = card.current;
    if (!element) return;
    const report = () => onSizeChange(node.key, { width: element.offsetWidth, height: element.offsetHeight });
    report();
    const observer = new ResizeObserver(report);
    observer.observe(element);
    return () => observer.disconnect();
  }, [node.key, onSizeChange]);

  function edit() { onEdit(node.key); }
  return <article ref={card} id={`node-preview-${node.key}`} className={`canvas-manuscript${selected ? " is-selected" : ""}`}
    data-connection-target={node.key}>
    <div className="canvas-manuscript__name"><LibTVMediaIcon name="text-file" size={14} />{title}</div>
    {selected ? <div className="canvas-manuscript__actions nodrag nopan">
      <CanvasSelect ariaLabel="剧本生图" value="" triggerValue={imageActions.find(action => action.value === imageAction)}
        options={imageActions} onChange={value => {
        const action = imageActions.find(item => item.value === value);
        if (!action) return;
        setImageAction(action.value);
        onChat({ nodeKey: node.key, instruction: action.instruction });
      }} />
      <button type="button" onClick={() => onChat({ nodeKey: node.key, instruction: "" })}>
        <LibTVMediaIcon name="icon-script-ai" size={17} />全能创作
      </button>
      <button type="button" aria-label="打开编辑器" data-tooltip="打开编辑器" onClick={edit}>
        <LibTVMediaIcon name="expand" size={18} />
      </button>
      <button type="button" aria-label="下载" data-tooltip="下载剧本" disabled={downloading || !node.config.currentDocument.trim()}
        onClick={() => {
          setDownloading(true);
          void onExport(node.key).finally(() => setDownloading(false));
        }}>
        <LibTVMediaIcon name="download" size={18} />
      </button>
    </div> : null}
    <div className="canvas-manuscript__surface" onDoubleClick={event => {
      if (!(event.target as Element).closest("button, a, nav")) edit();
    }}>
      <header>
        <h2>{title}</h2>
        {date && Number.isFinite(date.valueOf()) ? <time dateTime={date.toISOString()}>
          {date.toLocaleDateString("zh-CN", { year: "numeric", month: "2-digit", day: "2-digit" })}
        </time> : null}
        <button type="button" className="nodrag" data-open-node-editor={node.key} onClick={edit}>
          <LibTVMediaIcon name="pencil" size={16} />编辑
        </button>
      </header>
      {sections.length ? <div className="canvas-manuscript__preview">
        <nav className="nodrag nowheel" aria-label="剧本目录">
          {sections.map((item, sectionIndex) => item.title === "分集剧本" && !item.markdown.trim() ?
            <span key={sectionIndex} className="canvas-manuscript__episode-label">{item.title}</span> :
            <button key={sectionIndex} type="button" data-tooltip={item.title}
              className={isManuscriptEpisode(item.title) ? "is-episode" : undefined}
              aria-current={index === sectionIndex} onClick={() => {
              setActive(sectionIndex);
              preview.current?.scrollTo({ top: 0 });
            }}>{item.title}</button>)}
        </nav>
        <div className="canvas-manuscript__excerpt nodrag nowheel" ref={preview}>
          <h3>{section?.title}</h3>
          <MarkdownView content={section?.markdown ?? ""} />
        </div>
      </div> : <p className="canvas-manuscript__empty">暂无剧本内容</p>}
    </div>
  </article>;
}

type Selection = {
  readonly from: number;
  readonly to: number;
  readonly text: string;
  readonly doc: ProseMirrorNode;
  readonly left: number;
  readonly top: number;
};

function matchingRange(doc: ProseMirrorNode, text: string) {
  const matches: { from: number; to: number }[] = [];
  doc.descendants((node, pos) => {
    if (!node.isTextblock) return;
    const value = node.textBetween(0, node.content.size, "", leaf => "\uFFFC".repeat(leaf.nodeSize));
    for (let start = value.indexOf(text); start >= 0; start = value.indexOf(text, start + 1)) {
      matches.push({ from: pos + 1 + start, to: pos + 1 + start + text.length });
    }
    return false;
  });
  return matches.length === 1 ? matches[0] : undefined;
}

export function CanvasScreenplayEditor({ node, initialSection, onClose, onSave, onChat, onRewrite }: {
  readonly node: ScreenplayNodeData;
  readonly initialSection?: string | undefined;
  readonly onClose: () => void;
  readonly onSave: (document: string) => void;
  readonly onChat: (action: ManuscriptAction) => void;
  readonly onRewrite: (key: string, document: string, selected: string, instruction: string) => Promise<ManuscriptRewrite>;
}) {
  const dialog = useRef<HTMLDialogElement>(null);
  const host = useRef<HTMLDivElement>(null);
  const titleId = useId();
  const saved = useRef(node.config.currentDocument);
  const save = useRef(onSave);
  save.current = onSave;
  const [editor, setEditor] = useState<Editor | null>(null);
  const [, setVersion] = useState(0);
  const [active, setActive] = useState(0);
  const [zoom, setZoom] = useState(100);
  const [selection, setSelection] = useState<Selection | null>(null);
  const [instruction, setInstruction] = useState("");
  const [pending, setPending] = useState(false);
  const [review, setReview] = useState<{ selection: Selection; result: ManuscriptRewrite } | null>(null);
  const [error, setError] = useState("");
  const alive = useRef(false);
  const pendingRef = useRef(false);

  useEffect(() => {
    const element = host.current;
    const modal = dialog.current;
    if (!element || !modal) return;
    const previous = document.activeElement;
    alive.current = true;
    modal.showModal();
    const instance = new Editor({
      element,
      extensions: [StarterKit.configure({ link: { openOnClick: false } }), TableKit,
        Image.configure({ allowBase64: false }), TaskList, TaskItem.configure({ nested: true }),
        Markdown.configure({ markedOptions: { gfm: true } })],
      content: saved.current,
      contentType: "markdown",
      editorProps: { attributes: { class: "manuscript-editor__prose", "aria-label": "剧本正文" } },
      onUpdate: ({ editor: current }) => {
        saved.current = current.getMarkdown();
        save.current(saved.current);
      },
      onTransaction: () => setVersion(version => version + 1),
      onSelectionUpdate: () => setSelection(null),
    });
    setEditor(instance);
    return () => {
      alive.current = false;
      instance.destroy();
      modal.close();
      if (previous instanceof HTMLElement && previous.isConnected) previous.focus({ preventScroll: true });
    };
  }, []);

  useEffect(() => {
    if (!editor || node.config.currentDocument === saved.current) return;
    saved.current = node.config.currentDocument;
    editor.commands.setContent(saved.current, { contentType: "markdown", emitUpdate: false });
    setSelection(null);
  }, [editor, node.config.currentDocument]);

  useEffect(() => {
    if (!editor || !initialSection) return;
    let index = 0;
    editor.state.doc.forEach((block, pos) => {
      if (block.type.name !== "heading") return;
      if (block.textContent === initialSection) {
        setActive(index);
        const target = editor.view.nodeDOM(pos);
        if (target instanceof Element) target.scrollIntoView({ block: "start" });
      }
      index += 1;
    });
  }, [editor, initialSection]);

  const headings: { title: string; level: number; pos: number }[] = [];
  editor?.state.doc.forEach((block, pos) => {
    if (block.type.name === "heading") headings.push({ title: block.textContent, level: Number(block.attrs["level"]), pos });
  });

  function showSelection() {
    if (!editor || pendingRef.current || review) return;
    const { doc, selection: range } = editor.state;
    if (range.empty) return;
    const text = doc.textBetween(range.from, range.to, "\n", " ");
    if (!text.trim()) return;
    const end = editor.view.coordsAtPos(range.to);
    const left = Math.max(8, Math.min(end.left - 120, window.innerWidth - 378));
    const top = end.bottom + 62 < window.innerHeight ? end.bottom + 6 : Math.max(54, end.top - 55);
    setSelection({ from: range.from, to: range.to, text, doc, left, top });
    setInstruction("");
    setError("");
  }

  function handleSelectionKey(event: React.KeyboardEvent<HTMLDivElement>) {
    if (event.shiftKey && ["ArrowLeft", "ArrowRight", "ArrowUp", "ArrowDown", "Home", "End"].includes(event.key)) {
      showSelection();
    }
  }

  async function rewrite(event: FormEvent) {
    event.preventDefault();
    if (!selection || !editor || !instruction.trim() || pendingRef.current) return;
    if (!selection.doc.eq(editor.state.doc)) {
      setSelection(null);
      setError("正文已变化，请重新选中文本。");
      return;
    }
    pendingRef.current = true;
    setPending(true);
    setError("");
    try {
      const result = await onRewrite(node.key, saved.current, selection.text, instruction.trim());
      if (alive.current) {
        setSelection(null);
        setReview({ selection, result });
      }
    } catch (failure) {
      if (alive.current) setError(backendErrorMessage(failure));
    } finally {
      pendingRef.current = false;
      if (alive.current) setPending(false);
    }
  }

  function applyReview(includeRelated: boolean) {
    if (!editor || !review) return;
    const { selection: original, result } = review;
    const { doc, tr } = editor.state;
    if (!original.doc.eq(doc)) {
      setError("正文在改写期间已变化，请重新选区。");
      setReview(null);
      return;
    }
    const patches = [{ from: original.from, to: original.to, text: result.replacement }];
    if (includeRelated) for (const related of result.related) {
      const range = matchingRange(doc, related.original);
      if (!range || patches.some(patch => patch.from < range.to && range.from < patch.to)) {
        setError("有一处关联原文无法唯一定位。可以只采用选区改写。");
        return;
      }
      patches.push({ ...range, text: related.replacement });
    }
    for (const patch of patches.sort((a, b) => b.from - a.from)) tr.insertText(patch.text, patch.from, patch.to);
    editor.view.dispatch(tr);
    setReview(null);
    setError("");
  }

  function chat() {
    const action = { nodeKey: node.key, instruction: instruction.trim(),
      ...(selection ? { selection: selection.text } : {}) };
    setSelection(null);
    setInstruction("");
    onChat(action);
  }

  function close() {
    if (review) { setReview(null); setError(""); }
    else if (selection) { setSelection(null); setError(""); }
    else onClose();
  }

  const title = manuscriptTitle(node);
  return createPortal(<dialog ref={dialog} id={`node-editor-${node.key}`} aria-labelledby={titleId}
    className="manuscript-editor" onCancel={event => {
      event.preventDefault();
      close();
    }}>
    <header className="manuscript-editor__bar">
      <h2 id={titleId}>剧本 - {title}</h2>
      <div className="manuscript-editor__tools" role="toolbar" aria-label="剧本格式">
        <button type="button" aria-label="撤销" disabled={!editor?.can().undo()} onClick={() => editor?.chain().focus().undo().run()}>↶</button>
        <button type="button" aria-label="重做" disabled={!editor?.can().redo()} onClick={() => editor?.chain().focus().redo().run()}>↷</button>
        <span className="manuscript-editor__separator" />
        <button type="button" aria-label="缩小" disabled={zoom <= 60} onClick={() => setZoom(zoom - 10)}>−</button>
        <button type="button" aria-label="恢复 100%" onClick={() => setZoom(100)}>{zoom}%</button>
        <button type="button" aria-label="放大" disabled={zoom >= 180} onClick={() => setZoom(zoom + 10)}>＋</button>
        <span className="manuscript-editor__separator" />
        <CanvasSelect ariaLabel="标题格式" value={["1", "2", "3"].find(level => editor?.isActive("heading", { level: Number(level) })) ?? "p"}
          options={[{ value: "p", label: "正文" }, { value: "1", label: "一级标题" }, { value: "2", label: "二级标题" }, { value: "3", label: "三级标题" }]}
          onChange={value => {
            if (value === "1" || value === "2" || value === "3") {
              const level = value === "1" ? 1 : value === "2" ? 2 : 3;
              editor?.chain().focus().setHeading({ level }).run();
            } else editor?.chain().focus().setParagraph().run();
          }} />
        <CanvasSelect ariaLabel="列表格式" value={editor?.isActive("orderedList") ? "ordered" : editor?.isActive("bulletList") ? "bullet" : ""}
          options={[{ value: "", label: "列表" }, { value: "bullet", label: "无序列表" }, { value: "ordered", label: "有序列表" }]}
          onChange={value => {
            if (value === "bullet") editor?.chain().focus().toggleBulletList().run();
            else if (value === "ordered") editor?.chain().focus().toggleOrderedList().run();
            else editor?.chain().focus().liftListItem("listItem").run();
          }} />
        <span className="manuscript-editor__separator" />
        <button type="button" aria-label="粗体" aria-pressed={!!editor?.isActive("bold")} onClick={() => editor?.chain().focus().toggleBold().run()}><b>B</b></button>
        <button type="button" aria-label="斜体" aria-pressed={!!editor?.isActive("italic")} onClick={() => editor?.chain().focus().toggleItalic().run()}><i>I</i></button>
        <button type="button" aria-label="删除线" aria-pressed={!!editor?.isActive("strike")} onClick={() => editor?.chain().focus().toggleStrike().run()}><s>S</s></button>
      </div>
      <button type="button" aria-label="关闭 (ESC)" onClick={onClose}><LibTVMediaIcon name="close" size={18} /></button>
    </header>
    <div className="manuscript-editor__layout">
      <nav aria-label="剧本目录">
        {headings.map((heading, index) => <button key={heading.pos} type="button" aria-current={index === active}
          style={{ paddingInlineStart: heading.level * 8 }} onClick={() => {
            setActive(index);
            setSelection(null);
            const target = editor?.view.nodeDOM(heading.pos);
            if (target instanceof Element) target.scrollIntoView({ block: "start" });
          }}>{heading.title}</button>)}
      </nav>
      <main className="manuscript-editor__page">
        <div ref={host} style={{ fontSize: zoom + "%" }} onMouseUp={showSelection} onKeyUp={handleSelectionKey} />
      </main>
    </div>
    <button type="button" className="manuscript-editor__director" aria-label="TV Director" onClick={chat}>
      <span className="canvas-bottom-dock__brand-mark" aria-hidden="true" />
    </button>
    {selection && !review ? <form className="manuscript-editor__selection" style={{ left: selection.left, top: selection.top }} onSubmit={event => void rewrite(event)}>
      <ImeInput aria-label="输入修改要求" placeholder="输入修改要求…" value={instruction}
        onValueChange={setInstruction} disabled={pending} />
      <button type="button" disabled={pending} onClick={chat}>添加到聊天</button>
      <button type="submit" disabled={pending || !instruction.trim()}>{pending ? "改写中…" : "发送"}</button>
    </form> : null}
    {review ? <section className="manuscript-editor__review" aria-label="确认剧本改写">
      <h3>确认剧本改写</h3>
      <del>{review.selection.text}</del>
      <ins>{review.result.replacement}</ins>
      {review.result.impact ? <p>{review.result.impact}</p> : null}
      {review.result.related.length ? <details><summary>关联修改 · {review.result.related.length} 处</summary>
        {review.result.related.map((change, index) => <div key={index}><del>{change.original}</del><ins>{change.replacement}</ins></div>)}
      </details> : null}
      <footer>
        <button type="button" onClick={() => { setReview(null); setError(""); }}>拒绝</button>
        <button type="button" onClick={() => applyReview(false)}>采用改写</button>
        {review.result.related.length ? <button type="button" onClick={() => applyReview(true)}>同时调整关联内容</button> : null}
      </footer>
    </section> : null}
    {error ? <p className="manuscript-editor__error" role="alert">{error}</p> : null}
  </dialog>, document.body);
}
