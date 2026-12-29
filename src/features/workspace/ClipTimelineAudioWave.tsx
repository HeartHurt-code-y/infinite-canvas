import { memo, useEffect, useState } from "react";
import type { ClipAudio } from "../../lib/videoClipEditing";
import { prepareCanvasMediaSource } from "../../lib/videoLocalEdit";
import { readCanvasAudioWaveform } from "./CanvasAudioWaveform";

export const ClipTimelineAudioWave = memo(function ClipTimelineAudioWave({ track, duration }: { track: ClipAudio; duration: number }) {
  const [peaks, setPeaks] = useState<readonly number[]>([]);
  const target = track.target;
  useEffect(() => {
    let disposed = false;
    setPeaks([]);
    void (async () => {
      const media = await prepareCanvasMediaSource(target);
      try {
        if (disposed) return;
        const wave = await readCanvasAudioWaveform(media.path);
        if (!disposed) setPeaks(wave.peaks);
      } finally {
        await media.release();
      }
    })().catch(() => { /* Waveform is optional; playback and export report source failures. */ });
    return () => { disposed = true; };
  }, [target, track.sourceIdentity]);
  const from = Math.floor(track.start / duration * peaks.length);
  const to = Math.ceil(track.end / duration * peaks.length);
  const visible = peaks.slice(from, to);
  if (!visible.length) return null;
  const points = visible.map((peak, index) => `${(index + .5) / visible.length * 100},${24 * (1 - peak)}`).join(" ");
  return <svg className="clip-timeline__wave" viewBox="0 0 100 24" preserveAspectRatio="none" aria-hidden="true">
    <polygon points={`0,24 ${points} 100,24`} fill="currentColor" />
  </svg>;
});
