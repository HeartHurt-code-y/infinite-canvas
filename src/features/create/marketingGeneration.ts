import {
  backendErrorMessage, generationClient, textGenerationClient,
  type GenerationOperation, type StartGenerationCommand,
} from "../../lib/backend";
import { isSeedance25VideoModel, isWan30VideoModel, modelParameterCapabilities, parameterValueIssue, type ModelParameterValue } from "../../lib/modelCapabilities";
import { isLiveStatus } from "./createModel";
import { isCreateSeedream55 } from "./createSeedream55";
import { buildCreateExplicitMedia, buildSubmitParameters, referenceTargetOf, type CreateModelOption, type CreateReference } from "./useCreateSession";

export const MARKETING_STUDIO_ID = "create-marketing";
export const MARKETING_SKILLS = [
  { label: "爆款广告视频", value: "爆款广告视频", description: "针对商品制作完整广告视频。", output: "video" },
  { label: "广告创意复刻", value: "广告创意复刻", description: "沿用参考广告的镜头与节奏，换成自己的商品。", output: "video" },
  { label: "元素替换", value: "元素替换", description: "根据参考视频逐镜头保留画面，只替换指定主体。", output: "video" },
  { label: "视频本地化", value: "视频本地化", description: "为目标市场改写视频的文案、语言和呈现方式。", output: "video" },
  { label: "批量广告生成", value: "批量广告生成", description: "为同一个商品设计需求范围内的多版广告。", output: "auto" },
] as const;

type Output = "image" | "video";
export type AgentOutput = Output | "auto";
export type TemplateSlot = "product" | "character" | "character2";
export const TEMPLATE_SLOT_LABELS = { product: "商品", character: "角色", character2: "角色 2" } as const;

export interface MarketingVideoTemplate {
  readonly name: string;
  readonly index: number;
  readonly ratio: "9:16" | "16:9";
  readonly sourceRatio?: "9:16" | "16:9";
  readonly seconds: number;
  readonly slots: readonly TemplateSlot[];
}

export const MARKETING_VIDEO_TEMPLATES: readonly MarketingVideoTemplate[] = [
  { name: "香水特写广告", index: 2, ratio: "9:16", seconds: 13, slots: ["product", "character"] },
  { name: "云层大广角创意视频", index: 4, ratio: "16:9", seconds: 14, slots: ["product", "character"] },
  { name: "双人说唱", index: 5, ratio: "16:9", seconds: 15, slots: ["character", "character2"] },
  { name: "沙尘凹陷产品浮出创意", index: 6, ratio: "9:16", seconds: 12, slots: ["product"] },
  { name: "饮品展示广告", index: 10, ratio: "9:16", seconds: 12, slots: ["product"] },
  { name: "产品场景切换", index: 11, ratio: "9:16", sourceRatio: "16:9", seconds: 7, slots: ["product"] },
  { name: "慢镜头旋转广告", index: 14, ratio: "9:16", seconds: 10, slots: ["product"] },
  { name: "蜘蛛侠运镜", index: 15, ratio: "16:9", seconds: 9, slots: ["character"] },
  { name: "多场景分镜广告", index: 17, ratio: "9:16", sourceRatio: "16:9", seconds: 23, slots: ["product"] },
];

export const marketingTemplateVideo = (entry: MarketingVideoTemplate): string =>
  `/create-marketing/templates/case-${String(entry.index).padStart(2, "0")}.mp4`;

export function templateEditParameters(model: CreateModelOption) {
  const capabilities = modelParameterCapabilities(model.operationSchema, "video_generation", model.remoteModelId);
  const requested = [
    { keys: ["ratio", "aspect_ratio"], value: "adaptive" },
    { keys: ["resolution"], value: "720p" },
    { keys: ["duration"], value: -1 },
  ] as const;
  const parameters: Record<string, ModelParameterValue> = {};
  for (const setting of requested) {
    const cap = capabilities.find(item => setting.keys.some(key => key === item.key) && !item.requiresNoMedia);
    if (!cap) return null;
    const value = cap.options.find(option => String(option.value).toLowerCase() === String(setting.value).toLowerCase())?.value
      ?? setting.value;
    if (parameterValueIssue(cap, value)) return null;
    parameters[cap.key] = value;
  }
  const task = capabilities.find(item => item.key === "omni_reference_task_type");
  if (task && !parameterValueIssue(task, "edit")) parameters[task.key] = "edit";
  return parameters;
}

export function marketingTemplateModels(models: readonly CreateModelOption[]) {
  return models.filter(item => item.operations.includes("video_generation")
    && (isSeedance25VideoModel(item.remoteModelId) || isWan30VideoModel(item.remoteModelId)) && templateEditParameters(item));
}

export async function startMarketingMedia(
  model: CreateModelOption, operation: Exclude<GenerationOperation, "text_generation">, prompt: string,
  references: readonly CreateReference[], overrides: Readonly<Record<string, ModelParameterValue>>,
  videoTaskType?: StartGenerationCommand["videoTaskType"],
) {
  const capabilities = modelParameterCapabilities(model.operationSchema, operation, model.remoteModelId);
  const parameters = buildSubmitParameters(capabilities, overrides, references.length > 0);
  const command: StartGenerationCommand = {
    clientTaskId: crypto.randomUUID(),
    canvasId: MARKETING_STUDIO_ID,
    sourceNodeId: MARKETING_STUDIO_ID,
    operation,
    modelDefinitionId: model.modelDefinitionId,
    providerConnectionId: model.providerConnectionId,
    parameters,
    ...(videoTaskType ? { videoTaskType } : {}),
    prompt: [{ kind: "text", text: prompt }],
    explicitMedia: buildCreateExplicitMedia(references),
  };
  return generationClient.start(command);
}

type PlanItem = { output: Output; prompt: string };

function readPlan(text: string, allowed: readonly Output[], maximum: number): PlanItem[] {
  let plan: unknown;
  try {
    plan = JSON.parse(text.trim().replace(/^\x60\x60\x60(?:json)?\s*|\s*\x60\x60\x60$/gi, ""));
  } catch {
    throw new Error("策划模型没有返回可执行的生成方案。可以在记录里查看原文。");
  }
  if (!plan || typeof plan !== "object" || !("items" in plan) || !Array.isArray(plan.items)
    || !plan.items.length || plan.items.length > maximum) {
    throw new Error("策划方案的产物数量超出本次设置，未提交媒体任务。");
  }
  return plan.items.map(item => {
    if (!item || !allowed.includes(item.output) || typeof item.prompt !== "string" ||
      !item.prompt.trim() || item.prompt.length > 4000) {
      throw new Error("策划方案含有无效的产物类型或提示词，未提交媒体任务。");
    }
    return { output: item.output, prompt: item.prompt.trim() };
  });
}

type AgentRequest = {
  planner: CreateModelOption;
  models: readonly CreateModelOption[];
  prompt: string;
  skill: string;
  output: AgentOutput;
  maximum: number;
  references: readonly CreateReference[];
  signal: AbortSignal;
  onStage: (stage: string) => void;
  onReceipt: () => Promise<void>;
};

function selectModel(models: readonly CreateModelOption[], operation: GenerationOperation) {
  const matching = models.filter(item => item.operations.includes(operation));
  return matching.find(item => operation === "video_generation" ? isSeedance25VideoModel(item.remoteModelId)
    : isCreateSeedream55(item.remoteModelId)) ?? matching[0];
}

export async function runMarketingAgent(request: AgentRequest): Promise<void> {
  const { planner, models, prompt, skill, maximum, references, signal, onStage, onReceipt } = request;
  const onlyImages = references.every(item => item.mediaType === "image");
  const imageOperation = references.length ? "image_to_image" : "text_to_image";
  const imageModel = onlyImages ? selectModel(models, imageOperation) : undefined;
  const videoModel = selectModel(models, "video_generation");
  const selectedSkill = MARKETING_SKILLS.find(item => item.value === skill);
  const preference = request.output === "auto" ? selectedSkill?.output ?? "auto" : request.output;
  const allowed: Output[] = [];
  if (imageModel && preference !== "video") allowed.push("image");
  if (videoModel && preference !== "image") allowed.push("video");
  if (!allowed.length) throw new Error("生成偏好与已配置模型不匹配。请调整产物类型或接入对应模型。");

  const planningPrompt = [
    "你是广告制作导演。根据需求准备可直接发送给图像或视频生成模型的广告提示词。",
    selectedSkill && `编排技能：${selectedSkill.label}。 ${selectedSkill.description}`,
    `产物类型仅能从 ${allowed.join("、")} 中选择，最多 ${maximum} 条，没有明确请求多版时只生成一条。`,
    '严格输出 JSON 对象，结构为 {"items":[{"output":"image","prompt":"..."}]}。prompt 写完整画面、商品、灯光、构图。视频还要写分镜和声音。',
    "保持参考素材的真实商品事实。素材引用沿用用户提供的顺序；有角色或视频时请在提示词明确其用途。",
    `用户需求：${prompt}`,
  ].filter(Boolean).join("\n");

  signal.throwIfAborted();
  onStage("正在策划广告…");
  const planId = await textGenerationClient.start({
    canvasId: MARKETING_STUDIO_ID, sourceNodeId: MARKETING_STUDIO_ID,
    providerConnectionId: planner.providerConnectionId, modelDefinitionId: planner.modelDefinitionId,
    userPrompt: planningPrompt,
    referenceInputs: references.map(item => ({ target: referenceTargetOf(item), displayName: item.name })),
  });
  await onReceipt();
  const deadline = Date.now() + 5 * 60_000;
  let text: string | undefined;
  while (Date.now() < deadline) {
    signal.throwIfAborted();
    const plan = await generationClient.getProgress(planId);
    if (plan.summary.status === "succeeded") {
      text = plan.textOutput?.optimizedPrompt;
      break;
    }
    if (!isLiveStatus(plan.summary.status)) throw new Error(backendErrorMessage(plan.finalError ?? "广告策划未完成。"));
    await new Promise<void>(resolve => window.setTimeout(resolve, 1600));
  }
  if (!text) throw new Error("未收到策划结果，媒体任务没有提交。可以查看生成记录。");
  const plan = readPlan(text, allowed, maximum);
  let submitted = 0;
  for (const item of plan) {
    signal.throwIfAborted();
    try {
      onStage(`正在提交广告 ${submitted + 1} / ${plan.length}…`);
      const isVideo = item.output === "video";
      const model = isVideo ? videoModel : imageModel;
      if (!model) throw new Error("广告产物的模型不可用。");
      const caps = modelParameterCapabilities(model.operationSchema, isVideo ? "video_generation" : imageOperation, model.remoteModelId);
      const overrides = caps.some(cap => cap.key === "n" && !parameterValueIssue(cap, 1)) ? { n: 1 } : {};
      await startMarketingMedia(model, isVideo ? "video_generation" : imageOperation, item.prompt, references, overrides);
      submitted += 1;
    } catch (error) {
      if (submitted) throw new Error(`已提交 ${submitted} 条广告。${backendErrorMessage(error)}`);
      throw error;
    } finally {
      await onReceipt();
    }
  }
}
