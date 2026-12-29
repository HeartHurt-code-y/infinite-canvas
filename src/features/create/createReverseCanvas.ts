import { generationClient, localBase64AssetClient } from "../../lib/backend";
import { isDesktopRuntime } from "../../lib/ipc";
import { toast } from "../../lib/toast";
import { canvasDocumentRepository, isCanvasDocumentNotFound } from "../canvas/canvasDocumentRepository";
import type { CanvasDocumentV2 } from "../canvas/canvasStore";
import { createPromptNodeConfig, DEFAULT_NODE_MODEL_SELECTIONS, DEFAULT_ZOOM, localAssetToItem, type AssetNodeData } from "../workspace/workspaceModel";
import type { CreateReference } from "./useCreateSession";

const pendingKey = "infinite-canvas:create-tools:reverse-canvases";
export const reverseCanvasQueued = "create-tools:reverse-canvas-queued";
export const reverseCanvasCatalogEvent = "create-tools:canvas-catalog-changed";
export const reverseCanvasSaved = "create-tools:reverse-canvas-saved";

interface ReverseCanvasJob {
  readonly id: string;
  readonly source: CreateReference;
}

export const reverseCanvasId = (id: string) => `canvas-reverse-${id}`;

function pendingJobs(): ReverseCanvasJob[] {
  try {
    const value: unknown = JSON.parse(localStorage.getItem(pendingKey) ?? "[]");
    return Array.isArray(value) ? value.filter(job => job && typeof job.id === "string" && job.source) : [];
  } catch { return []; }
}

export function queueReverseCanvas(id: string, source: CreateReference) {
  if (!isDesktopRuntime()) return;
  localStorage.setItem(pendingKey, JSON.stringify([...pendingJobs().filter(job => job.id !== id), { id, source }]));
  window.dispatchEvent(new Event(reverseCanvasQueued));
}

async function saveReverseCanvas(job: ReverseCanvasJob, text: string) {
  const id = reverseCanvasId(job.id);
  try { await canvasDocumentRepository.get(id); return; }
  catch (error) { if (!isCanvasDocumentNotFound(error)) throw error; }
  const reference = job.source;
  if (reference.mediaType !== "image" && reference.mediaType !== "video") throw new Error("反推素材类型无效。");
  const local = reference.kind === "local_file" && reference.path
    ? localAssetToItem(await localBase64AssetClient.importAsset({ localPath: reference.path, name: reference.name })) : undefined;
  const assetId = local?.id ?? reference.assetId;
  if (!assetId) throw new Error("找不到反推的原始素材。");
  const source: AssetNodeData = {
    key: `asset-${job.id}`, assetId, providerConnectionId: reference.providerConnectionId ?? "",
    source: reference.kind === "asset" ? "cloud" : "local",
    kind: reference.mediaType, name: reference.name, previewUrl: local?.previewUrl ?? reference.previewUrl ?? null,
    videoUrl: local?.videoUrl ?? null, x: 40, y: 76,
  };
  const key = `gen-${job.id}`;
  const document: CanvasDocumentV2 = {
    version: 2, assetNodes: [source], resultNodes: [], assetEdges: [],
    genNodes: [{ key, kind: "prompt", name: "提示词反推", x: 520, y: 76,
      config: { ...createPromptNodeConfig(DEFAULT_NODE_MODEL_SELECTIONS.prompt, false), sourcePrompt: text } }],
    view: { zoom: DEFAULT_ZOOM, pan: { x: 0, y: 0 } },
    promptContents: { [key]: { schema: "prompt-content", version: 1, items: [{ kind: "text", text }] } },
  };
  await canvasDocumentRepository.save({ id, title: "提示词反推", document, expectedRevision: 0 });
}

export function watchReverseCanvases() {
  if (!isDesktopRuntime()) return;
  let disposed = false;
  let polling = false;
  let timeout: ReturnType<typeof setTimeout> | undefined;
  const reportedErrors = new Set<string>();
  const poll = async () => {
    clearTimeout(timeout);
    if (disposed || polling) return;
    polling = true;
    try {
      await Promise.all(pendingJobs().map(async job => {
        try {
          const progress = await generationClient.getProgress(job.id);
          const text = progress.textOutput?.optimizedPrompt;
          if (progress.summary.status === "succeeded" && text?.trim()) {
            await saveReverseCanvas(job, text);
            const { emitTo } = await import("@tauri-apps/api/event");
            void emitTo("main", reverseCanvasCatalogEvent).catch(() => {});
            window.dispatchEvent(new CustomEvent(reverseCanvasSaved, { detail: job.id }));
          } else if (progress.summary.status !== "failed" && progress.summary.status !== "cancelled") return;
          localStorage.setItem(pendingKey, JSON.stringify(pendingJobs().filter(item => item.id !== job.id)));
          reportedErrors.delete(job.id);
        } catch (error) {
          if (!reportedErrors.has(job.id)) {
            reportedErrors.add(job.id);
            toast.error("反推画布暂未写入，将继续尝试。", { description: error instanceof Error ? error.message : undefined });
          }
        }
      }));
    } finally {
      polling = false;
      if (!disposed && pendingJobs().length) timeout = setTimeout(() => void poll(), 2400);
    }
  };
  const wake = () => { void poll(); };
  window.addEventListener(reverseCanvasQueued, wake);
  wake();
  return () => {
    disposed = true;
    clearTimeout(timeout);
    window.removeEventListener(reverseCanvasQueued, wake);
  };
}
