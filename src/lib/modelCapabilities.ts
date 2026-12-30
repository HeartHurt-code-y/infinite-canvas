import type { GenerationOperation, ModelOperationSchema } from "./backend";
import { perTaskVideoProfile } from "./perTaskVideo";
import { isSeedanceDraftModel, SEEDANCE_DRAFT_PROFILE_ID } from "./seedanceDraft";
import { FZY_IMAGE_PROFILE, FZY_VIDEO_PROFILE } from "./providerAdapters";
import { isSeedreamProImageModel } from "./seedreamPro";
import { isNanoBanana21Model, nanoBanana21Parameters } from "./nanoBanana21";
import kling45Parameters from "../../shared/kling-v45-parameters.json";
import { isMoyuKling45Model, isMoyuKlingV4Model, klingV4Parameters } from "./klingV4";
import { GPT_IMAGE_25_PROFILE, isGptImage25Model, gptImage25Parameters } from "./gptImage25";

export type ModelParameterValue = string | number | boolean;

export const MOYU_KLING_IMAGE_PROFILE = "moyu_kling_image_v1";

/**
 * 聚合网关（如 x6.ai）的模型 ID 常见 `厂商/模型名` 形式。
 * 去掉命名空间前缀并按小写比较，避免 `google/gemini-*` 这类 ID 被家族判断漏掉。
 */
export function bareModelName(modelId: string): string {
  const normalized = modelId.trim().toLocaleLowerCase();
  const slash = normalized.lastIndexOf("/");
  return slash >= 0 ? normalized.slice(slash + 1) : normalized;
}

/** Gemini 多模态文本模型：可经 Gemini 原生接口随请求发送图片、音视频与文档素材。 */
export function isGeminiMultimodalTextModel(modelId: string): boolean {
  const bare = bareModelName(modelId);
  return bare.startsWith("gemini-") && !bare.startsWith("gemini-embedding-")
    && !bare.includes("nano-banana") && !/image|tts|live/i.test(bare);
}

export function moyuKlingLongSkill(values: Readonly<Record<string, unknown>>): "webpage" | "ecommerce" | null {
  const skill = values["skill"];
  if (skill === "webpage" || skill === "ecommerce") return skill;
  const mode = values["result_type"];
  return mode === "webpage" || mode === "ecommerce" ? mode : null;
}

export function moyuKlingImageDisplayParameters(
  capabilities: readonly ModelParameterCapability[],
  values: Readonly<Record<string, ModelParameterValue>>,
): readonly ModelParameterCapability[] {
  const longSkill = moyuKlingLongSkill(values);
  const series = longSkill === null && values["result_type"] === "series";
  return capabilities.filter(({ key }) => {
    switch (key) {
      case "aspect_ratio":
      case "resolution": return longSkill === null;
      case "long_resolution": return longSkill !== null;
      case "length": return longSkill === "ecommerce";
      case "n": return longSkill === null && !series;
      case "series_amount": return series;
      default: return true;
    }
  });
}

export interface ModelParameterOption {
  readonly value: ModelParameterValue;
  readonly label: string;
  /**
   * 原站给「AI 能力」打的那枚蓝色 ✦ 标记。
   *
   * 原站用它标「新模型 / 新能力」（例：Seedream 5.0 Pro、智能比例 2K）。
   * 那是它自己的产品配置，我们的模型目录没有这层信息，
   * 所以只对**语义明确是 AI 能力**的选项打标（例如「智能比例」）。
   */
  readonly aiMark?: boolean | undefined;
}

export interface ModelParameterCapability {
  readonly key: string;
  readonly label: string;
  /**
   * 参数说明（可选）。
   *
   * 来自模型契约里的 `description`：告诉用户这个参数**是干什么的、往哪个方向调**。
   * 数值型参数光看名字和范围很难猜语义（例如「风格化强度」调高是变好还是变差），
   * 所以契约里显式写清楚，前端在参数标签上挂说明气泡。
   *
   * 没有声明说明的参数不显示气泡——不是每个参数都需要一句废话。
   */
  readonly description?: string;
  readonly type: "string" | "integer" | "number" | "boolean";
  readonly defaultValue: ModelParameterValue;
  readonly options: readonly ModelParameterOption[];
  readonly minimum?: number;
  readonly maximum?: number;
  readonly step?: number;
  readonly optional: boolean;
  readonly requiresNoMedia: boolean;
  readonly order: number;
}

const PARAMETER_LABELS: Readonly<Record<string, string>> = {
  size: "尺寸",
  quality: "质量",
  n: "生成数量",
  ratio: "画幅",
  resolution: "分辨率",
  duration: "时长",
  generate_audio: "生成音频",
  web_search: "联网搜索",
  output_format: "输出格式",
  priority: "执行优先级",
  omni_reference_task_type: "任务类型",
  task_type: "任务类型",
  aigc_watermark: "AIGC水印",
  seed: "随机种子",
  guidance_scale: "引导强度",
  negative_prompt: "反向提示词",
  watermark: "添加水印",
  prompt_extend: "智能改写",
  prompt_extend_mode: "改写方式",
  aspect_ratio: "画幅",
  movement_amplitude: "运动幅度",
  style: "风格",
  audio: "生成音频",
  audio_type: "音频类型",
  off_peak: "闲时模式",
  bgm: "背景音乐",
  sequential_image_generation: "组图模式",
  max_images: "组图数量",
  optimize_prompt_mode: "提示词优化",
  background: "背景通道",
  layer_decomposition: "图层拆分",
  draft: "先生成草稿样片",
  action: "能力模式",
  generate_audio_switch: "生成音频",
  generate_multi_clip_switch: "多镜头",
  template_id: "特效模板 ID",
  hd: "原生 2K",
  stylize: "风格化强度",
  chaos: "多样性（Chaos）",
  weird: "奇异性（Weird）",
  sref: "风格参考图 URL",
};

const OPTION_LABELS: Readonly<Record<string, string>> = {
  adaptive: "自适应",
  standard: "标准",
  hd: "高清 HD",
  auto: "自动",
  high: "高",
  xhigh: "极高",
  max: "最高",
  medium: "中",
  low: "低",
  small: "小",
  large: "大",
  general: "通用",
  anime: "动漫",
  reference: "参考生成",
  edit: "编辑",
  extend: "延长",
  generation: "生成",
  regeneration: "再生成",
  h3_context_ir: "智能扩写",
  text: "文生视频",
  img: "图生视频",
  fusion: "多图融合",
  transition: "首尾帧生成",
  lip_sync: "对口型",
  sound_effect: "音效生成",
  restyle: "视频重绘",
  swap: "主体替换",
  multi_transition: "智能多帧",
  mimic: "动作模仿",
  modify: "视频编辑",
  upscale: "超清视频",
  avatar: "图片数字人",
  agent: "爆款复刻",
  "-1": "智能时长",
  disabled: "关闭",
  fast: "快速",
  "1k": "1K",
  "2k": "2K",
  "4k": "4K",
  UHD: "UHD 16:9",
  DCI: "DCI 17:9",
  sdr: "SDR",
  hdr: "HDR",
  // FLUX 3 编辑的方图专用档位（768 见方）。
  "768sq": "768 方图",
  jpeg: "JPEG",
  jpg: "JPG",
  png: "PNG",
  webp: "WEBP",
  url: "图片链接",
  b64_json: "Base64 数据",
  opaque: "实体背景",
  transparent: "透明背景",
  // Qwen Image 3.0 Pro 的提示词改写策略（文档只开放这一个取值）。
  direct: "直接改写（DPE）",
};

function isRecord(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}

function isParameterValue(value: unknown): value is ModelParameterValue {
  return (
    typeof value === "string" ||
    (typeof value === "number" && Number.isFinite(value)) ||
    typeof value === "boolean"
  );
}

function optionLabel(value: ModelParameterValue, key: string): string {
  const raw = String(value);
  if (key === "thinking_level") return ({ minimal: "快速", medium: "均衡", high: "深入" } as Record<string, string>)[raw] ?? raw;
  if (OPTION_LABELS[raw]) return OPTION_LABELS[raw];
  if (key === "duration" && typeof value === "number") return `${value} 秒`;
  if (key === "size") return raw.replace("x", " × ");
  // Midjourney V8.2 的细节质量只有 1 / 4 两个档（数字）。其它模型的 quality 都是
  // 字符串（standard/hd/low/medium…），不受这条影响。
  if (key === "quality" && typeof value === "number") {
    return value === 4 ? "高细节（4）" : "标准（1）";
  }
  return raw;
}

/**
 * 这个选项要不要带原站那枚蓝色 ✦。
 *
 * 只有**语义明确是 AI 能力**的选项才带：画幅里的「智能比例」——
 * 由后端按图自适应（后端用 `auto` / `intelligent_ratio` 两种写法），
 * 是原站标了 ✦ 的那一类能力。其余选项不打。
 */
function optionAiMark(key: string, value: ModelParameterValue): boolean {
  if (key !== "ratio") return false;
  return value === "auto" || value === "intelligent_ratio";
}

function parameterLabel(key: string, schema: Record<string, unknown>): string {
  const label = schema["label"];
  if (typeof label === "string" && label.trim()) return label.trim();
  return PARAMETER_LABELS[key] ?? key.replaceAll("_", " ");
}

function rawOptions(key: string, schema: Record<string, unknown>): readonly ModelParameterOption[] {
  const values = Array.isArray(schema["enum"])
    ? schema["enum"]
    : Array.isArray(schema["options"])
      ? schema["options"]
      : [];
  return values.flatMap((item) => {
    if (isParameterValue(item)) {
      const option: ModelParameterOption = { value: item, label: optionLabel(item, key) };
      /* 只有真带标记的选项才多这个键，别给每个选项都塞 `aiMark: false`
         ——那会让既有断言的对象形状全变。 */
      if (optionAiMark(key, item)) return [{ ...option, aiMark: true }];
      return [option];
    }
    if (!isRecord(item) || !isParameterValue(item["value"])) return [];
    const value = item["value"];
    const label =
      typeof item["label"] === "string" && item["label"].trim()
        ? item["label"].trim()
        : optionLabel(value, key);
    const option: ModelParameterOption = { value, label };
    if (optionAiMark(key, value)) return [{ ...option, aiMark: true }];
    return [option];
  });
}

function defaultForType(type: ModelParameterCapability["type"]): ModelParameterValue {
  if (type === "boolean") return false;
  if (type === "integer" || type === "number") return 0;
  return "";
}

function parameterCapability(
  key: string,
  value: unknown,
  fallback: unknown,
  index: number,
): ModelParameterCapability | null {
  if (!isRecord(value)) return null;
  const fallbackSchema = isRecord(fallback) ? fallback : {};
  const merged = { ...fallbackSchema, ...value };
  const rawType = merged["type"];
  const type =
    rawType === "boolean" || rawType === "integer" || rawType === "number" ? rawType : "string";
  const options = rawOptions(key, merged);
  const declaredDefault = merged["default"];
  const optional = merged["optional"] === true;
  const defaultValue = isParameterValue(declaredDefault)
    ? declaredDefault
    : optional
      ? ""
      : (options[0]?.value ?? defaultForType(type));
  return {
    key,
    label: parameterLabel(key, merged),
    ...(typeof merged["description"] === "string" && merged["description"].trim()
      ? { description: merged["description"].trim() }
      : {}),
    type,
    defaultValue,
    options,
    optional,
    requiresNoMedia: merged["requiresNoMedia"] === true,
    order: typeof merged["order"] === "number" ? merged["order"] : index,
    ...(typeof merged["minimum"] === "number" ? { minimum: merged["minimum"] } : {}),
    ...(typeof merged["maximum"] === "number" ? { maximum: merged["maximum"] } : {}),
    ...(typeof merged["step"] === "number" ? { step: merged["step"] } : {}),
  };
}

/**
 * Doubao Seedream 图片生成模型（如 doubao-seedream-5-0-260128（moyu 文档推荐）/
 * doubao-seedream-4-5-251128 / doubao-seedream-5-0-pro-260628）：走 moyu OpenAI
 * Images API。普通版本沿用网关的 2K 基础参数；5.0 Pro 使用独立的
 * 1K/1.5K/2K 与自定义尺寸契约，并支持 response_format
 * （url/b64_json）、组图（sequential_image_generation）与输出格式
 * （output_format：jpg/png/webp）等专属参数。
 * 与视频模型 seedance 名称不同（seedream 不含 seedance），互不干扰。
 */
export function isSeedreamImageModel(modelId: string): boolean {
  return modelId.toLocaleLowerCase().includes("seedream");
}

type SeedreamImageVersion = "5.0" | "5.0-pro" | "5.0-lite" | "4.5" | "4.0" | "generic";

function seedream55Parameters(modelId: string, imageToImage: boolean): Record<string, unknown> | null {
  if (!/seedream-5[-.]5(?:[-/]|$)/i.test(modelId)) return null;
  return {
    size: { type: "string", label: "尺寸", default: "2K", description: "1K、1.5K、2K 或宽×高像素", order: 0 },
    output_format: { type: "string", label: "输出格式", default: "png", enum: ["png", "jpeg"], order: 1 },
    background: { type: "string", label: "背景", default: "auto", enum: ["auto", "transparent", "opaque"], order: 2 },
    ...(imageToImage ? {
      layer_decomposition: { type: "boolean", label: "图层拆分", default: false, order: 3 },
      layer_max_images: { type: "integer", label: "图层产物上限", optional: true, minimum: 2, maximum: 100, order: 4 },
      layer_text_recognition: { type: "boolean", label: "识别图层文字", default: false, order: 5 },
    } : {}),
    response_format: { type: "string", label: "返回格式", default: "url", enum: ["url", "b64_json"], order: 8 },
    watermark: { type: "boolean", label: "添加水印", default: false, order: 9 },
  };
}

/** Seedream 能力版本：5.0（文档推荐，组图/输出格式）、5.0 pro（图层拆分/
 * 优化/输出格式/透明背景）、5.0 lite（组图/优化/联网搜索/输出格式）、
 * 4.5/4.0（组图）、其他按通用处理。 */
function seedreamImageVersion(modelId: string): SeedreamImageVersion | null {
  const normalized = modelId.toLocaleLowerCase();
  if (!normalized.includes("seedream")) return null;
  if (normalized.includes("seedream-5-0-pro") || normalized.includes("seedream-5.0-pro")) {
    return "5.0-pro";
  }
  if (normalized.includes("seedream-5-0-lite") || normalized.includes("seedream-5.0-lite")) {
    return "5.0-lite";
  }
  if (normalized.includes("seedream-5-0") || normalized.includes("seedream-5.0")) {
    return "5.0";
  }
  if (normalized.includes("seedream-4-5") || normalized.includes("seedream-4.5")) return "4.5";
  if (normalized.includes("seedream-4-0") || normalized.includes("seedream-4.0")) return "4.0";
  return "generic";
}

/** Seedream 基础参数：2K 契约尺寸、standard/hd 质量、水印开关（应用侧默认无水印，
 * 与后端一致）、返回格式（url/b64_json，默认内联 b64_json 以避免保存阶段再直连
 * 供应商的存储域名）。 */
function seedreamTextToImageBaseParameters(): Record<string, unknown> {
  return {
    size: {
      type: "string",
      label: "尺寸",
      default: "2K",
      enum: ["2K", "2048x2048", "2848x1600"],
      order: 0,
    },
    quality: {
      type: "string",
      label: "质量",
      default: "standard",
      enum: ["standard", "hd"],
      order: 1,
    },
    watermark: {
      type: "boolean",
      label: "添加水印",
      default: false,
      order: 2,
    },
    response_format: {
      type: "string",
      label: "返回格式",
      default: "b64_json",
      enum: ["url", "b64_json"],
      order: 9,
    },
  };
}

function seedreamProImageParameters(imageToImage: boolean): Record<string, unknown> {
  const parameters: Record<string, unknown> = {
    ...seedreamTextToImageBaseParameters(),
    ...seedreamVersionParameters("5.0-pro", imageToImage),
    size: { type: "string", label: "尺寸", default: "2K", format: "seedream_pro_size", description: "支持 1K、1.5K、2K 或宽×高像素；总像素 921,600～4,624,220，宽高比 1:16～16:1。", order: 0 },
    quality: { type: "string", label: "网关质量", optional: true, enum: ["standard", "hd"], description: "魔芋网关扩展；留空沿用供应商默认质量。", order: 10 },
    optimize_prompt_mode: { type: "string", label: "提示词优化", default: "standard", enum: ["standard", "fast"], description: "标准模式质量更高；快速模式耗时更短，效果略低。", order: 5 },
    output_format: { type: "string", label: "输出格式", default: "jpeg", enum: ["jpeg", "png"], description: "Pro 支持 JPEG、PNG；透明背景必须使用 PNG。", order: 6 },
  };
  delete parameters["watermark"];
  return parameters;
}

/** 通用 dall-e 契约（`/v1/images/generations`）的返回格式参数。
 *  默认内联 `b64_json`：`url` 需要客户端再对供应商返回的存储地址发第二次请求，
 *  而该地址与生成接口的域名往往不同；内联结果不引入第二次连接。
 *  gpt-image 系列不接受该键（上游以 HTTP 400 unknown_parameter 拒绝），不声明。 */
function openaiImageResponseFormatParameter(): Record<string, unknown> {
  return {
    response_format: {
      type: "string",
      label: "返回格式",
      default: "b64_json",
      enum: ["url", "b64_json"],
      order: 3,
    },
  };
}

/** 按 Seedream 能力版本追加高级参数（与后端 model_schema 保持一致）。 */
function seedreamVersionParameters(
  version: SeedreamImageVersion,
  imageToImage: boolean,
): Record<string, unknown> {
  const parameters: Record<string, unknown> = {};
  if (version === "5.0" || version === "5.0-lite" || version === "4.5" || version === "4.0") {
    parameters["sequential_image_generation"] = {
      type: "string",
      label: "组图模式",
      default: "disabled",
      enum: ["disabled", "auto"],
      order: 3,
    };
    parameters["max_images"] = {
      type: "integer",
      label: "组图数量",
      optional: true,
      default: 4,
      minimum: 1,
      maximum: 15,
      order: 4,
    };
  }
  if (version === "5.0-pro" || version === "5.0-lite") {
    parameters["optimize_prompt_mode"] = {
      type: "string",
      label: "提示词优化",
      default: "fast",
      enum: ["fast", "standard"],
      order: 5,
    };
  }
  if (version === "5.0" || version === "5.0-pro" || version === "5.0-lite") {
    parameters["output_format"] = {
      type: "string",
      label: "输出格式",
      default: "jpg",
      enum: ["jpg", "png", "webp"],
      order: 6,
    };
  }
  if (version === "5.0-lite" && !imageToImage) {
    parameters["web_search"] = {
      type: "boolean",
      label: "联网搜索",
      default: false,
      requiresNoMedia: true,
      order: 7,
    };
  }
  if (version === "5.0-pro" && imageToImage) {
    parameters["background"] = {
      type: "string",
      label: "背景通道",
      default: "opaque",
      enum: ["opaque", "transparent"],
      order: 7,
    };
    parameters["layer_decomposition"] = {
      type: "boolean",
      label: "图层拆分",
      default: false,
      order: 8,
    };
  }
  return parameters;
}

/** Other gateway aliases retain their task contract; official 2.5 uses native Images. */
export function isAsyncImageTaskModel(modelId: string): boolean {
  const normalized = modelId.toLocaleLowerCase();
  return !isGptImage25Model(modelId) && (normalized.includes("gpt-image-2.5") || normalized.includes("gpt-image-2-5"));
}

function textToImageParameters(modelId: string): Record<string, unknown> {
  if (isGptImage25Model(modelId)) return gptImage25Parameters();
  if (isAsyncImageTaskModel(modelId)) {
    return {
      aspect_ratio: {
        type: "string",
        label: "画幅",
        default: "1:1",
        enum: ["1:1", "16:9", "9:16", "4:3", "3:4", "3:2", "2:3", "21:9"],
        order: 1,
      },
      resolution: {
        type: "string",
        label: "分辨率",
        default: "2k",
        enum: ["1k", "2k", "4k"],
        order: 2,
      },
    };
  }
  // Doubao Seedream 契约：2K 尺寸 / standard-hd 质量 / 水印 + 版本高级参数。
  if (isSeedreamImageModel(modelId)) {
    const newParameters = seedream55Parameters(modelId, false);
    if (newParameters) return newParameters;
    if (isSeedreamProImageModel(modelId)) return seedreamProImageParameters(false);
    const version = seedreamImageVersion(modelId) ?? "generic";
    return {
      ...seedreamTextToImageBaseParameters(),
      ...seedreamVersionParameters(version, false),
    };
  }
  // Gemini 图片生成契约：size 只接受画幅比例（1:1/16:9/…），不声明 quality，
  // 且接口忽略 n（多张走任务拆分）。
  if (isGeminiImageModel(modelId)) {
    if (isNanoBanana21Model(modelId)) return nanoBanana21Parameters();
    return {
      size: {
        type: "string",
        label: "尺寸",
        default: "1:1",
        enum: ["1:1", "16:9", "9:16", "4:3", "3:4", "3:2", "2:3"],
      },
    };
  }
  // gpt-image 系列（gpt-image-1/1.5/2 …）遵循 GPT Image 契约：
  // 质量只接受 auto/high/medium/low，尺寸只接受 auto 与三种标准尺寸，并声明生成数量 n；
  // 其余模型沿用通用文生图契约（standard/hd）。通用契约声明返回格式并默认内联 b64_json，
  // 避免结果保存阶段再直连供应商存储域名；gpt-image 不声明它——上游（moyu 网关对
  // gpt-image-2，2026-09-15 真机实测）以 HTTP 400 unknown_parameter 拒绝该键，
  // 且其结果恒为内联 Base64。
  if (modelId.toLocaleLowerCase().includes("gpt-image")) {
    return {
      size: {
        type: "string",
        label: "尺寸",
        default: "auto",
        enum: ["auto", "1024x1024", "1536x1024", "1024x1536"],
      },
      quality: {
        type: "string",
        label: "质量",
        default: "auto",
        enum: ["auto", "high", "medium", "low"],
      },
      n: {
        type: "integer",
        label: "生成数量",
        default: 1,
        minimum: 1,
        maximum: 10,
      },
    };
  }
  return {
    size: {
      type: "string",
      label: "尺寸",
      default: "1024x1024",
      enum: ["256x256", "512x512", "1024x1024", "1536x1024", "1024x1536", "1792x1024", "1024x1792"],
    },
    quality: {
      type: "string",
      label: "质量",
      default: "standard",
      enum: ["hd", "standard"],
    },
    ...openaiImageResponseFormatParameter(),
  };
}

/** gpt-image 系列图片编辑（multipart）接口：与文生图一样声明 n/size/quality。
 *  Seedream 走 JSON 图生图（/v1/images/generations），声明 2K 契约参数，
 *  5.0 pro 额外支持透明背景与图层拆分。
 *  Gemini 走 JSON 图生图（/v1/images/generations），参考图以顶层 `image`
 *  data URI 传入，声明画幅比例 `size`（与原生 imageConfig.aspectRatio 同义），
 *  不声明 quality，且接口忽略 n（多张走任务拆分）。 */
function imageToImageParameters(modelId: string): Record<string, unknown> {
  if (isGptImage25Model(modelId)) return gptImage25Parameters();
  if (isSeedreamImageModel(modelId)) {
    const newParameters = seedream55Parameters(modelId, true);
    if (newParameters) return newParameters;
    if (isSeedreamProImageModel(modelId)) return seedreamProImageParameters(true);
    const version = seedreamImageVersion(modelId) ?? "generic";
    return {
      ...seedreamTextToImageBaseParameters(),
      ...seedreamVersionParameters(version, true),
    };
  }
  if (isGeminiImageModel(modelId)) {
    if (isNanoBanana21Model(modelId)) return nanoBanana21Parameters();
    return {
      size: {
        type: "string",
        label: "尺寸",
        default: "1:1",
        enum: ["1:1", "16:9", "9:16", "4:3", "3:4", "3:2", "2:3"],
      },
    };
  }
  if (modelId.toLocaleLowerCase().includes("gpt-image")) {
    return {
      size: {
        type: "string",
        label: "尺寸",
        default: "auto",
        enum: ["auto", "1024x1024", "1536x1024", "1024x1536"],
      },
      quality: {
        type: "string",
        label: "质量",
        default: "auto",
        enum: ["auto", "high", "medium", "low"],
      },
      n: {
        type: "integer",
        label: "生成数量",
        default: 1,
        minimum: 1,
        maximum: 10,
      },
    };
  }
  return {};
}

/** 是否万相 3.0 视频模型：支持首帧/首尾帧/参考图/参考视频/参考音频/文档(file)/网页(link) 素材角色。 */
export function isWan30VideoModel(modelId: string): boolean {
  const normalized = modelId.toLocaleLowerCase();
  return normalized.includes("wan3.0-video") || normalized.includes("wan3-0-video");
}

export function isHappyWanVideoModel(modelId: string): boolean {
  return /^(happywan|happywan-prime)$/i.test(modelId);
}

export function isMagi2VideoModel(modelId: string): boolean {
  return /^magi-2(?:[.-]5)?$/i.test(modelId.trim());
}

export function happyWanVideoParameters(mode: string | undefined, values: Readonly<Record<string, ModelParameterValue>>) {
  return mode === "edit" ? { duration: -1, ...values } : values;
}

/** 万相 3.0 可分配给连接素材的媒体角色（文档 file / 网页 link 走 URL 输入，不在此列）。 */
export interface WanVideoMediaRoleOption {
  readonly value:
    "first_frame" | "last_frame" | "reference_image" | "reference_video" | "reference_audio";
  readonly label: string;
  readonly hint: string;
}

export const WAN_VIDEO_MEDIA_ROLE_OPTIONS: readonly WanVideoMediaRoleOption[] = [
  { value: "reference_image", label: "参考图", hint: "作为画面参考" },
  { value: "first_frame", label: "首帧", hint: "严格作为视频第一帧" },
  { value: "last_frame", label: "首尾帧", hint: "严格作为视频最后一帧" },
  { value: "reference_video", label: "参考视频", hint: "作为运动/风格参考" },
  { value: "reference_audio", label: "参考音频", hint: "作为配乐/音效参考" },
];

/** 按素材类型给出可用的万相角色；文档/网页用 URL 输入表达，不占用连接素材角色。 */
export function wanMediaRolesForKind(
  kind: "image" | "video" | "audio",
): readonly WanVideoMediaRoleOption[] {
  if (kind === "video") {
    return WAN_VIDEO_MEDIA_ROLE_OPTIONS.filter((option) => option.value === "reference_video");
  }
  if (kind === "audio") {
    return WAN_VIDEO_MEDIA_ROLE_OPTIONS.filter((option) => option.value === "reference_audio");
  }
  return WAN_VIDEO_MEDIA_ROLE_OPTIONS.filter(
    (option) =>
      option.value === "reference_image" ||
      option.value === "first_frame" ||
      option.value === "last_frame",
  );
}

/** gpt-image 系列遵循 GPT Image 契约（n/size/quality），与后端模型档案保持一致。 */
export function isGptImageModel(modelId: string): boolean {
  return modelId.toLocaleLowerCase().includes("gpt-image");
}

/**
 * Gemini 图片生成家族。旧型号使用 OpenAI Images 比例参数；Nano Banana 2.1
 * 使用独立原生档案，避免丢失分辨率和思考配置。多张由业务侧拆分任务。
 */
export function isGeminiImageModel(modelId: string): boolean {
  const normalized = modelId.toLocaleLowerCase();
  return isNanoBanana21Model(normalized) || (normalized.includes("gemini") && normalized.split(/[^a-z0-9]+/).includes("image"));
}

export function isSeedance20VideoModel(modelId: string): boolean {
  const normalized = modelId.toLocaleLowerCase();
  return normalized.includes("seedance-2-0") || normalized.includes("seedance-2.0");
}

// 方舟把 2.6 与 2.5 归为同一合同；2.6 与 2.5 的差异（无 480p、无样片）见 isSeedance26VideoModel。
export function isSeedance25VideoModel(modelId: string): boolean {
  const normalized = modelId.toLocaleLowerCase();
  return normalized.includes("seedance-2-5") || normalized.includes("seedance-2.5") || isSeedance26VideoModel(normalized);
}

export function isSeedance26VideoModel(modelId: string): boolean {
  const normalized = modelId.toLocaleLowerCase();
  return normalized.includes("seedance-2-6") || normalized.includes("seedance-2.6");
}

export function isSeedance25FlashVideoModel(modelId: string): boolean {
  return modelId.toLowerCase() === "doubao-seedance-2-5-flash-261115";
}

/** Seedance Flash 型号（2.5 / 2.6），用于提示参考素材额度与网关兼容参数。 */
export function isSeedanceFlashVideoModel(modelId: string): boolean {
  return isSeedance25VideoModel(modelId) && modelId.toLowerCase().includes("flash");
}

/**
 * Seedance 全模态参考的素材上限。
 *
 * 来源：火山方舟《创建视频生成任务 API · 模型能力 / 传入单个音频要求》与
 * 《视频生成教程 · 使用限制》：
 * - Seedance 2.5：参考图片 30 张、参考视频 10 个（合计 ≤ 30 秒）、
 *   参考音频 10 段（合计 ≤ 30 秒）；
 * - Seedance 2.5 Flash：参考图片 10 张、参考视频 5 个、参考音频 5 段，
 *   参考视频与参考音频各自合计 ≤ 30 秒；
 * - Seedance 2.0 系列：参考图片 9 张、参考视频 3 个（合计 ≤ 15 秒）、
 *   参考音频 3 段（合计 ≤ 15 秒）。
 *
 * 在界面上提前说明文档中的参考素材额度。
 */
export interface SeedanceReferenceLimits {
  readonly familyLabel: string;
  readonly maxImages: number;
  readonly maxVideos: number;
  readonly maxAudios: number;
  readonly maxVideoTotalSeconds: number;
  readonly maxAudioTotalSeconds: number;
}

export function seedanceReferenceLimits(modelId: string): SeedanceReferenceLimits | null {
  // RD 网关与按次系列是另一套契约，不套用方舟 / BytePlus 的 content 全模态参考上限。
  // 海外 Dreamina Seedance（BytePlus ModelArk）与国内 Seedance 2.0/2.5 遵守相同的
  // 参考素材数量与时长上限（2.5 合计 ≤ 30 秒，2.0 合计 ≤ 15 秒）。
  //
  // 草稿样片也不排除：`doubao-seedance-2-5-260628` 既是普通 Seedance 2.5 的
  // 模型 ID，又被草稿档案复用，而样片模式同样携带参考素材、同样受方舟上限
  // 约束（只有 `draft_task` 晋升请求不携带参考素材，那条路径没有参考素材）。
  if (isRdVideoModel(modelId) || perTaskVideoProfile(modelId)) return null;
  const dreamina = isDreaminaSeedanceVideoModel(modelId);
  if (isSeedance25VideoModel(modelId)) {
    const flash = isSeedance25FlashVideoModel(modelId) || modelId.toLocaleLowerCase().includes("flash");
    const prefix = `${dreamina ? "Dreamina " : ""}Seedance ${isSeedance26VideoModel(modelId) ? "2.6" : "2.5"}`;
    return {
      familyLabel: flash ? `${prefix} Flash` : prefix,
      maxImages: flash ? 10 : 30,
      maxVideos: flash ? 5 : 10,
      maxAudios: flash ? 5 : 10,
      maxVideoTotalSeconds: 30,
      maxAudioTotalSeconds: 30,
    };
  }
  if (isSeedance20VideoModel(modelId)) {
    return {
      familyLabel: dreamina ? "Dreamina Seedance 2.0" : "Seedance 2.0",
      maxImages: 9,
      maxVideos: 3,
      maxAudios: 3,
      maxVideoTotalSeconds: 15,
      maxAudioTotalSeconds: 15,
    };
  }
  return null;
}

function isDreaminaSeedanceVideoModel(modelId: string): boolean {
  return modelId.toLocaleLowerCase().includes("dreamina-seedance");
}

/** Veo 系列（Google Veo）：veo-3 / veo-3-fast / veo-3.1 / veo-3.1-fast。 */
export function isVeoVideoModel(modelId: string): boolean {
  const normalized = modelId.toLocaleLowerCase();
  return normalized.split(/[^a-z0-9]+/).includes("veo");
}

/**
 * Vidu 系列（魔芋AI 聚合平台）：vidu2.0 / viduq1 / viduq3-pro / viduq3-turbo。
 * 生成模式由图片数量自动判定（1 张=图生、2 张=首尾帧、≥3 张=参考图），
 * 不支持参考视频/音频输入；分辨率受模型白名单前置校验。
 */
export function isViduVideoModel(modelId: string): boolean {
  const normalized = modelId.toLocaleLowerCase();
  return (
    normalized.split(/[^a-z0-9]+/).includes("vidu") ||
    normalized.includes("vidu2.0") ||
    normalized.includes("viduq1") ||
    normalized.includes("viduq3")
  );
}

/**
 * MiniMax-H3（魔芋平台新一代视频生成模型）：`MiniMax-H3`。
 * 分辨率取 `768P`/`2K`；画幅支持 adaptive/21:9/16:9/4:3/1:1/3:4/9:16；
 * 时长 4-15 秒；`aigc_watermark` 控制 AIGC 水印；`metadata.task_type` 区分
 * 文生/图生/参考生成（generation）与 768P→2K 再生成（regeneration）。
 * 媒体角色与万相 3.0 相同（first_frame/last_frame/reference_image/
 * reference_video/reference_audio），由后端请求体映射到 metadata。
 */
export function isMinimaxH3VideoModel(modelId: string): boolean {
  const normalized = modelId.toLocaleLowerCase();
  return (
    normalized.includes("minimax-h3") ||
    normalized.includes("minimax_h3") ||
    normalized.includes("minimax h3")
  );
}

export const PIXVERSE_VIDEO_PROFILE_ID = "moyu_pixverse_video_v1";

/** Only the model IDs documented by the Moyu PixVerse contract use this profile. */
export function isPixverseVideoModel(modelId: string): boolean {
  const normalized = modelId.toLowerCase();
  return normalized === "pixverse-v6" || normalized === "pixverse-c1" || normalized === "pixverse-v6-max";
}

function pixverseVideoParameters(modelId: string): Record<string, unknown> {
  return {
    action: {
      type: "string",
      label: "能力模式",
      optional: true,
      enum: [
        "text",
        "img",
        "transition",
        "extend",
        "fusion",
        "lip_sync",
        "sound_effect",
        "restyle",
        "swap",
        "multi_transition",
        "mimic",
        "modify",
        "upscale",
        "avatar",
        "agent",
      ].filter(action => !pixverseActionRestriction(modelId, action)),
      requestLocation: "metadata",
      order: 7,
    },
    quality: {
      type: "string",
      label: "清晰度",
      default: "540p",
      enum: ["360p", "540p", "720p", "1080p"],
      requestLocation: "metadata",
      order: 2,
    },
    aspect_ratio: {
      type: "string",
      label: "画幅",
      default: "16:9",
      enum: ["16:9", "9:16", "4:3", "3:4", "1:1", "2:3", "3:2", "21:9"],
      order: 0,
    },
    duration: {
      type: "integer",
      label: "时长",
      default: 5,
      enum: Array.from({ length: 15 }, (_, index) => index + 1),
      order: 1,
    },
    seed: { type: "integer", label: "随机种子", optional: true, minimum: 0, maximum: 2147483647, order: 5 },
    generate_audio_switch: {
      type: "boolean",
      label: "生成音频",
      default: false,
      requestLocation: "metadata",
      order: 3,
    },
    ...(modelId.toLowerCase() === "pixverse-v6"
      ? {
          generate_multi_clip_switch: {
            type: "boolean",
            label: "多镜头",
            default: false,
            requestLocation: "metadata",
            order: 4,
          },
        }
      : {}),
    template_id: {
      type: "integer",
      label: "特效模板 ID",
      optional: true,
      requestLocation: "metadata",
      order: 6,
    },
    source_video_id: {
      type: "string",
      label: "源视频任务 ID",
      optional: true,
      requestLocation: "metadata",
      order: 8,
    },
    video_media_id: { type: "string", label: "已上传视频 ID", optional: true, requestLocation: "metadata", order: 8.1 },
    audio_media_id: { type: "string", label: "已上传音频 ID", optional: true, requestLocation: "metadata", order: 10.1 },
    sound_effect_content: { type: "string", label: "音效描述", optional: true, requestLocation: "metadata", order: 10.2 },
    sound_effect_switch: { type: "boolean", label: "生成音效", default: true, requestLocation: "metadata", order: 10.3 },
    ...(modelId.toLowerCase() === "pixverse-v6" ? { reference_mode: { type: "string", label: "参考模式", optional: true, enum: ["omni"], requestLocation: "metadata", order: 7.1 } } : {}),
    restyle_id: {
      type: "string",
      label: "重绘风格 ID",
      optional: true,
      requestLocation: "metadata",
      order: 9,
    },
    lip_sync_tts_content: {
      type: "string",
      label: "对口型朗读文本",
      optional: true,
      requestLocation: "metadata",
      order: 10,
    },
    lip_sync_tts_speaker_id: {
      type: "string",
      label: "对口型音色 ID",
      optional: true,
      requestLocation: "metadata",
      order: 11,
    },
  };
}

/**
 * Seedance 2.5 RD 网关（new-api 内核）的视频模型：
 * `rd-seedance-2.5-480p` / `rd-seedance-2.5-720p` / `rd-seedance-2.5-1080p`。
 *
 * 该网关契约全部为顶层字段：`duration`（4–30 秒，必填）、`ratio`（六档，默认 16:9）、
 * `resolution`（可省略，传了必须与模型档位一致）、`generate_audio`（默认出声）；
 * 媒体为顶层 `images`（≤30）/ `reference_videos`（≤10，各 2–15 秒合计 15 秒）/
 * `reference_audios`（≤10，各 2–15 秒合计 15 秒）/ `start_frame`+`end_frame`
 * （成对、不与 images 同用）。本地素材经 `POST /v1/assets/uploads` 免费上传取 URL。
 * 模型 ID 含 `seedance-2.5` 子串，必须排在 Seedance 2.5 的魔芋契约之前判定。
 */
export function isRdVideoModel(modelId: string): boolean {
  return (
    modelId === "rd-seedance-2.5-480p" ||
    modelId === "rd-seedance-2.5-720p" ||
    modelId === "rd-seedance-2.5-1080p"
  );
}

function rdVideoResolutionTier(modelId: string): string {
  if (modelId.endsWith("-1080p")) return "1080P";
  if (modelId.endsWith("-480p")) return "480P";
  return "720P";
}

function rdVideoParameters(modelId: string): Record<string, unknown> {
  return {
    duration: {
      type: "integer",
      label: "时长",
      default: 5,
      enum: Array.from({ length: 27 }, (_, index) => index + 4),
      order: 0,
    },
    ratio: {
      type: "string",
      label: "画幅",
      default: "16:9",
      enum: ["16:9", "9:16", "1:1", "4:3", "3:4", "21:9"],
      order: 1,
    },
    resolution: {
      type: "string",
      label: "分辨率",
      optional: true,
      enum: [rdVideoResolutionTier(modelId)],
      order: 2,
    },
    generate_audio: {
      type: "boolean",
      label: "生成音频",
      default: true,
      order: 3,
    },
  };
}

function videoParameters(modelId: string): Record<string, unknown> {
  const normalized = modelId.toLocaleLowerCase();
  if (isMoyuKling45Model(modelId)) return kling45Parameters;
  if (isMoyuKlingV4Model(modelId)) return klingV4Parameters();
  if (/^kling-(?:(?:video-)?v3(?:\.0)?|3\.0)(?:-omni)?$/i.test(modelId)) return {
    duration: { type: "integer", label: "时长", default: 5, enum: Array.from({ length: 13 }, (_, index) => index + 3), order: 0 },
    aspect_ratio: { type: "string", label: "画幅", default: "16:9", enum: ["16:9", "9:16", "1:1"], order: 1 },
    mode: { type: "string", label: "生成模式", default: "std", enum: ["std", "pro"], order: 2 },
    sound: { type: "string", label: "生成音频", default: "off", enum: ["off", "on"], order: 3 },
  };
  if (isPixverseVideoModel(modelId)) return pixverseVideoParameters(modelId);
  const perTask = perTaskVideoProfile(modelId);
  if (perTask) {
    return {
      ratio: {
        type: "string",
        label: "画幅",
        default: "16:9",
        enum: ["16:9", "9:16", "1:1", "4:3", "3:4", "21:9"],
        order: 0,
      },
      ...(perTask.minimumDuration === perTask.maximumDuration
        ? {}
        : {
            duration: {
              type: "integer",
              label: "时长",
              default: perTask.minimumDuration,
              enum: Array.from(
                { length: perTask.maximumDuration - perTask.minimumDuration + 1 },
                (_, index) => perTask.minimumDuration + index,
              ),
              order: 1,
            },
          }),
    };
  }
  // Seedance 2.5 RD 网关：顶层 duration/ratio/resolution/generate_audio 与顶层
  // 媒体数组。模型 ID 含 `seedance-2.5` 子串，必须排在 Seedance 2.5 的魔芋契约
  // 之前判定。
  if (isRdVideoModel(modelId)) {
    return rdVideoParameters(modelId);
  }
  const minimaxH3 = isMinimaxH3VideoModel(normalized);
  if (minimaxH3) {
    const standardResolution = ["minimax-h3-fast", "minimax-h3-max"].includes(normalized);
    // MiniMax-H3（魔芋平台新一代视频生成模型）：duration/resolution/ratio/
    // aigc_watermark 为顶层字段；task_type 归入 metadata。
    // task_type=regeneration（再生成）时连接的源视频作为 base_video_url，
    // 输出时长由源视频决定（后端忽略 duration）。
    return {
      task_type: {
        type: "string",
        label: "任务类型",
        default: "generation",
        enum: ["generation", "regeneration", "h3_context_ir"],
        order: 0,
      },
      resolution: {
        type: "string",
        label: "分辨率",
        default: standardResolution ? "768P" : "2K",
        enum: standardResolution ? ["480P", "768P"] : ["768P", "2K"],
        order: 1,
      },
      ratio: {
        type: "string",
        label: "画幅",
        default: "adaptive",
        enum: ["adaptive", "21:9", "16:9", "4:3", "1:1", "3:4", "9:16"],
        order: 2,
      },
      duration: {
        type: "integer",
        label: "时长",
        default: 5,
        enum: Array.from({ length: 12 }, (_, index) => index + 4),
        order: 3,
      },
      aigc_watermark: {
        type: "boolean",
        label: "AIGC水印",
        default: false,
        order: 4,
      },
    };
  }
  const vidu = isViduVideoModel(normalized);
  if (vidu) {
    // Vidu 系列：resolution 受模型白名单约束（vidu2.0=360p/720p/1080p、
    // viduq1=仅 1080p、viduq3-pro/viduq3-turbo=540p/720p/1080p）；画幅支持
    // 16:9/9:16/1:1/3:4/4:3；时长 1-16 秒；seed 传 -1/0 表示随机。
    // movement_amplitude/style/audio/audio_type/off_peak/bgm 由后端归入 metadata。
    const defaultResolution = normalized.includes("viduq1") ? "1080p" : "720p";
    const resolutions = normalized.includes("vidu2.0")
      ? ["360p", "720p", "1080p"]
      : normalized.includes("viduq1")
        ? ["1080p"]
        : ["540p", "720p", "1080p"];
    return {
      resolution: {
        type: "string",
        label: "分辨率",
        default: defaultResolution,
        enum: resolutions,
        order: 0,
      },
      aspect_ratio: {
        type: "string",
        label: "画幅",
        default: "16:9",
        enum: ["16:9", "9:16", "1:1", "3:4", "4:3"],
        order: 1,
      },
      duration: {
        type: "integer",
        label: "时长",
        default: 5,
        enum: Array.from({ length: 16 }, (_, index) => index + 1),
        order: 2,
      },
      seed: {
        type: "integer",
        label: "随机种子",
        optional: true,
        minimum: -1,
        maximum: 4_294_967_295,
        order: 3,
      },
      watermark: {
        type: "boolean",
        label: "添加水印",
        default: false,
        order: 4,
      },
      movement_amplitude: {
        type: "string",
        label: "运动幅度",
        default: "auto",
        enum: ["auto", "small", "medium", "large"],
        order: 5,
      },
      style: {
        type: "string",
        label: "风格",
        default: "general",
        enum: ["general", "anime"],
        order: 6,
      },
      audio: {
        type: "boolean",
        label: "生成音频",
        default: true,
        order: 7,
      },
      audio_type: {
        type: "string",
        label: "音频类型",
        optional: true,
        order: 8,
      },
      off_peak: {
        type: "boolean",
        label: "闲时模式",
        default: false,
        order: 9,
      },
      bgm: {
        type: "boolean",
        label: "背景音乐",
        default: false,
        order: 10,
      },
    };
  }
  const veo = isVeoVideoModel(normalized);
  if (veo) {
    // Veo（Google Veo）：resolution 必填；1080p 仅支持 8 秒时长；
    // 画幅只支持 16:9 / 9:16；negativePrompt/sampleCount/enhancePrompt/seed
    // 由后端归入 metadata。
    return {
      resolution: {
        type: "string",
        label: "分辨率",
        default: "720p",
        enum: ["720p", "1080p"],
        order: 0,
      },
      aspect_ratio: {
        type: "string",
        label: "画幅",
        default: "16:9",
        enum: ["16:9", "9:16"],
        order: 1,
      },
      duration: {
        type: "integer",
        label: "时长",
        default: 8,
        enum: [4, 6, 8],
        order: 2,
      },
      negativePrompt: {
        type: "string",
        label: "反向提示词",
        optional: true,
        order: 3,
      },
      sampleCount: {
        type: "integer",
        label: "单次生成数",
        default: 1,
        minimum: 1,
        maximum: 4,
        order: 4,
      },
      enhancePrompt: {
        type: "boolean",
        label: "提示词优化",
        default: true,
        order: 5,
      },
      seed: {
        type: "integer",
        label: "随机种子",
        optional: true,
        minimum: 0,
        maximum: 4_294_967_295,
        order: 6,
      },
    };
  }
  const wan30 = isWan30VideoModel(normalized);
  if (wan30) {
    return {
      resolution: {
        type: "string",
        label: "分辨率",
        default: "1080P",
        enum: ["480P", "720P", "1080P"],
        order: 0,
      },
      ratio: {
        type: "string",
        label: "画幅",
        default: "adaptive",
        enum: ["adaptive", "16:9", "4:3", "1:1", "3:4", "9:16"],
        order: 1,
      },
      duration: {
        type: "integer",
        label: "时长",
        default: 5,
        enum: [-1, ...Array.from({ length: 29 }, (_, index) => index + 2)],
        order: 2,
      },
      seed: {
        type: "integer",
        label: "随机种子",
        optional: true,
        minimum: 0,
        maximum: 2_147_483_647,
        order: 3,
      },
      watermark: {
        type: "boolean",
        label: "添加水印",
        default: false,
        order: 4,
      },
    };
  }
  const seedance25 = isSeedance25VideoModel(normalized);
  const seedance20 = isSeedance20VideoModel(normalized);
  if (!seedance20 && !seedance25) return {};
  const dreamina = isDreaminaSeedanceVideoModel(normalized);
  const mini = normalized.includes("mini");
  const flash = seedance25 && normalized.includes("flash");
  const fast = normalized.includes("fast") || flash;
  const durations = seedance25
    ? [-1, ...Array.from({ length: 27 }, (_, index) => index + 4)]
    : seedance20
      ? [-1, ...Array.from({ length: 12 }, (_, index) => index + 4)]
      : [5, 8, 12];
  // Native BytePlus options come from the provider schema.
  const resolutions = isSeedance26VideoModel(normalized)
    ? flash
      ? ["480p", "720p", "1080p"]
      : ["720p", "1080p", "4k"]
    : dreamina || fast || mini
      ? ["720p", "480p"]
      : seedance20 || isSeedanceDraftModel(modelId)
        ? ["720p", "480p", "1080p", "4k"]
        : ["720p", "480p", "1080p"];
  const parameters: Record<string, unknown> = {
    ratio: {
      type: "string",
      label: "画幅",
      default: "adaptive",
      enum: ["16:9", "4:3", "1:1", "3:4", "9:16", "21:9", "adaptive"],
    },
    resolution: {
      type: "string",
      label: "分辨率",
      default: "720p",
      enum: resolutions,
    },
    duration: {
      type: "integer",
      label: "时长",
      default: seedance25 ? -1 : seedance20 ? 5 : 8,
      enum: durations,
    },
    generate_audio: {
      type: "boolean",
      label: "生成音频",
      default: true,
    },
  };
  // 联网搜索：Seedance 2.0 标准版，以及全部 Seedance 2.5（国内与海外）均支持，
  // 仅在无媒体输入的文生视频场景启用。
  if (seedance20 || seedance25) {
    parameters["web_search"] = {
      type: "boolean",
      label: "联网搜索",
      default: false,
      requiresNoMedia: true,
    };
  }
  if (seedance25) {
    parameters["output_format"] = {
      type: "string",
      label: "输出格式",
      default: "mp4",
      enum: ["mp4", "mov"],
    };
    if (dreamina) {
      parameters["priority"] = {
        type: "integer",
        label: "执行优先级",
        default: 0,
        minimum: 0,
        maximum: 9,
      };
    } else {
      parameters["omni_reference_task_type"] = {
        type: "string",
        label: "任务类型",
        default: "auto",
        enum: ["auto", "reference", "edit", "extend"],
      };
    }
  }
  if (isSeedance26VideoModel(normalized)) {
    parameters["return_last_frame"] = {
      type: "boolean",
      label: "返回尾帧",
      default: false,
    };
  }
  return parameters;
}

function seedanceDraftVideoParameters(): Record<string, unknown> {
  return {
    ratio: {
      type: "string",
      label: "画幅",
      default: "adaptive",
      enum: ["16:9", "4:3", "1:1", "3:4", "9:16", "21:9", "adaptive"],
    },
    resolution: { type: "string", label: "分辨率", default: "720p", enum: ["720p", "480p", "1080p", "4k"] },
    duration: {
      type: "integer",
      label: "时长",
      default: 5,
      enum: [-1, ...Array.from({ length: 27 }, (_, index) => index + 4)],
    },
    generate_audio: { type: "boolean", label: "生成音频", default: true },
    draft: { type: "boolean", label: "先生成草稿样片", default: false },
    omni_reference_task_type: { type: "string", label: "任务类型", default: "auto", enum: ["auto", "reference", "edit", "extend"] },
    output_format: { type: "string", label: "输出格式", default: "mp4", enum: ["mp4", "mov"] },
  };
}

export function defaultModelOperationSchema(
  modelId: string,
  operations: readonly GenerationOperation[],
): ModelOperationSchema {
  return Object.fromEntries(
    operations.map((operation) => {
      if (operation === "text_to_image") {
        return [operation, { resultType: "image", parameters: textToImageParameters(modelId), ...(isGptImage25Model(modelId) ? { requestProfileId: GPT_IMAGE_25_PROFILE } : {}) }];
      }
      if (operation === "image_to_image") {
        return [operation, { resultType: "image", parameters: imageToImageParameters(modelId), ...(isGptImage25Model(modelId) ? { requestProfileId: GPT_IMAGE_25_PROFILE } : {}) }];
      }
      if (operation === "text_generation") {
        return [operation, { resultType: "text", parameters: {} }];
      }
      const wan30 = isWan30VideoModel(modelId);
      const draftProfile = isSeedanceDraftModel(modelId);
      const pixverse = isPixverseVideoModel(modelId);
      return [
        operation,
        {
          resultType: "video",
          parameters: draftProfile ? seedanceDraftVideoParameters() : videoParameters(modelId),
          ...(draftProfile ? { requestProfileId: SEEDANCE_DRAFT_PROFILE_ID } : {}),
          ...(pixverse
            ? {
                requestProfileId: PIXVERSE_VIDEO_PROFILE_ID,
                request: {
                  mediaEncoding: "pixverse_image_inputs",
                  promptMode: "prompt_or_media",
                },
              }
            : {}),
          ...(wan30 ? { request: { promptMode: "prompt_or_media" } } : {}),
        },
      ];
    }),
  );
}

export function modelAllowsMediaOnlyPrompt(
  operationSchema: ModelOperationSchema,
  operation: GenerationOperation,
): boolean {
  const operationDefinition = operationSchema[operation];
  if (!isRecord(operationDefinition)) return false;
  const request = operationDefinition["request"];
  return isRecord(request) && request["promptMode"] === "prompt_or_media";
}

function fallbackParameters(
  modelId: string,
  operation: GenerationOperation,
): Record<string, unknown> {
  if (operation === "text_to_image") return textToImageParameters(modelId);
  if (operation === "image_to_image") return imageToImageParameters(modelId);
  if (operation === "video_generation") return videoParameters(modelId);
  return {};
}

export function isFzyVideoSchema(operationSchema: ModelOperationSchema): boolean {
  const operation = operationSchema["video_generation"];
  return isRecord(operation) && operation["requestProfileId"] === FZY_VIDEO_PROFILE;
}

export function modelParameterCapabilities(
  operationSchema: ModelOperationSchema,
  operation: GenerationOperation,
  modelId: string,
): readonly ModelParameterCapability[] {
  const operationValue = operationSchema[operation];
  const operationDefinition = isRecord(operationValue) ? operationValue : null;
  const declaredParameters = operationDefinition?.["parameters"];
  const draftProfile = operationDefinition?.["requestProfileId"] === SEEDANCE_DRAFT_PROFILE_ID;
  const fzyProfile =
    operationDefinition?.["requestProfileId"] === FZY_IMAGE_PROFILE ||
    operationDefinition?.["requestProfileId"] === FZY_VIDEO_PROFILE;
  if (!isRecord(declaredParameters)) {
    if (fzyProfile) return [];
    if (operationDefinition && !perTaskVideoProfile(modelId) && !isPixverseVideoModel(modelId))
      return [];
    const fallback = fallbackParameters(modelId, operation);
    return Object.entries(fallback)
      .flatMap(([key, value], index) => parameterCapability(key, value, undefined, index) ?? [])
      .sort((left, right) => left.order - right.order);
  }

  const fallback = fzyProfile
    ? {}
    : draftProfile
      ? seedanceDraftVideoParameters()
      : fallbackParameters(modelId, operation);
  // 升级前保存的 Wan / 海外 Dreamina Seedance / Veo / Vidu / gpt-image / Gemini 图片
  // 定义带有显式 `parameters: {}`；通用模型仍把空对象视为权威声明，但这些已知契约
  // 需要立即回退到当前档案，避免节点参数区空白。
  const effectiveParameters =
    (perTaskVideoProfile(modelId) ||
      isWan30VideoModel(modelId) ||
      isVeoVideoModel(modelId) ||
      isViduVideoModel(modelId) ||
      isMinimaxH3VideoModel(modelId) ||
      isPixverseVideoModel(modelId) ||
      isRdVideoModel(modelId) ||
      isMoyuKling45Model(modelId) || isMoyuKlingV4Model(modelId) ||
      /^kling-(?:(?:video-)?v3(?:\.0)?|3\.0)(?:-omni)?$/i.test(modelId) ||
      isGptImageModel(modelId) ||
      isGeminiImageModel(modelId) ||
      isSeedreamImageModel(modelId) ||
      draftProfile ||
      (isDreaminaSeedanceVideoModel(modelId) && Object.keys(fallback).length > 0)) &&
    Object.keys(declaredParameters).length === 0
      ? fallback
      : draftProfile
        ? { ...fallback, ...declaredParameters }
        : declaredParameters;
  return Object.entries(effectiveParameters)
    .flatMap(([key, value], index) => parameterCapability(key, value, fallback[key], index) ?? [])
    .sort((left, right) => left.order - right.order);
}

export function resolvedParameterValue(
  capability: ModelParameterCapability,
  values: Readonly<Record<string, ModelParameterValue>>,
): ModelParameterValue {
  const value = values[capability.key];
  return isParameterValue(value) ? value : capability.defaultValue;
}

/** 程序化写入（智能体计划等）提交前的取值校验；返回给人话问题，null 表示可用。 */
export function parameterValueIssue(
  capability: ModelParameterCapability,
  value: ModelParameterValue,
): string | null {
  if (capability.type === "boolean")
    return typeof value === "boolean" ? null : "需要 true 或 false。";
  if (capability.options.length > 0) {
    return capability.options.some((option) => option.value === value)
      ? null
      : `可选值：${capability.options.map((option) => `${option.value}（${option.label}）`).join("、")}。`;
  }
  if (capability.type === "string")
    return typeof value === "string" && value.trim().length > 0 ? null : "需要非空文本。";
  if (typeof value !== "number" || !Number.isFinite(value))
    return capability.type === "integer" ? "需要整数。" : "需要数字。";
  if (capability.type === "integer" && !Number.isInteger(value)) return "需要整数。";
  if (capability.minimum != null && value < capability.minimum)
    return `不能小于 ${capability.minimum}。`;
  if (capability.maximum != null && value > capability.maximum)
    return `不能大于 ${capability.maximum}。`;
  return null;
}

export function generationParameters(
  capabilities: readonly ModelParameterCapability[],
  values: Readonly<Record<string, ModelParameterValue>>,
  _hasMediaInputs: boolean,
): Record<string, ModelParameterValue> {
  void _hasMediaInputs;
  // A cached schema supplies defaults, but cannot veto a newer remote capability or
  // silently replace a saved user choice. Keep all explicit serializable values.
  const parameters = Object.fromEntries(
    Object.entries(values).filter((entry): entry is [string, ModelParameterValue] =>
      isParameterValue(entry[1]),
    ),
  );
  for (const capability of capabilities) {
    if (!capability.optional && parameters[capability.key] == null) {
      parameters[capability.key] = capability.defaultValue;
    }
  }
  return parameters;
}

/** 模型是否支持批量数量参数 `n`：支持时一次请求生成多张，不再拆分多个独立任务。 */
export function modelSupportsBatchCount(
  operationSchema: ModelOperationSchema,
  operation: GenerationOperation,
  modelId: string,
): boolean {
  return modelParameterCapabilities(operationSchema, operation, modelId).some(
    (capability) => capability.key === "n" && capability.type === "integer",
  );
}
import { pixverseActionRestriction } from "./canvasModelCapabilities";
