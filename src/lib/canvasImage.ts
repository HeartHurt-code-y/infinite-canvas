import * as v from "valibot";
import { invokeDesktop } from "./ipc";
import { providerScopedModelDefinitionId, type ConfiguredModel, type ProviderCatalogEntry, type StartGenerationCommand } from "./backend";
import { ARK_ADAPTER_ID, ATLASCLOUD_ADAPTER_ID, TOPAZ_ADAPTER_ID } from "./providerAdapters";
import { isSeedreamImageModel, modelParameterCapabilities, type ModelParameterValue } from "./modelCapabilities";
import type { ImageStyleReference } from "./imageStyleMarket";
import type { CanvasImagePresetSelection } from "./canvasImagePresets";
import type { CanvasCameraControl } from "./canvasCameraControl";

/** 保留旧画布模式的解码；新任务按实际参考素材自动选择操作。 */
export type CanvasImageMode = "auto" | "image_to_image" | "upscale";

export function canvasImageParameterCapabilities(model: ConfiguredModel, operation: "image_to_image" | "text_to_image", adapterId: string) {
  const capabilities = modelParameterCapabilities(model.operationSchema, operation, model.remoteModelId);
  if (adapterId !== ARK_ADAPTER_ID || !isSeedreamImageModel(model.remoteModelId)) return capabilities;
  // Ark uses JPEG's full name. Older cached model catalogs used the gateway's JPG/WebP enum.
  return capabilities.map(capability => capability.key === "output_format" ? {
    ...capability,
    defaultValue: capability.defaultValue === "png" ? "png" : "jpeg",
    options: [{ value: "jpeg", label: "JPEG" }, { value: "png", label: "PNG" }],
  } : capability);
}

export function normalizeCanvasImageParameters(
  values: Readonly<Record<string, ModelParameterValue>>,
  adapterId: string,
  modelId: string,
): Readonly<Record<string, ModelParameterValue>> {
  return adapterId === ARK_ADAPTER_ID && isSeedreamImageModel(modelId) && values["output_format"] === "jpg"
    ? { ...values, output_format: "jpeg" }
    : values;
}

export const IMAGE_UPSCALER_MODEL = "atlascloud/image-upscaler";
const TOPAZ_IMAGE_UPSCALER_MODEL = "topaz-image-upscaler";
export const IMAGE_REGION_EDIT_BINDING = "atlascloud/masked-image-edit";

export function imageMaskEditors(catalog: readonly ProviderCatalogEntry[]) {
  return catalog.flatMap(provider => provider.provider.adapterId === ATLASCLOUD_ADAPTER_ID &&
    provider.provider.enabled && !provider.provider.paused
    ? provider.models.filter(model => model.remoteModelId === "openai/gpt-image-2.6-flare/edit" && model.operations.includes("image_to_image"))
      .map(model => ({ provider: provider.provider, model })) : []);
}

export const IMAGE_UPSCALE_MODELS = [
  { value: "general", label: "通用" },
  { value: "low_resolution", label: "低分辨率" },
  { value: "cgi", label: "3D动画" },
  { value: "high_fidelity", label: "高保真" },
  { value: "text", label: "文本优化" },
] as const;
export type ImageUpscaleModel = (typeof IMAGE_UPSCALE_MODELS)[number]["value"];
export const IMAGE_UPSCALE_SCALES = [2, 4, 6] as const;
export type ImageUpscaleScale = (typeof IMAGE_UPSCALE_SCALES)[number];
export const IMAGE_UPSCALE_MAX_PIXELS = 96_000_000;
export const IMAGE_UPSCALE_MAX_SIDE = 32_000;

export function imageUpscaleProviders(catalog: readonly ProviderCatalogEntry[]) {
  return [TOPAZ_ADAPTER_ID, ATLASCLOUD_ADAPTER_ID].flatMap(adapter =>
    catalog.filter(({ provider }) => provider.adapterId === adapter && provider.enabled && !provider.paused));
}

export function resolveImageUpscaler(catalog: readonly ProviderCatalogEntry[], providerId?: string) {
  const provider = imageUpscaleProviders(catalog).find(entry => !providerId || entry.provider.id === providerId);
  if (!provider) return null;
  const topaz = provider.provider.adapterId === TOPAZ_ADAPTER_ID;
  const remoteModelId = topaz ? TOPAZ_IMAGE_UPSCALER_MODEL : IMAGE_UPSCALER_MODEL;
  const model: ConfiguredModel = {
    definitionId: providerScopedModelDefinitionId(provider.provider.id, remoteModelId),
    remoteModelId,
    displayName: topaz ? "Topazlabs 图片高清" : "Atlas Cloud 图片高清",
    operations: ["image_to_image"],
    operationSchema: {},
  };
  return { provider, model };
}

export interface CanvasImageTranslationTask {
  readonly taskId: string;
  readonly sourceFingerprint: string;
  readonly language: "English" | "Chinese";
  readonly generation: StartGenerationCommand;
}

/** 图片编辑器只负责本项目的素材和任务，不调用 liblib 私有接口。 */
export const canvasImageClient = {
  translate: (command: { readonly taskId: string; readonly generation: StartGenerationCommand }) =>
    invokeDesktop("start_canvas_image_translation", v.string(), { command }),
  start: (command: {
    readonly generation: StartGenerationCommand;
    readonly mode: CanvasImageMode | "masked_edit" | "element_edit";
    readonly styleReference?: ImageStyleReference;
    readonly upscaleScale?: ImageUpscaleScale;
    readonly upscaleModel?: ImageUpscaleModel;
    readonly preset?: CanvasImagePresetSelection;
    readonly cameraControl?: CanvasCameraControl;
    readonly multiAngle?: import("./multiAngle").MultiAngleSettings;
    readonly relight?: import("./imageRelight").RelightSettings;
    readonly panorama?: boolean;
  }) => invokeDesktop("start_canvas_image_generation", v.string(), { command }),
};
