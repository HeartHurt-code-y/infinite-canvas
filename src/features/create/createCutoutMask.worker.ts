import { env, InferenceSession, Tensor } from "onnxruntime-web/wasm";
import { frontendAssetPaths } from "../../lib/frontendAssets";

const SIZE = 320;
const MEAN = [0.485, 0.456, 0.406] as const;
const STD = [0.229, 0.224, 0.225] as const;

const EDGE_DIRECTIONS = [[-1, 0], [1, 0], [0, -1], [0, 1], [-1, -1], [-1, 1], [1, -1], [1, 1]] as const;

function refineEdges(alpha: Uint8ClampedArray, rgba: Uint8ClampedArray, width: number, height: number) {
  const mask = new Uint8ClampedArray(width * height);
  for (let y = 0; y < height; y++) {
    const vertical = Math.max(0, Math.min(SIZE - 1, (y + .5) * SIZE / height - .5));
    const row = Math.floor(vertical);
    const nextRow = Math.min(SIZE - 1, row + 1);
    const fy = vertical - row;
    for (let x = 0; x < width; x++) {
      const horizontal = Math.max(0, Math.min(SIZE - 1, (x + .5) * SIZE / width - .5));
      const col = Math.floor(horizontal);
      const nextCol = Math.min(SIZE - 1, col + 1);
      const fx = horizontal - col;
      const top = alpha[row * SIZE + col]! * (1 - fx) + alpha[row * SIZE + nextCol]! * fx;
      const bottom = alpha[nextRow * SIZE + col]! * (1 - fx) + alpha[nextRow * SIZE + nextCol]! * fx;
      mask[y * width + x] = top * (1 - fy) + bottom * fy;
    }
  }
  const result = mask.slice();
  const radii = [2, 4, 7, 11, 16, 22].map(radius => Math.max(1, Math.round(radius * Math.max(width, height) / 1024)));
  for (let index = 0; index < mask.length; index++) {
    const prior = mask[index]!;
    if (prior <= 5 || prior >= 250) continue;
    const x = index % width, y = Math.floor(index / width), pixel = index * 4;
    let bgCost = Infinity, fgCost = Infinity, bgDistance = 0, fgDistance = 0;
    for (const radius of radii) {
      for (const [dx, dy] of EDGE_DIRECTIONS) {
        const px = x + dx * radius, py = y + dy * radius;
        if (px < 0 || px >= width || py < 0 || py >= height) continue;
        const neighbor = py * width + px;
        const seed = mask[neighbor]!;
        if (seed > 17 && seed < 238) continue;
        const offset = neighbor * 4;
        const distance = (rgba[pixel]! - rgba[offset]!) ** 2 + (rgba[pixel + 1]! - rgba[offset + 1]!) ** 2
          + (rgba[pixel + 2]! - rgba[offset + 2]!) ** 2;
        const cost = distance + 4 * radius ** 2;
        if (seed <= 17 && cost < bgCost) { bgCost = cost; bgDistance = distance; }
        if (seed >= 238 && cost < fgCost) { fgCost = cost; fgDistance = distance; }
      }
    }
    const total = bgDistance + fgDistance;
    if (Number.isFinite(bgCost + fgCost) && total >= 256) result[index] = (prior + 255 * bgDistance / total) / 2;
  }
  return result;
}

self.onmessage = async ({ data }: MessageEvent<{ rgba: ArrayBuffer; edgeRgba: ArrayBuffer; width: number; height: number }>) => {
  try {
    const pixels = new Uint8ClampedArray(data.rgba);
    const plane = SIZE * SIZE;
    let peak = 1;
    for (let pixel = 0; pixel < plane; pixel++) {
      const offset = pixel * 4;
      peak = Math.max(peak, pixels[offset]!, pixels[offset + 1]!, pixels[offset + 2]!);
    }
    const input = new Float32Array(3 * plane);
    for (const channel of [0, 1, 2] as const) {
      for (let pixel = 0; pixel < plane; pixel++)
        input[channel * plane + pixel] = (pixels[pixel * 4 + channel]! / peak - MEAN[channel]) / STD[channel];
    }
    env.wasm.numThreads = 1;
    const assets = new URL(frontendAssetPaths.cutout, self.location.href);
    env.wasm.wasmPaths = {
      mjs: new URL("ort-wasm-simd-threaded.mjs", assets).href,
      wasm: new URL("ort-wasm-simd-threaded.wasm", assets).href,
    };
    const model = await InferenceSession.create(new URL("u2netp.onnx", assets).href, { executionProviders: ["wasm"] });
    try {
      const outputName = model.outputNames[0]!;
      const outputs = await model.run({ [model.inputNames[0]!]: new Tensor("float32", input, [1, 3, SIZE, SIZE]) }, [outputName]);
      const foreground = outputs[outputName]?.data;
      if (!(foreground instanceof Float32Array) || foreground.length !== plane)
        throw new Error("自动选择主体返回了无法读取的蒙版。");
      let low = Infinity;
      let high = -Infinity;
      for (const probability of foreground) {
        low = Math.min(low, probability);
        high = Math.max(high, probability);
      }
      if (!Number.isFinite(high - low) || high - low < 0.01)
        throw new Error("未识别到清晰的主体，请用画笔或快速选择。");
      const alpha = new Uint8ClampedArray(plane);
      for (let pixel = 0; pixel < plane; pixel++)
        alpha[pixel] = 255 * ((foreground[pixel]! - low) / (high - low) - 0.05) / 0.9;
      const refined = refineEdges(alpha, new Uint8ClampedArray(data.edgeRgba), data.width, data.height);
      self.postMessage({ alpha: refined.buffer }, { transfer: [refined.buffer] });
    } finally {
      await model.release();
    }
  } catch (error) {
    self.postMessage({ error: error instanceof Error ? error.message : String(error) });
  }
};
