import * as v from "valibot";
import { isLibTvSkillId } from "./createAgentModel";
import existingCatalog from "./createSkillMarketCatalog.json";

const localAsset = v.pipe(v.string(), v.regex(/^(covers|definitions|examples)\/[A-Za-z0-9-]+\.(webp|md|zip|mp4|mp3)$/));
const example = v.object({ kind: v.picklist(["image", "video", "audio", "text"]), path: localAsset });
export const bundledSkillSchema = v.object({
  id: v.pipe(v.string(), v.check(isLibTvSkillId)),
  name: v.string(),
  description: v.string(),
  cover: v.nullable(localAsset),
  definition: localAsset,
  requiresPackage: v.boolean(),
  slug: v.string(),
  kind: v.picklist(["image", "video", "audio", "text"]),
  scenario: v.optional(v.string()),
  input: v.optional(v.string()),
  output: v.optional(v.string()),
  primary: v.optional(localAsset),
  examples: v.optional(v.array(example)),
});
const skillGroup = v.object({ id: v.string(), label: v.string(), skillIds: v.array(v.string()) });
const libTvCatalog = v.object({ groups: v.array(skillGroup), skills: v.array(bundledSkillSchema) });

type LibTvSkill = v.InferOutput<typeof bundledSkillSchema>;
export type MarketSkill = Pick<LibTvSkill, "id" | "name" | "description" | "cover" | "requiresPackage"> & { readonly definition: string | null }
  & Partial<Omit<LibTvSkill, "id" | "name" | "description" | "cover" | "definition" | "requiresPackage">>;
export type MarketSkillImport = Pick<MarketSkill, "id" | "name" | "description" | "requiresPackage">;
type MarketCatalog = { readonly groups: readonly v.InferOutput<typeof skillGroup>[]; readonly skills: readonly MarketSkill[] };

export const previousSkillCatalog: MarketCatalog = existingCatalog;
const libTvAssetRoot = "/create-libtv-skills/";

export function skillMarketAsset(id: string, path: string) {
  const base = isLibTvSkillId(id) ? libTvAssetRoot : "/create-skill-market/";
  return `${base}${path}`;
}

export async function loadLibTvSkillCatalog(signal: AbortSignal): Promise<MarketCatalog> {
  const response = await fetch(`${libTvAssetRoot}catalog.json`, { signal });
  if (!response.ok) throw new Error("无法读取随应用提供的技能目录。");
  return v.parse(libTvCatalog, await response.json());
}

const unreadableSkillFile = "无法读取本地技能文件。";

async function fetchSkillMarketAsset(id: string, path: string, signal?: AbortSignal) {
  const response = await fetch(skillMarketAsset(id, path), { signal: signal ?? null }).catch(cause => {
    if (signal?.aborted) throw cause;
    throw new Error(unreadableSkillFile, { cause });
  });
  if (!response.ok) throw new Error(unreadableSkillFile);
  return response;
}

export async function readSkillMarketMarkdown(id: string, path: string, signal?: AbortSignal) {
  const response = await fetchSkillMarketAsset(id, path, signal);
  const markdown = await response.text();
  // Tauri serves both bundled Markdown and its missing-asset HTML fallback as text/html.
  if (!markdown.trim() || /^\s*(?:<!doctype\s+html\b|<html[\s>])/i.test(markdown)) {
    throw new Error(unreadableSkillFile);
  }
  return markdown;
}

export async function readSkillMarketPackage(id: string, path: string) {
  const response = await fetchSkillMarketAsset(id, path);
  const bytes = new Uint8Array(await response.arrayBuffer());
  // An importable skill package starts with a ZIP local file header (PK\x03\x04).
  if (bytes[0] !== 0x50 || bytes[1] !== 0x4b || bytes[2] !== 0x03 || bytes[3] !== 0x04) {
    throw new Error(unreadableSkillFile);
  }
  return bytes;
}
