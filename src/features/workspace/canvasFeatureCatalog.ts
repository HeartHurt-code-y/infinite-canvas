import type { CanvasImageTransform } from "./CanvasImageInlineEditor";
import type { LibTVMediaIconFit, LibTVMediaIconName } from "./LibTVMediaIcon";
import { IMAGE_PROMPT_REVERSE_TITLE } from "./canvasImagePromptReverse";
import { VIDEO_PROMPT_REVERSE_TITLE } from "./canvasVideoPromptReverse";

export type CanvasInlineFeature =
  | { kind: "image"; mode: CanvasImageTransform }
  | { kind: "frame"; mode: "current" | "first" | "last" }
  | { kind: "audio"; mode: "trim" | "speed" | "smart" | "custom" };

export const VIDEO_ELEMENT_REPLACE_ACTION = {
  kind: "video-switch",
} as const satisfies CanvasFeatureAction;

export const VIDEO_PROMPT_REVERSE_ACTION = {
  kind: "reverse-prompt", media: "video",
} as const satisfies CanvasFeatureAction;

export type CanvasFeatureAction = CanvasInlineFeature
  | { kind: "reverse-prompt"; media: "image" | "video" }
  | { kind: "video-separation"; mode: import("../../lib/avSeparation").AvSeparationMode }
  | { kind: "video-subject"; mode: import("../../lib/videoSubjectEdit").VideoSubjectMode }
  | { kind: "video-retake" }
  | { kind: "video-continuation" }
  | { kind: "video-hd" }
  | { kind: "video-depth" }
  | { kind: "video-matting" }
  | { kind: "shot-breakdown" }
  | { kind: "video-segment-trim" }
  | { kind: "video-crop" }
  | { kind: "video-subtitle-erase"; mode: "smart" | "region" }
  | { kind: "video-smart-subtitle" }
  | { kind: "video-dubbing" }
  | { kind: "image-hd" }
  | { kind: "image-camera" }
  | { kind: "image-relight" }
  | { kind: "image-emotion" }
  | { kind: "video-opening" }
  | { kind: "video-switch" }
  | { kind: "image-local"; mode: "grid"; columns: number; rows?: number; custom?: boolean }
  | { kind: "image-local"; mode: "annotate" | "erase" | "elements" }
  | { kind: "image-preset"; scene: string }
  | { kind: "video-draft"; mode: "edit"; prompt: string; mark?: boolean }
  | { kind: "atlas-tool"; mode: "video_upscale" | "image_background" | "image_layers" };

export function canvasFeatureMediaType(action: CanvasFeatureAction): "image" | "audio" | "video" {
  if (action.kind === "reverse-prompt") return action.media;
  if (action.kind === "video-switch") return "video";
  if (action.kind === "video-separation" || action.kind === "video-continuation") return "video";
  if (action.kind === "video-subject" || action.kind === "video-retake" || action.kind === "video-hd" || action.kind === "shot-breakdown" || action.kind === "video-depth" || action.kind === "video-matting") return "video";
  if (action.kind === "audio") return "audio";
  if (action.kind === "frame" || action.kind === "video-crop" || action.kind === "video-subtitle-erase" || action.kind === "video-smart-subtitle" || action.kind === "video-dubbing" || action.kind === "video-segment-trim" || action.kind === "video-draft" || action.kind === "video-opening" ||
      (action.kind === "atlas-tool" && action.mode === "video_upscale")) return "video";
  return "image";
}

export interface CanvasInlineFeatureRequest {
  readonly nodeKey: string;
  readonly sourcePath: string;
  readonly action: CanvasInlineFeature;
  readonly onHandled: () => void;
}

export interface CanvasFeatureTarget {
  readonly key: string;
  readonly label: string;
  readonly selected: boolean;
  readonly isCanvasAsset?: boolean;
  readonly previewSrc?: string | null;
}

export type FeatureLocalizedText =
  | string
  | {
      readonly zh: string;
      readonly en: string;
      readonly ko?: string | undefined;
      readonly ja?: string | undefined;
    };

export function resolveFeatureText(value: FeatureLocalizedText, locale = typeof navigator === "undefined" ? "zh" : navigator.language): string {
  if (typeof value === "string") return value;
  const lang = locale.toLowerCase().split("-")[0];
  if (lang === "zh") return value.zh;
  if (lang === "ko") return value.ko ?? value.en;
  if (lang === "ja") return value.ja ?? value.en;
  return value.en;
}

export type FeatureTag = "vip" | "new" | "hot" | "limitedFree";

export interface FeatureEntry {
  readonly label: string;
  readonly icon?: LibTVMediaIconName;
  readonly recentLabels?: readonly string[];
  readonly keywords?: readonly FeatureLocalizedText[];
  readonly tags?: readonly FeatureTag[];
  readonly badgeText?: FeatureLocalizedText;
  readonly catalogHint?: FeatureLocalizedText;
  readonly newFeature?: boolean;
  readonly action?: CanvasFeatureAction;
  readonly utility?: CanvasFeatureUtility;
  readonly unavailable?: string;
}

export type CanvasFeatureUtility = "characterStudio" | "director" | "studio3d" | "scriptPreset" | "clipEditor" | "toolbox";

export interface FeatureCard extends FeatureEntry {
  readonly icon: LibTVMediaIconName;
  readonly children?: readonly FeatureEntry[];
}

/** The catalog centers the visible glyph inside an 18px slot. */
export const CANVAS_FEATURE_ICON_FIT: Partial<Record<LibTVMediaIconName, LibTVMediaIconFit>> = {
  hd: [0, 0, 20, 20, 20, 20],
  "icon-storyboard-gen": [1.66016, 3.32031, 17.49023, 15.00977, 20, 20],
  "icon-element": [1.32031, 2, 13.36719, 12, 16, 16],
  "segment-remake": [1, 1, 13.33594, 13.33594, 16, 16],
  "icon-group-storyboard": [0.5, 0.5, 15, 15, 16, 16],
  "icon-video-gen": [2.68555, 1.66016, 15.83008, 15.83008, 20, 20],
  "smart-breakdown": [1.83594, 1.66016, 17.32422, 16.66992, 20, 20],
  remix: [1.15625, 1.54688, 13.66406, 12.8125, 16, 16],
  cut: [0, 0, 22, 22, 22, 22],
  "feature-glyph-scan-man": [2.25, 2.25, 13.5, 13.5, 18, 18],
  "feature-glyph-subtitle": [1.77539, 1.11621, 15.11719, 15.38965, 18, 18],
  "icon-remove-caption": [0, 0, 16.67, 16.67, 16.67, 16.67],
  "icon-video-voice": [0, 0, 17.5, 16.59674, 17.5, 16.67],
  "feature-glyph-vocals": [3.06738, 1.89844, 13.61426, 14.36133, 18, 18],
  "feature-glyph-background": [2.25879, 2.23242, 13.50879, 13.53516, 18, 18],
  "feature-glyph-remove": [0.74707, 0.74707, 16.52344, 16.33008, 18, 18],
  "feature-glyph-pencil-ai": [1.49414, 1.49414, 15.63574, 15.38965, 18, 18],
  "feature-glyph-replace": [2.24121, 2.23242, 14.26465, 13.52637, 18, 18],
  "feature-glyph-matting": [1.97754, 0.45703, 14.80957, 15.56543, 18, 18],
  "nt-page-text-gen": [2.66406, 1.32813, 11.99219, 13.34375, 16, 16],
  "rotate-3d": [0, 0, 21.57891, 21.8, 21.6, 21.8],
  "feature-glyph-light": [0, 0.73828, 17.06836, 16.51465, 18, 18],
  "feature-glyph-elements": [1.95117, 1.81934, 14.2998, 14.67773, 18, 18],
  "grid-3x3": [0, 0, 19.8, 19.8, 19.8, 19.8],
  "grid-split": [2, 2, 12, 12, 16, 16],
  "feature-glyph-face": [2.25, 2.25, 13.5, 13.49121, 18, 18],
  "toolbar-q4-panorama": [1.49414, 2.24121, 15.01172, 12.7793, 18, 18],
  rotate: [0, 0, 21.69, 21.98, 21.69, 21.98],
  annotate: [0, 0, 16.71, 17.34, 16.71, 17.34],
  expand: [0, 0, 20, 20, 20, 20],
  "icon-scissors": [1.99219, 3, 20.56641, 18, 24, 24],
  "clip-speed-gauge": [1.5625, 1.59375, 12.86719, 12.85156, 16, 16],
  "ai-clipper": [0.50781, 0.07422, 18.95508, 18.0166, 20, 19],
  "audio-custom-split": [2.5, 2.57813, 16.66016, 16.24023, 20, 20],
  "character-design": [0, 0, 21.09, 22, 21.09, 22],
  "nt-director-studio": [2.75, 2.75, 16.5, 16.5, 22, 22],
  "studio-3d": [1.5332, 0.5957, 16.94336, 18.26172, 20, 20],
  "icon-script": [4.64844, 7, 45.52734, 42, 56, 56],
  "icon-generate-settings1": [1.77539, 1.09863, 15.29297, 15.80273, 18, 18],
  "icon-earth": [0.5, 0.5, 15, 15, 16, 16],
  "smart-subtitle": [0.89844, 1.39844, 15.10156, 14.20313, 16, 16],
  download: [2.5, 2.50977, 15, 14.99023, 20, 20],
  "broad-picture": [0, 0, 17.8, 17.8, 17.8, 17.8],
};

export const CANVAS_FEATURE_GROUPS: readonly {
  label: string;
  cards: readonly FeatureCard[];
}[] = [
  {
    label: "视频编辑",
    cards: [
      { label: "片段截图", icon: "icon-group-storyboard", keywords: ["截帧", "抽帧", "截图", "capture", "frame"], children: [
        { label: "截取当前帧", keywords: ["current frame"], action: { kind: "frame", mode: "current" } },
        { label: "截取首帧", keywords: ["第一帧", "first frame"], action: { kind: "frame", mode: "first" } },
        { label: "截取尾帧", keywords: ["最后帧", "last frame"], action: { kind: "frame", mode: "last" } },
      ] },
      { label: "高清", icon: "hd", keywords: ["超清", "增强", "清晰度", "upscale", "enhance", "hd"], action: { kind: "video-hd" } },
      { label: "元素替换", icon: "remix", keywords: ["视频替换", "换主体", "remix", "switch"], action: VIDEO_ELEMENT_REPLACE_ACTION },
      { label: "去字幕", icon: "feature-glyph-subtitle", keywords: ["擦字幕", "字幕消除", "subtitle", "erase"], children: [
        { label: "智能去字幕", keywords: ["自动去字幕", "smart subtitle"], action: { kind: "video-subtitle-erase", mode: "smart" } },
        { label: "框选去字幕", icon: "icon-remove-caption", keywords: ["区域去字幕", "region"], action: { kind: "video-subtitle-erase", mode: "region" } },
      ] },
      { label: "片段重拍", icon: "segment-remake", keywords: ["重拍", "重生成", "remake", "retake"], action: { kind: "video-retake" } },
      { label: "分离音视频", icon: "icon-video-voice", keywords: ["音视频分离", "提取音频", "separate", "vocal split"], children: [
        { label: "分离音视频", keywords: ["av", "audio"], action: { kind: "video-separation", mode: "av" } },
        { label: "人声提取", icon: "feature-glyph-vocals", keywords: ["提取人声", "干声", "vocals"], action: { kind: "video-separation", mode: "vocals" } },
        { label: "背景音提取", icon: "feature-glyph-background", keywords: ["伴奏", "bgm", "background"], action: { kind: "video-separation", mode: "background" } },
      ] },
      { label: "逐帧拉片", icon: "smart-breakdown", keywords: ["拉片", "分镜拆解", "shot breakdown"], action: { kind: "shot-breakdown" } },
      { label: "深度动作捕捉", icon: "feature-glyph-scan-man", keywords: ["动捕", "动作迁移", "depth", "mocap"], action: { kind: "video-depth" } },
      { label: "创意片头", icon: "icon-storyboard-gen", keywords: ["片头", "opening"], action: { kind: "video-opening" } },
      { label: "画面裁切", icon: "cut", keywords: ["视频裁剪", "比例裁切", "crop"], action: { kind: "video-crop" } },
      { label: "智能续写", icon: "icon-video-gen", keywords: ["视频延长", "续拍", "continuation", "extend"], action: { kind: "video-continuation" } },
      { label: "主体消除", icon: "feature-glyph-remove", keywords: ["去物体", "画面编辑", "remove", "picture edit"], children: [
        { label: "主体消除", keywords: ["remove"], action: { kind: "video-subject", mode: "subjectRemove" } },
        { label: "主体修改", icon: "feature-glyph-pencil-ai", keywords: ["modify"], action: { kind: "video-subject", mode: "subjectModify" } },
        { label: "主体替换", icon: "feature-glyph-replace", keywords: ["replace"], action: { kind: "video-subject", mode: "subjectReplace" } },
      ] },
      { label: "片段截取", icon: "icon-scissors", keywords: ["剪辑", "截段", "clip", "trim"], action: { kind: "video-segment-trim" } },
      { label: "智能抠像", icon: "feature-glyph-matting", keywords: ["抠视频", "去背景", "matting"], action: { kind: "video-matting" } },
      { label: "提示词反推", recentLabels: ["视频反推", VIDEO_PROMPT_REVERSE_TITLE], keywords: ["提示词反推", "视频反推", "图生词", "prompt reverse", "videoToPrompt"], icon: "nt-page-text-gen", action: VIDEO_PROMPT_REVERSE_ACTION },
      { label: "智能字幕", icon: "smart-subtitle", keywords: ["自动字幕", "加字幕", "识别字幕", "smart subtitle", "caption"], action: { kind: "video-smart-subtitle" } },
      { label: "多语种翻配", icon: "icon-earth", keywords: ["翻配", "配音", "多语言", "翻译配音", "dubbing", "translate"], action: { kind: "video-dubbing" } },
    ],
  },
  {
    label: "图片编辑",
    cards: [
      { label: "高清", icon: "hd", keywords: ["增强", "超分", "清晰度", "upscale", "enhance", "hd"], action: { kind: "image-hd" } },
      { label: "元素编辑", icon: "feature-glyph-elements", keywords: ["改元素", "局部编辑", "elements"], newFeature: true, action: { kind: "image-local", mode: "elements" } },
      { label: "多角度", icon: "rotate-3d", keywords: ["转视角", "机位", "angle", "camera"], action: { kind: "image-camera" } },
      { label: "宫格切分", icon: "grid-split", keywords: ["切图", "裁宫格", "拆分", "split", "grid"], children: [
        { label: "4宫格 (2×2)", keywords: ["四宫格", "2x2"], action: { kind: "image-local", mode: "grid", columns: 2 } },
        { label: "9宫格 (3×3)", keywords: ["九宫格", "3x3"], action: { kind: "image-local", mode: "grid", columns: 3 } },
        { label: "16宫格 (4×4)", keywords: ["十六宫格", "4x4"], action: { kind: "image-local", mode: "grid", columns: 4 } },
        { label: "25宫格 (5×5)", keywords: ["二十五宫格", "5x5"], action: { kind: "image-local", mode: "grid", columns: 5 } },
        { label: "自定义", keywords: ["custom"], action: { kind: "image-local", mode: "grid", columns: 3, rows: 2, custom: true } },
      ] },
      { label: "图层分离", icon: "icon-element", keywords: ["拆图层", "分层", "layers", "separation"], action: { kind: "atlas-tool", mode: "image_layers" } },
      { label: "720度全景图", icon: "toolbar-q4-panorama", keywords: ["全景", "panorama", "720"], action: { kind: "image-preset", scene: "720_panoramic" } },
      { label: "人像质感调节", icon: "feature-glyph-face", keywords: ["美颜", "人像", "表情", "portrait", "mood"], children: [
        { label: "人像调节", keywords: ["质感", "adjust"], action: { kind: "image-preset", scene: "portrait_texture_adjustment" } },
        { label: "情绪调节", keywords: ["表情", "mood", "emotion"], action: { kind: "image-emotion" } },
      ] },
      { label: "旋转", icon: "rotate", keywords: ["镜像", "翻转", "mirror"], action: { kind: "image", mode: "rotate" } },
      { label: "标注", icon: "annotate", keywords: ["涂鸦", "画笔", "标记", "annotate"], action: { kind: "image-local", mode: "annotate" } },
      { label: "扩图", icon: "expand", keywords: ["外扩", "智能扩图", "outpaint"], action: { kind: "image", mode: "outpaint" } },
      { label: "九宫格", icon: "grid-3x3", keywords: ["预设", "设定图", "分镜", "storyboard", "nine grid"], newFeature: true, children: [
        { label: "多机位九宫格", keywords: ["multi camera"], action: { kind: "image-preset", scene: "multi_camera_grid_9" } },
        { label: "角色三视图", keywords: ["turnaround", "3view"], action: { kind: "image-preset", scene: "character_turnaround_3view" } },
        { label: "角色设定图", keywords: ["character sheet"], action: { kind: "image-preset", scene: "character_setting_sheet" } },
        { label: "角色脸部三视图", keywords: ["face turnaround"], action: { kind: "image-preset", scene: "character_face_turnaround_3view" } },
        { label: "剧情推演四宫格", keywords: ["story beat"], action: { kind: "image-preset", scene: "story_beat_grid_4" } },
        { label: "场景设定图", keywords: ["scene sheet"], action: { kind: "image-preset", scene: "scene_setting_sheet" } },
        { label: "产品设定图", keywords: ["product sheet"], action: { kind: "image-preset", scene: "product_setting_sheet" } },
        { label: "电影级光影校正", keywords: ["lighting correction"], action: { kind: "image-preset", scene: "cinematic_lighting_correction" } },
        { label: "25宫格连贯分镜", keywords: ["25 grid", "continuous storyboard"], action: { kind: "image-preset", scene: "continuous_storyboard_grid_25" } },
        { label: "画面推演-3秒后", keywords: ["+3s", "prediction"], action: { kind: "image-preset", scene: "frame_prediction_plus_3s" } },
        { label: "画面推演-5秒前", keywords: ["-5s", "prediction"], action: { kind: "image-preset", scene: "frame_prediction_minus_5s" } },
      ] },
      { label: "打光", icon: "feature-glyph-light", keywords: ["补光", "光影", "relight", "light"], action: { kind: "image-relight" } },
      { label: "抠图", icon: "feature-glyph-matting", keywords: ["去背", "透明背景", "removeBg", "matting"], action: { kind: "atlas-tool", mode: "image_background" } },
      { label: "擦除", icon: "feature-glyph-remove", keywords: ["消除", "去杂物", "erase", "remove"], action: { kind: "image-local", mode: "erase" } },
      { label: "重绘", icon: "feature-glyph-pencil-ai", keywords: ["局部重绘", "inpaint", "repaint"], action: { kind: "image", mode: "repaint" } },
      { label: "裁剪", icon: "cut", keywords: ["裁切", "crop"], action: { kind: "image", mode: "crop" } },
      { label: "提示词反推", recentLabels: ["图片反推", IMAGE_PROMPT_REVERSE_TITLE], keywords: ["提示词反推", "反推", "图生词", "prompt reverse", "imageToPrompt"], icon: "nt-page-text-gen", action: { kind: "reverse-prompt", media: "image" } },
    ],
  },
  {
    label: "音频编辑",
    cards: [
      { label: "截取", recentLabels: ["裁剪"], keywords: ["裁剪", "剪音频", "trim"], icon: "icon-scissors", action: { kind: "audio", mode: "trim" } },
      { label: "自定义切分", keywords: ["分割", "custom split"], icon: "audio-custom-split", action: { kind: "audio", mode: "custom" } },
      { label: "智能切分", keywords: ["自动切分", "smart split"], icon: "ai-clipper", action: { kind: "audio", mode: "smart" } },
      { label: "变速", keywords: ["倍速", "speed"], icon: "clip-speed-gauge", action: { kind: "audio", mode: "speed" } },
    ],
  },
  {
    label: "小工具",
    cards: [
      { label: "角色造型室", keywords: ["角色", "人物", "character studio"], icon: "character-design", utility: "characterStudio" },
      { label: "导演台", keywords: ["3d", "白模", "director"], icon: "nt-director-studio", utility: "director" },
      { label: "剧本设定器", keywords: ["剧本", "脚本", "script"], icon: "icon-script", utility: "scriptPreset" },
      { label: "剪辑器", keywords: ["剪辑", "时间线", "clip editor"], icon: "icon-scissors", utility: "clipEditor" },
      { label: "工具箱", keywords: ["预设", "工作流", "toolbox", "workflow"], icon: "icon-generate-settings1", utility: "toolbox" },
    ],
  },
];

/** 本地已实现的能力白名单（按 operationId 索引），供远端目录两阶段校验与水合使用。 */
export interface LocalFeatureOperationBinding {
  readonly operationId: string;
  readonly group: string;
  readonly label: string;
  readonly icon: LibTVMediaIconName;
  readonly recentLabels?: readonly string[];
  readonly action?: CanvasFeatureAction;
  readonly utility?: CanvasFeatureUtility;
}

const LOCAL_OPERATION_ENTRIES: readonly LocalFeatureOperationBinding[] = [
  { operationId: "video.enhance", group: "视频编辑", label: "高清", icon: "hd", action: { kind: "video-hd" } },
  { operationId: "video.subtitleErase.smart", group: "视频编辑", label: "智能去字幕", icon: "feature-glyph-subtitle", action: { kind: "video-subtitle-erase", mode: "smart" } },
  { operationId: "video.subtitleErase.region", group: "视频编辑", label: "框选去字幕", icon: "icon-remove-caption", action: { kind: "video-subtitle-erase", mode: "region" } },
  { operationId: "video.segmentRemake", group: "视频编辑", label: "片段重拍", icon: "segment-remake", action: { kind: "video-retake" } },
  { operationId: "video.separateAv", group: "视频编辑", label: "分离音视频", icon: "icon-video-voice", action: { kind: "video-separation", mode: "av" } },
  { operationId: "video.vocalSplit.vocals", group: "视频编辑", label: "人声提取", icon: "feature-glyph-vocals", action: { kind: "video-separation", mode: "vocals" } },
  { operationId: "video.vocalSplit.background", group: "视频编辑", label: "背景音提取", icon: "feature-glyph-background", action: { kind: "video-separation", mode: "background" } },
  { operationId: "video.shotBreakdown", group: "视频编辑", label: "逐帧拉片", icon: "smart-breakdown", action: { kind: "shot-breakdown" } },
  { operationId: "video.capture.currentFrame", group: "视频编辑", label: "截取当前帧", icon: "icon-group-storyboard", action: { kind: "frame", mode: "current" } },
  { operationId: "video.capture.firstFrame", group: "视频编辑", label: "截取首帧", icon: "icon-group-storyboard", action: { kind: "frame", mode: "first" } },
  { operationId: "video.capture.lastFrame", group: "视频编辑", label: "截取尾帧", icon: "icon-group-storyboard", action: { kind: "frame", mode: "last" } },
  { operationId: "video.videoSwitch", group: "视频编辑", label: "元素替换", icon: "remix", action: VIDEO_ELEMENT_REPLACE_ACTION },
  { operationId: "video.depthMapRef", group: "视频编辑", label: "深度动作捕捉", icon: "feature-glyph-scan-man", action: { kind: "video-depth" } },
  { operationId: "video.opening", group: "视频编辑", label: "创意片头", icon: "icon-storyboard-gen", action: { kind: "video-opening" } },
  { operationId: "video.crop", group: "视频编辑", label: "画面裁切", icon: "cut", action: { kind: "video-crop" } },
  { operationId: "video.continuation", group: "视频编辑", label: "智能续写", icon: "icon-video-gen", action: { kind: "video-continuation" } },
  { operationId: "video.pictureEdit.subjectRemove", group: "视频编辑", label: "主体消除", icon: "feature-glyph-remove", action: { kind: "video-subject", mode: "subjectRemove" } },
  { operationId: "video.pictureEdit.subjectModify", group: "视频编辑", label: "主体修改", icon: "feature-glyph-pencil-ai", action: { kind: "video-subject", mode: "subjectModify" } },
  { operationId: "video.pictureEdit.subjectReplace", group: "视频编辑", label: "主体替换", icon: "feature-glyph-replace", action: { kind: "video-subject", mode: "subjectReplace" } },
  { operationId: "video.clip", group: "视频编辑", label: "片段截取", icon: "icon-scissors", action: { kind: "video-segment-trim" } },
  { operationId: "video.matting", group: "视频编辑", label: "智能抠像", icon: "feature-glyph-matting", action: { kind: "video-matting" } },
  { operationId: "video.promptReverse", group: "视频编辑", label: "提示词反推", icon: "nt-page-text-gen", recentLabels: ["视频反推", VIDEO_PROMPT_REVERSE_TITLE], action: VIDEO_PROMPT_REVERSE_ACTION },
  { operationId: "video.smartSubtitle", group: "视频编辑", label: "智能字幕", icon: "smart-subtitle", action: { kind: "video-smart-subtitle" } },
  { operationId: "video.dubbing", group: "视频编辑", label: "多语种翻配", icon: "icon-earth", action: { kind: "video-dubbing" } },
  { operationId: "image-tool:upscale", group: "图片编辑", label: "高清", icon: "hd", action: { kind: "image-hd" } },
  { operationId: "image-tool:editElements", group: "图片编辑", label: "元素编辑", icon: "feature-glyph-elements", action: { kind: "image-local", mode: "elements" } },
  { operationId: "image-tool:angle", group: "图片编辑", label: "多角度", icon: "rotate-3d", action: { kind: "image-camera" } },
  { operationId: "image-grid-split:4", group: "图片编辑", label: "4宫格 (2×2)", icon: "grid-split", action: { kind: "image-local", mode: "grid", columns: 2 } },
  { operationId: "image-grid-split:9", group: "图片编辑", label: "9宫格 (3×3)", icon: "grid-split", action: { kind: "image-local", mode: "grid", columns: 3 } },
  { operationId: "image-grid-split:16", group: "图片编辑", label: "16宫格 (4×4)", icon: "grid-split", action: { kind: "image-local", mode: "grid", columns: 4 } },
  { operationId: "image-grid-split:25", group: "图片编辑", label: "25宫格 (5×5)", icon: "grid-split", action: { kind: "image-local", mode: "grid", columns: 5 } },
  { operationId: "image-grid-split:custom", group: "图片编辑", label: "自定义", icon: "grid-split", action: { kind: "image-local", mode: "grid", columns: 3, rows: 2, custom: true } },
  { operationId: "image-tool:layerSeparation", group: "图片编辑", label: "图层分离", icon: "icon-element", action: { kind: "atlas-tool", mode: "image_layers" } },
  { operationId: "nine-grid:720_panoramic", group: "图片编辑", label: "720度全景图", icon: "toolbar-q4-panorama", action: { kind: "image-preset", scene: "720_panoramic" } },
  { operationId: "image-portrait:adjust", group: "图片编辑", label: "人像调节", icon: "feature-glyph-face", action: { kind: "image-preset", scene: "portrait_texture_adjustment" } },
  { operationId: "image-portrait:mood", group: "图片编辑", label: "情绪调节", icon: "feature-glyph-face", action: { kind: "image-emotion" } },
  { operationId: "image-tool:rotateOrMirror", group: "图片编辑", label: "旋转", icon: "rotate", action: { kind: "image", mode: "rotate" } },
  { operationId: "image-tool:annotate", group: "图片编辑", label: "标注", icon: "annotate", action: { kind: "image-local", mode: "annotate" } },
  { operationId: "image-tool:outpaint", group: "图片编辑", label: "扩图", icon: "expand", action: { kind: "image", mode: "outpaint" } },
  { operationId: "nine-grid:multi_camera_grid_9", group: "图片编辑", label: "多机位九宫格", icon: "grid-3x3", action: { kind: "image-preset", scene: "multi_camera_grid_9" } },
  { operationId: "nine-grid:character_turnaround_3view", group: "图片编辑", label: "角色三视图", icon: "grid-3x3", action: { kind: "image-preset", scene: "character_turnaround_3view" } },
  { operationId: "nine-grid:character_setting_sheet", group: "图片编辑", label: "角色设定图", icon: "grid-3x3", action: { kind: "image-preset", scene: "character_setting_sheet" } },
  { operationId: "nine-grid:character_face_turnaround_3view", group: "图片编辑", label: "角色脸部三视图", icon: "grid-3x3", action: { kind: "image-preset", scene: "character_face_turnaround_3view" } },
  { operationId: "nine-grid:story_beat_grid_4", group: "图片编辑", label: "剧情推演四宫格", icon: "grid-3x3", action: { kind: "image-preset", scene: "story_beat_grid_4" } },
  { operationId: "nine-grid:scene_setting_sheet", group: "图片编辑", label: "场景设定图", icon: "grid-3x3", action: { kind: "image-preset", scene: "scene_setting_sheet" } },
  { operationId: "nine-grid:product_setting_sheet", group: "图片编辑", label: "产品设定图", icon: "grid-3x3", action: { kind: "image-preset", scene: "product_setting_sheet" } },
  { operationId: "nine-grid:cinematic_lighting_correction", group: "图片编辑", label: "电影级光影校正", icon: "grid-3x3", action: { kind: "image-preset", scene: "cinematic_lighting_correction" } },
  { operationId: "nine-grid:continuous_storyboard_grid_25", group: "图片编辑", label: "25宫格连贯分镜", icon: "grid-3x3", action: { kind: "image-preset", scene: "continuous_storyboard_grid_25" } },
  { operationId: "nine-grid:frame_prediction_plus_3s", group: "图片编辑", label: "画面推演-3秒后", icon: "grid-3x3", action: { kind: "image-preset", scene: "frame_prediction_plus_3s" } },
  { operationId: "nine-grid:frame_prediction_minus_5s", group: "图片编辑", label: "画面推演-5秒前", icon: "grid-3x3", action: { kind: "image-preset", scene: "frame_prediction_minus_5s" } },
  { operationId: "image-tool:light", group: "图片编辑", label: "打光", icon: "feature-glyph-light", action: { kind: "image-relight" } },
  { operationId: "image-tool:removeBg", group: "图片编辑", label: "抠图", icon: "feature-glyph-matting", action: { kind: "atlas-tool", mode: "image_background" } },
  { operationId: "image-tool:erase", group: "图片编辑", label: "擦除", icon: "feature-glyph-remove", action: { kind: "image-local", mode: "erase" } },
  { operationId: "image-tool:repaint", group: "图片编辑", label: "重绘", icon: "feature-glyph-pencil-ai", action: { kind: "image", mode: "repaint" } },
  { operationId: "image-tool:crop", group: "图片编辑", label: "裁剪", icon: "cut", action: { kind: "image", mode: "crop" } },
  { operationId: "image-tool:promptReverse", group: "图片编辑", label: "提示词反推", icon: "nt-page-text-gen", recentLabels: ["图片反推", IMAGE_PROMPT_REVERSE_TITLE], action: { kind: "reverse-prompt", media: "image" } },
  { operationId: "audio_trim", group: "音频编辑", label: "截取", icon: "icon-scissors", recentLabels: ["裁剪"], action: { kind: "audio", mode: "trim" } },
  { operationId: "audio_custom_split", group: "音频编辑", label: "自定义切分", icon: "audio-custom-split", action: { kind: "audio", mode: "custom" } },
  { operationId: "audio_smart_split", group: "音频编辑", label: "智能切分", icon: "ai-clipper", action: { kind: "audio", mode: "smart" } },
  { operationId: "audio_speed", group: "音频编辑", label: "变速", icon: "clip-speed-gauge", action: { kind: "audio", mode: "speed" } },
  { operationId: "utility.characterStudio", group: "小工具", label: "角色造型室", icon: "character-design", utility: "characterStudio" },
  { operationId: "utility.director", group: "小工具", label: "导演台", icon: "nt-director-studio", utility: "director" },
  { operationId: "utility.studio3d", group: "小工具", label: "3D-BOX", icon: "studio-3d", utility: "studio3d" },
  { operationId: "utility.scriptPreset", group: "小工具", label: "剧本设定器", icon: "icon-script", utility: "scriptPreset" },
  { operationId: "utility.clipEditor", group: "小工具", label: "剪辑器", icon: "icon-scissors", utility: "clipEditor" },
  { operationId: "utility.toolbox", group: "小工具", label: "工具箱", icon: "icon-generate-settings1", utility: "toolbox" },
];

export const LOCAL_FEATURE_OPERATIONS: ReadonlyMap<string, LocalFeatureOperationBinding> = new Map(
  LOCAL_OPERATION_ENTRIES.map(entry => [entry.operationId, entry]),
);

export const LOCAL_FEATURE_ICONS: ReadonlySet<string> = new Set(
  Object.keys(CANVAS_FEATURE_ICON_FIT),
);
