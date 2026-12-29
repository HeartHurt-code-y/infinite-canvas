/*
 * Agent 模式的底部浮坞。
 *
 * 实测（2026-10-22，原站 `?type=agentic`）：
 *
 *   dimension-layout（sticky 卡片）
 *   ├─ content（flex row，gap 12）
 *   │  ├─ references（宽 64）
 *   │  │  └─ reference-upload  48×64 的上传砖，**逆时针 -8°**，
 *   │  │     底 rgba(255,255,255,.08)、圆角 2px、
 *   │  │     虚线描边 0.67px rgba(255,255,255,.04)；悬停放大到 56×70
 *   │  └─ prompt-editor（548.667×76，overflow hidden）
 *   │     └─ ProseMirror：字 14/24 白字，占位 rgba(255,255,255,.35)
 *   │        占位文案里嵌着两枚可点的行内芯片：「/」与「@」
 *   └─ toolbar（高 32，gap 12）
 *      ├─ settings：创作类型 ▾ | 自动 | 技能 ▾ | @
 *      ├─ voice-input（32×32 圆形）
 *      └─ submit（32×32 圆形）
 *
 * 与普通创作页浮坞的差别（这才是「Agent 模式」的全部增量）：
 *   - 创作类型从 4 项扩到 7 项；
 *   - 「自动」不再是模型下拉，而是一块**生成偏好面板**；
 *   - 「技能」是一份带搜索的富列表；
 *   - 「@」打开素材与主体选择器；
 *   - 占位文案里带 `/` 与 `@` 两枚芯片，且提示词支持 20000 字。
 */
import { useEffect, useRef, useState } from "react";
import { getCurrentWebview } from "@tauri-apps/api/webview";
import { Icon } from "../../components/Icon";
import { JimengIcon } from "./JimengIcon";
import { CreateAgentPrompt, type CreateAgentPromptHandle } from "./CreateAgentPrompt";
import { CreateAgentReferenceDeck } from "./CreateAgentReferenceDeck";
import { isDesktopRuntime } from "../../lib/ipc";
import { CreateAgentPlanner, CreateAgentPreferences } from "./CreateAgentPreferences";
import { CreateAgentSkillSelect } from "./CreateAgentSkillSelect";
import { CreateModeSelect } from "./CreateModeSelect";
import type { AgentSkillLibraryView } from "./CreateSkillLibrary";
import {
  AGENT_COPY,
  type AgentCreationModeId,
  type AgentMediaPreferences,
  type AgentMediaType,
  type AgentPreferences,
  type AgentPromptContent,
  type AgentSkill,
  type AgentSubject,
} from "./createAgentModel";
import type { AgentReferenceOption } from "./createAgentPromptDraft";
import { useCreateAssetDrag } from "./createAssetDrag";
import type { CreateModelOption } from "./useCreateSession";

export interface CreateAgentComposerProps {
  readonly contents: readonly AgentPromptContent[];
  readonly onContentsChange: (contents: readonly AgentPromptContent[]) => void;
  readonly referenceOptions: readonly AgentReferenceOption[];
  readonly onRemoveReference: (resourceId: string) => void;
  readonly onMoveReference: (fromId: string, toId: string) => void;
  readonly onReplaceReference: (resourceId: string, source: "file" | "library") => void;
  /** 打开资产库抽屉挑参考素材。 */
  readonly onOpenAssetLibrary: () => void;
  readonly onUploadReferences: () => void;
  readonly onDropReferences: (paths: readonly string[]) => Promise<readonly AgentReferenceOption[]>;
  readonly onPasteReferences: (files: readonly File[]) => Promise<readonly AgentReferenceOption[]>;
  readonly inline: boolean;
  readonly creatingSkill: boolean;

  readonly mode: AgentCreationModeId;
  readonly onModeChange: (mode: AgentCreationModeId) => void;

  readonly skill: AgentSkill | null;
  readonly skills: readonly AgentSkill[];
  readonly onOpenSkillLibrary: (view: AgentSkillLibraryView) => void;

  readonly subjects: readonly AgentSubject[];
  readonly hasImageReference: boolean;
  readonly onCreateSubject: () => void;
  readonly onEditSubject: (id: string) => void;

  readonly preferences: AgentPreferences;
  readonly onMediaPreferencesChange: (media: AgentMediaType, update: (previous: AgentMediaPreferences) => AgentMediaPreferences) => void;
  readonly models: readonly CreateModelOption[];
  readonly planningModels: readonly CreateModelOption[];
  readonly planningModelsLoading: boolean;
  readonly planningModel: CreateModelOption | undefined;
  readonly onPlanningModelChange: (model: CreateModelOption) => void;
  readonly onDeepChange: (enabled: boolean) => void;
  readonly onConfigureModel: () => void;

  readonly canSubmit: boolean;
  readonly submitting: boolean;
  readonly disabledHint: string | null;
  /**
   * 提交失败的报错 id（页面上的 ErrorAlert）。
   *
   * 提交键用它做 `aria-describedby`：键盘用户走到提交键就知道刚才为什么失败。
   */
  readonly submitErrorId?: string | undefined;
  readonly onSubmit: () => void;
  readonly onStop?: (() => void) | undefined;
}

export function CreateAgentComposer({
  contents,
  onContentsChange,
  referenceOptions,
  onRemoveReference,
  onMoveReference,
  onReplaceReference,
  onOpenAssetLibrary,
  onUploadReferences,
  onDropReferences,
  onPasteReferences,
  inline,
  creatingSkill,
  mode,
  onModeChange,
  skill,
  skills,
  onOpenSkillLibrary,
  subjects,
  hasImageReference,
  onCreateSubject,
  onEditSubject,
  preferences,
  onMediaPreferencesChange,
  models,
  planningModels,
  planningModelsLoading,
  planningModel,
  onPlanningModelChange,
  onDeepChange,
  onConfigureModel,
  canSubmit,
  submitting,
  disabledHint,
  submitErrorId,
  onSubmit,
  onStop,
}: CreateAgentComposerProps) {
  const promptEditor = useRef<CreateAgentPromptHandle>(null);
  const dock = useRef<HTMLDivElement>(null);
  const dropFiles = useRef(onDropReferences);
  const [referenceOpen, setReferenceOpen] = useState(false);
  const [filesOver, setFilesOver] = useState(false);
  /* 素材从资产库抽屉拖进来时的落点状态（见 createAssetDrag.ts）。 */
  const dropActive = useCreateAssetDrag().overTarget || filesOver;

  useEffect(() => { dropFiles.current = onDropReferences; }, [onDropReferences]);
  useEffect(() => {
    if (!isDesktopRuntime()) return;
    let active = true;
    const subscription = getCurrentWebview().onDragDropEvent(({ payload }) => {
      if (!active || !dock.current) return;
      if (payload.type === "leave") { setFilesOver(false); return; }
      const { x, y } = payload.position;
      const point = { left: x / window.devicePixelRatio, top: y / window.devicePixelRatio };
      const hit = document.elementFromPoint(point.left, point.top);
      const overDock = hit !== null && dock.current.contains(hit);
      setFilesOver(payload.type !== "drop" && overDock);
      if (payload.type === "drop" && overDock) {
        promptEditor.current?.insertDroppedReferences(point, () => dropFiles.current(payload.paths));
      }
    });
    return () => {
      active = false;
      void subscription.then(unlisten => unlisten(), () => undefined);
    };
  }, []);

  return (
    <div className="create-agent-dock">
      <div
        ref={dock}
        className={`create-agent-dock__surface${dropActive ? " is-drop-target" : ""}`}
        data-create-drop-zone="agent-dock"
      >
        {dropActive ? (
          <span className="create-agent-dock__drop-hint" aria-hidden="true">
            松开添加为参考素材
          </span>
        ) : null}
        <div className="create-agent-dock__content">
          <CreateAgentReferenceDeck options={referenceOptions} onRemove={onRemoveReference}
            onMove={onMoveReference} onReplace={onReplaceReference} onUpload={onUploadReferences}
            onInsert={option => promptEditor.current?.insertReference(option)} />

          <div className="create-agent-dock__prompt">
            {!contents.some(part => part.type !== "text" || part.text.length > 0) ? (
              <div className="create-agent-dock__placeholder">
                <span>{AGENT_COPY.promptPlaceholderLead} </span>
                <button
                  type="button"
                  className="create-agent-dock__chip"
                  aria-label="使用技能"
                  onClick={() => promptEditor.current?.openSkills()}
                >
                  /
                </button>
                <span> {AGENT_COPY.promptPlaceholderSlash}，</span>
                <button
                  type="button"
                  className="create-agent-dock__chip"
                  aria-label="在提示词里引用参考"
                  aria-haspopup="dialog"
                  aria-expanded={referenceOpen}
                  onClick={event => promptEditor.current?.toggleReferences(event.currentTarget)}
                >
                  {/*
                   * 原站这枚芯片里是 `@` 的图标（14×14，路径取自原站
                   * `.rich-placeholder-widget` 里的行内按钮），不是文字。
                   */}
                  <JimengIcon name="subject" size="0.875rem" />
                </button>
                <span> {AGENT_COPY.promptPlaceholderAt}</span>
                <span>{AGENT_COPY.promptPlaceholderTail}</span>
              </div>
            ) : null}
            <CreateAgentPrompt
              ref={promptEditor}
              contents={contents}
              referenceOptions={referenceOptions}
              subjects={subjects}
              skills={skills}
              inline={inline}
              creatingSkill={creatingSkill}
              onChange={onContentsChange}
              onPasteReferences={onPasteReferences}
              onReferenceOpenChange={setReferenceOpen}
              onOpenAssetLibrary={onOpenAssetLibrary}
              onCreateSubject={onCreateSubject}
              onEditSubject={onEditSubject}
              onSubmit={() => {
                if (!canSubmit) return false;
                onSubmit();
                return true;
              }}
            />
          </div>
        </div>

        <div className="create-agent-dock__toolbar">
          <div className="create-agent-dock__settings">
            <CreateModeSelect mode={mode} inline={inline} onModeChange={onModeChange} />
            <CreateAgentPreferences
              preferences={preferences}
              onChange={onMediaPreferencesChange}
              models={models}
              loading={planningModelsLoading}
              hasImageReference={hasImageReference}
              inline={inline}
              onConfigure={onConfigureModel}
            />
            <CreateAgentSkillSelect
              skills={skills}
              value={skill}
              onChange={picked => promptEditor.current?.selectSkill(picked)}
              onOpenLibrary={onOpenSkillLibrary}
              inline={inline}
            />
            <button type="button" className="create-agent-subject-trigger"
              aria-label="引用参考" aria-expanded={referenceOpen} aria-haspopup="dialog"
              data-tooltip="引用参考" onClick={event => promptEditor.current?.toggleReferences(event.currentTarget)}>
              <JimengIcon name="subject" />
            </button>
            {/*
             * 提示文字放在左半区的末尾（而不是语音与提交之间）。
             *
             * 原站的工具条是 `justify-content: space-between`：左半区吸掉剩余
             * 宽度，语音与提交相邻贴住浮坞右缘。提示夹在中间会把语音和提交
             * 撑开，右边留一大片空白。
             */}
            {disabledHint ? (
              <span className="create-hint" role="status">
                {disabledHint}
              </span>
            ) : null}
          </div>

          <div className="create-agent-dock__actions">
            <CreateAgentPlanner models={planningModels} loading={planningModelsLoading} selected={planningModel}
              deep={preferences.deep} inline={inline}
              onSelect={onPlanningModelChange} onDeepChange={onDeepChange} onConfigure={onConfigureModel} />
            <button
              type="button"
              className="create-agent-submit"
              disabled={!onStop && (!canSubmit || submitting)}
              aria-label={onStop ? "取消生成" : submitting ? "Agent 正在处理" : "发送给 Agent"}
              aria-describedby={submitErrorId}
              onClick={onStop ?? onSubmit}
            >
              {onStop ? <span className="create-agent-stop-icon" aria-hidden="true" /> : submitting ? (
                <Icon name="circle-notch" size="sm" data-spin="true" aria-hidden="true" />
              ) : (
                <JimengIcon name="submit" size="1.25rem" />
              )}
            </button>
          </div>
        </div>
      </div>
    </div>
  );
}
