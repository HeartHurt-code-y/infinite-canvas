import { createContext, useContext, useEffect, useRef, useState, type KeyboardEvent, type PointerEvent, type ReactNode } from "react";
import { createPortal } from "react-dom";
import { ErrorAlert } from "../../components/ErrorAlert";
import { useEscapeHandler } from "../../components/escapeArbiter";
import type { MediaReferenceTarget } from "../../lib/backend";
import { prepareCanvasMediaSource } from "../../lib/videoLocalEdit";
import { videoPreparationClient, type VideoPreparationProbe } from "../../lib/videoPreparation";
import { CONTINUATION_MAX_SECONDS, CONTINUATION_MIN_SECONDS, CONTINUATION_PLACEHOLDER, continuationRangeLabel, continuationRangeValid,
  type ContinuationRange, type VideoContinuationDraft } from "../../lib/videoContinuation";
import { useFloatingLayerAnchor } from "../create/useFloatingLayerAnchor";
import { captureOpeningFilmstrip } from "./canvasVideoFrames";
import { canvasRetakeSourceDuration } from "./CanvasVideoRetake";
import { LibTVMediaIcon } from "./LibTVMediaIcon";
import "./CanvasVideoContinuation.css";

export interface VideoContinuationSession {
  readonly key: string;
  readonly target: MediaReferenceTarget;
  readonly close: () => void;
  readonly confirm: (range: ContinuationRange, probe: VideoPreparationProbe) => void;
}

export const CanvasVideoContinuationContext = createContext<{
  readonly session: VideoContinuationSession | null;
  readonly open: (key: string) => void;
  readonly clear: (key: string) => void;
} | null>(null);

export function useVideoContinuationActive(key: string) {
  return useContext(CanvasVideoContinuationContext)?.session?.key === key;
}

export function CanvasVideoContinuationMenuItem({ nodeKey }: { readonly nodeKey: string }) {
  const context = useContext(CanvasVideoContinuationContext);
  if (!context) return null;
  const duration = canvasRetakeSourceDuration(nodeKey);
  const tooShort = duration != null && duration < CONTINUATION_MIN_SECONDS;
  return <button type="button" disabled={tooShort} data-tooltip={tooShort ? "源视频至少需要 4 秒" : undefined}
    onClick={() => context.open(nodeKey)}><LibTVMediaIcon name="icon-video-gen" size={16} />智能续写</button>;
}

export function CanvasVideoContinuationPrefix({ nodeKey, draft, thumbnail }: {
  readonly nodeKey: string; readonly draft: VideoContinuationDraft; readonly thumbnail?: ReactNode;
}) {
  const context = useContext(CanvasVideoContinuationContext);
  const label = Array.from(draft.sourceName);
  const name = label.length > 12 ? label.slice(0, 12).join("") + "..." : draft.sourceName;
  return <span className="canvas-video-continuation-leading">
    <span className="canvas-video-continuation-prefix">
      <span className="canvas-video-continuation-prefix__image">
        {thumbnail ?? <LibTVMediaIcon name="icon-play-filled-small" size={12} />}
        <button type="button" aria-label="退出续写模式" data-tooltip="退出续写模式"
          onClick={() => context?.clear(nodeKey)}><LibTVMediaIcon name="library-q4-close" size={12} /></button>
      </span>
      <span>对 {name} 的 {continuationRangeLabel(draft)} 片段进行续写：</span>
    </span>
    <span className="canvas-video-continuation-placeholder" aria-hidden="true">{CONTINUATION_PLACEHOLDER}</span>
  </span>;
}

export function CanvasVideoContinuation({ nodeKey }: { readonly nodeKey: string }) {
  const session = useContext(CanvasVideoContinuationContext)?.session;
  return session?.key === nodeKey ? <ContinuationTimeline session={session} /> : null;
}

type Handle = "start" | "end" | "selection";
const clamp = (value: number, low: number, high: number) => Math.max(low, Math.min(high, value));

function ContinuationTimeline({ session }: { readonly session: VideoContinuationSession }) {
  const anchor = useRef<HTMLElement>(null);
  const track = useRef<HTMLDivElement>(null);
  const closeButton = useRef<HTMLButtonElement>(null);
  const gesture = useRef<{ readonly handle: Handle; readonly pointer: number; readonly at: number; readonly range: ContinuationRange } | null>(null);
  const [probe, setProbe] = useState<VideoPreparationProbe | null>(null);
  const [thumbnails, setThumbnails] = useState<readonly string[]>([]);
  const [range, setRange] = useState<ContinuationRange>({ startSeconds: 0, endSeconds: 0 });
  const [error, setError] = useState<unknown>(null);
  const [notice, setNotice] = useState("");
  const duration = probe?.durationSeconds ?? 0;
  const { ref: toolbar } = useFloatingLayerAnchor<HTMLDivElement>({ open: true, anchorRef: anchor, align: "center",
    preferAbove: false, followAnchor: true, leftOffset: 0, gap: 8, minWidth: 660, maxWidth: 660 });

  const player = () => anchor.current?.querySelector<HTMLVideoElement>("video");
  const seek = (seconds: number) => {
    const video = player();
    if (video && video.readyState > 0) { video.pause(); video.currentTime = clamp(seconds, 0, video.duration); }
  };

  useEscapeHandler({ canHandle: () => true, handle: session.close });
  useEffect(() => {
    closeButton.current?.focus({ preventScroll: true });
    anchor.current?.querySelector("video")?.pause();
    const abort = new AbortController();
    void (async () => {
      const info = await videoPreparationClient.probe(session.target);
      abort.signal.throwIfAborted();
      if (info.durationSeconds < CONTINUATION_MIN_SECONDS) throw new Error("所选视频最短不小于 4 秒。");
      setProbe(info);
      setRange({ startSeconds: 0, endSeconds: Math.min(info.durationSeconds, CONTINUATION_MAX_SECONDS) });
      const source = await prepareCanvasMediaSource(session.target);
      try {
        abort.signal.throwIfAborted();
        const frames = await captureOpeningFilmstrip(source.src, abort.signal, 12);
        if (!abort.signal.aborted) setThumbnails(frames);
      } finally { void source.release().catch(() => {}); }
    })().catch(failure => { if (!abort.signal.aborted) setError(failure); });
    return () => abort.abort();
  }, [session]);

  const at = (x: number) => {
    const box = track.current?.getBoundingClientRect();
    return box?.width ? duration * clamp((x - box.left) / box.width, 0, 1) : 0;
  };
  const update = (handle: Handle, initial: ContinuationRange, time: number) => {
    const span = initial.endSeconds - initial.startSeconds;
    let next: ContinuationRange;
    if (handle === "selection") {
      const startSeconds = clamp(time, 0, Math.max(0, duration - span));
      next = { startSeconds, endSeconds: Math.min(duration, startSeconds + span) };
    } else {
      const low = handle === "start" ? Math.max(0, initial.endSeconds - CONTINUATION_MAX_SECONDS) : initial.startSeconds + CONTINUATION_MIN_SECONDS;
      const high = handle === "start" ? initial.endSeconds - CONTINUATION_MIN_SECONDS : Math.min(duration, initial.startSeconds + CONTINUATION_MAX_SECONDS);
      const value = clamp(time, low, high);
      next = handle === "start" ? { ...initial, startSeconds: value } : { ...initial, endSeconds: value };
      const limit = handle === "start" ? (time > high ? "min" : time < low && low > 0 ? "max" : "")
        : time < low ? "min" : time > high && high < duration ? "max" : "";
      setNotice(limit === "min" ? "所选视频最短不小于 4 秒" : limit === "max" ? "所选视频最长不大于 30 秒" : "");
    }
    setRange(next);
    seek(handle === "end" ? next.endSeconds : next.startSeconds);
  };
  const startDrag = (handle: Handle, event: PointerEvent<HTMLElement>) => {
    if (!probe || event.button !== 0) return;
    event.stopPropagation();
    event.currentTarget.setPointerCapture(event.pointerId);
    gesture.current = { handle, pointer: event.pointerId, at: at(event.clientX), range };
  };
  const stopDrag = () => { gesture.current = null; setNotice(""); };
  const handleKey = (handle: "start" | "end", event: KeyboardEvent<HTMLButtonElement>) => {
    if (!probe || event.nativeEvent.isComposing || event.keyCode === 229) return;
    const value = handle === "start" ? range.startSeconds : range.endSeconds;
    const step = event.shiftKey ? 1 : .1;
    const next = event.key === "Home" ? 0 : event.key === "End" ? duration
      : event.key === "ArrowLeft" || event.key === "ArrowDown" ? value - step
      : event.key === "ArrowRight" || event.key === "ArrowUp" ? value + step : undefined;
    if (next == null) return;
    event.preventDefault(); event.stopPropagation(); update(handle, range, next);
  };
  const start = duration ? range.startSeconds / duration * 100 : 0;
  const end = duration ? range.endSeconds / duration * 100 : 100;
  const ready = probe != null && continuationRangeValid(range, duration);
  return <>
    <span ref={element => { anchor.current = element?.parentElement ?? null; }} hidden />
    {createPortal(<div ref={toolbar} className="canvas-video-continuation nodrag nopan" role="group" aria-label="智能续写选段"
      onPointerDown={event => event.stopPropagation()} onMouseDown={event => event.stopPropagation()}
      onClick={event => event.stopPropagation()} onDoubleClick={event => event.stopPropagation()}>
      <div className="canvas-video-continuation__bar">
        <button ref={closeButton} type="button" className="canvas-video-continuation__cancel" aria-label="取消"
          data-tooltip="取消" onClick={session.close}><LibTVMediaIcon name="library-q4-close" size={18} /></button>
        <div ref={track} className="canvas-video-continuation__track" onPointerDown={event => {
          if (event.target === event.currentTarget && ready) seek(at(event.clientX));
        }} onPointerMove={event => {
          const drag = gesture.current;
          if (drag?.pointer !== event.pointerId) return;
          const delta = at(event.clientX) - drag.at;
          update(drag.handle, drag.range, (drag.handle === "end" ? drag.range.endSeconds : drag.range.startSeconds) + delta);
        }} onLostPointerCapture={stopDrag} onPointerUp={stopDrag} onPointerCancel={stopDrag}>
          <div className="canvas-video-continuation__frames" aria-hidden="true">
            {thumbnails.map((src, index) => <img key={index} src={src} alt="" draggable={false} />)}
          </div>
          {ready ? <div className="canvas-video-continuation__range" style={{ left: `${start}%`, right: `${100 - end}%` }}
            onPointerDown={event => startDrag("selection", event)}>
            <span className="canvas-video-continuation__duration">{(range.endSeconds - range.startSeconds).toFixed(2)} 秒</span>
            {(["start", "end"] as const).map(handle => <button key={handle} type="button" role="slider"
              aria-label={handle === "start" ? "续写片段起点" : "续写片段终点"}
              aria-valuemin={handle === "start" ? Math.max(0, range.endSeconds - CONTINUATION_MAX_SECONDS) : range.startSeconds + CONTINUATION_MIN_SECONDS}
              aria-valuemax={handle === "start" ? range.endSeconds - CONTINUATION_MIN_SECONDS : Math.min(duration, range.startSeconds + CONTINUATION_MAX_SECONDS)}
              aria-valuenow={handle === "start" ? range.startSeconds : range.endSeconds}
              aria-valuetext={`${(handle === "start" ? range.startSeconds : range.endSeconds).toFixed(2)} 秒`}
              className={`canvas-video-continuation__handle is-${handle}`}
              onPointerDown={event => startDrag(handle, event)} onKeyDown={event => handleKey(handle, event)} />)}
          </div> : null}
          {!thumbnails.length && error == null ? <span className="canvas-video-continuation__loading" role="status">正在加载视频缩略图</span> : null}
        </div>
        <button type="button" className="canvas-video-continuation__confirm" disabled={!ready}
          onClick={() => { if (ready) try { session.confirm(range, probe); } catch (failure) { setError(failure); } }}>确认续写</button>
      </div>
      {notice ? <span className="canvas-video-continuation__notice" role="status">{notice}</span> : null}
      {error != null ? <ErrorAlert error={error} hint={ready ? "可以继续按时间范围选段。" : "请更换可播放且不少于 4 秒的视频。"} /> : null}
    </div>, document.body)}
  </>;
}
