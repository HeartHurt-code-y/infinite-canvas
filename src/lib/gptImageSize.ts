export function hasFlexibleGptImageSize(operation: unknown): boolean {
  const schema = operation as { parameters?: { size?: { format?: string } } } | undefined;
  return schema?.parameters?.size?.format === "gpt_image_size";
}

export function gptImageSizeInputIssue(size: string): string | null {
  return size === "auto" || pixelDimensions(size) ? null : "请输入完整的图片宽度和高度（正整数）。";
}

export function gptImageSizeRatio(size: string): string | null {
  const dimensions = pixelDimensions(size);
  if (!dimensions) return null;
  const [width, height] = dimensions;
  let divisor = width;
  let remainder = height;
  while (remainder) {
    [divisor, remainder] = [remainder, divisor % remainder];
  }
  return `${width / divisor}:${height / divisor}`;
}

function pixelDimensions(size: string): readonly [number, number] | null {
  const match = /^(\d+)x(\d+)$/.exec(size);
  if (!match) return null;
  const width = Number(match[1]);
  const height = Number(match[2]);
  return Number.isSafeInteger(width) && Number.isSafeInteger(height) && width > 0 && height > 0
    ? [width, height]
    : null;
}
