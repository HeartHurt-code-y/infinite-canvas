/*
 * Agent 模式（`?type=agentic`）的数据模型。
 *
 * 逆向来源：原站 `https://jimeng.jianying.com/ai-tool/generate?workspace=0&type=agentic`
 * （web_version=7.5.0 / da_version=3.3.30），2026-10-22 实测。
 * 证据分级：实测 = 当场观察到；静态 = 页面下发的配置接口返回；推断 = 由实测推导。
 *
 * 页面外壳（侧栏 / 顶栏 / 记录流 / 资产库抽屉）与普通创作页同构，已经由
 * `create/*` 覆盖；本文件只描述**Agent 模式独有的那一层**：
 *   - 创作类型下拉从 4 项扩到 7 项，多出的三项后端未实现 → 前端占位；
 *   - 「自动」按钮展开的是**生成偏好面板**，不是模型下拉；
 *   - 「技能」是一份带搜索的富列表（官方技能，带角标与说明）；
 *   - 「@」是一个主体选择器，空态可跳转「创建主体」；
 *   - 提示词里可以打 `/` 调技能、打 `@` 调主体；
 *   - 提示词上限 20000 字，参考素材有分类型数量上限。
 *
 * 本文件只放**数据与纯函数**，不碰 React。唯一的例外是读 tokens.css
 * 尺寸令牌的那个取值函数（`readCreateSizeTokenPx`）——它读的是样式表里的
 * 声明值，不改任何状态。
 */
import * as v from "valibot";
import type { CreateModeId } from "./createModel";

/* ── 创作类型 ───────────────────────────────────────────────────────── */

export type AgentCreationModeId =
  "agentic" | "image" | "video" | "text" | "music" | "audio" | "digitalHuman" | "actionCopy";

export const AGENT_CREATION_MODES = [
  { id: "agentic", label: "Agent 模式", icon: "agentic" },
  { id: "image", label: "图片生成", icon: "image" },
  { id: "video", label: "视频生成", icon: "video" },
  { id: "music", label: "音乐生成", icon: "music" },
  { id: "audio", label: "音频生成", icon: "speech" },
  { id: "digitalHuman", label: "数字人", icon: "digitalHuman" },
  { id: "actionCopy", label: "动作模仿", icon: "motion" },
  { id: "text", label: "文本生成", icon: "text" },
] as const satisfies readonly { readonly id: AgentCreationModeId; readonly label: string; readonly icon: string }[];

export type CreateComposerVariant = "agentic" | "standard";

export function composerVariantFor(mode: AgentCreationModeId): CreateComposerVariant {
  return mode === "agentic" ? "agentic" : "standard";
}

/** Agent 创作类型 → 普通创作台的模式。 */
export function standardModeFor(creationMode: AgentCreationModeId): CreateModeId {
  switch (creationMode) {
    case "video":
    case "actionCopy":
      return "video";
    case "audio":
      return "speech";
    case "music":
      return "music";
    case "text":
      return "text";
    case "image":
    case "digitalHuman":
      return "image";
    case "agentic":
      // Agent 模式本身没有独立的生成操作，落到图片生成这条最通用的能力上。
      return "image";
    default:
      return "image";
  }
}

/** 普通创作台的模式 → Agent 创作类型（反向映射，供标准浮坞切回 Agent 模式）。 */
export function creationModeForStandard(mode: CreateModeId): AgentCreationModeId {
  switch (mode) {
    case "video":
      return "video";
    case "music":
      return "music";
    case "speech":
      return "audio";
    case "image":
      return "image";
    case "text":
      return "text";
    default:
      return "image";
  }
}

/**
 * URL 的 `?type=` → 创作类型。
 *
 * 原站用 `?type=agentic` 区分 Agent 浮坞，本项目沿用同一套语义：
 * 入口仍然只有 `studio` 与 `create` 两个，变的是浮坞形态。
 */
export function creationModeFromLocation(
  location: Location | null | undefined,
): AgentCreationModeId {
  if (location == null) return "video";
  const params = new URLSearchParams(location.search);
  return creationModeFromTypeParam(params.get("type"));
}

/**
 * URL 上的 `?type=` 值 → 创作类型。
 *
 * 未知值回落到**视频生成**：原站的创作页默认落在视频生成那一档，
 * 本项目原先也以视频生成为默认入口，Agent 模式要显式 `?type=agentic` 才进。
 */
export function creationModeFromTypeParam(value: string | null | undefined): AgentCreationModeId {
  switch ((value ?? "").toLowerCase()) {
    case "agentic":
      return "agentic";
    case "image":
      return "image";
    case "text":
      return "text";
    case "music":
      return "music";
    case "speech":
    case "audio":
      return "audio";
    case "digital-human":
    case "digital_human":
    case "digitalhuman":
      return "digitalHuman";
    case "motion":
    case "action-copy":
    case "actioncopy":
      return "actionCopy";
    case "video":
      return "video";
    default:
      return "video";
  }
}

/* ── 技能 ───────────────────────────────────────────────────────────── */

/**
 * 技能（Agent 模式「技能」下拉里的一项）。
 *
 * 实测来源：`POST /mweb/v1/creation_agent/v2/skill/list`
 * 返回 `data.official_skills[]`，每项字段：
 *   id / name / default_title / default_desc / introduction /
 *   market_tag_list[] / market_enabled / showcase_media[]
 *
 * 内置技能与导入、下载的本地技能使用相同的选择和执行模型。
 */
export interface AgentSkill {
  readonly id: string;
  readonly name: string;
  /** 一句话简介：下拉里显示在名称下方。 */
  readonly description: string;
  /** 分类标签，用于后续做筛选分组。 */
  readonly tags: readonly string[];
  /** 区分内置技能和用户本地添加的技能。 */
  readonly official: boolean;
  /** 是否启用。停用的技能不进下拉。 */
  readonly enabled: boolean;
  readonly instructions?: string;
  readonly packageId?: string | undefined;
}

export function agentSkillInstructionLimit(skill: { readonly id: string; readonly packageId?: string | undefined }) {
  return skill.packageId || skill.id.startsWith("market:") || isLibTvSkillId(skill.id) ? 100_000 : 20_000;
}

export function isLibTvSkillId(id: string) {
  return /^libtv:[0-9a-f]{32}$/.test(id);
}

export function isAgentSkillNameAllowed(id: string, name: string) {
  return isLibTvSkillId(id) ? !/[\p{Cc}]/u.test(name) : /^[\p{Script=Han}A-Za-z0-9-]+$/u.test(name);
}

export const customAgentSkillSchema = v.pipe(v.object({
  id: v.string(),
  name: v.pipe(v.string(), v.trim(), v.minLength(1), v.maxLength(30)),
  description: v.pipe(v.string(), v.trim(), v.minLength(1), v.maxLength(500)),
  instructions: v.pipe(v.string(), v.trim(), v.minLength(1)),
  enabled: v.boolean(),
  packageId: v.optional(v.pipe(v.string(), v.uuid())),
}), v.forward(v.check(skill => isAgentSkillNameAllowed(skill.id, skill.name), "技能名称含不支持的字符。"), ["name"]),
v.forward(v.check(skill => skill.instructions.length <= agentSkillInstructionLimit(skill), "技能内容超过长度上限。"), ["instructions"]));

export type CustomAgentSkill = v.InferOutput<typeof customAgentSkillSchema>;

export const AGENT_SKILL_CATALOG: readonly AgentSkill[] = [
  {
    id: "web_agent_skill_video_reverse",
    name: "视频反解",
    description:
      "拆解参考视频的镜头语言、光影色调与声音节奏，一键生成可用于拉片复刻、元素替换和再创作的视频 Prompt，覆盖广告、MV、剧情片、AI 视频、短视频及产品展示。",
    instructions: "按实际视频顺序记录起止时码、景别、机位、运动、主体动作、打光、色调和声音。区分画面可见事实与创作建议，最后写出可复用的视频提示词。没有视频时请用户补充参考。",
    tags: ["general_creation"],
    official: true,
    enabled: true,
  },
  {
    id: "web_agent_skill_seedance_shot_design",
    name: "创作分镜",
    description:
      "面向视频模型的专业级虚拟导演与提示词工程师。将模糊创意转化为电影级美学视频分镜 Prompt，支持运镜、导演风格和长叙事分段。",
    instructions: "将创意拆成连续镜头。每镜注明时长、构图、人物或物品状态、运镜与衔接。超过 15 秒的段落按叙事节点切分，锁定角色外观和空间方向。",
    tags: ["general_creation"],
    official: true,
    enabled: true,
  },
  {
    id: "web_agent_skill_tvc_director",
    name: "全流程广告片导演",
    description:
      "输入广告需求或一份 Brief，即可从创意、脚本、分镜到镜头、配乐分阶段生成，串成一支结构完整的商业广告片。",
    instructions: "先提取产品、受众、卖点和渠道时长，再依次交付核心创意、广告脚本、镜头表、画外音和配乐提示。让每个镜头服务于卖点与结尾行动。",
    tags: ["commercial_ads"],
    official: true,
    enabled: true,
  },
  {
    id: "web_agent_skill_story",
    name: "剧情短片",
    description: "视频创作标准工作流程，涵盖从内容大纲到最终成片的阶段，支持故事短片、动画故事、小说漫改和营销广告。",
    instructions: "依次组织故事大纲、人物与场景、关键冲突、剧本、分镜、镜头提示词和剪辑节奏。保持角色、服装、道具和地理方向一致。",
    tags: ["film_short"],
    official: true,
    enabled: true,
  },
  {
    id: "web_agent_skill_ecommerce",
    name: "电商套图",
    description: "根据商品信息、核心卖点与电商展示需求，生成风格统一的商品成套视觉素材。",
    instructions: "规划主图、卖点图、细节图和使用场景图。每张只突出一个信息点，全套锁定商品外观、镜头语言、色彩与版式。",
    tags: ["ecommerce_updated"],
    official: true,
    enabled: true,
  },
  {
    id: "web_agent_skill_poster",
    name: "海报设计",
    description: "根据宣传主题、文案内容与视觉风格要求，设计用于营销推广、活动宣传、节日热点等场景的海报。",
    instructions: "根据渠道和受众决定尺寸、主视觉与视觉动线，保留用户给定的原文字。给出标题、副标题、卖点和落款的优先级以及对应生成提示词。",
    tags: ["graphic_design"],
    official: true,
    enabled: true,
  },
  {
    id: "web_agent_skill_brand",
    name: "品牌设计",
    description: "根据品牌或公司名称、业务特点、目标客群与风格偏好，设计品牌 Logo 与配套视觉方案。",
    instructions: "提取定位、受众和使用场景，给出图形、字形、配色与小尺寸适配方案。需要新图时在提示词中保持品牌名、字符顺序和图形语义。",
    tags: ["graphic_design"],
    official: true,
    enabled: true,
  },
];

export const AGENT_FEATURED_SKILLS: readonly AgentSkill[] = ([
  ["long-shot", "电影级长镜头运镜", "设计连贯的单镜头。按时间描述机位起点、焦点过渡、运动轨迹、主体调度和镜头落点。"],
  ["shot-design", "创作分镜", "把创意拆成可执行的镜头表，为每镜给出景别、时长、动作、光线、转场和可生成提示词。"],
  ["style", "风格大师", "提取参考的配色、质感、镜头与构图规律，整理可跨镜头复用的风格约束。"],
  ["narrative", "叙事短片导演分镜", "设计起承转合与情绪曲线，再按可拍摄时长交付逐镜分镜，保持角色和空间连续。"],
  ["expression", "微表情导演", "逐拍设计视线、眼睑、眉眼、嘴角和呼吸的细微变化，给出适合景别和时间轴的演绎指令。"],
  ["advertising", "电影广告全能导演", "从卖点、受众、渠道时长出发，写出创意钩子、产品露出、镜头表、声音和收尾落款。"],
  ["series", "系列套图生成", "围绕一个主题规划一致的多张视觉素材，明确共享风格、每张画面的职责和独立提示词。"],
] as const).map(([id, name, instructions]) => ({
  id: `featured:${id}`, name, description: instructions, instructions, tags: [], official: true, enabled: true,
}));

/** 下拉里可见的技能：只留启用的。 */
export function enabledAgentSkills(
  skills: readonly AgentSkill[] = AGENT_SKILL_CATALOG,
): readonly AgentSkill[] {
  return skills.filter((skill) => skill.enabled);
}

/**
 * 技能搜索。
 *
 * 工具栏搜索和行内建议都按技能名称过滤。
 */
export function filterAgentSkills<T extends Pick<AgentSkill, "name">>(
  skills: readonly T[],
  query: string,
): readonly T[] {
  const keyword = query.trim().toLowerCase();
  if (keyword === "") return skills;
  return skills.filter(skill => skill.name.toLowerCase().includes(keyword));
}

/* ── 主体（@） ──────────────────────────────────────────────────────── */

/**
 * 主体（Agent 模式 `@` 能引用到的对象）。
 *
 * 实测来源：`POST /mweb/v1/dreamina_subject/get`
 * → `data.data_list[]`，每项：
 *   `{ subjectId, dataId, name, content: { mainImage, auxiliaryImages,
 *     videoInfo, audioInfo, selectedVoice } }`
 *
 * 静态逆向确认：引用 id = `"${subjectId}-${dataId}"`（`js/async/1167` 的
 * `function r(e){return"".concat(e.subjectId,"-").concat(e.dataId)}`），
 * 编辑器里的 chip 文本就是 `@<该 id>`；但**提交时**渲染成主体名
 * （`js/async/4004` 的 `_transformPromptContentsToText`：主体取
 * `subject.content.name`）。两种形态都要留着。
 */
export interface AgentSubject {
  readonly subjectId: string;
  readonly dataId: string;
  readonly name: string;
  /** 引用 id：`${subjectId}-${dataId}`。 */
  readonly referenceId: string;
  /** 缩略图地址；缺省时按姓名首字渲染占位块。 */
  readonly thumbnailUrl?: string;
  /** 主体类型：由 content.videoInfo / content.audioInfo 推导（image/video/audio）。 */
  readonly type: "image" | "video" | "audio";
  readonly category?: string;
}

/** 由主体原始字段拼出引用 id。 */
export function agentSubjectReferenceId(subjectId: string, dataId: string): string {
  return `${subjectId}-${dataId}`;
}

/* ── 生成偏好 ───────────────────────────────────────────────────────── */

const mediaParameterValue = v.union([v.string(), v.number(), v.boolean()]);
const mediaPreferencesSchema = v.object({
  modelKey: v.optional(v.nullable(v.string()), null),
  aspectRatio: v.optional(v.string(), "auto"),
  resolution: v.optional(v.string(), "auto"),
  parameters: v.optional(v.record(v.string(), v.record(v.string(), mediaParameterValue)), {}),
});
export const agentPreferencesSchema = v.object({
  image: v.optional(mediaPreferencesSchema, {}),
  video: v.optional(mediaPreferencesSchema, {}),
  plannerKey: v.optional(v.nullable(v.string()), null),
  deep: v.optional(v.boolean(), false),
});

export type AgentPreferences = v.InferOutput<typeof agentPreferencesSchema>;
export type AgentMediaType = "image" | "video";
export type AgentMediaPreferences = AgentPreferences[AgentMediaType];

/* ── 提交载荷 ───────────────────────────────────────────────────────── */

/** 提示词中可单独编辑与恢复的行内内容。 */
export const agentPromptContentSchema = v.variant("type", [
  v.object({ type: v.literal("text"), text: v.string() }),
  v.object({ type: v.literal("subject"), id: v.string(), name: v.string() }),
  v.object({
    type: v.literal("reference-resource"),
    resourceId: v.string(),
    mediaType: v.picklist(["image", "video", "audio"]),
  }),
  v.object({ type: v.literal("skill"), id: v.string(), displayName: v.string() }),
]);
export type AgentPromptContent = v.InferOutput<typeof agentPromptContentSchema>;

export const agentReferenceInfoSchema = v.object({
  type: v.picklist(["reference-resource", "subject"]),
  id: v.string(),
  name: v.string(),
  inputIndices: v.array(v.pipe(v.number(), v.integer(), v.minValue(1))),
});
export type AgentReferenceInfo = v.InferOutput<typeof agentReferenceInfoSchema>;

/* ── 限制与文案 ─────────────────────────────────────────────────────── */

/**
 * 参考素材限制。
 *
 * 实测来源：`POST /mweb/v1/creation_agent/v2/get_agent_config`
 * → `data.reference_resource_config`
 */
export const AGENT_REFERENCE_LIMITS = {
  maxResourceCount: 50,
  maxImageCount: 30,
  maxVideoCount: 10,
  maxAudioCount: 10,
  maxVideoFileSizeMb: 200,
  maxAudioFileSizeMb: 15,
  minVideoDuration: 1.8,
  maxVideoDuration: 30.2,
  minAudioDuration: 1.8,
  maxAudioDuration: 30.2,
} as const;

/** 提示词上限。实测：`data.prompt_max_length = 20000`。 */
export const AGENT_PROMPT_MAX_LENGTH = 20000;

/** Agent 模式的固定文案。 */
export const AGENT_COPY = {
  promptPlaceholderLead: "输入想法、剧本或上传参考，支持",
  promptPlaceholderSlash: "使用技能",
  promptPlaceholderAt: "引用素材或主体",
  promptPlaceholderTail: "，和 Agent 一起创作",
  skillSearchPlaceholder: "搜索技能",
  skillLibraryLabel: "更多技能",
  skillEmpty: "没有匹配的技能",
  subjectTitle: "可能@的内容",
  subjectEmpty: "你还没有创建过主体",
  subjectCreate: "创建主体",
  preferencesTitle: "生成偏好",
  preferencesAuto: "自动",
  preferencesRatioTitle: "选择比例",
  preferencesOtherTitle: "其他设置",
  outputImage: "图片",
  outputVideo: "视频",
  agentPending: "Agent 编排后端暂未接入：本次按所选模型直接提交生成。",
} as const;

/**
 * Agent 编排后端暂未接入时的说明。
 *
 * 本项目没有 Agent 对话流运行时（`TODO(agent-runtime)`）：Agent 模式
 * 提交时是按所选模型直接提交生成，不走原站那套 Agent 编排。创作台在提交
 * 前用这句把真实情况讲清楚——不能让用户以为编排跑过了。
 *
 * 出口在创作台（`CreateSurface.tsx` 的 `agentSubmit`），本文件只提供文案。
 */
export const AGENT_PENDING_NOTICE = AGENT_COPY.agentPending;

/* ── 浮层尺寸令牌 ─────────────────────────────────────────────────── */

/**
 * 三块 Agent 浮层的宽度令牌（tokens.css）。
 *
 * 实测宽度：技能 365、主体 240、生成偏好 486。这三个数在 tokens.css 里
 * 各有一个令牌，代码里不再写死——令牌改了，浮层宽度跟着改。
 */
export const AGENT_POPUP_WIDTH_TOKENS = {
  skill: "--size-create-agentic-popup-skill",
  subject: "--size-create-agentic-popup-subject",
  preferences: "--size-create-agentic-popup-preferences",
} as const;

/**
 * 读 tokens.css 里的尺寸令牌，换算成 px。
 *
 * 为什么要在运行时读：浮层的宽度是**给浮层定位用的**（`useFloatingLayerAnchor`
 * 拿它算左边缘与右边界），所以必须是一个数字，不能只写在 CSS 里。
 * 令牌里存的是 rem，这里按根字号换算成 px。
 *
 * 读不到时（例如 jsdom 单测不加载样式表）退回调用方给的实测值，界面
 * 仍然是原站那个宽度。
 */
export function readCreateSizeTokenPx(token: string, fallbackPx: number): number {
  if (typeof document === "undefined" || typeof window === "undefined") return fallbackPx;
  const root = document.documentElement;
  const raw = window.getComputedStyle(root).getPropertyValue(token).trim();
  if (raw === "") return fallbackPx;
  const value = Number.parseFloat(raw);
  if (!Number.isFinite(value)) return fallbackPx;
  if (raw.endsWith("px")) return value;
  if (!raw.endsWith("rem")) return fallbackPx;
  const rootFontSize = Number.parseFloat(window.getComputedStyle(root).fontSize);
  return value * (Number.isFinite(rootFontSize) && rootFontSize > 0 ? rootFontSize : 16);
}

/* ── 提示词合成 ─────────────────────────────────────────────────────── */

/**
 * 把 Agent 模式下用户分散给出的信息合成一条可提交的提示词。
 *
 * 三个来源：
 *   - 用户在编辑框里写的正文；
 *   - 选中的技能（附一句技能说明，让模型知道按什么套路来）；
 *   - 已插入的 `@主体` 引用。
 *
 * 原站把这三样塞进一次 agent 请求里交给 Agent 编排；本项目没有 Agent 编排
 * 运行时（`TODO(agent-runtime)`），所以在客户端合成——这是唯一能保持
 * 「前端完整可用」的位置。
 */
export function composeAgentPrompt(input: {
  readonly prompt: string;
  readonly skill: AgentSkill | null;
  readonly subjects: readonly AgentSubject[];
}): string {
  const parts: string[] = [];
  const body = input.prompt.trim();
  if (body !== "") parts.push(body);
  if (input.skill != null) {
    parts.push(`【技能：${input.skill.name}】${input.skill.instructions ?? input.skill.description}`);
  }
  if (input.subjects.length > 0) {
    parts.push(`【主体】${input.subjects.map((subject) => subject.name).join("、")}`);
  }
  return parts.join("\n");
}

/** 提示词是否超长。 */
export function isPromptOverLimit(prompt: string): boolean {
  return prompt.length > AGENT_PROMPT_MAX_LENGTH;
}
