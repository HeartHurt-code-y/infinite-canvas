import { appDataDir, join } from "@tauri-apps/api/path";
import { exists, mkdir, readFile, readTextFile, writeFile, writeTextFile } from "@tauri-apps/plugin-fs";
import { backendErrorMessage, generationClient, type ConfiguredModel, type ProviderCatalogEntry, type StartGenerationCommand } from "../../lib/backend";
import { videoModelCapabilities } from "../../lib/canvasModelCapabilities";
import { generationParameters, isSeedance25VideoModel, modelParameterCapabilities, type ModelParameterValue } from "../../lib/modelCapabilities";
import { resolveSeedanceTask } from "../../lib/seedanceTasks";
import type { NodeModelSelection } from "./workspaceModel";

export type OpeningTab = "design" | "motion";
export interface OpeningReference { readonly path: string; readonly originSec: number | null }
export interface OpeningPreset {
  readonly id: string;
  readonly name: string;
  readonly description: string;
  readonly covers: readonly string[];
  readonly referencePaths?: readonly string[];
  readonly custom?: true;
}
export interface OpeningVersion {
  readonly id: string;
  readonly tab: OpeningTab;
  readonly title: string;
  readonly name: string;
  readonly createdAt: number;
  readonly status: "pending" | "ready" | "failed" | "unknown";
  readonly path?: string;
  readonly taskId?: string;
  readonly resultIndex?: number;
  readonly error?: string | undefined;
  readonly command?: StartGenerationCommand;
  readonly presetId?: string;
  readonly reference?: OpeningReference;
  /** Null identifies an uploaded picture, which cannot be blended with the source video. */
  readonly originSec: number | null;
}
export interface OpeningProject {
  readonly schema: "creative-opening";
  readonly version: 1;
  readonly sourceIdentity: string;
  readonly title: string;
  readonly framePath: string | null;
  readonly originSec: number | null;
  readonly designPreset: string;
  readonly motionPreset: string;
  readonly blend: boolean;
  readonly blendStart: number;
  readonly imageSelection: NodeModelSelection;
  readonly videoSelection: NodeModelSelection;
  readonly versions: readonly OpeningVersion[];
  readonly selectedVersionId: string | null;
  readonly designVersionId?: string | null;
  readonly motionReference?: OpeningReference | null;
  readonly splitTaskId?: string | null;
  readonly splitBasePath?: string | null;
  readonly splitVersionId?: string | null;
  readonly tab: OpeningTab;
}

const writes = new Map<string, Promise<void>>();
export async function openingProjectPath(canvasId: string, nodeKey: string, identity: string) {
  const bytes = new TextEncoder().encode(JSON.stringify([canvasId, nodeKey, identity]));
  const digest = await crypto.subtle.digest("SHA-256", bytes);
  const id = [...new Uint8Array(digest)].map(v => v.toString(16).padStart(2, "0")).join("");
  const directory = await join(await appDataDir(), "creative-openings");
  await mkdir(directory, { recursive: true });
  return join(directory, id + ".json");
}

export async function readOpeningProject(path: string, fallback: OpeningProject): Promise<OpeningProject> {
  await writes.get(path);
  if (!await exists(path)) return fallback;
  const value = JSON.parse(await readTextFile(path)) as OpeningProject;
  if (value.schema !== fallback.schema || value.version !== 1 || value.sourceIdentity !== fallback.sourceIdentity ||
      typeof value.title !== "string" || !Array.isArray(value.versions) || !value.versions.every(v =>
        typeof v.id === "string" && (v.tab === "design" || v.tab === "motion") &&
        ["pending", "ready", "failed", "unknown"].includes(v.status))) {
    throw new Error("片头工程无法读取，原工程文件仍保留在本地。");
  }
  return value;
}

/** Ordered across mounts: closing an editor must not let an older write win. */
export function writeOpeningProject(path: string, project: OpeningProject) {
  const previous = writes.get(path) ?? Promise.resolve();
  const next = previous.catch(() => {}).then(() => writeTextFile(path, JSON.stringify(project)));
  writes.set(path, next);
  void next.finally(() => { if (writes.get(path) === next) writes.delete(path); }).catch(() => {});
  return next;
}

export async function saveOpeningCanvas(canvas: HTMLCanvasElement) {
  const blob = await new Promise<Blob>((resolve, reject) => canvas.toBlob(value =>
    value ? resolve(value) : reject(new Error("片头图片编码失败。")), "image/png"));
  const directory = await join(await appDataDir(), "creative-openings", "media");
  await mkdir(directory, { recursive: true });
  const path = await join(directory, crypto.randomUUID() + ".png");
  await writeFile(path, new Uint8Array(await blob.arrayBuffer()));
  return path;
}

export async function readOpeningCanvas(path: string) {
  const bitmap = await createImageBitmap(new Blob([new Uint8Array(await readFile(path))]));
  try {
    const canvas = document.createElement("canvas");
    canvas.width = bitmap.width; canvas.height = bitmap.height;
    const context = canvas.getContext("2d");
    if (!context) throw new Error("无法创建片头画面。");
    context.drawImage(bitmap, 0, 0);
    return canvas;
  } finally { bitmap.close(); }
}

export interface OpeningModelChoice {
  readonly value: string;
  readonly label: string;
  readonly provider: ProviderCatalogEntry["provider"];
  readonly model: ConfiguredModel;
}
export function openingModels(providers: readonly ProviderCatalogEntry[], tab: OpeningTab, blend: boolean) {
  const operation = tab === "design" ? "image_to_image" : "video_generation";
  return providers.flatMap(entry => !entry.provider.enabled ? [] : entry.models.filter(model => {
    if (!model.operations.includes(operation)) return false;
    if (/(?:upscal|eraser|matting|background.remov|layer.separ|video.depth)/i.test(model.remoteModelId)) return false;
    if (tab === "design") return true;
    const duration = modelParameterCapabilities(model.operationSchema, operation, model.remoteModelId)
      .find(cap => cap.key === "duration" || cap.key === "duration_seconds");
    if (duration && (duration.options.length ? !duration.options.some(o => Number(o.value) === 5)
      : (duration.minimum ?? 0) > 5 || (duration.maximum ?? Infinity) < 5)) return false;
    const policy = videoModelCapabilities(entry.provider.adapterId, model.remoteModelId);
    return blend ? policy?.modes.includes("edit") === true : policy == null || policy.modes.includes("first_frame");
  }).map((model): OpeningModelChoice => ({
    value: JSON.stringify([entry.provider.id, model.definitionId]),
    label: entry.provider.displayName + " · " + model.displayName,
    provider: entry.provider, model,
  })));
}
export function openingSelectionValue(selection: NodeModelSelection) {
  return JSON.stringify([selection.providerId, selection.modelDefinitionId]);
}

export function openingGenerationCommand({ canvasId, nodeKey, title, tab, preset, imagePath, model, clipPath, originOffset, ratio }: {
  readonly canvasId: string;
  readonly nodeKey: string;
  readonly title: string;
  readonly tab: OpeningTab;
  readonly preset: OpeningPreset;
  readonly imagePath: string;
  readonly model: OpeningModelChoice;
  readonly clipPath?: string;
  readonly originOffset?: number;
  readonly ratio: number;
}): StartGenerationCommand {
  const operation = tab === "design" ? "image_to_image" : "video_generation";
  const capabilities = modelParameterCapabilities(model.model.operationSchema, operation, model.model.remoteModelId);
  const values: Record<string, ModelParameterValue> = {};
  for (const cap of capabilities) {
    if (cap.key === "duration" || cap.key === "duration_seconds") {
      if (cap.options.length && !cap.options.some(o => Number(o.value) === 5)) throw new Error("该模型不支持 5 秒动效，请选择其他模型。");
      values[cap.key] = cap.type === "string" ? "5" : 5;
    }
    if (cap.key === "n" || cap.key === "max_images") values[cap.key] = 1;
    if (cap.key === "draft") values[cap.key] = false;
    if (tab === "design" && cap.key === "output_format" && cap.options.some(option => option.value === "png")) {
      values[cap.key] = "png";
    }
    if (cap.key === "ratio" || cap.key === "aspect_ratio") {
      const choices = cap.options.filter(o => typeof o.value === "string" && /^\d+:\d+$/.test(o.value));
      const nearest = [...choices].sort((a, b) => {
        const score = (v: ModelParameterValue) => { const [w = 1, h = 1] = String(v).split(":").map(Number); return Math.abs(w / h - ratio); };
        return score(a.value) - score(b.value);
      })[0];
      if (nearest) values[cap.key] = nearest.value;
    }
  }
  const mode = clipPath ? "edit" : "first_frame";
  const task = resolveSeedanceTask(model.model.remoteModelId, capabilities,
    { seedanceTaskMode: mode, parameterValues: values },
    [{ key: "image", kind: "image" }, ...(clipPath ? [{ key: "video", kind: "video" as const }] : [])], model.model.operationSchema);
  const prompt = tab === "design"
    ? `基于第一张输入图，为片名《${title}》生成完整的电影片头设计图。准确呈现片名，不添加其他文字。保持原图主体、场景与构图，结合画面智能选择片名位置、字体与视觉效果。${preset.description}${preset.referencePaths?.length ? "其余输入图仅作片名字体与风格参考。" : ""}`
    : `生成一段5秒的片名动效。保持图片中的片名拼写、字形和构图，文字须清晰可读。${preset.description}` +
      (clipPath ? `将设计图中的片名自然融入参考视频，保留原片场景与镜头运动。该设计图对应片段的第${(originOffset ?? 0).toFixed(3)}秒。` : "背景自然运动，片名与场景连贯融合。");
  const parameters = task.enabled && tab === "motion" ? task.parameters : generationParameters(capabilities, values, true);
  // Frame roles select image-to-video. Even an "auto" task type is invalid in
  // this scenario; some gateway schemas still advertise it as a global default.
  if (tab === "motion" && !clipPath) delete parameters["omni_reference_task_type"];
  if (tab === "motion" && clipPath && isSeedance25VideoModel(model.model.remoteModelId)) {
    parameters["omni_reference_task_type"] = "edit";
    parameters["ratio"] = "adaptive";
    parameters["duration"] = -1;
  }
  return {
    clientTaskId: crypto.randomUUID(), canvasId, sourceNodeId: nodeKey,
    outputName: `${title} · ${tab === "design" ? "片名设计" : "文字动效"}`,
    operation, providerConnectionId: model.provider.id, modelDefinitionId: model.model.definitionId,
    generationCount: 1, ...(tab === "motion" ? { videoTaskType: mode } : {}),
    prompt: [{ kind: "text", text: prompt }],
    explicitMedia: [
      { target: { kind: "local_file", path: imagePath, mediaType: "image" }, role: tab === "design" ? "image" : task.enabled ? task.mediaRoles["image"] ?? "first_frame" : "first_frame", displayNameSnapshot: "片头画面" },
      ...(tab === "design" ? (preset.referencePaths ?? []).map((path, index) => ({
        target: { kind: "local_file" as const, path, mediaType: "image" as const }, role: "image", displayNameSnapshot: `风格参考 ${index + 1}`,
      })) : []),
      ...(clipPath ? [{ target: { kind: "local_file" as const, path: clipPath, mediaType: "video" as const },
        role: "reference_video", displayNameSnapshot: "融入原片片段" }] : []),
    ],
    parameters,
  };
}

export async function pollOpeningVersion(version: OpeningVersion): Promise<OpeningVersion> {
  if (!version.taskId || version.status === "ready" || version.status === "failed") return version;
  const progress = await generationClient.getProgress(version.taskId);
  if (progress.summary.status === "unknown") {
    const error = backendErrorMessage(progress.finalError ?? "提交结果待核对，请在生成历史中确认供应商是否受理。");
    return version.status === "unknown" && version.error === error ? version : { ...version, status: "unknown", error };
  }
  if (progress.summary.status === "failed" || progress.summary.status === "cancelled") {
    return { ...version, status: "failed", error: backendErrorMessage(progress.finalError ?? "生成已取消。") };
  }
  const result = progress.results.find(r => r.mediaType === (version.tab === "design" ? "image" : "video") && r.saveStatus === "succeeded" && r.finalPath);
  if (result?.finalPath) return { ...version, status: "ready", path: result.finalPath, resultIndex: result.resultIndex, error: undefined };
  const failed = progress.results.find(r => r.saveStatus === "failed");
  if (failed) return { ...version, status: "failed", error: "生成已完成，但本地保存失败：" + backendErrorMessage(failed.error) };
  return version;
}
