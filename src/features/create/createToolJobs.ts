import * as v from "valibot";
import {
  generationClient, textGenerationClient, type GenerationOperation, type ProviderCatalogEntry,
  type StartGenerationCommand,
} from "../../lib/backend";
import { canvasImageClient, resolveImageUpscaler } from "../../lib/canvasImage";
import { invokeDesktop } from "../../lib/ipc";
import { isPixverseVideoModel, isSeedance25VideoModel, modelParameterCapabilities, parameterValueIssue, type ModelParameterCapability } from "../../lib/modelCapabilities";
import { preferredPanoramaParameters } from "../../lib/panoramaParameters";
import { PANORAMA_INSTRUCTION } from "../../lib/panorama";
import type { CREATE_RELIGHT_BRIGHTNESSES, RelightAngles, RelightDiffusion } from "../../lib/imageRelight";
import { ARK_ADAPTER_ID, ATLASCLOUD_ADAPTER_ID, TOPAZ_ADAPTER_ID, MEDIAKIT_ADAPTER_ID } from "../../lib/providerAdapters";
import { pixverseActionRestriction, videoModelCapabilities } from "../../lib/canvasModelCapabilities";
import { canvasVideoModeRestriction } from "../../lib/canvasVideoMode";
import { videoPreparationClient } from "../../lib/videoPreparation";
import { clipRenderClient } from "../../lib/videoClipEditing";
import { prepareCanvasMediaSource } from "../../lib/videoLocalEdit";
import { videoRetakeClient, retakeRangeIssue } from "../../lib/videoRetake";
import { stageCanvasRegionImages } from "../workspace/canvasDerivedImage";
import { isImageGenerationModel, isVideoGenerationModel } from "../workspace/workspaceModel";
import type { CreateTool } from "./createTools";
import { CREATE_SOURCE_NODE_ID } from "./createModel";
import { nearestToolRatio, toolSizeKey, type ToolImageSize } from "./createToolDimensions";
import { stageMotionContactSheet, stageToolUpscaleInput } from "./createToolFiles";
import { readCanvasAudioWaveform } from "../workspace/CanvasAudioWaveform";
import { toolMediaSrc } from "./CreateToolPreview";
import type { VideoRemakeMode } from "./createToolTemplateCatalog";
import { buildSubmitParameters, referenceRoleOf, referenceTargetOf, type CreateReference } from "./useCreateSession";

const VIDEO_TASKS = new Set(["video_recreate", "video_edit", "video_extend", "video_multi_size", "video_partial_reshoot", "digital_human"]);
const MASK_TASKS = new Set(["image_inpaint", "image_inpaint_remove", "image_outpaint"]);
const MARK_TASKS = new Set(["image_edit", "video_edit", "smart_edit"]);
const MARKETING_TASKS = new Set(["product_photography", "product_poster"]);
const DIGITAL_HUMAN_ARTICULATION = [
  "严格以原音频驱动口型。第一声发出前和停顿、静音、说完后，双唇自然合拢，可眨眼呼吸，保持安静的嘴部形状。",
  "先做对应的闭唇或预备口型，听到发音才打开嘴。普通话的 m、b、p 用双唇短暂闭合并随声释放，a 自然纵向张开。",
  "发 o、uo 等圆唇韵母时，嘴唇收圆并保持到该音结束，圆唇后回到闭口。避免横向咧嘴、露齿笑和静音时空嚼。",
  "保留人物身份和画风，嘴部细微变化随原语音起止，头部和上身放松自然。",
].join("");

export const toolUsesMask = (tool: CreateTool) => MASK_TASKS.has(tool.id);
export const toolUsesMarks = (tool: CreateTool) => MARK_TASKS.has(tool.id);
export const toolUsesOutputType = (tool: CreateTool) => MARKETING_TASKS.has(tool.id);

const instructions: Readonly<Record<string, string>> = {
  smart_edit: "根据用户描述修改原素材。保持未要求修改的主体、布局、色彩和背景。第一项参考是原素材。",
  image_edit: "根据标记位置和用户描述精准编辑原图，保留其他区域。",
  image_detail_repair: "修复原图中的模糊、锯齿和压缩瑕疵，恢复自然的纹理与清晰边缘。保持原图画幅、构图、主体身份、颜色、光照和文字，不新增、移动或删除元素，不做风格化。",
  video_edit: "按标记位置编辑原视频，保持没有指定修改的动作、节奏、镜头和声音。",
  image_remake: "参考第一张图的构图、光影和风格，用后续参考里的主体重新创作。保持新主体的可辨识特征。",
  outfit_swap: "参考第一张图的妆容、发型与衣着，对后续人物图做妆造变换。保留人物身份、面部特征与姿态。",
  ad_poster_remake: "按第一张广告参考图的视觉层级、布局和比例重制海报，使用后续图的商品，保留新商品的外观与标志。",
  product_replacement: "把第一张场景图里的商品换成第二张图里的商品，适配原位置的视角、大小、接触阴影和反光，保留原场景。",
  product_photography: "围绕参考商品制作专业棚拍级视觉，完整保留商品外观、比例、材质和标志，背景、灯光和构图服务于商品展示。",
  product_poster: "制作商品广告，保留商品外观、比例、材质和标志，用清晰的构图呈现用户明确提供的卖点。",
  video_extend: "从参考视频末尾自然续写后续镜头，保持人物、服饰、场景、光影、节奏和声音的连贯。",
  video_multi_size: "将整段参考视频重新构图为目标比例，补全超出原画幅的背景，保留主体、时间顺序、相机运镜和声音。",
  image_multi_size: "将原图重排为目标比例。保持原有文字与标志准确，补全背景并使主要内容完整可见。",
  image_translation: "翻译画面中可辨认的文字并替换原文，保持图片其它像素的视觉内容、字号层级、风格和排版。",
  "image.panorama": `参考原图的场景结构、家具、材质和配色，并推断原视角外的环境。${PANORAMA_INSTRUCTION}`,
  image_inpaint: "按描述重绘蒙版覆盖区域，且保持未选区域的内容。",
  image_inpaint_remove: "移除蒙版覆盖的内容，按周围原图自然补全背景。",
  image_outpaint: "在蒙版可编辑区域重新生成向四周自然延展的画面，延展到输出的每条边，保留蒙版保护的原图及其位置。底图边缘预填的色彩只用于指引衔接。不要添加黑边、相框、拼贴接缝或空白区。",
  digital_human: "根据人物图片和音频生成对口型的视频，保持人物身份和自然表情。",
};

export interface ToolOptions {
  readonly prompt: string;
  readonly ratios: readonly string[];
  readonly template?: { readonly name: string; readonly instruction?: string };
  readonly productAngle?: string;
  readonly outputRatio?: string;
  readonly outputResolution?: string;
  readonly outputDuration?: number;
  readonly outputSize?: string;
  readonly referenceLabels?: readonly string[];
  readonly language: string;
  readonly outputType: "image" | "video";
  readonly remakeMode: VideoRemakeMode;
  readonly scale: 2 | 4 | 6;
  readonly resolution: string;
  readonly range: readonly [number, number];
  readonly marks: readonly string[];
  readonly rotation: number;
  readonly tilt: number;
  readonly cameraScale?: number;
  readonly wideAngle?: boolean;
  readonly brightness: (typeof CREATE_RELIGHT_BRIGHTNESSES)[number];
  readonly lightDiffusion: RelightDiffusion;
  readonly lightAngles?: RelightAngles | undefined;
  readonly color: string;
  readonly lightDirection: import("../../lib/imageRelight").LightDirection;
  readonly rimDirection?: import("../../lib/imageRelight").RimLightDirection | undefined;
  readonly region?: { readonly image: HTMLCanvasElement; readonly mask: HTMLCanvasElement };
  readonly markup?: { readonly image: HTMLCanvasElement; readonly layer: HTMLCanvasElement };
}

const remakeInstructions: Record<VideoRemakeMode, string> = {
  主体替换: "以第一个视频为待替换样片。把指定主体替换成后续参考图片里的主体，保留原片的镜头、动作节奏、构图和未指定修改的内容。",
  动作模仿: "让后续参考图片里的主体做出第一个视频中的动作，按原来的顺序、幅度和节奏复现，保留参考图片主体身份。",
  创意复刻: "借鉴第一项视频的创意、运镜、镜头顺序和节奏，用后续参考图片里的商品、角色或物品重新演绎。",
};

type Provider = ProviderCatalogEntry["provider"];
type Model = ProviderCatalogEntry["models"][number];
export interface ToolModel { readonly provider: Provider; readonly model: Model | null; readonly name: string }
export interface ToolJob {
  readonly id: string;
  readonly kind: "generation" | "retake" | "local" | "preparation";
  readonly label: string;
  readonly imageSize?: ToolImageSize;
  readonly reverseCanvas?: boolean;
  readonly localPath?: string;
  readonly localVideo?: boolean;
  readonly canvasId?: string;
}

export async function findSubmittedToolJob(tool: CreateTool, id: string, ratio?: string, imageSize?: ToolImageSize, language?: string): Promise<ToolJob | null> {
  if (tool.id === "media_reverse") return null;
  const retake = tool.id === "video_partial_reshoot";
  const recorded = await (retake ? videoRetakeClient.get(id) : generationClient.getProgress(id)).catch(() => null);
  if (!recorded) return null;
  const suffix = language ?? (imageSize ? toolSizeKey(imageSize) : ratio);
  return { id, kind: retake ? "retake" : "generation", label: suffix ? `${tool.title} ${suffix}` : tool.title, ...(imageSize ? { imageSize } : {}) };
}

export function toolOperation(tool: CreateTool, source: CreateReference | undefined, output: ToolOptions["outputType"]): GenerationOperation {
  if (tool.id === "media_reverse") return "text_generation";
  if (VIDEO_TASKS.has(tool.id) || source?.mediaType === "video" || (toolUsesOutputType(tool) && output === "video")) return "video_generation";
  return "image_to_image";
}

const outputParameterKeys = {
  ratio: ["ratio", "aspect_ratio", "aspectRatio"],
  resolution: ["resolution", "output_resolution", "video_resolution"],
  duration: ["duration", "duration_seconds", "seconds"],
  size: ["size"],
} as const;

export function toolOutputCapability(capabilities: readonly ModelParameterCapability[], field: keyof typeof outputParameterKeys) {
  return capabilities.find(capability => !capability.requiresNoMedia && (outputParameterKeys[field] as readonly string[]).includes(capability.key));
}

export function toolVideoInputIssue(choice: ToolModel, tool: CreateTool, references: readonly CreateReference[]) {
  if (!choice.model) return undefined;
  const policy = videoModelCapabilities(choice.provider.adapterId, choice.model.remoteModelId);
  const issue = canvasVideoModeRestriction(policy,
    tool.id === "video_recreate" ? "reference" : "auto", references.map(reference => ({ kind: reference.mediaType })));
  if (issue && policy?.modes.includes("first_frame") && !policy.modes.includes("reference") && references.length > 1
    && references.every(reference => reference.mediaType === "image")) {
    return "当前模型在这个工具中只支持一张首帧图。请移除其他图片，或切换到支持多图参考的模型。";
  }
  return issue;
}

async function digitalHumanSilence(audio: CreateReference | undefined): Promise<string> {
  if (audio?.kind !== "local_file" || !audio.path) return "";
  try {
    const { durationSeconds } = await clipRenderClient.probeAudio(referenceTargetOf(audio));
    if (durationSeconds > 15) return "";
    const { peaks } = await readCanvasAudioWaveform(audio.path);
    if (!peaks.some(peak => peak > 0.1)) return "";
    // Guide sustained silence only. Keep a margin around transitions because the preview
    // waveform is binned and a quiet frame does not establish a phoneme boundary.
    const bin = durationSeconds / peaks.length;
    const ranges: string[] = [];
    let start = 0;
    for (let end = 0; end <= peaks.length; end++) {
      if (end < peaks.length && peaks[end]! < 0.025) continue;
      const from = start === 0 ? 0 : start * bin + 0.02;
      const to = end === peaks.length ? durationSeconds : end * bin - 0.02;
      if (to - from >= 0.24) ranges.push(`${from.toFixed(2)}–${to.toFixed(2)}`);
      if (ranges.length === 8) break;
      start = end + 1;
    }
    return ranges.length ? `从视频开头计时，实测完全安静的区间（秒）：${ranges.join("、")}。每段安静时让上下唇轻合，保留自然眨眼、呼吸和肢体动作；嘴部仅按发音起伏，不补说话动作。` : "";
  } catch {
    return "";
  }
}

async function describeReverseAudio(path: string | undefined, duration: number): Promise<string> {
  const fallback = "有音轨，辨别声音内容";
  if (!path) return fallback;
  const wave = await readCanvasAudioWaveform(path).catch(() => null);
  if (!wave?.peaks.length) return fallback;
  const bin = duration / wave.peaks.length;
  const ranges: { start: number; end: number }[] = [];
  wave.peaks.forEach((peak, index) => {
    if (peak <= .06) return;
    const start = index * bin, end = (index + 1) * bin;
    const last = ranges.at(-1);
    if (last && start - last.end < bin * 1.1) last.end = end;
    else ranges.push({ start, end });
  });
  if (!ranges.length) return "原始文件有音轨，但实测全程未检测到可辨声音";
  const intervals = ranges.map(range => {
    const onset = wave.onsets.find(value => Math.abs(value - range.start) <= bin);
    return `${(onset ?? range.start).toFixed(2)}–${range.end.toFixed(2)} 秒`;
  }).join("、");
  return `实测首条音轨有明显声音的区间为 ${intervals}，只在这些区间描述实际听到的内容。不要按画面运动臆造同步音效，也不要把同一次发声重复写进多个区间`;
}

export function toolModels(catalogue: readonly ProviderCatalogEntry[], tool: CreateTool,
  source: CreateReference | undefined, output: ToolOptions["outputType"], configuredOnly = false): readonly ToolModel[] {
  const operation = toolOperation(tool, source, output);
  const enabled = catalogue.filter(({ provider }) => provider.enabled && !provider.paused);
  const providerModels = (adapters: readonly string[]) => enabled.filter(({ provider }) => adapters.includes(provider.adapterId))
    .map(({ provider }) => ({ provider, model: null, name: provider.displayName }));
  if (tool.id === "super_resolution") {
    if (source?.mediaType === "video") return providerModels([TOPAZ_ADAPTER_ID, MEDIAKIT_ADAPTER_ID]);
    return enabled.flatMap(entry => {
      const upscale = resolveImageUpscaler(enabled, entry.provider.id);
      if (!upscale) return [];
      const configured = entry.models.find(item => item.remoteModelId === upscale.model.remoteModelId
        && item.operations.includes("image_to_image"));
      if (configuredOnly && !configured) return [];
      const model = configured ?? upscale.model;
      return [{ provider: entry.provider, model, name: `${model.displayName} · ${entry.provider.displayName}` }];
    });
  }
  if (tool.id === "image.layer-decompose") return providerModels([ATLASCLOUD_ADAPTER_ID]);
  if (tool.id === "image.cutout") return [];
  const modelsForTool = enabled.flatMap(({ provider, models }) => models.flatMap(model => {
    if (!model.operations.includes(operation)) return [];
    if (operation === "image_to_image" && !isImageGenerationModel(model)) return [];
    if (toolUsesMask(tool) && (provider.adapterId !== ATLASCLOUD_ADAPTER_ID
      || !/^openai\/gpt-image-2\.6-(?:flare|sunburst)\/edit$/.test(model.remoteModelId))) return [];
    if (operation === "video_generation" && !isVideoGenerationModel(model)) return [];
    if (tool.id === "digital_human" && (!isPixverseVideoModel(model.remoteModelId) || pixverseActionRestriction(model.remoteModelId, "avatar"))) return [];
    if (tool.id === "video_recreate") {
      const policy = videoModelCapabilities(provider.adapterId, model.remoteModelId);
      if (!(policy?.modes.includes("reference") && policy.inputKinds.includes("video") && policy.inputKinds.includes("image"))) return [];
    } else if (operation === "video_generation" && tool.slots[0]?.[1].includes("video") && !isSeedance25VideoModel(model.remoteModelId)) return [];
    if (tool.id === "media_reverse" && source?.mediaType === "video" && !/(?:^|\/)gemini-/i.test(model.remoteModelId)) return [];
    return [{ provider, model, name: `${model.displayName} · ${provider.displayName}` }];
  }));
  if (tool.id === "digital_human") return [
    ...enabled.filter(({ provider }) => provider.adapterId === ATLASCLOUD_ADAPTER_ID).flatMap(({ provider, models }) => {
      const model = models.find(item => item.remoteModelId === "bytedance/avatar-omni-human-v1.5"
        && item.operations.includes("video_generation")) ?? null;
      return configuredOnly && !model ? [] : [{ provider, model, name: `${model?.displayName ?? "OmniHuman 1.5"} · ${provider.displayName}` }];
    }), ...modelsForTool,
  ];
  if (toolUsesOutputType(tool) && output === "video") {
    return modelsForTool.sort((left, right) => Number(isSeedance25VideoModel(right.model.remoteModelId))
      - Number(isSeedance25VideoModel(left.model.remoteModelId))
      || Number(right.provider.adapterId === ARK_ADAPTER_ID) - Number(left.provider.adapterId === ARK_ADAPTER_ID));
  }
  return modelsForTool;
}

export const toolModelKey = ({ provider, model }: ToolModel) => JSON.stringify([provider.id, model?.definitionId ?? null]);

export async function startToolJob(canvasId: string, tool: CreateTool, selected: ToolModel, references: readonly CreateReference[], options: ToolOptions, id: string, ratio?: string, imageSize?: ToolImageSize): Promise<ToolJob> {
  const { provider, model } = selected;
  const source = references[0];
  if (!source) throw new Error("请先添加素材。");
  const operation = toolOperation(tool, source, options.outputType);
  const history = { canvasId,
    sourceNodeId: CREATE_SOURCE_NODE_ID, providerConnectionId: provider.id, modelDefinitionId: model?.definitionId ?? "" };
  const suffix = tool.id === "image_translation" ? options.language : imageSize ? toolSizeKey(imageSize) : ratio;
  const registered = (taskId: string): ToolJob => ({ kind: "generation", id: taskId, label: suffix ? `${tool.title} ${suffix}` : tool.title, ...(imageSize ? { imageSize } : {}) });
  const explicitMedia = references.map((reference, index) => ({
    target: referenceTargetOf(reference), role: referenceRoleOf(reference.mediaType), displayNameSnapshot: reference.name,
    typePosition: references.slice(0, index + 1).filter(item => item.mediaType === reference.mediaType).length, contentIndex: index + 1,
  }));
  if (tool.id === "media_reverse") {
    const video = source.mediaType === "video";
    const prepared = video && source.kind !== "local_file" ? await prepareCanvasMediaSource(explicitMedia[0]!.target) : undefined;
    let contactSheet;
    let audioState = "以实际素材为准";
    try {
      if (video) {
        const audio = videoPreparationClient.probe(explicitMedia[0]!.target).then(probe => probe.audioStreams.length
          ? describeReverseAudio(prepared?.path ?? source.path, probe.durationSeconds)
          : "原始文件没有音轨，全程静默").catch(() => "以实际素材为准");
        const [frames, sound] = await Promise.all([stageMotionContactSheet(prepared?.src ?? toolMediaSrc(source), id), audio]);
        contactSheet = frames;
        audioState = sound;
      }
    } finally {
      await prepared?.release();
    }
    const userPrompt = contactSheet
      ? `把所给视频反解为中文复刻分镜提示词。实际素材为 ${contactSheet.width}×${contactSheet.height}、${contactSheet.duration.toFixed(2)} 秒，${audioState}。九帧图按从左到右、从上到下的顺序。独立帧间采样间隔 ${contactSheet.sampleInterval.toFixed(2)} 秒，逐段时间证据为 ${contactSheet.differences.join("；")}。九帧图的编号仅代表顺序。已展示的停顿和变化如与时间证据相符，直接沿用该区间的起止秒数，禁止把九帧出现的顺序换算成新的转折时间。用原片判断每个变化的内容，例如主体动作、摄影机运动、灯光变化或切镜。遇到背景多处同步平移的区间，逐个核对画面锨点；如背景整体左移且角度不变，写镜头向右平移，不把这段加进主体动作。对穿过遮挡物的多主体分开追踪，记录遮挡前、遮挡中、重新出现后的位置与方向。当前景中心有明确位移证据时，按证据写运动方向，坐标 x 向右增大、y 向下增大。前后 x 近似相同而 y 减小时只写垂直向上，不要补写水平位移。原片能明确显示额外的短动作时，可另外细分。\n\n正文先写「全局视听DNA」，涵盖画幅、时长、类型、主体、场景、光影、镜头、节奏与声音。其次按时间写「拉片段」，每段标注片源起止秒数，说明主体、场景锚点和起始状态。每次实际状态变化用单独的时间段，分别写画面主体与表演、镜头调度、影像渲染、声音叙事。最后写结束交接状态及复刻约束。连续的不切镜片段可在同一拉片段内细分，不要把状态变化写成切镜。全局节奏要与分段描述一致。只观察到一次单向移动时，描述开始、移动和停止，不写循环、往返、重复。禁止补编未观察到的动作、素材或声音。只输出中文正文，不添加开场、解释或反问。`
      : "从这张图片逆向写一段可以直接复制生图的完整中文提示词。按主体及位置、构图与画幅、背景留白、颜色材质及图形边缘、光照与投影、视角景别、媒介风格及清晰度顺序描述。引用可明确看见的细节，保留原图布局，禁止补编元素。只输出一段提示词正文，不加标题或解释。";
    return registered(await textGenerationClient.start({ ...history, userPrompt,
      referenceInputs: [{ target: explicitMedia[0]!.target, displayName: source.name }],
      ...(contactSheet ? { multimodalInputs: [contactSheet.reference] } : {}),
    }));
  }

  const capabilities = model ? modelParameterCapabilities(model.operationSchema, operation, model.remoteModelId) : [];
  const parameters = buildSubmitParameters(capabilities, {}, true);
  const generation: StartGenerationCommand = {
    ...history, clientTaskId: id, operation, outputName: registered(id).label, generationCount: 1,
    explicitMedia, prompt: [], parameters,
  };

  if (tool.id === "digital_human" && provider.adapterId === ATLASCLOUD_ADAPTER_ID) {
    const direction = options.prompt.trim();
    const silence = await digitalHumanSilence(references[1]);
    const guided = [direction, DIGITAL_HUMAN_ARTICULATION, silence].filter(Boolean).join("\n");
    return registered(await invokeDesktop("start_canvas_feature_generation", v.string(), {
      tool: "digital_human", generation: {
        ...generation, parameters: { output_resolution: 1080 },
        prompt: [{ kind: "text", text: Array.from(guided).length <= 2000 ? guided : direction }],
      },
    }));
  }

  if (tool.id === "super_resolution") {
    if (source.mediaType === "image") {
      const input = options.resolution === "8k" && imageSize
        ? await stageToolUpscaleInput(source, imageSize, options.scale, id) : source;
      const request = input === source ? generation : { ...generation, explicitMedia: [
        { ...explicitMedia[0]!, target: referenceTargetOf(input) },
      ] };
      return registered(await canvasImageClient.start({ generation: request, mode: "upscale", upscaleScale: options.scale, upscaleModel: "general" }));
    }
    return registered(await invokeDesktop("start_canvas_video_upscale", v.string(), { generation: { ...generation,
      parameters: { model: provider.adapterId === TOPAZ_ADAPTER_ID ? "topaz" : "volcano", resolution: options.resolution, specifiedModel: "prob-4", slowmo: 1 },
    } }));
  }
  if (tool.id === "image.layer-decompose") {
    return registered(await invokeDesktop("start_canvas_feature_generation", v.string(), {
      tool: "image_layers", generation: { ...generation, prompt: options.prompt ? [{ kind: "text", text: options.prompt }] : [] },
    }));
  }
  if (tool.id === "video_partial_reshoot") {
    const target = explicitMedia[0]!.target;
    const measured = await videoPreparationClient.probe(target);
    const prompt = [options.prompt.trim(), options.marks.length ? `以下是用于定位修改对象的编辑注释，时间从片段开头计，坐标以画面左上角为原点：${options.marks.join("；")}。成片只保留实际场景和指定修改，请勿绘制注释框线、箭头、编号、坐标、百分比、时间码、文字或任何编辑界面。` : "",
      references.length > 1 ? "使用后续参考图片辅助修改选中片段。" : ""].filter(Boolean).join("\n");
    const ranges = [{ id: `${id}-range`, start: options.range[0], end: options.range[1], prompt: [{ kind: "text" as const, text: prompt }] }];
    const issue = retakeRangeIssue(ranges, measured.durationSeconds);
    if (issue) throw new Error(issue);
    const job = await videoRetakeClient.start({ id, source: target, sourceIdentity: measured.sourceIdentity, sourceDuration: measured.durationSeconds, ranges,
      generation: { ...generation, videoTaskType: "edit", parameters: { ...parameters, duration: -1, ratio: "adaptive" } },
    });
    return { id: job.id, kind: "retake", label: tool.title };
  }

  const text = [tool.id === "video_extend" && options.outputDuration && `参考 @视频1 的内容，延长视频 ${options.outputDuration} 秒。`,
    instructions[tool.id],
    tool.id === "video_recreate" && remakeInstructions[options.remakeMode],
    tool.id === "image_translation" && `目标语言：${options.language}。`,
    options.template && `效果预设：${options.template.name}。${options.template.instruction ?? ""}`,
    operation === "image_to_image" && options.productAngle && `商品拍摄视角：${options.productAngle}。`,
    (toolUsesOutputType(tool) || tool.layout === "form") && options.referenceLabels?.length
      ? `素材按提交顺序的用途：${options.referenceLabels.map((label, index) => `第 ${index + 1} 项为${label.replace(/^添加/, "")}`).join("；")}。` : "",
    imageSize ? `目标像素：${toolSizeKey(imageSize)}。主体和关键文字不要紧贴边缘。` : (ratio ?? options.outputRatio) && `目标画幅比例：${ratio ?? options.outputRatio}。`,
    options.marks.length && `以下编辑注释仅用于定位修改对象：${options.marks.join("；")}。请勿把注释框线、箭头、文字、编号、坐标、百分比或时间码画进实际画面。`,
    options.prompt.trim(),
  ].filter(Boolean).join("\n");
  const patch: Record<string, unknown> = { ...parameters };
  const ratioControl = toolOutputCapability(capabilities, "ratio");
  const targetRatio = ratio ?? options.outputRatio ?? (imageSize && nearestToolRatio(imageSize, ratioControl?.options.map(item => String(item.value)) ?? ["1:1", "16:9", "9:16"]));
  if (targetRatio && targetRatio !== "原比例") {
    const ratioValue = ratioControl?.options.find(item => String(item.value) === targetRatio)?.value ?? targetRatio;
    if (ratioControl && !parameterValueIssue(ratioControl, ratioValue)) patch[ratioControl.key] = ratioValue;
    else if (operation === "image_to_image" && capabilities.some(item => item.key === "size")) {
      const sizes: Readonly<Record<string, string>> = { "1:1": "1024x1024", "16:9": "1536x1024", "9:16": "1024x1536" };
      const supported = capabilities.find(item => item.key === "size")?.options.find(item => item.value === targetRatio || item.value === sizes[targetRatio]);
      if (supported) patch["size"] = supported.value;
    }
  }
  const [ratioWidth, ratioHeight] = (options.outputRatio ?? "").split(":").map(Number);
  if (operation === "image_to_image" && (imageSize || ratioWidth && ratioHeight) && model?.remoteModelId.startsWith("openai/gpt-image-2.6-")) {
    const requestedRatio = imageSize ? imageSize.width / imageSize.height : ratioWidth! / ratioHeight!;
    const boundedRatio = Math.max(1 / 3, Math.min(3, requestedRatio));
    const area = imageSize ? Math.max(720_000, Math.min(tool.id === "image_translation" && options.outputResolution === "4k" ? 7_500_000 : 3_400_000, imageSize.width * imageSize.height))
      : options.outputResolution === "2k" ? 3_145_728 : options.outputResolution === "4k" ? 7_500_000 : options.outputResolution === "1.5k" ? 1_572_864 : 1_048_576;
    const width = Math.round(Math.sqrt(area * boundedRatio) / 16) * 16;
    const height = Math.round(Math.sqrt(area / boundedRatio) / 16) * 16;
    if (width <= height * 3 && height <= width * 3) patch["size"] = `${width}x${height}`;
  }
  for (const [key, value] of [["resolution", options.outputResolution], ["duration", options.outputDuration], ["size", options.outputSize]] as const) {
    const field = toolOutputCapability(capabilities, key);
    if (!field || value === undefined) continue;
    const matched = field.options.find(item => String(item.value).toLowerCase() === String(value).toLowerCase());
    const normalized = matched?.value ?? value;
    if (!parameterValueIssue(field, normalized)) patch[field.key] = normalized;
  }
  if (tool.id === "digital_human") patch["action"] = "avatar";
  if (tool.id === "product_poster" && options.outputType === "video" && capabilities.some(field => field.key === "generate_audio")) {
    patch["generate_audio"] = true;
  }
  const command: StartGenerationCommand = { ...generation, parameters: patch, prompt: text ? [{ kind: "text", text }] : [] };

  if (options.markup) {
    const files = await stageCanvasRegionImages(id, options.markup.image, options.markup.layer);
    return registered(await canvasImageClient.start({ mode: "element_edit", generation: {
      ...command, explicitMedia: [
        { target: { kind: "local_file", path: files.imagePath, mediaType: "image" }, role: "image", displayNameSnapshot: source.name },
        { target: { kind: "local_file", path: files.maskPath, mediaType: "image" }, role: "markup", displayNameSnapshot: "透明标注层" },
      ],
      prompt: [{ kind: "text", text: `透明标注层仅用于定位。请不要把标注画进最终图。${text}` }],
    } }));
  }
  if (options.region) {
    const files = await stageCanvasRegionImages(id, options.region.image, options.region.mask);
    const request = { ...command, explicitMedia: [
      { target: { kind: "local_file" as const, path: files.imagePath, mediaType: "image" as const }, role: "image", displayNameSnapshot: "编辑底图" },
      { target: { kind: "local_file" as const, path: files.maskPath, mediaType: "image" as const }, role: "mask", displayNameSnapshot: "编辑蒙版" },
    ], parameters: { n: 1, size: `${options.region.image.width}x${options.region.image.height}`, quality: "medium", output_format: "png", background: "opaque" } };
    return registered(await canvasImageClient.start({ mode: "image_to_image", generation: request }));
  }
  if (tool.id === "image.lighting") {
    const nearFrontal = options.lightAngles
      ? Math.min(options.lightAngles.azimuth, 360 - options.lightAngles.azimuth) <= 15
      : /^(?:high-|low-)?front$/.test(options.lightDirection);
    const frontalLighting = "Keep the near-frontal key almost symmetrical across the subject. Shape the existing surfaces with local highlights and shadows. Apply the light color to the entire scene, including the background. Any cast shadow should fall behind the subject, with minimal visible lateral offset.";
    return registered(await canvasImageClient.start({
      generation: { ...command, explicitMedia: explicitMedia.map(input => ({ ...input, role: "reference" })),
        prompt: nearFrontal ? [...command.prompt, { kind: "text", text: frontalLighting }] : command.prompt },
      mode: "image_to_image",
      relight: { version: 1, prompt: options.prompt, direction: options.lightDirection, angles: options.lightAngles, brightness: options.brightness,
        color: options.color, diffusion: options.lightDiffusion, rimDirection: options.rimDirection },
    }));
  }
  if (tool.id === "image.view-control") return registered(await canvasImageClient.start({ generation: command, mode: "image_to_image",
    multiAngle: { version: 1, rotation: options.rotation, tilt: options.tilt, scale: options.cameraScale ?? 50, isWideAngle: options.wideAngle ?? false, promptEnabled: !!options.prompt.trim(), prompt: options.prompt },
  }));
  if (tool.id === "image.panorama") return registered(await canvasImageClient.start({ mode: "image_to_image", panorama: true,
    generation: { ...command, parameters: { ...patch, ...preferredPanoramaParameters(capabilities),
      ...(model?.remoteModelId.startsWith("openai/gpt-image-2.6-") ? { size: options.outputResolution === "4k" ? "3840x1920" : "2048x1024" } : {}) } },
  }));
  if (tool.id === "image_translation") return registered(await canvasImageClient.start({ mode: "image_to_image", generation: command }));
  if (tool.id === "video_extend") return registered(await generationClient.start({ ...command, videoTaskType: "extend" }));
  if (tool.id === "video_recreate") return registered(await generationClient.start({ ...command, videoTaskType: "reference" }));
  if (tool.id === "video_multi_size") {
    // Seedance's edit mode always uses the source aspect ratio; reference mode can change the canvas.
    return registered(await generationClient.start({ ...command, videoTaskType: "reference" }));
  }
  if (operation === "video_generation" && toolUsesMarks(tool)) return registered(await generationClient.start({ ...command, videoTaskType: "edit" }));
  if (operation === "image_to_image") return registered(await canvasImageClient.start({ mode: "image_to_image", generation: command }));
  return registered(await generationClient.start(command));
}
