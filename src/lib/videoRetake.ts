import * as v from "valibot";
import { invokeDesktop } from "./ipc";
import type { MediaReferenceTarget, PromptSegment, StartGenerationCommand } from "./backend";
import type { PromptContentDocumentV1, PromptContentItem } from "./promptContent";
import type { ModelParameterCapability, ModelParameterValue } from "./modelCapabilities";

export const RETAKE_RANGE_PREFIX = "retake-range:";
export const RETAKE_MAX_RANGES = 5;
export const RETAKE_MIN_RANGE = 4.1;
export const RETAKE_MAX_RANGE = 30;
export const RETAKE_WHOLE_PLACEHOLDER = "留空＝原样重跑一次；也可以写要改什么，例如：把黄色台灯换成白色台灯";
export interface RetakeRange { readonly id: string; readonly start: number; readonly end: number }
export interface VideoRetakeDraft {
  readonly sourceNodeKey: string;
  readonly target: MediaReferenceTarget;
  readonly sourceName: string;
  readonly sourceDuration: number;
  readonly sourceIdentity: string;
  readonly width: number;
  readonly height: number;
  readonly ranges: readonly RetakeRange[];
  readonly jobId?: string | undefined;
}
export const retakeTime = (seconds: number, end = false) => {
  const whole = Math.max(0, end ? Math.ceil(seconds - 1e-6) : Math.floor(seconds + 1e-6));
  return `${Math.floor(whole / 60).toString().padStart(2, "0")}:${(whole % 60).toString().padStart(2, "0")}`;
};
export const retakeRangeLabel = (range: RetakeRange) => `${retakeTime(range.start)}–${retakeTime(range.end, true)}`;
export function retakeSourceResolution(
  width: number, height: number, capability: ModelParameterCapability | undefined,
): ModelParameterValue | undefined {
  const shortEdge = Math.min(width, height);
  const levels = new Map([["4k", 2160], ["2k", 1440], ["hd", 720], ["sd", 480]]);
  const options = (capability?.options ?? []).flatMap(({ value }) => {
    const key = String(value).toLowerCase().trim();
    const pixels = levels.get(key) ?? Number(/^(\d+)p?$/.exec(key)?.[1]);
    return Number.isFinite(pixels) && pixels > 0 ? [{ value, pixels }] : [];
  }).sort((a, b) => a.pixels - b.pixels);
  return options.filter(option => option.pixels <= shortEdge).at(-1)?.value ?? options[0]?.value ?? capability?.defaultValue;
}
export const sortRetakeRanges = (ranges: readonly RetakeRange[]) => [...ranges].sort((a, b) => a.start - b.start || a.end - b.end);
const snap = (value: number) => Math.round(value * 10) / 10;
export function retakeGaps(ranges: readonly RetakeRange[], duration: number) {
  let cursor = 0;
  const gaps: { start: number; end: number }[] = [];
  for (const range of sortRetakeRanges(ranges)) {
    if (range.start > cursor + .01) gaps.push({ start: cursor, end: range.start });
    cursor = Math.max(cursor, range.end);
  }
  if (duration > cursor + .01) gaps.push({ start: cursor, end: duration });
  return gaps;
}
export function insertRetakeRange(ranges: readonly RetakeRange[], time: number, duration: number): readonly RetakeRange[] {
  if (ranges.length >= RETAKE_MAX_RANGES) return ranges;
  const gap = retakeGaps(ranges, duration).find(gap => time >= gap.start && time <= gap.end && gap.end - gap.start >= RETAKE_MIN_RANGE - 1e-6);
  if (!gap) return ranges;
  const length = Math.min(5, Math.floor((gap.end - gap.start) * 10 + 1e-6) / 10);
  const start = Math.round(Math.max(gap.start, Math.min(gap.end - length, snap(time - length / 2))) * 100) / 100;
  return sortRetakeRanges([...ranges, { id: crypto.randomUUID(), start, end: Math.round((start + length) * 100) / 100 }]);
}
export function resizeRetakeRange(ranges: readonly RetakeRange[], id: string, edge: "start" | "end", value: number, duration: number) {
  const sorted = sortRetakeRanges(ranges), index = sorted.findIndex(range => range.id === id), range = sorted[index];
  if (!range) return ranges;
  const min = edge === "start" ? Math.max(sorted[index - 1]?.end ?? 0, range.end - RETAKE_MAX_RANGE) : range.start + RETAKE_MIN_RANGE;
  const max = edge === "start" ? range.end - RETAKE_MIN_RANGE : Math.min(sorted[index + 1]?.start ?? duration, range.start + RETAKE_MAX_RANGE);
  if (max < min) return ranges;
  const next = { ...range, [edge]: Math.round(Math.max(min, Math.min(max, snap(value))) * 100) / 100 };
  return sorted.map(item => item.id === id ? next : item);
}
export function retakeRangeIssue(ranges: readonly RetakeRange[], duration: number): string | null {
  if (!Number.isFinite(duration) || duration < 4) return "当前仅支持时长不少于 4 秒的视频进行片段重拍";
  if (ranges.length > RETAKE_MAX_RANGES) return "最多选择 5 个片段";
  let previous = 0;
  const ids = new Set<string>();
  for (const range of sortRetakeRanges(ranges)) {
    if (!range.id || ids.has(range.id) || !Number.isFinite(range.start) || !Number.isFinite(range.end) || range.start < previous - 1e-6 || range.end > duration + .01 ||
      range.end - range.start < 4 - 1e-6 || range.end - range.start > RETAKE_MAX_RANGE + 1e-6) return "片段需互不重叠，且每段为 4–30 秒，请调整选区";
    ids.add(range.id); previous = range.end;
  }
  return null;
}

/** Time tags have stable IDs. A resize updates labels without rewriting user intent. */
export function syncRetakeDocument(document: PromptContentDocumentV1, ranges: readonly RetakeRange[], source: PromptContentItem | undefined): PromptContentDocumentV1 {
  const ids = new Set(ranges.map(range => RETAKE_RANGE_PREFIX + range.id));
  const found = new Set<string>();
  const items = document.items.flatMap((item): PromptContentItem[] => {
    if (item.kind !== "mark_reference" || !item.markId.startsWith(RETAKE_RANGE_PREFIX)) return [item];
    const range = ranges.find(range => item.markId === RETAKE_RANGE_PREFIX + range.id);
    if (!range || !ids.has(item.markId) || found.has(item.markId)) return [];
    found.add(item.markId);
    return [{ ...item, labelSnapshot: retakeRangeLabel(range), descriptionSnapshot: "" }];
  });
  const missing = sortRetakeRanges(ranges).filter(range => !found.has(RETAKE_RANGE_PREFIX + range.id));
  if (missing.length && !found.size && source && !items.some(item => item.kind === "media_reference")) items.unshift({ kind: "text", text: "把 " }, source, { kind: "text", text: " 中 " });
  for (const [index, range] of missing.entries()) {
    if (items.some(item => item.kind === "mark_reference" && item.markId.startsWith(RETAKE_RANGE_PREFIX))) items.push({ kind: "text", text: "\n" });
    const mark: PromptContentItem = { kind: "mark_reference", mentionId: crypto.randomUUID(), markId: RETAKE_RANGE_PREFIX + range.id,
      labelSnapshot: retakeRangeLabel(range), descriptionSnapshot: "", color: "#3b82f6", trailing: false };
    if (!found.size && index === 0) {
      const hasPrefix = items[0]?.kind === "text" && items[0].text === "把 " && items[1]?.kind === "media_reference" && items[2]?.kind === "text" && items[2].text === " 中 ";
      items.splice(hasPrefix ? 3 : 0, 0, mark);
    } else items.push(mark);
  }
  return { ...document, items };
}

/** Match LibTV's delete action: remove the tag and its instructions up to the next tag. */
export function removeRetakeRangePrompt(document: PromptContentDocumentV1, id: string): PromptContentDocumentV1 {
  let skipping = false;
  const items = document.items.filter(item => {
    if (item.kind === "mark_reference" && item.markId.startsWith(RETAKE_RANGE_PREFIX)) {
      skipping = item.markId === RETAKE_RANGE_PREFIX + id;
    }
    return !skipping;
  });
  return items.length === document.items.length ? document : { ...document, items };
}

/** Split at canonical time tags; text, @ references and attachments keep their identities. */
export function retakeRangeDocuments(document: PromptContentDocumentV1, ranges: readonly RetakeRange[]) {
  const byId = new Map(ranges.map(range => [RETAKE_RANGE_PREFIX + range.id, [] as PromptContentItem[]]));
  const prefix: PromptContentItem[] = [];
  let current: PromptContentItem[] | undefined;
  for (const item of document.items) {
    if (item.kind === "mark_reference" && item.markId.startsWith(RETAKE_RANGE_PREFIX)) { current = byId.get(item.markId); continue; }
    (current ?? prefix).push(item);
  }
  // The auto inserted “把 视频1 中” prefix is UI grammar, not the clip's editing intent.
  const references = prefix.filter(item => item.kind !== "text");
  return ranges.map(range => ({ range, document: { ...document, items: [...references, ...(byId.get(RETAKE_RANGE_PREFIX + range.id) ?? [])] } }));
}

const jobSchema = v.object({
  id: v.string(), canvasId: v.string(), sourceNodeId: v.string(), name: v.string(),
  status: v.picklist(["preparing", "generating", "assembling", "completed", "failed", "cancelled", "interrupted"]),
  progress: v.number(), childTaskIds: v.array(v.string()), outputPath: v.nullable(v.string()),
  width: v.number(), height: v.number(), duration: v.number(), error: v.nullable(v.string()), updatedAt: v.number(),
});
export type VideoRetakeJob = v.InferOutput<typeof jobSchema>;
export const retakeJobActive = (job: VideoRetakeJob | null | undefined) => job != null && ["preparing", "generating", "assembling"].includes(job.status);
export interface StartVideoRetake {
  readonly id: string;
  readonly source: MediaReferenceTarget;
  readonly verifiedSource?: Extract<MediaReferenceTarget, { kind: "asset" }> | undefined;
  readonly sourceIdentity: string;
  readonly sourceDuration: number;
  readonly generation: StartGenerationCommand;
  readonly ranges: readonly (RetakeRange & { readonly prompt: readonly PromptSegment[] })[];
}
export const videoRetakeClient = {
  start: (command: StartVideoRetake) => invokeDesktop("start_canvas_video_retake", jobSchema, { command }),
  get: (id: string) => invokeDesktop("get_canvas_video_retake", v.nullable(jobSchema), { id }),
  resume: (id: string) => invokeDesktop("resume_canvas_video_retake", jobSchema, { id }),
  cancel: (id: string) => invokeDesktop("cancel_canvas_video_retake", jobSchema, { id }),
};
