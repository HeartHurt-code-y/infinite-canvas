import { appDataDir, dirname, join } from "@tauri-apps/api/path";
import { exists, mkdir, readFile, remove, rename, writeFile } from "@tauri-apps/plugin-fs";
import { validToolSize, type ToolImageSize } from "./createToolDimensions";
import { captureMotionContactSheet } from "../workspace/canvasVideoFrames";
import { drawToolStroke, loadToolImage, type ToolStroke } from "./CreateToolPreview";
import type { PromptMultimodalInput } from "../../lib/backend";
import { invokeDesktop } from "../../lib/ipc";
import * as v from "valibot";
import type { CreateReference } from "./useCreateSession";

async function readBitmap(path: string) {
  return createImageBitmap(new Blob([new Uint8Array(await readFile(path))]));
}

async function saveCanvasPng(canvas: HTMLCanvasElement, finalPath: string) {
  const blob = await new Promise<Blob>((resolve, reject) => canvas.toBlob(encoded =>
    encoded ? resolve(encoded) : reject(new Error("图片编码失败。")), "image/png"));
  const staging = `${finalPath}.${crypto.randomUUID()}.tmp`;
  try {
    await writeFile(staging, new Uint8Array(await blob.arrayBuffer()));
    try { await rename(staging, finalPath); }
    catch (error) { if (!await exists(finalPath)) throw error; }
  } finally { await remove(staging).catch(() => undefined); }
  return finalPath;
}

export async function saveToolPanoramaSnapshot(canvas: HTMLCanvasElement): Promise<string> {
  const directory = await join(await appDataDir(), "create-tool-results", crypto.randomUUID());
  await mkdir(directory, { recursive: true });
  return saveCanvasPng(canvas, await join(directory, "全景截图.png"));
}

export async function freezeToolTemplate(asset: string, name: string, video = false): Promise<CreateReference> {
  if (asset.startsWith("https://")) {
    const path = await invokeDesktop("save_jimeng_template_reference", v.string(), { url: asset, video });
    return { kind: "local_file", path, name, mediaType: video ? "video" : "image" };
  }
  const file = asset.split("/").at(-1);
  if (!file || !/^[a-z0-9_.-]+\.(webp|mp4)$/.test(file)) throw new Error("模板资源不存在。");
  const response = await fetch(asset);
  if (!response.ok) throw new Error("无法读取模板素材。");
  const directory = await join(await appDataDir(), "create-tool-templates");
  await mkdir(directory, { recursive: true });
  const path = await join(directory, `${crypto.randomUUID()}-${file}`);
  await writeFile(path, new Uint8Array(await response.arrayBuffer()));
  return { kind: "local_file", path, name, mediaType: file.endsWith(".mp4") ? "video" : "image" };
}

export async function stageMotionContactSheet(src: string, taskId: string, range?: { start: number; end: number }) {
  const { sheet, ...motion } = await captureMotionContactSheet(src, AbortSignal.timeout(35_000), range);
  const directory = await join(await appDataDir(), "create-tool-analysis");
  await mkdir(directory, { recursive: true });
  const localPath = await join(directory, `${taskId}.jpg`);
  await writeFile(localPath, new Uint8Array(await sheet.arrayBuffer()));
  const reference: PromptMultimodalInput = { localPath, displayName: "按时间排列的视频九帧采样图", kind: "image", mimeType: "image/jpeg" };
  return { reference, ...motion };
}

export async function saveToolSelectedCutout(source: CreateReference, strokes: readonly ToolStroke[], id: string) {
  const bitmap = await loadToolImage(source);
  try {
    const canvas = document.createElement("canvas");
    canvas.width = bitmap.width;
    canvas.height = bitmap.height;
    const context = canvas.getContext("2d");
    if (!context) throw new Error("无法创建抠图结果。");
    for (const stroke of strokes) {
      if (stroke.alpha) context.clearRect(0, 0, canvas.width, canvas.height);
      context.globalCompositeOperation = stroke.erase ? "destination-out" : "source-over";
      drawToolStroke(context, stroke);
    }
    if (!context.getImageData(0, 0, canvas.width, canvas.height).data.some((value, index) => index % 4 === 3 && value > 0))
      throw new Error("选区是空的，请先选择要保留的主体。");
    context.globalCompositeOperation = "source-in";
    context.drawImage(bitmap, 0, 0);
    const directory = await join(await appDataDir(), "create-tool-results", id);
    await mkdir(directory, { recursive: true });
    return saveCanvasPng(canvas, await join(directory, "图片去背景.png"));
  } finally { bitmap.close(); }
}

export async function loadFlatBackgroundSelection(source: CreateReference): Promise<ToolStroke | undefined> {
  const bitmap = await loadToolImage(source);
  try {
    const canvas = document.createElement("canvas");
    const scale = Math.min(1, 2048 / Math.max(bitmap.width, bitmap.height));
    const width = canvas.width = Math.max(1, Math.round(bitmap.width * scale));
    const height = canvas.height = Math.max(1, Math.round(bitmap.height * scale));
    const context = canvas.getContext("2d", { willReadFrequently: true });
    if (!context) return;
    context.drawImage(bitmap, 0, 0, width, height);
    const image = context.getImageData(0, 0, width, height);
    const { data } = image;
    const cornerOffsets = [0, (width - 1) * 4, (height - 1) * width * 4, (height * width - 1) * 4];
    const [r, g, b] = [0, 1, 2].map(channel =>
      cornerOffsets.reduce((sum, offset) => sum + data[offset + channel]!, 0) / cornerOffsets.length);
    const delta = (offset: number) => Math.max(Math.abs(data[offset]! - r!), Math.abs(data[offset + 1]! - g!), Math.abs(data[offset + 2]! - b!));
    if (cornerOffsets.some(offset => data[offset + 3]! !== 255 || delta(offset) > 8)) return;
    const border = [...Array.from({ length: width }, (_, x) => [4 * x, 4 * ((height - 1) * width + x)]).flat(),
      ...Array.from({ length: height }, (_, y) => [4 * y * width, 4 * ((y + 1) * width - 1)]).flat()];
    const matchingBorder = border.filter(offset => data[offset + 3]! === 255 && delta(offset) <= 16).length;
    if (matchingBorder < border.length * .82) return;
    let background = 0;
    let subject = 0;
    let uncertain = 0;
    for (let offset = 0; offset < data.length; offset += 4) {
      const distance = delta(offset);
      if (distance <= 9) background++;
      else if (distance >= 30) subject++;
      else uncertain++;
    }
    const pixels = width * height;
    if (background < pixels * .45 || subject < pixels * .01 || uncertain > pixels * .025) return;
    for (let offset = 0; offset < data.length; offset += 4) {
      const opacity = Math.min(1, Math.max(0, (delta(offset) - 9) / 21));
      data[offset + 3] = Math.round(data[offset + 3]! * opacity);
      data[offset] = data[offset + 1] = data[offset + 2] = 255;
    }
    context.putImageData(image, 0, 0);
    return { points: [], brush: 0, erase: false, alpha: { canvas, preview: canvas.toDataURL("image/png") } };
  } finally { bitmap.close(); }
}

export async function saveToolImageSize(source: string, resultIndex: number, size: ToolImageSize) {
  // 已解析的超清结果可以覆盖完整 8K。自定义尺寸仍由入口检查自己的限制。
  if (!validToolSize(size, 8192 ** 2)) throw new Error("输出尺寸无效。");
  const { width, height } = size;
  const bitmap = await readBitmap(source);
  try {
    if (bitmap.width === width && bitmap.height === height) return source;
    const finalPath = await join(await dirname(source), `尺寸-${resultIndex + 1}-${width}x${height}.png`);
    if (await exists(finalPath)) return finalPath;
    const canvas = document.createElement("canvas");
    canvas.width = width; canvas.height = height;
    const context = canvas.getContext("2d");
    if (!context) throw new Error("无法创建输出尺寸。");
    const scale = Math.max(width / bitmap.width, height / bitmap.height);
    const dw = bitmap.width * scale, dh = bitmap.height * scale;
    context.imageSmoothingQuality = "high";
    context.drawImage(bitmap, (width - dw) / 2, (height - dh) / 2, dw, dh);
    return await saveCanvasPng(canvas, finalPath);
  } finally { bitmap.close(); }
}

export async function stageToolUpscaleInput(source: CreateReference, size: ToolImageSize, scale: number, id: string): Promise<CreateReference> {
  const bitmap = await loadToolImage(source);
  try {
    const width = Math.ceil(size.width / scale), height = Math.ceil(size.height / scale);
    if (bitmap.width >= width && bitmap.height >= height) return source;
    const canvas = document.createElement("canvas");
    canvas.width = width;
    canvas.height = height;
    const context = canvas.getContext("2d");
    if (!context) throw new Error("无法准备高清素材。");
    context.imageSmoothingQuality = "high";
    context.drawImage(bitmap, 0, 0, width, height);
    const folder = await join(await appDataDir(), "create-tool-analysis");
    await mkdir(folder, { recursive: true });
    const path = await saveCanvasPng(canvas, await join(folder, `${id}-upscale.png`));
    return { kind: "local_file", path, name: source.name, mediaType: "image" };
  } finally { bitmap.close(); }
}

/** Keep every frozen pixel outside the editable area, including the original center when expanding. */
export async function saveToolMaskedResult(source: string, id: string, index: number) {
  if (!/^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i.test(id)) throw new Error("任务标识无效。");
  const result = await join(await dirname(source), `选区编辑-${index + 1}.png`);
  if (await exists(result)) return result;
  const staging = await join(await appDataDir(), "canvas-region-inputs");
  const bitmaps: ImageBitmap[] = [];
  try {
    for (const path of [await join(staging, `${id}-image.png`), await join(staging, `${id}-mask.png`), source]) {
      bitmaps.push(await readBitmap(path));
    }
    const [original, mask, generated] = bitmaps as [ImageBitmap, ImageBitmap, ImageBitmap];
    const canvas = document.createElement("canvas"), keep = document.createElement("canvas");
    canvas.width = keep.width = original.width;
    canvas.height = keep.height = original.height;
    const output = canvas.getContext("2d"), unchanged = keep.getContext("2d");
    if (!output || !unchanged) throw new Error("无法合成选区编辑结果。");
    unchanged.drawImage(original, 0, 0);
    unchanged.globalCompositeOperation = "destination-in";
    unchanged.drawImage(mask, 0, 0);
    output.drawImage(generated, 0, 0, canvas.width, canvas.height);
    output.drawImage(keep, 0, 0);
    return await saveCanvasPng(canvas, result);
  } finally { for (const bitmap of bitmaps) bitmap.close(); }
}
