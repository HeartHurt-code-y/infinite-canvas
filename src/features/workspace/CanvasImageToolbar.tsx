import { useEffect, useLayoutEffect, useRef, useState, type KeyboardEvent, type ReactNode, type RefObject } from "react";
import { createPortal } from "react-dom";
import { MediaExportMenuLayer } from "../../components/MediaExportMenu";
import { placeSideMenu, placeTooltip } from "../../components/floatingLayer";
import type { MediaExportSelection } from "../../lib/mediaExport";
import { useFloatingLayerAnchor } from "../create/useFloatingLayerAnchor";
import { CANVAS_FEATURE_GROUPS, type CanvasFeatureAction, type FeatureCard, type FeatureEntry } from "./canvasFeatureCatalog";
import { LibTVMediaIcon, type LibTVMediaIconName } from "./LibTVMediaIcon";
import { CanvasImageToolbarSettings, readImageToolbarTools } from "./CanvasImageToolbarSettings";
import "./CanvasImageToolbar.css";

const cards = CANVAS_FEATURE_GROUPS.find(group => group.cards.some(card => card.action?.kind === "image-hd"))!.cards;
const configurable = cards.filter(card => !["元素编辑", "旋转", "标注"].includes(card.label));
const moreCard: FeatureCard = { label: "更多", icon: "more-s", newFeature: true, children: [] };

/** The node controls use different LibTV glyphs from the toolbar's swap/history icons. */
function ReplaceMaterialIcon() {
  return <svg width="18" height="18" viewBox="0 0 16 16" aria-hidden="true" focusable="false">
    <path d="M11.55 8.39c.65 0 .97.78.51 1.24l-2.05 2.05a.44.44 0 0 1-.62-.61l1.8-1.8H1.75a.44.44 0 0 1 0-.88zM3.99 2.32a.44.44 0 1 1 .62.61l-1.8 1.8h9.44a.44.44 0 0 1 0 .88h-9.8a.73.73 0 0 1-.51-1.24z" fill="currentColor" transform="translate(1 1)" />
  </svg>;
}

function NodeHistoryIcon({ menu = false }: { readonly menu?: boolean }) {
  return <svg width={menu ? 20 : 18} height={menu ? 20 : 18} viewBox={menu ? "1.5 1.5 17 17" : "0 0 20 20"}
    aria-hidden="true" focusable="false">
    <path d="M10 1.5a8.5 8.5 0 1 1 0 17 8.5 8.5 0 0 1 0-17m0 1.32a7.18 7.18 0 1 0 0 14.37 7.18 7.18 0 0 0 0-14.37M9.7 5.6c.36 0 .65.3.65.66v3.42q0 .2.15.48.13.21.26.32l.09.06 2.58 1.54a.66.66 0 0 1-.68 1.14l-2.58-1.54a2.3 2.3 0 0 1-.81-.86 2.4 2.4 0 0 1-.33-1.14V6.26c0-.37.3-.66.66-.66" fill="currentColor" fillOpacity={menu ? 1 : .9} />
  </svg>;
}

function customGrid(entry: FeatureEntry) {
  return entry.action?.kind === "image-local" && entry.action.mode === "grid" && entry.action.custom;
}

function GridPicker({ onSelect }: { readonly onSelect: (columns: number, rows: number) => void }) {
  const [size, setSize] = useState({ columns: 0, rows: 0 });
  return <div className="canvas-image-grid-picker"><p>自定义宫格{size.columns ? ` · ${size.columns}×${size.rows}` : ""}</p>
    <div onKeyDown={event => {
      if (event.nativeEvent.isComposing || event.keyCode === 229) return;
      const step = event.key === "ArrowRight" ? 1 : event.key === "ArrowLeft" ? -1 : event.key === "ArrowDown" ? 5 : event.key === "ArrowUp" ? -5 : 0;
      if (!step) return;
      const buttons = [...event.currentTarget.querySelectorAll("button")];
      const index = buttons.indexOf(document.activeElement as HTMLButtonElement);
      event.preventDefault(); event.stopPropagation(); buttons[Math.max(0, Math.min(24, index + step))]?.focus();
    }}>{Array.from({ length: 25 }, (_, index) => {
      const columns = index % 5 + 1, rows = Math.floor(index / 5) + 1;
      return <button key={index} type="button" aria-label={`${columns}列${rows}行`}
        className={columns <= size.columns && rows <= size.rows ? "is-active" : ""}
        onPointerEnter={() => setSize({ columns, rows })} onFocus={() => setSize({ columns, rows })}
        onClick={() => onSelect(columns, rows)} />;
    })}</div>
  </div>;
}

function menuKeys(event: KeyboardEvent<HTMLElement>) {
  if (event.nativeEvent.isComposing || event.keyCode === 229) return;
  if (event.key !== "ArrowDown" && event.key !== "ArrowUp" && event.key !== "Home" && event.key !== "End") return;
  const items = [...event.currentTarget.querySelectorAll<HTMLButtonElement>(":scope > button:not(:disabled)")];
  if (!items.length) return;
  const current = items.indexOf(document.activeElement as HTMLButtonElement);
  const next = event.key === "Home" ? 0 : event.key === "End" ? items.length - 1
    : current < 0 ? event.key === "ArrowUp" ? items.length - 1 : 0
    : (current + (event.key === "ArrowDown" ? 1 : -1) + items.length) % items.length;
  event.preventDefault(); event.stopPropagation(); items[next]?.focus();
}

function SidePanel({ anchor, children, onEnter, onLeave, onBack, focusFirst }: { readonly anchor: HTMLElement; readonly children: ReactNode;
  readonly onEnter: () => void; readonly onLeave: () => void; readonly onBack: () => void; readonly focusFirst: boolean }) {
  const ref = useRef<HTMLDivElement>(null);
  useLayoutEffect(() => {
    const layer = ref.current; const parent = anchor.closest<HTMLElement>(".canvas-image-tools__menu");
    if (!layer || !parent) return;
    const place = () => {
      const pos = placeSideMenu(parent, anchor, layer);
      layer.style.transform = `translate3d(${pos.left}px, ${pos.top}px, 0)`;
    };
    place(); const observer = new ResizeObserver(place); observer.observe(layer);
    if (focusFirst) layer.querySelector<HTMLButtonElement>("button:not(:disabled)")?.focus();
    const timer = window.setInterval(place, 150);
    return () => { observer.disconnect(); window.clearInterval(timer); };
  }, [anchor, focusFirst]);
  return createPortal(<div ref={ref} className="canvas-image-tools canvas-image-tools__menu canvas-image-tools__menu--side"
    role="menu" onPointerEnter={onEnter} onPointerLeave={onLeave}
    onKeyDown={event => {
      if (event.nativeEvent.isComposing || event.keyCode === 229) return;
      menuKeys(event);
      if (event.key === "ArrowLeft" || event.key === "Escape") { event.preventDefault(); event.stopPropagation(); onBack(); anchor.focus(); }
    }}
    onPointerDown={event => event.stopPropagation()}>{children}</div>, document.body);
}

function ActionMenu({ anchor, items, onAction, onClose, onEnter, onLeave, onCustomize }: {
  readonly anchor: HTMLElement;
  readonly items: readonly (FeatureEntry & { readonly icon?: LibTVMediaIconName; readonly children?: readonly FeatureEntry[] })[];
  readonly onAction: (action: CanvasFeatureAction, label: string) => void;
  readonly onClose: () => void;
  readonly onEnter: () => void;
  readonly onLeave: () => void;
  readonly onCustomize?: (() => void) | undefined;
}) {
  const anchorRef = useRef<HTMLElement>(anchor);
  const layer = useFloatingLayerAnchor<HTMLDivElement>({ open: true, anchorRef, minWidth: 180, maxWidth: 180,
    preferAbove: false, gap: 4, maxHeight: 420, followAnchor: true });
  const [side, setSide] = useState<{ anchor: HTMLElement; items: readonly FeatureEntry[]; grid?: boolean; focus?: boolean } | null>(null);
  useLayoutEffect(() => {
    if (document.activeElement === anchor) layer.ref.current?.querySelector<HTMLButtonElement>("button:not(:disabled)")?.focus();
  }, [anchor, layer.ref]);
  const choose = (entry: FeatureEntry) => { if (entry.action) { onClose(); onAction(entry.action, entry.label); } };
  const option = (entry: FeatureEntry) => <button key={entry.label} type="button" role="menuitem" disabled={!entry.action}
    data-tooltip={entry.unavailable} onClick={() => choose(entry)}>{entry.label}</button>;
  return <>
    {createPortal(<div ref={layer.ref} className="canvas-image-tools canvas-image-tools__menu" role="menu"
      aria-label={anchor.textContent?.trim()} onKeyDown={menuKeys}
      onPointerEnter={onEnter} onPointerLeave={onLeave}
      onPointerDown={event => event.stopPropagation()}>
      {items.map(entry => <button key={entry.label} type="button" role="menuitem" disabled={!entry.action && !entry.children}
        aria-haspopup={entry.children || customGrid(entry) ? "menu" : undefined} aria-expanded={entry.children || customGrid(entry) ? side?.anchor.textContent === entry.label : undefined}
        data-tooltip={entry.unavailable}
        onPointerEnter={event => { if (event.pointerType !== "touch") setSide(entry.children || customGrid(entry) ? { anchor: event.currentTarget, items: entry.children ?? [], grid: !!customGrid(entry) } : null); }}
        onKeyDown={event => { if (!event.nativeEvent.isComposing && event.keyCode !== 229 && event.key === "ArrowRight" && (entry.children || customGrid(entry))) { event.preventDefault(); setSide({ anchor: event.currentTarget, items: entry.children ?? [], grid: !!customGrid(entry), focus: true }); } }}
        onClick={event => entry.children || customGrid(entry) ? setSide({ anchor: event.currentTarget, items: entry.children ?? [], grid: !!customGrid(entry), focus: event.detail === 0 }) : choose(entry)}>
        {entry.icon ? <LibTVMediaIcon name={entry.icon} size={18} /> : null}<span>{entry.label}{entry.newFeature ? <i className="canvas-image-tools__new-dot" aria-hidden="true" /> : null}</span>
        {entry.children || customGrid(entry) ? <LibTVMediaIcon name="nt-chevron-right-small" size={14} /> : null}
      </button>)}
      {onCustomize ? <><hr /><button type="button" role="menuitem" onClick={() => { onClose(); onCustomize(); }}><span>自定义工具栏</span><LibTVMediaIcon name="nt-chevron-right-small" size={14} /></button></> : null}
    </div>, document.body)}
    {side ? <SidePanel anchor={side.anchor} focusFirst={side.focus ?? false} onEnter={onEnter} onLeave={onLeave} onBack={() => setSide(null)}>{side.grid
      ? <GridPicker onSelect={(columns, rows) => { onClose(); onAction({ kind: "image-local", mode: "grid", columns, rows }, `${columns}×${rows} 宫格切分`); }} />
      : side.items.map(option)}</SidePanel> : null}
  </>;
}

/** One toolbar follows the selected image outside the React Flow scale layer. */
export function CanvasImageToolbar({ nodeKey, viewportRef, replaceable, downloadable, sourcePath, busy, onAction, onDownload, onPreview, onReplace, onEditLayers }: {
  readonly nodeKey: string;
  readonly viewportRef: RefObject<HTMLElement | null>;
  readonly replaceable: boolean;
  readonly downloadable: boolean;
  readonly sourcePath?: string | null | undefined;
  readonly busy: boolean;
  readonly onAction: (action: CanvasFeatureAction, label: string) => void;
  readonly onDownload: (selection?: MediaExportSelection) => void;
  readonly onPreview: () => void;
  readonly onEditLayers?: (() => void) | undefined;
  readonly onReplace: (mode: "local" | "history") => void;
}) {
  const toolbar = useRef<HTMLDivElement>(null);
  const moreTrigger = useRef<HTMLButtonElement>(null);
  const replace = useRef<HTMLButtonElement>(null);
  const downloadTrigger = useRef<HTMLButtonElement>(null);
  const [replaceHost, setReplaceHost] = useState<HTMLElement | null>(null);
  const [menu, setMenu] = useState<{ anchor: HTMLElement; card: FeatureCard } | null>(null);
  const [replaceOpen, setReplaceOpen] = useState(false);
  const [downloadOpen, setDownloadOpen] = useState(false);
  const [toolLabels, setToolLabels] = useState(() => readImageToolbarTools(configurable));
  const [customizing, setCustomizing] = useState(false);
  const primary = [cards.find(card => card.label === "元素编辑")!, ...toolLabels.map(label => configurable.find(card => card.label === label)!).filter(Boolean)];
  const more = configurable.filter(card => !toolLabels.includes(card.label));
  const hoverOpen = useRef<number | null>(null);
  const hoverClose = useRef<number | null>(null);
  const cancelHover = () => {
    if (hoverOpen.current != null) window.clearTimeout(hoverOpen.current);
    if (hoverClose.current != null) window.clearTimeout(hoverClose.current);
    hoverOpen.current = null; hoverClose.current = null;
  };
  const leaveMenu = () => { cancelHover(); hoverClose.current = window.setTimeout(() => { hoverClose.current = null; setMenu(null); }, 120); };
  useEffect(() => () => { if (hoverOpen.current != null) window.clearTimeout(hoverOpen.current); if (hoverClose.current != null) window.clearTimeout(hoverClose.current); }, []);
  const replaceLayer = useFloatingLayerAnchor<HTMLDivElement>({ open: replaceOpen && replaceHost !== null, anchorRef: replace, minWidth: 150, maxWidth: 150,
    align: "end", preferAbove: false, gap: 4, followAnchor: true });
  useEffect(() => { if (!replaceHost) setReplaceOpen(false); }, [replaceHost]);
  useLayoutEffect(() => {
    if (replaceOpen) replaceLayer.ref.current?.focus({ preventScroll: true });
  }, [replaceOpen, replaceLayer.ref]);
  useEffect(() => {
    const outside = (event: PointerEvent) => { if (!(event.target instanceof Element) || !event.target.closest(".canvas-image-tools, [data-media-export-menu]")) { cancelHover(); setMenu(null); setReplaceOpen(false); } };
    const escape = (event: globalThis.KeyboardEvent) => {
      if (event.defaultPrevented || event.isComposing || event.keyCode === 229 || event.key !== "Escape") return;
      cancelHover();
      if (menu || replaceOpen) { event.preventDefault(); setMenu(null); setReplaceOpen(false); (replaceOpen ? replace.current : menu?.anchor)?.focus(); }
    };
    document.addEventListener("pointerdown", outside, true); document.addEventListener("keydown", escape);
    return () => { document.removeEventListener("pointerdown", outside, true); document.removeEventListener("keydown", escape); };
  }, [menu, replaceOpen]);
  useLayoutEffect(() => {
    let observedAnchor: HTMLElement | null = null;
    const visibility = new MutationObserver(() => place());
    const place = () => {
      const node = viewportRef.current?.querySelector<HTMLElement>(`.react-flow__node[data-id="${CSS.escape(nodeKey)}"]`);
      const anchor = node?.querySelector<HTMLElement>(".canvas-node-preview") ?? node ?? null;
      if (anchor !== observedAnchor) {
        visibility.disconnect();
        observedAnchor = anchor;
        if (anchor) visibility.observe(anchor, { attributes: true, attributeFilter: ["data-image-inline-active"] });
      }
      const bar = toolbar.current; if (!bar) return;
      const rect = anchor?.getBoundingClientRect();
      const visible = !!rect?.width && !!rect.height && !anchor?.closest("[inert], [hidden], [data-image-inline-active], .has-multi-selection")
        && rect.bottom > 0 && rect.top < window.innerHeight && rect.right > 0 && rect.left < document.documentElement.clientWidth;
      bar.style.visibility = visible ? "visible" : "hidden";
      const host = replaceable && visible ? anchor ?? null : null;
      setReplaceHost(current => current === host ? current : host);
      if (!visible || !anchor || !rect) return;
      const size = bar.getBoundingClientRect();
      const title = node?.querySelector<HTMLElement>(".canvas-node-toolbar")?.getBoundingClientRect();
      const editor = document.getElementById(`node-editor-${nodeKey}`);
      const editorBox = editor && !editor.hidden && !editor.classList.contains("is-expanded") ? editor.getBoundingClientRect() : null;
      const titleTop = title?.height ? Math.min(rect.top, title.top) : rect.top;
      const top = editorBox?.height && editorBox.bottom <= rect.top ? Math.min(titleTop, editorBox.top) : titleTop;
      const anchorRect = new DOMRect(rect.left, top, rect.width, rect.bottom - top);
      const position = placeTooltip(anchor, { anchorRect, measuredWidth: size.width, measuredHeight: size.height, preferAbove: true, gap: 6 });
      let barTop = position.top;
      if (editorBox?.height && position.left < editorBox.right && position.left + size.width > editorBox.left &&
          barTop < editorBox.bottom + 6 && barTop + size.height > editorBox.top - 6) {
        const aboveEditor = editorBox.top - size.height - 6;
        const belowEditor = editorBox.bottom + 6;
        barTop = aboveEditor >= 12 || belowEditor + size.height > window.innerHeight - 12 ? Math.max(12, aboveEditor) : belowEditor;
      }
      bar.style.transform = `translate3d(${position.left}px, ${barTop}px, 0)`;
    };
    place(); const observer = new ResizeObserver(place); if (toolbar.current) observer.observe(toolbar.current);
    const timer = window.setInterval(place, 150); window.addEventListener("resize", place);
    return () => { observer.disconnect(); visibility.disconnect(); window.clearInterval(timer); window.removeEventListener("resize", place); };
  }, [nodeKey, viewportRef, replaceable]);
  const button = (card: FeatureCard) => <button key={card.label} type="button" disabled={busy}
    ref={card === moreCard ? moreTrigger : undefined}
    data-image-toolbar-more={card === moreCard ? "" : undefined}
    data-image-transform-trigger={card.action?.kind === "image" ? card.action.mode : undefined}
    aria-haspopup={card.children ? "menu" : undefined} aria-expanded={card.children ? menu?.card === card : undefined}
    onPointerEnter={event => {
      if (!card.children || event.pointerType === "touch" || busy) return;
      cancelHover(); const anchor = event.currentTarget;
      hoverOpen.current = window.setTimeout(() => { hoverOpen.current = null; if (anchor.isConnected) { setReplaceOpen(false); setDownloadOpen(false); setMenu({ anchor, card }); } }, 100);
    }}
    onPointerLeave={card.children ? leaveMenu : undefined}
    onClick={event => { cancelHover(); setReplaceOpen(false); setDownloadOpen(false); if (card.children) setMenu({ anchor: event.currentTarget, card });
      else if (card.action) { setMenu(null); onAction(card.action, card.label); } }}>
    {card !== moreCard ? <LibTVMediaIcon name={card.icon} size={18} /> : null}<span className="canvas-image-tools__label">{card.label}{card !== moreCard && card.newFeature ? <i className="canvas-image-tools__new-dot" aria-hidden="true" /> : null}</span>{card.children ? <LibTVMediaIcon name="icon-chevron-down-small" size={12} className="canvas-image-tools__chevron" /> : null}
  </button>;
  return createPortal(<>
    <div ref={toolbar} className="canvas-image-tools canvas-image-tools__bar" role="toolbar" aria-label="图片编辑工具"
      data-image-toolbar-node-key={nodeKey}
      onPointerDown={event => event.stopPropagation()} onDoubleClick={event => event.stopPropagation()}>
      {primary.map(button)}{button(moreCard)}
      <span className="canvas-image-tools__divider" />
      <button type="button" aria-label="旋转" data-tooltip="旋转" data-image-transform-trigger="rotate" disabled={busy} onClick={() => onAction({ kind: "image", mode: "rotate" }, "旋转")}><LibTVMediaIcon name="rotate" size={18} /></button>
      <button type="button" aria-label="标注" data-tooltip="标注" disabled={busy} onClick={() => onAction({ kind: "image-local", mode: "annotate" }, "标注")}><LibTVMediaIcon name="annotate" size={18} /></button>
      <button ref={downloadTrigger} type="button" aria-label="下载" aria-haspopup="menu" aria-expanded={downloadOpen}
        data-tooltip={downloadOpen ? undefined : downloadable ? "下载（选择格式）" : "图片保存后可下载"}
        disabled={busy || !downloadable}
        onClick={() => { cancelHover(); setMenu(null); setReplaceOpen(false); setDownloadOpen(open => !open); }}>
        <LibTVMediaIcon name="download" size={18} />
      </button>
      {onEditLayers && <button type="button" aria-label="编辑分离图层" data-tooltip="编辑分离图层" disabled={busy} onClick={onEditLayers}>
        <LibTVMediaIcon name="icon-element" size={18} /></button>}
      <button type="button" aria-label="预览" data-tooltip="全屏预览" onClick={onPreview}><LibTVMediaIcon name="fullscreen" size={18} /></button>
    </div>
    {replaceable && replaceHost ? createPortal(
      <div className="canvas-image-tools canvas-image-tools__node-actions nodrag nopan" role="group" aria-label="节点素材操作"
        onPointerDown={event => event.stopPropagation()} onMouseDown={event => event.stopPropagation()}
        onClick={event => event.stopPropagation()} onDoubleClick={event => event.stopPropagation()}>
        <button ref={replace} type="button" className="canvas-image-tools__node-action canvas-image-tools__replace" aria-label="替换素材"
          data-tooltip={replaceOpen ? undefined : "替换素材"} aria-haspopup="menu" aria-expanded={replaceOpen} disabled={busy}
          onKeyDown={event => {
            if (event.nativeEvent.isComposing || event.keyCode === 229) return;
            if (event.key === "Enter" || event.key === " ") event.stopPropagation();
            if (event.key === "ArrowDown") { event.preventDefault(); event.stopPropagation(); setMenu(null); setReplaceOpen(true); }
          }}
          onClick={() => { setMenu(null); setDownloadOpen(false); setReplaceOpen(value => !value); }}><ReplaceMaterialIcon /></button>
        <button type="button" className="canvas-image-tools__node-action" aria-label="节点历史" data-tooltip="暂无节点历史" disabled>
          <NodeHistoryIcon />
        </button>
      </div>, replaceHost,
    ) : null}
    {replaceOpen && replaceHost ? <div ref={replaceLayer.ref} className="canvas-image-tools canvas-image-tools__menu canvas-image-tools__replace-menu" role="menu" aria-label="替换素材" tabIndex={-1} onKeyDown={menuKeys}
      onPointerDown={event => event.stopPropagation()}>
      <button type="button" role="menuitem" onClick={() => { setReplaceOpen(false); onReplace("local"); }}><LibTVMediaIcon name="upload" size={20} />本地上传</button>
      <button type="button" role="menuitem" onClick={() => { setReplaceOpen(false); onReplace("history"); }}><NodeHistoryIcon menu />选择生成历史</button>
    </div> : null}
    {menu ? <ActionMenu key={menu.card.label} anchor={menu.anchor} items={menu.card === moreCard ? more : menu.card.children ?? []} onAction={onAction}
      onCustomize={menu.card === moreCard ? () => setCustomizing(true) : undefined}
      onEnter={cancelHover} onLeave={leaveMenu} onClose={() => { cancelHover(); setMenu(null); }} /> : null}
    <MediaExportMenuLayer
      open={downloadOpen && downloadable && !busy}
      anchorRef={downloadTrigger}
      mediaKind="image"
      sourcePath={sourcePath}
      variant="canvas"
      align="end"
      preferAbove={false}
      followAnchor
      onSelect={selection => {
        setDownloadOpen(false);
        onDownload(selection);
      }}
      onClose={() => setDownloadOpen(false)}
    />
    {customizing ? <CanvasImageToolbarSettings cards={configurable} value={toolLabels} onSave={setToolLabels} onClose={() => {
      setCustomizing(false);
      requestAnimationFrame(() => moreTrigger.current?.focus({ preventScroll: true }));
    }} /> : null}
  </>, document.body);
}
