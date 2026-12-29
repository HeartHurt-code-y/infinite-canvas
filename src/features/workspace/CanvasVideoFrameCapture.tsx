import { createContext, useCallback, useContext, useEffect, useId, useLayoutEffect, useRef, useState, type ReactNode } from "react";
import { createPortal } from "react-dom";
import { useEscapeHandler } from "../../components/escapeArbiter";
import { placeTooltip } from "../../components/floatingLayer";
import { backendErrorMessage, type MediaReferenceTarget } from "../../lib/backend";
import { toast } from "../../lib/toast";
import { prepareCanvasMediaSource } from "../../lib/videoLocalEdit";
import { useCanvasCommands, useCanvasStore } from "../canvas/canvasStore";
import { useDismissOnOutside, useFloatingLayerAnchor } from "../create/useFloatingLayerAnchor";
import { findCanvasLocalEditSource, planCanvasDerivedImage, saveCanvasDerivedImages } from "./canvasDerivedImage";
import { captureFrame, VIDEO_FRAME_ACTIONS, videoFrameName, type VideoFrameKind } from "./canvasVideoFrames";
import { useVideoFrameCropActive } from "./CanvasVideoFrameCrop";
import { useVideoContinuationActive } from "./CanvasVideoContinuation";
import { useVideoSegmentTrimSession } from "./CanvasVideoSegmentTrim";
import { useVideoMattingActive } from "./canvasVideoMattingContext";
import { LibTVMediaIcon } from "./LibTVMediaIcon";
import type { OutputNodeData } from "./workspaceModel";
import "./CanvasVideoFrameCapture.css";

interface CaptureActions {
  readonly busy: ReadonlySet<string>;
  readonly capture: (key: string, kind: VideoFrameKind) => void;
}
export const CanvasVideoFrameCaptureContext = createContext<CaptureActions | null>(null);

/** 与原站一致，工具条独立于画布缩放，并让出节点标题的空间。 */
export function CanvasVideoFrameToolbar({ nodeKey, children }: { readonly nodeKey: string; readonly children: ReactNode }) {
  const cropping = useVideoFrameCropActive(nodeKey);
  const continuing = useVideoContinuationActive(nodeKey);
  const trimming = useVideoSegmentTrimSession(nodeKey) != null;
  const matting = useVideoMattingActive(nodeKey);
  const hidden = cropping || continuing || trimming || matting;
  const origin = useRef<HTMLSpanElement>(null);
  const toolbar = useRef<HTMLDivElement>(null);
  useLayoutEffect(() => {
    if (hidden) return;
    const place = () => {
      const node = origin.current?.closest<HTMLElement>(".react-flow__node");
      const anchor = node?.querySelector<HTMLElement>(".canvas-node-preview") ?? node;
      const bar = toolbar.current;
      if (!bar) return;
      const rect = anchor?.getBoundingClientRect();
      const interactive = node?.classList.contains("selected") || node?.matches(":hover") ||
        bar.matches(":hover, :focus-within") || bar.querySelector('[aria-expanded="true"]') != null;
      const visible = interactive && rect && rect.width > 0 && rect.height > 0 && !anchor?.closest("[inert], [hidden], .canvas-image-marking, .has-multi-selection") &&
        !node?.querySelector(".canvas-subtitle-erase") &&
        rect.bottom > 0 && rect.top < window.innerHeight && rect.right > 0 && rect.left < document.documentElement.clientWidth;
      bar.style.visibility = visible ? "visible" : "hidden";
      if (!visible || !anchor || !rect) return;
      const title = node?.querySelector(".canvas-node-toolbar")?.getBoundingClientRect();
      const top = title?.height ? Math.min(rect.top, title.top) : rect.top;
      const size = bar.getBoundingClientRect();
      const placeBar = (top: number, bottom: number) => placeTooltip(anchor, {
        anchorRect: new DOMRect(rect.left, top, rect.width, bottom - top), measuredWidth: size.width, measuredHeight: size.height, preferAbove: true, gap: 8,
      });
      const editor = document.querySelector<HTMLElement>(".video-node-editor-layer .canvas-node-editor:not([hidden])");
      const editorRect = editor?.getBoundingClientRect();
      const overlapsEditor = (position: { left: number; top: number }) => editorRect &&
        position.left < editorRect.right && position.left + size.width > editorRect.left &&
        position.top < editorRect.bottom && position.top + size.height > editorRect.top;
      let position = placeBar(top, rect.bottom);
      if (editorRect && overlapsEditor(position)) {
        position = placeBar(Math.min(top, editorRect.top), Math.max(rect.bottom, editorRect.bottom));
        if (overlapsEditor(position)) { bar.style.visibility = "hidden"; return; }
      }
      bar.style.transform = `translate3d(${position.left}px, ${position.top}px, 0)`;
    };
    place();
    const observer = new ResizeObserver(place);
    if (toolbar.current) observer.observe(toolbar.current);
    const timer = window.setInterval(place, 150);
    window.addEventListener("resize", place);
    return () => { observer.disconnect(); window.clearInterval(timer); window.removeEventListener("resize", place); };
  }, [hidden, nodeKey]);
  if (hidden) return null;
  return <><span ref={origin} hidden />{createPortal(
    <div ref={toolbar} className="canvas-video-result-actions canvas-video-frame-toolbar nodrag nopan" role="toolbar" aria-label="视频编辑工具"
      onPointerDown={event => event.stopPropagation()} onMouseDown={event => event.stopPropagation()}
      onClick={event => event.stopPropagation()} onDoubleClick={event => event.stopPropagation()}>{children}</div>, document.body,
  )}</>;
}

export function useCanvasVideoFrameCapture(active: boolean, canvasId: string) {
  const store = useCanvasStore();
  const commands = useCanvasCommands();
  const operations = useRef(new Map<string, AbortController>());
  const [busy, setBusy] = useState<ReadonlySet<string>>(() => new Set());
  useEffect(() => {
    setBusy(current => current.size ? new Set() : current);
    const running = operations.current;
    return () => { for (const controller of running.values()) controller.abort(); running.clear(); };
  }, [active, canvasId]);
  const start = useCallback((key: string, target: MediaReferenceTarget, name: string, output: OutputNodeData | undefined, kind: VideoFrameKind) => {
    if (!active || operations.current.has(key)) return;
    // 在点击时冻结时间；下载源视频期间原播放器可以继续播放。
    const player = document.querySelector(`.react-flow__node[data-id="${CSS.escape(key)}"] video`);
    const currentTime = player instanceof HTMLVideoElement ? player.currentTime : 0;
    const controller = new AbortController();
    operations.current.set(key, controller);
    setBusy(current => new Set(current).add(key));
    void (async () => {
      let prepared: Awaited<ReturnType<typeof prepareCanvasMediaSource>> | undefined;
      try {
        prepared = await prepareCanvasMediaSource(target);
        controller.signal.throwIfAborted();
        const source = output ?? { key, name, target, finalPath: prepared.path };
        if (!findCanvasLocalEditSource(store, key, source)) throw new Error("来源已变化，请重新选择视频。");
        const canvas = await captureFrame(prepared.src, kind, currentTime, controller.signal);
        const live = findCanvasLocalEditSource(store, key, source);
        if (!live) throw new Error("来源已变化，请重新选择视频。");
        const fromKey = live.source.data.key;
        const captures = Object.values(live.state.nodesById).flatMap(entry => entry.type === "asset" &&
          entry.data.frameCapture?.sourceNodeKey === fromKey && Number.isInteger(entry.data.frameCapture.index)
          ? [entry.data.frameCapture.index] : []);
        const connected = live.state.assetEdges.filter(edge => edge.fromKey === fromKey &&
          live.state.nodesById[edge.toKey]?.type === "asset" &&
          (live.state.nodesById[edge.toKey]?.data as { kind?: string }).kind === "image").length;
        const index = Math.max(connected, ...captures.map(index => index + 1));
        const { sourceRect } = planCanvasDerivedImage(store, key, source, canvas.width / canvas.height);
        const title = videoFrameName(kind, currentTime);
        await saveCanvasDerivedImages({ images: [{ canvas, name: title }], store, commands, nodeKey: key, output: source,
          signal: controller.signal, selectResult: false, frameCapture: { sourceNodeKey: fromKey, index },
          position: { x: sourceRect.x + sourceRect.width + 100 + index * 30, y: sourceRect.y + index * 30 } });
        toast.success(`已截取「${title}」并添加到画布`);
      } catch (error) {
        if (!controller.signal.aborted) toast.error("截帧失败：" + backendErrorMessage(error));
      } finally {
        await prepared?.release();
        if (operations.current.get(key) === controller) {
          operations.current.delete(key);
          setBusy(current => { const next = new Set(current); next.delete(key); return next; });
        }
      }
    })();
  }, [active, commands, store]);
  return { busy, start };
}

/** 工具条点击展开；播放器按钮点击直接截图，悬停或方向键展开三项菜单。 */
export function CanvasVideoFrameCaptureMenu({ nodeKey, transport = false }: { readonly nodeKey: string; readonly transport?: boolean }) {
  const actions = useContext(CanvasVideoFrameCaptureContext);
  const [open, setOpen] = useState(false);
  const trigger = useRef<HTMLButtonElement>(null);
  const hideTimer = useRef<number | undefined>(undefined);
  const id = useId();
  const busy = actions?.busy.has(nodeKey) ?? false;
  const { ref: menu, layerId } = useFloatingLayerAnchor<HTMLDivElement>({
    open, anchorRef: trigger, minWidth: transport ? 116 : 180, maxHeight: 240, preferAbove: transport,
    align: transport ? "end" : "start", gap: transport ? 8 : 4, followAnchor: true,
  });
  const cancelHide = () => window.clearTimeout(hideTimer.current);
  const close = useCallback(() => setOpen(false), []);
  useDismissOnOutside(open, menu, trigger, close, layerId);
  useEscapeHandler({ canHandle: () => open, handle: () => { close(); trigger.current?.focus({ preventScroll: true }); } }, open);
  useEffect(() => () => window.clearTimeout(hideTimer.current), []);
  const capture = (kind: VideoFrameKind) => {
    cancelHide(); close(); actions?.capture(nodeKey, kind);
  };
  const show = (keyboard: boolean) => {
    cancelHide(); setOpen(true);
    if (keyboard) requestAnimationFrame(() => menu.current?.querySelector<HTMLButtonElement>("button:not(:disabled)")?.focus({ preventScroll: true }));
  };
  const leave = () => { cancelHide(); hideTimer.current = window.setTimeout(close, 120); };
  if (!actions) return null;
  return <>
    <button ref={trigger} type="button" className="canvas-video-frame-trigger nodrag nopan" aria-label={transport ? "截取当前帧" : "片段截图"}
      aria-haspopup="menu" aria-expanded={open} aria-controls={open ? id : undefined} aria-busy={busy} aria-disabled={busy}
      data-tooltip={!transport && !open ? "片段截图" : undefined}
      onPointerDown={event => event.stopPropagation()} onMouseDown={event => event.stopPropagation()}
      onPointerEnter={event => { if (transport && event.pointerType !== "touch" && !busy) show(false); }}
      onPointerLeave={() => { if (transport) leave(); }}
      onClick={event => { event.stopPropagation(); if (busy) return; if (transport) capture("current"); else if (open) close(); else show(true); }}
      onKeyDown={event => {
        if (busy || event.nativeEvent.isComposing || event.keyCode === 229) return;
        if (event.key === "ArrowDown" || event.key === "ArrowUp") { event.preventDefault(); event.stopPropagation(); show(true); }
      }}>
      <LibTVMediaIcon name={busy ? "icon-loading" : "icon-group-storyboard"} size={transport ? 16 : 20} className={busy ? "spin-icon" : ""} />
      {!transport ? <LibTVMediaIcon name="icon-chevron-down-small" size={12} /> : null}
    </button>
    {open ? createPortal(<div ref={menu} id={id} role="menu" aria-label="片段截图"
      className={`canvas-video-frame-menu nodrag nopan nowheel${transport ? " canvas-video-frame-menu--transport" : ""}`}
      onPointerEnter={cancelHide} onPointerLeave={() => { if (transport) leave(); }}
      onPointerDown={event => event.stopPropagation()} onMouseDown={event => event.stopPropagation()}
      onClick={event => event.stopPropagation()}
      onBlur={event => { if (!event.currentTarget.contains(event.relatedTarget) && event.relatedTarget !== trigger.current) close(); }}
      onKeyDown={event => {
        if (event.nativeEvent.isComposing || event.keyCode === 229 || event.defaultPrevented) return;
        const buttons = [...event.currentTarget.querySelectorAll<HTMLButtonElement>("button:not(:disabled)")];
        const current = buttons.indexOf(event.target as HTMLButtonElement);
        const next = event.key === "ArrowDown" ? (current + 1) % buttons.length : event.key === "ArrowUp" ? (current - 1 + buttons.length) % buttons.length
          : event.key === "Home" ? 0 : event.key === "End" ? buttons.length - 1 : null;
        if (next != null) { event.preventDefault(); event.stopPropagation(); buttons[next]?.focus(); }
        if (event.key === "Tab") close();
      }}>
      {VIDEO_FRAME_ACTIONS.map(action => <button key={action.kind} type="button" role="menuitem" disabled={busy}
        onClick={event => { capture(action.kind); if (event.detail === 0) trigger.current?.focus({ preventScroll: true }); }}>{action.label}</button>)}
    </div>, document.body) : null}
  </>;
}
