import { toMediaSrc } from "../../lib/backend";
import { copyImageToClipboard } from "../../lib/clipboard";
import type { ExportMediaArtifactResult, MediaExportSelection } from "../../lib/mediaExport";
import type { CanvasNodeEntry } from "../canvas/canvasStore";
import { artifactFileName } from "./artifactNames";
import { exportArtifactWithResult } from "./desktopActions";
import { imageNodePreview } from "./imageNodeResults";
import type { OutputNodeData } from "./workspaceModel";

export interface CanvasImageActionTarget {
  readonly name: string;
  readonly localPath: string | null;
  readonly src: string | null;
}

/** Resolve the displayed image, never another result or an upstream reference. */
export function canvasImageActionTarget(entry: CanvasNodeEntry | undefined, legacyOutput?: OutputNodeData | null): CanvasImageActionTarget | null {
  if (entry?.type === "asset" && entry.data.kind === "image") {
    return { name: entry.data.name, localPath: null, src: entry.data.previewUrl };
  }
  const output = entry?.type === "gen" && entry.data.kind === "image"
    ? imageNodePreview(entry.data) ?? legacyOutput
    : entry?.type === "output" && entry.data.mediaType === "image" ? entry.data : null;
  if (!output && !(entry?.type === "gen" && entry.data.kind === "image")) return null;
  const localPath = output?.finalPath ?? null;
  return {
    name: (entry?.type === "gen" ? entry.data.name : output?.name) ?? "图片",
    localPath,
    src: localPath ? toMediaSrc(localPath) : output?.previewSrc ?? null,
  };
}

export function copyCanvasImage(target: CanvasImageActionTarget): Promise<void> {
  return copyImageToClipboard(target);
}

export function downloadCanvasImage(
  target: CanvasImageActionTarget,
  selection?: MediaExportSelection,
): Promise<ExportMediaArtifactResult | null> {
  if (!target.localPath) return Promise.reject(new Error("图片尚未保存，请等待保存完成。"));
  return exportArtifactWithResult(
    target.localPath,
    artifactFileName(target.name, target.localPath),
    {
      mediaKind: "image",
      ...(selection?.format !== undefined ? { format: selection.format } : {}),
      ...(selection?.gifOptions !== undefined ? { gifOptions: selection.gifOptions } : {}),
    },
  );
}
