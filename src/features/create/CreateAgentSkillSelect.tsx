/*
 * Agent 模式的「技能」下拉。
 *
 * 实测（2026-10-22，原站 `?type=agentic`）：
 *   - 触发器 60×32、内边距 0 8px、圆角 8、字 12/20 字重 450，**没有箭头**；
 *   - 浮层 365×432（内容 360），圆角 12，底 #262626，
 *     描边 0.67px rgba(204,221,255,.08)，投影 rgba(0,0,0,.24) 0 8px 56px；
 *   - 浮层内从上到下：搜索行（高 36，内边距 0 12px，gap 4）+「更多技能」按钮
 *     → 1px 分隔线 → 技能列表（最大高 314）；
 *   - 每一项高 52、内边距 5px 12px、圆角 8：16px 图标 + 名称（13/22）
 *     +「官方」角标（26×16、圆角 4、底 rgba(255,255,255,.08)、字 9/12），
 *     下一行是简介（12/20、色 rgba(255,255,255,.35)、左缩进 24）。
 *
 * 为什么不用 `CreateSelect`：普通下拉的选项是「一行文字 + 一行说明」，
 * 而技能项是「图标 + 名称 + 角标 + 两行说明」，还要在顶部带搜索框。
 * 两套结构的行高、内边距与信息密度都不同，合并会让普通下拉变胖。
 */
import { useCallback, useId, useMemo, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { Icon } from "../../components/Icon";
import { useEscapeHandler } from "../../components/escapeArbiter";
import { JimengIcon } from "./JimengIcon";
import {
  AGENT_COPY,
  AGENT_POPUP_WIDTH_TOKENS,
  filterAgentSkills,
  readCreateSizeTokenPx,
  type AgentSkill,
} from "./createAgentModel";
import { useControllableOpen } from "./useControllableOpen";
import { useDismissOnOutside, useCreateFloatingLayerAnchor } from "./useFloatingLayerAnchor";
import type { AgentSkillLibraryView } from "./CreateSkillLibrary";

export function AgentSkillOptions({ id, skills, selectedId, focusedId, onPick }: {
  readonly id?: string | undefined;
  readonly skills: readonly AgentSkill[];
  readonly selectedId: string | undefined;
  readonly focusedId?: string | undefined;
  readonly onPick: (skill: AgentSkill) => void;
}) {
  return <div id={id} className="create-agent-skill-popup__list" role="listbox" aria-label="可用技能">
    {skills.length === 0 ? <p className="create-agent-skill-popup__empty">{AGENT_COPY.skillEmpty}</p> :
      skills.map(skill => <button key={skill.id} type="button" role="option" aria-selected={skill.id === selectedId}
        className="create-agent-skill-option" data-focused={skill.id === focusedId || undefined}
        onMouseDown={event => { if (focusedId !== undefined || id) event.preventDefault(); }}
        onClick={() => onPick(skill)}>
        <span className="create-agent-skill-option__head">
          <JimengIcon name="skill" className="create-agent-skill-option__icon" />
          <span className="create-agent-skill-option__name">{skill.name}</span>
        </span>
        <span className="create-agent-skill-option__description">{skill.description}</span>
      </button>)}
  </div>;
}

export function AgentSkillCreateChoices({ onChoose }: {
  readonly onChoose: (view: "agent" | "manual" | "upload") => void;
}) {
  return <>
    <button type="button" onClick={() => onChoose("agent")}><JimengIcon name="skill" />Agent 创建技能</button>
    <button type="button" onClick={() => onChoose("manual")}><Icon name="pencil-simple" size="xs" />手动创建技能</button>
    <button type="button" onClick={() => onChoose("upload")}><Icon name="upload-simple" size="xs" />上传技能</button>
  </>;
}

export interface CreateAgentSkillSelectProps {
  readonly skills: readonly AgentSkill[];
  readonly value: AgentSkill | null;
  readonly onChange: (skill: AgentSkill | null) => void;
  /** 「更多技能」：打开技能库。 */
  readonly onOpenLibrary: (view: AgentSkillLibraryView) => void;
  readonly inline?: boolean;
  readonly disabled?: boolean;
}

export function CreateAgentSkillSelect({
  skills,
  value,
  onChange,
  onOpenLibrary,
  inline = false,
  disabled = false,
}: CreateAgentSkillSelectProps) {
  const triggerRef = useRef<HTMLButtonElement>(null);
  const searchRef = useRef<HTMLInputElement>(null);
  const listId = useId();
  const [query, setQuery] = useState("");
  const [creating, setCreating] = useState(false);
  const { open, setOpen } = useControllableOpen();

  const visible = useMemo(() => filterAgentSkills(skills, query), [query, skills]);

  const close = useCallback(
    (refocus = true) => {
      setOpen(false);
      setQuery("");
      setCreating(false);
      if (refocus) triggerRef.current?.focus();
    },
    [setOpen],
  );

  /*
   * 原站的技能浮层实测 365 宽（内容 360）。宽度取自 tokens.css 的
   * `--size-create-agentic-popup-skill`：浮层定位要拿这个数算左边缘，
   * 所以在运行时把令牌读成 px，而不是在代码里写死 365。
   */
  const popupWidth = useMemo(() => readCreateSizeTokenPx(AGENT_POPUP_WIDTH_TOKENS.skill, 365), []);
  const { ref: popoverRef, layerId } = useCreateFloatingLayerAnchor<HTMLDivElement>({
    open,
    anchorRef: triggerRef,
    minWidth: popupWidth,
    maxWidth: popupWidth,
    maxHeight: 432,
    preferAbove: !inline,
    leftOffset: -16,
    gap: 8,
  });
  useDismissOnOutside(open, popoverRef, triggerRef, () => close(false), layerId);

  /*
   * Esc 关闭技能浮层：交给全应用唯一的仲裁器（`escapeArbiter`）。
   *
   * 内层浮层先认领的 Escape 不再动作（仲裁器统一判断 `defaultPrevented`），
   * 一次按键只关一层。
   */
  useEscapeHandler(
    {
      canHandle: () => open,
      handle: () => close(),
    },
    open,
  );

  return (
    <>
      <button
        type="button"
        ref={triggerRef}
        className="create-agent-skill-trigger"
        aria-label="技能"
        aria-haspopup="dialog"
        aria-expanded={open}
        aria-controls={open ? listId : undefined}
        disabled={disabled}
        onClick={event => {
          if (open) close();
          else {
            setOpen(true);
            if (event.detail === 0) window.requestAnimationFrame(() => searchRef.current?.focus());
          }
        }}
      >
        <JimengIcon name="skill" className="create-agent-skill-trigger__icon" />
        <span className="create-agent-skill-trigger__label">技能</span>
      </button>

      {open
        ? createPortal(
            <div
              ref={popoverRef}
              id={listId}
              role="dialog"
              aria-label="技能"
              className="create-agent-skill-popup"
              onKeyDown={(event) => {
                if (event.key === "Escape" && !event.nativeEvent.isComposing && event.keyCode !== 229) {
                  event.preventDefault();
                  event.stopPropagation();
                  if (creating) setCreating(false);
                  else close();
                }
              }}
            >
              <div className="create-agent-skill-popup__search">
                <label className="create-agent-skill-popup__search-field">
                  <Icon
                    name="magnifying-glass"
                    size="xs"
                    className="create-agent-skill-popup__search-icon"
                    aria-hidden="true"
                  />
                  <input
                    ref={searchRef}
                    type="text"
                    name="create-skill-search"
                    value={query}
                    placeholder={AGENT_COPY.skillSearchPlaceholder}
                    aria-label={AGENT_COPY.skillSearchPlaceholder}
                    onChange={(event) => setQuery(event.target.value)}
                  />
                </label>
                {query.length === 0 && <button
                  type="button"
                  className="create-agent-skill-popup__library"
                  onClick={() => {
                    close(false);
                    onOpenLibrary("browse");
                  }}
                >
                  {AGENT_COPY.skillLibraryLabel}<Icon name="caret-right" size="2xs" />
                </button>}
              </div>

              <div className="create-agent-skill-popup__divider" role="presentation" />

              <AgentSkillOptions skills={visible} selectedId={value?.id}
                onPick={skill => { close(false); onChange(skill); }} />
              <footer className="create-agent-skill-popup__footer">
                <div className="create-agent-skill-popup__new" onMouseEnter={() => setCreating(true)}
                  onMouseLeave={() => setCreating(false)}>
                  <button type="button" aria-expanded={creating} onClick={() => setCreating(true)}>
                    <Icon name="plus" size="xs" />新建技能<Icon name="caret-right" size="xs" />
                  </button>
                  {creating && <div className="create-agent-skill-popup__create" data-side={
                    (popoverRef.current?.getBoundingClientRect().right ?? 0) + 200 > document.documentElement.clientWidth ? "left" : "right"
                  }>
                    <AgentSkillCreateChoices onChoose={view => { close(false); onOpenLibrary(view); }} />
                  </div>}
                </div>
                <button type="button" onClick={() => { close(false); onOpenLibrary("manage"); }}><JimengIcon name="auto" />管理技能</button>
              </footer>
            </div>,
            document.body,
          )
        : null}
    </>
  );
}
