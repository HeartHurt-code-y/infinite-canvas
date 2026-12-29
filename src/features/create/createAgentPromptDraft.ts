import { type AgentPromptContent, type AgentReferenceInfo, type AgentSubject } from "./createAgentModel";
import { referenceTargetOf, type CreateRecord, type CreateReference } from "./useCreateSession";

type SkillContent = Extract<AgentPromptContent, { type: "skill" }>;
type SubjectContent = Extract<AgentPromptContent, { type: "subject" }>;

export interface CreatePromptDraft {
  readonly contents: readonly AgentPromptContent[];
  readonly references: readonly CreateReference[];
  readonly subjectSnapshots: ReadonlyMap<string, readonly CreateReference[]>;
}

export const EMPTY_CREATE_PROMPT_DRAFT: CreatePromptDraft = {
  contents: [],
  references: [],
  subjectSnapshots: new Map(),
};

export interface AgentReferenceOption {
  readonly resourceId: string;
  readonly label: string;
  readonly reference: CreateReference;
}

const mediaLabels = { image: "图片", video: "视频", audio: "音频" } as const;

export function agentReferenceKey(reference: CreateReference): string {
  return JSON.stringify(referenceTargetOf(reference));
}

export function numberAgentReferences(references: readonly CreateReference[]): AgentReferenceOption[] {
  const positions = { image: 0, video: 0, audio: 0 };
  const seen = new Set<string>();
  return references.flatMap(reference => {
    const resourceId = agentReferenceKey(reference);
    if (seen.has(resourceId)) return [];
    seen.add(resourceId);
    const type = reference.mediaType;
    return [{ resourceId, reference, label: `${mediaLabels[type]}${++positions[type]}` }];
  });
}

export function agentPromptText(
  contents: readonly AgentPromptContent[],
  options: readonly AgentReferenceOption[],
  subjects: "name" | "mention" | "omit",
): string {
  const labels = new Map(options.map(option => [option.resourceId, option.label]));
  return contents.map(part => {
    switch (part.type) {
      case "text": return part.text;
      case "reference-resource": {
        const label = labels.get(part.resourceId);
        return label ? `@${label}` : "";
      }
      case "subject": return subjects === "omit" ? "" : subjects === "name" ? part.name : `@${part.name}`;
      case "skill": return "";
    }
  }).join("");
}

export function agentSkillOffset(
  contents: readonly AgentPromptContent[],
  options: readonly AgentReferenceOption[],
  subjects: "omit" | "mention",
): number {
  const index = contents.findIndex(part => part.type === "skill");
  return index < 0 ? 0 : agentPromptText(contents.slice(0, index), options, subjects).length;
}

export function agentDraftWithContents(draft: CreatePromptDraft, contents: readonly AgentPromptContent[]): CreatePromptDraft {
  const present = new Set(draft.references.map(agentReferenceKey));
  return { ...draft, contents: contents.filter(part => part.type !== "reference-resource" || present.has(part.resourceId)) };
}

export function agentDraftWithText(draft: CreatePromptDraft, text: string): CreatePromptDraft {
  const options = numberAgentReferences(draft.references);
  const skill = draft.contents.find(part => part.type === "skill");
  const offset = agentSkillOffset(draft.contents, options, "omit");
  return {
    ...draft,
    contents: [
      ...textWithSkill(text, skill, offset, []),
      ...draft.contents.filter(part => part.type === "subject"),
    ],
  };
}

export function agentDraftWithSubjects(draft: CreatePromptDraft, selected: readonly AgentSubject[]): CreatePromptDraft {
  const keep = new Set(selected.map(subject => subject.referenceId));
  const contents = draft.contents.filter(part => part.type !== "subject" || keep.has(part.id));
  const current = new Set(contents.flatMap(part => part.type === "subject" ? [part.id] : []));
  for (const subject of selected) {
    if (!current.has(subject.referenceId)) {
      contents.push({ type: "subject", id: subject.referenceId, name: subject.name });
    }
  }
  return { ...draft, contents };
}

export function agentDraftSubjects(contents: readonly AgentPromptContent[]): SubjectContent[] {
  const subjects = new Map<string, SubjectContent>();
  for (const part of contents) {
    if (part.type === "subject" && !subjects.has(part.id)) subjects.set(part.id, part);
  }
  return [...subjects.values()];
}

export function buildAgentReferenceSubmission(
  contents: readonly AgentPromptContent[],
  options: readonly AgentReferenceOption[],
  subjects: ReadonlyMap<string, readonly CreateReference[]>,
) {
  const references = options.map(option => option.reference);
  const indices = new Map(options.map((option, index) => [option.resourceId, index + 1]));
  const labels = new Map(options.map(option => [option.resourceId, option.label]));
  const referenceInfo: AgentReferenceInfo[] = [];
  const promptContents = contents.flatMap((part): AgentPromptContent[] => {
    if (part.type === "reference-resource") {
      const index = indices.get(part.resourceId);
      const label = labels.get(part.resourceId);
      if (index === undefined || label === undefined) return [];
      // 请求中的编号可用于还原附件身份，也避免把本地路径当成提示词的一部分。
      const id = `resource-${index}`;
      referenceInfo.push({ type: part.type, id, name: `@${label}`, inputIndices: [index] });
      return [{ ...part, resourceId: id }];
    }
    if (part.type === "subject") {
      const inputs = subjects.get(part.id) ?? [];
      const inputIndices = inputs.map(reference => {
        const key = agentReferenceKey(reference);
        const existing = indices.get(key);
        if (existing !== undefined) return existing;
        references.push(reference);
        indices.set(key, references.length);
        return references.length;
      });
      referenceInfo.push({
        type: part.type, id: part.id, name: part.name, inputIndices: [...new Set(inputIndices)],
      });
    }
    return [part];
  });
  return {
    references,
    request: {
      prompt: agentPromptText(contents, options, "mention"),
      input: agentPromptText(contents, options, "name").trim(),
      promptContents,
      referenceInfo,
      attachmentCount: options.length,
    },
  };
}

export function restoreCreatePromptDraft(record: Pick<CreateRecord, "prompt" | "references" | "agentRequest">): CreatePromptDraft {
  const saved = record.agentRequest;
  if (!saved?.promptContents || !saved.referenceInfo || saved.attachmentCount === undefined) {
    const references = saved?.userReferenceCount === undefined
      ? record.references : record.references.slice(0, saved.userReferenceCount);
    const skill = saved?.skill?.mode === "manual"
      ? { type: "skill" as const, id: saved.skill.id, displayName: saved.skill.name } : undefined;
    return {
      ...EMPTY_CREATE_PROMPT_DRAFT, references,
      contents: textWithSkill(record.prompt, skill, saved?.skill?.mode === "manual" ? saved.skill.offset : 0,
        saved ? numberAgentReferences(references) : []),
    };
  }

  const references = record.references.slice(0, saved.attachmentCount);
  const resourceIds = new Map<string, string>();
  const subjectSnapshots = new Map<string, readonly CreateReference[]>();
  for (const binding of saved.referenceInfo) {
    const inputs = binding.inputIndices.flatMap(index => {
      const reference = record.references[index - 1];
      return reference ? [reference] : [];
    });
    if (binding.type === "subject") subjectSnapshots.set(binding.id, inputs);
    else if (inputs[0]) resourceIds.set(binding.id, agentReferenceKey(inputs[0]));
  }
  const contents = saved.promptContents.map(part => {
    if (part.type !== "reference-resource") return part;
    const resourceId = resourceIds.get(part.resourceId);
    if (resourceId) return { ...part, resourceId };
    const label = saved.referenceInfo?.find(binding => binding.id === part.resourceId)?.name ?? "";
    return { type: "text" as const, text: label };
  });
  return agentDraftWithContents({ contents, references, subjectSnapshots }, contents);
}

function textWithSkill(
  text: string, skill: SkillContent | undefined, offset: number, options: readonly AgentReferenceOption[],
): AgentPromptContent[] {
  const byLabel = new Map(options.map(option => [option.label, option]));
  const parts: AgentPromptContent[] = [];
  const append = (value: string) => {
    let cursor = 0;
    for (const match of value.matchAll(/@(图片|视频|音频)\d+/gu)) {
      const option = byLabel.get(match[0].slice(1));
      if (!option) continue;
      if (match.index > cursor) parts.push({ type: "text", text: value.slice(cursor, match.index) });
      parts.push({ type: "reference-resource", resourceId: option.resourceId, mediaType: option.reference.mediaType });
      cursor = match.index + match[0].length;
    }
    if (cursor < value.length) parts.push({ type: "text", text: value.slice(cursor) });
  };
  if (skill) {
    append(text.slice(0, offset));
    parts.push(skill);
    append(text.slice(offset));
  } else append(text);
  return parts;
}
