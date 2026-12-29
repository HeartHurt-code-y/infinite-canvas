import type { ProviderCatalogEntry } from "../../lib/backend";
import { videoModelCapabilities } from "../../lib/canvasModelCapabilities";
import { isMinimaxH3VideoModel, isSeedance25VideoModel, isSeedance26VideoModel, modelParameterCapabilities } from "../../lib/modelCapabilities";
import type { VideoPreparationProbe } from "../../lib/videoPreparation";

export type VideoSwitchMode = "swap" | "motion";
export const VIDEO_SWITCH_SIZE = { width: 320, height: 712 };
export const VIDEO_SWITCH_MODES = [{ value: "swap", label: "元素替换" }, { value: "motion", label: "动作迁移" }] as const;

export function videoSwitchModels(catalog: readonly ProviderCatalogEntry[]) {
  return catalog.flatMap(({ provider, models }) => provider.enabled ? models.flatMap(model => {
    const seedance = isSeedance25VideoModel(model.remoteModelId);
    if (!seedance && !isMinimaxH3VideoModel(model.remoteModelId)) return [];
    const policy = videoModelCapabilities(provider.adapterId, model.remoteModelId);
    if (!model.operations.includes("video_generation") || !policy?.modes.includes("reference") ||
        !policy.inputKinds.includes("video") || !policy.inputKinds.includes("image")) return [];
    const capabilities = modelParameterCapabilities(model.operationSchema, "video_generation", model.remoteModelId);
    const resolution = capabilities.find(item => item.key === "resolution");
    const duration = capabilities.find(item => /^(duration|duration_seconds|seconds)$/.test(item.key));
    const ratio = capabilities.find(item => /^(ratio|aspect_ratio)$/.test(item.key));
    const resolutions = resolution?.options.flatMap(option => typeof option.value === "string" ? [option.value] : []) ?? [];
    if (!resolution || !duration || !resolutions.length) return [];
    return [{
      selection: { providerId: provider.id, modelDefinitionId: model.definitionId },
      label: seedance ? (isSeedance26VideoModel(model.remoteModelId) ? "Seedance 2.6" : "Seedance 2.5") : /-fast$/i.test(model.remoteModelId) ? "海螺 H3 Fast"
        : /-max$/i.test(model.remoteModelId) ? "海螺 H3 Max" : "海螺 H3",
      providerName: provider.displayName,
      modelName: model.displayName,
      resolutions, duration, ratio,
      defaultResolution: (seedance ? resolutions.find(value => value.toLowerCase() === "720p") : undefined)
        ?? resolutions.find(value => value === resolution.defaultValue) ?? resolutions[0]!,
      min: Math.max(duration.minimum ?? 0, seedance ? 4 : 5),
      max: Math.min(duration.maximum ?? Infinity, seedance ? 30 : 15),
      maxImages: Math.min(seedance ? 30 : 9, policy.maxImages ?? Infinity),
      canEdit: seedance && policy.modes.includes("edit"),
    }];
  }) : []).sort((a, b) => Number(b.label === "Seedance 2.5") - Number(a.label === "Seedance 2.5"));
}

export type VideoSwitchModel = ReturnType<typeof videoSwitchModels>[number];

export function videoSwitchDurationIssue(model: VideoSwitchModel, seconds: number) {
  return seconds < model.min - 0.25 || seconds > model.max + 0.25
    ? `参考视频时长须为 ${model.min}–${model.max} 秒。` : null;
}

export function videoSwitchSourceParameters(model: VideoSwitchModel, source: VideoPreparationProbe) {
  const result: Record<string, string | number> = {
    [model.duration.key]: Math.min(model.max, Math.max(model.min, Math.floor(source.durationSeconds))),
  };
  if (!model.ratio) return result;
  const sourceRatio = source.width / source.height;
  const choices = model.ratio.options.flatMap(({ value }) => {
    const parts = /^(\d+(?:\.\d+)?):(\d+(?:\.\d+)?)$/.exec(String(value));
    return parts ? [{ value: String(value), difference: Math.abs(Number(parts[1]) / Number(parts[2]) - sourceRatio) }] : [];
  }).sort((a, b) => a.difference - b.difference);
  const nearest = choices[0];
  const adaptive = model.ratio.options.find(({ value }) => value === "adaptive" || value === "auto");
  if (nearest && (nearest.difference < 0.15 || !adaptive)) result[model.ratio.key] = nearest.value;
  else if (adaptive) result[model.ratio.key] = String(adaptive.value);
  return result;
}

export function videoSwitchDirection(mode: VideoSwitchMode) {
  return mode === "motion"
    ? "迁移参考视频的人物动作、运动轨迹和镜头运动。按替换素材与描述重新生成角色、物体和场景。"
    : "按替换素材与描述只替换参考视频中指定的元素，保留其余内容、构图、动作和运镜。";
}
