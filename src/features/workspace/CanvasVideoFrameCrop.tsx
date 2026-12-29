import { createContext, useContext, useEffect, useRef, useState, type CSSProperties, type KeyboardEvent, type PointerEvent } from "react";
import { createPortal } from "react-dom";
import { useEscapeHandler } from "../../components/escapeArbiter";
import { ErrorAlert } from "../../components/ErrorAlert";
import type { MediaReferenceTarget } from "../../lib/backend";
import { prepareCanvasMediaSource } from "../../lib/videoLocalEdit";
import { isVideoPreparationActive, videoPreparationClient, type VideoPreparationCrop, type VideoPreparationJob,
  type VideoPreparationOutput, type VideoPreparationProbe } from "../../lib/videoPreparation";
import { useFloatingLayerAnchor } from "../create/useFloatingLayerAnchor";
import { LibTVMediaIcon } from "./LibTVMediaIcon";
import "./CanvasVideoFrameCrop.css";

export interface VideoFrameCropSession {
  readonly key: string;
  readonly name: string;
  readonly target: MediaReferenceTarget;
  readonly isSourceCurrent: () => boolean;
  readonly onFrameResize: (width: number, height: number) => void;
  readonly onClose: () => void;
  readonly onResult: (output: VideoPreparationOutput, job: VideoPreparationJob) => void;
}

export const CanvasVideoFrameCropContext = createContext<{
  readonly session: VideoFrameCropSession | null;
  readonly open: (key: string) => void;
} | null>(null);

export function useVideoFrameCropActive(nodeKey: string) {
  return useContext(CanvasVideoFrameCropContext)?.session?.key === nodeKey;
}

export function CanvasVideoFrameCropMenuItem({ nodeKey }: { readonly nodeKey: string }) {
  const context = useContext(CanvasVideoFrameCropContext);
  if (!context) return null;
  return <button type="button" onClick={() => context.open(nodeKey)}>
    <LibTVMediaIcon name="cut" size={16} />画面裁切
  </button>;
}

type Handle = "nw" | "n" | "ne" | "e" | "se" | "s" | "sw" | "w";
type Gesture = Handle | "draw" | "move";
const HANDLE_NAMES: Record<Handle, string> = {
  nw: "左上角", n: "上边", ne: "右上角", e: "右边",
  se: "右下角", s: "下边", sw: "左下角", w: "左边",
};
const INITIAL_CROP = { x: .1, y: .1, width: .8, height: .8 };
const clamp = (value: number, min: number, max: number) => Math.min(max, Math.max(min, value));

// Match the crop filter's integer pixel selection and even encoded dimensions.
function cropOutputLength(length: number, offset: number, extent: number) {
  if (!length) return 0;
  const remaining = length - clamp(Math.round(length * offset), 0, length - 1);
  const pixels = Math.min(remaining, Math.max(16, Math.round(length * extent)));
  return 2 * Math.floor(Math.max(16, pixels) / 2);
}

function updateRect(rect: VideoPreparationCrop, mode: Gesture, dx: number, dy: number, minX: number, minY: number) {
  const { x, y, width, height } = rect;
  const right = x + width;
  const bottom = y + height;
  if (mode === "draw") {
    const w = Math.max(minX, Math.abs(dx));
    const h = Math.max(minY, Math.abs(dy));
    return { x: clamp(x + Math.min(0, dx), 0, 1 - w), y: clamp(y + Math.min(0, dy), 0, 1 - h), width: w, height: h };
  }
  if (mode === "move") return { ...rect, x: clamp(x + dx, 0, 1 - width), y: clamp(y + dy, 0, 1 - height) };
  const west = mode.includes("w");
  const east = mode.includes("e");
  const north = mode.includes("n");
  const south = mode.includes("s");
  if ((west || east) && (north || south)) {
    const maxWidth = west ? right : 1 - x;
    const maxHeight = north ? bottom : 1 - y;
    const upper = Math.min(maxWidth / width, maxHeight / height);
    const lower = Math.min(upper, Math.max(minX / width, minY / height));
    const scale = clamp(1 + (west ? -dx : dx) / width, lower, upper);
    return { x: west ? right - width * scale : x, y: north ? bottom - height * scale : y, width: width * scale, height: height * scale };
  }
  const nextX = west ? clamp(x + dx, 0, Math.max(0, right - minX)) : x;
  const nextY = north ? clamp(y + dy, 0, Math.max(0, bottom - minY)) : y;
  return {
    x: nextX, y: nextY,
    width: (east ? clamp(right + dx, Math.min(1, x + minX), 1) : right) - nextX,
    height: (south ? clamp(bottom + dy, Math.min(1, y + minY), 1) : bottom) - nextY,
  };
}

export function CanvasVideoFrameCrop({ nodeKey }: { readonly nodeKey: string }) {
  const session = useContext(CanvasVideoFrameCropContext)?.session;
  return session?.key === nodeKey ? <VideoFrameCrop session={session} /> : null;
}

function VideoFrameCrop({ session }: { readonly session: VideoFrameCropSession }) {
  const stage = useRef<HTMLDivElement>(null);
  const surface = useRef<HTMLDivElement>(null);
  const selection = useRef<HTMLDivElement>(null);
  const lifetime = useRef<AbortController | null>(null);
  const submitting = useRef(false);
  const gesture = useRef<{ id: number; x: number; y: number; rect: VideoPreparationCrop; mode: Gesture } | null>(null);
  const [probe, setProbe] = useState<VideoPreparationProbe | null>(null);
  const [src, setSrc] = useState<string | null>(null);
  const [frameSize, setFrameSize] = useState<{ width: number; height: number } | null>(null);
  const [crop, setCrop] = useState<VideoPreparationCrop>(INITIAL_CROP);
  const [busy, setBusy] = useState(false);
  const [progress, setProgress] = useState<number | null>(null);
  const [error, setError] = useState<unknown>(null);
  const playhead = useRef(0);
  const { ref: toolbar } = useFloatingLayerAnchor<HTMLDivElement>({
    open: true, anchorRef: stage, align: "center", preferAbove: false,
    minWidth: 244, maxWidth: 244, gap: 16, followAnchor: true,
  });

  useEffect(() => {
    const element = stage.current;
    if (!element) return;
    let frame = 0;
    const observer = new ResizeObserver(([entry]) => {
      if (!entry) return;
      const { width, height } = entry.contentRect;
      cancelAnimationFrame(frame);
      if (width > 0 && height > 0) {
        frame = requestAnimationFrame(() => session.onFrameResize(width, height));
      }
    });
    observer.observe(element);
    return () => { observer.disconnect(); cancelAnimationFrame(frame); };
  }, [session]);

  useEffect(() => {
    const controller = new AbortController();
    lifetime.current = controller;
    setProbe(null);
    setSrc(null);
    setFrameSize(null);
    setCrop(INITIAL_CROP);
    setError(null);
    const original = stage.current?.parentElement?.querySelector("video:not(.canvas-video-frame-crop__player)");
    if (original instanceof HTMLVideoElement) {
      playhead.current = original.currentTime;
      original.pause();
    }
    let release: (() => Promise<void>) | undefined;
    void (async () => {
      try {
        const value = await videoPreparationClient.probe(session.target);
        controller.signal.throwIfAborted();
        const preview = await prepareCanvasMediaSource(session.target);
        if (controller.signal.aborted) {
          await preview.release();
          return;
        }
        release = preview.release;
        setProbe(value);
        setSrc(preview.src);
      } catch (failure) {
        if (!controller.signal.aborted) setError(failure);
      }
    })();
    return () => { controller.abort(); void release?.(); };
  }, [session.target]);

  useEscapeHandler({ canHandle: () => true, handle: () => { if (!submitting.current) session.onClose(); } });
  const sourceWidth = frameSize?.width ?? probe?.width ?? 0;
  const sourceHeight = frameSize?.height ?? probe?.height ?? 0;
  const valid = !!frameSize && !!probe && sourceWidth > 0 && sourceHeight > 0;
  const sizeLabel = valid
    ? `${cropOutputLength(sourceWidth, crop.x, crop.width)} x ${cropOutputLength(sourceHeight, crop.y, crop.height)}`
    : "—";
  const submitLabel = busy ? `生成中 ${Math.max(1, Math.round(progress ?? 0))}%` : "生成裁剪";

  useEffect(() => {
    if (valid) selection.current?.focus({ preventScroll: true });
  }, [valid]);

  function adjustWithKeyboard(event: KeyboardEvent<HTMLElement>, handle?: Handle) {
    if (event.nativeEvent.isComposing || event.keyCode === 229) return;
    const dx = Number(event.key === "ArrowRight") - Number(event.key === "ArrowLeft");
    const dy = Number(event.key === "ArrowDown") - Number(event.key === "ArrowUp");
    if (!dx && !dy) return;
    event.preventDefault();
    event.stopPropagation();
    const bounds = surface.current?.getBoundingClientRect();
    if (submitting.current || !bounds?.width || !bounds.height) return;
    const mode = handle ?? (event.shiftKey ? dx ? "e" : "s" : "move");
    setCrop(rect => updateRect(rect, mode, dx * .01, dy * .01,
      Math.min(1, Math.max(.03, 28 / bounds.width)), Math.min(1, Math.max(.03, 28 / bounds.height))));
  }

  function startGesture(event: PointerEvent<HTMLDivElement>) {
    if (submitting.current || !valid || event.button !== 0 || gesture.current) return;
    const rect = event.currentTarget.getBoundingClientRect();
    const x = clamp((event.clientX - rect.left) / rect.width, 0, 1);
    const y = clamp((event.clientY - rect.top) / rect.height, 0, 1);
    const mode = ((event.target as HTMLElement).closest<HTMLElement>("[data-crop-gesture]")?.dataset["cropGesture"] ?? "draw") as Gesture;
    gesture.current = { id: event.pointerId, x, y, mode, rect: mode === "draw" ? { x, y, width: 0, height: 0 } : crop };
    event.preventDefault();
    (mode === "draw" ? selection.current : (event.target as HTMLElement).closest<HTMLElement>("[data-crop-gesture]"))
      ?.focus({ preventScroll: true });
    event.currentTarget.setPointerCapture(event.pointerId);
  }

  async function applyCrop() {
    const signal = lifetime.current?.signal;
    if (!probe || !valid || !signal || submitting.current) return;
    submitting.current = true;
    setBusy(true);
    setError(null);
    let job: VideoPreparationJob | undefined;
    try {
      if (!session.isSourceCurrent()) throw new Error("来源视频已变化，请重新选择。");
      job = await videoPreparationClient.start({ source: session.target, sourceIdentity: probe.sourceIdentity,
        name: session.name, operation: "clip_video", startSeconds: 0, endSeconds: probe.durationSeconds,
        crop: { ...crop, pixelAligned: true } });
      while (isVideoPreparationActive(job)) {
        signal.throwIfAborted();
        setProgress(job.progress ?? null);
        await new Promise<void>(resolve => window.setTimeout(resolve, 700));
        signal.throwIfAborted();
        job = await videoPreparationClient.get(job.jobId);
      }
      signal.throwIfAborted();
      if (job.status !== "completed" || !job.output) throw new Error(job.error ?? "画面裁切未完成。");
      if (!session.isSourceCurrent()) throw new Error("来源视频已变化，裁切结果未加入画布。");
      session.onResult(job.output, job);
    } catch (failure) {
      if (signal.aborted) {
        if (job && isVideoPreparationActive(job)) void videoPreparationClient.cancel(job.jobId).catch(() => {});
      } else setError(failure);
    } finally {
      submitting.current = false;
      if (!signal.aborted) { setBusy(false); setProgress(null); }
    }
  }

  return <><div ref={stage} className="canvas-video-frame-crop nodrag nopan nowheel"
    role="group" aria-label="画面裁切"
    onPointerDown={event => event.stopPropagation()} onMouseDown={event => event.stopPropagation()}
    onClick={event => event.stopPropagation()} onDoubleClick={event => event.stopPropagation()}
    onContextMenu={event => { event.preventDefault(); event.stopPropagation(); }}>
    <div ref={surface} className="canvas-video-frame-crop__surface"
      style={{ "--crop-ratio": sourceWidth > 0 && sourceHeight > 0 ? sourceWidth / sourceHeight : 16 / 9 } as CSSProperties}
      onPointerDown={startGesture} onPointerMove={event => {
        const start = gesture.current;
        if (!start || event.pointerId !== start.id || submitting.current) return;
        const bounds = event.currentTarget.getBoundingClientRect();
        const x = clamp((event.clientX - bounds.left) / bounds.width, 0, 1);
        const y = clamp((event.clientY - bounds.top) / bounds.height, 0, 1);
        setCrop(updateRect(start.rect, start.mode, x - start.x, y - start.y,
          Math.min(1, Math.max(.03, 28 / bounds.width)), Math.min(1, Math.max(.03, 28 / bounds.height))));
      }} onLostPointerCapture={() => { gesture.current = null; }}>
      {src ? <video className="canvas-video-frame-crop__player" src={src} muted playsInline preload="auto"
        onLoadedData={event => {
          const element = event.currentTarget;
          element.currentTime = Math.min(playhead.current, Math.max(0, (probe?.durationSeconds ?? 0) - .05));
          setFrameSize({ width: element.videoWidth, height: element.videoHeight });
        }} onError={() => { setFrameSize(null); setError(new Error("无法读取视频预览。")); }} /> : null}
      {valid ? <div ref={selection} className="canvas-video-frame-crop__rect" data-crop-gesture="move" tabIndex={0}
        aria-label="裁切选区，方向键移动，Shift 加方向键调整尺寸"
        onKeyDown={event => { if (!event.defaultPrevented) adjustWithKeyboard(event); }}
        style={{ left: crop.x * 100 + "%", top: crop.y * 100 + "%", width: crop.width * 100 + "%", height: crop.height * 100 + "%" }}>
        <span aria-hidden="true" className="canvas-video-frame-crop__size">{sizeLabel}</span>
        {(Object.keys(HANDLE_NAMES) as Handle[]).map(handle => <button key={handle} type="button" data-crop-gesture={handle}
          aria-label={`调整裁切框${HANDLE_NAMES[handle]}`} className="canvas-video-frame-crop__handle" disabled={busy}
          onKeyDown={event => adjustWithKeyboard(event, handle)} />)}
      </div> : null}
    </div>
    {error ? <div className="canvas-video-frame-crop__status"><ErrorAlert error={error} /></div>
      : !valid ? <span role="status" className="canvas-video-frame-crop__status">正在读取视频…</span> : null}
  </div>
  {createPortal(<div ref={toolbar} role="toolbar" aria-label="画面裁切工具" aria-busy={busy}
    className="canvas-video-frame-crop__actions nodrag nopan nowheel"
    onPointerDown={event => event.stopPropagation()} onMouseDown={event => event.stopPropagation()}
    onClick={event => event.stopPropagation()} onDoubleClick={event => event.stopPropagation()}>
      <div className="canvas-video-frame-crop__summary">
        <button type="button" className="canvas-video-frame-crop__cancel" aria-label="退出裁剪"
          data-tooltip="退出裁剪" disabled={busy} onClick={session.onClose}>
          <LibTVMediaIcon name="close" size={14} />
        </button>
        <span aria-label="输出尺寸">{sizeLabel}</span>
      </div>
      {busy ? <span className="sr-only" role="status">{submitLabel}</span> : null}
      <button type="button" className="canvas-video-frame-crop__apply" aria-label={submitLabel} data-tooltip={submitLabel}
        disabled={busy || !valid} onClick={() => void applyCrop()}>
        <LibTVMediaIcon name={busy ? "icon-loading" : "up-arrow"} className={busy ? "spin-icon" : ""} size={12} />
      </button>
    </div>, document.body)}
  </>;
}
