export type CanvasPromptPreset = { id: string; name: string; text: string };

const storageKey = "canvas.prompt-presets.v1";

export function readCanvasPromptPresets(): CanvasPromptPreset[] {
  const stored: unknown = JSON.parse(localStorage.getItem(storageKey) ?? "[]");
  if (!Array.isArray(stored)) throw new Error("提示词预设无法读取。");
  return stored.filter((value): value is CanvasPromptPreset => value != null &&
    typeof value.id === "string" && typeof value.name === "string" && typeof value.text === "string");
}

export function updateCanvasPromptPresets(edit: (latest: CanvasPromptPreset[]) => CanvasPromptPreset[]) {
  const presets = edit(readCanvasPromptPresets());
  localStorage.setItem(storageKey, JSON.stringify(presets));
  return presets;
}
