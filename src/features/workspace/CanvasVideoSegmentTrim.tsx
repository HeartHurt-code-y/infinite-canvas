import { Check, Keyboard, Magnet, Repeat, X } from "lucide-react";
import { createContext, useContext, useEffect, useId, useLayoutEffect, useRef, useState, type KeyboardEvent, type PointerEvent } from "react";
import { createPortal } from "react-dom";
import { ErrorAlert } from "../../components/ErrorAlert";
import { isInsideFormField, useEscapeHandler } from "../../components/escapeArbiter";
import { placeFloatingLayer } from "../../components/floatingLayer";
import type { MediaReferenceTarget } from "../../lib/backend";
import { prepareCanvasMediaSource } from "../../lib/videoLocalEdit";
import { isVideoPreparationActive, videoPreparationClient, type VideoPreparationJob, type VideoPreparationOutput, type VideoPreparationProbe } from "../../lib/videoPreparation";
import { captureOpeningFilmstrip } from "./canvasVideoFrames";
import { LibTVMediaIcon } from "./LibTVMediaIcon";
import "./CanvasVideoSegmentTrim.css";

export interface VideoSegmentTrimSession {
  readonly key: string;
  readonly target: MediaReferenceTarget;
  readonly getNode: () => HTMLElement | null;
  readonly isSourceCurrent: () => boolean;
  readonly close: () => void;
  readonly deliver: (output: VideoPreparationOutput, job: VideoPreparationJob) => void;
}

export const CanvasVideoSegmentTrimContext = createContext<{
  readonly session: VideoSegmentTrimSession | null;
  readonly open: (key: string) => void;
} | null>(null);

export function useVideoSegmentTrimSession(nodeKey: string) {
  const session = useContext(CanvasVideoSegmentTrimContext)?.session;
  return session?.key === nodeKey ? session : null;
}

export function CanvasVideoSegmentTrimMenuItem({ nodeKey }: { readonly nodeKey: string }) {
  const context = useContext(CanvasVideoSegmentTrimContext);
  const [issue, setIssue] = useState<string | null>(null);
  useEffect(() => {
    const video = document.querySelector<HTMLVideoElement>(`.react-flow__node[data-id="${CSS.escape(nodeKey)}"] video`);
    if (!video) return;
    const update = () => setIssue(video.readyState > 0 && Number.isFinite(video.duration)
      ? sourceIssue({ durationSeconds: video.duration, width: video.videoWidth, height: video.videoHeight }) : null);
    update();
    video.addEventListener("loadedmetadata", update);
    return () => video.removeEventListener("loadedmetadata", update);
  }, [nodeKey]);
  if (!context) return null;
  return <button type="button" disabled={issue != null} data-tooltip={issue ?? undefined}
    aria-description={issue ?? undefined} onClick={() => context.open(nodeKey)}>
    <LibTVMediaIcon name="icon-scissors" size={16} />片段截取
  </button>;
}

type Range = { readonly start: number; readonly end: number };
type Grip = "start" | "end" | "selection";
type Drag = { readonly id: number; readonly grip: Grip; readonly time: number; readonly range: Range };
const EMPTY_RANGE: Range = { start: 0, end: 0 };
const OUTPUT_NAME = "剪辑";
const clamp = (value: number, min: number, max: number) => Math.max(min, Math.min(max, value));

function sourceIssue(probe: Pick<VideoPreparationProbe, "durationSeconds" | "width" | "height">) {
  if (probe.durationSeconds > 600) return "片段截取仅支持时长不超过 10 分钟的视频";
  if (Math.min(probe.width, probe.height) > 1080) return "片段截取仅支持短边不超过 1080px 的视频";
  return null;
}

function waitForNextRead(signal: AbortSignal) {
  signal.throwIfAborted();
  return new Promise<void>((resolve, reject) => {
    const abort = () => { window.clearTimeout(timer); reject(signal.reason); };
    const timer = window.setTimeout(() => { signal.removeEventListener("abort", abort); resolve(); }, 600);
    signal.addEventListener("abort", abort, { once: true });
  });
}

export function CanvasVideoSegmentTrim({ session }: { readonly session: VideoSegmentTrimSession }) {
  const layer = useRef<HTMLDivElement>(null);
  const track = useRef<HTMLDivElement>(null);
  const playhead = useRef<HTMLSpanElement>(null);
  const shortcutTrigger = useRef<HTMLButtonElement>(null);
  const shortcutClose = useRef<HTMLButtonElement>(null);
  const lifetime = useRef<AbortController | null>(null);
  const drag = useRef<Drag | null>(null);
  const selection = useRef<Range>(EMPTY_RANGE);
  const job = useRef<VideoPreparationJob | null>(null);
  const cancelling = useRef<string | null>(null);
  const exporting = useRef(false);
  const loopSelection = useRef(true);
  const [range, setRange] = useState<Range>(EMPTY_RANGE);
  const [player, setPlayer] = useState<HTMLVideoElement | null>(null);
  const [probe, setProbe] = useState<VideoPreparationProbe | null>(null);
  const [frames, setFrames] = useState<readonly string[] | null>(null);
  const [snap, setSnap] = useState(false);
  const [loop, setLoop] = useState(true);
  const [precise, setPrecise] = useState(false);
  const [showShortcuts, setShowShortcuts] = useState(false);
  const [progress, setProgress] = useState<number | null>(null);
  const [checking, setChecking] = useState(false);
  const [error, setError] = useState<unknown>(null);
  const errorId = useId();
  const shortcutId = useId();
  const duration = probe?.durationSeconds ?? 0;
  const minimum = Math.min(1, duration);
  const canAdjust = !!probe && progress == null && !checking;

  function cancelJob() {
    const active = job.current;
    if (active && isVideoPreparationActive(active) && cancelling.current !== active.jobId) {
      cancelling.current = active.jobId;
      void videoPreparationClient.cancel(active.jobId).catch(() => {});
    }
  }

  useEffect(() => {
    const controller = new AbortController();
    lifetime.current = controller;
    const { signal } = controller;
    void (async () => {
      const info = await videoPreparationClient.probe(session.target);
      signal.throwIfAborted();
      if (!session.isSourceCurrent()) throw new Error("来源视频已变化，请重新选择。");
      const issue = sourceIssue(info);
      if (issue) throw new Error(issue);
      const initial = { start: 0, end: Math.min(info.durationSeconds, Math.max(1, info.durationSeconds / 3)) };
      selection.current = initial;
      setRange(initial);
      setProbe(info);
      const preview = await prepareCanvasMediaSource(session.target);
      try {
        signal.throwIfAborted();
        const thumbnails = await captureOpeningFilmstrip(preview.src, signal, 12);
        if (!signal.aborted) setFrames(thumbnails);
      } finally { void preview.release(); }
    })().catch(failure => {
      if (!signal.aborted) { setFrames([]); setError(failure); }
    });
    return () => { controller.abort(); cancelJob(); };
  }, [session]);

  useLayoutEffect(() => {
    const bar = layer.current;
    if (!bar) return;
    const observer = new ResizeObserver(() => place());
    let observedAnchor: HTMLElement | null = null;
    let observedPlayer: HTMLVideoElement | null = null;
    let focused = false;
    const place = () => {
      const node = session.getNode();
      const anchor = node?.querySelector<HTMLElement>(".canvas-node-preview__media, .canvas-asset-node__visual") ?? null;
      const video = node?.querySelector("video") ?? null;
      if (video !== observedPlayer) { observedPlayer = video; setPlayer(video); }
      if (anchor !== observedAnchor) {
        if (observedAnchor) observer.unobserve(observedAnchor);
        if (anchor) observer.observe(anchor);
        observedAnchor = anchor;
      }
      if (!anchor) { bar.style.visibility = "hidden"; return; }
      const bounds = anchor.getBoundingClientRect();
      const visible = anchor.isConnected && !anchor.closest("[inert]") && bounds.width > 0 && bounds.height > 0 &&
        bounds.bottom > 0 && bounds.top < window.innerHeight && bounds.right > 0 && bounds.left < document.documentElement.clientWidth;
      bar.style.visibility = visible ? "visible" : "hidden";
      if (!visible) return;
      const compact = window.matchMedia("(max-width: 760px)").matches;
      const box = placeFloatingLayer(anchor, { minWidth: bounds.width + (compact ? 230 : 337),
        leftOffset: compact ? 17.5 : 23.5, align: "center", gap: 8, preferAbove: false,
        maxHeight: window.innerHeight, measuredHeight: bar.getBoundingClientRect().height });
      bar.style.width = `${box.width}px`;
      bar.style.transform = `translate3d(${box.left}px, ${box.top}px, 0)`;
      if (!focused) { focused = true; track.current?.focus({ preventScroll: true }); }
    };
    place();
    observer.observe(bar);
    const timer = window.setInterval(place, 150);
    window.addEventListener("resize", place);
    return () => { observer.disconnect(); window.clearInterval(timer); window.removeEventListener("resize", place); };
  }, [session]);

  useEffect(() => {
    const video = player;
    if (!video || !duration) return;
    let frame = 0;
    const update = () => {
      const current = video.currentTime;
      const { start, end } = selection.current;
      if (!video.paused && loopSelection.current && current >= end && !video.seeking) video.currentTime = start;
      if (playhead.current) playhead.current.style.transform = `translateX(${clamp(video.currentTime / duration, 0, 1) * 100}%)`;
    };
    const tick = () => { update(); if (!video.paused) frame = requestAnimationFrame(tick); };
    const play = () => { cancelAnimationFrame(frame); tick(); };
    const ended = () => {
      if (!loopSelection.current || exporting.current) return;
      video.currentTime = selection.current.start;
      void video.play().catch(() => {});
    };
    const preview = () => {
      video.currentTime = selection.current.start;
      if (!window.matchMedia("(prefers-reduced-motion: reduce)").matches) void video.play().catch(() => {});
    };
    const events = ["timeupdate", "seeked", "pause"] as const;
    for (const event of events) video.addEventListener(event, update);
    video.addEventListener("play", play);
    video.addEventListener("ended", ended);
    if (video.readyState > 0) preview();
    else video.addEventListener("loadedmetadata", preview, { once: true });
    return () => {
      cancelAnimationFrame(frame);
      for (const event of events) video.removeEventListener(event, update);
      video.removeEventListener("play", play);
      video.removeEventListener("ended", ended);
      video.removeEventListener("loadedmetadata", preview);
      video.pause();
    };
  }, [player, duration]);

  const seek = (time: number) => {
    if (player && Number.isFinite(player.duration)) player.currentTime = clamp(time, 0, player.duration);
  };
  const commit = (next: Range, previewStart = false) => {
    selection.current = next;
    setRange(next);
    if (previewStart) seek(next.start);
  };
  const at = (x: number) => {
    const box = track.current?.getBoundingClientRect();
    return box?.width ? clamp((x - box.left) / box.width, 0, 1) * duration : 0;
  };
  const adjust = (edge: "start" | "end", time: number, current = selection.current) => {
    if (edge === "start") commit({ ...current, start: clamp(time, 0, Math.max(0, current.end - minimum)) }, true);
    else commit({ ...current, end: clamp(time, Math.min(duration, current.start + minimum), duration) });
  };
  const shiftRange = (start: number, span: number) => {
    const clamped = clamp(start, 0, Math.max(0, duration - span));
    commit({ start: clamped, end: Math.min(duration, clamped + span) }, true);
  };

  const startDrag = (event: PointerEvent<HTMLDivElement>) => {
    if (!canAdjust || event.button !== 0 || drag.current) return;
    const hit = event.target instanceof Element ? event.target.closest<HTMLElement>("[data-trim-grip]") : null;
    const time = at(event.clientX);
    if (!hit) { event.currentTarget.focus({ preventScroll: true }); seek(time); return; }
    event.preventDefault();
    event.currentTarget.focus({ preventScroll: true });
    event.currentTarget.setPointerCapture(event.pointerId);
    drag.current = { id: event.pointerId, grip: hit.dataset["trimGrip"] as Grip, time, range: selection.current };
  };
  const moveDrag = (event: PointerEvent<HTMLDivElement>) => {
    const gesture = drag.current;
    if (!canAdjust || !gesture || gesture.id !== event.pointerId) return;
    const time = at(event.clientX);
    if (gesture.grip === "selection") {
      shiftRange(gesture.range.start + time - gesture.time, gesture.range.end - gesture.range.start);
    } else {
      // The original's snap button attracts to half-second ticks within 100 ms.
      const tick = Math.round(time * 2) / 2;
      adjust(gesture.grip, snap && Math.abs(time - tick) <= .1 ? tick : time, gesture.range);
    }
  };
  const stopDrag = (event: PointerEvent<HTMLDivElement>) => {
    if (drag.current?.id === event.pointerId) drag.current = null;
  };
  const gripKey = (edge: "start" | "end", event: KeyboardEvent<HTMLButtonElement>) => {
    if (!canAdjust || event.nativeEvent.isComposing || event.keyCode === 229) return;
    const step = event.ctrlKey || event.metaKey ? 1 : .1;
    const current = selection.current[edge];
    const next = event.key === "Home" ? 0 : event.key === "End" ? duration
      : event.key === "ArrowLeft" ? current - step : event.key === "ArrowRight" ? current + step : null;
    if (next != null) { event.preventDefault(); event.stopPropagation(); adjust(edge, next); }
  };

  function closeShortcuts() {
    setShowShortcuts(false);
    shortcutTrigger.current?.focus({ preventScroll: true });
  }
  function exit() {
    session.getNode()?.focus({ preventScroll: true });
    session.close();
  }
  useEscapeHandler({ canHandle: () => true, handle: () => { if (showShortcuts) closeShortcuts(); else exit(); } });
  useLayoutEffect(() => { if (showShortcuts) shortcutClose.current?.focus({ preventScroll: true }); }, [showShortcuts]);

  async function confirm() {
    const signal = lifetime.current?.signal;
    if (!probe || !signal || signal.aborted || exporting.current) return;
    exporting.current = true;
    setProgress(0);
    setError(null);
    setShowShortcuts(false);
    player?.pause();
    try {
      if (!session.isSourceCurrent()) throw new Error("来源视频已变化，请重新选择。");
      const { start, end } = selection.current;
      let result = job.current ?? await videoPreparationClient.start({
        source: session.target, sourceIdentity: probe.sourceIdentity, name: OUTPUT_NAME,
        operation: "clip_video", startSeconds: start, endSeconds: end,
      });
      job.current = result;
      signal.throwIfAborted();
      while (isVideoPreparationActive(result)) {
        setProgress(result.progress ?? 0);
        await waitForNextRead(signal);
        result = await videoPreparationClient.get(result.jobId);
        job.current = result;
        signal.throwIfAborted();
      }
      if (result.status !== "completed" || result.output?.kind !== "video") {
        job.current = null;
        throw new Error(result.error ?? "片段截取未完成。");
      }
      if (!session.isSourceCurrent()) throw new Error("来源视频已变化，剪辑结果未加入画布。");
      session.deliver(result.output, result);
      session.close();
    } catch (failure) {
      if (signal.aborted) cancelJob();
      else { setChecking(job.current != null); setError(failure); }
    } finally {
      exporting.current = false;
      if (!signal.aborted) setProgress(null);
    }
  }

  // Bind only the selection shortcuts; Escape is routed through the shared arbiter.
  const shortcuts = useRef<(event: globalThis.KeyboardEvent) => void>(() => {});
  shortcuts.current = event => {
    if (!probe || showShortcuts || exporting.current || event.defaultPrevented || event.isComposing ||
        event.keyCode === 229 || event.altKey || isInsideFormField(event.target)) return;
    const target = event.target instanceof Element ? event.target : null;
    if (target?.closest('[role="dialog"], [role="menu"]')) return;
    const key = event.key.toLowerCase();
    const { start, end } = selection.current;
    const step = event.ctrlKey || event.metaKey ? 1 : .1;
    if (key === "shift") { setPrecise(true); return; }
    if (target?.closest("button") && (key === "enter" || key === " ")) return;
    if (target?.closest('[role="slider"]') && (key === "arrowleft" || key === "arrowright")) return;
    if ((event.ctrlKey || event.metaKey) && !key.startsWith("arrow")) return;
    const video = player;
    if (key === "enter") void confirm();
    else if (key === " " && video) {
      if (video.paused) void video.play().catch(failure => setError(failure)); else video.pause();
    } else if (canAdjust && key === "arrowleft") shiftRange(start - step, end - start);
    else if (canAdjust && key === "arrowright") shiftRange(start + step, end - start);
    else if (canAdjust && key === "arrowup") adjust("end", end - step);
    else if (canAdjust && key === "arrowdown") adjust("end", end + step);
    else if (canAdjust && video && key === "i") adjust("start", video.currentTime);
    else if (canAdjust && video && key === "o") adjust("end", video.currentTime);
    else return;
    event.preventDefault();
    event.stopPropagation();
  };
  useEffect(() => {
    const keydown = (event: globalThis.KeyboardEvent) => shortcuts.current(event);
    const keyup = (event: globalThis.KeyboardEvent) => { if (event.key === "Shift") setPrecise(false); };
    const blur = () => setPrecise(false);
    window.addEventListener("keydown", keydown, true);
    window.addEventListener("keyup", keyup, true);
    window.addEventListener("blur", blur);
    return () => {
      window.removeEventListener("keydown", keydown, true);
      window.removeEventListener("keyup", keyup, true);
      window.removeEventListener("blur", blur);
    };
  }, []);

  const startPercent = duration ? range.start / duration * 100 : 0;
  const endPercent = duration ? range.end / duration * 100 : 100;
  const snapLabel = snap ? "关闭整数秒吸附" : "开启整数秒吸附";
  const loopLabel = loop ? "关闭选区循环播放" : "开启选区循环播放";
  const submitLabel = progress != null ? "正在剪辑" : checking ? "检查剪辑结果" : "确认剪辑";
  return createPortal(<div ref={layer} className="canvas-video-segment-trim nodrag nopan nowheel" role="group" aria-label="片段截取"
      onPointerDown={event => event.stopPropagation()} onMouseDown={event => event.stopPropagation()}
      onClick={event => event.stopPropagation()} onDoubleClick={event => event.stopPropagation()}>
      {showShortcuts ? <div id={shortcutId} className="canvas-video-segment-trim__shortcuts" role="dialog" aria-label="片段截取快捷键">
        <header><h3>快捷键</h3><button ref={shortcutClose} type="button" aria-label="关闭快捷键" onClick={closeShortcuts}><X size={20} /></button></header>
        <div className="canvas-video-segment-trim__shortcut-columns">
          <div>
            <Shortcut label="移动选区" keys={["←", "→"]} />
            <Shortcut label="扩展/收缩选区" keys={["↑", "↓"]} />
            <Shortcut label="设置出点入点" keys={["I", "O"]} />
            <Shortcut label="退出" keys={["Esc"]} />
          </div>
          <div>
            <Shortcut label="精确模式" prefix="按住" keys={["Shift"]} />
            <Shortcut label="快速调整" keys={[/Mac/i.test(navigator.platform) ? "⌘" : "Ctrl", "+", "↑", "↓"]} />
            <Shortcut label="播放/暂停" keys={["Space"]} />
            <Shortcut label="确认剪辑" keys={["Enter"]} />
          </div>
        </div>
      </div> : null}
      <div className="canvas-video-segment-trim__bar">
        <div className="canvas-video-segment-trim__controls">
          <button type="button" aria-label="取消片段截取" data-tooltip="取消" onClick={exit}><X size={22} /></button>
          <span className="canvas-video-segment-trim__divider" aria-hidden="true" />
          <button ref={shortcutTrigger} type="button" aria-label="片段截取快捷键" data-tooltip="快捷键"
            aria-expanded={showShortcuts} aria-controls={showShortcuts ? shortcutId : undefined}
            onClick={() => showShortcuts ? closeShortcuts() : setShowShortcuts(true)}><Keyboard size={20} /></button>
        </div>
        <div ref={track} className="canvas-video-segment-trim__track" role="group" tabIndex={0} aria-label="选段时间轴"
          onPointerDown={startDrag} onPointerMove={moveDrag} onPointerUp={stopDrag} onPointerCancel={stopDrag} onLostPointerCapture={stopDrag}>
          <div className="canvas-video-segment-trim__frames" aria-hidden="true">
            {frames?.map((src, index) => <img key={index} src={src} alt="" draggable={false} />)}
          </div>
          {!frames?.length ? <span className="canvas-video-segment-trim__frame-status" role="status">
            {frames == null ? "正在加载视频缩略图" : "视频缩略图不可用"}
          </span> : null}
          {probe ? <>
            <div className="canvas-video-segment-trim__range" data-trim-grip="selection" style={{ left: `${startPercent}%`, right: `${100 - endPercent}%` }}>
              <span className="canvas-video-segment-trim__duration">{(range.end - range.start).toFixed(2)} s</span>
            </div>
            <span ref={playhead} className="canvas-video-segment-trim__playhead" aria-hidden="true" />
            {precise ? <div className="canvas-video-segment-trim__ticks" aria-hidden="true"
              style={{ backgroundSize: `${50 / duration}% 100%` }} /> : null}
            {(["start", "end"] as const).map(edge => <button key={edge} type="button" role="slider" data-trim-grip={edge}
              className={`canvas-video-segment-trim__handle is-${edge}`} disabled={!canAdjust}
              style={edge === "start" ? { left: `min(${startPercent}%, calc(100% - 16px))` }
                : { left: `clamp(0px, calc(${endPercent}% - 16px), calc(100% - 16px))` }}
              aria-label={edge === "start" ? "截取起点" : "截取终点"} aria-valuenow={range[edge]}
              aria-valuemin={edge === "start" ? 0 : Math.min(duration, range.start + minimum)}
              aria-valuemax={edge === "start" ? Math.max(0, range.end - minimum) : duration}
              aria-valuetext={`${range[edge].toFixed(2)} 秒`} onKeyDown={event => gripKey(edge, event)} />)}
          </> : null}
        </div>
        <div className="canvas-video-segment-trim__controls">
          <button type="button" aria-label={snapLabel} aria-pressed={snap} data-tooltip={snapLabel} disabled={!canAdjust}
            onClick={() => setSnap(value => !value)}><Magnet size={20} />{!snap ? <span className="canvas-video-segment-trim__slash" /> : null}</button>
          <button type="button" aria-label={loopLabel} aria-pressed={loop} data-tooltip={loopLabel} disabled={!probe}
            onClick={() => { loopSelection.current = !loop; setLoop(!loop); }}><Repeat size={20} />{!loop ? <span className="canvas-video-segment-trim__slash" /> : null}</button>
          <button type="button" className="canvas-video-segment-trim__confirm" aria-label={submitLabel} data-tooltip={submitLabel}
            aria-describedby={error != null ? errorId : undefined} disabled={!probe || progress != null} onClick={() => { void confirm(); }}>
            {progress != null ? <LibTVMediaIcon name="icon-loading" size={20} className="spin-icon" /> : <Check size={24} />}
          </button>
        </div>
      </div>
      {progress != null ? <div className="canvas-video-segment-trim__progress" role="progressbar" aria-label="正在剪辑"
        aria-valuemin={0} aria-valuemax={100} aria-valuenow={Math.round(progress)}>
        <span><i style={{ width: `${progress}%` }} /></span>编码中 {Math.round(progress)}%
      </div> : null}
      {error != null ? <ErrorAlert id={errorId} error={error} label={probe ? "片段截取" : "无法打开片段截取"}
        hint={checking ? "点击确认按钮重新读取当前任务。" : probe ? "请确认来源视频仍可播放，再确认剪辑。" : "请更换符合条件、可播放的视频。"} /> : null}
    </div>, document.body);
}

function Shortcut({ label, keys, prefix }: { readonly label: string; readonly keys: readonly string[]; readonly prefix?: string }) {
  return <div className="canvas-video-segment-trim__shortcut">
    <span>{label}</span><span>{prefix}{keys.map(key => key === "+" ? <span key={key}>+</span> : <kbd key={key}>{key}</kbd>)}</span>
  </div>;
}
