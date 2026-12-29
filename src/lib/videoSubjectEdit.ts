import type { MediaReferenceTarget, ProviderCatalogEntry } from "./backend";
import { parseImageMarkSuggestions, type ImageMarkSuggestion } from "./imageMarks";
import { videoModelCapabilities } from "./canvasModelCapabilities";

export type VideoSubjectMode = "subjectRemove" | "subjectModify" | "subjectReplace";
export type SubjectTool = "point" | "box" | "brush" | "eraser";
export type SubjectPoint = { readonly x: number; readonly y: number };
export type SubjectRect = ImageMarkSuggestion["bbox"];
export const SUBJECT_MODES = [
  { value: "subjectRemove", label: "主体消除", limit: 4 },
  { value: "subjectModify", label: "主体修改", limit: 4 },
  { value: "subjectReplace", label: "主体替换", limit: 2 },
] as const;
export const subjectMode = (mode: VideoSubjectMode) => SUBJECT_MODES.find(item => item.value === mode)!;
export interface SubjectReplacement { readonly target: MediaReferenceTarget; readonly name: string; readonly src: string }
export interface SubjectMark {
  readonly id: string;
  readonly tool: Exclude<SubjectTool, "eraser">;
  readonly point: SubjectPoint;
  readonly rect: SubjectRect;
  readonly strokes: readonly (readonly SubjectPoint[])[];
  readonly brushSize: number;
  readonly frameTime: number;
  readonly candidates: readonly ImageMarkSuggestion[];
  readonly selectedIndex: number;
  readonly description: string;
  readonly analyzing: boolean;
  readonly error?: string | undefined;
  readonly replacement?: SubjectReplacement | undefined;
}
export interface PreparedSubject {
  readonly id: string;
  readonly label: string;
  readonly frameTime: number;
  readonly rect: SubjectRect;
  readonly path: string;
  readonly width: number;
  readonly height: number;
  readonly description: string;
  readonly replacement?: SubjectReplacement | undefined;
}
/** Frozen crops and task identity remain available after save/reopen. */
export interface VideoSubjectEditDraft {
  readonly mode: VideoSubjectMode;
  readonly sourceNodeKey: string;
  readonly sourceTarget: MediaReferenceTarget;
  readonly sourceIdentity: string;
  readonly taskId: string;
  readonly marks: readonly { readonly id: string; readonly label: string; readonly frameTime: number; readonly rect: SubjectRect; readonly cropNodeKey: string; readonly replacementNodeKey?: string | undefined }[];
}
export function subjectEditModels(providers: readonly ProviderCatalogEntry[]) {
  return providers.filter(entry => entry.provider.enabled).flatMap(provider => provider.models.filter(model =>
    model.operations.includes("video_generation") && videoModelCapabilities(provider.provider.adapterId, model.remoteModelId)?.modes.includes("edit"))
    .map(model => ({ provider, model })));
}
export function clampSubjectRect(rect: SubjectRect): SubjectRect {
  const x = Math.max(0, Math.min(.998, rect.x)), y = Math.max(0, Math.min(.998, rect.y));
  return { x, y, width: Math.max(.002, Math.min(1 - x, rect.width)), height: Math.max(.002, Math.min(1 - y, rect.height)) };
}
export function subjectStrokeRect(points: readonly SubjectPoint[], size: number, media = { width: 1, height: 1 }): SubjectRect {
  const rx = size * Math.min(media.width, media.height) / media.width / 2, ry = size * Math.min(media.width, media.height) / media.height / 2;
  const xs = points.map(point => point.x), ys = points.map(point => point.y);
  const x = Math.max(0, Math.min(...xs) - rx), y = Math.max(0, Math.min(...ys) - ry);
  return clampSubjectRect({ x, y, width: Math.min(1, Math.max(...xs) + rx) - x, height: Math.min(1, Math.max(...ys) + ry) - y });
}
export function subjectSubmitIssue(mode: VideoSubjectMode, marks: readonly SubjectMark[]): string | null {
  if (!marks.length) return "请先标记要编辑的主体";
  if (marks.length > subjectMode(mode).limit) return `最多标记 ${subjectMode(mode).limit} 处`;
  if (marks.some(mark => mark.analyzing)) return "正在分析所选主体…";
  if (marks.some(mark => mark.error || !mark.candidates.length)) return "识别失败，请重试或删除失败标记";
  if (mode === "subjectModify" && marks.some(mark => !mark.description.trim())) return "请先为每个标记填写修改描述";
  if (mode === "subjectReplace" && marks.some(mark => !mark.replacement)) return "请先为每个标记上传替换主体图";
  return null;
}

/** Split surviving strokes at every erased span; joining the spans would repaint the gap. */
export function eraseSubjectStrokes(strokes: readonly (readonly SubjectPoint[])[], from: SubjectPoint, to: SubjectPoint,
  radius: number, media: { readonly width: number; readonly height: number }) {
  const ax = from.x * media.width, ay = from.y * media.height;
  const dx = (to.x - from.x) * media.width, dy = (to.y - from.y) * media.height;
  const length = dx * dx + dy * dy;
  const inside = (p: SubjectPoint) => {
    const x = p.x * media.width - ax, y = p.y * media.height - ay;
    const along = length ? Math.max(0, Math.min(1, (x * dx + y * dy) / length)) : 0;
    return Math.hypot(x - along * dx, y - along * dy) <= radius;
  };
  const result: SubjectPoint[][] = [];
  let changed = false;
  for (const stroke of strokes) {
    let span: SubjectPoint[] = [];
    const flush = () => { if (span.length) { result.push(span.length === 1 ? [span[0]!, span[0]!] : span); span = []; } };
    for (let index = 0; index < stroke.length; index++) {
      const point = stroke[index]!, previous = stroke[Math.max(0, index - 1)]!;
      const steps = Math.max(1, Math.ceil(Math.hypot((point.x - previous.x) * media.width, (point.y - previous.y) * media.height) / Math.max(1, radius / 2)));
      for (let step = index ? 1 : 0; step <= steps; step++) {
        const sample = { x: previous.x + (point.x - previous.x) * step / steps, y: previous.y + (point.y - previous.y) * step / steps };
        if (inside(sample)) { changed = true; flush(); } else span.push(sample);
      }
    }
    flush();
  }
  return { changed, strokes: changed ? result : strokes };
}

/** Gemini vision uses a 0–1000 coordinate grid; convert once at this module boundary. */
export function subjectRecognitionPrompt(point: SubjectPoint, region?: SubjectRect) {
  const location = `(${Math.round(point.x * 1000)}, ${Math.round(point.y * 1000)})`;
  const selection = region ? `用户标记范围：x=${Math.round(region.x * 1000)}, y=${Math.round(region.y * 1000)}, width=${Math.round(region.width * 1000)}, height=${Math.round(region.height * 1000)}。优先识别范围内的主体。` : "";
  return `识别视频帧中坐标 ${location} 指向的可见主体。使用覆盖整张图的 0–1000 归一化坐标网格；原点在左上角。${selection}
返回 1–5 个包含该点的候选，从具体元素到所属物体排列。用简短中文描述可见颜色和物体；bbox 为完整主体的 x、y、width、height，全部使用 0–1000 网格数字。不要返回图像像素坐标或猜测不可见物体，没有对象时返回空 suggestions。
仅输出严格 JSON：{"coordinateSpace":"normalized_1000","suggestions":[{"label":"主体名称","bbox":{"x":100,"y":200,"width":300,"height":400}}]}`;
}
export function parseSubjectSuggestions(raw: string, point: SubjectPoint) {
  const text = raw.trim().replace(/^```(?:json)?\s*/u, "").replace(/\s*```$/u, "");
  const parsed: unknown = JSON.parse(text);
  if (!parsed || typeof parsed !== "object" || !("suggestions" in parsed) || !Array.isArray(parsed.suggestions)) throw new Error("识别响应缺少主体候选，请重试。");
  const space = "coordinateSpace" in parsed ? parsed.coordinateSpace : undefined;
  if (space != null && space !== "normalized_1000" && space !== "normalized_1") throw new Error("识别模型返回了未知的坐标单位，请重试。");
  const candidates = parsed.suggestions as { label: string; bbox: SubjectRect }[];
  const normalized = space === "normalized_1" || space == null && candidates.every(candidate => candidate.bbox && Object.values(candidate.bbox).every(value => typeof value === "number" && value >= 0 && value <= 1));
  const scale = normalized ? 1 : 1000;
  return parseImageMarkSuggestions(JSON.stringify({ suggestions: candidates.map(candidate => ({ label: candidate.label, bbox: {
    x: candidate.bbox?.x / scale, y: candidate.bbox?.y / scale, width: candidate.bbox?.width / scale, height: candidate.bbox?.height / scale,
  } })) }), point);
}
