import { frontendAssetPaths } from "../../lib/frontendAssets";
import { loadToolImage, type ToolStroke } from "./CreateToolPreview";
import { loadFlatBackgroundSelection } from "./createToolFiles";
import type { CreateReference } from "./useCreateSession";

const SIZE = 320;
const EDGE_SIZE = 1536;

export async function createCutoutMask(source: CreateReference, signal: AbortSignal): Promise<ToolStroke> {
  const flat = await loadFlatBackgroundSelection(source);
  signal.throwIfAborted();
  if (flat) return flat;

  const canvas = document.createElement("canvas");
  canvas.width = canvas.height = SIZE;
  const context = canvas.getContext("2d", { willReadFrequently: true });
  if (!context) throw new Error("无法读取原图。");
  const guide = document.createElement("canvas");
  const guideContext = guide.getContext("2d", { willReadFrequently: true });
  if (!guideContext) throw new Error("无法读取抠图边缘。");
  const bitmap = await loadToolImage(source);
  try {
    const scale = Math.min(1, EDGE_SIZE / Math.max(bitmap.width, bitmap.height));
    guide.width = Math.max(1, Math.round(bitmap.width * scale));
    guide.height = Math.max(1, Math.round(bitmap.height * scale));
    context.drawImage(bitmap, 0, 0, SIZE, SIZE);
    guideContext.drawImage(bitmap, 0, 0, guide.width, guide.height);
  } finally { bitmap.close(); }
  signal.throwIfAborted();

  const rgba = context.getImageData(0, 0, SIZE, SIZE).data.buffer as ArrayBuffer;
  const edgeRgba = guideContext.getImageData(0, 0, guide.width, guide.height).data.buffer as ArrayBuffer;
  const worker = new Worker(`${frontendAssetPaths.cutout}createCutoutMask.worker.js`, { type: "module" });
  const deadline = AbortSignal.any([signal, AbortSignal.timeout(45_000)]);
  let abort: (() => void) | undefined;
  const mask = await new Promise<ArrayBuffer>((resolve, reject) => {
    abort = () => reject(deadline.reason);
    deadline.addEventListener("abort", abort, { once: true });
    worker.onmessage = ({ data }: MessageEvent<{ alpha?: ArrayBuffer; error?: string }>) => {
      if (data.alpha) resolve(data.alpha);
      else reject(new Error(data.error ?? "无法读取自动选择的蒙版。"));
    };
    worker.onerror = event => reject(new Error(event.message || "无法启动自动选择主体。"));
    worker.postMessage({ rgba, edgeRgba, width: guide.width, height: guide.height }, [rgba, edgeRgba]);
  }).finally(() => {
    if (abort) deadline.removeEventListener("abort", abort);
    worker.terminate();
  });

  const alpha = new Uint8ClampedArray(mask);
  const pixels = guideContext.createImageData(guide.width, guide.height);
  pixels.data.fill(255);
  for (let pixel = 0; pixel < alpha.length; pixel++) pixels.data[pixel * 4 + 3] = alpha[pixel]!;
  guideContext.putImageData(pixels, 0, 0);
  return { points: [], brush: 0, erase: false, alpha: { canvas: guide, preview: guide.toDataURL("image/png") } };
}
