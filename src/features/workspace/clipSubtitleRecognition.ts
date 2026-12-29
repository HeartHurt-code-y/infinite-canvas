import { backendErrorMessage, generationClient, textGenerationClient, type MediaReferenceTarget, type ProviderCatalogEntry } from "../../lib/backend";
import { isVideoPreparationActive, videoPreparationClient } from "../../lib/videoPreparation";
import type { ClipAgentModelChoice, ClipEdit, ClipOverlay } from "../../lib/videoClipEditing";
import { clipTimelineLayout } from "./clipTimelineLayout";

export interface SubtitleRecognizer {
  canvasId: string;
  sourceNodeId: string;
  providerConnectionId: string;
  modelDefinitionId: string;
  providerName: string;
}

export function selectClipSpeechRecognizer(catalog: readonly ProviderCatalogEntry[], selected: ClipAgentModelChoice, canvasId: string, sourceNodeId: string): SubtitleRecognizer | undefined {
  const audioModels = catalog.flatMap(({ provider, models }) => models.filter(model => model.operations.includes("text_generation") &&
    /(?:^|\/)gemini-(?:2\.[05]|3(?:\.[0-9]+)?)-(?:flash|pro)/i.test(model.remoteModelId) &&
    !/image|tts|live/i.test(model.remoteModelId)).map(model => ({ provider, model })));
  const choice = audioModels.find(({ provider, model }) => provider.id === selected.providerId &&
    model.definitionId === selected.modelDefinitionId) ?? audioModels[0];
  return choice && { canvasId, sourceNodeId, providerConnectionId: choice.provider.id,
    modelDefinitionId: choice.model.definitionId, providerName: choice.model.displayName };
}

const pause = () => new Promise<void>(resolve => window.setTimeout(resolve, 750));
const transcriptPrompt = `Transcribe only actual spoken words in the provided audio. Preserve the spoken language, never translate, and ignore music, singing and incidental sound. Split speech into natural subtitle cues of at most 6 seconds. Use start and end times in seconds from the beginning of the attached audio and do not invent speech. Output only a JSON array of objects with numeric start, numeric end, and string text. Return [] when there is no speech.`;

function subtitleCues(response: string, offset: number, duration: number): ClipOverlay[] {
  let value: unknown;
  try { value = JSON.parse(response.trim().replace(/^```(?:json)?\s*|\s*```$/gi, "")); }
  catch { throw new Error("字幕识别返回的时间码格式有误。"); }
  if (!Array.isArray(value)) throw new Error("字幕识别返回的时间码格式有误。");
  return value.flatMap((cue: unknown): ClipOverlay[] => {
    if (!cue || typeof cue !== "object" || !("start" in cue) || !("end" in cue) || !("text" in cue)
      || typeof cue.start !== "number" || !Number.isFinite(cue.start)
      || typeof cue.end !== "number" || !Number.isFinite(cue.end) || typeof cue.text !== "string") {
      throw new Error("字幕识别返回的时间码格式有误。");
    }
    const start = offset + Math.max(0, Math.min(duration, cue.start));
    const end = offset + Math.max(0, Math.min(duration, cue.end));
    const text = cue.text.trim().slice(0, 2000);
    return end - start >= 0.04 && text ? [{ id: crypto.randomUUID(), kind: "subtitle", text, start, end,
      x: 50, y: 88, size: 4.5, color: "#ffffff", background: false, bold: false }] : [];
  }).sort((a, b) => a.start - b.start);
}

async function recognizeAudio(config: SubtitleRecognizer, source: MediaReferenceTarget, start: number, end: number,
  offset: number, sourceIdentity: string, audioStreamIndex: number, signal: AbortSignal) {
  let extraction = await videoPreparationClient.start({ source, sourceIdentity, name: "字幕识别原声",
    operation: "extract_audio", startSeconds: start, endSeconds: end, audioStreamIndex, format: "wav" });
  const cancelExtraction = () => { void videoPreparationClient.cancel(extraction.jobId).catch(() => {}); };
  signal.addEventListener("abort", cancelExtraction, { once: true });
  try {
    while (isVideoPreparationActive(extraction)) {
      signal.throwIfAborted();
      await pause();
      extraction = await videoPreparationClient.get(extraction.jobId);
    }
  } finally {
    signal.removeEventListener("abort", cancelExtraction);
    if (signal.aborted && isVideoPreparationActive(extraction)) cancelExtraction();
  }
  signal.throwIfAborted();
  if (extraction.status !== "completed" || !extraction.output) throw new Error(extraction.error ?? "无法提取片段原声。");

  const taskId = await textGenerationClient.start({ canvasId: config.canvasId, sourceNodeId: config.sourceNodeId,
    providerConnectionId: config.providerConnectionId, modelDefinitionId: config.modelDefinitionId,
    userPrompt: `${transcriptPrompt}\nAudio duration: ${(end - start).toFixed(3)} seconds.`,
    multimodalInputs: [{ kind: "audio", localPath: extraction.output.path, mimeType: "audio/wav", displayName: "片段原声.wav" }] });
  const cancelTask = () => { void generationClient.cancel(taskId).catch(() => {}); };
  signal.addEventListener("abort", cancelTask, { once: true });
  try {
    for (;;) {
      signal.throwIfAborted();
      const task = await generationClient.getProgress(taskId);
      if (task.textOutput) return subtitleCues(task.textOutput.optimizedPrompt, offset, end - start);
      if (["failed", "cancelled", "succeeded", "interrupted", "unknown"].includes(task.summary.status)) {
        throw new Error(task.finalError ? backendErrorMessage(task.finalError) : "字幕识别没有返回有效结果。");
      }
      await pause();
    }
  } finally {
    signal.removeEventListener("abort", cancelTask);
    if (signal.aborted) cancelTask();
  }
}

export async function recognizeClipSubtitles(config: SubtitleRecognizer, clips: readonly ClipEdit[], signal: AbortSignal,
  progress: (finished: number) => void) {
  const result: ClipOverlay[] = [];
  const lane = clipTimelineLayout(clips);
  for (const item of lane) {
    signal.throwIfAborted();
    const { clip } = item;
    if (clip.target.kind === "url") throw new Error("请先将该视频保存到素材库，再识别字幕。");
    const source: MediaReferenceTarget = clip.target;
    const probe = await videoPreparationClient.probe(source);
    const stream = probe.audioStreams[0];
    if (stream) {
      for (let start = clip.start; clip.end - start >= 0.04; start += 30) {
        result.push(...await recognizeAudio(config, source, start, Math.min(clip.end, start + 30),
          item.start + start - clip.start, probe.sourceIdentity, stream.index, signal));
      }
    }
    progress(item.index + 1);
  }
  return result;
}
