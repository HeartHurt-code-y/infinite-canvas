import { createContext, useCallback, useContext, useEffect, useId, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { useEscapeHandler } from "../../components/escapeArbiter";
import { AV_SEPARATION_MODES, type AvSeparationMode } from "../../lib/avSeparation";
import type { VideoPreparationProbe } from "../../lib/videoPreparation";
import type { ProviderCatalogEntry } from "../../lib/backend";
import { useDismissOnOutside, useFloatingLayerAnchor } from "../create/useFloatingLayerAnchor";
import { LibTVMediaIcon } from "./LibTVMediaIcon";
import "./CanvasVideoSeparationMenu.css";

export const CanvasVideoSeparationContext = createContext<{
  readonly open: (key: string, mode: AvSeparationMode) => void;
  readonly probe: (key: string) => Promise<VideoPreparationProbe | null>;
  readonly busyKeys: ReadonlySet<string>;
  readonly unknownKeys: ReadonlySet<string>;
  readonly providers: readonly ProviderCatalogEntry[];
} | null>(null);

export function CanvasVideoSeparationMenu({ nodeKey, showLabel = false }: { readonly nodeKey: string; readonly showLabel?: boolean }) {
  const context = useContext(CanvasVideoSeparationContext);
  const [open, setOpen] = useState(false);
  const [probe, setProbe] = useState<VideoPreparationProbe | null>(null);
  const anchorRef = useRef<HTMLButtonElement>(null);
  const menuId = useId();
  const { ref, layerId } = useFloatingLayerAnchor<HTMLDivElement>({ open, anchorRef, minWidth: 180, maxHeight: 160, gap: 4,
    sideMenuParent: ".canvas-video-post-menu", followAnchor: true });
  const close = useCallback(() => setOpen(false), []);
  useDismissOnOutside(open, ref, anchorRef, close, layerId);
  useEscapeHandler({ canHandle: () => open, handle: () => { close(); anchorRef.current?.focus(); } }, open);
  useEffect(() => { if (open) ref.current?.querySelector<HTMLButtonElement>("button:not(:disabled)")?.focus(); }, [open, ref]);
  const probeSource = context?.probe;
  useEffect(() => {
    let stale = false;
    setProbe(null);
    void probeSource?.(nodeKey).then(value => { if (!stale) setProbe(value); }).catch(() => {});
    return () => { stale = true; };
  }, [nodeKey, probeSource, open]);
  if (!context) return null;
  const busy = context.busyKeys.has(nodeKey);
  const noAudio = probe?.audioStreams.length === 0;
  const disabledReason = context.unknownKeys.has(nodeKey) ? "提交回执不明，请先到 AI MediaKit 核对任务，避免重复计费"
    : busy ? "音视频分离处理中，请稍候" : noAudio ? "该视频不含音轨，无法分离音视频" : null;
  return <>
    <span className="canvas-av-separation-trigger" data-tooltip={disabledReason ?? (open ? undefined : "分离音视频")}>
      <button ref={anchorRef} type="button" className="canvas-video-frame-trigger nodrag nopan" aria-label="分离音视频"
        aria-haspopup="menu" aria-expanded={open} aria-controls={open ? menuId : undefined}
        aria-description={disabledReason ?? undefined} disabled={!!disabledReason}
        onPointerDown={e => e.stopPropagation()} onMouseDown={e => e.stopPropagation()}
        onClick={e => { e.stopPropagation(); setOpen(value => !value); }}
        onKeyDown={e => { if (e.key === "ArrowDown" && !e.nativeEvent.isComposing) { e.preventDefault(); e.stopPropagation(); setOpen(true); } }}>
        <LibTVMediaIcon name={busy ? "icon-loading" : "icon-video-voice"} size={16} className={busy ? "spin-icon" : ""} />
        {showLabel ? <span>分离音视频</span> : null}
        <LibTVMediaIcon name="feature-chevron" size={10} />
      </button>
    </span>
    {open ? createPortal(<div ref={ref} id={menuId} role="menu" aria-label="分离音视频"
      className="canvas-av-separation-menu nodrag nopan nowheel"
      onPointerDown={e => e.stopPropagation()} onMouseDown={e => e.stopPropagation()}
      onKeyDown={e => {
        if (e.nativeEvent.isComposing || e.keyCode === 229 || e.defaultPrevented) return;
        const items = [...e.currentTarget.querySelectorAll<HTMLButtonElement>("button:not(:disabled)")];
        const index = items.indexOf(document.activeElement as HTMLButtonElement);
        const next = e.key === "ArrowDown" ? (index + 1) % items.length : e.key === "ArrowUp" ? (index - 1 + items.length) % items.length
          : e.key === "Home" ? 0 : e.key === "End" ? items.length - 1 : null;
        if (next != null) { e.preventDefault(); e.stopPropagation(); items[next]?.focus(); }
      }}>
      {AV_SEPARATION_MODES.map(item => {
        const reason = disabledReason ?? (item.mode !== "av" && probe && probe.durationSeconds > 180 ? "人声和背景音提取仅支持 3 分钟以内的视频" : undefined);
        return <span key={item.mode} data-tooltip={reason}><button type="button" role="menuitem" disabled={!!reason}
          aria-description={reason} onClick={e => { e.stopPropagation(); close(); if (e.detail === 0) anchorRef.current?.focus(); context.open(nodeKey, item.mode); }}>{item.label}</button></span>;
      })}
    </div>, document.body) : null}
  </>;
}
