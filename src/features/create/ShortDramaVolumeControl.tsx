import type { CSSProperties } from "react";
import { JimengIcon } from "./JimengIcon";

export function ShortDramaVolumeControl({ volume, muted, onVolumeChange, onMutedChange, label }: {
  volume: number;
  muted: boolean;
  onVolumeChange: (volume: number) => void;
  onMutedChange: (muted: boolean) => void;
  label?: string | undefined;
}) {
  const silent = muted || volume === 0;
  const level = silent ? 0 : Math.round(volume * 100);
  const muteLabel = silent ? "恢复声音" : "静音";
  return <div className="drama-preview-volume">
    <button type="button" aria-label={label ? `${label}${muteLabel}` : muteLabel} aria-pressed={silent} onClick={() => {
      if (volume === 0) onVolumeChange(1);
      onMutedChange(!silent);
    }}><JimengIcon name={silent ? "storyboardMuted" : "storyboardVolume"} size="20" /></button>
    <label className="drama-preview-volume__slider" style={{ "--drama-volume-level": `${level}%` } as CSSProperties}>
      <input type="range" min={0} max={100} step={1} value={level} aria-label={label ? `${label}音量` : "音量"}
        aria-orientation="vertical" aria-valuetext={`${level}%`} onChange={event => onVolumeChange(event.currentTarget.valueAsNumber / 100)} />
    </label>
  </div>;
}
