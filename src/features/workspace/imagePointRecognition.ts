import { readFile } from "@tauri-apps/plugin-fs";
import { promptNodeClient, type MediaReferenceTarget } from "../../lib/backend";
import { elementRecognitionDetail, elementRecognitionPrompt, parseElementRecognition, type ElementPoint } from "./imageElementEdit";

export async function readCanvasImageBitmap(path: string): Promise<ImageBitmap> {
  const bytes = await readFile(path);
  return createImageBitmap(new Blob([new Uint8Array(bytes)]));
}

export async function recognizeImagePoint(source: { readonly path: string; readonly target: MediaReferenceTarget }, point: ElementPoint, request: {
  readonly canvasId: string;
  readonly sourceNodeId: string;
  readonly providerConnectionId: string;
  readonly modelDefinitionId: string;
}, isCurrent: () => boolean) {
  if (!isCurrent()) return null;
  const bitmap = await readCanvasImageBitmap(source.path);
  let detail: ReturnType<typeof elementRecognitionDetail>;
  try {
    if (!isCurrent()) return null;
    detail = elementRecognitionDetail(bitmap, point);
  } finally {
    bitmap.close();
  }
  const result = await promptNodeClient.run({
    ...request, mode: "video_prompt", generalText: true, task: "generate",
    userPrompt: elementRecognitionPrompt(point, detail.point),
    visionImages: [
      { dataUrl: detail.dataUrl, displayName: "点击位置放大图" },
      { target: source.target, displayName: "原图概览" },
    ],
  });
  return isCurrent() ? parseElementRecognition(result.rawModelOutput || result.optimizedPrompt, point, detail.frame) : null;
}
