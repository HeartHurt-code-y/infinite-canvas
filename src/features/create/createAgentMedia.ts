import { appDataDir, join } from "@tauri-apps/api/path";
import { mkdir, remove, stat, writeFile } from "@tauri-apps/plugin-fs";
import { inferMediaKindFromName, localBase64AssetClient, type GenerationOperation } from "../../lib/backend";
import { GPT_IMAGE_25_SIZES, gptImage25Size, isGptImage25Model } from "../../lib/gptImage25";
import { modelParameterCapabilities, parameterValueIssue, type ModelParameterCapability, type ModelParameterValue } from "../../lib/modelCapabilities";
import { ingestPromptAttachments, promptAttachmentMediaType } from "../../lib/promptAttachments";
import { isSeedreamProImageModel, SEEDREAM_PRO_RATIOS, SEEDREAM_PRO_RESOLUTIONS, seedreamProSize } from "../../lib/seedreamPro";
import { clipRenderClient } from "../../lib/videoClipEditing";
import { videoPreparationClient } from "../../lib/videoPreparation";
import atlasSizes from "../../../shared/atlas-seedream55-sizes.json";
import { AGENT_REFERENCE_LIMITS, type AgentMediaPreferences, type AgentMediaType } from "./createAgentModel";
import { isAtlasSeedream55, isCreateSeedream55 } from "./createSeedream55";
import { CREATE_ASPECT_RATIOS, resolveRatioPixels, VIDEO_DURATION_KEYS } from "./createModel";
import { referenceTargetOf, type CreateModelOption, type CreateReference } from "./useCreateSession";

export function agentModelKey(model: CreateModelOption): string {
  return `${model.providerConnectionId}::${model.modelDefinitionId}`;
}

export function agentMediaOperation(type: AgentMediaType, imageReference: boolean): GenerationOperation {
  return type === "video" ? "video_generation" : imageReference ? "image_to_image" : "text_to_image";
}

export function agentMediaModels(models: readonly CreateModelOption[], operation: GenerationOperation, selectedKey: string | null) {
  const compatible = models.filter(model => model.operations.includes(operation));
  if (!selectedKey) return compatible;
  const selected = models.find(model => agentModelKey(model) === selectedKey);
  if (!selected) return [];
  if (compatible.includes(selected)) return [selected];
  if (!isAtlasSeedream55(selected.remoteModelId)) return [];
  return compatible.filter(model => isAtlasSeedream55(model.remoteModelId)
    && model.providerConnectionId === selected.providerConnectionId);
}

export function agentVideoSupportsReferences(model: CreateModelOption, references: readonly Pick<CreateReference, "mediaType">[]) {
  if (/(?:^|[-/])t2v(?:$|[-/])/i.test(model.remoteModelId)) return references.length === 0;
  if (/(?:^|[-/])i2v(?:$|[-/])/i.test(model.remoteModelId)) return references.some(item => item.mediaType === "image");
  return true;
}

export function agentVideoDurationParameter(capabilities: readonly ModelParameterCapability[], seconds: number) {
  const control = VIDEO_DURATION_KEYS.map(key => capabilities.find(field => field.key === key)).find(Boolean);
  if (!control) return null;
  const label = String(seconds);
  const value = control.options.find(option => option.value === seconds || option.value === label)?.value
    ?? (control.type === "string" ? label : seconds);
  return parameterValueIssue(control, value) ? null : { key: control.key, value };
}

export function agentReferenceFromFile(path: string): (CreateReference & { readonly path: string }) | null {
  const mediaType = inferMediaKindFromName(path);
  return mediaType ? { kind: "local_file", path, mediaType, name: path.split(/[\\/]/).at(-1) ?? path } : null;
}

export async function validateAgentLocalReference(reference: CreateReference & { readonly path: string }) {
  if (reference.mediaType === "image") return;
  const video = reference.mediaType === "video";
  const limits = AGENT_REFERENCE_LIMITS;
  const maxSize = video ? limits.maxVideoFileSizeMb : limits.maxAudioFileSizeMb;
  if ((await stat(reference.path)).size > maxSize * 1024 * 1024) {
    throw new Error(`「${reference.name}」超过 ${maxSize} MB。`);
  }
  const target = referenceTargetOf(reference);
  const { durationSeconds } = video ? await videoPreparationClient.probe(target) : await clipRenderClient.probeAudio(target);
  const min = video ? limits.minVideoDuration : limits.minAudioDuration;
  const max = video ? limits.maxVideoDuration : limits.maxAudioDuration;
  if (!durationSeconds || durationSeconds < min || durationSeconds > max) {
    throw new Error(`「${reference.name}」的时长须为 ${min} 至 ${max} 秒。`);
  }
}

export async function importAgentClipboardReferences(files: readonly File[]) {
  const directory = await join(await appDataDir(), "prompt-attachments");
  await mkdir(directory, { recursive: true });
  const oversized: string[] = [];
  const { maxAudioFileSizeMb, maxVideoFileSizeMb } = AGENT_REFERENCE_LIMITS;
  const eligible = files.filter(file => {
    const type = promptAttachmentMediaType(file.name);
    const maxSize = type === "audio" ? maxAudioFileSizeMb : type === "video" ? maxVideoFileSizeMb : Infinity;
    if (file.size <= maxSize * 1024 * 1024) return true;
    oversized.push(file.name);
    return false;
  });
  const report = await ingestPromptAttachments(eligible, {
    async saveTempFile(name, bytes) {
      const extension = name.slice(name.lastIndexOf("."));
      const path = await join(directory, `${crypto.randomUUID()}${extension}`);
      try {
        await writeFile(path, bytes);
        return path;
      } catch (error) {
        await remove(path).catch(() => undefined);
        throw error;
      }
    },
    async importLocalAsset(command) {
      const mediaType = promptAttachmentMediaType(command.name);
      if (mediaType) {
        await validateAgentLocalReference({ kind: "local_file", path: command.localPath, name: command.name, mediaType });
      }
      return localBase64AssetClient.importAsset(command);
    },
    deleteFile: path => remove(path),
  });
  return { ...report, oversized };
}

const ratioKeys = new Set(["ratio", "aspect_ratio", "size"]);
const resolutionKeys = new Set(["resolution", "quality", "size"]);
const namedRatios = CREATE_ASPECT_RATIOS.filter(({ id }) => id !== "auto").map(({ id }) => id);
const ratioPattern = /^[1-9]\d*:[1-9]\d*$/;
const resolutionPattern = /^\d+(?:\.\d+)?[kp](?:[-_][a-z\d]+)*$/i;
const automaticPattern = /^(?:auto|adaptive|smart|intelligent)$/i;

function optionsMatching(capabilities: readonly ModelParameterCapability[], pattern: RegExp): string[] {
  return capabilities.flatMap(field => field.options.map(option => String(option.value)).filter(value => pattern.test(value)));
}

function matchesRatio(value: ModelParameterValue, ratio: string) {
  const pixels = /^(\d+)[x*](\d+)$/i.exec(String(value));
  if (!pixels || !ratioPattern.test(ratio)) return false;
  const [width = 1, height = 1] = ratio.split(":").map(Number);
  return Math.abs(Number(pixels[1]) / Number(pixels[2]) / (width / height) - 1) < 0.012;
}

/** The controls and the Agent submission use the same operation-specific parameter mapping. */
export function agentMediaParameterProfile(model: CreateModelOption, operation: GenerationOperation) {
  const capabilities = modelParameterCapabilities(model.operationSchema, operation, model.remoteModelId);
  const sizeField = operation === "video_generation" ? undefined : capabilities.find(field => field.key === "size");
  const ratioFields = capabilities.filter(field => ratioKeys.has(field.key));
  const resolutionFields = capabilities.filter(field => resolutionKeys.has(field.key));
  const remoteId = model.remoteModelId;
  const atlas = Boolean(sizeField && isAtlasSeedream55(remoteId));
  const seedreamPro = Boolean(sizeField && isSeedreamProImageModel(remoteId));
  const seedream = Boolean(sizeField && isCreateSeedream55(remoteId));
  const hasSeedreamSizes = atlas || seedreamPro || seedream;
  const hasGptSizes = Boolean(sizeField && !sizeField.options.length && isGptImage25Model(remoteId)
    && !ratioFields.some(field => field.key !== "size"));
  const pixelRatios = namedRatios.filter(ratio => sizeField?.options.some(option => matchesRatio(option.value, ratio)));
  const ratios = hasSeedreamSizes ? (atlas ? Object.keys(atlasSizes["2K"]) : [...SEEDREAM_PRO_RATIOS])
    : hasGptSizes ? GPT_IMAGE_25_SIZES.map(entry => entry.ratio)
    : [...new Set([...optionsMatching(ratioFields, ratioPattern), ...pixelRatios])];
  const resolutions = hasSeedreamSizes ? [...SEEDREAM_PRO_RESOLUTIONS]
    : hasGptSizes ? ["1K", "2K", "4K"]
    : [...new Set(optionsMatching(resolutionFields, resolutionPattern).map(value => value.toUpperCase()))];

  const extraFields = capabilities.filter(field => {
    const isPreset = (pattern: RegExp) => field.options.some(option => pattern.test(String(option.value)))
      && field.options.every(option => pattern.test(String(option.value)) || automaticPattern.test(String(option.value)));
    return !(ratioKeys.has(field.key) && isPreset(ratioPattern))
      && !(resolutionKeys.has(field.key) && isPreset(resolutionPattern));
  });

  function presetParameters({ aspectRatio, resolution: selectedResolution }: Pick<AgentMediaPreferences, "aspectRatio" | "resolution">): Record<string, ModelParameterValue> | null {
    const ratio = aspectRatio === "auto" ? null : aspectRatio;
    const resolution = selectedResolution === "auto" ? null : selectedResolution.toUpperCase();
    if (!ratio && !resolution) return {};

    if (hasSeedreamSizes) {
      const tier = SEEDREAM_PRO_RESOLUTIONS.find(value => value === (resolution ?? "2K"));
      if (!tier) return null;
      if (atlas) {
        const sizes: Readonly<Record<string, string>> = atlasSizes[tier];
        const size = sizes[ratio ?? "1:1"];
        return size ? { size } : null;
      }
      if (!ratio) return { size: tier };
      const supportedRatio = SEEDREAM_PRO_RATIOS.find(value => value === ratio);
      if (seedreamPro) return supportedRatio ? { size: seedreamProSize(tier, supportedRatio) } : null;
      const pixels = resolveRatioPixels(ratio, tier);
      return pixels ? { size: `${pixels[0]}x${pixels[1]}` } : null;
    }

    if (hasGptSizes) {
      if (resolution && !resolutions.includes(resolution)) return null;
      const size = gptImage25Size({ aspect_ratio: ratio ?? "1:1", resolution: resolution ?? "2K" });
      return size === "auto" ? null : { size };
    }

    const directRatio = ratioFields.find(field => field.options.some(option => option.value === ratio));
    const directResolution = resolutionFields.find(field => field.options.some(option => String(option.value).toUpperCase() === resolution));
    const parameters: Record<string, ModelParameterValue> = {};
    if (directRatio && ratio) parameters[directRatio.key] = ratio;
    if (directResolution) {
      const option = directResolution.options.find(option => String(option.value).toUpperCase() === resolution);
      if (option) parameters[directResolution.key] = option.value;
    }
    if ((!ratio || directRatio) && (!resolution || directResolution) &&
      !(directRatio && directResolution && directRatio.key === directResolution.key)) return parameters;

    if (!ratio || (resolution && (!directResolution || directResolution.key === "size"))) return null;
    const matchingSizes = sizeField?.options.filter(option => matchesRatio(option.value, ratio));
    const size = matchingSizes?.find(option => option.value === sizeField?.defaultValue) ?? matchingSizes?.[0];
    return size ? { ...parameters, size: size.value } : null;
  }

  return { capabilities, ratios, resolutions, extraFields, presetParameters };
}
