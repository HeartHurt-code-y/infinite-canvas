import * as v from "valibot";
import type { ProviderCatalogEntry } from "../../lib/backend";
import { GPT_IMAGE_25_SIZES, gptImage25Size, isGptImage25Model } from "../../lib/gptImage25";
import { generationParameters, modelParameterCapabilities, type ModelParameterValue } from "../../lib/modelCapabilities";
import { SEEDREAM_PRO_RATIOS, isSeedreamProImageModel, seedreamProSize } from "../../lib/seedreamPro";
import type { CanvasLocalEditSource } from "./canvasDerivedImage";
import type { ElementRect } from "./imageElementEdit";
import { isImageGenerationModel, type NodeModelSelection } from "./workspaceModel";

export const EMOTION_COLUMNS = 5;
export const NEUTRAL_EMOTION = 12;
export const EMOTION_ROLE_LIMIT = 4;
export const PORTRAIT_NODE_GAP = 120;
export const EMOTION_RESOLUTIONS = ["1K", "2K", "4K"] as const;
export const EMOTION_COUNTS = [1, 2, 4] as const;
type EmotionResolution = typeof EMOTION_RESOLUTIONS[number];
type EmotionCount = typeof EMOTION_COUNTS[number];

export const PORTRAIT_EMOTIONS = [
  ["欣然愉悦", "自然开怀，笑容露齿，双颊提起，眼角有轻微笑纹"],
  ["骤然错愕", "眉毛陡然抬起，眼睛睁大，嘴唇轻张"],
  ["惊魂未定", "眼睛张大，眉心紧绷，嘴唇分开，仍有惊恐余韵"],
  ["心跳骤停", "目光定住，瞳孔直视，眉眼和下颌骤然紧张"],
  ["暴怒沉怒", "压眉瞪视，鼻翼紧绷，紧咬牙关，愤怒压在脸上"],
  ["浅然莞尔", "嘴角轻扬，眼神温和，保持含蓄的闭唇微笑"],
  ["难以置信", "一边眉毛微抬，另一边略蹙，目光迟疑，嘴唇微启"],
  ["受惊后退", "眉毛抬高并靠拢，下巴略缩，嘴角绷紧，露出惊惧"],
  ["强忍悲戚", "内眉抬起，眼眶湿润，紧抿发颤的嘴唇"],
  ["隐忍愠怒", "稍压眉眼，收紧下颌，双唇抿平，克制怒意"],
  ["含情凝望", "目光柔和而专注，脸部放松，嘴角若有若无地上扬"],
  ["欲言又止", "眉心微蹙，嘴唇略张又收住，目光犹豫"],
  ["淡然自若", "眉眼、唇角和下颌均放松，神态平静自然"],
  ["警觉审视", "眼神聚焦，眉毛略低，嘴唇自然闭合，神态警觉"],
  ["眉宇凝霜", "眉心收拢，目光严厉而冷峻，嘴角微沉"],
  ["满眼宠溺", "眼睛温柔弯起，面颊松弛，带亲昵的浅笑"],
  ["万般无奈", "内眉轻抬，视线略低，嘴角轻垂，带无奈神态"],
  ["触景伤情", "视线垂下，眼神惆怅，眉心与唇角轻轻下沉"],
  ["隐忍心伤", "眉心略紧，目光含泪却克制，闭唇压住伤感"],
  ["冷眼漠然", "眼睑微垂，嘴角平淡，保持冷漠而不动声色的神态"],
  ["积郁憋闷", "眉头沉重紧皱，嘴唇绷紧，神色压抑"],
  ["默然垂泪", "内眉抬起，目光低垂，一两行自然泪痕，嘴唇紧闭"],
  ["疲惫失神", "眼睑沉重，视线放空，脸颊和嘴唇松弛"],
  ["哀悼压抑", "眼睛轻闭或垂下，眉心轻蹙，嘴角收紧下沉"],
  ["疏离冷淡", "视线淡漠而疏远，眉眼不动，嘴唇平直"],
] as const;

export interface EmotionFace { readonly label: string; readonly box: ElementRect }
export interface EmotionRole extends EmotionFace { readonly id: string; readonly emotion: number }
export interface PortraitEmotionDraft {
  readonly version: 1;
  readonly sourceIdentity: string;
  readonly roles: readonly EmotionRole[];
  readonly resolution: EmotionResolution;
  readonly count: EmotionCount;
}

export const FACE_RECOGNITION_PROMPT = `只定位图中可见人物的脸部（写实、插画、或具有可见五官的人像雕塑均可），不要返回物体或看不清五官的人物。按从左到右、从上到下排序，最多返回 12 张不同的人脸。用 0–1000 表示宽高坐标，左上是 [0,0]，右下是 [1000,1000]。bbox 用四个整数 [上,左,下,右]，贴合完整面部与额头，不要框整个人体。label 用简短中文外观描述区分不同人物。只输出 JSON，不要解释。示例：{"faces":[{"label":"左侧黑发人物","bbox":[150,100,550,350]}]}；没有可见面孔则返回 {"faces":[]}。`;

const coordinate = v.pipe(v.number(), v.integer(), v.minValue(0), v.maxValue(1000));
const facesSchema = v.object({ faces: v.array(v.object({
  label: v.pipe(v.string(), v.trim(), v.maxLength(100)), bbox: v.tuple([coordinate, coordinate, coordinate, coordinate]),
})) });

export function readEmotionFaces(raw: string): EmotionFace[] {
  const decoded = v.parse(facesSchema, JSON.parse(raw.trim().replace(/^\x60\x60\x60(?:json)?\s*|\s*\x60\x60\x60$/giu, "")));
  return decoded.faces.slice(0, 12).flatMap(({ label, bbox: [top, left, bottom, right] }, index) =>
    right - left < 15 || bottom - top < 15 ? [] : [{ label: label || `人物${index + 1}`,
      box: { x: left / 1000, y: top / 1000, width: (right - left) / 1000, height: (bottom - top) / 1000 } }]);
}

export function emotionEditPrompt(roles: readonly EmotionRole[]): string {
  return ["以第1张图片为原图，严格保留取景、构图、场景、色彩、姿势、服装和未选中的所有人物。只调整下列选中人物的脸部表情；保留每个人的身份、年龄特征、脸型、五官比例与发型。后续图片是角色脸部裁切，用于区分人物，不能拼贴进结果。",
    ...roles.map(({ label, box, emotion }, index) => {
      const [name, description] = PORTRAIT_EMOTIONS[emotion] ?? PORTRAIT_EMOTIONS[NEUTRAL_EMOTION]!;
      const coordinates = [box.y, box.x, box.y + box.height, box.x + box.width].map(value => Math.round(value * 1000));
      return `角色${index + 1}（${label}，第${index + 2}张图）在原图的 [上,左,下,右] = [${coordinates.join(", ")}]（宽高各按 0–1000 计）。将此人改为「${name}」：${description}。`;
    }), "输出一张完整的编辑后原图，保持自然的肌肉变化，不添加边框、标记、文字或新人物。"].join("\n");
}

function closestRatio<T extends string>(ratios: readonly T[], target: number): T | undefined {
  return ratios.reduce<{ value: T; distance: number } | undefined>((best, value) => {
    const [x, y] = value.split(":").map(Number);
    const distance = Math.abs(Math.log(((x ?? 0) / (y ?? 0)) / target));
    return Number.isFinite(distance) && (!best || distance < best.distance) ? { value, distance } : best;
  }, undefined)?.value;
}

export function resolvePortraitEdit(providers: readonly ProviderCatalogEntry[], preferred: NodeModelSelection,
  resolution: EmotionResolution, aspectRatio: number, count: EmotionCount, exactRatio = false) {
  const available = providers.flatMap(({ provider, models }) => provider.enabled && !provider.paused ? models.flatMap(model => {
    if (!isImageGenerationModel(model) || !model.operations.includes("image_to_image")) return [];
    const capabilities = modelParameterCapabilities(model.operationSchema, "image_to_image", model.remoteModelId);
    const values: Record<string, ModelParameterValue> = {};
    if (isGptImage25Model(model.remoteModelId)) {
      const ratio = closestRatio(GPT_IMAGE_25_SIZES.map(entry => entry.ratio), aspectRatio);
      if (!ratio) return [];
      values["size"] = gptImage25Size({ aspect_ratio: ratio, resolution });
    } else if (isSeedreamProImageModel(model.remoteModelId)) {
      if (resolution === "4K") return [];
      const ratio = closestRatio(SEEDREAM_PRO_RATIOS, aspectRatio);
      if (!ratio) return [];
      values["size"] = seedreamProSize(resolution, ratio);
    } else {
      const size = capabilities.find(cap => ["resolution", "image_size", "size"].includes(cap.key) &&
        cap.options.some(option => String(option.value).toUpperCase() === resolution));
      if (!size) return [];
      values[size.key] = size.options.find(option => String(option.value).toUpperCase() === resolution)!.value;
      const ratio = capabilities.find(cap => ["aspect_ratio", "ratio"].includes(cap.key));
      if (ratio) {
        const options = ratio.options.map(option => String(option.value));
        const value = (!exactRatio && options.find(option => /^(auto|adaptive|match_input_image)$/i.test(option))) || closestRatio(options, aspectRatio);
        if (value) values[ratio.key] = value;
      }
    }
    const batch = capabilities.find(cap => cap.key === "n" && cap.type === "integer");
    const perTask = batch && (batch.minimum ?? 1) <= count && (batch.maximum ?? 1) >= count &&
      (!batch.options.length || batch.options.some(option => option.value === count)) ? count : 1;
    if (batch) values["n"] = perTask;
    return [{ provider, model, values, perTask, parameters: generationParameters(capabilities, values, true),
      selection: { providerId: provider.id, modelDefinitionId: model.definitionId } }];
  }) : []);
  return available.find(({ selection }) => selection.providerId === preferred.providerId && selection.modelDefinitionId === preferred.modelDefinitionId) ?? available[0];
}

export function resolvePortraitVision(providers: readonly ProviderCatalogEntry[], preferred: NodeModelSelection) {
  const models = providers.flatMap(({ provider, models }) => provider.enabled && !provider.paused ? models.flatMap(model =>
    model.operations.includes("text_generation") && /gemini|(?:^|[-/])vl(?:[-/]|$)|gpt-4[.o]|gpt-5|claude|glm-4\.[56]v|doubao-seed/i.test(model.remoteModelId)
      ? [{ providerId: provider.id, modelDefinitionId: model.definitionId, remoteId: model.remoteModelId }] : []) : []);
  return models.find(model => model.providerId === preferred.providerId && model.modelDefinitionId === preferred.modelDefinitionId) ??
    models.find(model => /gemini.*flash/i.test(model.remoteId)) ?? models[0];
}

export interface StartPortraitEmotionRequest {
  readonly signal: AbortSignal;
  readonly aspectRatio: number;
  readonly roles: readonly EmotionRole[];
  readonly crops: readonly HTMLCanvasElement[];
  readonly count: EmotionCount;
  readonly edit: NonNullable<ReturnType<typeof resolvePortraitEdit>>;
}
export type StartPortraitEmotion = (key: string, source: CanvasLocalEditSource, request: StartPortraitEmotionRequest) => Promise<void>;
