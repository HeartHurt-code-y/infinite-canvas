import { useContext, useEffect, useLayoutEffect, useRef, useState, type CSSProperties, type PointerEvent } from "react";
import { createPortal } from "react-dom";
import { useViewport } from "@xyflow/react";
import { CanvasSelect } from "../../components/CanvasSelect";
import { ErrorAlert } from "../../components/ErrorAlert";
import { useEscapeHandler } from "../../components/escapeArbiter";
import { MEDIAKIT_ADAPTER_ID } from "../../lib/providerAdapters";
import { prepareCanvasMediaSource } from "../../lib/videoLocalEdit";
import { clampUnit, subtitleSourceKey, validSubtitleRegions,
  type SubtitleEraseDraft, type SubtitleEraseRegion } from "../../lib/subtitleErase";
import { useCanvasCommands, useCanvasStore } from "../canvas/canvasStore";
import { useFloatingLayerAnchor } from "../create/useFloatingLayerAnchor";
import { LibTVMediaIcon } from "./LibTVMediaIcon";
import { CanvasSubtitleEraseActionsContext, CanvasVideoSubtitleEraseContext, type VideoSubtitleEraseSession } from "./canvasSubtitleEraseContext";
import "./CanvasVideoSubtitleErase.css";

export function CanvasSubtitleEraseMenuItems({ nodeKey }: { readonly nodeKey: string }) {
  const open = useContext(CanvasSubtitleEraseActionsContext);
  return open ? <>
    <button type="button" onClick={() => open(nodeKey, "smart")}><LibTVMediaIcon name="feature-glyph-subtitle" size={16} /><span>智能去字幕</span></button>
    <button type="button" onClick={() => open(nodeKey, "region")}><LibTVMediaIcon name="image-region-rectangle" size={16} /><span>框选去字幕</span></button>
  </> : null;
}
export function CanvasVideoSubtitleErase({ nodeKey }: { readonly nodeKey: string }) {
  const session = useContext(CanvasVideoSubtitleEraseContext);
  return session?.key === nodeKey ? <SubtitleErase key={nodeKey + session.mode} session={session} /> : null;
}

type Handle = "nw" | "n" | "ne" | "e" | "se" | "s" | "sw" | "w";
type Gesture = { id: number; x: number; y: number; index: number; type: "draw" | "move" | Handle;
  locations: readonly SubtitleEraseRegion[]; rect: SubtitleEraseRegion };
const HANDLES: readonly Handle[] = ["nw", "n", "ne", "e", "se", "s", "sw", "w"];
const clamp = (v: number, low: number, high: number) => Math.max(low, Math.min(high, v));

function SubtitleErase({ session }: { readonly session: VideoSubtitleEraseSession }) {
  const { zoom } = useViewport();
  const stage = useRef<HTMLDivElement>(null);
  const surface = useRef<HTMLDivElement>(null);
  const player = useRef<HTMLVideoElement>(null);
  const commands = useCanvasCommands();
  const store = useCanvasStore();
  const sourceKey = subtitleSourceKey(session.target);
  const source = store.getState().nodesById[session.key];
  const saved = source && source.type !== "director" ? source.data.subtitleEraseDraft : undefined;
  const [history, setHistory] = useState<{ entries: readonly (readonly SubtitleEraseRegion[])[]; index: number }>(() => ({
    entries: [saved?.source === sourceKey ? validSubtitleRegions(saved.locations) : []], index: 0,
  }));
  const locations = history.entries[history.index] ?? [];
  const [preview, setPreview] = useState<readonly SubtitleEraseRegion[] | null>(null);
  const [selected, setSelected] = useState<number | null>(null);
  const [active, setActive] = useState(true);
  const [src, setSrc] = useState<string | null>(null);
  const [media, setMedia] = useState({ width: 0, height: 0, time: 0, duration: 0, playing: false });
  const [error, setError] = useState<unknown>(null);
  const [busy, setBusy] = useState(false);
  const [contextIndex, setContextIndex] = useState<number | null>(null);
  const submitting = useRef(false);
  const mounted = useRef(true);
  const gesture = useRef<Gesture | null>(null);
  const providers = session.providers.filter(p => p.provider.enabled && !p.provider.paused && p.provider.adapterId === MEDIAKIT_ADAPTER_ID);
  const [providerId, setProviderId] = useState(() => {
    try { return localStorage.getItem("canvas-subtitle-provider") ?? ""; } catch { return ""; }
  });
  const provider = providers.find(p => p.provider.id === providerId) ?? providers[0];
  const region = session.mode === "region";
  const title = session.mode === "smart" ? "智能擦除" : "框选擦除";
  const toolbarWidth = (region ? 412 : 227) + (providers.length > 1 ? 160 : 0);
  const toolbar = useFloatingLayerAnchor<HTMLDivElement>({ open: true, anchorRef: stage, followAnchor: true,
    align: "center", minWidth: toolbarWidth, maxWidth: toolbarWidth, maxHeight: 300, preferAbove: false, gap: 16 });

  useEffect(() => {
    mounted.current = true;
    const original = stage.current?.parentElement?.querySelector("video:not(.canvas-subtitle-erase__player)");
    const time = original instanceof HTMLVideoElement ? original.currentTime : 0;
    if (original instanceof HTMLVideoElement) original.pause();
    let disposed = false;
    let release: (() => Promise<void>) | undefined;
    void prepareCanvasMediaSource(session.target).then(value => {
      if (disposed) { void value.release(); return; }
      release = value.release;
      setSrc(value.src);
      if (player.current) player.current.dataset["initialTime"] = String(time);
    }, failure => { if (!disposed) setError(failure); });
    return () => { mounted.current = false; disposed = true; void release?.(); };
  }, [session.target]);

  useEscapeHandler({ canHandle: () => !submitting.current, handle: () => {
    if (contextIndex != null) setContextIndex(null);
    else if (gesture.current) { gesture.current = null; setPreview(null); }
    else session.onClose();
  } });

  function persist(next: readonly SubtitleEraseRegion[]) {
    const entry = store.getState().nodesById[session.key];
    const draft: SubtitleEraseDraft = { source: sourceKey, locations: next };
    if (entry?.type === "asset") commands.patchNode("asset", entry.data.key, node => ({ ...node, subtitleEraseDraft: draft }));
    else if (entry?.type === "gen") commands.patchNode("gen", entry.data.key, node => ({ ...node, subtitleEraseDraft: draft }));
    else if (entry?.type === "output") commands.patchNode("output", entry.data.key, node => ({ ...node, subtitleEraseDraft: draft }));
  }
  function commit(next: readonly SubtitleEraseRegion[]) {
    if (JSON.stringify(next) === JSON.stringify(locations)) return;
    setHistory(current => ({ entries: [...current.entries.slice(0, current.index + 1), next], index: current.index + 1 }));
    persist(next);
  }
  function travel(index: number) {
    if (busy || gesture.current) return;
    const next = history.entries[index];
    if (!next) return;
    setHistory(current => ({ ...current, index }));
    setSelected(null); setContextIndex(null); persist(next);
  }
  function remove(index: number) {
    commit(locations.filter((_, i) => i !== index));
    setSelected(null); setContextIndex(null);
  }
  useEffect(() => {
    if (!region || busy) return;
    const keydown = (event: KeyboardEvent) => {
      if (event.defaultPrevented || event.isComposing || event.keyCode === 229) return;
      const target = event.target;
      if (target instanceof Element && (target.closest("input, textarea, select, [contenteditable='true']") ||
        target.closest("[role='dialog']"))) return;
      if (event.ctrlKey || event.metaKey) {
        const key = event.key.toLowerCase();
        if (key !== "z" && key !== "y") return;
        event.preventDefault(); event.stopPropagation();
        travel(history.index + (key === "y" || event.shiftKey ? 1 : -1));
      } else if (active && selected != null && (event.key === "Delete" || event.key === "Backspace")) {
        event.preventDefault(); event.stopPropagation(); remove(selected);
      }
    };
    document.addEventListener("keydown", keydown, true);
    return () => document.removeEventListener("keydown", keydown, true);
  });
  useLayoutEffect(() => {
    if (selected != null && !gesture.current) surface.current?.querySelectorAll<HTMLElement>("[role='group']")[selected]?.focus({ preventScroll: true });
  }, [selected, history.index]);
  function start(event: PointerEvent<HTMLElement>, index: number | null = null, type: Gesture["type"] = "draw") {
    if (!region || busy || !active || !media.width || event.button !== 0) return;
    const bounds = surface.current?.getBoundingClientRect();
    if (!bounds?.width || !bounds.height) return;
    event.preventDefault(); event.stopPropagation();
    event.currentTarget.focus({ preventScroll: true });
    event.currentTarget.setPointerCapture(event.pointerId);
    player.current?.pause();
    const x = clampUnit((event.clientX - bounds.left) / bounds.width);
    const y = clampUnit((event.clientY - bounds.top) / bounds.height);
    const rect = index == null ? { top_left_x: x, top_left_y: y, bottom_right_x: x, bottom_right_y: y } : locations[index];
    if (!rect) return;
    gesture.current = { id: event.pointerId, x, y, index: index ?? locations.length, type, locations, rect };
    setContextIndex(null); setSelected(index ?? locations.length);
  }
  function move(event: PointerEvent<HTMLDivElement>) {
    const g = gesture.current, bounds = surface.current?.getBoundingClientRect();
    if (!g || event.pointerId !== g.id || !bounds?.width || !bounds.height) return;
    const x = clampUnit((event.clientX - bounds.left) / bounds.width), y = clampUnit((event.clientY - bounds.top) / bounds.height);
    const dx = x - g.x, dy = y - g.y;
    let r = { ...g.rect };
    if (g.type === "draw") {
      if (!preview && Math.hypot(dx * bounds.width, dy * bounds.height) < 4) return;
      r = { top_left_x: Math.min(g.x, x), top_left_y: Math.min(g.y, y), bottom_right_x: Math.max(g.x, x), bottom_right_y: Math.max(g.y, y) };
    } else if (g.type === "move") {
      const w = r.bottom_right_x - r.top_left_x, h = r.bottom_right_y - r.top_left_y;
      r.top_left_x = clamp(r.top_left_x + dx, 0, 1 - w); r.top_left_y = clamp(r.top_left_y + dy, 0, 1 - h);
      r.bottom_right_x = r.top_left_x + w; r.bottom_right_y = r.top_left_y + h;
    } else {
      if (g.type.includes("w")) r.top_left_x = clamp(r.top_left_x + dx, 0, r.bottom_right_x - .02);
      if (g.type.includes("e")) r.bottom_right_x = clamp(r.bottom_right_x + dx, r.top_left_x + .02, 1);
      if (g.type.includes("n")) r.top_left_y = clamp(r.top_left_y + dy, 0, r.bottom_right_y - .02);
      if (g.type.includes("s")) r.bottom_right_y = clamp(r.bottom_right_y + dy, r.top_left_y + .02, 1);
    }
    setPreview(g.type === "draw" ? [...g.locations, r] : g.locations.map((v, i) => i === g.index ? r : v));
  }
  function finish(event: PointerEvent<HTMLDivElement>, cancel = false) {
    if (!gesture.current || gesture.current.id !== event.pointerId) return;
    gesture.current = null;
    if (!cancel && preview) {
      commit(preview.filter(r => r.bottom_right_x - r.top_left_x >= .02 && r.bottom_right_y - r.top_left_y >= .02));
    }
    setPreview(null);
  }
  async function submit() {
    if (submitting.current || !provider || !media.width || (region && !locations.length)) return;
    submitting.current = true; setBusy(true); setError(null);
    try {
      try { localStorage.setItem("canvas-subtitle-provider", provider.provider.id); } catch { /* Optional preference. */ }
      await session.onSubmit(provider.provider.id, locations);
      if (mounted.current) session.onClose();
    } catch (failure) { if (mounted.current) setError(failure); }
    finally { submitting.current = false; if (mounted.current) setBusy(false); }
  }
  const shown = preview ?? locations;
  return <div ref={stage} className="canvas-subtitle-erase nodrag nopan nowheel" role="group" aria-label={title}
    style={{ "--subtitle-control-scale": 1 / zoom } as CSSProperties}
    onPointerDown={e => e.stopPropagation()} onClick={e => e.stopPropagation()} onDoubleClick={e => e.stopPropagation()}>
    <div ref={surface} className={`canvas-subtitle-erase__surface${region && active ? " is-selecting" : ""}`}
      style={{ "--subtitle-ratio": media.width && media.height ? media.width / media.height : 16 / 9 } as CSSProperties}
      onPointerDown={e => start(e)} onPointerMove={move} onPointerUp={e => finish(e)}
      onPointerCancel={e => finish(e, true)} onLostPointerCapture={e => finish(e, true)}>
      {src ? <video ref={player} className="canvas-subtitle-erase__player" src={src} preload="auto" playsInline
        onLoadedMetadata={e => {
          const v = e.currentTarget;
          v.currentTime = Math.min(Number(v.dataset["initialTime"] ?? 0), Math.max(0, v.duration - .05));
          setMedia({ width: v.videoWidth, height: v.videoHeight, time: v.currentTime, duration: v.duration, playing: false });
        }} onTimeUpdate={e => { const time = e.currentTarget.currentTime; setMedia(m => ({ ...m, time })); }}
        onPlay={() => setMedia(m => ({ ...m, playing: true }))} onPause={() => setMedia(m => ({ ...m, playing: false }))}
        onError={() => setError(new Error("无法读取视频，请重新选择素材。"))} /> : null}
      {region && active ? shown.map((r, index) => <div key={index} tabIndex={0} role="group"
        aria-label={`字幕区域 ${index + 1}，方向键移动，Shift 加方向键调整，Delete 删除`}
        className={`canvas-subtitle-erase__rect${selected === index ? " is-selected" : ""}`}
        style={{ left: r.top_left_x * 100 + "%", top: r.top_left_y * 100 + "%",
          width: (r.bottom_right_x - r.top_left_x) * 100 + "%", height: (r.bottom_right_y - r.top_left_y) * 100 + "%" }}
        onFocus={() => setSelected(index)} onPointerDown={e => start(e, index, "move")}
        onContextMenu={e => { e.preventDefault(); e.stopPropagation(); setSelected(index); setContextIndex(index); }}
        onKeyDown={e => {
          if (busy || e.nativeEvent.isComposing || e.keyCode === 229) return;
          if (e.key === "Delete" || e.key === "Backspace") { e.preventDefault(); e.stopPropagation(); remove(index); return; }
          const dx = Number(e.key === "ArrowRight") - Number(e.key === "ArrowLeft"), dy = Number(e.key === "ArrowDown") - Number(e.key === "ArrowUp");
          if (!dx && !dy) return;
          e.preventDefault(); e.stopPropagation();
          const next = { ...r };
          if (e.shiftKey) {
            next.bottom_right_x = clamp(r.bottom_right_x + dx * .01, r.top_left_x + .02, 1);
            next.bottom_right_y = clamp(r.bottom_right_y + dy * .01, r.top_left_y + .02, 1);
          } else {
            const x = clamp(dx * .01, -r.top_left_x, 1 - r.bottom_right_x), y = clamp(dy * .01, -r.top_left_y, 1 - r.bottom_right_y);
            next.top_left_x += x; next.bottom_right_x += x; next.top_left_y += y; next.bottom_right_y += y;
          }
          commit(locations.map((v, i) => i === index ? next : v));
        }}>
        {selected === index ? HANDLES.map(h => <span key={h} className="canvas-subtitle-erase__handle" data-handle={h}
          onPointerDown={e => start(e, index, h)} />) : null}
        {contextIndex === index ? <button type="button" className="canvas-subtitle-erase__delete" onPointerDown={e => e.stopPropagation()}
          onClick={e => { e.stopPropagation(); remove(index); }}>删除</button> : null}
      </div>) : null}
    </div>
    {media.width ? <div className="canvas-subtitle-erase__playback" style={{ zoom: 1 / zoom }}>
      <button type="button" aria-label={media.playing ? "暂停视频" : "播放视频"} onClick={() => {
        const v = player.current; if (!v) return;
        if (v.paused) void v.play().catch(setError); else v.pause();
      }}><LibTVMediaIcon name={media.playing ? "icon-pause-filled-small" : "icon-play-filled-small"} size={14} /></button>
      <input type="range" aria-label="去字幕视频播放位置" min={0} max={media.duration} step="any" value={media.time}
        onChange={e => { if (player.current) player.current.currentTime = e.currentTarget.valueAsNumber; }} />
      <span>{media.time.toFixed(1)} / {media.duration.toFixed(1)}s</span>
    </div> : <span className="canvas-subtitle-erase__loading" role="status">正在读取视频…</span>}
    {createPortal(<div ref={toolbar.ref} className="canvas-subtitle-toolbar nodrag nopan nowheel"
      onPointerDown={e => e.stopPropagation()} onMouseDown={e => e.stopPropagation()} onClick={e => e.stopPropagation()}
      onKeyDown={e => {
        if (!e.nativeEvent.isComposing && e.keyCode !== 229 && (e.ctrlKey || e.metaKey) && e.key.toLowerCase() === "z") {
          e.preventDefault(); e.stopPropagation(); travel(history.index + (e.shiftKey ? 1 : -1));
        }
      }}>
      <div className="canvas-subtitle-toolbar__row" role="toolbar" aria-label={title + "工具条"}>
        <button type="button" aria-label="关闭去字幕生成器" data-tooltip="关闭" disabled={busy} onClick={session.onClose}><LibTVMediaIcon name="close-n" size={14} /></button>
        <i /><span className="canvas-subtitle-toolbar__title"><span>{title}</span>
          {region ? <span tabIndex={0} className="canvas-subtitle-toolbar__help" data-tooltip="在视频上框选字幕区域；拖动或调整选框；可添加多个选框，右键或按 Delete 删除。" aria-label="框选去字幕使用说明"><LibTVMediaIcon name="help" size={14} /></span> : null}
        </span>
        {region ? <>
          <i />
          <div className="canvas-subtitle-toolbar__regions">
          <button type="button" aria-label="选择区域" data-tooltip="选择区域" aria-pressed={active} disabled={busy} onClick={event => {
            if (event.detail === 0 && !locations.length) {
              commit([{ top_left_x: .1, top_left_y: .8, bottom_right_x: .9, bottom_right_y: .95 }]);
              setActive(true); setSelected(0);
            } else setActive(v => !v);
          }}><LibTVMediaIcon name="image-region-rectangle" size={16} /></button>
          <button type="button" aria-label="撤销选区" data-tooltip="撤销" disabled={busy || history.index === 0} onClick={() => travel(history.index - 1)}><LibTVMediaIcon name="undo" size={16} /></button>
          <button type="button" aria-label="重做选区" data-tooltip="重做" disabled={busy || history.index >= history.entries.length - 1} onClick={() => travel(history.index + 1)}><LibTVMediaIcon name="redo" size={16} /></button>
          <button type="button" aria-label="重置选区" data-tooltip="重置" disabled={busy || !locations.length} onClick={() => { commit([]); setSelected(null); }}><svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.5" aria-hidden="true"><path d="M3 11a9 9 0 1 1 2.5 7M3 4v7h7" /></svg></button>
          </div>
        </> : null}
        {providers.length > 1 ? <CanvasSelect ariaLabel="去字幕服务" value={provider?.provider.id ?? ""} disabled={busy}
          options={providers.map(p => ({ value: p.provider.id, label: p.provider.displayName }))} onChange={setProviderId} /> : null}
        <span className="canvas-subtitle-toolbar__power" data-tooltip="按服务商实际用量计费"><LibTVMediaIcon name="icon-lightning-filled" size={14} /><span>—</span></span>
        <button type="button" className="canvas-subtitle-toolbar__submit" aria-label="生成去字幕视频"
          data-tooltip={!provider ? "请先配置火山 AI MediaKit" : region && !locations.length ? "请先框选字幕区域" : "生成"}
          disabled={busy || !provider || !media.width || (region && !locations.length)} onClick={() => void submit()}>
          <LibTVMediaIcon name={busy ? "icon-loading" : "up-arrow"} size={14} className={busy ? "spin-icon" : ""} />
        </button>
      </div>
      {!provider ? <div className="canvas-subtitle-toolbar__notice">需要火山 AI MediaKit 连接<button type="button" onClick={session.onSettings}>配置服务</button></div> : null}
      {error ? <ErrorAlert error={error} /> : null}
      {busy ? <span className="sr-only" role="status">正在提交去字幕任务</span> : null}
    </div>, document.body)}
  </div>;
}
