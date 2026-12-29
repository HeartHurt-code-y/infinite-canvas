import type { PromptReferenceInput } from "../../lib/backend";
import { isLibTvSkillId, type CustomAgentSkill } from "../create/createAgentModel";
import { readSkillMarketMarkdown, readSkillMarketPackage, type MarketSkill } from "../create/createSkillMarketData";
import { discardCreateSkillImport, importBundledCreateSkillPackage, loadAgentSkillResources } from "../create/createSkillPackages";
import type { DirectorRole } from "./directorRoleCatalog";

export function sanitizeSkillDraftName(raw: string, id: string) {
  if (isLibTvSkillId(id)) return raw.trim().slice(0, 30) || "技能";
  return raw.trim().replace(/[^\p{Script=Han}A-Za-z0-9-]+/gu, "-").replace(/^-+|-+$/g, "").slice(0, 30) || "自定义技能";
}

export function buildSkillFromDraft(
  skillDraft: { readonly name: string; readonly description: string; readonly instructions: string; readonly targetId?: string | undefined },
  existingSkills: readonly CustomAgentSkill[],
  editingSkillId: string | null,
  saveAsNew: boolean,
): CustomAgentSkill {
  const matchedExisting = !saveAsNew
    ? existingSkills.find(item => item.id === (skillDraft.targetId ?? editingSkillId ?? ""))
    : undefined;
  const id = matchedExisting ? matchedExisting.id : crypto.randomUUID();
  const rawName = saveAsNew ? `${skillDraft.name}-副本` : skillDraft.name;
  return {
    id,
    name: sanitizeSkillDraftName(rawName, id),
    description: skillDraft.description.trim().slice(0, 500),
    instructions: skillDraft.instructions.trim(),
    enabled: true,
    ...(matchedExisting?.packageId ? { packageId: matchedExisting.packageId } : {}),
  };
}

export type DirectorSkill =
  | ({ readonly source: "catalog" } & MarketSkill)
  | ({ readonly source: "library" } & CustomAgentSkill)
  | ({ readonly source: "role" } & DirectorRole);

export async function readDirectorSkillRules(skill: DirectorSkill, signal?: AbortSignal): Promise<string> {
  if (skill.source === "role") return skill.rules;
  if (skill.source === "library") {
    if (!skill.instructions.trim()) throw new Error("技能内容校验失败，无法使用。");
    return skill.instructions;
  }
  const path = skill.primary ?? skill.definition;
  if (!path?.endsWith(".md")) throw new Error("技能里没有可用的 SKILL.md 文件。");
  try {
    return (await readSkillMarketMarkdown(skill.id, path, signal)).trim();
  } catch (error) {
    if (error instanceof DOMException && error.name === "AbortError") throw error;
    throw new Error("技能暂时不可用，无法读取内置技能正文。");
  }
}

export async function prepareDirectorSkill(skill: DirectorSkill, input: string) {
  let temporaryPackage: string | undefined;
  const release = async () => {
    if (temporaryPackage) await discardCreateSkillImport(temporaryPackage).catch(() => undefined);
  };
  try {
    const rules = await readDirectorSkillRules(skill);
    if (!rules) throw new Error("技能正文为空，请选择有可用规则的 Skill。");
    if (skill.source === "catalog" && skill.definition?.endsWith(".zip")) {
      const bytes = await readSkillMarketPackage(skill.id, skill.definition);
      temporaryPackage = (await importBundledCreateSkillPackage(bytes)).packageId;
    }
    const packageId = temporaryPackage ?? (skill.source === "library" ? skill.packageId : undefined);
    let packageResources: Awaited<ReturnType<typeof loadAgentSkillResources>> | undefined;
    if (packageId) {
      try {
        packageResources = await loadAgentSkillResources(packageId, input, rules, skill.id);
      } catch (error) {
        const message = error instanceof Error ? error.message : String(error);
        if (/找不到|not found|enoent/i.test(message)) {
          throw new Error("这个技能的本地包已不在可用列表中，请在技能库重新导入。");
        }
        throw error;
      }
    }
    const references: PromptReferenceInput[] = (packageResources?.media ?? []).map(file => {
      if (file.kind !== "local_file" || !file.path) throw new Error("技能资源缺少可读取的本地文件。");
      return { target: { kind: "local_file", path: file.path, mediaType: file.mediaType }, displayName: file.name };
    });
    return {
      name: skill.name,
      rules,
      resources: packageResources?.context ?? "",
      referenceCount: packageResources?.files.length ?? 0,
      references,
      release,
    };
  } catch (error) {
    await release();
    throw error;
  }
}
