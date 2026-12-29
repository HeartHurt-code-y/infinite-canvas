import type { MediaReferenceTarget } from "./backend";
import { MEDIAKIT_ADAPTER_ID, TOPAZ_ADAPTER_ID } from "./providerAdapters";

export type VideoUpscaleModel = "topaz" | "volcano";
export type VideoUpscaleResolution = "720p" | "1080p" | "2k" | "4k";
export interface VideoUpscaleSettings {
  readonly model: VideoUpscaleModel;
  readonly resolution: VideoUpscaleResolution;
  readonly specifiedModel: "prob-4" | "apo-8";
  readonly fps?: number | undefined;
  readonly slowmo: 1 | 2 | 3 | 5;
}
export interface VideoUpscaleDraft {
  readonly clientTaskId: string;
  readonly sourceNodeKey: string;
  readonly target: MediaReferenceTarget;
  readonly settings: VideoUpscaleSettings;
}
export const DEFAULT_VIDEO_UPSCALE: VideoUpscaleSettings = {
  model: "topaz", resolution: "1080p", specifiedModel: "prob-4", slowmo: 1,
};
export const VIDEO_UPSCALE_RESOLUTIONS = [
  { value: "720p", label: "720P", longSide: 1280 },
  { value: "1080p", label: "1080P", longSide: 1920 },
  { value: "2k", label: "2K", longSide: 2560 },
  { value: "4k", label: "4K", longSide: 3840 },
] as const;
export const VIDEO_UPSCALE_FPS = [
  { value: "24", label: "标准(24fps)" }, { value: "30", label: "标准(30fps)" },
  { value: "60", label: "流畅(60fps)" }, { value: "90", label: "超流畅(90fps)" },
  { value: "120", label: "极致流畅(120fps)" },
] as const;
export function videoUpscaleAdapter(model: VideoUpscaleModel) {
  return model === "topaz" ? TOPAZ_ADAPTER_ID : MEDIAKIT_ADAPTER_ID;
}
export function videoUpscaleName(resolution: VideoUpscaleResolution) {
  return `高清（${resolution.toUpperCase()}）`;
}
