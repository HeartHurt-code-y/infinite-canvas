import * as v from "valibot";
import { invokeDesktop } from "./ipc";
import type { MediaReferenceTarget } from "./backend";

export type DepthResolution = 480 | 720;
export interface VideoDepthDraft {
  readonly jobId: string;
  readonly sourceNodeKey: string;
  readonly source: MediaReferenceTarget;
  readonly resolution: DepthResolution;
  readonly aspectRatio: number;
}
export function depthNodeDimensions(aspectRatio: number) {
  const ratio = Number.isFinite(aspectRatio) && aspectRatio > 0 ? aspectRatio : 16 / 9;
  return ratio >= 1 ? { width: Math.round(350 * ratio), height: 350 } : { width: 350, height: Math.round(350 / ratio) };
}
const output = v.object({ kind: v.literal("video"), path: v.string(), name: v.string(), mimeType: v.string(),
  durationSeconds: v.number(), width: v.nullable(v.number()), height: v.nullable(v.number()) });
const job = v.object({ jobId: v.string(), attempt: v.number(), resolution: v.number(),
  status: v.picklist(["queued", "processing", "succeeded", "failed", "cancelled", "interrupted"]),
  stage: v.string(), progress: v.pipe(v.number(), v.finite(), v.minValue(0), v.maxValue(100)), message: v.string(),
  output: v.nullable(output), error: v.nullable(v.string()), updatedAt: v.number() });
export type VideoDepthJob = v.InferOutput<typeof job>;
export const depthActive = (value: VideoDepthJob | null) => value?.status === "queued" || value?.status === "processing";
export const videoDepthClient = {
  start(draft: VideoDepthDraft, retry = false) {
    return invokeDesktop("start_video_depth", job, { command: { jobId: draft.jobId, source: draft.source, resolution: draft.resolution }, retry });
  },
  get(jobId: string) { return invokeDesktop("get_video_depth", v.nullable(job), { jobId }); },
  cancel(jobId: string) { return invokeDesktop("cancel_video_depth", job, { jobId }); },
};
