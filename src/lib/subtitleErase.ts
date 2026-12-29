import type { MediaReferenceTarget } from "./backend";

export type SubtitleEraseMode = "smart" | "region";
export interface SubtitleEraseRegion {
  readonly top_left_x: number;
  readonly top_left_y: number;
  readonly bottom_right_x: number;
  readonly bottom_right_y: number;
}
export interface SubtitleEraseDraft {
  readonly source: string;
  readonly locations: readonly SubtitleEraseRegion[];
}
export interface SubtitleEraseTask {
  readonly clientTaskId: string;
  readonly sourceNodeKey: string;
  readonly target: MediaReferenceTarget;
  readonly mode: SubtitleEraseMode;
  readonly locations: readonly SubtitleEraseRegion[];
}

export const subtitleSourceKey = (target: MediaReferenceTarget) => JSON.stringify(target);
export const subtitleEraseLabel = (mode: SubtitleEraseMode) => mode === "smart" ? "智能去字幕" : "框选去字幕";
export const clampUnit = (value: number) => Math.min(1, Math.max(0, value));
export function validSubtitleRegions(value: unknown): readonly SubtitleEraseRegion[] {
  if (!Array.isArray(value)) return [];
  return value.filter((r): r is SubtitleEraseRegion => r != null && typeof r === "object" &&
    [r.top_left_x, r.top_left_y, r.bottom_right_x, r.bottom_right_y].every(v => typeof v === "number" && Number.isFinite(v) && v >= 0 && v <= 1) &&
    r.bottom_right_x > r.top_left_x && r.bottom_right_y > r.top_left_y);
}
