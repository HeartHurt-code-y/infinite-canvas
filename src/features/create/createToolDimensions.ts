export interface ToolImageSize {
  readonly width: number;
  readonly height: number;
}

export interface ToolOutpaintFrame {
  readonly multiplier: number;
  readonly ratio: string;
  readonly x: number;
  readonly y: number;
}

export const DEFAULT_OUTPAINT_FRAME: ToolOutpaintFrame = { multiplier: 1.5, ratio: "原比例", x: .5, y: .5 };

export function toolOutpaintGeometry(width: number, height: number, frame?: ToolOutpaintFrame) {
  if (!frame) return { width, height, x: 0, y: 0 };
  const [a, b] = frame.ratio.split(":").map(Number);
  const ratio = a && b ? a / b : width / height;
  const fullWidth = Math.max(width, height * ratio) * frame.multiplier;
  const fullHeight = fullWidth / ratio;
  return { width: fullWidth, height: fullHeight, x: (fullWidth - width) * frame.x, y: (fullHeight - height) * frame.y };
}

export const TOOL_IMAGE_SIZES = [
  { ratio: "1:1", width: 1200, height: 1200, use: "电商主图" },
  { ratio: "3:4", width: 1200, height: 1600, use: "电商竖图" },
  { ratio: "9:16", width: 1080, height: 1920, use: "竖屏视频封面" },
  { ratio: "16:9", width: 1920, height: 1080, use: "横屏视频封面" },
  { ratio: "4:3", width: 1600, height: 1200, use: "横屏海报" },
  { ratio: "21:9", width: 3024, height: 1296, use: "宽屏电影画幅" },
  { ratio: "2:3", width: 1200, height: 1800, use: "" },
  { ratio: "3:2", width: 1800, height: 1200, use: "" },
] as const;

export const toolSizeKey = ({ width, height }: ToolImageSize) => `${width} × ${height}`;
export const validToolSize = ({ width, height }: ToolImageSize, pixelLimit = 33_554_432) =>
  [width, height].every(value => Number.isInteger(value) && value >= 64 && value <= 8192) &&
  width * height <= pixelLimit;

export function translationOutputSize(width: number, height: number, resolution: "2k" | "4k"): ToolImageSize {
  let divisor = width;
  let rest = height;
  while (rest) [divisor, rest] = [rest, divisor % rest];
  const unitWidth = width / divisor;
  const unitHeight = height / divisor;
  const targetPixels = resolution === "4k" ? 7_500_000 : 3_145_728;
  const multiplier = Math.max(1, Math.round(Math.sqrt(targetPixels / (unitWidth * unitHeight))));
  const size = { width: unitWidth * multiplier, height: unitHeight * multiplier };
  if (validToolSize(size)) return size;
  const scale = Math.min(8192 / Math.max(width, height), Math.sqrt(targetPixels / (width * height)));
  return { width: Math.max(64, Math.round(width * scale)), height: Math.max(64, Math.round(height * scale)) };
}

export function upscaleOutputSize(width: number, height: number, resolution: string): ToolImageSize {
  const edge = resolution === "8k" ? 8192 : resolution === "4k" ? 4096 : 2048;
  const scale = edge / Math.max(width, height);
  return { width: Math.max(64, Math.round(width * scale)), height: Math.max(64, Math.round(height * scale)) };
}

export function nearestToolRatio({ width, height }: ToolImageSize, available: readonly string[]) {
  const ratio = width / height;
  return available.flatMap(value => {
    const [x, y] = value.split(":").map(Number);
    return x && y && x > 0 && y > 0 ? [{ value, distance: Math.abs(Math.log(x / y / ratio)) }] : [];
  }).sort((a, b) => a.distance - b.distance)[0]?.value;
}
