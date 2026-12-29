import { useEffect, useId, useRef, useState, type CSSProperties, type ReactNode, type RefObject } from "react";
import { createPortal } from "react-dom";
import type { VideoFrameKind } from "../workspace/canvasVideoFrames";
import { useLocalVideoPoster } from "../workspace/localVideoPoster";
import { JimengIcon } from "./JimengIcon";
import { ShortDramaVolumeControl } from "./ShortDramaVolumeControl";
import { useDismissOnOutside, useFloatingLayerAnchor } from "./useFloatingLayerAnchor";

export type StoryboardVideoTool = "retake" | "ultra-clear" | "remove-subtitle";

export interface ShotPreviewMedia {
  src: string;
  label: string;
  start?: number;
  end?: number;
}

const frameActions = [
  { kind: "current", label: "截取片段当前帧", icon: "storyboardCamera" },
  { kind: "first", label: "截取片段首帧", icon: "storyboardFirstFrame" },
  { kind: "last", label: "截取片段尾帧", icon: "storyboardLastFrame" },
] as const;

export function formatStoryboardTime(seconds: number) {
  const whole = Math.floor(Math.max(0, seconds));
  return `${String(Math.floor(whole / 60)).padStart(2, "0")}:${String(whole % 60).padStart(2, "0")}`;
}

export function ShortDramaVideoThumbnail({ src, path, onDuration }: {
  src: string;
  path: string | undefined;
  onDuration?: (duration: number) => void;
}) {
  const thumbnail = useRef<HTMLVideoElement>(null);
  const [nearViewport, setNearViewport] = useState(false);
  const { src: poster } = useLocalVideoPoster(path ?? null, nearViewport, "shortDrama");

  useEffect(() => {
    const target = thumbnail.current;
    if (!target) return;
    const observer = new IntersectionObserver(entries => {
      if (!entries.some(entry => entry.isIntersecting)) return;
      setNearViewport(true);
      observer.disconnect();
    }, { rootMargin: "160px" });
    observer.observe(target);
    return () => observer.disconnect();
  }, []);

  return <video ref={thumbnail} src={nearViewport ? src : undefined} poster={poster ?? undefined} muted playsInline preload="metadata"
    aria-hidden="true"
    onLoadedMetadata={event => {
      const { duration } = event.currentTarget;
      if (Number.isFinite(duration) && duration > 0) onDuration?.(duration);
    }} />;
}

export function ShortDramaShotPreview({ media, video, header, actions, muted, volume, sequence, autoPlay, onMutedChange, onVolumeChange, onSequence, onEnded, onFrame, onDownload }: {
  media: ShotPreviewMedia;
  video: RefObject<HTMLVideoElement | null>;
  header: ReactNode;
  actions?: ReactNode;
  muted: boolean;
  volume: number;
  sequence: boolean;
  autoPlay: boolean;
  onMutedChange: (muted: boolean) => void;
  onVolumeChange: (volume: number) => void;
  onSequence: () => void;
  onEnded: () => void;
  onFrame: ((src: string, kind: VideoFrameKind, seconds: number) => Promise<void>) | undefined;
  onDownload: (() => void) | undefined;
}) {
  const player = useRef<HTMLDivElement>(null);
  const camera = useRef<HTMLButtonElement>(null);
  const captureId = useId();
  const [captureOpen, setCaptureOpen] = useState(false);
  const [capturing, setCapturing] = useState<VideoFrameKind>();
  const [ratio, setRatio] = useState(16 / 9);
  const [duration, setDuration] = useState(0);
  const [time, setTime] = useState(0);
  const [playing, setPlaying] = useState(false);
  const [hoverProgress, setHoverProgress] = useState<{ fraction: number; width: number }>();
  const [fullScreen, setFullScreen] = useState(false);
  const [error, setError] = useState("");
  const start = media.start ?? 0;
  const percent = duration > 0 ? time * 100 / duration : 0;
  const handleHovered = hoverProgress !== undefined &&
    Math.abs(hoverProgress.fraction - percent / 100) * hoverProgress.width <= 6;
  const total = formatStoryboardTime(duration);
  const sequenceLabel = sequence ? "切换为循环播放当前片段" : "切换为顺序播放";
  const menuOpen = captureOpen && Boolean(onFrame);
  const { ref: captureMenu, layerId } = useFloatingLayerAnchor<HTMLDivElement>({
    open: menuOpen, anchorRef: camera, minWidth: 156, gap: 4, fitContent: true,
  });
  useDismissOnOutside(menuOpen, captureMenu, camera, () => setCaptureOpen(false), layerId);

  useEffect(() => {
    function updateFullscreen() { setFullScreen(document.fullscreenElement === player.current); }
    document.addEventListener("fullscreenchange", updateFullscreen);
    return () => document.removeEventListener("fullscreenchange", updateFullscreen);
  }, []);

  useEffect(() => {
    if (menuOpen) captureMenu.current?.querySelector("button")?.focus();
  }, [menuOpen, captureMenu]);

  useEffect(() => { if (video.current) video.current.volume = volume; }, [video, volume]);

  function seek(seconds: number) {
    if (!video.current || !duration) return;
    const position = Math.max(0, Math.min(seconds, duration));
    video.current.currentTime = start + position;
    setTime(position);
  }

  function play(target: HTMLVideoElement) {
    void target.play().catch(error => {
      if (error instanceof DOMException && error.name === "AbortError") return;
      setError("无法播放此视频。");
    });
  }

  function toggle() {
    const target = video.current;
    if (!target || !duration) return;
    if (!target.paused) { target.pause(); return; }
    if (target.currentTime >= start + duration - 0.02) seek(0);
    play(target);
  }

  function finish(target: HTMLVideoElement) {
    if (!sequence) {
      seek(0);
      play(target);
      return;
    }
    target.pause();
    setPlaying(false);
    onEnded();
  }

  async function takeFrame(kind: VideoFrameKind) {
    const target = video.current;
    if (!onFrame || !target || target.readyState < 2 || capturing) return;
    const seconds = kind === "first" ? start : kind === "last" ? start + Math.max(0, duration - 0.05) : target.currentTime;
    setCaptureOpen(false);
    setCapturing(kind);
    try { await onFrame(target.currentSrc, kind, seconds); }
    finally { setCapturing(undefined); camera.current?.focus(); }
  }

  async function toggleFullscreen() {
    try {
      if (document.fullscreenElement === player.current) await document.exitFullscreen();
      else await player.current?.requestFullscreen();
    } catch {
      setError("无法进入全屏预览。");
    }
  }

  return <div className="drama-preview-stack" style={{ "--drama-preview-ratio": ratio } as CSSProperties}>
    {header}
    <div className="drama-preview-player" ref={player}>
      <div className="drama-preview-media">
        <video ref={video} src={media.src} aria-label={media.label} preload="auto" muted={muted} playsInline
          onLoadedMetadata={event => {
            const target = event.currentTarget;
            if (!target.videoWidth || !target.videoHeight) {
              setError("无法读取此视频的画面。");
              return;
            }
            if (!Number.isFinite(target.duration) || target.duration <= start) {
              setError("无法读取此片段的时长。");
              return;
            }
            setRatio(target.videoWidth / target.videoHeight);
            setDuration(Math.max(0, Math.min(target.duration, media.end ?? target.duration) - start));
            if (start) target.currentTime = start;
            if (autoPlay) play(target);
          }}
          onPlay={() => { setError(""); setPlaying(true); }} onPause={() => setPlaying(false)}
          onTimeUpdate={event => {
            const target = event.currentTarget;
            const next = Math.max(0, target.currentTime - start);
            setTime(Math.min(duration || next, next));
            if (media.end !== undefined && media.end < target.duration && !target.paused && target.currentTime >= media.end) {
              finish(target);
            }
          }}
          onEnded={event => finish(event.currentTarget)} onError={() => setError("无法读取此视频。")}
        />
        <button type="button" className="drama-preview-surface" aria-label={playing ? "暂停画面" : "播放画面"}
          disabled={!duration} onClick={toggle} />
        {(actions || onFrame || onDownload) && <div className="drama-preview-actions" data-result={Boolean(actions)} role="group" aria-label="视频操作">
          {actions}
          {onFrame && <button ref={camera} type="button" aria-label="截取片段帧" data-tooltip="截取片段帧"
            aria-expanded={menuOpen} aria-controls={menuOpen ? captureId : undefined} aria-busy={Boolean(capturing)}
            disabled={!duration || Boolean(capturing)} onClick={() => setCaptureOpen(value => !value)}>
            <JimengIcon name="storyboardCamera" size="16" />
          </button>}
          {onDownload && <button type="button" aria-label="下载视频" data-tooltip="下载视频" onClick={onDownload}><JimengIcon name="recordDownload" size="16" /></button>}
        </div>}
        <div className="drama-preview-clock"><span>{formatStoryboardTime(time)}</span><span>/</span><span>{total}</span></div>
        <button className="drama-preview-fullscreen" type="button" aria-label={fullScreen ? "退出全屏" : "全屏"} onClick={() => void toggleFullscreen()}>
          <JimengIcon name={fullScreen ? "storyboardExitFullscreen" : "storyboardFullscreen"} size="16" />
        </button>
        {error && <p className="drama-preview-error" role="alert">{error}</p>}
      </div>
      <div className="drama-preview-transport" data-sequence={sequence} role="group" aria-label="播放控制">
        <button type="button" aria-label={playing ? "暂停" : "播放"} disabled={!duration} onClick={toggle}>
          <JimengIcon name={playing ? "playerPause" : "storyboardPlay"} size="20" />
        </button>
        <div className="drama-preview-progress-slot" style={{ "--drama-preview-progress": `${percent}%` } as CSSProperties}>
          <label className="drama-preview-progress" onPointerMove={event => {
            if (event.pointerType === "touch" || !duration) return;
            const { left, width } = event.currentTarget.getBoundingClientRect();
            setHoverProgress({ fraction: Math.max(0, Math.min(1, (event.clientX - left) / width)), width });
          }} onPointerLeave={() => setHoverProgress(undefined)} onPointerCancel={() => setHoverProgress(undefined)}>
            <span className="drama-preview-progress__track" aria-hidden="true">
              <span className="drama-preview-progress__played" />
            </span>
            <span className="drama-preview-progress__handle" aria-hidden="true" data-expanded={handleHovered} />
            {hoverProgress !== undefined && <span aria-hidden="true" className="drama-preview-progress__hover"
              style={{ left: `${hoverProgress.fraction * 100}%` }}>
              <small>{formatStoryboardTime(hoverProgress.fraction * duration)}</small>
            </span>}
            <input type="range" min={0} max={duration || 1} step="any" value={time} disabled={!duration} aria-label="播放进度"
              aria-valuetext={`${formatStoryboardTime(time)} / ${total}`} onChange={event => seek(event.currentTarget.valueAsNumber)} onKeyDown={event => {
                if (event.altKey || event.ctrlKey || event.metaKey || event.nativeEvent.isComposing || event.keyCode === 229) return;
                const step = event.shiftKey ? 10 : 1;
                if (["ArrowLeft", "ArrowRight", "ArrowUp", "ArrowDown"].includes(event.key)) {
                  event.preventDefault();
                  event.stopPropagation();
                  seek(time + (event.key === "ArrowLeft" || event.key === "ArrowDown" ? -step : step));
                }
              }} />
          </label>
        </div>
        <div className="drama-preview-transport-actions">
          <button className="drama-preview-sequence" type="button" aria-label={sequenceLabel} aria-pressed={sequence} data-tooltip={sequenceLabel} onClick={onSequence}>
            <JimengIcon name="storyboardSequence" size="20" /><span aria-hidden="true" />
          </button>
          <ShortDramaVolumeControl muted={muted} volume={volume} onMutedChange={onMutedChange} onVolumeChange={onVolumeChange} />
        </div>
      </div>
    </div>
    {menuOpen && createPortal(<div className="drama-preview-capture-menu" id={captureId} ref={captureMenu} role="group" aria-label="截取片段帧选项"
      onKeyDown={event => {
        if (event.key === "Escape" && !event.nativeEvent.isComposing && event.keyCode !== 229) {
          event.preventDefault();
          event.stopPropagation();
          setCaptureOpen(false);
          camera.current?.focus();
        }
      }}>
      {frameActions.map(({ kind, label, icon }) => <button key={kind} type="button" onClick={() => void takeFrame(kind)}>
        <JimengIcon name={icon} size="16" />{label}
      </button>)}
    </div>, document.fullscreenElement ?? document.body)}
  </div>;
}
