import * as v from "valibot";
import {
  backendErrorMessage,
  generationClient,
  textGenerationClient,
  toMediaSrc,
  type MediaReferenceTarget,
  type ProviderCatalogEntry,
} from "../../lib/backend";
import { invokeDesktop } from "../../lib/ipc";
import {
  DOUBAO_TTS_REQUEST_PROFILE,
  GATEWAY_TTS_REQUEST_PROFILE,
  speechRequestProfile,
} from "../../lib/providerAdapters";
import {
  isVideoPreparationActive,
  videoPreparationClient,
  type VideoPreparationProbe,
} from "../../lib/videoPreparation";
import {
  AUDIO_STUDIO_LANGUAGES,
  ATLAS_SEED_AUDIO_PROFILE,
  audioModelKey,
  audioStudioModels,
  ELEVEN_SPEECH_PROFILE,
} from "./audioStudio";
import type { NodeModelSelection } from "./workspaceModel";

export interface DubbingLanguageOption {
  readonly code: string;
  readonly label: string;
  readonly flag: string;
}

const LANGUAGE_FLAGS: Readonly<Record<string, string>> = {
  zh: "🇨🇳",
  en: "🇺🇸",
  ja: "🇯🇵",
  ko: "🇰🇷",
  "es-MX": "🇲🇽",
  de: "🇩🇪",
  fr: "🇫🇷",
  "pt-BR": "🇧🇷",
  th: "🇹🇭",
  id: "🇮🇩",
  vi: "🇻🇳",
  ms: "🇲🇾",
  ar: "🇸🇦",
  "es-ES": "🇪🇸",
  "pt-PT": "🇵🇹",
  fil: "🇵🇭",
  it: "🇮🇹",
  ru: "🇷🇺",
  nl: "🇳🇱",
  pl: "🇵🇱",
  tr: "🇹🇷",
};

export const DUBBING_LANGUAGES: readonly DubbingLanguageOption[] = AUDIO_STUDIO_LANGUAGES.map((item) => ({
  code: item.value,
  label: item.label,
  flag: LANGUAGE_FLAGS[item.value] ?? "🌐",
}));

export interface DubbingCue {
  readonly start: number;
  readonly end: number;
  readonly text: string;
}

export interface DubbingTextModelOption {
  readonly key: string;
  readonly providerId: string;
  readonly modelDefinitionId: string;
  readonly label: string;
}

export interface DubbingSpeechModelOption {
  readonly key: string;
  readonly providerId: string;
  readonly modelDefinitionId: string;
  readonly label: string;
  readonly profile: string;
  readonly usesDirectTts: boolean;
  readonly supportsVoiceClone: boolean;
  readonly usesDoubaoVoices: boolean;
  readonly usesProviderVoices: boolean;
}

const speechVoiceSchema = v.object({
  id: v.string(),
  name: v.string(),
  language: v.string(),
  engine: v.string(),
});

const synthesizedSpeechSchema = v.object({
  path: v.string(),
  mimeType: v.string(),
  durationSeconds: v.number(),
  voiceId: v.string(),
  requestSignature: v.string(),
  subtitlePath: v.nullish(v.string()),
});

const dubbedVideoSchema = v.object({
  path: v.string(),
  durationSeconds: v.number(),
  requestSignature: v.string(),
  videoSignature: v.string(),
});

export type DoubaoSpeechVoice = v.InferOutput<typeof speechVoiceSchema>;
export type DubbedVideoResult = v.InferOutput<typeof dubbedVideoSchema>;

export function listDubbingTextModels(
  catalog: readonly ProviderCatalogEntry[],
): readonly DubbingTextModelOption[] {
  const all = catalog.flatMap(({ provider, models }) =>
    !provider.enabled || provider.paused
      ? []
      : models
          .filter((model) => model.operations.includes("text_generation"))
          .map((model) => ({
            key: `${provider.id}::${model.definitionId}`,
            providerId: provider.id,
            modelDefinitionId: model.definitionId,
            label: `${model.displayName} · ${provider.displayName}`,
            remoteModelId: model.remoteModelId,
          })),
  );
  const filtered = all.filter((item) => !/(?:image|tts|live)/i.test(item.remoteModelId));
  return (filtered.length ? filtered : all).map(({ remoteModelId: _ignored, ...rest }) => rest);
}

export function preferredDubbingTextModel(
  options: readonly DubbingTextModelOption[],
  preferred?: NodeModelSelection,
): DubbingTextModelOption | undefined {
  if (preferred?.providerId && preferred.modelDefinitionId) {
    const match = options.find(
      (item) =>
        item.providerId === preferred.providerId &&
        item.modelDefinitionId === preferred.modelDefinitionId,
    );
    if (match) return match;
  }
  return options[0];
}

export function listDubbingSpeechModels(
  catalog: readonly ProviderCatalogEntry[],
): readonly DubbingSpeechModelOption[] {
  return audioStudioModels(catalog, "speech", "instrumental")
    .map((item) => {
      const profile = speechRequestProfile(item.model.operationSchema) ?? "";
      return {
        key: audioModelKey(item.selection),
        providerId: item.selection.providerId,
        modelDefinitionId: item.selection.modelDefinitionId,
        label: `${item.label} · ${item.provider.displayName}`,
        profile,
        usesDirectTts:
          profile === DOUBAO_TTS_REQUEST_PROFILE || profile === GATEWAY_TTS_REQUEST_PROFILE,
        supportsVoiceClone: profile === GATEWAY_TTS_REQUEST_PROFILE,
        usesDoubaoVoices: profile === DOUBAO_TTS_REQUEST_PROFILE,
        usesProviderVoices: profile === ELEVEN_SPEECH_PROFILE,
      };
    })
    .filter((item) => item.profile !== ATLAS_SEED_AUDIO_PROFILE);
}

export async function listDoubaoSpeechVoices(
  providerConnectionId: string,
  modelDefinitionId: string,
): Promise<readonly DoubaoSpeechVoice[]> {
  return invokeDesktop("list_speech_voices", v.array(speechVoiceSchema), {
    command: { providerConnectionId, modelDefinitionId },
  });
}

const pause = (ms: number, signal?: AbortSignal) =>
  new Promise<void>((resolve, reject) => {
    if (signal?.aborted) {
      reject(signal.reason ?? new DOMException("Aborted", "AbortError"));
      return;
    }
    const timer = window.setTimeout(() => {
      signal?.removeEventListener("abort", onAbort);
      resolve();
    }, ms);
    const onAbort = () => {
      window.clearTimeout(timer);
      reject(signal?.reason ?? new DOMException("Aborted", "AbortError"));
    };
    signal?.addEventListener("abort", onAbort, { once: true });
  });

export async function extractDubbingReferenceAudio(
  source: MediaReferenceTarget,
  probe: VideoPreparationProbe,
  signal: AbortSignal,
): Promise<string> {
  const stream = probe.audioStreams[0];
  if (!stream) throw new Error("源视频不含音轨，无法提取音色参考音频。");
  const endSeconds = Math.min(probe.durationSeconds, 20);
  let job = await videoPreparationClient.start({
    source,
    sourceIdentity: probe.sourceIdentity,
    name: "翻配音色参考",
    operation: "extract_audio",
    startSeconds: 0,
    ...(endSeconds < probe.durationSeconds - 0.05 ? { endSeconds } : {}),
    audioStreamIndex: stream.index,
    format: "wav",
  });
  const cancel = () => {
    void videoPreparationClient.cancel(job.jobId).catch(() => {});
  };
  signal.addEventListener("abort", cancel, { once: true });
  try {
    while (isVideoPreparationActive(job)) {
      signal.throwIfAborted();
      await pause(600, signal);
      job = await videoPreparationClient.get(job.jobId);
    }
  } finally {
    signal.removeEventListener("abort", cancel);
    if (signal.aborted && isVideoPreparationActive(job)) cancel();
  }
  signal.throwIfAborted();
  if (job.status !== "completed" || !job.output?.path) {
    throw new Error(job.error ?? "提取原声音色参考失败。");
  }
  return job.output.path;
}

export async function translateDubbingCues({
  canvasId,
  sourceNodeId,
  model,
  cues,
  targetLanguage,
  videoDuration,
  signal,
}: {
  readonly canvasId: string;
  readonly sourceNodeId: string;
  readonly model: DubbingTextModelOption;
  readonly cues: readonly DubbingCue[];
  readonly targetLanguage: DubbingLanguageOption;
  readonly videoDuration: number;
  readonly signal: AbortSignal;
}): Promise<readonly DubbingCue[]> {
  const payload = cues.map((cue, index) => ({
    index,
    start: Number(cue.start.toFixed(2)),
    end: Number(cue.end.toFixed(2)),
    text: cue.text,
  }));
  const userPrompt = [
    `You are a professional video dubbing translator.`,
    `Translate every item in the following JSON array into natural spoken ${targetLanguage.label} (BCP-47: ${targetLanguage.code}).`,
    `Keep each translated line concise so it can be spoken comfortably within its [start, end] time window and the total video duration (${videoDuration.toFixed(2)}s).`,
    `Preserve the exact item count and index order. Do not add notes, stage directions, or speaker labels.`,
    `Output ONLY a valid JSON array of objects with numeric "index" and string "text".`,
    JSON.stringify(payload),
  ].join("\n");

  const taskId = await textGenerationClient.start({
    canvasId,
    sourceNodeId,
    providerConnectionId: model.providerId,
    modelDefinitionId: model.modelDefinitionId,
    userPrompt,
  });
  const cancel = () => {
    void generationClient.cancel(taskId).catch(() => {});
  };
  signal.addEventListener("abort", cancel, { once: true });
  try {
    for (;;) {
      signal.throwIfAborted();
      const task = await generationClient.getProgress(taskId);
      if (task.textOutput) {
        const raw = task.textOutput.optimizedPrompt.trim().replace(/^```(?:json)?\s*|\s*```$/gi, "");
        let parsed: unknown;
        try {
          parsed = JSON.parse(raw);
        } catch {
          throw new Error(`翻译为「${targetLanguage.label}」返回格式无效。`);
        }
        if (!Array.isArray(parsed) || parsed.length !== cues.length) {
          throw new Error(`翻译为「${targetLanguage.label}」返回的片段数量不匹配。`);
        }
        const byIndex = new Map<number, string>();
        for (const item of parsed) {
          if (
            !item ||
            typeof item !== "object" ||
            !("index" in item) ||
            !("text" in item) ||
            typeof item.index !== "number" ||
            typeof item.text !== "string"
          ) {
            throw new Error(`翻译为「${targetLanguage.label}」返回条目格式无效。`);
          }
          byIndex.set(item.index, item.text.trim());
        }
        return cues.map((cue, index) => {
          const text = byIndex.get(index) ?? "";
          if (!text) throw new Error(`翻译为「${targetLanguage.label}」第 ${index + 1} 段为空。`);
          return { start: cue.start, end: cue.end, text };
        });
      }
      if (["failed", "cancelled", "succeeded", "interrupted", "unknown"].includes(task.summary.status)) {
        throw new Error(
          task.finalError ? backendErrorMessage(task.finalError) : `翻译为「${targetLanguage.label}」失败。`,
        );
      }
      await pause(750, signal);
    }
  } finally {
    signal.removeEventListener("abort", cancel);
    if (signal.aborted) cancel();
  }
}

function measureLocalAudioDuration(path: string, signal: AbortSignal): Promise<number> {
  return new Promise((resolve, reject) => {
    if (signal.aborted) {
      reject(signal.reason ?? new DOMException("Aborted", "AbortError"));
      return;
    }
    const audio = new Audio();
    audio.preload = "metadata";
    const cleanup = () => {
      window.clearTimeout(timer);
      signal.removeEventListener("abort", onAbort);
      audio.onloadedmetadata = null;
      audio.onerror = null;
      audio.src = "";
    };
    const onAbort = () => {
      cleanup();
      reject(signal.reason ?? new DOMException("Aborted", "AbortError"));
    };
    const timer = window.setTimeout(() => {
      cleanup();
      reject(new Error("读取合成配音时长超时。"));
    }, 15_000);
    signal.addEventListener("abort", onAbort, { once: true });
    audio.onloadedmetadata = () => {
      const duration = audio.duration;
      cleanup();
      if (!Number.isFinite(duration) || duration <= 0) {
        reject(new Error("合成配音时长无效。"));
      } else {
        resolve(duration);
      }
    };
    audio.onerror = () => {
      cleanup();
      reject(new Error("无法读取合成配音音频元数据。"));
    };
    audio.src = toMediaSrc(path);
  });
}

export async function synthesizeDubbingCue({
  canvasId,
  sourceNodeId,
  model,
  text,
  voiceId,
  languageCode,
  referenceAudioPath,
  speechRate,
  signal,
}: {
  readonly canvasId: string;
  readonly sourceNodeId: string;
  readonly model: DubbingSpeechModelOption;
  readonly text: string;
  readonly voiceId: string;
  readonly languageCode: string;
  readonly referenceAudioPath?: string | undefined;
  readonly speechRate?: number | undefined;
  readonly signal: AbortSignal;
}): Promise<{ readonly path: string; readonly durationSeconds: number }> {
  signal.throwIfAborted();
  if (model.usesDirectTts) {
    const audioConfig = model.supportsVoiceClone
      ? { format: "wav", ...(speechRate !== undefined ? { speechRate } : {}) }
      : undefined;
    const result = await invokeDesktop("synthesize_speech", synthesizedSpeechSchema, {
      command: {
        requestId: crypto.randomUUID(),
        providerConnectionId: model.providerId,
        modelDefinitionId: model.modelDefinitionId,
        text,
        voiceId: voiceId.trim(),
        ...(audioConfig !== undefined ? { audioConfig } : {}),
        ...(model.supportsVoiceClone && referenceAudioPath ? { referenceAudioPath } : {}),
      },
    });
    signal.throwIfAborted();
    return { path: result.path, durationSeconds: result.durationSeconds };
  }

  const taskId = crypto.randomUUID();
  await generationClient.start({
    clientTaskId: taskId,
    canvasId,
    sourceNodeId,
    operation: "speech_generation",
    providerConnectionId: model.providerId,
    modelDefinitionId: model.modelDefinitionId,
    outputName: "多语种翻配",
    generationCount: 1,
    prompt: [{ kind: "text", text }],
    parameters: {
      audio_tool: "speech",
      language: languageCode,
      ...(voiceId.trim() ? { audio_voice_ids: [voiceId.trim()] } : {}),
    },
  });
  const cancel = () => {
    void generationClient.cancel(taskId).catch(() => {});
  };
  signal.addEventListener("abort", cancel, { once: true });
  try {
    const deadline = Date.now() + 6 * 60_000;
    while (Date.now() < deadline) {
      signal.throwIfAborted();
      const progress = await generationClient.getProgress(taskId);
      const saved = progress.results.find(
        (item) => item.mediaType === "audio" && item.saveStatus === "succeeded" && item.finalPath,
      );
      if (saved?.finalPath) {
        const durationSeconds = await measureLocalAudioDuration(saved.finalPath, signal);
        return { path: saved.finalPath, durationSeconds };
      }
      const saving = progress.results.some(
        (item) => item.saveStatus === "pending" || item.saveStatus === "writing",
      );
      if (!["queued", "running"].includes(progress.summary.status) && !saving) {
        throw new Error(
          backendErrorMessage(progress.finalError ?? progress.results[0]?.error ?? "语音合成未返回音频。"),
        );
      }
      await pause(1_200, signal);
    }
    throw new Error("语音合成超时，请重试。");
  } finally {
    signal.removeEventListener("abort", cancel);
    if (signal.aborted) cancel();
  }
}

export type DubbingLayoutResult =
  | { readonly ok: true; readonly segments: readonly { readonly audioPath: string; readonly startSeconds: number }[] }
  | { readonly ok: false; readonly totalAudioDuration: number; readonly videoDuration: number };

/**
 * 排布配音片段，满足后端 compose_dubbed_video 的非重叠与视频总时长上限校验。
 */
export function layoutDubbingSegments(
  items: readonly { readonly start: number; readonly audioPath: string; readonly durationSeconds: number }[],
  videoDuration: number,
): DubbingLayoutResult {
  if (!items.length) {
    return { ok: false, totalAudioDuration: 0, videoDuration };
  }
  const gap = 0.01;
  const maxEnd = videoDuration + 0.015;
  const natural: { audioPath: string; startSeconds: number }[] = [];
  let cursor = 0;
  for (const item of items) {
    const startSeconds = Math.max(0, item.start, cursor);
    natural.push({ audioPath: item.audioPath, startSeconds });
    cursor = startSeconds + item.durationSeconds + gap;
  }
  const naturalEnd = cursor - gap;
  if (naturalEnd <= maxEnd) {
    return { ok: true, segments: natural };
  }

  const tightGap = 0.005;
  const totalAudioDuration =
    items.reduce((sum, item) => sum + item.durationSeconds, 0) + Math.max(0, items.length - 1) * tightGap;
  if (totalAudioDuration > maxEnd) {
    return { ok: false, totalAudioDuration, videoDuration };
  }
  const firstStart = Math.max(0, Math.min(items[0]!.start, Math.max(0, videoDuration - totalAudioDuration)));
  const packed: { audioPath: string; startSeconds: number }[] = [];
  let packedCursor = firstStart;
  for (const item of items) {
    packed.push({ audioPath: item.audioPath, startSeconds: packedCursor });
    packedCursor += item.durationSeconds + tightGap;
  }
  return { ok: true, segments: packed };
}

export async function composeDubbedVideoFile({
  sourcePath,
  segments,
  outputName,
}: {
  readonly sourcePath: string;
  readonly segments: readonly { readonly audioPath: string; readonly startSeconds: number }[];
  readonly outputName: string;
}): Promise<DubbedVideoResult> {
  return invokeDesktop("compose_dubbed_video", dubbedVideoSchema, {
    command: {
      requestId: crypto.randomUUID(),
      sourcePath,
      segments,
      outputName,
    },
  });
}
