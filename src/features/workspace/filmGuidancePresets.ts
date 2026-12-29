import { frontendAssetPaths } from "../../lib/frontendAssets";

export interface FilmGuidancePreset {
  readonly id: string;
  readonly name: string;
  readonly instruction: string;
  readonly image?: string | undefined;
  readonly colors?: readonly string[] | undefined;
}

export type FilmGuidanceKind = "style" | "palette" | "composition";

function preview(id: string) {
  return `${frontendAssetPaths.filmGuidance}${id}.webp`;
}

const cinematicStyles = [
  ["古偶仙侠风", "东方奇幻影视质感，淡雾层次、柔和天光与古典意境"],
  ["武侠江湖风", "写实武侠电影质感，以自然环境、风雨与高反差强调动作和空间"],
  ["新中式美学风", "现代东方美学，使用雅致配色、材质与留白建立空间层次"],
] as const;

const colorPalettes = [
  ["暗黑绿色调", "#0c1406", "#131f0a", "#1c3212", "#2b5624", "#52a65e"],
  ["清冷蓝色调", "#010000", "#030301", "#050705", "#051011", "#0d3d46"],
  ["月光蓝色调", "#0f1819", "#062651", "#093b82", "#1258a6", "#4d89c4"],
  ["暖阳金色调", "#2d3f31", "#746139", "#b0773b", "#bd8140", "#c98c49"],
  ["荒漠燃橙色调", "#411406", "#8a290d", "#b54015", "#de6424", "#eb7830"],
  ["暗红夜幕色调", "#090400", "#200602", "#280804", "#3f0c08", "#641d18"],
  ["粉紫暮色色调", "#1f1f2c", "#322d41", "#5e4961", "#946a83", "#9a758b"],
  ["暖沙褐调色调", "#36251d", "#9d7d67", "#c7af9b", "#dec2a9", "#f3d5b3"],
  ["黑白光影色调", "#010101", "#050505", "#090909", "#1b1b1b", "#828282"],
  ["红金迷醉色调", "#150e06", "#4c120e", "#88211d", "#b23d2a", "#d78a4d"],
  ["复古红绿色调", "#0c110e", "#37150b", "#3e200e", "#523112", "#845526"],
  ["朦胧霓虹色调", "#161a17", "#26231c", "#2a342c", "#314b3e", "#42776a"],
] as const;

const compositions = [
  ["三分法构图", "将主体或视觉重点放在画面三分线交点附近"],
  ["中心对称构图", "沿画面中心轴组织两侧元素，主体居中，保持视觉平衡"],
  ["对角线构图", "沿对角线排列主要元素，用斜线牵引视线"],
  ["十字形构图", "用横向和纵向主线在画面内形成视觉交点"],
  ["L 形构图", "用相邻两条画面边组织 L 形视觉路径，为另一侧留白"],
  ["S 形构图", "用柔和的 S 形曲线连接前景、主体与远景"],
  ["圆形构图", "以围成环形的元素引导视线回到主体"],
  ["金字塔构图", "用宽底窄顶的三角形布局突出画面主次"],
  ["放射线构图", "使透视线从视觉焦点向边缘散开"],
  ["黄金螺旋构图", "沿黄金螺旋组织主要细节，将焦点放在螺旋中心"],
  ["框架构图", "利用窗框、门洞或前景物体围出第二层视觉框架"],
  ["水平线构图", "以稳定的水平线划分空间和层次"],
] as const;

export const filmGuidancePresets: Record<FilmGuidanceKind, readonly FilmGuidancePreset[]> = {
  style: cinematicStyles.map(([name, instruction], index) => {
    const id = "cinema-" + (index + 1);
    return { id, name, instruction, image: `${frontendAssetPaths.creationSquare}style/${index + 1}.webp` };
  }),
  palette: colorPalettes.map(([name, ...colors], index) => {
    const id = "palette-" + (index + 1);
    return { id, name, colors, instruction: "", image: preview(id) };
  }),
  composition: compositions.map(([name, instruction], index) => {
    const id = "composition-" + (index + 1);
    return { id, name, instruction, image: preview(id) };
  }),
};

export const localFilmStyles: readonly FilmGuidancePreset[] = [
  { id: "documentary", name: "暖调纪实", instruction: "贴近自然光的纪实质感，保留肌理和细微颗粒" },
  { id: "suspense", name: "冷调悬疑", instruction: "冷色低调光，控制暗部层次，以少量暖光指向重点" },
  { id: "commercial", name: "清晰商业", instruction: "清透材质与克制的高光，轮廓和底色分离" },
];
