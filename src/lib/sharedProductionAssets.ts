import { appDataDir, join } from "@tauri-apps/api/path";
import { exists, mkdir, readDir, readTextFile, remove, rename, writeTextFile } from "@tauri-apps/plugin-fs";
import * as v from "valibot";
import { existingAssetClient, localBase64AssetClient, type MediaReferenceTarget } from "./backend";

export const sharedProductionAssetLabels = {
  character: "角色",
  scene: "场景",
  prop: "道具",
  media: "素材",
} as const;

const kindSchema = v.picklist(["character", "scene", "prop", "media"]);
const mediaTypeSchema = v.picklist(["image", "video", "audio"]);
const targetSchema = v.variant("kind", [
  v.object({ kind: v.literal("local_base64_asset"), assetId: v.string(), mediaType: mediaTypeSchema }),
  v.object({ kind: v.literal("asset"), assetId: v.string(), providerConnectionId: v.string(), mediaType: mediaTypeSchema }),
]);
const sharedAssetSchema = v.object({
  id: v.pipe(v.string(), v.regex(/^[0-9a-f]{64}$/)),
  kind: kindSchema,
  name: v.string(),
  description: v.string(),
  updatedAt: v.number(),
  media: v.optional(v.object({ target: targetSchema, previewUrl: v.nullable(v.string()) })),
});

export type SharedProductionAsset = v.InferOutput<typeof sharedAssetSchema>;
export type SharedProductionAssetKind = SharedProductionAsset["kind"];

export interface SharedProductionAssetDraft {
  readonly sourceKey: string;
  readonly sharedId?: string | undefined;
  readonly kind: SharedProductionAssetKind;
  readonly name: string;
  readonly description: string;
  readonly media?: {
    readonly target: MediaReferenceTarget;
    readonly localPath?: string | undefined;
    readonly previewUrl?: string | null | undefined;
  } | undefined;
}

async function sharedAssetDirectory() {
  return join(await appDataDir(), "shared-production-assets");
}

async function sourceId(sourceKey: string) {
  const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(sourceKey));
  return Array.from(new Uint8Array(digest), byte => byte.toString(16).padStart(2, "0")).join("");
}

async function libraryMedia(source: NonNullable<SharedProductionAssetDraft["media"]>, name: string) {
  const { target } = source;
  const { mediaType } = target;
  if (!mediaType || mediaType === "text") throw new Error("请选择图片、视频或音频素材。");
  if (target.kind === "asset") {
    if (!target.assetId || !target.providerConnectionId) throw new Error("云端素材缺少所属供应商或素材 ID。");
    return {
      target: { kind: "asset" as const, assetId: target.assetId, providerConnectionId: target.providerConnectionId, mediaType },
      previewUrl: source.previewUrl ?? null,
    };
  }

  let assetId: string;
  if (target.kind === "local_base64_asset") {
    assetId = target.assetId;
  } else if (target.kind === "local_asset") {
    const result = await existingAssetClient.saveToLibrary({
      source: { kind: "object_storage", assetId: target.stagingJobId, mediaType },
      destination: "local",
      name,
    });
    assetId = result.assetId;
  } else {
    const localPath = target.kind === "local_file" ? target.path : source.localPath;
    if (!localPath) throw new Error("请等产物保存到本机后再共享。");
    const record = await localBase64AssetClient.importAsset({ localPath, name });
    return {
      target: { kind: "local_base64_asset" as const, assetId: record.id, mediaType: record.mediaType },
      previewUrl: record.previewUrl,
    };
  }
  return {
    target: { kind: "local_base64_asset" as const, assetId, mediaType },
    previewUrl: await localBase64AssetClient.refreshMedia({ assetId, mediaType }),
  };
}

export async function listSharedProductionAssets(): Promise<SharedProductionAsset[]> {
  const directory = await sharedAssetDirectory();
  if (!await exists(directory)) return [];
  const files = (await readDir(directory)).filter(entry => entry.isFile && /^[0-9a-f]{64}\.json$/.test(entry.name));
  const assets = await Promise.all(files.map(async ({ name }) =>
    v.parse(sharedAssetSchema, JSON.parse(await readTextFile(await join(directory, name))) as unknown)));
  return assets.sort((left, right) => right.updatedAt - left.updatedAt || left.name.localeCompare(right.name, "zh-CN"));
}

export async function getSharedProductionAsset(id: string): Promise<SharedProductionAsset | undefined> {
  if (!/^[0-9a-f]{64}$/.test(id)) return undefined;
  const path = await join(await sharedAssetDirectory(), id + ".json");
  return await exists(path) ? v.parse(sharedAssetSchema, JSON.parse(await readTextFile(path)) as unknown) : undefined;
}

export async function saveSharedProductionAsset(draft: SharedProductionAssetDraft): Promise<SharedProductionAsset> {
  const name = draft.name.replace(/\s*[\r\n]+\s*/g, " ").trim();
  if (!name) throw new Error("请填写资产名称。");
  if (draft.kind === "media" && !draft.media) throw new Error("请先选择图片、视频或音频素材。");
  if (draft.kind !== "media" && draft.media && draft.media.target.mediaType !== "image") {
    throw new Error("角色、场景和道具的参考素材须为图片。");
  }
  const asset = v.parse(sharedAssetSchema, {
    id: draft.sharedId ?? await sourceId(draft.sourceKey),
    kind: draft.kind, name, description: draft.description.trim(), updatedAt: Date.now(),
    media: draft.media ? await libraryMedia(draft.media, name) : undefined,
  });
  const directory = await sharedAssetDirectory();
  await mkdir(directory, { recursive: true });
  const path = await join(directory, asset.id + ".json");
  const temporary = path + "." + crypto.randomUUID() + ".tmp";
  // Separate files let the two windows save different assets without rewriting each other's records.
  try {
    await writeTextFile(temporary, JSON.stringify(asset));
    await rename(temporary, path);
  } finally {
    await remove(temporary).catch(() => undefined);
  }
  return asset;
}
