import * as v from "valibot";
import { invokeDesktop } from "./ipc";
import { resolveProjectExportTargetPath } from "./projectExportSettings";
import { toast } from "./toast";

export type ImageExportFormat = "original" | "png" | "jpg" | "gif";
export type VideoExportFormat = "original" | "gif";
export type ExportMediaFormat = "original" | "png" | "jpg" | "gif";
export type ExportMediaKind = "image" | "video" | "audio" | "other";

export interface GifExportOptions {
  /** 输出帧率（1–30 fps），视频导出 GIF 默认 15。 */
  readonly fps?: number | undefined;
  /** 最大宽度（120–1920 px）；传 undefined 表示保持原宽（后端安全上限 1920）。 */
  readonly maxWidth?: number | undefined;
}

export interface MediaExportSelection {
  readonly format: ExportMediaFormat;
  readonly gifOptions?: GifExportOptions | undefined;
}

export interface VideoGifPreset {
  readonly id: string;
  readonly label: string;
  readonly detail: string;
  readonly options: GifExportOptions;
}

export const VIDEO_GIF_PRESETS: readonly VideoGifPreset[] = [
  {
    id: "standard",
    label: "导出 GIF · 标准",
    detail: "480px · 15fps",
    options: { maxWidth: 480, fps: 15 },
  },
  {
    id: "hd",
    label: "导出 GIF · 高清",
    detail: "720px · 15fps",
    options: { maxWidth: 720, fps: 15 },
  },
  {
    id: "sticker",
    label: "导出 GIF · 表情包小图",
    detail: "320px · 12fps",
    options: { maxWidth: 320, fps: 12 },
  },
] as const;

export const IMAGE_EXPORT_FORMATS: readonly {
  readonly format: Exclude<ImageExportFormat, "original">;
  readonly label: string;
  readonly extension: string;
}[] = [
  { format: "png", label: "下载 PNG", extension: "png" },
  { format: "jpg", label: "下载 JPG", extension: "jpg" },
  { format: "gif", label: "下载 GIF", extension: "gif" },
] as const;

export interface ExportMediaDialogOptions {
  readonly mediaKind?: ExportMediaKind | undefined;
  readonly format?: ExportMediaFormat | undefined;
  readonly gifOptions?: GifExportOptions | undefined;
  readonly title?: string | undefined;
  /** "source" 时以源文件目录为初始目录，"none" 时仅传默认文件名。 */
  readonly defaultDirMode?: "source" | "none" | undefined;
  /** 视频转 GIF 等耗时导出时自动显示加载中提示，默认 true。 */
  readonly showProgressToast?: boolean | undefined;
}

export interface ExportMediaArtifactResult {
  readonly targetPath: string;
  readonly format: string;
  readonly sizeBytes: number;
}

const exportMediaArtifactResultSchema = v.object({
  targetPath: v.string(),
  format: v.string(),
  sizeBytes: v.number(),
});

interface SaveDialogFilter {
  readonly name: string;
  readonly extensions: string[];
}

const IMAGE_EXTENSIONS = new Set([
  "png",
  "jpg",
  "jpeg",
  "gif",
  "webp",
  "bmp",
  "tif",
  "tiff",
  "avif",
  "ico",
]);

const VIDEO_EXTENSIONS = new Set([
  "mp4",
  "mov",
  "webm",
  "mkv",
  "avi",
  "m4v",
  "flv",
  "ts",
  "mpeg",
  "mpg",
]);

const AUDIO_EXTENSIONS = new Set(["mp3", "wav", "m4a", "aac", "ogg", "flac", "opus"]);

export function extractFileExtension(pathOrName: string): string {
  const leaf = pathOrName.split(/[\\/]/).at(-1) ?? pathOrName;
  const dot = leaf.lastIndexOf(".");
  if (dot <= 0 || dot === leaf.length - 1) return "";
  return leaf.slice(dot + 1).toLowerCase();
}

export function inferMediaKindFromPath(pathOrName: string): ExportMediaKind {
  const ext = extractFileExtension(pathOrName);
  if (IMAGE_EXTENSIONS.has(ext)) return "image";
  if (VIDEO_EXTENSIONS.has(ext)) return "video";
  if (AUDIO_EXTENSIONS.has(ext)) return "audio";
  return "other";
}

export function normalizeImageSourceFormat(pathOrName: string): ImageExportFormat {
  const ext = extractFileExtension(pathOrName);
  if (ext === "png") return "png";
  if (ext === "jpg" || ext === "jpeg") return "jpg";
  if (ext === "gif") return "gif";
  return "original";
}

export function replaceFileExtension(fileName: string, extension: string): string {
  const cleanExt = extension.replace(/^\.+/, "").trim();
  const trimmed = fileName.trim() || "产物";
  const dot = trimmed.lastIndexOf(".");
  const stem = dot > 0 ? trimmed.slice(0, dot) : trimmed;
  return cleanExt ? `${stem}.${cleanExt}` : trimmed;
}

function targetExtensionForRequest(
  sourcePath: string,
  mediaKind: ExportMediaKind,
  format: ExportMediaFormat | undefined,
): string {
  const sourceExt = extractFileExtension(sourcePath);
  if (format === "png") return "png";
  if (format === "jpg") return "jpg";
  if (format === "gif") return "gif";
  if (sourceExt) return sourceExt;
  if (mediaKind === "image") return "png";
  if (mediaKind === "video") return "mp4";
  return "";
}

export function buildSaveDialogFilters(
  sourcePath: string,
  mediaKind: ExportMediaKind,
  preferredFormat?: ExportMediaFormat,
): SaveDialogFilter[] {
  const sourceExt = extractFileExtension(sourcePath);

  if (mediaKind === "image") {
    const pngFilter: SaveDialogFilter = { name: "PNG 图片", extensions: ["png"] };
    const jpgFilter: SaveDialogFilter = { name: "JPEG 图片", extensions: ["jpg", "jpeg"] };
    const gifFilter: SaveDialogFilter = { name: "GIF 图片", extensions: ["gif"] };
    const standardOrder: SaveDialogFilter[] = [pngFilter, jpgFilter, gifFilter];

    const hasCustomSourceExt =
      Boolean(sourceExt) && !["png", "jpg", "jpeg", "gif"].includes(sourceExt);
    const originalFilter: SaveDialogFilter | null = hasCustomSourceExt
      ? { name: `${sourceExt.toUpperCase()} 原图`, extensions: [sourceExt] }
      : null;

    if (preferredFormat === "png") return originalFilter ? [pngFilter, jpgFilter, gifFilter, originalFilter] : [pngFilter, jpgFilter, gifFilter];
    if (preferredFormat === "jpg") return originalFilter ? [jpgFilter, pngFilter, gifFilter, originalFilter] : [jpgFilter, pngFilter, gifFilter];
    if (preferredFormat === "gif") return originalFilter ? [gifFilter, pngFilter, jpgFilter, originalFilter] : [gifFilter, pngFilter, jpgFilter];

    // 默认按源文件扩展名排首位，其余常用图片格式紧随其后。
    if (sourceExt === "jpg" || sourceExt === "jpeg") return [jpgFilter, pngFilter, gifFilter];
    if (sourceExt === "gif") return [gifFilter, pngFilter, jpgFilter];
    if (originalFilter) return [originalFilter, ...standardOrder];
    return standardOrder;
  }

  if (mediaKind === "video") {
    const videoExt = sourceExt || "mp4";
    const videoFilter: SaveDialogFilter = {
      name: `${videoExt.toUpperCase()} 视频`,
      extensions: [videoExt],
    };
    const gifFilter: SaveDialogFilter = { name: "GIF 动图", extensions: ["gif"] };
    return preferredFormat === "gif" ? [gifFilter, videoFilter] : [videoFilter, gifFilter];
  }

  if (mediaKind === "audio") {
    const audioExt = sourceExt || "mp3";
    return [{ name: `${audioExt.toUpperCase()} 音频`, extensions: [audioExt] }];
  }

  if (sourceExt) {
    return [{ name: `${sourceExt.toUpperCase()} 文件`, extensions: [sourceExt] }];
  }

  return [];
}

function resolveFinalFormat(
  targetPath: string,
  requestedFormat: ExportMediaFormat | undefined,
  mediaKind: ExportMediaKind,
): ExportMediaFormat {
  const targetExt = extractFileExtension(targetPath);
  if (mediaKind === "image") {
    if (targetExt === "png") return "png";
    if (targetExt === "jpg" || targetExt === "jpeg") return "jpg";
    if (targetExt === "gif") return "gif";
    if (targetExt) return "original";
    return requestedFormat ?? "original";
  }
  if (mediaKind === "video") {
    if (targetExt === "gif") return "gif";
    if (targetExt) return "original";
    return requestedFormat ?? "original";
  }
  return "original";
}

export function formatExportByteSize(bytes: number): string {
  if (!Number.isFinite(bytes) || bytes <= 0) return "";
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(2)} MB`;
}

export function exportSuccessToastMessage(
  result: ExportMediaArtifactResult,
  mediaKind: ExportMediaKind,
): string {
  const size = formatExportByteSize(result.sizeBytes);
  const suffix = size ? `（${size}）` : "";
  const fmt = result.format.toUpperCase();
  if (result.format === "gif") return `GIF 已保存${suffix}`;
  if (mediaKind === "image") return `图片已保存为 ${fmt}${suffix}`;
  if (mediaKind === "video") return `视频已保存${suffix}`;
  if (mediaKind === "audio") return `音频已保存${suffix}`;
  return `文件已保存${suffix}`;
}

export async function exportMediaArtifactWithDialog(
  sourcePath: string,
  suggestedFileName: string,
  options?: ExportMediaDialogOptions,
): Promise<ExportMediaArtifactResult | null> {
  const mediaKind = options?.mediaKind ?? inferMediaKindFromPath(sourcePath);
  const targetExt = targetExtensionForRequest(sourcePath, mediaKind, options?.format);
  const defaultFileName = targetExt
    ? replaceFileExtension(suggestedFileName, targetExt)
    : suggestedFileName;
  const filters = buildSaveDialogFilters(sourcePath, mediaKind, options?.format);

  const presetTarget = await resolveProjectExportTargetPath(defaultFileName);
  let targetPath: string | null;
  if (presetTarget.handled) {
    targetPath = presetTarget.targetPath;
  } else {
    const [{ save }, { dirname, join }] = await Promise.all([
      import("@tauri-apps/plugin-dialog"),
      import("@tauri-apps/api/path"),
    ]);

    const defaultPath =
      options?.defaultDirMode === "none"
        ? defaultFileName
        : await join(await dirname(sourcePath), defaultFileName);

    const title =
      options?.title ??
      (options?.format === "gif"
        ? "导出 GIF"
        : mediaKind === "image"
          ? "下载图片"
          : mediaKind === "video"
            ? "下载视频"
            : "导出产物");

    targetPath = await save({
      title,
      defaultPath,
      ...(filters.length > 0 ? { filters } : {}),
    });
  }
  if (!targetPath) return null;

  const finalFormat = resolveFinalFormat(targetPath, options?.format, mediaKind);
  const isVideoToGif = mediaKind === "video" && finalFormat === "gif";
  const shouldToastProgress = options?.showProgressToast !== false && isVideoToGif;
  const progressToastId = shouldToastProgress
    ? toast.loading("正在将视频转为 GIF，请稍候…")
    : undefined;

  const gifOptions =
    finalFormat === "gif" && options?.gifOptions !== undefined
      ? {
          ...(options.gifOptions.fps !== undefined ? { fps: options.gifOptions.fps } : {}),
          ...(options.gifOptions.maxWidth !== undefined
            ? { maxWidth: options.gifOptions.maxWidth }
            : {}),
        }
      : undefined;

  try {
    return await invokeDesktop("export_media_artifact", exportMediaArtifactResultSchema, {
      command: {
        sourcePath,
        targetPath,
        format: finalFormat,
        ...(gifOptions !== undefined ? { gifOptions } : {}),
      },
    });
  } finally {
    if (progressToastId !== undefined) toast.dismiss(progressToastId);
  }
}
