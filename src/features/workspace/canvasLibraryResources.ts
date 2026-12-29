import type { ImageStyleReference } from "../../lib/imageStyleMarket";
import { EMPTY_FILM_GUIDANCE, type FilmGuidance } from "../../lib/filmGuidance";
import { MAX_VIDEO_EFFECTS, VIDEO_EFFECT_TEMPLATES } from "../../lib/videoEffectTemplates";
import { findSquareGuidance, mergeSquareGuidance, squareGuidanceLabels, type SquareGuidanceKind } from "./creationSquareGuidance";
import type { SquarePalette } from "./creationSquarePalettes";
import type { GenNodeData } from "./workspaceModel";

export type CanvasLibraryKind = "style" | "effect";

export type CanvasLibraryResource =
  | { readonly kind: "style"; readonly style: ImageStyleReference }
  | { readonly kind: "effect"; readonly versionId: number }
  | { readonly kind: "guidance"; readonly category: SquareGuidanceKind; readonly presetId: string; readonly palette?: SquarePalette };

function libraryGuidance(resource: Extract<CanvasLibraryResource, { kind: "guidance" }>) {
  if (resource.category === "palette" && resource.palette) {
    const { name, colors, cover } = resource.palette;
    return { id: resource.presetId, kind: "palette" as const, name, colors, image: cover, instruction: "" };
  }
  return findSquareGuidance(resource.category, resource.presetId);
}

export interface ConnectedLibraryResource {
  readonly edgeId: string;
  readonly name: string;
  readonly resource: CanvasLibraryResource;
}

export function canvasLibraryResourcePreview(resource: CanvasLibraryResource) {
  if (resource.kind === "style") {
    return { name: resource.style.name, src: resource.style.imageUrl };
  }
  if (resource.kind === "guidance") {
    const preset = libraryGuidance(resource);
    return { name: preset?.name ?? "定调素材不可用", src: preset?.image ?? null, colors: preset?.colors };
  }
  const template = VIDEO_EFFECT_TEMPLATES.find((item) => item.versionId === resource.versionId);
  return { name: template?.name ?? "特效版本不可用", src: template?.image ?? null };
}

export function canvasLibraryResourceLabel(resource: CanvasLibraryResource) {
  return resource.kind === "guidance" ? squareGuidanceLabels[resource.category] : resource.kind === "style" ? "风格" : "特效";
}

export function canvasLibraryResourceTargets(resource: CanvasLibraryResource): readonly ("image" | "video")[] {
  if (resource.kind === "style") return ["image"];
  if (resource.kind === "effect" || resource.category === "rhythm") return ["video"];
  return ["image", "video"];
}

function mergeLinkedGuidance(base: FilmGuidance | undefined, inputs: readonly ConnectedLibraryResource[]) {
  let guidance = base;
  for (const { resource } of inputs) {
    if (resource.kind !== "guidance") continue;
    const item = libraryGuidance(resource);
    if (item) guidance = mergeSquareGuidance(guidance ?? EMPTY_FILM_GUIDANCE, item);
  }
  return guidance;
}

/** 只在执行快照中合并连线，解绑或替换后自动使用新配置。 */
export function generationWithLibraryResources(node: GenNodeData, inputs: readonly ConnectedLibraryResource[]) {
  if (node.kind === "image" && node.config.imageMode !== "upscale") {
    const resource = inputs.find((input) => input.resource.kind === "style")?.resource;
    const styleReference = resource?.kind === "style" ? resource.style : node.config.styleReference;
    const filmGuidance = mergeLinkedGuidance(node.config.filmGuidance, inputs);
    if (styleReference !== node.config.styleReference || filmGuidance !== node.config.filmGuidance) {
      return { ...node, config: { ...node.config, styleReference, filmGuidance } };
    }
  }
  if (node.kind === "video") {
    const effectVersionIds = new Set(node.config.effectVersionIds);
    for (const { resource } of inputs) {
      if (resource.kind === "effect") effectVersionIds.add(resource.versionId);
    }
    const filmGuidance = mergeLinkedGuidance(node.config.filmGuidance, inputs);
    if (effectVersionIds.size !== (node.config.effectVersionIds?.length ?? 0) || filmGuidance !== node.config.filmGuidance) {
      return { ...node, config: { ...node.config, effectVersionIds: [...effectVersionIds], filmGuidance } };
    }
  }
  return node;
}

export function libraryResourceConnectionIssue(
  resource: CanvasLibraryResource,
  target: GenNodeData,
  linked: readonly ConnectedLibraryResource[],
): string | null {
  if (resource.kind === "style") {
    if (target.kind !== "image" || target.config.imageMode === "upscale") return "风格素材只能连到普通图片生成节点。";
    if (linked.some((input) => input.resource.kind === "style")) return "图片节点只能连接一个风格素材，请先断开原风格。";
  } else if (resource.kind === "effect") {
    if (target.kind !== "video") return "特效素材只能连到视频生成节点。";
    const configured = generationWithLibraryResources(target, linked);
    if (configured.kind === "video") {
      const ids = new Set(configured.config.effectVersionIds);
      ids.add(resource.versionId);
      if (ids.size > MAX_VIDEO_EFFECTS) return `最多使用 ${MAX_VIDEO_EFFECTS} 个视频特效。`;
    }
  } else {
    if (!libraryGuidance(resource)) return "这份定调素材已不可用，请重新选择。";
    if (target.kind !== "video" && (resource.category === "rhythm" || target.kind !== "image" || target.config.imageMode === "upscale")) {
      return resource.category === "rhythm" ? "节奏素材只能连到视频生成节点。" : "定调素材只能连到普通图片或视频生成节点。";
    }
    if (linked.some(input => input.resource.kind === "guidance" && input.resource.category === resource.category)) {
      return `节点已经连接了${canvasLibraryResourceLabel(resource)}素材，请先断开原素材。`;
    }
  }
  return null;
}
