import type { FilmGuidance } from "../../lib/filmGuidance";
import { frontendAssetPaths } from "../../lib/frontendAssets";
import capturedLibStyles from "../../../shared/creation-square-lib-styles.json";
import { filmGuidancePresets, type FilmGuidancePreset } from "./filmGuidancePresets";

export const squareGuidanceLabels = {
  style: "风格", palette: "配色", composition: "构图", rhythm: "节奏",
} as const;

export type SquareGuidanceKind = keyof typeof squareGuidanceLabels;
export interface SquareGuidance extends FilmGuidancePreset {
  readonly kind: SquareGuidanceKind;
  readonly author?: string;
  readonly createdAt?: string;
  readonly uses?: number;
  readonly libStyle?: true;
}

const cinematicStyles = [
  ["古偶仙侠风", "媒介渲染：真人写实电影，柔焦，肌肤通透细腻；人物好看但各有辨识度，五官带个人特征，不做千篇一律的标准偶像脸（遵守 4.2 节原创形象约束）。", "一毫米偏差", 23223],
  ["武侠江湖风", "媒介渲染：真人写实的老派胶片武侠电影，细腻胶片颗粒，画面清晰、反差分明。山水是画面的主角：大远景里人物常只占很小一块，被群山、雾谷、竹林、巨石、屋脊衬得渺小；常用低机位仰拍，让人物立在屋脊、巨石或山脊上，背后是大片天空；前景常有随风摆动的芒草、芦苇或竹竿。构图为 auto 时按这种取景，用户选了构图则以构图为准。", "像素散步", 10414],
  ["新中式美学风", "媒介渲染：真人写实，广告级精致质感，画面干净。", "蓝色施工中", 8830],
  ["民国谍战风", "媒介渲染：真人写实电影，质感厚重。", "野生排版员", 7756],
  ["港风复古风", "媒介渲染：真人写实电影，胶片颗粒，高光处带轻微光晕。", "半格工作室", 8726],
  ["年代怀旧风", "媒介渲染：真人写实，胶片质感。", "不规则来信", 19139],
  ["都市精英风", "媒介渲染：真人写实，干净锐利的商业剧质感。", "野生排版员", 24390],
  ["中式民俗怪谈风", "媒介渲染：真人写实，阴冷压抑的电影质感。", "今天留点白", 7882],
  ["高美感风", "适用范围：不限年代与题材。现代题材呈现老钱式的低调奢华（大理石、水晶、丝缎、珠宝的室内空间）；古代题材呈现文人雅集式的精致诗意（园林水榭、荷塘回廊、琴棋书画、轻纱华服）。年代与场景按用户描述决定，两者遵守下面同一套质感标准。", "日落打样中", 38666],
  ["末日废土风", "媒介渲染：真人写实电影，厚重颗粒，画面粗粝。", "日落打样中", 8963],
  ["3D国漫风", "媒介渲染：3D CG 动画电影渲染，不是真人实拍，也不是真人与 CG 合成。角色是风格化的 3D 动画造型：头身比与五官经过设计和夸张（眼睛偏大、脸部结构简化而圆润、轮廓清晰），皮肤光滑、带柔和的次表面散射，没有真人的毛孔与皮肤纹理；头发成束、有造型感；服装、铠甲、道具与场景的材质细节丰富，环境、毛发与特效可以做得精细逼真，但角色本身始终保持动画造型。", "像素散步", 23038],
  ["2D国风动画风", "媒介渲染：现代 2D 手绘动画电影（赛璐珞式），不是水墨画。线稿清晰干净；角色用平涂加两到三层明暗色阶上色，色彩完整、有体积感；背景是精细的手绘场景，像动画电影的美术设定稿，有纵深、有大量细节，画面铺满，不留大片空白。水墨只能作为局部点缀，用在动作残影、风、烟、水花或转场的笔触效果上；绝对禁止让整个画面变成水墨画、宣纸底、黑白墨色或大面积留白的国画样式（那属于国风经典美术片）。", "半格工作室", 6555],
  ["国风经典美术片风", "媒介渲染：经典中国美术片质感——手绘平涂配装饰性纹样，粗黑勾线；也可取水墨动画（无勾线、墨色晕染）、剪纸动画（剪纸与皮影的平面关节质感）或壁画风（敦煌壁画般的矿物颜料与线描）等变体。", "星期天不对齐", 4243],
  ["粘土动画风", "媒介渲染：电影级定格动画长片的质感，不是儿童黏土手工。角色头部与双手为哑光黏土雕塑，表面带细微的雕刻刀痕与指纹；头发、发髻、眉毛和胡须用黏土雕出一缕缕的纹路；眼睛是有湿润高光的珠状眼球，眼神清晰。服装用真实织物缝制（粗麻、棉布、毛呢），看得见纤维、缝线、毛边、补丁与做旧磨损；道具与布景是按比例缩小的实物微缩模型（真木头、石块、麻绳、粗陶），表面做旧，材质真实。动作带轻微的逐帧顿挫。", "一毫米偏差", 3740],
] as const;

const extraPalettes = [
  ["马卡龙色色调", "#384129", "#853618", "#736453", "#ba6f55", "#ae7c58"],
  ["红蓝幻境色调", "#140202", "#18070c", "#1d142c", "#6e0009", "#103b6b"],
  ["蓝紫流金色调", "#0b052c", "#130958", "#251269", "#371a7c", "#683e48"],
  ["缤纷糖果色调", "#817994", "#aca1b8", "#c2cedb", "#eeced1", "#ede4e0"],
  ["橙青迷境色调", "#3a1102", "#521102", "#5d1705", "#5a260d", "#5e6a42"],
  ["午夜青调色调", "#09131b", "#0e1f2c", "#152c3a", "#244655", "#688b98"],
] as const;

const rhythms = [
  ["一镜到底", "剪辑逻辑：全程无切断，摄影机跟随、推进、拉远、摇移，无缝串联所有动作；景别变化靠运镜完成。", "星期天不对齐", 30915],
  ["舒缓平稳", '剪辑逻辑：单镜头 3-5 秒，"全景环境 → 中景主体 → 特写情绪"顺滑递进。', "像素散步", 8759],
  ["多景别交替", "剪辑逻辑：以全景/中景为底，关键节点跳接极近特写，再拉回大景别。", "半格工作室", 29143],
  ["蒙太奇快切", '剪辑逻辑：打破线性逻辑，碎片化（0.3-1 秒），远景与近特写不经中景过渡直接碰撞。三段式剪辑："慢开端（1.0-1.5s）→ 高频快切组（0.3-0.5s）→ 长镜收尾（0.7-1.5s）"；解构式多局部特写（面部颤动、手部抓握、肢体受力、道具反馈等多视角）；极高频景别跳跃（全景、特写、仰角、俯拍、POV、前景遮挡高频交替）；强调物理动态与微观生理反馈（"震颤抖动""肌肉拉扯""青筋暴起""碎石迸射"等）。', "野生排版员", 8419],
  ["升格变速", "剪辑逻辑：快—慢—快。前段以正常或略快的速度推进动作，在高光动作发生的那一刻降为慢动作（升格，约 0.25 倍速，持续 1-2 秒），随后迅速恢复正常速度收尾。须写明慢动作发生在哪个动作、哪个时间点，以及慢动作期间可见的细节（发丝、布料、水滴、尘埃的运动轨迹）。", "今天留点白", 2545],
  ["抽帧拖影", "剪辑逻辑：低帧率抽帧的长镜头，人物与光源运动时带残影和拖尾，画面有迷离、恍惚感；镜头数量少，单镜较长。与港风复古风格最搭配。", "不规则来信", 867],
  ["正反交替", "剪辑逻辑：两人轮流给近景，中间穿插过肩镜头；不限于对话，对视、对峙、无声的情绪交锋同样适用。须遵守 180 度轴线规则：全片摄影机始终在两人连线的同一侧，两人视线方向前后一致（A 看向画右则 B 看向画左）；建立镜头先交代两人的空间关系。有台词时按 4.2 节语种规则书写。", "蓝色施工中", 8124],
  ["渐进加速", "剪辑逻辑：镜头越切越短，紧张感一路叠加。单镜时长逐级递减（如 3s → 2s → 1.5s → 1s → 0.5s × 若干），最后一镜可落在一个极短的冲击画面或突然的静止上。适合悬疑与动作戏的高潮。", "一毫米偏差", 640],
  ["交叉剪辑", "剪辑逻辑：两条线索或两个空间交替出现（A → B → A → B），最后在同一画面或同一事件中汇合。两条线须用可辨认的视觉标记区分（不同空间、不同光线、不同角色），每个空间内部各自保持场景与道具一致。若正文只有一条线索，可把同一事件拆成两个空间或两个人物视角（如等待的人与赶来的人）作为两条线，但不得新增与原意无关的情节。", "日落打样中", 2496],
] as const;

const compositions = [
  "画面横竖各切两刀分成九宫格，主体放在交叉点或线上",
  "主体压在中轴线上，左右两边的元素对等",
  "主体或主要线条沿画面对角线展开",
  "一条横线和一条竖线在画面里交叉",
  "用墙、窗、树沿画面的一边和底边围成 L 形，主体落在拐角里",
  "道路、河流或队列呈 S 形蜿蜒伸向远处",
  "人物或建筑围成一个圆，主体在圆心",
  "人物组成一个底宽顶尖的三角形，最重要的人在顶点",
  "所有线条从一个点向外发散，或者汇向这个点",
  "画面元素沿着螺旋线旋转，终点落在主体上",
  "用门框、窗框、拱门在画面里再框一个画框",
  "一条明显的地平线或海平线横贯画面，主体很小",
];

function catalog(kind: SquareGuidanceKind, items: readonly Omit<SquareGuidance, "kind">[]): SquareGuidance[] {
  return items.map((item, index) => ({ ...item, kind, image: `${frontendAssetPaths.creationSquare}${kind}/${index + 1}.webp` }));
}

export const squareGuidance: Record<SquareGuidanceKind, readonly SquareGuidance[]> = {
  style: catalog("style", cinematicStyles.map(([name, instruction, author, uses], index) =>
    ({ id: `cinema-${index + 1}`, name, instruction, author, uses, createdAt: "2026-11-06 08:00" }))),
  palette: catalog("palette", [...filmGuidancePresets.palette, ...extraPalettes.map(([name, ...colors], index) =>
    ({ id: `palette-${index + 13}`, name, colors, instruction: "" }))]),
  composition: catalog("composition", filmGuidancePresets.composition.map((item, index) => ({
    ...item, name: index >= 10 ? item.name + "构图" : item.name, instruction: compositions[index] ?? item.instruction,
  }))),
  rhythm: catalog("rhythm", rhythms.map(([name, instruction, author, uses], index) =>
    ({ id: `rhythm-${index}`, name, instruction, author, uses, createdAt: "2026-11-12 17:25" }))),
};

export const squareLibStyles: readonly SquareGuidance[] = capturedLibStyles.map(item => ({
  ...item, kind: "style", instruction: "", libStyle: true,
}));

export function findSquareGuidance(kind: SquareGuidanceKind, id: string) {
  return squareGuidance[kind]?.find(item => item.id === id);
}

export function mergeSquareGuidance(base: FilmGuidance, item: SquareGuidance): FilmGuidance {
  return item.kind === "palette"
    ? { ...base, palette: item.colors ?? [], paletteName: item.name }
    : { ...base, [item.kind]: item.instruction };
}
