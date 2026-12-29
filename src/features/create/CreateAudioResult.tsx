import { AudioLines, Download, Heart, Pause, Play } from "lucide-react";
import { useRef, useState } from "react";
import { backendErrorMessage } from "../../lib/backend";
import { toast } from "../../lib/toast";
import { saveCreateResult } from "./CreateToolResultActions";

function clock(seconds: number) {
  const time = Math.max(0, Math.floor(seconds));
  return [Math.floor(time / 60), time % 60].map(value => String(value).padStart(2, "0")).join(":");
}

export function CreateAudioResult({ src, localPath, music, favorite, onFavorite, onPreview }: {
  readonly src: string;
  readonly localPath: string | null;
  readonly music: boolean;
  readonly favorite: boolean;
  readonly onFavorite: () => void;
  readonly onPreview: (opener: HTMLElement) => void;
}) {
  const audio = useRef<HTMLAudioElement>(null);
  const [playing, setPlaying] = useState(false);
  const [elapsed, setElapsed] = useState(0);
  const [duration, setDuration] = useState(0);
  const [downloading, setDownloading] = useState(false);
  const type = music ? "AI 音乐" : "AI 配音";

  function toggleAudio() {
    const player = audio.current;
    if (!player) return;
    if (!player.paused) player.pause();
    else void player.play().catch(error => toast.error("无法播放音频", { description: backendErrorMessage(error) }));
  }

  return <div className="create-record__audio" data-music={music}>
    <button type="button" className="create-record__audio-cover" aria-label={`查看${type}详情`}
      onClick={event => onPreview(event.currentTarget)}>
      <span><AudioLines size={28} /></span>
    </button>
    <div className="create-record__audio-main">
      <strong>{type}</strong>
      <div className="create-record__audio-timing">
        <input aria-label="播放进度" type="range" min={0} max={duration || 1} step={0.1} value={elapsed} disabled={!duration}
          onChange={event => { const time = Number(event.target.value); if (audio.current) audio.current.currentTime = time; setElapsed(time); }} />
        <span>{elapsed > 0 ? `${clock(elapsed)} / ` : ""}{clock(duration)}</span>
      </div>
    </div>
    <button type="button" className="create-record__audio-play" aria-label={playing ? "暂停" : "播放"} onClick={toggleAudio}>
      {playing ? <Pause size={18} fill="currentColor" /> : <Play size={18} fill="currentColor" />}
    </button>
    <div className="create-record__audio-actions">
      <button type="button" aria-label="下载" disabled={!localPath || downloading} onClick={() => {
        if (!localPath || downloading) return;
        setDownloading(true);
        void saveCreateResult(localPath).catch(error => toast.error("无法下载音频", { description: backendErrorMessage(error) }))
          .finally(() => setDownloading(false));
      }}><Download size={15} /></button>
      <button type="button" aria-label={favorite ? "取消收藏" : "收藏"} aria-pressed={favorite} onClick={onFavorite}>
        <Heart size={15} fill={favorite ? "currentColor" : "none"} />
      </button>
    </div>
    <audio ref={audio} src={src} preload="metadata" hidden onPlay={() => setPlaying(true)} onPause={() => setPlaying(false)}
      onEnded={() => setPlaying(false)} onTimeUpdate={event => setElapsed(event.currentTarget.currentTime)}
      onLoadedMetadata={event => setDuration(Number.isFinite(event.currentTarget.duration) ? event.currentTarget.duration : 0)} />
  </div>;
}
