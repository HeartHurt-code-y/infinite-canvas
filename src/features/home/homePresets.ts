import { useEffect, useState } from "react";
import * as v from "valibot";

import { invokeDesktop, isDesktopRuntime } from "../../lib/ipc";
import { findDesktopPlugin } from "./DesktopHomePluginCatalog";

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

// ---------------------------------------------------------------------------
// 自有预设配置通道：替代原版 Liblib 云端 `desktopAgentPresets` 远程配置。
// 用户可在应用本地数据目录 `desktop-agent/agent-presets.json` 覆盖首页预设；
// 校验规则对齐原版 Zod（id 唯一、文本非空、插件须存在于目录），失败静默保留当前有效配置，
// 并沿用原版 5 分钟 TTL 的刷新节奏。
// ---------------------------------------------------------------------------

const PRESET_REFRESH_TTL_MS = 5 * 60 * 1000;

const nonBlank = v.pipe(v.string(), v.trim(), v.minLength(1));

const presetContentPartSchema = v.variant("type", [
  v.strictObject({ type: v.literal("text"), text: v.string() }),
  v.strictObject({
    type: v.literal("plugin"),
    selector: v.pipe(
      v.string(),
      v.check((selector) => findDesktopPlugin(selector) !== undefined, "未知的插件 selector"),
    ),
  }),
]);

const presetSchema = v.strictObject({
  id: nonBlank,
  label: nonBlank,
  icon: v.optional(v.picklist(["folder", "globe", "feishu", "burst"]), "folder"),
  content: v.pipe(
    v.array(presetContentPartSchema),
    v.check(
      (parts) => parts.some((part) => part.type === "text" && part.text.trim().length > 0),
      "预设必须包含非空文本",
    ),
  ),
});

const presetConfigSchema = v.object({
  desktop_home: v.pipe(
    v.array(presetSchema),
    v.minLength(1),
    v.check((items) => new Set(items.map((item) => item.id)).size === items.length, "预设 id 重复"),
  ),
});

/** 解析并校验自定义预设 JSON；任何不合法都返回 `null`。 */
export function parseDesktopHomePresets(raw: string): readonly DesktopHomePreset[] | null {
  let json: unknown;
  try {
    json = JSON.parse(raw);
  } catch {
    return null;
  }
  const result = v.safeParse(presetConfigSchema, json);
  if (!result.success) return null;
  return result.output.desktop_home.map((item) => ({
    id: item.id,
    label: item.label,
    icon: item.icon,
    promptText: item.content.flatMap((part) => (part.type === "text" ? [part.text] : [])).join(""),
    content: item.content,
  }));
}

let activePresets: readonly DesktopHomePreset[] = DESKTOP_HOME_PRESETS;
let lastLoadedAt = 0;
let inflight: Promise<void> | null = null;
const presetListeners = new Set<() => void>();

function refreshDesktopHomePresets(): Promise<void> {
  if (!isDesktopRuntime()) return Promise.resolve();
  if (inflight) return inflight;
  if (Date.now() - lastLoadedAt < PRESET_REFRESH_TTL_MS) return Promise.resolve();
  lastLoadedAt = Date.now();
  inflight = invokeDesktop("desktop_agent_presets_read", v.nullable(v.string()))
    .then((raw) => {
      const next = raw === null ? DESKTOP_HOME_PRESETS : parseDesktopHomePresets(raw);
      if (next && next !== activePresets) {
        activePresets = next;
        presetListeners.forEach((listener) => listener());
      }
    })
    .catch(() => {})
    .finally(() => {
      inflight = null;
    });
  return inflight;
}

/** 首页预设：默认内置四项，存在合法的本地覆盖配置时自动替换。 */
export function useDesktopHomePresets(): readonly DesktopHomePreset[] {
  const [presets, setPresets] = useState(activePresets);
  useEffect(() => {
    const sync = () => setPresets(activePresets);
    presetListeners.add(sync);
    void refreshDesktopHomePresets();
    const timer = window.setInterval(() => {
      void refreshDesktopHomePresets();
    }, PRESET_REFRESH_TTL_MS);
    return () => {
      presetListeners.delete(sync);
      window.clearInterval(timer);
    };
  }, []);
  return presets;
}
