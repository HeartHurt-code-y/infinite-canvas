import type { ExplicitMediaInput } from "./backend";

const COMPASS = [
  ["front", "前方"], ["front-right", "前方偏右"], ["right", "右侧"], ["back-right", "后方偏右"],
  ["back", "后方"], ["back-left", "后方偏左"], ["left", "左侧"], ["front-left", "前方偏左"],
] as const;
type Compass = (typeof COMPASS)[number][0];
type Elevation = "" | "high-" | "low-";
export type LightDirection = `${Elevation}${Compass}` | "top" | "bottom";
export type RimLightDirection = `${Elevation}${"back-left" | "back" | "back-right"}`;

export const RELIGHT_DIRECTIONS = (["", "high-", "low-"] as const).flatMap(elevation =>
  COMPASS.map(([direction]) => `${elevation}${direction}` as LightDirection),
).concat("top", "bottom");

export const RELIGHT_DIRECTION_BUTTONS = ["left", "top", "right", "front", "bottom", "back"] as const;
export const RIM_LIGHT_DIRECTIONS = RELIGHT_DIRECTIONS.filter((value): value is RimLightDirection =>
  /^(?:high-|low-)?back(?:-left|-right)?$/.test(value));
export const RELIGHT_BRIGHTNESSES = [10, 25, 50, 75, 100] as const;
export const CREATE_RELIGHT_BRIGHTNESSES = [10, 20, 30, 40, 50, 60, 70, 80, 90, 100] as const;
export type RelightBrightness = (typeof RELIGHT_BRIGHTNESSES | typeof CREATE_RELIGHT_BRIGHTNESSES)[number];
export type RelightDiffusion = "hard" | "soft";
export interface RelightAngles { readonly azimuth: number; readonly elevation: number }
export const DEFAULT_RELIGHT_SETTINGS: RelightSettings = { version: 1, prompt: "" };

export interface RelightSettings {
  readonly version: 1;
  readonly direction?: LightDirection | undefined;
  readonly angles?: RelightAngles | undefined;
  readonly brightness?: RelightBrightness | undefined;
  readonly color?: string | undefined;
  readonly diffusion?: RelightDiffusion | undefined;
  readonly rimDirection?: RimLightDirection | undefined;
  readonly prompt: string;
}

export interface RelightReference {
  readonly assetId: string;
  readonly name: string;
}

export interface ImageRelightIntent {
  readonly settings: RelightSettings;
  readonly reference?: RelightReference | undefined;
  readonly sourceAspectRatio?: number | undefined;
}

export interface ImageRelightDraft extends ImageRelightIntent {
  readonly sourceIdentity: string;
  readonly smartMode: boolean;
}

export const RELIGHT_PRESETS: readonly {
  readonly name: string;
  readonly settings: Omit<Partial<RelightSettings>, "version">;
  readonly sunsetReference?: true;
}[] = [
  { name: "过曝胶片", settings: { brightness: 100, prompt: "柯达胶片质感" } },
  { name: "蓝色逆光", settings: { direction: "low-back", color: "#2d34fa" } },
  { name: "伦勃朗光", settings: { direction: "high-front-left" } },
  { name: "赛博朋克", settings: { prompt: "让画面拥有《银翼杀手2045》同款打光，极简背景" } },
  { name: "落日迷幻", settings: {}, sunsetReference: true },
  { name: "神秘暗调", settings: { brightness: 10, prompt: "百叶窗打光，神秘优雅" } },
  { name: "黄金时刻", settings: { prompt: '让画面光影变成"黄金时刻"' } },
  { name: "诺兰冷灰", settings: { prompt: "让画面质感变成诺兰同款冷灰色调" } },
];

export function lightDirectionLabel(direction: LightDirection): string {
  if (direction === "top") return "顶部";
  if (direction === "bottom") return "底部";
  const prefix = direction.startsWith("high-") ? "高位" : direction.startsWith("low-") ? "低位" : "";
  const label = COMPASS.find(([key]) => key === direction.replace(/^(high|low)-/, ""))?.[1] ?? "前方";
  return prefix + label;
}

export function lightDirectionAngles(direction: LightDirection) {
  if (direction === "top" || direction === "bottom") return { azimuth: 0, elevation: direction === "top" ? 90 : -90 };
  const azimuth = COMPASS.findIndex(([key]) => key === direction.replace(/^(high|low)-/, "")) * 45;
  const elevation = direction.startsWith("high-") ? 35 : direction.startsWith("low-") ? -35 : 0;
  return { azimuth, elevation };
}

export function nearestRelightBrightness(value: number): (typeof RELIGHT_BRIGHTNESSES)[number] {
  return RELIGHT_BRIGHTNESSES.reduce((nearest, step) =>
    Math.abs(value - step) < Math.abs(value - nearest) ? step : nearest);
}

export function readRelightSettings(value: unknown): RelightSettings {
  if (!value || typeof value !== "object" || !("version" in value) || value.version !== 1) return DEFAULT_RELIGHT_SETTINGS;
  const { direction, angles, brightness, color, diffusion, rimDirection, prompt } = value as Partial<RelightSettings>;
  return {
    version: 1,
    direction: direction && RELIGHT_DIRECTIONS.includes(direction) ? direction : undefined,
    angles: angles && Number.isInteger(angles.azimuth) && angles.azimuth >= 0 && angles.azimuth < 360
      && Number.isInteger(angles.elevation) && Math.abs(angles.elevation) <= 90 ? angles : undefined,
    brightness: brightness === 25 || brightness === 75 || CREATE_RELIGHT_BRIGHTNESSES.some(step => step === brightness)
      ? brightness : undefined,
    color: typeof color === "string" && /^#[0-9a-f]{6}$/i.test(color) ? color.toLowerCase() : undefined,
    diffusion: diffusion === "hard" || diffusion === "soft" ? diffusion : undefined,
    rimDirection: rimDirection && RIM_LIGHT_DIRECTIONS.includes(rimDirection) && !isRearLight(direction) ? rimDirection : undefined,
    prompt: typeof prompt === "string" ? prompt : "",
  };
}

export function isRearLight(direction: LightDirection | undefined): boolean {
  return !!direction && RIM_LIGHT_DIRECTIONS.some(value => value === direction);
}

export function hasRelightChanges({ settings, reference }: ImageRelightIntent): boolean {
  return !!(settings.direction || settings.angles || settings.brightness || settings.color || settings.diffusion || settings.rimDirection || settings.prompt.trim() || reference);
}

export function relightReferenceInput(reference: RelightReference): ExplicitMediaInput {
  return {
    target: { kind: "local_base64_asset", assetId: reference.assetId, mediaType: "image" },
    role: "reference",
    displayNameSnapshot: reference.name,
  };
}

export function imageRelightFromHistory(request: unknown): ImageRelightIntent | undefined {
  if (!request || typeof request !== "object" || !("relightSnapshot" in request)) return;
  const snapshot = request.relightSnapshot as { settings?: unknown; reference?: ExplicitMediaInput } | undefined;
  const settings = readRelightSettings(snapshot?.settings);
  const input = snapshot?.reference;
  const target = input?.target;
  const reference = target?.kind === "local_base64_asset" && target.mediaType === "image"
    && typeof target.assetId === "string" && target.assetId && typeof input?.displayNameSnapshot === "string"
    ? { assetId: target.assetId, name: input.displayNameSnapshot } : undefined;
  const intent = { settings, reference };
  return hasRelightChanges(intent) ? intent : undefined;
}
