const storageKey = "canvas.creation-square.palettes.v1";
const hexColor = /^#[\da-f]{6}$/i;

export interface SquarePalette {
  readonly id: string;
  readonly name: string;
  readonly colors: readonly string[];
  readonly cover?: string | undefined;
}

export function newSquarePalette(): SquarePalette {
  return { id: crypto.randomUUID(), name: "", colors: ["#c5ff47", "#ed47ff", "#8247ff", "#47fcff", "#47b9ff"] };
}

export function readSquarePalettes(): SquarePalette[] {
  const parsed: unknown = JSON.parse(localStorage.getItem(storageKey) ?? "[]");
  if (!Array.isArray(parsed)) return [];
  return parsed.filter((value): value is SquarePalette => value != null && typeof value === "object" &&
    typeof value.id === "string" && typeof value.name === "string" &&
    Array.isArray(value.colors) && value.colors.length > 0 && value.colors.length <= 12 &&
    value.colors.every((color: unknown) => typeof color === "string" && hexColor.test(color)) &&
    (value.cover === undefined || (typeof value.cover === "string" && value.cover.startsWith("data:image/webp;base64,") && value.cover.length <= 160000)));
}

export function updateSquarePalettes(update: (items: SquarePalette[]) => SquarePalette[]) {
  const next = update(readSquarePalettes());
  localStorage.setItem(storageKey, JSON.stringify(next));
  return next;
}

export type SquareColorRule = "custom" | "analogous" | "complementary" | "triad";

function rgbHex(r: number, g: number, b: number) {
  return "#" + [r, g, b].map(channel => Math.round(channel).toString(16).padStart(2, "0")).join("");
}

export function paletteHarmony(base: string, count: number, rule: Exclude<SquareColorRule, "custom">) {
  const [r, g, b] = [1, 3, 5].map(offset => parseInt(base.slice(offset, offset + 2), 16) / 255) as [number, number, number];
  const minimum = Math.min(r, g, b);
  const maximum = Math.max(r, g, b);
  const delta = maximum - minimum;
  const hue = delta === 0 ? 0 : maximum === r ? (g - b) / delta
    : maximum === g ? (b - r) / delta + 2 : (r - g) / delta + 4;
  const offsets = rule === "analogous" ? [0, -0.45, 0.45, -0.9, 0.9] : rule === "complementary" ? [0, 3] : [0, 2, 4];
  return Array.from({ length: count }, (_, index) => {
    if (index === 0) return base;
    const h = (hue + (offsets[index % offsets.length] ?? 0) + 6) % 6;
    const sub = delta * (1 - Math.abs((h % 2) - 1));
    const buckets = [[delta, sub, 0], [sub, delta, 0], [0, delta, sub], [0, sub, delta], [sub, 0, delta], [delta, 0, sub]];
    const rgb = buckets[Math.floor(h)] ?? [0, 0, 0];
    const tone = Math.floor(index / offsets.length) * 0.08;
    const channel = (value: number) => Math.min(255, (value + minimum + tone) * 255);
    return rgbHex(channel(rgb[0] ?? 0), channel(rgb[1] ?? 0), channel(rgb[2] ?? 0));
  });
}

export async function squarePaletteFromImage(file: File) {
  const bitmap = await createImageBitmap(file);
  try {
    const canvas = document.createElement("canvas");
    const scale = Math.min(1, 320 / Math.max(bitmap.width, bitmap.height));
    canvas.width = Math.max(1, Math.round(bitmap.width * scale));
    canvas.height = Math.max(1, Math.round(bitmap.height * scale));
    const context = canvas.getContext("2d", { willReadFrequently: true });
    if (!context) throw new Error("无法读取图片颜色");
    context.drawImage(bitmap, 0, 0, canvas.width, canvas.height);
    const pixels = context.getImageData(0, 0, canvas.width, canvas.height).data;
    const bins = new Map<number, [number, number, number, number]>();
    for (let offset = 0; offset < pixels.length; offset += 4) {
      const r = pixels[offset] ?? 0;
      const g = pixels[offset + 1] ?? 0;
      const b = pixels[offset + 2] ?? 0;
      if ((pixels[offset + 3] ?? 0) < 128) continue;
      const bin = (r >> 5) * 64 + (g >> 5) * 8 + (b >> 5);
      const row = bins.get(bin) ?? [0, 0, 0, 0];
      row[0] += r;
      row[1] += g;
      row[2] += b;
      row[3] += 1;
      bins.set(bin, row);
    }
    const colors = [...bins.values()].sort((a, b) => b[3] - a[3]).slice(0, 5)
      .map(([r, g, b, count]) => rgbHex(r / count, g / count, b / count));
    if (!colors.length) throw new Error("图片没有可用的颜色");
    const cover = canvas.toDataURL("image/webp", 0.82);
    return { colors, cover: cover.startsWith("data:image/webp;base64,") && cover.length <= 160000 ? cover : undefined };
  } finally {
    bitmap.close();
  }
}
