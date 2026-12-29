import { backendErrorMessage, generationClient, textGenerationClient, type PromptMultimodalInput } from "../../lib/backend";
import { supportsTextVideoAudio } from "../../lib/canvasModelCapabilities";
import { isVideoPreparationActive, videoPreparationClient, type VideoPreparationJob, type VideoPreparationProbe } from "../../lib/videoPreparation";
import { sampleVideoRhythm } from "../workspace/canvasVideoFrames";
import { isLiveStatus } from "./createModel";
import { stageMotionContactSheet } from "./createToolFiles";
import { toolMediaSrc } from "./CreateToolPreview";
import { productionDefinitions } from "./shortDramaModel";
import { referenceTargetOf, type CreateModelOption, type CreateReference } from "./useCreateSession";

export const remakeLimits = { count: 200, minSeconds: 5, maxSeconds: 300, totalSeconds: 250 * 60, maxBytes: 500 * 1024 * 1024 } as const;
const minimumClipSeconds = 4;
const maximumClipSeconds = 15;
// Leave room for the JSON envelope under the upstream's 64 MB Base64 request limit.
const maxInlineVideoBytes = 47_000_000;

export interface RemakeRange {
  readonly label: string;
  readonly start: number;
  readonly end: number;
}

export interface RemakeRun {
  readonly requestId: string;
  readonly taskId?: string;
  readonly output?: string;
  readonly error?: string;
}

export interface RemakeEpisode {
  readonly id: string;
  readonly name?: string;
  readonly reference: CreateReference;
  readonly probe?: VideoPreparationProbe;
  readonly analysisPreview?: CreateReference;
  readonly ranges?: readonly RemakeRange[];
  readonly analysis?: RemakeRun;
  readonly script?: RemakeRun;
}

export interface DramaRemake {
  readonly episodes: readonly RemakeEpisode[];
  readonly locked: boolean;
  readonly analysisModelKey?: string;
  readonly materialMode?: "frames" | "video";
  readonly generationMode?: "reference" | "ordinary";
  readonly motionProviderId?: string;
  readonly localization?: RemakeRun;
}

export function remakeEpisodes(references: readonly CreateReference[]): RemakeEpisode[] {
  return references.map(reference => ({ id: crypto.randomUUID(), name: reference.name.replace(/\.[^.]+$/, ""), reference }));
}

export async function pickRemakeFiles(multiple = true): Promise<CreateReference[]> {
  const { open } = await import("@tauri-apps/plugin-dialog");
  const result = await open({ title: "上传原片", multiple, filters: [{ name: "原片视频", extensions: ["mp4", "mov"] }] });
  return readRemakeFiles(typeof result === "string" ? [result] : result ?? []);
}

export async function readRemakeFiles(paths: readonly string[]): Promise<CreateReference[]> {
  if (paths.length > remakeLimits.count) throw new Error(`单个项目最多 ${remakeLimits.count} 集原片。`);
  const { stat } = await import("@tauri-apps/plugin-fs");
  return Promise.all(paths.map(async path => {
    const name = path.split(/[\\/]/).at(-1) || path;
    if (!/\.(mp4|mov)$/i.test(path)) throw new Error(`《${name}》不属于 MP4 或 MOV 视频。`);
    if ((await stat(path)).size > remakeLimits.maxBytes) throw new Error(`《${name}》超过 500 MB。`);
    return { kind: "local_file", mediaType: "video", name, path };
  }));
}

export function planRemakeRanges(duration: number, cuts: readonly number[]): RemakeRange[] {
  const ranges: RemakeRange[] = [];
  let start = 0;
  while (start < duration) {
    const remaining = duration - start;
    const target = start + remaining / Math.ceil(remaining / maximumClipSeconds);
    const end = remaining <= maximumClipSeconds ? duration :
      cuts.filter(cut => cut >= start + minimumClipSeconds && cut <= start + maximumClipSeconds &&
        duration - cut >= minimumClipSeconds && Math.abs(cut - target) <= 2).at(-1) ?? target;
    ranges.push({ label: `片段 ${String(ranges.length + 1).padStart(2, "0")}`, start, end });
    start = end;
  }
  return ranges;
}

export async function measureRemakeSource(reference: CreateReference): Promise<VideoPreparationProbe> {
  if (reference.mediaType !== "video" || reference.kind === "local_file" && !/\.(mp4|mov)$/i.test(reference.path ?? "")) {
    throw new Error("转绘原片支持 MP4 或 MOV 视频。");
  }
  const probe = await videoPreparationClient.probe(referenceTargetOf(reference));
  if (probe.durationSeconds < remakeLimits.minSeconds || probe.durationSeconds > remakeLimits.maxSeconds + .001) {
    throw new Error(`《${reference.name}》时长为 ${probe.durationSeconds.toFixed(2)} 秒。单个原片需为 5–300 秒。`);
  }
  return probe;
}

export async function prepareRemakeClip(episode: RemakeEpisode, range: RemakeRange, proxy = false): Promise<CreateReference> {
  const probe = episode.probe ?? await measureRemakeSource(episode.reference);
  const width = probe.width;
  const height = probe.height;
  const scale = Math.min(1, 640 / Math.max(width, height));
  const name = `${episode.reference.name.replace(/\.[^.]+$/, "")} · ${range.label}`;
  const job = await videoPreparationClient.start({
    source: referenceTargetOf(episode.reference), sourceIdentity: probe.sourceIdentity,
    operation: "clip_video", name, startSeconds: range.start, endSeconds: range.end,
    ...(proxy && scale < 1 ? { resize: { width: Math.max(2, Math.floor(width * scale / 2) * 2),
      height: Math.max(2, Math.floor(height * scale / 2) * 2) } } : {}),
  });
  const output = await waitForRemakePreparation(job);
  return { kind: "local_file", path: output.path, name, mediaType: "video" };
}

export async function waitForRemakePreparation(job: VideoPreparationJob) {
  const deadline = Date.now() + 150_000;
  while (isVideoPreparationActive(job) && Date.now() < deadline) {
    await new Promise(resolve => window.setTimeout(resolve, 500));
    job = await videoPreparationClient.get(job.jobId);
  }
  if (job.status !== "completed" || !job.output?.path) {
    throw new Error(job.error || "原片片段尚未准备完成。请检查本机视频处理记录。");
  }
  return job.output;
}

export async function measureRemakeRanges(episode: RemakeEpisode): Promise<{ ranges: RemakeRange[]; analysisPreview?: CreateReference }> {
  const duration = episode.probe?.durationSeconds ?? (await measureRemakeSource(episode.reference)).durationSeconds;
  let analysisPreview = episode.analysisPreview;
  const readCuts = async (source: CreateReference) => {
    const src = toolMediaSrc(source);
    if (!src) throw new Error("无法预览原片。");
    const frames = await sampleVideoRhythm(src, 0, duration, AbortSignal.timeout(18_000));
    return frames.filter(frame => frame.cut).map(frame => frame.time);
  };
  let cuts: number[];
  try {
    cuts = await readCuts(analysisPreview ?? episode.reference);
  } catch {
    // WebView cannot decode all the codecs supported by MP4 and MOV containers.
    analysisPreview = await prepareRemakeClip(episode, { label: "解析原片", start: 0, end: duration }, true);
    cuts = await readCuts(analysisPreview).catch(() => []);
  }
  return { ranges: planRemakeRanges(duration, cuts), ...(analysisPreview ? { analysisPreview } : {}) };
}

export async function remakeAnalysisMaterial(episode: RemakeEpisode, ranges: readonly RemakeRange[], mode: DramaRemake["materialMode"], id: string, model: CreateModelOption) {
  const probe = mode === "video" ? episode.probe ?? await measureRemakeSource(episode.reference) : undefined;
  if (probe && supportsTextVideoAudio(model.adapterId ?? "", model.remoteModelId)) {
    const { stat } = await import("@tauri-apps/plugin-fs");
    const originalPath = episode.reference.kind === "local_file" ? episode.reference.path : undefined;
    const completeMp4 = originalPath && /\.mp4$/i.test(originalPath) && (await stat(originalPath)).size <= maxInlineVideoBytes
      ? originalPath : (episode.analysisPreview ?? await prepareRemakeClip(episode,
        { label: "完整原片解析", start: 0, end: probe.durationSeconds }, true)).path;
    if (completeMp4 && (await stat(completeMp4)).size <= maxInlineVideoBytes) {
      const inputs: PromptMultimodalInput[] = [{ localPath: completeMp4, displayName: `完整原片（${probe.durationSeconds.toFixed(2)} 秒）`,
        kind: "video", mimeType: "video/mp4" }];
      return { inputs, completeVideo: true, audioPresent: probe.audioStreams.length > 0 };
    }
  }
  const src = toolMediaSrc(episode.analysisPreview ?? episode.reference);
  if (!src) throw new Error("无法读取原片画面，请从本机重新选取视频。");
  const inputs: PromptMultimodalInput[] = [];
  for (const [index, range] of ranges.entries()) {
    const staged = await stageMotionContactSheet(src, `${id}-${index}`, range);
    inputs.push({ ...staged.reference, displayName: `${range.label} ${range.start.toFixed(2)}–${range.end.toFixed(2)} 秒` });
  }
  if (probe?.audioStreams.length) {
    const job = await videoPreparationClient.start({
      source: referenceTargetOf(episode.reference), sourceIdentity: probe.sourceIdentity,
      operation: "extract_audio", format: "speech_wav", name: "原片对白", startSeconds: 0, endSeconds: probe.durationSeconds,
    });
    const output = await waitForRemakePreparation(job);
    inputs.push({ localPath: output.path, displayName: "原片完整音轨（从 0 秒开始）", kind: "audio", mimeType: "audio/wav" });
    return { inputs, completeVideo: false, audioPresent: true };
  }
  return { inputs, completeVideo: false, audioPresent: false };
}

export function renderRemakeRanges(ranges: readonly RemakeRange[]) {
  return ranges.map(range => `${range.label} ${range.start.toFixed(3)}–${range.end.toFixed(3)} 秒`).join("\n");
}

export function readRemakeScript(output: string) {
  const heading = /^#{1,2}[ \t]+剧本正文[：:]?[ \t]*$/m.exec(output);
  if (!heading) return "";
  const rest = output.slice(heading.index + heading[0].length).trim();
  const assetHeading = /^#{1,3}[ \t]+(?:制作资产库|分镜|角色[：:]|场景[：:]|道具[：:]|镜头[：:])/m.exec(rest);
  return rest.slice(0, assetHeading?.index ?? rest.length).trim();
}

export function makeRemakePlan(output: string, ranges: readonly RemakeRange[]): string {
  const shots = new Map(productionDefinitions(output).filter(row => row.kind === "镜头").map(row => [row.name, row.prompt]));
  if (ranges.some(range => !shots.get(range.label))) throw new Error("模型未给出全部片段的内容，请核对原片或更换解析模型后重试。");
  return ranges.map(range => `## 镜头：${range.label}\n时长：${Number((range.end - range.start).toFixed(1))} 秒\n${shots.get(range.label)}`).join("\n\n");
}

export async function submitRemakeText(canvasId: string, run: RemakeRun, model: CreateModelOption, userPrompt: string,
  multimodalInputs?: readonly PromptMultimodalInput[]) {
  const recovered = await findRemakeTaskId(canvasId, run.requestId);
  if (recovered) return recovered;
  return textGenerationClient.start({ canvasId, sourceNodeId: run.requestId, providerConnectionId: model.providerConnectionId,
    modelDefinitionId: model.modelDefinitionId, userPrompt, ...(multimodalInputs ? { multimodalInputs } : {}),
  });
}

export async function findRemakeTaskId(canvasId: string, requestId: string) {
  return (await generationClient.list({ canvasId, sourceNodeId: requestId, limit: 1 })).items[0]?.id;
}

export async function pollRemakeText(canvasId: string, run: RemakeRun): Promise<RemakeRun | undefined> {
  const taskId = run.taskId ?? await findRemakeTaskId(canvasId, run.requestId);
  if (!taskId) return { ...run, error: "未找到此次提交的任务。请检查生成记录后重新发起。" };
  const progress = await generationClient.getProgress(taskId);
  if (isLiveStatus(progress.summary.status)) return run.taskId ? undefined : { ...run, taskId };
  const output = progress.textOutput?.optimizedPrompt?.trim() || progress.textOutput?.rawModelOutput?.trim();
  if (output && progress.summary.status === "succeeded") return { ...run, taskId, output };
  const error = progress.finalError ? backendErrorMessage(progress.finalError) : "模型没有返回可用内容。";
  return { ...run, taskId, error };
}
