import { useCallback, useEffect, useMemo, useRef, useState, type CSSProperties } from "react";
import { createPortal } from "react-dom";
import { Cpu, Maximize, Pause, Play } from "lucide-react";
import type { ClipAudio, ClipEdit, ClipTimelineSettings, ClipVisual } from "../../lib/videoClipEditing";
import { clipAudioDuration } from "../../lib/videoClipEditing";
import { prepareCanvasMediaSource, prepareVideoEditSource } from "../../lib/videoLocalEdit";
import type { VideoClipParams } from "./videoClipModes";
import { clipTimelineLayout } from "./clipTimelineLayout";
import { ClipTextOverlay } from "./ClipTextOverlay";
import { loadClipFont } from "../../lib/clipTypography";
import { ClipGpuStage, type ClipTransitionKind, type GpuPipLayer } from "./clipGpuStage";
import { renderClipHtmlTextStage } from "./clipHtmlTextStage";

const timeLabel = (seconds: number) => {
  const whole = Math.floor(seconds + 1e-6);
  return `${String(Math.floor(whole / 60)).padStart(2, "0")}:${String(whole % 60).padStart(2, "0")}`;
};
type Layout = ReturnType<typeof clipTimelineLayout>[number];

function VideoLayer({ item, position, playing, active, opacity, gain, muted, onReady, onError, previewKey, framing, onVideoElement, gpuComposite }: {
  item: Layout; position: number; playing: boolean; active: boolean; opacity: number; gain: number; muted: boolean;
  onReady: (key: string, ready: boolean) => void; onError: (error: unknown) => void;
  previewKey?: string; framing?: CSSProperties;
  onVideoElement?: (key: string, el: HTMLVideoElement | null) => void;
  gpuComposite?: boolean;
}) {
  const ref = useRef<HTMLVideoElement>(null);
  const [src, setSrc] = useState("");
  const key = previewKey ?? JSON.stringify([item.index, item.clip.target]);
  useEffect(() => {
    onVideoElement?.(key, ref.current);
    return () => { onVideoElement?.(key, null); };
  }, [key, src, onVideoElement]);
  useEffect(() => {
    let disposed = false;
    let release: (() => Promise<void>) | undefined;
    setSrc(""); onReady(key, false);
    void prepareVideoEditSource(item.clip.target, "").then(source => {
      if (disposed) { void source.release(); return; }
      release = source.release; setSrc(source.src);
    }).catch(error => { if (!disposed) onError(error); });
    return () => { disposed = true; onReady(key, false); if (release) void release(); };
  }, [key, onReady, onError]); // The serialized key freezes exactly this media identity.
  useEffect(() => {
    const video = ref.current;
    if (!video || !src) return;
    const desired = Math.max(item.clip.start, Math.min(item.clip.end - 0.001, item.clip.start + position - item.start));
    if (!playing || Math.abs(video.currentTime - desired) > 0.22) video.currentTime = desired;
    video.volume = Math.max(0, Math.min(1, item.clip.volume * gain));
    video.muted = muted;
    if (playing && active) { if (video.paused) void video.play().catch(error => {
      if (!(error instanceof DOMException && error.name === "AbortError")) onError(error);
    }); }
    else video.pause();
  }, [src, position, playing, active, item, gain, muted, onError]);
  return src ? <video ref={ref} src={src} preload="auto" playsInline aria-hidden="true"
    style={{ ...framing, opacity: gpuComposite ? 0 : active ? opacity : 0, pointerEvents: gpuComposite ? "none" : undefined }}
    onLoadedMetadata={() => { if (ref.current) ref.current.currentTime = item.clip.start; }}
    onCanPlay={() => onReady(key, true)} onWaiting={() => onReady(key, false)}
    onError={() => onError(new Error(`无法预览“${item.clip.name}”，请检查原文件。`))} /> : null;
}

function visualPlacement(track: ClipVisual, aspect: number): CSSProperties {
  if (track.mode === "b_roll") return { objectFit: "cover" };
  const horizontal = 2.5 * Math.min(1, 1 / aspect) + "%";
  const vertical = 2.5 * Math.min(1, aspect) + "%";
  return { inset: "auto", width: track.scale * 100 + "%", height: track.scale * 100 + "%",
    ...(track.corner.endsWith("left") ? { left: horizontal } : { right: horizontal }),
    ...(track.corner.startsWith("top") ? { top: vertical } : { bottom: vertical }),
    objectFit: "contain", background: "black" };
}

function AudioLayer({ track, position, playing, onError }: { track: ClipAudio; position: number; playing: boolean; onError: (error: unknown) => void }) {
  const ref = useRef<HTMLAudioElement>(null);
  const [src, setSrc] = useState("");
  const targetKey = JSON.stringify(track.target);
  useEffect(() => {
    let disposed = false;
    let release: (() => Promise<void>) | undefined;
    setSrc("");
    void prepareCanvasMediaSource(track.target).then(source => {
      if (disposed) { void source.release(); return; }
      release = source.release; setSrc(source.src);
    }).catch(error => { if (!disposed) onError(error); });
    return () => { disposed = true; if (release) void release(); };
  }, [targetKey, onError]);
  useEffect(() => {
    const audio = ref.current;
    if (!audio || !src || !Number.isFinite(audio.duration)) return;
    const elapsed = position - track.offset;
    const duration = clipAudioDuration(track);
    const speed = track.speed ?? 1;
    if (elapsed < 0 || elapsed >= duration || !playing) audio.pause();
    const time = Math.max(track.start, Math.min(track.end, track.start + elapsed * speed));
    audio.playbackRate = speed;
    if (Math.abs(audio.currentTime - time) > (playing ? 0.12 : 0.01)) audio.currentTime = time;
    const fade = track.fade ? Math.min(0.3, duration / 2) : 0;
    const fadeIn = Math.min(track.fadeIn ?? fade, duration);
    const fadeOut = Math.min(track.fadeOut ?? fade, duration);
    const gain = Math.max(0, Math.min(1, fadeIn ? elapsed / fadeIn : 1)) *
      Math.max(0, Math.min(1, fadeOut ? (duration - elapsed) / fadeOut : 1));
    audio.muted = track.muted ?? false;
    audio.volume = Math.max(0, Math.min(1, track.volume * gain));
    if (playing && elapsed >= 0 && elapsed < duration && audio.paused) {
      void audio.play().catch(error => { if (error instanceof DOMException && error.name === "AbortError") return; onError(error); });
    }
  }, [src, position, playing, track, onError]);
  return src ? <audio ref={ref} src={src} preload="auto" onError={() => onError(new Error(`无法预览音频“${track.name}”。`))} /> : null;
}

/** One project clock drives both sides of a transition, captions, seeking and source previews. */
export function ClipTimelinePlayer({ clips, settings, params, seek, transport, showVideo, showAudio, onPosition, onError }: {
  clips: readonly ClipEdit[]; settings: ClipTimelineSettings; params: VideoClipParams;
  seek: { readonly index: number; readonly nonce: number; readonly time?: number };
  transport: HTMLDivElement | null; showVideo: boolean; showAudio: boolean;
  onPosition: (index: number, sourceSeconds: number, timelineSeconds: number) => void;
  onError: (error: unknown) => void;
}) {
  const layout = useMemo(() => clipTimelineLayout(clips), [clips]);
  const total = layout.at(-1)?.end ?? 0;
  const [position, setPosition] = useState(0);
  const [playing, setPlaying] = useState(false);
  const [ready, setReady] = useState<ReadonlySet<string>>(new Set());
  const [fontsReady, setFontsReady] = useState(false);
  const [gpuEnabled, setGpuEnabled] = useState(true);
  const [gpuActive, setGpuActive] = useState(false);
  const previewRef = useRef<HTMLElement>(null);
  const stageRef = useRef<HTMLDivElement>(null);
  const gpuCanvasRef = useRef<HTMLCanvasElement>(null);
  const gpuStageRef = useRef<ClipGpuStage | null>(null);
  const textCanvasRef = useRef<HTMLCanvasElement | null>(null);
  const videoElementsRef = useRef(new Map<string, HTMLVideoElement>());
  const loadedFontsRef = useRef(new Map<string, string>());
  const registerVideoElement = useCallback((key: string, el: HTMLVideoElement | null) => {
    if (el) videoElementsRef.current.set(key, el);
    else videoElementsRef.current.delete(key);
  }, []);
  const [stageHeight, setStageHeight] = useState(350);
  const [available, setAvailable] = useState({ width: 0, height: 0 });
  const [reducedMotion, setReducedMotion] = useState(() => window.matchMedia("(prefers-reduced-motion: reduce)").matches);
  useEffect(() => {
    const stage = stageRef.current;
    const preview = previewRef.current;
    if (!stage || !preview) return;
    const observer = new ResizeObserver(entries => {
      for (const { target, contentRect } of entries) {
        if (target === stage) setStageHeight(contentRect.height);
        else setAvailable({ width: contentRect.width, height: contentRect.height });
      }
    });
    observer.observe(preview);
    observer.observe(stage);
    return () => observer.disconnect();
  }, []);
  const callbackRef = useRef({ onError, onPosition });
  useEffect(() => { callbackRef.current = { onError, onPosition }; }, [onError, onPosition]);
  const report = useCallback((error: unknown) => { setPlaying(false); callbackRef.current.onError(error); }, []);
  const prepared = useCallback((key: string, value: boolean) => setReady(current => {
    if (current.has(key) === value) return current;
    const next = new Set(current); if (value) next.add(key); else next.delete(key); return next;
  }), []);
  const fontKeys = JSON.stringify(settings.overlays.map(item => item.font?.id ?? ""));
  useEffect(() => {
    let disposed = false; setFontsReady(false);
    void Promise.all(
      settings.overlays.flatMap(item =>
        item.font
          ? [loadClipFont(item.font).then(family => { loadedFontsRef.current.set(item.font!.id, family); })]
          : [],
      ),
    ).then(() => { if (!disposed) setFontsReady(true); }).catch(error => { if (!disposed) report(error); });
    return () => { disposed = true; };
  }, [fontKeys, report]);
  useEffect(() => {
    const canvas = gpuCanvasRef.current;
    if (!gpuEnabled || !canvas || process.env.NODE_ENV === "test") {
      gpuStageRef.current?.dispose();
      gpuStageRef.current = null;
      setGpuActive(false);
      return;
    }
    try {
      const stage = new ClipGpuStage(canvas, () => {
        setGpuActive(false);
        setGpuEnabled(false);
      });
      gpuStageRef.current = stage;
      setGpuActive(true);
      return () => {
        stage.dispose();
        gpuStageRef.current = null;
      };
    } catch {
      setGpuActive(false);
      return undefined;
    }
  }, [gpuEnabled]);
  useEffect(() => { setPosition(Math.max(0, Math.min(total, seek.time ?? layout[seek.index]?.start ?? 0))); }, [seek.nonce, seek.index, seek.time]);
  useEffect(() => { setPlaying(false); setPosition(current => Math.min(current, total)); }, [clips, settings, total]);
  const now = Math.min(Math.max(0, position), Math.max(0, total - 0.001));
  const visible = layout.filter(item => now >= item.start && now < item.end);
  const current = visible[0] ?? layout[0];
  const upcoming = current ? layout[current.index + (visible.length > 1 ? 2 : 1)] : undefined;
  const layers = upcoming && upcoming.start - now < 1 ? [...visible, upcoming] : visible;
  const visuals = showVideo ? (settings.visuals ?? []).filter(track => track.offset - now < 1 &&
    track.offset + track.end - track.start > now) : [];
  const buffered = visible.length > 0 && visible.every(item => ready.has(JSON.stringify([item.index, item.clip.target]))) &&
    visuals.every(track => track.offset > now || ready.has(track.id));
  const tick = playing && buffered && fontsReady;
  useEffect(() => {
    if (!tick) return;
    let frame = 0; let previous = performance.now(); let pending = 0;
    const advance = (time: number) => {
      pending += Math.min(0.1, (time - previous) / 1000); previous = time;
      if (pending >= 0.035) { const elapsed = pending; pending = 0; setPosition(current => Math.min(total, current + elapsed)); }
      frame = requestAnimationFrame(advance);
    };
    frame = requestAnimationFrame(advance);
    return () => cancelAnimationFrame(frame);
  }, [tick, total]);
  useEffect(() => { if (position >= total && total > 0) setPlaying(false); }, [position, total]);
  useEffect(() => {
    if (current) callbackRef.current.onPosition(current.index, Math.min(current.clip.end, current.clip.start + now - current.start), now);
  }, [current?.index, now]);
  const ratio = params.aspectRatio.split(":").map(Number);
  const aspect = (ratio[0] ?? 16) / (ratio[1] ?? 9);
  const previewWidth = Math.floor(Math.min(available.width, available.height * aspect));
  const shortSide = Number(params.resolution.replace("P", ""));
  const outputHeight = aspect >= 1 ? shortSide : Math.round(shortSide / aspect / 2) * 2;
  const pixelRatio = stageHeight / outputHeight;
  const transition = visible.length === 2 ? visible[0]?.clip.transition : null;
  const phase = visible.length === 2 ? (now - visible[1]!.start) / visible[0]!.overlap : 0;
  const captions = settings.subtitles === "hidden" ? [] : visible.filter(item => item.clip.caption.trim()).map(item => item.clip.caption);
  const stageWidth = Math.max(2, previewWidth);
  const stagePixelHeight = Math.max(2, Math.floor(previewWidth / aspect));

  const renderStateRef = useRef({
    visible,
    visuals,
    transition,
    phase,
    now,
    showVideo,
    overlays: settings.overlays,
    subtitles: settings.subtitles,
    captions,
    reducedMotion,
    stageWidth,
    stagePixelHeight,
  });
  renderStateRef.current = {
    visible,
    visuals,
    transition,
    phase,
    now,
    showVideo,
    overlays: settings.overlays,
    subtitles: settings.subtitles,
    captions,
    reducedMotion,
    stageWidth,
    stagePixelHeight,
  };

  useEffect(() => {
    if (!gpuActive || !gpuStageRef.current) return;
    if (!textCanvasRef.current) textCanvasRef.current = document.createElement("canvas");
    let raf = 0;
    let alive = true;
    const drawFrame = () => {
      if (!alive || !gpuStageRef.current) return;
      const st = renderStateRef.current;
      gpuStageRef.current.resize(st.stageWidth, st.stagePixelHeight);
      const primaryItem = st.visible[0] ?? null;
      const secondaryItem = st.visible[1] ?? null;
      const primaryEl = primaryItem && st.showVideo
        ? (videoElementsRef.current.get(JSON.stringify([primaryItem.index, primaryItem.clip.target])) ?? null)
        : null;
      const secondaryEl = secondaryItem && st.showVideo
        ? (videoElementsRef.current.get(JSON.stringify([secondaryItem.index, secondaryItem.clip.target])) ?? null)
        : null;
      const computeClipFade = (item: Layout | null): number => {
        if (!item || !item.clip.fade) return 1;
        const fade = Math.min(0.3, (item.clip.end - item.clip.start) / 2);
        return Math.max(0, Math.min(1, (st.now - item.start) / fade, (item.end - st.now) / fade));
      };
      const pipLayers: GpuPipLayer[] = [];
      for (const track of st.visuals) {
        if (track.offset > st.now) continue;
        const el = videoElementsRef.current.get(track.id);
        if (el) pipLayers.push({ video: el, mode: track.mode, corner: track.corner, scale: track.scale });
      }
      const activeOverlays = st.overlays.filter(
        item => st.now >= item.start && st.now < item.end && (item.kind === "text" || st.subtitles !== "hidden"),
      );
      const dpr = Math.min(window.devicePixelRatio || 1, 2);
      const drewText = textCanvasRef.current
        ? renderClipHtmlTextStage(
            textCanvasRef.current,
            st.stageWidth * dpr,
            st.stagePixelHeight * dpr,
            activeOverlays,
            st.captions,
            st.now,
            st.reducedMotion,
            loadedFontsRef.current,
          )
        : false;
      gpuStageRef.current.render({
        primaryVideo: primaryEl,
        secondaryVideo: secondaryEl,
        transitionKind: (st.transition?.kind as ClipTransitionKind | undefined) ?? null,
        transitionPhase: st.phase,
        primaryAlpha: computeClipFade(primaryItem),
        secondaryAlpha: computeClipFade(secondaryItem),
        pipLayers,
        textStageCanvas: drewText ? textCanvasRef.current : null,
      });
      raf = requestAnimationFrame(drawFrame);
    };
    raf = requestAnimationFrame(drawFrame);
    return () => {
      alive = false;
      cancelAnimationFrame(raf);
    };
  }, [gpuActive]);

  return <section ref={previewRef} className="clip-timeline__project-preview" aria-label="整片预览">
    <div ref={stageRef} className="clip-timeline__stage" data-gpu-stage={gpuActive ? "webgl2" : "dom"} style={{ width: previewWidth, height: Math.floor(previewWidth / aspect), background: transition?.kind === "white" ? "white" : "black" }}>
      <canvas ref={gpuCanvasRef} className="clip-timeline__gpu-canvas" hidden={!gpuActive} aria-hidden="true" />
      {layers.map(item => {
        const isIncoming = visible.length === 2 && visible[1]?.index === item.index;
        const isOutgoing = visible.length === 2 && visible[0]?.index === item.index;
        let opacity = 1; let gain = 1;
        if (transition) {
          if (transition.kind === "fade" || transition.kind === "fadein" || transition.kind === "fadeout") {
            if (isIncoming) opacity = phase;
            if (isOutgoing && transition.kind === "fadeout") opacity = 1 - phase;
          } else {
            if (isOutgoing) opacity = Math.max(0, 1 - phase * 2);
            if (isIncoming) opacity = Math.max(0, phase * 2 - 1);
          }
          if (isOutgoing) gain = 1 - phase; if (isIncoming) gain = phase;
        }
        if (item.clip.fade) {
          const fade = Math.min(0.3, (item.clip.end - item.clip.start) / 2);
          const factor = Math.max(0, Math.min(1, (now - item.start) / fade, (item.end - now) / fade));
          opacity *= factor; gain *= factor;
        }
        return <VideoLayer key={JSON.stringify([item.index, item.clip.target])} item={item} position={now} playing={tick}
          active={visible.includes(item)} opacity={showVideo ? opacity : 0} gain={gain} muted={settings.muted}
          onReady={prepared} onError={report} onVideoElement={registerVideoElement} gpuComposite={gpuActive} />;
      })}
      {visuals.map((track, index) => <VideoLayer key={track.id} previewKey={track.id} framing={visualPlacement(track, aspect)}
        item={{ index: -index - 1, start: track.offset, end: track.offset + track.end - track.start, overlap: 0,
          clip: { target: track.target, name: track.name, start: track.start, end: track.end, volume: 0, fade: false, caption: "" } }}
        position={now} playing={tick} active={track.offset <= now} opacity={1} gain={0} muted
        onReady={prepared} onError={report} onVideoElement={registerVideoElement} gpuComposite={gpuActive} />)}
      {showAudio && !settings.audioMuted ? settings.audio.filter(track => track.offset - now < 1 && track.offset + clipAudioDuration(track) > now - 0.25)
        .map(track => <AudioLayer key={track.id} track={track} position={now} playing={tick} onError={report} />) : null}
      {!gpuActive ? settings.overlays.filter(item => now >= item.start && now < item.end && (item.kind === "text" || settings.subtitles !== "hidden")).map(item => <ClipTextOverlay key={item.id} overlay={item} seconds={now} width={pixelRatio} height={pixelRatio} reducedMotion={reducedMotion} onError={report} />) : null}
      {!gpuActive && captions.length > 0 ? <span className="clip-timeline__overlay" style={{ left: "50%", top: "88%", fontSize: "4.5cqh", color: "white" }}>{captions.join("\n")}</span> : null}
    </div>
    {transport ? createPortal(<>
      <output>{timeLabel(position)}</output>
      <button type="button" className="clip-timeline__play" aria-label={playing ? "暂停整片预览" : "播放整片预览"} disabled={!clips.length || !fontsReady} onClick={() => { if (position >= total) setPosition(0); setPlaying(value => !value); }}>{playing ? <Pause size={14} fill="currentColor" /> : <Play size={14} fill="currentColor" />}</button>
      <output>{timeLabel(total)}</output>
      <button type="button" className={`clip-timeline__gpu-pill${gpuActive ? " is-active" : ""}`} aria-pressed={gpuActive} title={gpuActive ? "当前使用 WebGL2 GPU 实时合成舞台，点击切换回 DOM 预览" : "切换为 WebGL2 GPU 实时合成预览"} onClick={() => setGpuEnabled(value => !value)}><Cpu size={12} aria-hidden="true" />{gpuActive ? "GPU" : "DOM"}</button>
      <button type="button" aria-label="全屏预览" title="全屏预览" onClick={() => { void stageRef.current?.requestFullscreen().catch(report); }}><Maximize size={14} /></button>
    </>, transport) : null}
    {settings.overlays.some(item => item.animation && item.animation.type !== "none") ? <label className="clip-timeline__check"><input type="checkbox" checked={reducedMotion} onChange={event => setReducedMotion(event.target.checked)} />减少预览动效（导出保留动画）</label> : null}
    {playing && !buffered ? <p role="status">正在准备下一段预览…</p> : null}
    {!fontsReady ? <p role="status">正在准备预览字体…</p> : null}
  </section>;
}
