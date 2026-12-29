import { useEffect, useState, type RefObject } from "react";
import { backendErrorMessage } from "../../lib/backend";
import { toast } from "../../lib/toast";
import { CanvasVideoFrameCaptureMenu } from "./CanvasVideoFrameCapture";
import { useVideoFrameCropActive } from "./CanvasVideoFrameCrop";
import { useVideoMattingActive } from "./canvasVideoMattingContext";
import { LibTVMediaIcon } from "./LibTVMediaIcon";

function formatTime(seconds: number) {
  const elapsed = Math.floor(seconds);
  return Math.floor(elapsed / 60) + ":" + String(elapsed % 60).padStart(2, "0");
}

export function CanvasVideoTransport({ nodeKey, playerRef, player: boundPlayer, src }: {
  readonly nodeKey: string;
  readonly playerRef?: RefObject<HTMLVideoElement | null>;
  readonly player?: HTMLVideoElement | null;
  readonly src?: string;
}) {
  const cropping = useVideoFrameCropActive(nodeKey);
  const matting = useVideoMattingActive(nodeKey);
  const [playback, setPlayback] = useState({ time: 0, duration: 0, playing: false, muted: false, volume: 1 });
  useEffect(() => {
    if (cropping) return;
    const player = boundPlayer ?? playerRef?.current;
    if (!player) return;
    const update = () => setPlayback({
      time: player.currentTime, duration: Number.isFinite(player.duration) ? player.duration : 0,
      playing: !player.paused && !player.ended, muted: player.muted, volume: player.volume,
    });
    const events = ["loadedmetadata", "durationchange", "timeupdate", "play", "pause", "ended", "emptied", "volumechange"];
    for (const event of events) player.addEventListener(event, update);
    update();
    return () => { for (const event of events) player.removeEventListener(event, update); };
  }, [boundPlayer, cropping, playerRef, src]);
  if (cropping) return null;
  const currentPlayer = () => boundPlayer ?? playerRef?.current;
  const togglePlayback = () => {
    const player = currentPlayer();
    if (!player) return;
    if (player.paused) void player.play().catch(error => toast.error("播放失败：" + backendErrorMessage(error)));
    else player.pause();
  };
  const muted = playback.muted || playback.volume === 0;
  const progress = playback.duration > 0 ? playback.time / playback.duration * 100 : 0;
  return (
    <div className="canvas-video-transport nodrag nopan" data-matting={matting || undefined} role="group" aria-label="视频播放"
      onPointerDown={event => event.stopPropagation()} onMouseDown={event => event.stopPropagation()}
      onClick={event => event.stopPropagation()} onDoubleClick={event => event.stopPropagation()}>
      <button type="button" aria-label={playback.playing ? "暂停视频" : "播放视频"}
        disabled={!playback.duration} onClick={togglePlayback}>
        <LibTVMediaIcon name={playback.playing ? "icon-pause-filled-small" : "icon-play-filled-small"} size={16} />
      </button>
      <span>{formatTime(playback.time)}</span>
      <input className="canvas-video-transport__seek" type="range" aria-label="视频播放位置"
        disabled={!playback.duration} min={0} max={playback.duration} step="any" value={playback.time}
        style={{ backgroundSize: progress + "% 3px, 100% 3px" }} onChange={event => {
          const player = currentPlayer();
          if (player) player.currentTime = event.currentTarget.valueAsNumber;
        }} />
      <span>{playback.duration ? formatTime(playback.duration) : "--:--"}</span>
      <div className="canvas-video-transport__volume">
        <button type="button" aria-label={muted ? "取消静音" : "静音"} disabled={!playback.duration} onClick={() => {
          const player = currentPlayer();
          if (!player) return;
          if (player.volume === 0) player.volume = 1;
          player.muted = !muted;
        }}><LibTVMediaIcon name={muted ? "off-audio" : "audio"} size={14} /></button>
        <label className="canvas-video-transport__volume-popover">
          <span>{Math.round((muted ? 0 : playback.volume) * 100)}</span>
          <input type="range" aria-label="视频音量" min={0} max={1} step={0.01} value={muted ? 0 : playback.volume}
            onChange={event => {
              const player = currentPlayer();
              if (!player) return;
              player.volume = event.currentTarget.valueAsNumber;
              player.muted = player.volume === 0;
            }} />
        </label>
      </div>
      <CanvasVideoFrameCaptureMenu nodeKey={nodeKey} transport />
    </div>
  );
}
