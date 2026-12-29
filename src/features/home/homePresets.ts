export type DesktopHomePresetIconKind = "folder" | "globe" | "feishu" | "burst";

export type DesktopHomePresetContentPart =
  | { readonly type: "text"; readonly text: string }
  | { readonly type: "plugin"; readonly selector: string };

export interface DesktopHomePreset {
  readonly id: string;
  readonly label: string;
  readonly icon: DesktopHomePresetIconKind;
  readonly promptText: string;
  readonly content: readonly DesktopHomePresetContentPart[];
}

/** 对应原桌面首页 module-499283.js 的 desktop_home 四个快捷创作按钮。 */
export const DESKTOP_HOME_PRESETS: readonly DesktopHomePreset[] = [
  {
    id: "local_script_storyboard",
    label: "读本地剧本生成分镜",
    icon: "folder",
    promptText: "读取我本地文件夹的剧本，理解剧情后给我生成分镜视频",
    content: [{ type: "text", text: "读取我本地文件夹的剧本，理解剧情后给我生成分镜视频" }],
  },
  {
    id: "browser_inspiration",
    label: "浏览器找灵感图",
    icon: "globe",
    promptText: "我正在做一个悬疑风格短片，请在热门的灵感图网站中，帮我找10张参考图",
    content: [{ type: "text", text: "我正在做一个悬疑风格短片，请在热门的灵感图网站中，帮我找10张参考图" }],
  },
  {
    id: "feishu_storyboard_video",
    label: "打开飞书分镜表生视频",
    icon: "feishu",
    promptText: "我提供一个飞书分镜表，请你帮我生成视频（如果未安装飞书 CLI，请你帮我安装并连接）",
    content: [{ type: "text", text: "我提供一个飞书分镜表，请你帮我生成视频（如果未安装飞书 CLI，请你帮我安装并连接）" }],
  },
  {
    id: "batch_video_edit",
    label: "批量剪辑处理视频",
    icon: "burst",
    promptText: "我提供一批视频素材，帮我做剪辑、截取、合并或者压缩视频（使用FFmpeg视频处理工具）",
    content: [{ type: "text", text: "我提供一批视频素材，帮我做剪辑、截取、合并或者压缩视频（使用FFmpeg视频处理工具）" }],
  },
];

/** 对应原版 module-499283.js 的 canvas_local_welcome 四个快捷入口。 */
export const CANVAS_LOCAL_WELCOME_PRESETS: readonly {
  readonly id: string;
  readonly label: string;
  readonly content: readonly DesktopHomePresetContentPart[];
}[] = [
  {
    id: "browser_inspiration",
    label: "用浏览器找灵感参考图",
    content: [{ type: "text", text: "我正在做一个悬疑风格短片，请在热门的灵感图网站中，帮我找10张参考图" }],
  },
  {
    id: "blender_preview",
    label: "用 Blender 做预演",
    content: [
      { type: "plugin", selector: "unified-computer-use@builtin" },
      { type: "text", text: "使用我电脑上的 Blender，做一个场景描述的预演视频，主要强调运镜切镜、人物站位" },
    ],
  },
  {
    id: "davinci_edit",
    label: "用 Davinci 精剪视频",
    content: [
      { type: "plugin", selector: "unified-computer-use@builtin" },
      { type: "text", text: "我提供一批素材，使用我电脑上的达芬奇，把素材/时间线精剪成一条成片，按节奏卡点、统一调色并导出" },
    ],
  },
  {
    id: "local_script_material",
    label: "读取本地剧本/素材",
    content: [{ type: "text", text: "读取我本地文件夹的剧本，理解剧情后给我生成分镜视频" }],
  },
];
