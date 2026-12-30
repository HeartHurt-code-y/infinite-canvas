import { useMemo } from "react";
import { toast } from "../../lib/toast";
import { updateCreateArchive, useCreateArchive } from "./createArchive";
import { resolveCreateReferenceSrc } from "./CreateReferenceImage";
import {
  AGENT_REFERENCE_LIMITS,
  AGENT_SKILL_CATALOG,
  agentSubjectReferenceId,
  type AgentPreferences,
  type AgentSkill,
  type AgentSubject,
  type CustomAgentSkill,
} from "./createAgentModel";
import type { SeedreamSubject } from "./CreateSeedreamSubjects";
import type { CreateReference } from "./useCreateSession";

export function agentReferenceLimit(counts: { image: number; video: number; audio: number; total: number }): string | null {
  const { image, video, audio, total } = counts;
  const limits = AGENT_REFERENCE_LIMITS;
  if (total > limits.maxResourceCount) return `参考素材最多 ${limits.maxResourceCount} 个，当前 ${total} 个。`;
  if (image > limits.maxImageCount) return `图片参考最多 ${limits.maxImageCount} 张，当前 ${image} 张。`;
  if (video > limits.maxVideoCount) return `视频参考最多 ${limits.maxVideoCount} 个，当前 ${video} 个。`;
  if (audio > limits.maxAudioCount) return `音频参考最多 ${limits.maxAudioCount} 个，当前 ${audio} 个。`;
  return null;
}

export function useCreateAgent(library: readonly SeedreamSubject[]) {
  const { archive, loaded } = useCreateArchive();
  const skills = useMemo<readonly AgentSkill[]>(() => [
    ...AGENT_SKILL_CATALOG,
    ...archive.agentSkills.map(skill => ({ ...skill, official: false, tags: [] })),
  ], [archive.agentSkills]);
  const subjects = useMemo<readonly (AgentSubject & { readonly references: readonly CreateReference[] })[]>(() => library.flatMap(subject => {
    const first = subject.references[0];
    if (!first) return [];
    const thumbnail = first.mediaType === "image"
      ? (resolveCreateReferenceSrc(first) ?? undefined)
      : (first.previewUrl ?? undefined);
    return [{
      subjectId: subject.id, dataId: "local", referenceId: agentSubjectReferenceId(subject.id, "local"),
      name: subject.name, type: first.mediaType, category: subject.category,
      references: subject.references,
      ...(thumbnail ? { thumbnailUrl: thumbnail } : {}),
    }];
  }), [library]);

  function updatePreferences(update: (previous: AgentPreferences) => AgentPreferences) {
    return updateCreateArchive(previous => ({ ...previous, agentPreferences: update(previous.agentPreferences) }))
      .catch(() => { toast.error("无法保存创作设置。"); });
  }

  function saveSkill(skill: CustomAgentSkill) {
    return updateCreateArchive(previous => ({ ...previous, agentSkills: previous.agentSkills.some(item => item.id === skill.id)
      ? previous.agentSkills.map(item => item.id === skill.id ? skill : item)
      : [...previous.agentSkills, skill] }));
  }

  function deleteSkill(id: string) {
    return updateCreateArchive(previous => ({ ...previous, agentSkills: previous.agentSkills.filter(item => item.id !== id) }));
  }

  return {
    loaded, skills, customSkills: archive.agentSkills, saveSkill, deleteSkill,
    subjects,
    preferences: archive.agentPreferences,
    updatePreferences,
  };
}
