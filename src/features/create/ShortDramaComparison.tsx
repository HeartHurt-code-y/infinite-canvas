import { useEffect, useMemo, useRef, useState, type CSSProperties } from "react";
import { createPortal } from "react-dom";
import { X } from "lucide-react";
import { JimengIcon } from "./JimengIcon";
import { ShortDramaVolumeControl } from "./ShortDramaVolumeControl";
import { formatStoryboardTime, type ShotPreviewMedia } from "./ShortDramaShotPreview";

export interface ShotComparisonSegment {
  id: string;
  duration: number;
  redraw: ShotPreviewMedia;
  original: ShotPreviewMedia;
}

const sources = ["redraw", "original"] as const;
type Source = typeof sources[number];
type Mode = Source | "compare";
const modeLabels = { redraw: "转绘", original: "原片", compare: "对比" } as const;

export function ShortDramaComparison({ segments, initialId, initialTime, onClose }: {
  segments: readonly ShotComparisonSegment[];
  initialId: string;
  initialTime: number;
  onClose: () => void;
}) {
  const dialog = useRef<HTMLDialogElement>(null);
  const redrawVideo = useRef<HTMLVideoElement>(null);
  const originalVideo = useRef<HTMLVideoElement>(null);
  const playingRef = useRef(false);
  const [index, setIndex] = useState(() => Math.max(0, segments.findIndex(segment => segment.id === initialId)));
  const segment = segments[index]!;
  const [time, setTime] = useState(() => Math.min(initialTime, segment.duration));
  const [mode, setMode] = useState<Mode>("compare");
  const [playing, setPlaying] = useState(false);
  const [sequence, setSequence] = useState(false);
  const [muted, setMuted] = useState({ redraw: false, original: true });
  const [volume, setVolume] = useState({ redraw: 1, original: 1 });
  const [ratios, setRatios] = useState<Partial<Record<Source, number>>>({});
  const [error, setError] = useState("");
  const { offsets, total } = useMemo(() => {
    let total = 0;
    const offsets = segments.map(segment => {
      const offset = total;
      total += segment.duration;
      return offset;
    });
    return { offsets, total };
  }, [segments]);
  const absolute = offsets[index]! + time;
  const primary = mode === "original" ? "original" : "redraw";
  const stacked = (ratios.redraw ?? 0) > 1 && (ratios.original ?? 0) > 1;
  const sequenceLabel = sequence ? "切换为循环播放当前片段" : "切换为顺序播放";

  useEffect(() => { dialog.current?.showModal(); }, []);

  function track(source: Source) { return source === "redraw" ? redrawVideo.current : originalVideo.current; }

  function changeVolume(source: Source, level: number) {
    const video = track(source);
    if (video) video.volume = level;
    setVolume(value => ({ ...value, [source]: level }));
    setMuted(value => ({ ...value, [source]: level === 0 }));
  }

  function volumeControl(source: Source, label?: string) {
    return <ShortDramaVolumeControl volume={volume[source]} muted={muted[source]} label={label}
      onVolumeChange={level => changeVolume(source, level)} onMutedChange={isMuted => setMuted(value => ({ ...value, [source]: isMuted }))} />;
  }

  function sync(source: Source, seconds: number, active: boolean, view: Mode, seek = false) {
    const video = track(source);
    if (!video || video.readyState < 1) return;
    const input = segment[source];
    const stop = Math.min(video.duration, input.end ?? video.duration);
    if (!Number.isFinite(stop)) return;
    const position = Math.min(stop, (input.start ?? 0) + seconds);
    if (seek || Math.abs(video.currentTime - position) > 0.065) video.currentTime = position;
    if (!active || (view !== "compare" && source !== view) || position >= stop) video.pause();
    else if (video.paused) void video.play().catch(failure => {
      if (source !== primary || (failure instanceof DOMException && failure.name === "AbortError")) return;
      setError("无法播放此片段。");
      setPlayback(false);
    });
  }

  function seek(absoluteTime: number) {
    const nextStart = offsets.findIndex(offset => offset > absoluteTime);
    const nextIndex = nextStart < 0 ? segments.length - 1 : Math.max(0, nextStart - 1);
    const position = Math.max(0, absoluteTime - offsets[nextIndex]!);
    setTime(position);
    if (nextIndex !== index) {
      setIndex(nextIndex);
      setRatios({});
      setError("");
      return;
    }
    for (const source of sources) sync(source, position, playingRef.current, mode, true);
  }

  function setPlayback(active: boolean) {
    playingRef.current = active;
    setPlaying(active);
    if (!active) for (const source of sources) track(source)?.pause();
  }

  function toggle() {
    if (playingRef.current) { setPlayback(false); return; }
    setPlayback(true);
    setError("");
    const offset = time >= segment.duration - .02 ? 0 : time;
    setTime(offset);
    for (const source of sources) sync(source, offset, true, mode, true);
  }

  function end(source: Source) {
    if (!playingRef.current || source !== primary) return;
    if (!sequence || index + 1 < segments.length) {
      seek(offsets[index + (sequence ? 1 : 0)]!);
      return;
    }
    setPlayback(false);
    setTime(segment.duration);
  }

  return createPortal(<dialog className="drama-video-comparison" ref={dialog} onClose={onClose} aria-label="转绘视频对比">
    <div className="drama-video-comparison__modes" role="group" aria-label="视频预览模式">
      {(["redraw", "original", "compare"] as const).map(item => <button key={item} type="button" aria-pressed={mode === item} onClick={() => {
        setMode(item);
        for (const source of sources) sync(source, time, playingRef.current, item, true);
      }}>{modeLabels[item]}</button>)}
    </div>
    <button className="drama-video-comparison__close" type="button" aria-label="关闭" autoFocus onClick={() => dialog.current?.close()}><X size={18} /></button>
    <div className="drama-video-comparison__stage" data-mode={mode} data-layout={stacked ? "stacked" : "side-by-side"}>
      <div className="drama-video-comparison__media">
        {sources.map(source => <section key={source} hidden={mode !== "compare" && mode !== source}
          style={{ "--comparison-ratio": ratios[source] ?? 16 / 9 } as CSSProperties} data-source={source}>
          <span>{modeLabels[source]}</span>
          <video key={segment.id} ref={source === "redraw" ? redrawVideo : originalVideo} src={segment[source].src}
            aria-label={modeLabels[source]} preload="auto" playsInline muted={muted[source]}
            onLoadedMetadata={event => {
              const target = event.currentTarget;
              target.volume = volume[source];
              if (target.videoWidth && target.videoHeight) setRatios(value => ({ ...value, [source]: target.videoWidth / target.videoHeight }));
              sync(source, time, playingRef.current, mode, true);
            }}
            onTimeUpdate={event => {
              if (source !== primary || !playingRef.current) return;
              const seconds = Math.max(0, Math.min(segment.duration, event.currentTarget.currentTime - (segment[source].start ?? 0)));
              if (seconds >= segment.duration) { end(source); return; }
              setTime(seconds);
              if (mode === "compare") sync(source === "redraw" ? "original" : "redraw", seconds, true, mode);
            }}
            onEnded={() => end(source)} onError={() => setError(`${modeLabels[source]}视频无法读取。`)} />
          {mode === "compare" && volumeControl(source, modeLabels[source])}
        </section>)}
      </div>
      {error && <p role="alert">{error}</p>}
    </div>
    <footer className="drama-video-comparison__controls">
      <label className="drama-video-comparison__timeline" style={{ "--comparison-progress": `${100 * absolute / total}%` } as CSSProperties}>
        <input type="range" min={0} max={total} step="any" value={absolute} aria-label="视频对比进度"
          onChange={event => seek(event.currentTarget.valueAsNumber)} />
        {offsets.slice(1).map((offset, index) => <i key={segments[index + 1]!.id} style={{ left: `${100 * offset / total}%` }} aria-hidden="true" />)}
      </label>
      <button type="button" aria-label={playing ? "暂停" : "播放"} onClick={toggle}><JimengIcon name={playing ? "playerPause" : "playerPlay"} size="18" /></button>
      <span>{formatStoryboardTime(absolute)} / {formatStoryboardTime(total)}</span>
      <button className="drama-preview-sequence" type="button" aria-pressed={sequence} aria-label={sequenceLabel} onClick={() => setSequence(value => !value)}>
        <JimengIcon name="storyboardSequence" size="20" /><span aria-hidden="true" />
      </button>
      {mode !== "compare" && volumeControl(primary)}
    </footer>
  </dialog>, document.body);
}
