import { localBase64AssetClient } from "../../lib/backend";
import { canvasDocumentRepository, isCanvasDocumentNotFound } from "../canvas/canvasDocumentRepository";
import { DEFAULT_ZOOM, localAssetToItem, type AssetNodeData } from "../workspace/workspaceModel";
import type { CreateReference } from "./useCreateSession";

export async function saveCutoutCanvas(jobId: string, source: CreateReference, resultPath: string): Promise<string> {
  const id = `canvas-cutout-${jobId}`;
  try {
    await canvasDocumentRepository.get(id);
    return id;
  } catch (error) {
    if (!isCanvasDocumentNotFound(error)) throw error;
  }

  const name = source.name.replace(/\.[^.]+$/, "");
  const output = localAssetToItem(await localBase64AssetClient.importAsset({ localPath: resultPath, name: `${name}_抠图.png` }));
  const input = source.kind === "local_file" && source.path
    ? localAssetToItem(await localBase64AssetClient.importAsset({ localPath: source.path, name: source.name }))
    : undefined;
  const assetId = input?.id ?? source.assetId;
  if (!assetId) throw new Error("找不到抠图的原始素材。");
  const original: AssetNodeData = {
    key: `cutout-source-${jobId}`, assetId, providerConnectionId: source.providerConnectionId ?? "",
    source: source.kind === "asset" ? "cloud" : "local", kind: "image", name: source.name,
    previewUrl: input?.previewUrl ?? source.previewUrl ?? null, videoUrl: null, x: 40, y: 76,
  };
  const result: AssetNodeData = {
    key: `cutout-result-${jobId}`, assetId: output.id, providerConnectionId: "",
    source: "local", kind: "image", name: `${name}_抠图`, previewUrl: output.previewUrl ?? null, videoUrl: null, x: 460, y: 76,
  };
  await canvasDocumentRepository.save({
    id, title: "图片去背景", expectedRevision: 0,
    document: {
      version: 2, assetNodes: [original, result], resultNodes: [], genNodes: [],
      assetEdges: [{ id: `cutout-edge-${jobId}`, fromKey: original.key, toKey: result.key }],
      view: { zoom: DEFAULT_ZOOM, pan: { x: 0, y: 0 } },
    },
  });
  return id;
}
