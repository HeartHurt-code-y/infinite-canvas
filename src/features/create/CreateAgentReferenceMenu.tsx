import { convertFileSrc } from "@tauri-apps/api/core";
import type { Ref } from "react";
import { Icon } from "../../components/Icon";
import { JimengIcon } from "./JimengIcon";
import { AGENT_COPY, type AgentPromptContent, type AgentSubject } from "./createAgentModel";
import type { AgentReferenceOption } from "./createAgentPromptDraft";
import { createReferenceDisplayName, type CreateReference } from "./useCreateSession";

export type AgentReferenceContent = Extract<AgentPromptContent, { type: "subject" | "reference-resource" }>;

export interface AgentReferenceChoice {
  readonly key: string;
  readonly content: AgentReferenceContent;
  readonly label: string;
  readonly detail?: string;
  readonly searchAliases?: readonly string[];
  readonly thumbnail?: string;
  readonly subject?: AgentSubject;
}

const categories = ["全部", "角色", "场景", "道具", "产品", "风格", "其他"];

export function agentReferencePreview(reference: CreateReference) {
  if (reference.previewUrl) return reference.previewUrl;
  return reference.kind === "local_file" && reference.path ? convertFileSrc(reference.path) : null;
}

export function agentReferenceChoices(
  references: readonly AgentReferenceOption[],
  subjects: readonly AgentSubject[],
  category: string,
  query: string,
): AgentReferenceChoice[] {
  const media = category === "全部" ? references.map(({ resourceId, label, reference }): AgentReferenceChoice => {
    const thumbnail = reference.mediaType === "image" ? agentReferencePreview(reference) : null;
    const title = createReferenceDisplayName(reference.name);
    return {
      key: `resource:${resourceId}`,
      content: { type: "reference-resource", resourceId, mediaType: reference.mediaType },
      label: title,
      ...(title !== reference.name ? { detail: reference.name.slice(title.length + 1).toUpperCase() } : {}),
      searchAliases: [label, reference.name],
      ...(thumbnail ? { thumbnail } : {}),
    };
  }) : [];
  const entities = subjects.filter(subject => category === "全部" || subject.category === category)
    .map((subject): AgentReferenceChoice => ({
      key: `subject:${subject.referenceId}`,
      content: { type: "subject", id: subject.referenceId, name: subject.name },
      label: subject.name,
      subject,
      ...(subject.thumbnailUrl ? { thumbnail: subject.thumbnailUrl } : {}),
    }));
  const normalized = query.toLocaleLowerCase();
  return [...media, ...entities].filter(choice =>
    [choice.label, ...(choice.searchAliases ?? [])].some(value => value.toLocaleLowerCase().includes(normalized)));
}

export function CreateAgentReferenceMenu({
  layerRef, listId, category, query, subjectCount, choices, activeIndex, onCategoryChange,
  onPick, onAddAssets, onCreateSubject, onEditSubject,
}: {
  readonly layerRef: Ref<HTMLDivElement>;
  readonly listId: string;
  readonly category: string;
  readonly query: string;
  readonly subjectCount: number;
  readonly choices: readonly AgentReferenceChoice[];
  readonly activeIndex: number;
  readonly onCategoryChange: (type: string) => void;
  readonly onPick: (choice: AgentReferenceChoice) => void;
  readonly onAddAssets: () => void;
  readonly onCreateSubject: () => void;
  readonly onEditSubject: (id: string) => void;
}) {
  return <div ref={layerRef} className="create-agent-subject-popup create-agent-reference-picker"
    role="dialog" aria-label="引用参考">
    <div className="create-agent-subject-tabs" role="group" aria-label="主体类型">
      {categories.map(type => <button type="button" key={type} aria-pressed={type === category}
        onClick={() => onCategoryChange(type)}>{type}</button>)}
    </div>
    <div id={listId} role="listbox" aria-label="引用候选" className="create-agent-subject-popup__list">
      {choices.map((choice, index) => <div key={choice.key} role="presentation" className="create-agent-subject-row">
        <button type="button" id={`${listId}-${index}`} role="option" aria-selected={index === activeIndex}
          className="create-agent-subject-option" onMouseDown={event => event.preventDefault()} onClick={() => onPick(choice)}>
          {choice.thumbnail ? <img className="create-agent-subject-option__thumb" src={choice.thumbnail} alt="" />
            : <span className="create-agent-subject-option__thumb create-agent-subject-option__thumb--empty" aria-hidden="true">
              {choice.subject ? choice.label.slice(0, 1) : <Icon name={
                choice.content.type === "reference-resource" && choice.content.mediaType === "audio" ? "waveform" : "image-square"
              } size="xs" />}
            </span>}
          <span className="create-agent-subject-option__name">{choice.label}</span>
          {choice.detail && <small title={choice.detail}>{choice.detail}</small>}
        </button>
        {choice.subject && <button type="button" className="create-agent-subject-more"
          aria-label={`编辑主体 ${choice.label}`} onClick={() => onEditSubject(choice.subject!.subjectId)}>
          <JimengIcon name="recordMore" size="0.875rem" />
        </button>}
      </div>)}
    </div>
    {choices.length === 0 && <p className="create-agent-reference-picker__empty">
      {query ? "没有匹配的引用" : subjectCount === 0 ? AGENT_COPY.subjectEmpty : "没有这个类型的主体"}
    </p>}
    <div className="create-agent-reference-picker__actions">
      <button type="button" onClick={onAddAssets}>从资产库添加</button>
      <button type="button" onClick={onCreateSubject}><Icon name="plus" size="xs" />{AGENT_COPY.subjectCreate}</button>
    </div>
  </div>;
}
