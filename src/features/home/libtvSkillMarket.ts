import * as v from "valibot";
import { invokeDesktop, invokeDesktopVoid } from "../../lib/ipc";
import type { CustomAgentSkill } from "../create/createAgentModel";
import {
  bundledSkillSchema,
  readSkillMarketMarkdown,
  readSkillMarketPackage,
  skillMarketAsset,
  type MarketSkill,
} from "../create/createSkillMarketData";
import { readCreateSkillPackage, skillPackageDisplayPath } from "../create/createSkillPackages";
import type { DirectorSkill } from "../workspace/directorSkills";

export interface LibtvSkillTag {
  readonly id: number;
  readonly label: string;
  readonly code?: string;
}

export interface LibtvSkillSummary {
  readonly templateUuid: string;
  readonly skillUuid: string;
  readonly skillKey: string;
  readonly name: string;
  readonly description: string;
  readonly resultType: number;
  readonly coverUrl?: string;
  readonly version?: string;
  readonly categoryLabel?: string;
  readonly showMarkdown: boolean;
}

export interface LibtvSkillFile {
  readonly path: string;
  readonly label?: string;
  readonly content: string;
  readonly contentType?: string;
  readonly unloaded?: boolean;
}

export interface LibtvSkillExample {
  readonly kind: "image" | "video" | "audio" | "text";
  readonly path: string;
  readonly url: string;
}

export interface LibtvSkillDetail {
  readonly templateUuid: string;
  readonly skillUuid: string;
  readonly skillKey: string;
  readonly name: string;
  readonly description: string;
  readonly resultType: number;
  readonly coverUrl?: string;
  readonly categoryLabel?: string;
  readonly showMarkdown?: boolean;
  readonly useScenario?: string;
  readonly inputType?: string;
  readonly outputContent?: string;
  readonly showcaseUrl?: string;
  readonly showcaseKind?: "image" | "video";
  readonly examples?: readonly LibtvSkillExample[];
  readonly markdownContent: string;
  readonly skillFiles: readonly LibtvSkillFile[];
  readonly primarySkillFilePath?: string;
  readonly localPackagePath?: string;
  readonly localPackageId?: string;
}

export const skillPackageFileSchema = v.object({
  path: v.string(),
  size: v.number(),
});

export const skillPackageContentsSchema = v.object({
  root: v.string(),
  files: v.array(skillPackageFileSchema),
});

export const importedSkillPackageSchema = v.object({
  packageId: v.pipe(v.string(), v.uuid()),
  fileName: v.string(),
  definition: v.string(),
});

/** 仅当开头 `---` 与首个结束 `---` 之间至少存在一行 YAML 键值 (`key:`) 时才剥离 frontmatter。 */
export function stripMarkdownFrontmatter(markdown: string): string {
  const normalized = markdown.replace(/^\uFEFF/, "").replace(/\r\n?/g, "\n");
  const match = /^---[ \t]*\n([\s\S]*?)\n---[ \t]*(?:\n|$)/.exec(normalized);
  if (!match) return markdown;
  const header = match[1] ?? "";
  const hasYamlKey = header.split("\n").some((line) => /^[A-Za-z_][A-Za-z0-9_-]*[ \t]*:/.test(line));
  if (!hasYamlKey) return markdown;
  return normalized.slice(match[0].length).trimStart();
}

export function importLocalSkillDirectory(path: string) {
  return invokeDesktop("import_create_skill_directory", importedSkillPackageSchema, { path });
}

export function readLocalSkillPackageFile(packageId: string, path: string) {
  return invokeDesktop("read_create_skill_package_file", v.string(), { packageId, path });
}

export function revealLocalSkillPackage(packageId: string) {
  return invokeDesktopVoid("reveal_create_skill_package", { packageId });
}

export function exportLocalSkillPackage(input: {
  readonly packageId?: string | undefined;
  readonly name: string;
  readonly description: string;
  readonly instructions: string;
  readonly targetPath: string;
}) {
  return invokeDesktopVoid("export_create_skill_package", {
    packageId: input.packageId ?? null,
    name: input.name,
    description: input.description,
    instructions: input.instructions,
    targetPath: input.targetPath,
  });
}

export function readLibtvSkillExampleText(templateUuid: string, path: string, signal?: AbortSignal) {
  return readSkillMarketMarkdown(localSkillKey(templateUuid), path, signal);
}

export async function lookupLocalMarketSkill(templateUuid: string, signal?: AbortSignal): Promise<MarketSkill | null> {
  const index = await getLocalSkillIndex();
  assertNotAborted(signal);
  return index.skillById.get(localSkillKey(templateUuid)) ?? null;
}

export async function buildDirectorSkillForSummary(
  summary: LibtvSkillSummary,
  installed?: CustomAgentSkill,
): Promise<DirectorSkill> {
  if (installed) {
    return { ...installed, source: "library" };
  }
  const market = await lookupLocalMarketSkill(summary.templateUuid);
  if (!market) throw new Error("未在内置技能库中找到该技能");
  return { ...market, source: "catalog" };
}

export async function resolveLocalSkillDetail(skill: CustomAgentSkill): Promise<LibtvSkillDetail> {
  const baseFiles: LibtvSkillFile[] = [{ path: "SKILL.md", content: skill.instructions }];
  let skillFiles: LibtvSkillFile[] = baseFiles;
  let primarySkillFilePath = "SKILL.md";
  if (skill.packageId) {
    try {
      const contents = await readCreateSkillPackage(skill.packageId);
      const extras: LibtvSkillFile[] = [];
      let foundPrimary: string | undefined;
      for (const file of contents.files) {
        const displayPath = skillPackageDisplayPath(skill.id, file.path);
        if (!foundPrimary && /(?:^|[\\/])SKILL\.md$/i.test(file.path)) {
          foundPrimary = file.path;
          extras.unshift({ path: file.path, label: displayPath, content: skill.instructions });
        } else {
          extras.push({ path: file.path, label: displayPath, content: "", unloaded: true });
        }
      }
      if (extras.length > 0) {
        skillFiles = extras;
        primarySkillFilePath = foundPrimary ?? extras[0]?.path ?? "SKILL.md";
      }
    } catch {
      // 技能包缺失时仍保留已持久化的 SKILL.md 正文。
    }
  }
  return {
    templateUuid: skill.id,
    skillUuid: skill.id,
    skillKey: skill.id,
    name: skill.name,
    description: skill.description,
    resultType: 1,
    categoryLabel: skill.packageId ? "完整技能包" : "本地技能",
    showMarkdown: true,
    markdownContent: skill.instructions,
    skillFiles,
    primarySkillFilePath,
    ...(skill.packageId ? { localPackageId: skill.packageId } : {}),
  };
}

export interface LibtvSkillPage {
  readonly items: readonly LibtvSkillSummary[];
  readonly total: number;
  readonly hasMore: boolean;
}

// 与 public/create-libtv-skills/catalog.json 初始分组保持一致，避免首帧闪烁。
export const INITIAL_LIBTV_SKILL_TAGS: readonly LibtvSkillTag[] = [
  { id: 4008, label: "推荐" },
  { id: 4000, label: "专业影视" },
  { id: 4001, label: "商业广告" },
  { id: 4002, label: "短剧漫剧" },
  { id: 4003, label: "动漫游戏" },
  { id: 4004, label: "音乐MV" },
  { id: 4005, label: "自媒体创作" },
  { id: 4006, label: "通用技能" },
  { id: 4007, label: "发现" },
];

export interface LocalSkillIndex {
  readonly tags: readonly LibtvSkillTag[];
  readonly groupSkillIds: ReadonlyMap<number, readonly string[]>;
  readonly skills: readonly MarketSkill[];
  readonly skillById: ReadonlyMap<string, MarketSkill>;
  readonly categoryBySkillId: ReadonlyMap<string, string>;
  readonly briefOnlyIds: ReadonlySet<string>;
}

const LOCAL_KIND_RESULT_TYPE: Readonly<Record<string, number>> = {
  text: 1,
  image: 2,
  video: 3,
  audio: 4,
};

const LOCAL_KIND_SEARCH_LABEL: Readonly<Record<string, string>> = {
  text: "文本",
  image: "图片",
  video: "视频",
  audio: "音频",
};

let localCatalogIndexPromise: Promise<LocalSkillIndex> | null = null;

export const localCatalogSchema = v.object({
  groups: v.array(v.object({ id: v.string(), label: v.string(), skillIds: v.array(v.string()) })),
  skills: v.array(bundledSkillSchema),
});

export function buildLocalSkillIndex(
  catalog: v.InferOutput<typeof localCatalogSchema>,
  briefOnlyIds: ReadonlySet<string> = new Set(),
): LocalSkillIndex {
  const tags: LibtvSkillTag[] = [];
  const groupSkillIds = new Map<number, readonly string[]>();
  const categoryBySkillId = new Map<string, string>();
  const skillById = new Map<string, MarketSkill>();
  for (const skill of catalog.skills) {
    skillById.set(skill.id, skill);
  }
  for (const group of catalog.groups) {
    if (group.id === "all") continue;
    const numericId = Number(group.id);
    if (Number.isInteger(numericId) && numericId > 0) {
      tags.push({ id: numericId, label: group.label });
      groupSkillIds.set(numericId, group.skillIds);
    }
    if (group.id !== "4008" && group.id !== "4007") {
      for (const skillId of group.skillIds) {
        if (!categoryBySkillId.has(skillId)) categoryBySkillId.set(skillId, group.label);
      }
    }
  }
  return { tags, groupSkillIds, skills: catalog.skills, skillById, categoryBySkillId, briefOnlyIds };
}

async function fetchLocalSkillIndex(): Promise<LocalSkillIndex> {
  const response = await fetch("/create-libtv-skills/catalog.json");
  if (!response.ok) throw new Error("无法读取随应用提供的技能目录。");
  const raw: unknown = await response.json();
  // 在 valibot 解析前提取 showMarkdown: false，避免未改动 createSkillMarketData.ts 时被剥离。
  const briefOnlyIds = new Set<string>();
  const rawSkills = raw && typeof raw === "object" && Array.isArray((raw as { skills?: unknown }).skills)
    ? (raw as { skills: readonly unknown[] }).skills
    : [];
  for (const entry of rawSkills) {
    if (entry && typeof entry === "object" && (entry as { showMarkdown?: unknown }).showMarkdown === false) {
      const id = (entry as { id?: unknown }).id;
      if (typeof id === "string") briefOnlyIds.add(id);
    }
  }
  return buildLocalSkillIndex(v.parse(localCatalogSchema, raw), briefOnlyIds);
}

function getLocalSkillIndex(): Promise<LocalSkillIndex> {
  // 不把单次调用的 signal 透传给共享缓存，避免并发切换分类时误取消。
  if (!localCatalogIndexPromise) {
    localCatalogIndexPromise = fetchLocalSkillIndex()
      .catch((error: unknown) => {
        localCatalogIndexPromise = null;
        throw error;
      });
  }
  return localCatalogIndexPromise;
}

function assertNotAborted(signal?: AbortSignal) {
  if (signal?.aborted) {
    throw signal.reason ?? new DOMException("The operation was aborted.", "AbortError");
  }
}

function localTemplateUuid(id: string) {
  return id.replace(/^libtv:/i, "");
}

function localSkillKey(id: string) {
  const normalized = id.trim().toLowerCase();
  return normalized.startsWith("libtv:") ? normalized : "libtv:" + normalized;
}

function summaryFromLocalSkill(skill: MarketSkill, index: LocalSkillIndex): LibtvSkillSummary {
  const categoryLabel = index.categoryBySkillId.get(skill.id);
  const coverUrl = skill.cover ? skillMarketAsset(skill.id, skill.cover) : undefined;
  return {
    templateUuid: localTemplateUuid(skill.id),
    skillUuid: localTemplateUuid(skill.id),
    skillKey: skill.slug ?? "",
    name: skill.name,
    description: skill.description,
    resultType: skill.kind ? (LOCAL_KIND_RESULT_TYPE[skill.kind] ?? 1) : 1,
    ...(coverUrl ? { coverUrl } : {}),
    ...(categoryLabel ? { categoryLabel } : {}),
    showMarkdown: skill.definition !== null && !index.briefOnlyIds.has(skill.id),
  };
}

/** showMarkdown=false 的条目只公开简介与案例，详情不下发完整技能正文。 */
export function hasLibtvSkillContent(detail: LibtvSkillDetail) {
  if (detail.showMarkdown === false) return false;
  return detail.skillFiles.some((file) => /(?:^|[\\/])SKILL\.md$/i.test(file.path))
    || detail.markdownContent.trim().length > 0;
}

/** 未公开完整正文的技能，用详情公开的介绍字段组成可用说明。 */
export function libtvSkillBriefInstructions(detail: LibtvSkillDetail) {
  const sections: string[] = [];
  const description = detail.description.trim();
  const useScenario = detail.useScenario?.trim();
  const inputType = detail.inputType?.trim();
  const outputContent = detail.outputContent?.trim();
  if (description) sections.push(`介绍：${description}`);
  if (useScenario) sections.push(`使用场景：${useScenario}`);
  if (inputType) sections.push(`如何使用：${inputType}`);
  if (outputContent) sections.push(`产出内容：${outputContent}`);
  if (!sections.length) return "";
  return [
    `请按「${detail.name.trim() || "该技能"}」的公开说明协助用户完成创作。`,
    ...sections,
    "资料没有说明的细节，请向用户确认，不要编造。",
  ].join("\n\n");
}

export async function fetchLocalLibtvSkillTags(signal?: AbortSignal): Promise<readonly LibtvSkillTag[]> {
  const index = await getLocalSkillIndex();
  assertNotAborted(signal);
  return index.tags.length > 0 ? index.tags : INITIAL_LIBTV_SKILL_TAGS;
}

export function queryLocalSkillPage(
  index: LocalSkillIndex,
  input: {
    readonly page: number;
    readonly pageSize: number;
    readonly categoryId?: number | null;
    readonly query?: string;
  },
): LibtvSkillPage {
  const searchWords = (input.query ?? "").trim().toLowerCase().split(/\s+/).filter(Boolean);
  let candidates: readonly MarketSkill[];
  if (searchWords.length > 0) {
    candidates = index.skills.filter((skill) => {
      const kindLabel = skill.kind ? LOCAL_KIND_SEARCH_LABEL[skill.kind] : undefined;
      const corpus = [
        skill.name,
        skill.description,
        skill.slug ? "/" + skill.slug : undefined,
        skill.scenario,
        skill.input,
        skill.output,
        kindLabel,
      ].filter((part): part is string => Boolean(part)).join("\n").toLowerCase();
      return searchWords.every((word) => corpus.includes(word));
    });
  } else if (input.categoryId) {
    const ids = index.groupSkillIds.get(input.categoryId);
    candidates = ids
      ? ids.flatMap((id) => {
        const match = index.skillById.get(id);
        return match ? [match] : [];
      })
      : [];
  } else {
    candidates = index.skills;
  }
  const pageSize = Math.max(1, input.pageSize);
  const page = Math.max(1, input.page);
  const start = (page - 1) * pageSize;
  const slice = candidates.slice(start, start + pageSize);
  return {
    items: slice.map((skill) => summaryFromLocalSkill(skill, index)),
    total: candidates.length,
    hasMore: start + slice.length < candidates.length,
  };
}

export async function fetchLocalLibtvSkillPage(input: {
  readonly page: number;
  readonly pageSize: number;
  readonly categoryId?: number | null;
  readonly query?: string;
}, signal?: AbortSignal): Promise<LibtvSkillPage> {
  const index = await getLocalSkillIndex();
  assertNotAborted(signal);
  return queryLocalSkillPage(index, input);
}

export async function fetchLocalLibtvSkillDetail(templateUuid: string, signal?: AbortSignal): Promise<LibtvSkillDetail> {
  const index = await getLocalSkillIndex();
  assertNotAborted(signal);
  const skill = index.skillById.get(localSkillKey(templateUuid));
  if (!skill) throw new Error("未在内置技能库中找到该技能");
  const definition = skill.definition;
  const showMarkdown = definition !== null && !index.briefOnlyIds.has(skill.id);
  let skillFiles: LibtvSkillFile[] = [];
  let markdownContent = "";
  let primarySkillFilePath: string | undefined;
  let localPackagePath: string | undefined;
  if (!showMarkdown || !definition) {
    // 仅公开简介的技能不下发完整正文，详情页直接展示公开简介字段。
  } else if (definition.endsWith(".zip")) {
    localPackagePath = definition;
    try {
      const [{ unzipSync }, bytes] = await Promise.all([
        import("fflate"),
        readSkillMarketPackage(skill.id, definition),
      ]);
      assertNotAborted(signal);
      const decoder = new TextDecoder("utf-8", { fatal: true });
      const entries = unzipSync(bytes);
      for (const [entryPath, content] of Object.entries(entries)) {
        if (!entryPath || entryPath.endsWith("/") || !/\.md$/i.test(entryPath)) continue;
        try {
          skillFiles.push({ path: entryPath, content: decoder.decode(content) });
        } catch {
          // 跳过无法按 UTF-8 解码的包内文件。
        }
      }
      skillFiles.sort((left, right) => {
        const leftIsRoot = /^SKILL\.md$/i.test(left.path) ? 0 : 1;
        const rightIsRoot = /^SKILL\.md$/i.test(right.path) ? 0 : 1;
        return leftIsRoot - rightIsRoot || left.path.localeCompare(right.path);
      });
    } catch (reason) {
      assertNotAborted(signal);
      // 解包预览失败时退回目录提供的 primary Markdown。
      if (skill.primary) {
        const text = await readSkillMarketMarkdown(skill.id, skill.primary, signal);
        skillFiles = [{ path: "SKILL.md", content: text }];
      } else {
        throw reason;
      }
    }
    const primary = skillFiles.find((file) => /(?:^|[\\/])SKILL\.md$/i.test(file.path)) ?? skillFiles[0];
    if (primary) {
      primarySkillFilePath = primary.path;
      markdownContent = primary.content;
    } else if (skill.primary) {
      markdownContent = await readSkillMarketMarkdown(skill.id, skill.primary, signal);
      skillFiles = [{ path: "SKILL.md", content: markdownContent }];
      primarySkillFilePath = "SKILL.md";
    }
  } else if (definition) {
    markdownContent = await readSkillMarketMarkdown(skill.id, definition, signal);
    skillFiles = [{ path: "SKILL.md", content: markdownContent }];
    primarySkillFilePath = "SKILL.md";
  }
  const coverUrl = skill.cover ? skillMarketAsset(skill.id, skill.cover) : undefined;
  const categoryLabel = index.categoryBySkillId.get(skill.id);
  const examples: LibtvSkillExample[] = (skill.examples ?? []).map((entry) => ({
    kind: entry.kind,
    path: entry.path,
    url: skillMarketAsset(skill.id, entry.path),
  }));
  const firstVisualExample = examples.find((entry) => entry.kind === "video" || entry.kind === "image");
  const showcaseUrl = firstVisualExample?.url;
  const showcaseKind = firstVisualExample && (firstVisualExample.kind === "video" || firstVisualExample.kind === "image")
    ? firstVisualExample.kind
    : undefined;
  return {
    templateUuid: localTemplateUuid(skill.id),
    skillUuid: localTemplateUuid(skill.id),
    skillKey: skill.slug ?? "",
    name: skill.name,
    description: skill.description,
    resultType: skill.kind ? (LOCAL_KIND_RESULT_TYPE[skill.kind] ?? 1) : 1,
    ...(coverUrl ? { coverUrl } : {}),
    ...(categoryLabel ? { categoryLabel } : {}),
    showMarkdown,
    ...(skill.scenario ? { useScenario: skill.scenario } : {}),
    ...(skill.input ? { inputType: skill.input } : {}),
    ...(skill.output ? { outputContent: skill.output } : {}),
    ...(showcaseUrl && showcaseKind ? { showcaseUrl, showcaseKind } : {}),
    ...(examples.length > 0 ? { examples } : {}),
    markdownContent,
    skillFiles,
    ...(primarySkillFilePath ? { primarySkillFilePath } : {}),
    ...(localPackagePath ? { localPackagePath } : {}),
  };
}

export function summaryFromSkillDetail(detail: LibtvSkillDetail): LibtvSkillSummary {
  return {
    templateUuid: detail.templateUuid,
    skillUuid: detail.skillUuid,
    skillKey: detail.skillKey,
    name: detail.name,
    description: detail.description,
    resultType: detail.resultType,
    ...(detail.coverUrl ? { coverUrl: detail.coverUrl } : {}),
    ...(detail.categoryLabel ? { categoryLabel: detail.categoryLabel } : {}),
    showMarkdown: detail.showMarkdown !== false,
  };
}
