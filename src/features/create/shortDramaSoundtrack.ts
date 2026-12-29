import { appDataDir, join } from "@tauri-apps/api/path";
import { mkdir, writeFile } from "@tauri-apps/plugin-fs";
import type { SoundtrackAnalysis } from "./shortDramaSoundtrackAnalysis";
import type { CreateReference } from "./useCreateSession";

export const soundtrackStyles = {
  温暖: { bpm: 76, root: 57, steps: [0, 2, 4, 5, 7, 9, 11], progression: [0, 4, 5, 3], wave: "sine" },
  悬疑: { bpm: 84, root: 50, steps: [0, 2, 3, 5, 7, 8, 10], progression: [0, 5, 3, 4], wave: "triangle" },
  轻快: { bpm: 112, root: 60, steps: [0, 2, 4, 5, 7, 9, 11], progression: [0, 3, 1, 4], wave: "triangle" },
} as const;
export type SoundtrackStyle = keyof typeof soundtrackStyles;
export const soundtrackSampleRates = [8000, 16000, 24000, 32000, 44100, 48000] as const;
export type SoundtrackSampleRate = typeof soundtrackSampleRates[number];
export interface DramaSoundtrack {
  path: string;
  name: string;
  seconds: number;
  description?: string;
  references?: readonly CreateReference[];
  autoAt?: number;
  style?: SoundtrackStyle;
  model?: "seedAudio";
  modelKey?: string;
  sampleRate?: SoundtrackSampleRate;
  picture?: { frames: number; clips: number; accents: readonly number[]; bpm: number };
}

function encodeWav(samples: AudioBuffer) {
  const channels = samples.numberOfChannels;
  const bytes = new Uint8Array(44 + samples.length * channels * 2);
  const view = new DataView(bytes.buffer);
  for (const [offset, label] of [[0, "RIFF"], [8, "WAVE"], [12, "fmt "], [36, "data"]] as const) {
    bytes.set(new TextEncoder().encode(label), offset);
  }
  view.setUint32(4, bytes.length - 8, true);
  view.setUint32(16, 16, true);
  view.setUint16(20, 1, true);
  view.setUint16(22, channels, true);
  view.setUint32(24, samples.sampleRate, true);
  view.setUint32(28, samples.sampleRate * channels * 2, true);
  view.setUint16(32, channels * 2, true);
  view.setUint16(34, 16, true);
  view.setUint32(40, bytes.length - 44, true);
  for (let channel = 0; channel < channels; channel++) {
    const source = samples.getChannelData(channel);
    for (let frame = 0; frame < source.length; frame++) {
      const sample = Math.max(-1, Math.min(1, source[frame] ?? 0));
      view.setInt16(44 + (frame * channels + channel) * 2, Math.round(sample * 32767), true);
    }
  }
  return bytes;
}

export async function generateDramaSoundtrack(description: string, sampleRate: SoundtrackSampleRate, analysis: SoundtrackAnalysis, referenceTempo?: number): Promise<DramaSoundtrack> {
  const seconds = analysis.duration;
  if (!Number.isFinite(seconds) || seconds < 0.25 || seconds > 300) throw new Error("配乐时长须在 0.25 至 300 秒之间。");
  const style = /悬疑|紧张|阴暗|惊悚|suspense|tense|dark/i.test(description) ? "悬疑"
    : /轻快|活泼|欢快|节奏强|upbeat|energetic|playful/i.test(description) ? "轻快"
    : /温暖|宁静|治愈|舒缓|calm|warm|soft|gentle/i.test(description) ? "温暖"
    : analysis.light < .29 ? "悬疑" : analysis.pace > .35 ? "轻快" : "温暖";
  const requestedTempo = Number(/\b(\d{2,3})\s*bpm\b/i.exec(description)?.[1]);
  const audio = new OfflineAudioContext(2, Math.ceil(seconds * sampleRate), sampleRate);
  const { bpm: baseTempo, root, steps, progression, wave } = soundtrackStyles[style];
  const strings = /弦乐|小提琴|大提琴|strings?|violin|cello/i.test(description);
  const piano = /钢琴|琴键|piano/i.test(description);
  const synthetic = /合成器|电子|synth|electronic/i.test(description);
  const lead: OscillatorType = piano ? "sine" : strings ? "triangle" : synthetic ? "square" : wave;
  const bpm = Number.isFinite(requestedTempo) ? Math.max(45, Math.min(175, requestedTempo))
    : Math.round((referenceTempo ?? baseTempo) + (analysis.pace - .28) * 32);
  const output = audio.createGain();
  output.gain.setValueAtTime(0.01, 0);
  output.gain.linearRampToValueAtTime(0.83, Math.min(0.4, seconds / 3));
  output.gain.setValueAtTime(0.83, Math.max(seconds / 3, seconds - 1.1));
  output.gain.linearRampToValueAtTime(0, seconds);
  output.connect(audio.destination);
  const shift = crypto.getRandomValues(new Uint8Array(1))[0]! % 5 - 2;
  const frequency = (degree: number, octave = 0) => 440 * 2 ** ((root + shift + octave * 12 + (steps[degree % 7] ?? 0) + 12 * Math.floor(degree / 7) - 69) / 12);
  function note(degree: number, start: number, length: number, gain: number, octave: number, pan: number, type: OscillatorType, limit = seconds) {
    if (start >= limit) return;
    const end = Math.min(start + length, limit);
    if (end - start < .018) return;
    const attack = Math.min(strings ? .21 : piano ? .018 : .075, (end - start) / 3);
    const oscillator = audio.createOscillator();
    const envelope = audio.createGain();
    const stereo = audio.createStereoPanner();
    stereo.pan.value = pan;
    oscillator.type = type;
    oscillator.frequency.value = frequency(degree, octave);
    envelope.gain.setValueAtTime(0.0001, start);
    envelope.gain.exponentialRampToValueAtTime(gain, start + attack);
    envelope.gain.exponentialRampToValueAtTime(0.0001, end);
    oscillator.connect(envelope).connect(stereo).connect(output);
    oscillator.start(start);
    oscillator.stop(end);
  }
  let bar = 0;
  let cueIndex = 0;
  const anchors = [0, ...analysis.cuts, seconds];
  for (let section = 0; section < anchors.length - 1; section++) {
    const boundary = anchors[section]!;
    const end = anchors[section + 1]!;
    if (section > 0) {
      note(0, boundary, .42, .17, -2, 0, "sine", end);
      note(4, boundary + .035, .26, .10, 0, .31, "triangle", end);
    }
    let start = boundary;
    while (start < end - .018) {
      while ((analysis.cues[cueIndex + 1]?.time ?? Infinity) <= start) cueIndex++;
      const cue = analysis.cues[cueIndex];
      const motion = cue?.activity ?? 0;
      const brightness = cue?.brightness ?? analysis.light;
      const beat = 60 / (bpm + motion * 27);
      const chord = progression[bar % progression.length] ?? 0;
      const phraseEnd = Math.min(end, start + beat * 4);
      const harmony = .76 + brightness * .36;
      for (const [degree, pan] of [[0, 0], [2, -0.32], [4, 0.32]] as const) {
        note(chord + degree, start, beat * 4, (degree === 0 ? .117 : .064) * harmony, -1, pan, "sine", phraseEnd);
      }
      const melody = motion > .17 || style === "轻快"
        ? [[0, 0], [.75, 2], [1.5, 4], [2, 2], [2.5, 4], [3.25, 6]] as const
        : [[0, 0], [1.5, 2], [3, 4]] as const;
      for (const [step, degree] of melody) {
        const octave = brightness > .53 && (degree >= 4 || bar % 4 === 2) ? 1 : 0;
        const position = start + step * beat;
        note(chord + degree, position, beat * (strings ? 2.1 : motion > .17 ? .95 : 1.6), .09 + motion * .08, octave, step % 2 ? .23 : -.23, lead, phraseEnd);
        if (piano || (cue?.saturation ?? 0) > .2) note(chord + degree, position, beat * .42, .019, octave + 1, .38, "sine", phraseEnd);
      }
      if (motion > .21) note(chord, start + beat * 2, beat * .44, .09 + motion * .1, -2, 0, "triangle", phraseEnd);
      start = phraseEnd;
      bar++;
    }
  }
  const result = await audio.startRendering();
  const directory = await join(await appDataDir(), "short-drama-soundtracks", crypto.randomUUID());
  await mkdir(directory, { recursive: true });
  const name = `${style}配乐`;
  const path = await join(directory, `${name}.wav`);
  await writeFile(path, encodeWav(result));
  return { path, name, seconds: result.duration, style, sampleRate,
    picture: { frames: analysis.frames, clips: analysis.scenes, accents: analysis.cuts, bpm } };
}
