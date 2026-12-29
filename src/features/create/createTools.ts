import type { MediaLibraryKind } from "../../lib/backend";

export const TOOL_GROUPS = ["精选", "视频", "图片", "营销与商品", "镜头与动态"] as const;
type ToolGroup = typeof TOOL_GROUPS[number];
type ToolSlot = readonly [label: string, kinds: readonly MediaLibraryKind[], limit?: number];
const IMAGE = ["image"] as const;
const VIDEO = ["video"] as const;
const MEDIA = ["image", "video"] as const;
const SOURCE_IMAGE = ["添加图片", IMAGE] as const;
const SOURCE_VIDEO = ["添加视频", VIDEO] as const;
const SOURCE_MEDIA = ["添加图片或视频", MEDIA] as const;

interface CreateTool {
  readonly id: string;
  readonly title: string;
  readonly subtitle: string;
  readonly description: string;
  readonly group: ToolGroup;
  readonly slots: readonly ToolSlot[];
  readonly layout?: "form" | "sizes";
  readonly composer?: "image" | "video";
}

type ToolDefinition = Omit<CreateTool, "group">;

const definitions: Record<ToolGroup, readonly ToolDefinition[]> = {
  精选: [
    { id: "video_recreate", title: "视频复刻", subtitle: "爆款视频，全新演绎", description: "保留参考视频的动态与节奏，替换主体、模仿动作或复用原片创意。", slots: [["添加参考视频", VIDEO], ["添加主体图片", IMAGE, 30]], layout: "form" },
    { id: "smart_edit", title: "智能编辑", subtitle: "标记画面，精准修改", description: "上传图片或视频，标记想修改的位置，并描述调整要求，精准编辑画面中的人物、物品或场景等。", slots: [SOURCE_MEDIA] },
    { id: "super_resolution", title: "智能超清", subtitle: "提升画质，最高8K", description: "提升图片或视频的分辨率，增强画面细节，让创作以更清晰的画质呈现。图片最高支持8K，视频最高支持4K。", slots: [SOURCE_MEDIA] },
    { id: "video_partial_reshoot", title: "视频局部重拍", subtitle: "重新生成指定片段", description: "选中视频中不满意的片段，描述修改要求，重新生成这一段，让局部调整更省力。", slots: [SOURCE_VIDEO] },
    { id: "media_reverse", title: "提示词反推", subtitle: "解析画面与镜头语言", description: "上传视频或图片，解析画面内容与镜头语言，生成可编辑的提示词，为下一次创作提供参考。", slots: [SOURCE_MEDIA] },
  ],
  视频: [
    { id: "video", title: "视频生成", subtitle: "最强模型，全能参考", description: "输入提示词或添加参考素材，生成视频。", slots: [], composer: "video" },
    { id: "video_edit", title: "视频编辑", subtitle: "标记画面，精准修改", description: "上传视频，标记画面中的位置并描述需要修改的内容。", slots: [SOURCE_VIDEO] },
    { id: "digital_human", title: "数字人", subtitle: "声音口型自然同步", description: "添加人物与音频，生成与声音同步的人物视频。", slots: [["添加人物图", IMAGE], ["添加音频", ["audio"]]], layout: "form" },
    { id: "video_extend", title: "视频延长", subtitle: "自然衔接后续镜头", description: "上传视频并描述后续情节，自然衔接下一个镜头。", slots: [SOURCE_VIDEO] },
    { id: "video_multi_size", title: "视频改画幅", subtitle: "重构画面，智能补全", description: "灵活适配不同平台与营销场景，让视频精彩呈现。", slots: [SOURCE_VIDEO], layout: "sizes" },
  ],
  图片: [
    { id: "image", title: "图片生成", subtitle: "描述灵感，生成图片", description: "输入提示词或添加参考素材，生成图片。", slots: [], composer: "image" },
    { id: "image_edit", title: "图片编辑", subtitle: "标记画面，精准修改", description: "上传图片并标记想修改的位置，描述调整要求。", slots: [SOURCE_IMAGE] },
    { id: "image_remake", title: "图片复刻", subtitle: "心仪创意，为你所用", description: "参考一张图片的构图、风格与光影，使用自己的主体重新创作。", slots: [["添加参考图", IMAGE], ["添加主体图片", IMAGE, 6]], layout: "form" },
    { id: "image_inpaint", title: "局部重绘", subtitle: "重绘选中区域", description: "选中图片中想重新绘制的区域，描述修改要求，生成新的局部画面。", slots: [SOURCE_IMAGE] },
    { id: "image.cutout", title: "图片去背景", subtitle: "去掉背景，保留主体", description: "上传图片，去掉主体周围的背景，提取需要的人物或物品，方便后续组合与编辑。", slots: [SOURCE_IMAGE] },
    { id: "image_inpaint_remove", title: "消除笔", subtitle: "精准涂抹，自然消除", description: "涂抹图片中不需要的人物、物品或其他内容，消除选中部分，让画面更简洁。", slots: [SOURCE_IMAGE] },
    { id: "image_outpaint", title: "扩图", subtitle: "自由拓展画面范围", description: "选择想扩展的画面范围，生成原图之外的内容，为主体留出更多空间。", slots: [SOURCE_IMAGE] },
    { id: "outfit_swap", title: "妆造焕新", subtitle: "百变妆造，随心焕新", description: "把参考图的妆容、发型和服饰应用到人物图上。", slots: [["添加妆造参考图", IMAGE], ["添加人物图", IMAGE, 6]], layout: "form" },
    { id: "image.layer-decompose", title: "图层分离", subtitle: "拆分图层，分别编辑", description: "将图片拆分为可分别编辑的图层，方便在画布中继续调整各部分内容。", slots: [SOURCE_IMAGE] },
    { id: "image_multi_size", title: "图片多尺寸", subtitle: "一张好图，多处出彩", description: "灵活调整画面布局，让一张好图适配多种比例。", slots: [SOURCE_IMAGE], layout: "sizes" },
    { id: "image_translation", title: "图片翻译", subtitle: "一图触达多语市场", description: "将图片文字转换为多种语言，并适配译文排版，让同一份内容走向更多市场。", slots: [SOURCE_IMAGE], layout: "sizes" },
  ],
  营销与商品: [
    { id: "product_photography", title: "商品摄影", subtitle: "无需棚拍，商品出片", description: "无需搭建摄影棚，让商品融入理想场景，生成质感图片或展示视频。", slots: [["添加商品图", IMAGE, 6]], layout: "form" },
    { id: "product_poster", title: "商品广告", subtitle: "商品卖点，多样呈现", description: "从商品素材出发，以多样广告风格呈现卖点，生成图片或视频，让商品亮点更出众。", slots: [["添加商品图", IMAGE, 20]], layout: "form" },
    { id: "ad_poster_remake", title: "广告海报复刻", subtitle: "复用版式，快速出新", description: "复用参考海报的构图与版式，将新商品和卖点放进画面。", slots: [["添加参考海报", IMAGE], ["添加商品", IMAGE, 6]], layout: "form" },
    { id: "product_replacement", title: "商品替换", subtitle: "将商品融入已有场景，自动匹配光影与角度，自然呈现新画面。", description: "将商品融入已有场景，自动匹配光影与角度，自然呈现新画面。", slots: [["添加场景原图", IMAGE], ["添加商品图", IMAGE]], layout: "form" },
  ],
  镜头与动态: [
    { id: "image.view-control", title: "图片多角度", subtitle: "任意变换拍摄角度", description: "上传一张图片，调整拍摄视角，生成同一主体或场景的新视角画面，为创作补充不同机位。", slots: [SOURCE_IMAGE] },
    { id: "image.lighting", title: "智能打光", subtitle: "自由布光，重塑氛围", description: "选择打光预设，或拖动灯位并调节亮度、冷暖与柔硬光，为图片重新布光，塑造你想要的光影氛围。", slots: [SOURCE_IMAGE] },
    { id: "image.panorama", title: "720全景图", subtitle: "生成全景图片，自由取景", description: "将图片中的场景拓展为 720° 全景图，拖动画面查看不同方向，并截取新的视角，为同一场景补充更多镜头。", slots: [SOURCE_IMAGE] },
  ],
};

export type { CreateTool, ToolGroup };
export const CREATE_TOOLS: readonly CreateTool[] = TOOL_GROUPS.flatMap(group =>
  definitions[group].map(tool => ({ ...tool, group })),
);
export const toolCover = (id: string) => `/create-tools/${id}.webp`;

const RESULT_TOOL_IDS: Readonly<Record<string, string>> = {
  "super-resolution": "super_resolution",
  "smart-edit": "image_edit",
  "local-redraw": "image_inpaint",
  cutout: "image.cutout",
  outpaint: "image_outpaint",
  eraser: "image_inpaint_remove",
  "multi-angle": "image.view-control",
  retake: "video_partial_reshoot",
  extend: "video_extend",
  "video-edit": "video_edit",
};

const IMAGE_DETAIL_REPAIR: CreateTool = {
  id: "image_detail_repair",
  title: "细节修复",
  subtitle: "恢复纹理与边缘",
  description: "修复模糊、压缩痕迹和细小瑕疵，尽量保留原图的构图与内容。",
  group: "图片",
  slots: [SOURCE_IMAGE],
};

const VIDEO_RESULT_TOOLS: Readonly<Record<string, CreateTool>> = Object.fromEntries([
  ["interpolate", "补帧", "提高视频帧率，保留原有音轨。"],
  ["dubbing", "全能配音", "输入配音文案或添加旁白音频，为当前视频配音。"],
  ["lip-sync", "重新配音", "保留当前视频，用原声或替换音频重新匹配口型。"],
  ["remove-subtitle", "擦除字幕", "自动识别字幕，或框选需要擦除的区域。"],
].map(([id, title, description]) => [id!, { id: id!, title: title!, description: description!, subtitle: description!, group: "视频", slots: [SOURCE_VIDEO] }]));

export function isVideoResultTool(tool: CreateTool): boolean {
  return Object.hasOwn(VIDEO_RESULT_TOOLS, tool.id);
}

export function createToolForResult(action: string, kind: string): CreateTool | undefined {
  if (kind === "video" && Object.hasOwn(VIDEO_RESULT_TOOLS, action)) return VIDEO_RESULT_TOOLS[action];
  if (kind === "image" && action === "detail-fix") return IMAGE_DETAIL_REPAIR;
  if (kind === "image" && action === "lip-sync") {
    const avatar = CREATE_TOOLS.find(tool => tool.id === "digital_human");
    return avatar && { ...avatar, title: "对口型", description: "用驱动音频让图片中的人物开口说话。" };
  }
  const id = RESULT_TOOL_IDS[action];
  const tool = CREATE_TOOLS.find(tool => tool.id === id && tool.slots[0]?.[1].some(media => media === kind));
  if (tool && action === "smart-edit") return { ...tool, title: "智能改图" };
  if (tool && action === "cutout") return { ...tool, title: "抠图" };
  return tool;
}
