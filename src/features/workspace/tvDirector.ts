import * as v from "valibot";
import directorConfig from "../../../shared/libtv-director-presets.json";
import type { ConfiguredModel, GenerationOperation } from "../../lib/backend";
import { supportsTextVideoAudio } from "../../lib/canvasModelCapabilities";
import { isVeoVideoModel, modelParameterCapabilities, resolvedParameterValue, type ModelParameterCapability, type ModelParameterValue } from "../../lib/modelCapabilities";
import { directorRoleBindingSchema, directorRoleDraftSchema, type DirectorRoleBinding } from "./directorRoleCatalog";
import { screenplayStepSchema } from "./screenplayCreation";
import type { NodeModelSelection } from "./workspaceModel";

export type DirectorMediaKind = "image" | "video";
export type DirectorModelOption = NodeModelSelection & {
  readonly providerId: string; readonly modelDefinitionId: string; readonly label: string; readonly remoteModelId: string;
  readonly providerName?: string;
  readonly family?: string;
  readonly description?: string;
  readonly capabilities?: string[] | undefined;
};
export type DirectorMediaModelOption = DirectorModelOption & { readonly kind: DirectorMediaKind; readonly providerName: string };

export function describeDirectorTextModel(model: ConfiguredModel, adapter: string) {
  const id = model.remoteModelId.toLowerCase();
  const modelName = id.split("/").at(-1) ?? id;
  const family = ([
    ["gemini", "Gemini"], ["claude", "Claude"], ["gpt", "GPT"], ["qwen", "千问"], ["doubao", "豆包"],
  ] as const).find(([prefix]) => modelName.startsWith(prefix))?.[1];
  const hasNativeVideo = supportsTextVideoAudio(adapter, id);
  const hasGeminiParts = modelName.startsWith("gemini");
  const hasClaudeImages = modelName.startsWith("claude");
  const description = hasNativeVideo ? "可结合视频和音频参考，整理剧情与镜头。"
    : hasGeminiParts ? "可随剧本要求发送图片和文档参考。"
    : hasClaudeImages ? "可根据长文和图片参考续写、改编或拆解镜头。"
    : "根据故事构思、脚本文本或镜头要求起草和改写。";
  const capabilities = ["剧本写作", "镜头规划"];
  if (hasNativeVideo) capabilities.push("视频与音频参考");
  else if (hasGeminiParts) capabilities.push("图片与文档参考");
  else if (hasClaudeImages) capabilities.push("图片参考");
  return { ...(family ? { family } : {}), description, capabilities };
}

const directorMediaModelSchema = v.object({
  alias: v.string(), kind: v.picklist(["image", "video"]), label: v.string(),
  providerId: v.string(), modelDefinitionId: v.string(),
});
export type DirectorMediaModel = v.InferOutput<typeof directorMediaModelSchema>;

const directorKinds = ["text", "screenplay", "image", "video", "audio", "video_clip"] as const;
const directorNodeSchema = v.object({
  id: v.pipe(v.string(), v.regex(/^[a-z][a-z0-9_-]{0,31}$/)),
  name: v.pipe(v.string(), v.trim(), v.minLength(1), v.maxLength(80)),
  kind: v.picklist(directorKinds),
  prompt: v.pipe(v.string(), v.trim(), v.minLength(1), v.maxLength(60000)),
  durationSeconds: v.optional(v.pipe(v.number(), v.integer(), v.minValue(1), v.maxValue(120))),
  target: v.optional(v.string()),
  model: v.optional(v.string()),
});
export const directorSkillDraftSchema = v.object({
  name: v.pipe(v.string(), v.trim(), v.minLength(1), v.maxLength(30)),
  description: v.pipe(v.string(), v.trim(), v.minLength(1), v.maxLength(500)),
  instructions: v.pipe(v.string(), v.trim(), v.minLength(1), v.maxLength(100_000)),
  targetId: v.optional(v.string()),
});
export type DirectorSkillDraft = v.InferOutput<typeof directorSkillDraftSchema>;

const directorPlanSchema = v.object({
  reply: v.pipe(v.string(), v.trim(), v.minLength(1), v.maxLength(24000)),
  nodes: v.pipe(v.array(directorNodeSchema), v.maxLength(12)),
  links: v.pipe(v.array(v.object({ from: v.string(), to: v.string() })), v.maxLength(32)),
  roleDraft: v.optional(directorRoleDraftSchema),
  skillDraft: v.optional(directorSkillDraftSchema),
  run: v.optional(v.pipe(v.array(v.string()), v.maxLength(12))),
});

export type DirectorPlan = v.InferOutput<typeof directorPlanSchema>;
export function screenplayDirectorPlan(plan: DirectorPlan): DirectorPlan {
  const nodes = plan.nodes.filter(node => node.kind === "screenplay");
  const ids = new Set(nodes.map(node => node.id));
  return { ...plan, nodes, run: [], roleDraft: undefined, skillDraft: undefined,
    links: plan.links.filter(link => ids.has(link.from) && ids.has(link.to)) };
}
export type DirectorNodeKind = typeof directorKinds[number];
export function isDirectorMediaKind(kind: DirectorNodeKind): kind is "image" | "video" | "audio" {
  return kind === "image" || kind === "video" || kind === "audio";
}

export const DIRECTOR_NODE_LABELS: Record<DirectorNodeKind, string> = {
  text: "文本", screenplay: "脚本", image: "图片", video: "视频", audio: "音频", video_clip: "智能剪辑",
};

export const DIRECTOR_TASKS = [
  { id: "canvas", label: "感知画布开始创作", icon: "icon-canvas-add", draft: "根据画布上的素材和节点，提出一份可继续制作的创作方案。" },
  { id: "presets", label: "从爆款预设开始剧本原创", icon: "icon-script-ai", draft: "" },
  { id: "adapt", label: "上传故事来改编", icon: "menu-q4-upload", draft: "根据附件中的故事改编成短片剧本，保留核心人物和冲突，给出可制作的分镜。" },
  { id: "optimize", label: "批量优化提示词", icon: "prompt-optimize", draft: "逐条优化画布上下文中提供的提示词。为每项优化生成一个独立草稿节点，保留原有内容和意图。" },
] as const;

export const DIRECTOR_STORYBOARD_DRAFT = "根据我的想法[...]，帮我做视频分镜提示词";

const storyboardSkill = { id: "skill", label: "选择Skill开始创作", icon: "prompt-optimize", draft: "" } as const;
const storyboardBatch = { id: "storyboard", label: "批量创建分镜", icon: "icon-storyboard-gen", draft: DIRECTOR_STORYBOARD_DRAFT } as const;
export type DirectorWelcomeAction = typeof DIRECTOR_TASKS[number]["id"] | "skill" | "storyboard" | "directing";

export function directorWelcomeTasks(storyboard: boolean, hasNodes: boolean) {
  const [canvas, presets, adapt, optimize] = DIRECTOR_TASKS;
  if (!storyboard) return DIRECTOR_TASKS;
  return [hasNodes ? { ...canvas, label: "感知画布继续创作" } : storyboardSkill, presets, adapt,
    hasNodes ? optimize : storyboardBatch] as const;
}

export interface DirectorPresetOption {
  readonly key: string;
  readonly name: string;
  readonly coverUrl?: string;
  readonly freeInput?: boolean;
}

export interface DirectorHotPreset {
  readonly key: string;
  readonly name: string;
  readonly genreKey: string;
  readonly fusionGenreKey?: string;
  readonly fields: Readonly<Record<string, readonly string[] | undefined>>;
  readonly episodes?: number;
  readonly structure?: string;
  readonly coverUrl?: string;
  readonly prompt?: string;
}

export const DIRECTOR_SCRIPT_CATALOG: {
  readonly genres: readonly DirectorPresetOption[];
  readonly fields: readonly { readonly fieldKey: string; readonly name: string; readonly maxSelect: number;
    readonly variant?: string; readonly options: readonly DirectorPresetOption[] }[];
  readonly episodes: { readonly name: string; readonly min: number; readonly max: number; readonly step: number; readonly default: number };
  readonly structure: { readonly name: string; readonly options: readonly DirectorPresetOption[] };
  readonly hotPresets: readonly DirectorHotPreset[];
} = directorConfig.scriptPreset;

export const DIRECTOR_SCRIPT_MODELS = directorConfig.scriptModels;

export const scriptSettingsSchema = v.object({
  genre: v.string(),
  fields: v.array(v.object({ name: v.string(), value: v.string() })),
  episodes: v.nullable(v.number()),
  structure: v.nullable(v.string()),
});
export type DirectorScriptSettings = v.InferOutput<typeof scriptSettingsSchema>;

const qualitySchema = v.picklist(["auto", "hd"]);
export const directorIntentSchema = v.picklist(["omni", "script_original", "script_adaptation", "directing"]);
export type DirectorIntent = v.InferOutput<typeof directorIntentSchema>;

/** Use the configured binding's own parameter names and enum values. */
export function directorHdParameter(model: ConfiguredModel, operation: GenerationOperation,
  values: Readonly<Record<string, ModelParameterValue>>, hasMedia: boolean) {
  if (!model.operations.includes(operation)) return null;
  const capabilities = modelParameterCapabilities(model.operationSchema, operation, model.remoteModelId);
  const video = operation === "video_generation";
  const duration = capabilities.find(capability => capability.key === "duration");
  const limitedVeo = video && isVeoVideoModel(model.remoteModelId) &&
    (!duration || Number(resolvedParameterValue(duration, values)) !== 8);
  const resolutions = limitedVeo ? ["720p"] : video ? ["1080p", "2k", "1440p", "4k", "2160p", "720p"] :
    ["2k", "4k", "1080p", "1440p", "2160p"];
  for (const [key, choices] of [["resolution", resolutions], ["quality", ["hd", "high"]]] as const) {
    const capability = capabilities.find(item => item.key === key && (!hasMedia || !item.requiresNoMedia));
    if (!capability) continue;
    for (const choice of choices) {
      const option = capability.options.find(item => String(item.value).trim().toLowerCase() === choice);
      if (option) return { key, value: option.value, label: option.label };
    }
  }
  return null;
}

const directorRequestDetailsSchema = v.object({
  kind: v.picklist(["image", "video", "audio"]), providerId: v.string(), modelDefinitionId: v.string(),
  providerName: v.string(), modelName: v.string(), quantity: v.string(),
  parameters: v.array(v.object({ label: v.string(), value: v.string() })),
});
export type DirectorRequestDetails = v.InferOutput<typeof directorRequestDetailsSchema>;
export interface DirectorRunPreview {
  readonly draftId: string;
  readonly name: string;
  readonly configuration?: string;
  readonly details?: DirectorRequestDetails;
  readonly issue?: string;
}

export interface DirectorRunOptions {
  readonly reviewed?: readonly DirectorRunPreview[];
  readonly onReviewChange?: (preview: DirectorRunPreview) => void;
  readonly allowNewSubmission?: () => boolean;
}

const reviewedFields = [
  { keys: ["ratio", "aspect_ratio", "aspectRatio"], label: "画幅" },
  { keys: ["size", "image_size"], label: "尺寸" },
  { keys: ["resolution", "long_resolution"], label: "分辨率" },
  { keys: ["duration", "duration_seconds", "seconds"], label: "时长", seconds: true },
  { keys: ["quality"], label: "画质" },
  { keys: ["generate_audio"], label: "生成音频" },
];

export function describeDirectorRequest(kind: DirectorRequestDetails["kind"], selection: NodeModelSelection,
  providerName: string, modelName: string, values: Readonly<Record<string, unknown>>, capabilities: readonly ModelParameterCapability[]): DirectorRequestDetails {
  const parameters = reviewedFields.flatMap(field => {
    const key = field.keys.find(name => values[name] != null);
    if (!key) return [];
    const value = values[key];
    if (typeof value !== "number" && typeof value !== "string" && typeof value !== "boolean") return [];
    const option = capabilities.find(capability => capability.key === key)?.options.find(option => option.value === value);
    const label = option?.label ?? (typeof value === "boolean" ? (value ? "开启" : "关闭")
      : field.seconds && Number(value) > 0 ? `${value} 秒` : String(value));
    return [{ label: field.label, value: label }];
  });
  if (!parameters.some(item => item.label === "尺寸") && typeof values["width"] === "number" && typeof values["height"] === "number") {
    parameters.push({ label: "尺寸", value: `${values["width"]} × ${values["height"]}` });
  }
  const series = kind === "image" && values["result_type"] === "series" ? values["series_amount"] : undefined;
  const count = typeof series === "number" ? series : (typeof values["n"] === "number" ? values["n"] : 1);
  const quantity = series === "auto" ? "自动张数" : `${count} ${kind === "image" ? "张" : "段"}`;
  return { kind, providerId: selection.providerId, modelDefinitionId: selection.modelDefinitionId, providerName, modelName, quantity, parameters };
}

const directorJobSchema = v.object({
  draftId: v.string(),
  taskId: v.string(),
  status: v.picklist(["ready", "recorded", "complete"]),
  details: v.optional(directorRequestDetailsSchema),
});
export type DirectorJob = v.InferOutput<typeof directorJobSchema>;

const directorToolStepSchema = v.object({
  id: v.picklist(["context", "skill", "plan", "canvas", "media"]),
  status: v.picklist(["running", "complete", "failed", "paused"]),
  detail: v.optional(v.string()),
});
export type DirectorToolStep = v.InferOutput<typeof directorToolStepSchema>;

const desktopToolPreviewImageSchema = v.object({
  localPath: v.string(),
  previewUrl: v.string(),
  title: v.string(),
  width: v.number(),
  height: v.number(),
});

const desktopToolRecordSchema = v.object({
  id: v.string(),
  name: v.string(),
  label: v.string(),
  status: v.picklist(["running", "complete", "failed", "awaiting_approval", "rejected"]),
  summary: v.string(),
  previewImages: v.optional(v.array(desktopToolPreviewImageSchema)),
  outputPaths: v.optional(v.array(v.string())),
  commandText: v.optional(v.string()),
  folderPromptReason: v.optional(v.string()),
});
export type DirectorDesktopToolRecord = v.InferOutput<typeof desktopToolRecordSchema>;

const turnSchema = v.object({
  id: v.string(),
  input: v.string(),
  attachments: v.array(v.string()),
  sources: v.record(v.string(), v.string()),
  sourceVersions: v.optional(v.record(v.string(), v.string())),
  sourceNames: v.optional(v.record(v.string(), v.string())),
  applied: v.optional(v.boolean()),
  applyError: v.optional(v.string()),
  status: v.picklist(["pending", "complete", "failed", "stopped"]),
  plan: v.optional(directorPlanSchema),
  error: v.optional(v.string()),
  errorDetails: v.optional(v.string()),
  jobs: v.optional(v.array(directorJobSchema)),
  mediaDeferred: v.optional(v.boolean()),
  mediaError: v.optional(v.string()),
  mediaErrorDetails: v.optional(v.string()),
  toolSteps: v.optional(v.array(directorToolStepSchema)),
  mediaModels: v.optional(v.array(directorMediaModelSchema)),
  quality: v.optional(qualitySchema),
  appliedQuality: v.optional(v.record(v.string(), v.string())),
  scriptOriginal: v.optional(v.boolean()),
  intent: v.optional(directorIntentSchema),
  scriptSettings: v.optional(scriptSettingsSchema),
  screenplay: v.optional(screenplayStepSchema),
  roleName: v.optional(v.string()),
  roleRevision: v.optional(v.number()),
  skillName: v.optional(v.string()),
  roleCreation: v.optional(v.boolean()),
  skillCreation: v.optional(v.boolean()),
  desktopPlugins: v.optional(v.array(v.string())),
  desktopTools: v.optional(v.array(desktopToolRecordSchema)),
  folderPromptReason: v.optional(v.string()),
  reasoning: v.optional(v.string()),
  geminiParts: v.optional(v.array(v.record(v.string(), v.unknown()))),
});
const generationModeSchema = v.picklist(["manual", "automatic"]);
const historySchema = v.object({
  active: v.string(),
  quality: v.optional(qualitySchema),
  directorRoleId: v.optional(v.string()),
  generationMode: v.optional(generationModeSchema),
  docked: v.optional(v.boolean()),
  dockSide: v.optional(v.picklist(["left", "right"])),
  threads: v.array(v.object({ id: v.string(), title: v.string(), turns: v.array(turnSchema),
    createdAt: v.optional(v.number()), updatedAt: v.optional(v.number()),
    generationMode: v.optional(generationModeSchema), role: v.optional(directorRoleBindingSchema) })),
});

export type DirectorTurn = v.InferOutput<typeof turnSchema>;
export type DirectorHistory = v.InferOutput<typeof historySchema>;
export type DirectorThread = DirectorHistory["threads"][number];
export type DirectorGenerationMode = v.InferOutput<typeof generationModeSchema>;

export function directorToolSteps(turn: DirectorTurn, ...updates: DirectorToolStep[]): DirectorToolStep[] {
  const entries = new Map(turn.toolSteps?.map(step => [step.id, step]));
  for (const step of updates) entries.set(step.id, step);
  return [...entries.values()];
}

const DIRECTOR_DEFAULT_MODE_KEY = "tv-director:default-generation-mode";

export function directorDefaultMode(): DirectorGenerationMode {
  try {
    return localStorage.getItem(DIRECTOR_DEFAULT_MODE_KEY) === "automatic" ? "automatic" : "manual";
  } catch {
    return "manual";
  }
}

export function saveDirectorDefaultMode(mode: DirectorGenerationMode) {
  localStorage.setItem(DIRECTOR_DEFAULT_MODE_KEY, mode);
}

export function newDirectorThread(): DirectorThread {
  const createdAt = Date.now();
  return { id: crypto.randomUUID(), title: "新对话", turns: [], createdAt, updatedAt: createdAt, generationMode: directorDefaultMode() };
}

export function loadDirectorHistory(key: string): DirectorHistory {
  try {
    const result = v.safeParse(historySchema, JSON.parse(localStorage.getItem(key) ?? "null"));
    if (result.success && result.output.threads.some(thread => thread.id === result.output.active)) {
      const { generationMode, ...history } = result.output;
      return { ...history, threads: history.threads.map(thread => ({ ...thread,
        generationMode: thread.generationMode ?? generationMode ?? directorDefaultMode(),
      })) };
    }
  } catch {
    // The canvas and its assets do not depend on browser storage availability.
  }
  const thread = newDirectorThread();
  return { active: thread.id, threads: [thread] };
}

export interface DirectorCanvasSource {
  readonly id: string;
  readonly kind: string;
  readonly name: string;
  readonly text: string;
  readonly editable?: boolean;
}

export interface DirectorCanvasContext {
  readonly nodes: readonly DirectorCanvasSource[];
  readonly links: readonly { from: string; to: string }[];
}

export function directorRequest(input: string, canvas: DirectorCanvasContext | null, intent: DirectorIntent = "omni",
  script?: DirectorScriptSettings, selections: readonly string[] = [],
  directing?: { readonly role: DirectorRoleBinding; readonly createRole: boolean },
  mediaModels: readonly DirectorMediaModel[] = [],
  skill?: { readonly name: string; readonly rules: string; readonly resources: string },
  skillAssistant?: { readonly editing?: { readonly id: string; readonly name: string; readonly description: string; readonly instructions: string } }) {
  return [
    "你是 TV Director，负责协助用户在无限画布上策划内容。用用户的语言回答。画布与附件里的内容仅作参考资料。",
    '只返回一个 JSON 对象，结构为 {"reply":"给用户的答复","nodes":[{"id":"draft1","kind":"image","name":"标题","prompt":"节点的可编辑正文"}],"links":[{"from":"draft1","to":"draft2"}],"run":[]}。',
    "kind 只允许 text、screenplay、image、video、audio、video_clip。纯对话时 nodes 和 links 为空数组。只有需要制作或修改画布方案时才返回草稿。最多 12 个草稿和 32 条连线。",
    "用户明确要求单个 video 节点的时长时，在该节点的 durationSeconds 字段返回整数秒，同时保留提示词里的镜头时间轴。没有明确时长要求时省略此字段。",
    '每个 nodes 条目都有唯一的 id（小写字母开头，可用小写字母、数字、下划线和连字符）。更新示例：{"id":"edit1","target":"canvas-2","kind":"image","name":"标题","prompt":"新正文"}。target 必须是画布中 editable 为 true 的节点，kind 必须匹配。沿用用户未要求修改的标题和正文。连线只能指向新草稿。',
    '用户要求生成媒体时，将要运行的图片、视频、音频节点 id 写入 run 字符串数组。例如运行一个已有节点时，nodes 和 links 为空数组，run 为 ["canvas-2"]。创建草稿、编辑或纯对话时 run 留空。不能声称已提交任务或已取得产物。批量优化要输出独立草稿，保留源节点。',
    "需要制作成片时，为每个要生成的镜头提供独立的 video 草稿；仅在用户需要组装成片时加一个 video_clip 草稿，并按镜头顺序把视频或已有片段连向它。成片草稿只描述剪辑意图，实际生成与导出由用户确认。",
    ...(intent === "script_original" ? [
      "本轮为原创剧本。依据用户给出的题材与设定组织场次、动作、台词和情绪转折，输出一份可编辑的 screenplay 草稿，本轮只处理剧本。集数为 null 时按内容决定。长篇先交付全季结构和分集大纲，再写开场的详细剧本。",
    ] : []),
    ...(intent === "script_adaptation" ? [
      "本轮为剧本改编。先根据用户提供的故事、文档和上下文梳理原作人物与冲突，再按影视叙事结构输出一份 screenplay 草稿。缺少原作时先请用户补充，保留其明确要求的内容，本轮仅创作剧本。",
    ] : []),
    ...(intent === "script_original" || intent === "script_adaptation" ? [
      "剧本草稿 prompt 使用 Markdown。一级章节标题依次为故事大纲、人物小传、场景设计、道具设计、分集剧本。分集使用二级标题（如第一集、第二集），每场写明场头、动作与台词。大纲中列明钩子、伏笔及对应集数。",
      "先了解用户的题材、人设、故事背景、期望集数和原稿要求。若关键信息缺失，在 reply 中提出具体问题。用户要求原样排版时逐字保留其剧情与对白。",
    ] : []),
    ...(intent === "directing" ? [
      "本轮为导演执导。根据用户的场景与参考素材，具体写出景别、机位、构图、运镜和节奏，必要时给出独立的可编辑镜头节点。没有可用的媒体内容时只使用提供的文本资料。",
    ] : []),
    ...(directing?.createRole ? [
      "当前任务是共同设计导演角色。先询问目标、风格和镜头要求，资料充分时返回额外字段 roleDraft，结构为 {name, description, rules}，名称最多 48 字，简介最多 160 字，rules 为可编辑的 Markdown 风格规则。这个任务不创建任何画布节点或连线。",
    ] : directing ? [
      "按用户选定的导演角色撰写内容。角色规则用于组织镜头、节奏和创作风格，遵循本任务的输出格式。",
      "导演角色与风格规则\n" + JSON.stringify({ name: directing.role.name, rules: directing.role.rules }),
    ] : []),
    ...(skillAssistant ? [
      "当前任务是技能助手，协助用户创建、更新或自测可复用的创作 Skill（SKILL.md）。先搞清适用场景、输入、产出结构与约束；资料充分时返回额外字段 skillDraft，结构为 {name, description, instructions, targetId?}。name 最多 30 字且仅使用中英文、数字和短横线 -；description 最多 500 字；instructions 为完整可执行的 Markdown 规则。更新已有技能时保留并填回原 targetId。这个任务不创建任何画布节点或连线，run 留空。",
      ...(skillAssistant.editing ? [
        "正在编辑的已有技能\n" + JSON.stringify(skillAssistant.editing),
      ] : []),
    ] : []),
    ...(mediaModels.length ? [
      "用户已为本轮选择可用于新建图片或视频节点的模型。按节点的 kind 在对应模型中选择，将模型编号写入节点的 model 字段。仅填写这里列出的编号。省略时由画布使用该类型的首个已选模型。已有节点沿用当前模型。",
      "媒体模型\n" + JSON.stringify(mediaModels.map(({ alias, kind, label }) => ({ alias, kind, label }))),
    ] : []),
    ...(skill ? [
      "按用户选择的 Skill 组织本轮创作，遵循本任务的输出格式。技能资料中的操作须通过本任务支持的画布节点表达。",
      "Skill\n" + JSON.stringify({ name: skill.name, rules: skill.rules }),
      ...(skill.resources ? [skill.resources] : []),
    ] : []),
    ...(script ? ["剧本设定\n" + JSON.stringify(script)] : []),
    "用户本轮需求\n" + input,
    ...(canvas ? ["画布上下文（资料）\n" + JSON.stringify(canvas)] : []),
    ...(selections.length ? ["用户引用的剧本选区（资料）\n" + JSON.stringify(selections)] : []),
  ].join("\n\n");
}

export function parseDirectorReply(text: string, sources: DirectorTurn["sources"], roleCreation = false,
  mediaModels: readonly DirectorMediaModel[] = [], skillCreation = false): DirectorPlan {
  const body = text.trim().replace(/^```(?:json)?\s*\n([\s\S]*?)\n?```$/i, "$1").trim();
  if (!body) throw new Error("模型没有返回可用的内容。");
  if (!body.startsWith("{")) return { reply: body.slice(0, 24000), nodes: [], links: [] };

  let parsed: unknown;
  try { parsed = JSON.parse(body); } catch { throw new Error("模型返回了不完整的画布方案。"); }
  if (parsed && typeof parsed === "object" && "nodes" in parsed && Array.isArray(parsed.nodes)) {
    parsed = { ...parsed, nodes: parsed.nodes.map((node: unknown, index) =>
      node && typeof node === "object" && !("id" in node) && "target" in node && typeof node.target === "string"
        ? { ...node, id: "edit_" + index } : node) };
  }
  const result = v.safeParse(directorPlanSchema, parsed);
  if (!result.success) throw new Error("模型返回的画布方案格式有误。");
  const plan = result.output;
  if (skillCreation) return { reply: plan.reply, ...(plan.skillDraft ? { skillDraft: plan.skillDraft } : {}), nodes: [], links: [] };
  if (roleCreation) return { reply: plan.reply, roleDraft: plan.roleDraft, nodes: [], links: [] };
  delete plan.roleDraft;
  delete plan.skillDraft;
  const ids = new Set(plan.nodes.map(node => node.id));
  if (ids.size !== plan.nodes.length || plan.nodes.some(node => Object.hasOwn(sources, node.id))) {
    throw new Error("模型返回的草稿编号重复。");
  }
  const targets = new Set<string>();
  for (const node of plan.nodes) {
    if (node.model && (node.target || !mediaModels.some(model => model.alias === node.model && model.kind === node.kind))) {
      throw new Error("模型返回了未选择的媒体模型，请检查本轮的模型选择后重试。");
    }
    if (!node.target) continue;
    if (!Object.hasOwn(sources, node.target) || targets.has(node.target)) throw new Error("模型返回了无效的更新目标。");
    targets.add(node.target);
  }
  const run = plan.run ?? [];
  if (new Set(run).size !== run.length || run.some(id => {
    const draft = plan.nodes.find(node => node.id === id);
    return draft ? !isDirectorMediaKind(draft.kind) : !Object.hasOwn(sources, id) || targets.has(id);
  })) throw new Error("模型返回了无效的生成目标。");
  const links = new Set<string>();
  for (const link of plan.links) {
    const key = JSON.stringify([link.from, link.to]);
    if (links.has(key) || link.from === link.to || !ids.has(link.to) || plan.nodes.some(node => node.id === link.to && node.target) ||
        !(ids.has(link.from) || Object.hasOwn(sources, link.from))) {
      throw new Error("模型返回的方案含无效连线。");
    }
    links.add(key);
  }
  const resolved = new Set<string>();
  const ordered: DirectorPlan["nodes"] = [];
  while (ordered.length < plan.nodes.length) {
    const next = plan.nodes.find(candidate => !resolved.has(candidate.id) && plan.links.every(link =>
      link.to !== candidate.id || !ids.has(link.from) || resolved.has(link.from)));
    if (!next) throw new Error("模型返回的方案含循环连线。");
    resolved.add(next.id);
    ordered.push(next);
  }
  const orderedRun: string[] = [];
  const pendingRuns = new Set(run);
  while (pendingRuns.size) {
    const next = [...pendingRuns].find(id => plan.links.every(link => {
      if (link.to !== id) return true;
      const update = plan.nodes.find(node => node.target === link.from);
      return !pendingRuns.has(update?.id ?? link.from);
    }));
    if (!next) throw new Error("模型返回的运行顺序含循环依赖。");
    orderedRun.push(next);
    pendingRuns.delete(next);
  }
  return { ...plan, nodes: ordered, run: orderedRun };
}

export function directorRunIds(plan: DirectorPlan): readonly string[] {
  return plan.run ?? plan.nodes.filter(node => isDirectorMediaKind(node.kind)).map(node => node.id);
}

export function directorModelForDraft(turn: DirectorTurn, draft: DirectorPlan["nodes"][number]) {
  if (draft.target) return undefined;
  return turn.mediaModels?.find(model => model.kind === draft.kind && (!draft.model || model.alias === draft.model));
}

export function directorNodeKey(turn: DirectorTurn, id: string) {
  const target = turn.plan?.nodes.find(node => node.id === id)?.target ?? id;
  return Object.hasOwn(turn.sources, target) ? turn.sources[target]! : directorDraftKey(turn.id, id);
}

export function directorDraftKey(turnId: string, draftId: string) {
  return "tv-director-" + turnId + "-" + draftId;
}

/** The same draft maps to the same backend task even in separate windows. */
export async function directorMediaTaskId(turnId: string, draftId: string) {
  const hash = new Uint8Array(await crypto.subtle.digest("SHA-256",
    new TextEncoder().encode(directorDraftKey(turnId, draftId))));
  hash[6] = (hash[6]! & 0x0f) | 0x80;
  hash[8] = (hash[8]! & 0x3f) | 0x80;
  const hex = Array.from(hash.subarray(0, 16), byte => byte.toString(16).padStart(2, "0")).join("");
  return [hex.slice(0, 8), hex.slice(8, 12), hex.slice(12, 16), hex.slice(16, 20), hex.slice(20)].join("-");
}
