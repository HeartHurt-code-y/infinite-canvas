import type { ExplicitMediaInput, MediaReferenceTarget, PromptSegment, ProviderCatalogEntry } from "./backend";
import { videoModelCapabilities } from "./canvasModelCapabilities";
import { sameMediaReferenceTarget } from "./promptReferenceTarget";
import { isVideoPreparationActive, videoPreparationClient } from "./videoPreparation";

export const CONTINUATION_MIN_SECONDS = 4;
export const CONTINUATION_MAX_SECONDS = 30;
export const CONTINUATION_PLACEHOLDER = "请输入需要续写的内容";
export const CONTINUATION_SOURCE_CHANGED = "源视频已变更，请重新选择续写片段。";
export const CONTINUATION_SOURCE_MISSING = "源视频已不可用，请重新选择续写片段。";

export interface ContinuationRange { readonly startSeconds: number; readonly endSeconds: number }

export interface VideoContinuationDraft extends ContinuationRange {
  readonly id: string;
  readonly sourceNodeKey: string;
  readonly edgeId: string;
  readonly target: MediaReferenceTarget;
  readonly sourceName: string;
  readonly sourceIdentity: string;
  readonly sourceDuration: number;
  readonly clipJobId?: string | undefined;
  readonly submission?: { readonly signature: string; readonly ids: readonly string[] } | undefined;
}

export function continuationRangeValid(range: ContinuationRange, duration: number) {
  const span = range.endSeconds - range.startSeconds;
  return Number.isFinite(duration) && Number.isFinite(span) && range.startSeconds >= 0 && range.endSeconds <= duration &&
    span >= CONTINUATION_MIN_SECONDS - 1e-8 && span <= CONTINUATION_MAX_SECONDS + 1e-8;
}

export function continuationRangeLabel(range: ContinuationRange) {
  const clock = (seconds: number) => `${String(Math.floor(seconds / 60)).padStart(2, "0")}:${String(seconds % 60).padStart(2, "0")}`;
  return `${clock(Math.floor(range.startSeconds))}-${clock(Math.ceil(range.endSeconds))}`;
}

export function continuationModelCatalog(providers: readonly ProviderCatalogEntry[]) {
  return providers.filter(entry => entry.provider.enabled && !entry.provider.paused).flatMap(entry => {
    const models = entry.models.filter(model => {
      const policy = videoModelCapabilities(entry.provider.adapterId, model.remoteModelId);
      return model.operations.includes("video_generation") && policy?.modes.includes("extend") && policy.inputKinds.includes("video");
    });
    return models.length ? [{ ...entry, models }] : [];
  });
}

export async function prepareContinuationClip(draft: VideoContinuationDraft, checkCurrent: () => void, onJob: (id: string) => void) {
  if (!continuationRangeValid(draft, draft.sourceDuration)) throw new Error(CONTINUATION_SOURCE_CHANGED);
  let job = draft.clipJobId ? await videoPreparationClient.get(draft.clipJobId) : undefined;
  checkCurrent();
  if (job && (job.operation !== "clip_video" || job.sourceIdentity !== draft.sourceIdentity ||
      job.startSeconds !== draft.startSeconds || job.endSeconds !== draft.endSeconds || !sameMediaReferenceTarget(job.source, draft.target))) {
    throw new Error(CONTINUATION_SOURCE_CHANGED);
  }
  if (job?.status === "completed") {
    const probe = await videoPreparationClient.probe(draft.target);
    checkCurrent();
    if (probe.sourceIdentity !== draft.sourceIdentity) throw new Error(CONTINUATION_SOURCE_CHANGED);
  } else if (job && !isVideoPreparationActive(job)) {
    job = await videoPreparationClient.retry(job.jobId);
  } else if (!job) {
    job = await videoPreparationClient.start({ source: draft.target, name: "续写前置视频", operation: "clip_video",
      sourceIdentity: draft.sourceIdentity, startSeconds: draft.startSeconds, endSeconds: draft.endSeconds });
    checkCurrent();
    onJob(job.jobId);
  }
  while (isVideoPreparationActive(job)) {
    checkCurrent();
    await new Promise<void>(resolve => window.setTimeout(resolve, 400));
    checkCurrent();
    job = await videoPreparationClient.get(job.jobId);
  }
  checkCurrent();
  if (job.status !== "completed" || job.output?.kind !== "video") {
    throw new Error(job.error ?? "续写片段准备失败，请检查源视频后重试。");
  }
  return job.output.path;
}

/** Replace only the frozen source instance; keep other video and mixed reference positions intact. */
export function continuationMaterials(draft: VideoContinuationDraft, path: string, prompt: readonly PromptSegment[], explicitMedia: readonly ExplicitMediaInput[]) {
  const isSource = (target: ExplicitMediaInput["target"]) => target.kind !== "url" &&
    target.canvasNodeKey === draft.sourceNodeKey && sameMediaReferenceTarget(target, draft.target);
  const source = explicitMedia.find(input => isSource(input.target));
  if (!source) throw new Error(CONTINUATION_SOURCE_MISSING);
  const target: MediaReferenceTarget = { kind: "local_file", path, mediaType: "video", canvasNodeKey: draft.sourceNodeKey };
  return {
    prompt: [
      { kind: "text", text: "对 " },
      { kind: "media_reference", mentionId: draft.id, target, displayNameSnapshot: draft.sourceName,
        typePosition: source.typePosition ?? 1, ...(source.contentIndex != null ? { contentIndex: source.contentIndex } : {}) },
      { kind: "text", text: "进行续写：" },
      ...prompt.map(segment => segment.kind === "media_reference" && isSource(segment.target) ? { ...segment, target } : segment),
    ] satisfies PromptSegment[],
    explicitMedia: explicitMedia.map(input => isSource(input.target) ? { ...input, target } : input),
  };
}
