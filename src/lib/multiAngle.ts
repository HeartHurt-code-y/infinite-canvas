export interface MultiAngleSettings {
  readonly version: 1;
  readonly rotation: number;
  readonly tilt: number;
  /** LibTV stores 0–100; the generation zoom is scale / 10. */
  readonly scale: number;
  readonly isWideAngle: boolean;
  readonly promptEnabled: boolean;
  readonly prompt: string;
}

export interface MultiAngleDraft {
  readonly sourceIdentity: string;
  readonly settings: MultiAngleSettings;
}

export const DEFAULT_MULTI_ANGLE: MultiAngleSettings = {
  version: 1, rotation: 0, tilt: 0, scale: 50, isWideAngle: false, promptEnabled: false, prompt: "",
};

export const MULTI_ANGLE_PRESETS = [
  { key: "custom", label: "自定义", values: null },
  { key: "fisheye", label: "鱼眼视角", values: { rotation: 0, tilt: 30, scale: 100, isWideAngle: true, prompt: "极度特写镜头，广角镜头，边缘带有鱼眼畸变效果" } },
  { key: "tilted", label: "倾斜视角", values: { rotation: 45, tilt: -30, scale: 50, prompt: "dutch angle，tilted frame" } },
  { key: "front-down", label: "正面俯拍", values: { rotation: 0, tilt: 60, scale: 50, prompt: "" } },
  { key: "front-up", label: "正面仰拍", values: { rotation: 0, tilt: -30, scale: 50, prompt: "" } },
  { key: "panoramic-down", label: "全景俯拍", values: { rotation: 45, tilt: 30, scale: 0, prompt: "" } },
  { key: "back", label: "背面视角", values: { rotation: 180, tilt: 0, scale: 50, prompt: "" } },
] as const;

export function multiAngleRotation(value: number): number {
  return ((15 * Math.round(value / 15)) % 360 + 360) % 360;
}

export function multiAngleTilt(value: number): number {
  return Math.max(-90, Math.min(90, 15 * Math.round(value / 15)));
}

export function multiAngleSubmissionTilt(value: number): number {
  return Math.max(-30, Math.min(60, value));
}

export function multiAnglePreset(settings: MultiAngleSettings): string {
  return MULTI_ANGLE_PRESETS.find(preset => preset.values
    && preset.values.rotation === settings.rotation && preset.values.tilt === settings.tilt
    && preset.values.scale === settings.scale
    && ("isWideAngle" in preset.values) === settings.isWideAngle
    && preset.values.prompt === (settings.promptEnabled ? settings.prompt : ""))?.key ?? "custom";
}

export function readMultiAngleSettings(value: unknown): MultiAngleSettings {
  if (!value || typeof value !== "object") return DEFAULT_MULTI_ANGLE;
  const settings = value as Partial<MultiAngleSettings>;
  if (settings.version !== 1 || ![settings.rotation, settings.tilt, settings.scale].every(v => typeof v === "number" && Number.isFinite(v))) return DEFAULT_MULTI_ANGLE;
  return { version: 1, rotation: multiAngleRotation(settings.rotation!),
    tilt: multiAngleTilt(settings.tilt!),
    scale: Math.max(0, Math.min(100, settings.scale!)), isWideAngle: settings.isWideAngle === true,
    promptEnabled: settings.promptEnabled === true, prompt: typeof settings.prompt === "string" ? settings.prompt.slice(0, 4000) : "" };
}

export function multiAngleSettingsFromHistory(request: unknown): MultiAngleSettings | undefined {
  if (typeof request !== "object" || !request || !("multiAngleSnapshot" in request)) return;
  const snapshot = request.multiAngleSnapshot;
  if (typeof snapshot !== "object" || !snapshot || !("settings" in snapshot)) return;
  const settings = readMultiAngleSettings(snapshot.settings);
  return settings === DEFAULT_MULTI_ANGLE ? undefined : settings;
}
