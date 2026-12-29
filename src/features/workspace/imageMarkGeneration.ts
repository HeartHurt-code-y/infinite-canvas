import { backendErrorMessage, type ExplicitMediaInput, type PromptSegment } from "../../lib/backend";
import type { ImageMark, ImageMarkSuggestion } from "../../lib/imageMarks";
import { sameMediaReferenceTarget } from "../../lib/promptReferenceTarget";
import { prepareCanvasMediaSource } from "../../lib/videoLocalEdit";
import { saveCanvasReferenceCrop } from "./canvasDerivedImage";
import { elementCanvas } from "./imageElementEdit";
import { readCanvasImageBitmap } from "./imagePointRecognition";

function cropMark(bitmap: ImageBitmap, { x, y, width, height }: ImageMarkSuggestion["bbox"]) {
  const left = Math.max(0, Math.floor((x - width * .08) * bitmap.width));
  const top = Math.max(0, Math.floor((y - height * .08) * bitmap.height));
  const right = Math.min(bitmap.width, Math.ceil((x + width * 1.08) * bitmap.width));
  const bottom = Math.min(bitmap.height, Math.ceil((y + height * 1.08) * bitmap.height));
  const cropWidth = right - left;
  const cropHeight = bottom - top;
  if (!(cropWidth > 0 && cropHeight > 0)) throw new Error("标记选区无效，请重新标记图片。");
  const longSide = Math.max(cropWidth, cropHeight);
  const scale = Math.max(768, Math.min(1024, longSide)) / longSide;
  const context = elementCanvas(Math.max(1, Math.round(cropWidth * scale)), Math.max(1, Math.round(cropHeight * scale)));
  context.imageSmoothingQuality = "high";
  context.drawImage(bitmap, left, top, cropWidth, cropHeight, 0, 0, context.canvas.width, context.canvas.height);
  return context.canvas;
}

/** Append numbered, original-pixel details after the user's existing references. */
export async function addImageMarkReferences(marks: readonly ImageMark[], materials: {
  readonly prompt: readonly PromptSegment[];
  readonly explicitMedia: readonly ExplicitMediaInput[];
}) {
  const bySource = new Map<ExplicitMediaInput, { mark: ImageMark; selection: ImageMarkSuggestion }[]>();
  for (const mark of marks) {
    const selection = mark.suggestions[mark.selectedIndex] ?? mark.suggestions[0];
    const source = materials.explicitMedia.find(input => sameMediaReferenceTarget(mark.sourceTarget, input.target));
    if (!selection || !source?.typePosition) throw new Error(`标记「${mark.sourceName}」的选区或原图引用已失效，请重新标记。`);
    const group = bySource.get(source) ?? [];
    group.push({ mark, selection });
    bySource.set(source, group);
  }

  const prompt: PromptSegment[] = [...materials.prompt, { kind: "text",
    text: "\n\n以下放大图提供标记元素的实际外观。用户要求保留或使用标记元素时，以放大图为准，保留原有的轮廓、比例、留白、字形和颜色。位置、大小及需要修改的部分按用户指令处理。" }];
  const explicitMedia = [...materials.explicitMedia];
  let imagePosition = explicitMedia.filter(input => input.target.mediaType === "image").length;
  const crops = new Map<string, Extract<PromptSegment, { kind: "media_reference" }>>();
  for (const [source, group] of bySource) {
    try {
      const original = await prepareCanvasMediaSource(source.target);
      const bitmap = await readCanvasImageBitmap(original.path).finally(original.release);
      try {
        for (const { mark, selection } of group) {
          const path = await saveCanvasReferenceCrop(cropMark(bitmap, selection.bbox));
          const displayNameSnapshot = `${selection.label}局部放大`;
          let reference = crops.get(path);
          if (!reference) {
            const input = {
              target: { kind: "local_file", path, mediaType: "image" } as const,
              displayNameSnapshot, typePosition: ++imagePosition, contentIndex: explicitMedia.length + 1,
            };
            reference = { kind: "media_reference", mentionId: mark.id, ...input };
            explicitMedia.push({ ...input, role: "reference_image" });
            crops.set(path, reference);
          }
          prompt.push({ kind: "text", text: `\n图${source.typePosition}中的「${selection.label}」局部见` },
            { ...reference, mentionId: mark.id, displayNameSnapshot });
        }
      } finally {
        bitmap.close();
      }
    } catch (failure) {
      throw new Error(`无法准备「${source.displayNameSnapshot}」的局部参考。${backendErrorMessage(failure)}`, { cause: failure });
    }
  }
  return { prompt, explicitMedia };
}
