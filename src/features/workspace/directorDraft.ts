import * as v from "valibot";
import { customAgentSkillSchema } from "../create/createAgentModel";
import { bundledSkillSchema } from "../create/createSkillMarketData";
import { directorRoleBindingSchema } from "./directorRoleCatalog";
import type { DirectorSkill } from "./directorSkills";
import { directorMaterialReferenceSchema, directorMaterialSchema } from "./screenplayCreation";
import { directorIntentSchema, scriptSettingsSchema, type DirectorMediaModelOption, type DirectorScriptSettings, type DirectorTurn } from "./tvDirector";

const attachmentSchema = v.object({
  id: v.string(), name: v.string(), file: v.optional(directorMaterialSchema),
  reference: v.optional(directorMaterialReferenceSchema),
  nodeKey: v.optional(v.string()), selection: v.optional(v.string()), contextLabel: v.optional(v.string()),
});
const mediaSchema = v.object({
  providerId: v.string(), modelDefinitionId: v.string(), remoteModelId: v.string(), label: v.string(),
  providerName: v.string(), kind: v.picklist(["image", "video"]), capabilities: v.optional(v.array(v.string())),
});
const referenceSchema = v.variant("kind", [
  v.object({ kind: v.literal("attachment"), attachment: attachmentSchema }),
  v.object({ kind: v.literal("model"), model: mediaSchema }),
  v.object({ kind: v.literal("workflow") }),
  v.object({ kind: v.literal("script-settings"), label: v.string() }),
]);
const selectedSkillSchema = v.custom<DirectorSkill>(value => {
  if (typeof value !== "object" || value == null || !("source" in value)) return false;
  if (value.source === "catalog") return v.is(bundledSkillSchema, value);
  if (value.source === "library") return v.is(customAgentSkillSchema, value);
  return value.source === "role" && v.is(directorRoleBindingSchema, value);
});
const scriptPresetSchema = v.object({
  presetKey: v.nullable(v.string()), genreKey: v.string(), fusionKey: v.string(), customGenre: v.string(),
  customFusion: v.string(), fields: v.record(v.string(), v.array(v.string())), episodes: v.string(),
  structure: v.string(), customStyle: v.string(), styleImage: v.nullable(directorMaterialSchema),
});
const draftSchema = v.object({
  message: v.array(v.union([v.string(), referenceSchema])),
  attachments: v.array(attachmentSchema), chosenMedia: v.array(mediaSchema),
  selectedSkill: v.nullable(selectedSkillSchema),
  scriptDraft: v.nullable(v.object({ value: scriptPresetSchema, settings: scriptSettingsSchema })),
  intent: directorIntentSchema, roleCreation: v.boolean(), useCanvas: v.boolean(), optimizingShots: v.boolean(),
  skillCreation: v.optional(v.boolean()),
  chosenModel: v.string(), chosenScriptModel: v.string(),
  screenplaySession: v.optional(v.boolean()),
});

export type DirectorAttachment = v.InferOutput<typeof attachmentSchema>;
export type DirectorInlineReference = v.InferOutput<typeof referenceSchema>;
export type DirectorMessage = readonly (string | DirectorInlineReference)[];
type StoredDraft = v.InferOutput<typeof draftSchema>;
export type DirectorDraft = Omit<StoredDraft, "message" | "attachments" | "chosenMedia" | "scriptDraft"> & {
  readonly message: DirectorMessage;
  readonly attachments: readonly DirectorAttachment[];
  readonly chosenMedia: readonly DirectorMediaModelOption[];
  readonly scriptDraft: { readonly value: import("./TvDirectorScriptPresetDialog").DirectorPresetDraft;
    readonly settings: DirectorScriptSettings } | null;
};

export const DIRECTOR_MESSAGE_LIMIT = 12000;
export const DIRECTOR_WORKFLOW_LABEL = "当前工作流";

export function directorReferenceLabel(reference: DirectorInlineReference) {
  if (reference.kind === "workflow") return DIRECTOR_WORKFLOW_LABEL;
  if (reference.kind === "script-settings") return reference.label;
  return reference.kind === "attachment" ? reference.attachment.name : reference.model.label;
}

export function directorMessageText(message: DirectorMessage) {
  return message.map(part => typeof part === "string" ? part : part.kind === "script-settings" ? "" : `@${directorReferenceLabel(part)}`).join("");
}

export function emptyDirectorDraft(lastTurn?: DirectorTurn, roleAlreadySaved = false): DirectorDraft {
  return {
    message: [], attachments: [], chosenMedia: [], selectedSkill: null, scriptDraft: null,
    intent: lastTurn?.intent ?? (lastTurn?.scriptOriginal ? "script_original" : "omni"),
    roleCreation: lastTurn?.roleCreation === true && !roleAlreadySaved,
    skillCreation: lastTurn?.skillCreation === true,
    useCanvas: false, optimizingShots: false, chosenModel: "", chosenScriptModel: "",
    ...(lastTurn?.screenplay ? { screenplaySession: true } : {}),
  };
}

const screenplaySessionDrafts = new Map<string, Readonly<Record<string, DirectorDraft>>>();

export function readDirectorDrafts(key: string, threadIds: ReadonlySet<string>): Record<string, DirectorDraft> {
  const session = Object.fromEntries(Object.entries(screenplaySessionDrafts.get(key) ?? {}).filter(([id]) => threadIds.has(id)));
  try {
    const saved: unknown = JSON.parse(localStorage.getItem(key) ?? "null");
    if (typeof saved !== "object" || saved == null || !("version" in saved) || saved.version !== 1 ||
        !("drafts" in saved) || typeof saved.drafts !== "object" || saved.drafts == null) return session;
    const stored = Object.fromEntries(Object.entries(saved.drafts).flatMap(([id, value]) => {
      if (!threadIds.has(id)) return [];
      const result = v.safeParse(draftSchema, value);
      return result.success ? [[id, result.output]] : [];
    }));
    return { ...stored, ...session };
  } catch {
    return session;
  }
}

export function writeDirectorDrafts(key: string, drafts: Readonly<Record<string, DirectorDraft>>) {
  const entries = Object.entries(drafts);
  const session = entries.filter(([, draft]) => draft.screenplaySession);
  if (session.length) screenplaySessionDrafts.set(key, Object.fromEntries(session));
  else screenplaySessionDrafts.delete(key);
  localStorage.setItem(key, JSON.stringify({ version: 1, drafts: Object.fromEntries(entries.filter(([, draft]) => !draft.screenplaySession)) }));
}
