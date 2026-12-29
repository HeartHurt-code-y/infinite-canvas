import snapshot from "./createToolTemplateSnapshot.json";
import videoSnapshot from "./createVideoTemplateSnapshot.json";
import * as v from "valibot";
import { invokeDesktop } from "../../lib/ipc";

export interface ToolTemplate {
  readonly id?: string;
  readonly name: string;
  readonly cover?: string;
  readonly preview?: string;
  readonly reference?: string;
  readonly instruction?: string;
  readonly ratio?: string;
  readonly resolution?: string;
  readonly duration?: number;
  readonly variantLabel?: string | null;
  readonly variants?: readonly string[];
}

export const VIDEO_REMAKE_MODES = ["主体替换", "动作模仿", "创意复刻"] as const;
export type VideoRemakeMode = typeof VIDEO_REMAKE_MODES[number];
const videoModeKeys = { 主体替换: "subject", 动作模仿: "motion", 创意复刻: "creative" } as const;
const instructions: Readonly<Record<string, string>> = {
  "亚马逊英雄图": "以商品为英雄主体，商品大而清晰，柔和布光，不添加宣传文字。",
  "产品白底图": "纯白无缝背景，保留边缘清晰、颜色真实、轻微自然接触影的标准商品图。",
  "产品细节展示图": "近距离展示商品最有辨识度的材质和细节，保持原款外观，使用棚拍侧光。",
  "产品使用场景图": "在可信的实际使用环境中展示商品，突出真实比例和用途。",
  "通用电商主图设计": "电商主图，商品居中，干净留白，仅使用用户提供的文案。",
  "亚马逊电商主图设计": "用纯白背景展示商品实物、色彩和轮廓，避免编造信息或添加营销标志。",
  "亚马逊产品场景图": "以真实生活情境说明产品用途，保留商品品牌和细节。",
  "产品细节介绍图": "通过局部特写清楚呈现产品细节，只标注用户提供的事实。",
};

const localTemplates = (entries: readonly ToolTemplate[], directory = "templates"): readonly ToolTemplate[] => entries.map(({ cover, preview, reference, ...entry }) => {
  const path = (file: string) => `/create-tools/${directory}/${file}`;
  const instruction = instructions[entry.name];
  return { ...entry, ...(cover ? { cover: path(cover) } : {}), ...(reference ? { reference: path(reference) } : {}),
    ...(preview ? { preview: path(preview) } : {}),
    ...(instruction ? { instruction } : {}) };
});
const bundled: Readonly<Record<string, readonly ToolTemplate[]>> = Object.fromEntries(
  Object.entries(snapshot).map(([id, entries]) => [id, localTemplates(entries)]),
);
const videoRemake = {
  subject: localTemplates(videoSnapshot.subject, "video-templates"),
  motion: localTemplates(videoSnapshot.motion, "video-templates"),
  creative: localTemplates(videoSnapshot.creative, "video-templates"),
};

const marketingVideos = (kind: "photo" | "ad", entries: readonly ToolTemplate[]) => localTemplates(entries.map((entry, index) => {
  const filename = `${kind}-${String(index + 1).padStart(2, "0")}`;
  return { ...entry, cover: `${filename}.webp`, preview: `${filename}.mp4` };
}), "marketing-videos");

const videoPhotography = marketingVideos("photo", [
  { name: "产品360度展示视频", instruction: "以商品为中心环绕一周，保持展示速度均匀、轮廓稳定和真实材质。" },
  { name: "产品细节展示视频", instruction: "从整体缓慢推近到局部，以特写表现商品结构和表面细节。" },
  ...["颗粒凹槽成形", "原地场景切换", "原料蜕变展示", "原料调制饮品", "美妆操作演示", "电子产品悬浮零件组装", "精致开箱展示", "光影流体剪影", "匠心工艺展示", "精密拆解展示", "变色龙", "自然原料环绕展示", "产品拼图广告", "微缩自然景观"].map(name => ({ name })),
]);
const videoAdvertising = marketingVideos("ad", [
  { name: "口播推荐种草视频", instruction: "用自然的口播顺序介绍商品，结合实际使用镜头；只表达用户给出的卖点。" },
  ...["图片一键转动态", "口播使用演示", "物品掉落真人介绍广告", "虚拟选品试戴", "抛起悬浮点选", "巨人探屋取物",
    "睡衣切换服装广告", "灯箱破屏涌现", "多服装变装", "水洼异境穿梭", "窗帘拉起趣味广告", "彩妆甜品工厂", "背包接食物",
    "数码风格广告", "巨物现场口播", "日常梦境切换", "服装掉落广告", "毛毡风格广告", "异世界幻想广告"].map(name => ({ name })),
]);

export function templatesForTool(id: string, output: "image" | "video", mode: VideoRemakeMode): readonly ToolTemplate[] {
  if (id === "video_recreate") return videoRemake[videoModeKeys[mode]];
  if (output === "video" && id === "product_photography") return videoPhotography;
  if (output === "video" && id === "product_poster") return videoAdvertising;
  return bundled[id] ?? [];
}

const onlineTools = new Set(["video_recreate", "image_remake", "outfit_swap", "product_photography", "product_poster", "ad_poster_remake"]);
const optionalText = v.optional(v.nullable(v.string()));
const onlineSchema = v.array(v.object({
  id: v.string(), name: v.pipe(v.string(), v.nonEmpty()), cover: optionalText, preview: optionalText, reference: optionalText,
  instruction: optionalText, ratio: optionalText, resolution: optionalText, variantLabel: optionalText,
  duration: v.nullable(v.number()),
  variants: v.array(v.string()),
}));

export function liveTemplateMode(id: string, output: "image" | "video", mode: VideoRemakeMode): string | undefined {
  if (!onlineTools.has(id)) return undefined;
  return id === "video_recreate" ? videoModeKeys[mode] : output;
}

export async function loadLiveTemplates(id: string, mode: string): Promise<readonly ToolTemplate[]> {
  const entries = await invokeDesktop("refresh_jimeng_templates", onlineSchema, { tool: id, mode });
  return entries.map(item => ({
    id: item.id,
    name: item.name,
    ...(item.cover ? { cover: item.cover } : {}),
    ...(item.preview ? { preview: item.preview } : {}),
    ...(item.reference ? { reference: item.reference } : {}),
    ...(instructions[item.name] || item.instruction ? { instruction: instructions[item.name] || item.instruction! } : {}),
    ...(item.ratio ? { ratio: item.ratio } : {}),
    ...(item.resolution ? { resolution: item.resolution } : {}),
    ...(item.duration ? { duration: item.duration } : {}),
    ...(item.variants.length > 1 ? { variants: item.variants, variantLabel: item.variantLabel ?? "风格" } : {}),
  }));
}
