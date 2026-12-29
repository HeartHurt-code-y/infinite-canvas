import { readFile, stat } from "@tauri-apps/plugin-fs";
import type { ExplicitMediaTarget } from "../../lib/backend";
import { prepareVideoEditSource } from "../../lib/videoLocalEdit";
import { sampleVideoRhythm } from "../workspace/canvasVideoFrames";
import type { CreateReference } from "./useCreateSession";

export interface SoundtrackPicture {
  target: ExplicitMediaTarget;
  start: number;
  end: number;
  sourceStart: number;
  sourceEnd: number;
  beats: readonly number[];
}

export interface ScoreCue {
  time: number;
  brightness: number;
  saturation: number;
  activity: number;
}

export interface SoundtrackAnalysis {
  duration: number;
  frames: number;
  scenes: number;
  pace: number;
  light: number;
  cuts: readonly number[];
  cues: readonly ScoreCue[];
}

const mean = (values: readonly number[]) => values.reduce((sum, value) => sum + value, 0) / Math.max(1, values.length);

export async function analyzeSoundtrack(pictures: readonly SoundtrackPicture[], duration: number, signal: AbortSignal): Promise<SoundtrackAnalysis> {
  if (!Number.isFinite(duration) || duration < .25 || duration > 300) throw new Error("配乐时长须在 0.25 至 300 秒之间。");
  if (!pictures.length) throw new Error("请先生成或导入分镜视频。");
  const cues: ScoreCue[] = [];
  const cuts: number[] = [];
  let frames = 0;
  for (const [index, shot] of pictures.entries()) {
    signal.throwIfAborted();
    const source = await prepareVideoEditSource(shot.target, "");
    try {
      const result = await sampleVideoRhythm(source.src, shot.sourceStart, shot.sourceEnd, signal);
      frames += result.length;
      if (index > 0) cuts.push(shot.start);
      const imageCuts = result.filter(frame => frame.cut).map(frame => shot.start + frame.time);
      cuts.push(...imageCuts);
      if (!imageCuts.length) cuts.push(...shot.beats
        .filter(time => time > shot.sourceStart + .25 && time < shot.sourceEnd - .25)
        .map(time => shot.start + time - shot.sourceStart));
      for (let i = 0; i < result.length; i += 4) {
        const window = result.slice(i, i + 4);
        const first = window[0];
        if (!first) continue;
        cues.push({ time: shot.start + first.time, brightness: mean(window.map(frame => frame.brightness)),
          saturation: mean(window.map(frame => frame.saturation)), activity: mean(window.map(frame => frame.motion)) });
      }
    } finally { await source.release().catch(() => undefined); }
  }
  const distinct = cuts.filter(time => time > .25 && time < duration - .2).sort((left, right) => left - right)
    .filter((time, index, values) => index === 0 || time - values[index - 1]! >= .38);
  return { duration, frames, scenes: pictures.length, pace: Math.min(1, mean(cues.map(cue => cue.activity)) * 1.72 + distinct.length / duration * .62),
    light: mean(cues.map(cue => cue.brightness)), cuts: distinct, cues: cues.sort((left, right) => left.time - right.time) };
}

async function referenceBytes(path: string) {
  if ((await stat(path)).size > 36 * 1024 * 1024) throw new Error("单个配乐参考文件最多 36 MB。");
  return new Uint8Array(await readFile(path));
}

async function referenceLight(path: string) {
  const image = await createImageBitmap(new Blob([await referenceBytes(path)]));
  try {
    const canvas = document.createElement("canvas");
    canvas.width = 48;
    canvas.height = 27;
    const ctx = canvas.getContext("2d", { willReadFrequently: true });
    if (!ctx) throw new Error("无法读取配乐参考图。");
    ctx.drawImage(image, 0, 0, canvas.width, canvas.height);
    const pixels = ctx.getImageData(0, 0, canvas.width, canvas.height).data;
    let sum = 0;
    for (let offset = 0; offset < pixels.length; offset += 4) sum += .2126 * pixels[offset]! + .7152 * pixels[offset + 1]! + .0722 * pixels[offset + 2]!;
    return sum / (255 * canvas.width * canvas.height);
  } finally { image.close(); }
}

async function referenceBpm(path: string) {
  const audio = new OfflineAudioContext(1, 1, 22050);
  const decoded = await audio.decodeAudioData((await referenceBytes(path)).buffer);
  const samples = decoded.getChannelData(0);
  const width = Math.round(decoded.sampleRate / 50);
  const envelope: number[] = [];
  let previous = 0;
  for (let offset = 0; offset + width <= Math.min(samples.length, decoded.sampleRate * 35); offset += width) {
    let sum = 0;
    for (let index = offset; index < offset + width; index++) sum += samples[index]! ** 2;
    const volume = Math.sqrt(sum / width);
    envelope.push(Math.max(0, volume - previous));
    previous = volume;
  }
  const average = mean(envelope);
  if (envelope.length < 125 || average < .0003) return undefined;
  let peak = 0;
  let period = 0;
  for (let lag = 17; lag <= 47; lag++) {
    let product = 0;
    let first = 0;
    let second = 0;
    for (let index = lag; index < envelope.length; index++) {
      const a = envelope[index]! - average;
      const b = envelope[index - lag]! - average;
      product += a * b;
      first += a ** 2;
      second += b ** 2;
    }
    const normalized = product / Math.max(.000001, Math.sqrt(first * second));
    if (normalized > peak) { peak = normalized; period = lag; }
  }
  return peak >= .22 && period ? Math.round(3000 / period) : undefined;
}

export async function applySoundtrackReferences(analysis: SoundtrackAnalysis, references: readonly CreateReference[], signal: AbortSignal) {
  const light: number[] = [];
  const motion: number[] = [];
  const tempos: number[] = [];
  for (const item of references) {
    signal.throwIfAborted();
    if (!item.path) continue;
    if (item.mediaType === "image") light.push(await referenceLight(item.path));
    if (item.mediaType === "audio") {
      const bpm = await referenceBpm(item.path);
      if (bpm) tempos.push(bpm);
    }
    if (item.mediaType === "video") {
      const source = await prepareVideoEditSource({ kind: "local_file", mediaType: "video", path: item.path }, "");
      try {
        const frames = await sampleVideoRhythm(source.src, 0, 8, signal);
        light.push(mean(frames.map(frame => frame.brightness)));
        motion.push(Math.min(1, mean(frames.map(frame => frame.motion)) * 1.72));
      } finally { await source.release().catch(() => undefined); }
    }
  }
  return {
    analysis: { ...analysis, light: light.length ? analysis.light * .8 + mean(light) * .2 : analysis.light,
      pace: motion.length ? analysis.pace * .8 + mean(motion) * .2 : analysis.pace },
    tempo: tempos.length ? mean(tempos) : undefined,
  };
}
