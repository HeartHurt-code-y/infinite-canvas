import { CREATE_ASPECT_RATIOS, resolveRatioPixels } from "./createModel";
import atlasSizes from "../../../shared/atlas-seedream55-sizes.json";

export const SEEDREAM_55_MODEL_NAME = "Seedream 5.5";
export const SEEDREAM_55_REFERENCE_LIMIT = 10;

export function isCreateSeedream55(modelId: string | undefined): boolean {
  return /seedream[-_ ]v?5[._-]5(?:$|[-_ /])/i.test(modelId ?? "")
    && !modelId?.endsWith("/layer-decomposition");
}

export function isAtlasSeedream55(modelId: string | undefined): boolean {
  return modelId === "bytedance/seedream-v5.5/text-to-image" || modelId === "bytedance/seedream-v5.5/edit";
}

export interface Seedream55Settings {
  readonly ratio: string;
  readonly tier: "1.5K" | "2K";
  readonly custom: boolean;
  readonly width: string;
  readonly height: string;
  readonly locked: boolean;
  readonly count: number;
  readonly background: "auto" | "opaque" | "transparent";
}

export const SEEDREAM_55_DEFAULTS: Seedream55Settings = {
  ratio: "auto", tier: "1.5K", custom: false, width: "", height: "",
  locked: true, count: 4, background: "auto",
};

export function seedream55Pixels(settings: Seedream55Settings, atlas = false): readonly [number, number] {
  if (atlas) {
    const sizes: Readonly<Record<string, string>> = atlasSizes[settings.tier];
    const [width = 1536, height = 1536] = (sizes[settings.ratio] ?? sizes["1:1"] ?? "").split("*").map(Number);
    return [width, height];
  }
  return resolveRatioPixels(settings.ratio === "auto" ? "1:1" : settings.ratio, settings.tier)
    ?? [1536, 1536];
}

export function seedream55Size(settings: Seedream55Settings, atlas = false): string {
  if (!atlas && settings.ratio === "auto") return settings.tier;
  const [w, h] = settings.custom
    ? [Number(settings.width), Number(settings.height)]
    : seedream55Pixels(settings, atlas);
  return `${w}${atlas ? "*" : "x"}${h}`;
}

export function seedream55SizeError(settings: Seedream55Settings, atlas = false): string | null {
  if (settings.ratio === "auto" || !settings.custom) return null;
  const w = Number(settings.width);
  const h = Number(settings.height);
  if (!Number.isSafeInteger(w) || !Number.isSafeInteger(h) || w <= 0 || h <= 0)
    return "请输入有效的整数宽度和高度。";
  if (w * h < 921600 || w * h > 4624220 || w / h < 1 / 16 || w / h > 16)
    return "总像素须在 921,600～4,624,220 之间，宽高比须在 1:16～16:1 之间。";
  if (atlas && !Object.values(atlasSizes).some(tier => Object.values(tier).includes(`${w}*${h}`)))
    return "Atlas Cloud 仅接受预设尺寸，请选择画面比例和分辨率。";
  return null;
}

export function seedream55SettingsFromHistory(size: unknown, background: unknown, atlas = false): Seedream55Settings {
  const settings: Seedream55Settings = {
    ...SEEDREAM_55_DEFAULTS, count: 1,
    tier: size === "2K" ? "2K" : "1.5K",
    background: background === "transparent" || background === "opaque" ? background : "auto",
  };
  const match = typeof size === "string" ? /^(\d+)[x*](\d+)$/.exec(size) : null;
  if (!match?.[1] || !match[2]) return settings;
  const [width, height] = [Number(match[1]), Number(match[2])];
  const ratios = CREATE_ASPECT_RATIOS.filter(item => item.id !== "auto");
  for (const tier of ["1.5K", "2K"] as const) {
    for (const { id } of ratios) {
      const pixels = seedream55Pixels({ ...settings, ratio: id, tier }, atlas);
      if (pixels?.[0] === width && pixels[1] === height) return { ...settings, ratio: id, tier };
    }
  }
  const ratio = ratios.reduce((best, { id }) => {
    const distance = (key: string) => {
      const [w = 1, h = 1] = key.split(":").map(Number);
      return Math.abs(Math.log((w / h) / (width / height)));
    };
    return distance(id) < distance(best) ? id : best;
  }, "1:1");
  return { ...settings, ratio, width: match[1], height: match[2], custom: true, locked: false };
}
