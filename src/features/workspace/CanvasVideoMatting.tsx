import { useContext, useEffect, useLayoutEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { useViewport } from "@xyflow/react";
import { ErrorAlert } from "../../components/ErrorAlert";
import { useEscapeHandler } from "../../components/escapeArbiter";
import { MEDIAKIT_ADAPTER_ID } from "../../lib/providerAdapters";
import { prepareCanvasMediaSource } from "../../lib/videoLocalEdit";
import { useFloatingLayerAnchor } from "../create/useFloatingLayerAnchor";
import { CanvasVideoMattingActionContext, CanvasVideoMattingContext, type VideoMattingSession } from "./canvasVideoMattingContext";
import { LibTVMediaIcon } from "./LibTVMediaIcon";
import "./CanvasVideoMatting.css";

export function CanvasVideoMattingButton({ nodeKey, showLabel = false }: { readonly nodeKey: string; readonly showLabel?: boolean }) {
  const open = useContext(CanvasVideoMattingActionContext);
  return open ? <button type="button" aria-label="智能抠像" data-tooltip={showLabel ? undefined : "智能抠像"}
    onClick={() => open(nodeKey)}><LibTVMediaIcon name="feature-glyph-matting" size={16} />{showLabel ? <span>智能抠像</span> : null}</button> : null;
}

export function CanvasVideoMatting({ nodeKey }: { readonly nodeKey: string }) {
  const session = useContext(CanvasVideoMattingContext);
  return session?.key === nodeKey ? <MattingControl session={session} /> : null;
}

function MattingControl({ session }: { readonly session: VideoMattingSession }) {
  const { zoom } = useViewport();
  const anchor = useRef<HTMLDivElement>(null);
  const closeButton = useRef<HTMLButtonElement>(null);
  const pending = useRef(false);
  const mounted = useRef(false);
  const [ready, setReady] = useState(false);
  const [busy, setBusy] = useState(false);
  const [width, setWidth] = useState(360);
  const [error, setError] = useState<unknown>(null);
  const providers = session.providers.filter(p => p.provider.enabled && !p.provider.paused && p.provider.adapterId === MEDIAKIT_ADAPTER_ID);
  const [preferredProviderId] = useState(() => {
    try { return localStorage.getItem("canvas-matting-provider") ?? ""; } catch { return ""; }
  });
  const provider = providers.find(p => p.provider.id === preferredProviderId) ?? providers[0];
  const toolbar = useFloatingLayerAnchor<HTMLDivElement>({ open: true, anchorRef: anchor,
    followAnchor: true, align: "center", minWidth: width, maxWidth: width, maxHeight: 260, preferAbove: false, gap: 16 });

  useLayoutEffect(() => {
    const media = anchor.current;
    if (!media) return;
    const measure = () => setWidth(Math.min(560, Math.max(360, Math.round(media.getBoundingClientRect().width))));
    measure();
    const observer = new ResizeObserver(measure);
    observer.observe(media);
    return () => observer.disconnect();
  }, [zoom]);

  useLayoutEffect(() => {
    const panel = toolbar.ref.current;
    const node = anchor.current?.closest<HTMLElement>(".react-flow__node");
    let previousFocus: Element | null = null;
    const frame = window.requestAnimationFrame(() => {
      previousFocus = document.activeElement;
      closeButton.current?.focus({ preventScroll: true });
    });
    return () => {
      window.cancelAnimationFrame(frame);
      if (!panel?.contains(document.activeElement)) return;
      if (previousFocus instanceof HTMLElement && previousFocus !== document.body && previousFocus.isConnected) {
        previousFocus.focus({ preventScroll: true });
      } else {
        node?.focus({ preventScroll: true });
      }
    };
  }, [toolbar.ref]);
  useEffect(() => {
    mounted.current = true;
    let disposed = false;
    let release: (() => Promise<void>) | undefined;
    setReady(false); setError(null);
    void prepareCanvasMediaSource(session.target).then(source => {
      if (disposed) { void source.release(); return; }
      release = source.release;
      setReady(true);
    }, failure => { if (!disposed) setError(failure); });
    return () => { disposed = true; mounted.current = false; void release?.(); };
  }, [session.target]);
  useEscapeHandler({
    canHandle: () => !toolbar.ref.current?.closest("[inert]"),
    handle: () => { if (!pending.current) session.onClose(); },
  });

  async function submit() {
    if (pending.current || !ready || !provider) return;
    pending.current = true; setBusy(true); setError(null);
    try {
      await session.onSubmit(provider.provider.id);
      if (mounted.current) session.onClose();
    } catch (failure) { if (mounted.current) setError(failure); }
    finally { pending.current = false; if (mounted.current) setBusy(false); }
  }
  return <div ref={anchor} className="canvas-matting-anchor">
    {createPortal(<div ref={toolbar.ref} className="canvas-matting-toolbar nodrag nopan nowheel" role="group" aria-label="智能抠像生成器"
      aria-busy={busy} onPointerDown={e => e.stopPropagation()} onMouseDown={e => e.stopPropagation()}
      onClick={e => e.stopPropagation()} onDoubleClick={e => e.stopPropagation()}>
      <div className="canvas-matting-toolbar__row" role="toolbar" aria-label="智能抠像工具条">
        <div className="canvas-matting-toolbar__left">
          <button ref={closeButton} type="button" aria-label="关闭智能抠像" data-tooltip="关闭" disabled={busy} onClick={session.onClose}>
            <LibTVMediaIcon name="close-n" size={14} />
          </button><span>智能抠像</span>
        </div>
        <div className="canvas-matting-toolbar__right">
          <span className="canvas-matting-toolbar__power" data-tooltip="按供应商实际用量计费" aria-label="按供应商实际用量计费">
            <LibTVMediaIcon name="icon-lightning-filled" size={14} /><span>—</span>
          </span>
          <button type="button" className="canvas-matting-toolbar__submit" aria-label="生成智能抠像视频" data-tooltip="生成"
            disabled={busy || !ready || !provider} onClick={() => void submit()}>
            <LibTVMediaIcon name={busy ? "icon-loading" : "up-arrow"} size={14} className={busy ? "spin-icon" : ""} />
          </button>
        </div>
      </div>
      {!provider ? <div className="canvas-matting-toolbar__notice">需要火山 AI MediaKit 连接
        <button type="button" onClick={event => session.onSettings(event.currentTarget)}>配置服务</button>
      </div> : null}
      {!ready && !error ? <span className="sr-only" role="status">正在读取视频…</span> : null}
      {error ? <ErrorAlert error={error} hint={ready ? "关闭后重新选取来源视频。" : "确认来源视频仍可读取，再重新选择。"} /> : null}
      {busy ? <span className="sr-only" role="status">正在提交智能抠像任务</span> : null}
    </div>, document.body)}
  </div>;
}
