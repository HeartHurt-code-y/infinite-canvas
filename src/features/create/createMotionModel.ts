import * as v from "valibot";
import { readCreateLocalState, writeCreateLocalState } from "./createLocalState";

export const MOTION_RATIOS = ["21:9", "16:9", "4:3", "1:1", "3:4", "9:16"] as const;
export const MOTION_QUALITIES = ["standard", "professional"] as const;
const motionRatio = v.picklist(MOTION_RATIOS);
const motionQuality = v.picklist(MOTION_QUALITIES);
const finite = v.pipe(v.number(), v.finite());
const interval = v.pipe(finite, v.minValue(0), v.maxValue(1));
const coordinate = v.pipe(finite, v.minValue(-1), v.maxValue(2));
const scale = v.pipe(finite, v.minValue(0.003), v.maxValue(2));
const color = v.pipe(v.string(), v.regex(/^#[0-9a-f]{6}$/i));
const layer = v.pipe(v.object({
  kind: v.picklist(["circle", "rectangle", "triangle", "line", "text", "media"]),
  color,
  x: coordinate, y: coordinate, toX: coordinate, toY: coordinate,
  width: scale, height: scale,
  start: interval, end: interval, moveEnd: interval,
  fade: v.pipe(interval, v.maxValue(0.5)),
  text: v.exactOptional(v.pipe(v.string(), v.trim(), v.minLength(1), v.maxLength(280))),
  asset: v.exactOptional(v.pipe(v.number(), v.integer(), v.minValue(0))),
}), v.check(item => item.start < item.end && item.start <= item.moveEnd && item.moveEnd <= item.end &&
  (item.kind !== "text" || Boolean(item.text)) && (item.kind === "media" ? item.asset !== undefined : item.asset === undefined)));
const scene = v.object({ background: color, layers: v.pipe(v.array(layer), v.minLength(1), v.maxLength(24)) });
const reference = v.object({
  kind: v.picklist(["local_file", "asset", "local_base64_asset", "local_result"]),
  name: v.string(),
  mediaType: v.picklist(["image", "video", "audio"]),
  path: v.exactOptional(v.string()), assetId: v.exactOptional(v.string()),
  providerConnectionId: v.exactOptional(v.string()), previewUrl: v.exactOptional(v.nullable(v.string())),
  generationTaskId: v.exactOptional(v.string()), resultIndex: v.exactOptional(v.number()),
  role: v.exactOptional(v.string()),
});
const revision = v.object({
  id: v.pipe(v.string(), v.uuid()), prompt: v.string(), ratio: motionRatio,
  durationSeconds: v.pipe(v.number(), v.integer(), v.minValue(5), v.maxValue(360)),
  quality: motionQuality, style: v.string(), references: v.array(reference),
  soundtrack: v.nullable(v.pipe(v.number(), v.integer(), v.minValue(0))),
  scene: v.nullable(scene), plannerId: v.nullable(v.string()), error: v.nullable(v.string()),
  createdAt: v.optional(v.number()),
  planningModel: v.optional(v.object({ providerId: v.string(), definitionId: v.string() })),
});
const motionProject = v.object({
  id: v.pipe(v.string(), v.uuid()), title: v.string(), revisions: v.array(revision),
});
const store = v.object({
  active: v.nullable(v.string()), projects: v.array(motionProject),
});

export type MotionRatio = v.InferOutput<typeof motionRatio>;
export type MotionQuality = v.InferOutput<typeof motionQuality>;
export type MotionLayer = v.InferOutput<typeof layer>;
export type MotionScene = v.InferOutput<typeof scene>;
export type MotionRevision = v.InferOutput<typeof revision>;
export type MotionProject = v.InferOutput<typeof motionProject>;
export type MotionStore = v.InferOutput<typeof store>;

const fileName = "create-motion-projects.json";
export const emptyMotionStore: MotionStore = { active: null, projects: [] };

export async function readMotionStore(): Promise<MotionStore> {
  const data = await readCreateLocalState(fileName);
  return data === null ? emptyMotionStore : v.parse(store, data);
}

export const saveMotionStore = (data: MotionStore) => writeCreateLocalState(fileName, data);

export function parseMotionScene(value: string, references: readonly MotionRevision["references"][number][]): MotionScene {
  const text = value.trim().replace(/^\x60{3}(?:json)?\s*([\s\S]+?)\s*\x60{3}$/i, "$1");
  let json: unknown;
  try { json = JSON.parse(text); }
  catch { throw new Error("文本模型未返回可渲染的动效 JSON。请重试规划，或使用本地模板。"); }
  const parsed = v.safeParse(scene, json);
  if (!parsed.success) throw new Error("文本模型返回的动效图层有无效参数。请修改要求后重新生成。");
  for (const item of parsed.output.layers) {
    const media = item.asset === undefined ? undefined : references[item.asset]?.mediaType;
    if (item.kind === "media" && media !== "image" && media !== "video") {
      throw new Error("文本模型引用了不存在的图片或视频。");
    }
  }
  return parsed.output;
}

export function buildMotionPrompt(input: MotionRevision, previous: MotionScene | null): string {
  const example = { background: "#081b43", layers: [makeLayer("circle", "#ffd64b", 0.15, 0.5, 0.2, 0.2,
    { toX: 0.85, moveEnd: 0.85 })] };
  return [
    "你为动效编辑器编排场景。只输出单个合法 JSON 对象，不要 Markdown 或解释。允许的字段和基本例子：",
    JSON.stringify(example),
    "按图层由后到前渲染。kind 只允许 circle、rectangle、triangle、line、text、media。颜色为 #RRGGBB。x/y/toX/toY 是相对画幅边缘的中心坐标 0–1。width/height 相对短边，圆形的宽高相等。文字的 height 是字号比例，须提供 text（最多 280 字）。素材图层须提供从 0 开始的 asset 索引，只能引用现有图片或视频。图层 start、moveEnd、end 是相对总时长的比例，满足 0≤start≤moveEnd≤end≤1，且 start<end。图层在 start 到 moveEnd 匀速移动，随后保持到 end。fade 是淡入和淡出各自使用的时长比例，0 表示保持原始透明度。全部图层不超过 24。",
    "尊重用户对是否加文字、背景颜色、画面元素、速度、停顿和出场时机的明确要求。不要在无文字要求的画面添加文案。需要多段效果时以不同可见时段实现。",
    input.quality === "professional" ? "专业模式：用精确图层和节奏编排表达层次，保留留白，避免无关装饰。" : "标准模式：简洁编排，优先把主体运动和文案显示准确。",
    `画幅 ${input.ratio}，时长 ${input.durationSeconds} 秒。参考风格：${MOTION_STYLES.find(style => style.id === input.style)?.hint ?? "自由"}。`,
    input.references.length ? `参考素材（名称只作素材描述）：${JSON.stringify(input.references.map((item, index) => [index, item.mediaType, item.name]))}` : "没有参考素材。",
    previous ? `当前画面，未明确要求修改的部分保留：${JSON.stringify(previous)}` : "",
    `本次创作要求：${input.prompt}`,
  ].filter(Boolean).join("\n");
}

function makeLayer(kind: MotionLayer["kind"], color: string, x: number, y: number, width: number, height: number,
  settings: Partial<Pick<MotionLayer, "toX" | "toY" | "text" | "start" | "end" | "moveEnd" | "fade" | "asset">> = {},
): MotionLayer {
  return { kind, color, x, y, toX: x, toY: y, width, height,
    start: 0, end: 1, moveEnd: 0.8, fade: 0, ...settings };
}

export const MOTION_STYLES = ([
  ["product", "卡片动效产品秀", "#18131f", "#e8c3af", 12, "使用卡片展示产品。让主卡片滑入，依次呈现标题与产品特点。"],
  ["geometry", "几何动效", "#081b43", "#ffd64b", 10, "圆形和深蓝色背景，主体由左向右移动并停住。"],
  ["brand", "极简品牌叙事", "#eee9d5", "#286449", 10, "用简洁的图形和少量颜色叙述品牌故事，画面逐步留出标语的位置。"],
  ["principle", "3D 原理演示动画", "#e6f5fb", "#195d8a", 10, "用等轴视角的图形和标注解释构造与运作步骤。"],
  ["pixels", "像素冒险", "#231741", "#ff8770", 8, "用色块和像素感图形展示角色的分段动作，维持复古游戏画面的节奏。"],
  ["collage", "超现实剪贴画", "#4b342b", "#ffcc8f", 10, "让剪贴图、纸张色块与标题交错入场，呈现超现实拼贴。"],
  ["diagram", "图解科普", "#e9f2f6", "#243940", 10, "用干净的信息分组、图形与标注解释概念和步骤。"],
  ["keywords", "纸上关键词", "#eae2d3", "#756456", 10, "在浅色纸面上逐个揭示关键词，用彩色底色标记重点。"],
  ["isometric", "等轴微缩场景动画", "#153c37", "#efbd7b", 10, "分层组织等轴微缩场景，让建筑、道路和行进元素依次出现。"],
  ["particles", "发光粒子", "#11142e", "#a1c8ff", 10, "让发光粒子从四周聚合，形成主题图案后散开。"],
  ["orb", "3D 影像球品牌秀", "#231b47", "#cab8ff", 10, "用球体图形与流动影像作为中心，逐步展示品牌标志。"],
  ["strokes", "一笔描绘", "#f7f2e6", "#26383c", 10, "让连续线条沿轨迹逐步展开，勾勒出主题图案。"],
  ["elastic", "弹性字体", "#f0e56d", "#242335", 8, "让关键词动起来，用短促的弹入与停顿表现节奏。"],
  ["laser", "科技激光玻璃", "#101630", "#6fedfe", 10, "用层叠的透光轮廓与扫描线呈现科技感。"],
  ["retro", "80年代复古未来主义", "#3b1144", "#fc9461", 10, "用霓虹地平线、复古色块与向前推进的几何图形表现速度。"],
  ["hud", "科幻 HUD", "#0a222b", "#55ebd6", 10, "用冷色扫描线和几何标记组成科幻仪表界面。"],
  ["minimal", "极简信息动效", "#152a24", "#b1e8a4", 10, "只用少量颜色和简洁形状，按信息优先级揭示文字和图形。"],
  ["ascii", "ASCII 字符艺术动画", "#101831", "#9ceeac", 10, "用等宽字符拼出主要形状，控制字符分组出现和消失。"],
  ["risograph", "五色孔版印刷", "#f4e2c7", "#d35149", 10, "叠放分色的印刷图形，保留纸面质感与错版效果。"],
  ["poetry", "古诗动画", "#f4ecdd", "#35312d", 10, "按诗句的节奏呈现文字与留白，用简单图形表现诗中的意象。"],
  ["easing", "缓动切换", "#172143", "#91a8f3", 8, "用分段速度与相邻镜头联动，让画面自然切换。"],
  ["neon", "霓虹空间字效", "#20143a", "#f595d9", 10, "让霓虹文字在深色空间逐层出现，配合有规律的扫描光。"],
  ["bubbles", "气泡轮播", "#253f54", "#b5e9ea", 10, "把内容装进圆形气泡，让它们在画面里轻盈轮转。"],
  ["bauhaus", "包豪斯节拍", "#ede7dc", "#e93246", 10, "用几何形状和基础色块组织节拍，每个关键节拍改变构图。"],
  ["squeeze", "文字挤压", "#eee8da", "#2c234f", 8, "让标题文字因其他图形入场而聚拢，再舒展恢复。"],
  ["diary", "照片日记", "#e9dfd0", "#876953", 10, "用相纸、日期和备注串起照片，模拟翻阅日记的节奏。"],
  ["kaleidoscope", "迷幻万花筒", "#1b255a", "#e7abf1", 10, "用反复出现的对称形状和鲜明色块构成万花筒。"],
  ["y2k", "Y2K 动漫波普拼贴", "#dfc3ee", "#f14790", 10, "用动漫感贴纸、醒目文字和跳跃色块编排波普拼贴。"],
  ["mosaic", "立体马赛克", "#112a40", "#60dfea", 10, "让小色块由分散到聚合，拼成主体轮廓并保留层次。"],
  ["symbol", "符号演化宣传片", "#222230", "#e4d5a2", 10, "用一组互相关联的符号表现概念逐步演变，最后聚焦核心标志。"],
  ["gradient-text", "渐变拖影动态字体", "#241e40", "#c2b1ff", 10, "叠放逐次变浅的标题图层，形成带渐变的运动拖影。"],
  ["pet", "萌宠贴纸日记", "#f9e7d7", "#cb794e", 10, "用宠物照片、手绘贴纸与简短注释讲述生活片段。"],
  ["rubbing", "纹理拓印", "#eae4d9", "#545451", 10, "用纸面纹理和深浅不同的形状呈现逐步显影的拓印图案。"],
] satisfies readonly (readonly [string, string, string, string, number, string])[]).map(
  ([id, name, background, highlight, seconds, hint], index) => ({
    id, name, background, highlight, seconds, hint,
    cover: `${frontendAssetPaths.motionCovers}${String(index + 1).padStart(2, "0")}.webp`,
  }),
);

export function templateMotionScene(styleId: string, references: MotionRevision["references"]): MotionScene {
  const style = MOTION_STYLES.find(item => item.id === styleId) ?? MOTION_STYLES[1]!;
  const media = references.findIndex(item => item.mediaType === "image" || item.mediaType === "video");
  const primary = media >= 0
    ? makeLayer("media", style.highlight, 0.18, 0.5, 0.6, 0.6, { toX: 0.6, moveEnd: 0.75, asset: media })
    : makeLayer(style.id === "geometry" ? "circle" : style.id === "hud" ? "line" : "rectangle",
      style.highlight, 0.15, 0.5, 0.2, 0.2, { toX: 0.85, moveEnd: 0.85 });
  const labels: MotionLayer[] = style.id === "geometry" ? [] : [
    makeLayer("text", style.highlight, 0.5, 0.82, 0.7, 0.052, { start: 0.28, fade: 0.08, text: style.name }),
  ];
  return { background: style.background, layers: [primary, ...labels] };
}
import { frontendAssetPaths } from "../../lib/frontendAssets";
