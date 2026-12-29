export { preferredPanoramaParameters } from "./panoramaParameters";
import {
  createPromptContentEditorSession,
  decodePromptContentDocument,
  type PromptContentConnection,
  type PromptContentDocumentV1,
  type PromptContentItem,
  type PromptGenerationPreparation,
} from "./promptContent";

export const PANORAMA_ASPECT_MIN = 1.7;
export const PANORAMA_INSTRUCTION =
  "生成一张无人物的 equirectangular 360° 全景环境图，左右边缘无缝衔接，电影级光影与空间纵深，空镜场景，不要出现人物、文字、水印、界面元素。";

const emptyDocument = (): PromptContentDocumentV1 => ({
  schema: "prompt-content",
  version: 1,
  items: [],
});

export function isPanoramaAspect(width: number, height: number): boolean {
  return height > 0 && width / height >= PANORAMA_ASPECT_MIN;
}

/** Read the frozen task, independent of the node's current preset. */
export function isPanoramaRequest(request: unknown): boolean {
  if (!request || typeof request !== "object") return false;
  const snapshot = (request as Record<string, unknown>)["imagePresetSnapshot"];
  return !!snapshot && typeof snapshot === "object" && (snapshot as Record<string, unknown>)["scene"] === "720_panoramic";
}

export function documentHasPanoramaInstruction(
  document: PromptContentDocumentV1 | undefined,
): boolean {
  if (!document) return false;
  const text = document.items.map((item) => (item.kind === "text" ? item.text : "")).join("");
  return /equirectangular|全景环境图|360\s*°?\s*全景/iu.test(text);
}

export function appendPanoramaInstruction(
  document: PromptContentDocumentV1 | undefined,
): PromptContentDocumentV1 {
  const previous = document ?? emptyDocument();
  if (documentHasPanoramaInstruction(previous)) return previous;
  const items: PromptContentItem[] = [...previous.items];
  const needsBreak = items.some((item) => item.kind === "text" && item.text.trim());
  if (needsBreak) items.push({ kind: "text", text: "\n\n" });
  items.push({ kind: "text", text: PANORAMA_INSTRUCTION });
  return { schema: "prompt-content", version: 1, items };
}

export function preparePanoramaGeneration(
  previousDocument: PromptContentDocumentV1 | undefined,
  connections: readonly PromptContentConnection[],
  allowMediaOnly: boolean,
): { readonly issue: string | null; readonly preparation: PromptGenerationPreparation | null } {
  const previous = previousDocument ?? emptyDocument();
  if (!decodePromptContentDocument(previous)) {
    return { issue: "原提示内容格式无效，请检查提示词后重试。", preparation: null };
  }
  const session = createPromptContentEditorSession();
  session.restore(appendPanoramaInstruction(previous));
  try {
    return {
      issue: null,
      preparation: session.prepareGeneration({ connections, allowMediaOnly }),
    };
  } finally {
    session.attach(null);
  }
}
