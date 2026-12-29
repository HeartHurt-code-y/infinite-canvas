import * as v from "valibot";
import { invokeDesktop, invokeDesktopVoid } from "./ipc";
import type { MediaReferenceTarget } from "./backend";

const text = v.pipe(v.string(), v.nonEmpty());
const positive = v.pipe(v.number(), v.finite(), v.minValue(0));
const mode = v.picklist(["av", "vocals", "background"]);
export type AvSeparationMode = v.InferOutput<typeof mode>;
export const AV_SEPARATION_MODES: readonly { mode: AvSeparationMode; label: string }[] = [
  { mode: "av", label: "分离音视频" }, { mode: "vocals", label: "人声提取" }, { mode: "background", label: "背景音提取" },
];
const sourceBase = { mediaType: v.literal("video"), canvasNodeKey: v.exactOptional(v.nullable(text)) };
const sourceSchema = v.variant("kind", [
  v.object({ kind: v.literal("asset"), providerConnectionId: text, assetId: text, ...sourceBase }),
  v.object({ kind: v.literal("local_asset"), stagingJobId: text, ...sourceBase }),
  v.object({ kind: v.literal("local_base64_asset"), assetId: text, ...sourceBase }),
  v.object({ kind: v.literal("local_result"), generationTaskId: text, resultIndex: v.pipe(positive, v.integer()), ...sourceBase }),
  v.object({ kind: v.literal("local_file"), path: text, ...sourceBase }),
]);
const requestSchema = v.object({
  jobId: text, canvasId: text, sourceNodeKey: text, source: sourceSchema, name: text, mode,
  providerId: v.nullish(text),
});
const outputSchema = v.object({
  kind: v.picklist(["audio", "video"]), path: text, name: text, mimeType: text, durationSeconds: positive,
  width: v.nullish(positive), height: v.nullish(positive),
});
const jobSchema = v.object({
  ...requestSchema.entries,
  status: v.picklist(["preparing", "submitting", "running", "completed", "failed", "unknown", "interrupted"]),
  message: v.string(), createdAt: positive, sourceIdentity: text,
  remoteId: v.nullable(text), outputs: v.array(outputSchema), delivered: v.boolean(),
});
export type AvSeparationJob = v.InferOutput<typeof jobSchema>;
export interface StartAvSeparation {
  readonly jobId: string; readonly canvasId: string; readonly sourceNodeKey: string;
  readonly source: MediaReferenceTarget; readonly name: string; readonly mode: AvSeparationMode; readonly providerId?: string;
}
export function avSeparationActive(job: AvSeparationJob) {
  return ["preparing", "submitting", "running"].includes(job.status);
}
export const avSeparationClient = {
  start: (request: StartAvSeparation) => invokeDesktop("start_canvas_av_separation", jobSchema, { request: v.parse(requestSchema, request) }),
  list: (canvasId: string) => invokeDesktop("list_canvas_av_separations", v.array(jobSchema), { canvasId }),
  acknowledge: (jobId: string, canvasId: string) => invokeDesktopVoid("acknowledge_canvas_av_separation", { jobId, canvasId }),
  resume: (jobId: string, canvasId: string) => invokeDesktop("resume_canvas_av_separation", jobSchema, { jobId, canvasId }),
};
