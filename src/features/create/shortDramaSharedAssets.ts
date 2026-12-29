import {
  sharedProductionAssetLabels,
  type SharedProductionAsset, type SharedProductionAssetDraft,
} from "../../lib/sharedProductionAssets";
import { productionDefinitions, type ProductionDefinition } from "./shortDramaModel";
import { referenceTargetOf, type CreateReference } from "./useCreateSession";
import type { DramaProject } from "./useShortDrama";

const definitionKinds = { 角色: "character", 场景: "scene", 道具: "prop", 镜头: "media" } as const;

export function sharedAssetReference(asset: SharedProductionAsset): CreateReference | undefined {
  if (!asset.media) return undefined;
  const { target, previewUrl } = asset.media;
  return {
    kind: target.kind, mediaType: target.mediaType, name: asset.name, assetId: target.assetId, previewUrl,
    sharedProductionAssetId: asset.id,
    ...(target.kind === "asset" ? { providerConnectionId: target.providerConnectionId } : {}),
  };
}

export function shortDramaShareDraft(project: DramaProject, item: ProductionDefinition | CreateReference): SharedProductionAssetDraft {
  const state = "prompt" in item ? project.production?.[item.id] : undefined;
  const reference = "prompt" in item ? state?.reference : item;
  const target = reference && referenceTargetOf(reference);
  return {
    sourceKey: target && (!("prompt" in item) || item.kind === "镜头")
      ? JSON.stringify(["media", target]) : JSON.stringify(["short-drama", project.id, "id" in item ? item.id : item.name]),
    sharedId: "prompt" in item ? state?.sharedAssetId : item.sharedProductionAssetId,
    name: item.name,
    kind: "prompt" in item ? definitionKinds[item.kind] : "media",
    description: "prompt" in item ? item.prompt : "",
    media: reference && target ? { target, localPath: reference.path, previewUrl: reference.previewUrl } : undefined,
  };
}

export function applySharedAssetToDrama(project: DramaProject, asset: SharedProductionAsset): DramaProject {
  const reference = sharedAssetReference(asset);
  if (asset.kind === "media") {
    if (!reference) return project;
    const target = JSON.stringify(referenceTargetOf(reference));
    const library = project.libraryAssets ?? [];
    if (library.some(item => JSON.stringify(referenceTargetOf(item)) === target)) return project;
    return { ...project, libraryAssets: [...library, reference] };
  }
  const kind = sharedProductionAssetLabels[asset.kind];
  const body = project.docs.assets ?? "";
  const definitions = productionDefinitions(body);
  if (definitions.some(item => project.production?.[item.id]?.sharedAssetId === asset.id)) return project;
  const occupied = new Set(definitions.filter(item => item.kind === kind).map(item => item.name));
  let name = asset.name;
  for (let suffix = 2; occupied.has(name); suffix++) name = asset.name + "（" + suffix + "）";
  // A description may contain Markdown copied from a canvas text node.
  const description = asset.description.replace(/^#{1,3}([ \t]+(?:角色|场景|道具|镜头)[ \t]*[：:])/gm, "####$1");
  const section = ["## " + kind + "：" + name, description].filter(Boolean).join("\n");
  return {
    ...project,
    docs: { ...project.docs, assets: [body.trim(), section].filter(Boolean).join("\n\n") },
    production: {
      ...project.production, [kind + ":" + name]: { sharedAssetId: asset.id, ...(reference ? { reference } : {}) },
    },
  };
}

export function preserveSharedDramaDefinitions(project: DramaProject, generated: string): string {
  const generatedIds = new Set(productionDefinitions(generated).map(item => item.id));
  const missing = productionDefinitions(project.docs.assets ?? "")
    .filter(item => project.production?.[item.id]?.sharedAssetId && !generatedIds.has(item.id));
  if (!missing.length) return generated;
  return [generated.trim(), ...missing.map(item => `## ${item.kind}：${item.name}\n${item.prompt}`)]
    .filter(Boolean).join("\n\n");
}
