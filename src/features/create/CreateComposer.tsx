/*
 * 生成页底部浮坞（对应原站的 `dimension-layout` + `toolbar`）。
 *
 * 实测规格：
 *   - 外壳 sticky、圆角 24px、背景 linear-gradient(180deg, rgba(26,26,26,.72) 0,
 *     rgba(42,42,42,.72) 106.67%)、backdrop-filter blur(80px)、
 *     1px 边框 rgba(255,255,255,.08)、overflow hidden；
 *   - 内层 padding 16px、gap 16px；
 *   - 内容行 flex、gap 12px：左边是 64px 宽的参考条，右边是提示词区；
 *   - 提示词 14px/24 白字，占位文案 rgba(255,255,255,.35)；
 *   - 工具条高 32px、gap 12px、左右分置；参数区横向滚动，内边距 7px 0、gap 4px。
 *
 * 参数条本身复用创作台的 CreateToolbar——它就是照原站这一排做的，
 * 两页共用一份实现，浮层的定位策略也只维护一处。
 */
import { convertFileSrc } from "@tauri-apps/api/core";
import { useCallback, useEffect, useRef, useState } from "react";
import { Icon } from "../../components/Icon";
import { toast } from "../../lib/toast";
import { JimengIcon } from "./JimengIcon";
import { ImeTextarea } from "../../components/ImeTextField";
import { isDesktopRuntime } from "../../lib/backend";
import { open } from "@tauri-apps/plugin-dialog";
import { getCurrentWebview } from "@tauri-apps/api/webview";
import { CreateSubjectPicker } from "./CreateSubjectPicker";
import { CreateToolbar } from "./CreateToolbar";
import { CreatePopover } from "./CreateParamControls";
import { SEEDREAM_55_REFERENCE_LIMIT } from "./createSeedream55";
import { useCreateAssetDrag } from "./createAssetDrag";
import { COMPOSER_PLACEHOLDER, CREATE_COPY, type CreateModeId } from "./createModel";
import type { AgentCreationModeId, AgentSubject } from "./createAgentModel";
import type { SeedreamSubject } from "./CreateSeedreamSubjects";
import type { CreateModelOption, CreateReference } from "./useCreateSession";
import type { ModelParameterCapability, ModelParameterValue } from "../../lib/modelCapabilities";

export interface CreateComposerProps {
  readonly prompt: string;
  readonly onPromptChange: (value: string) => void;
  readonly references: readonly CreateReference[];
  readonly onReferencesChange: (references: readonly CreateReference[]) => void;
  /** 打开资产库抽屉（挑参考素材）。 */
  readonly onOpenAssetLibrary: () => void;
  readonly mode: CreateModeId;
  readonly onModeChange: (mode: AgentCreationModeId) => void;
  readonly inline: boolean;
  readonly model: CreateModelOption | null;
  readonly models: readonly CreateModelOption[];
  readonly onModelChange: (model: CreateModelOption) => void;
  readonly capabilities: readonly ModelParameterCapability[];
  readonly values: Readonly<Record<string, ModelParameterValue>>;
  readonly onParameterChange: (key: string, value: ModelParameterValue) => void;
  readonly canSubmit: boolean;
  readonly submitting: boolean;
  readonly disabledHint: string | null;
  /**
   * 提交失败的报错 id（页面上的 ErrorAlert）。
   *
   * 提交键用它做 `aria-describedby`：键盘用户走到提交键就知道刚才为什么失败，
   * 而不是只看到一个复原了的按钮。
   */
  readonly submitErrorId?: string | undefined;
  readonly onSubmit: () => void;
  readonly seedream55?: import("./CreateToolbar").CreateToolbarProps["seedream55"];
  readonly onConfigureModel?: (() => void) | undefined;
  readonly seedreamSubjects?: readonly SeedreamSubject[] | undefined;
  readonly onEditSeedreamSubject?: ((subject?: SeedreamSubject) => void) | undefined;
  /**
   * 主体列表（图片档的「主体」芯片要用）。
   *
   * 本项目后端暂未接入主体体系（`TODO(agent-subjects)`），默认是空列表，
   * 于是浮层走空态「你还没有创建过主体」+「创建主体」。
   */
  readonly subjects?: readonly AgentSubject[];
  /** 已选中的主体。 */
  readonly selectedSubjects?: readonly AgentSubject[];
  readonly onSubjectsChange?: (selected: readonly AgentSubject[]) => void;
  /** 「创建主体」：本项目暂无主体体系，给出说明而不是静默。 */
  readonly onCreateSubject?: () => void;
}

function fileName(path: string): string {
  const parts = path.split(/[\\/]/);
  const last = parts.at(-1);
  return last !== undefined && last !== "" ? last : path;
}

/** 参考素材的缩略图地址。 */
function referenceSrc(reference: CreateReference): string | null {
  if (reference.previewUrl) return reference.previewUrl;
  if (reference.kind === "local_file" && reference.path) return convertFileSrc(reference.path);
  return null;
}

export function CreateComposer({
  prompt,
  onPromptChange,
  references,
  onReferencesChange,
  onOpenAssetLibrary,
  mode,
  onModeChange,
  inline,
  model,
  models,
  onModelChange,
  capabilities,
  values,
  onParameterChange,
  canSubmit,
  submitting,
  disabledHint,
  submitErrorId,
  onSubmit,
  seedream55,
  onConfigureModel,
  seedreamSubjects = [],
  onEditSeedreamSubject,
  subjects = [],
  selectedSubjects = [],
  onSubjectsChange = () => undefined,
  onCreateSubject = () => undefined,
}: CreateComposerProps) {
  /*
   * 占位文案按创作类型分档（见 `COMPOSER_PLACEHOLDER`）。
   */
  const placeholder = COMPOSER_PLACEHOLDER[mode];
  /*
   * 图片档那枚「主体」芯片与工具条上的 `@ 主体` 按钮，
   * 点开的是**同一块** 240 宽的主体浮层（原站实测），所以浮层只有一个，
   * 锚点按「谁点的」来定。
   */
  const subjectAnchorRef = useRef<HTMLElement | null>(null);
  const promptRef = useRef<HTMLTextAreaElement>(null);
  const dockRef = useRef<HTMLDivElement>(null);
  const mentionAnchor = useRef<HTMLDivElement>(null);
  const [mentionAt, setMentionAt] = useState<number | null>(null);
  const [subjectOpen, setSubjectOpen] = useState(false);
  const enhanceText = () => {
    const field = promptRef.current;
    if (!field) return;
    const start = field.selectionStart;
    const end = field.selectionEnd;
    const selection = field.value.slice(start, end);
    onPromptChange(field.value.slice(0, start) + `“${selection}”` + field.value.slice(end));
    requestAnimationFrame(() => {
      field.focus();
      field.setSelectionRange(start + 1, start + 1 + selection.length);
    });
  };
  const openSubjects = useCallback((anchor: HTMLElement) => {
    if (seedream55) {
      const field = promptRef.current;
      const start = field && field === document.activeElement ? field.selectionStart : prompt.length;
      const end = field && field === document.activeElement ? field.selectionEnd : start;
      onPromptChange(`${prompt.slice(0, start)}@${prompt.slice(end)}`);
      setMentionAt(start);
      requestAnimationFrame(() => {
        field?.focus();
        field?.setSelectionRange(start + 1, start + 1);
      });
      return;
    }
    subjectAnchorRef.current = anchor;
    setSubjectOpen(true);
  }, [onPromptChange, prompt, seedream55]);
  /*
   * 素材从资产库抽屉拖进来时的落点状态。
   *
   * 拖拽会话在模块级（createAssetDrag.ts），浮坞只读「指针是不是停在
   * 自己身上」这一位：停在上面就把浮坞点亮，并提示松手后会加为参考素材。
   */
  const dropActive = useCreateAssetDrag().overTarget;
  /*
   * 本机文件兜底入口。
   *
   * 素材库是主入口，但用户本机刚截的图还没入库时，直接选文件更省事。
   * 原站只有素材库，本项目多留这一条——它不挤占布局，只是同一个「参考内容」
   * 按钮的长按/次级入口。放在这里是次级动作：先开素材库，长按才是文件。
   */
  const isSeedream = seedream55 !== undefined;
  const addLocalPaths = useCallback((paths: readonly string[]) => {
    const images = paths.filter(path => /\.(png|jpe?g|webp|bmp)$/i.test(path));
    if (!images.length) {
      toast.error("请选择 PNG、JPEG、WebP 或 BMP 图片。");
      return;
    }
    const existing = new Set(references.map((item) => item.path).filter(Boolean));
    const additions = [...new Set(images)]
      .filter((path) => !existing.has(path))
      .map((path) => ({
        kind: "local_file" as const,
        path,
        name: fileName(path),
        mediaType: "image" as const,
      }));
    if (additions.length > 0) {
      const next = [...references, ...additions];
      if (isSeedream && next.length > SEEDREAM_55_REFERENCE_LIMIT) {
        toast.error(`最多添加 ${SEEDREAM_55_REFERENCE_LIMIT} 张参考图。`);
        onReferencesChange(next.slice(0, SEEDREAM_55_REFERENCE_LIMIT));
      } else onReferencesChange(next);
    }
  }, [isSeedream, onReferencesChange, references]);

  const pickLocalFiles = useCallback(async () => {
    if (!isDesktopRuntime()) return;
    if (isSeedream && references.length >= SEEDREAM_55_REFERENCE_LIMIT) {
      toast.error(`最多添加 ${SEEDREAM_55_REFERENCE_LIMIT} 张参考图。`);
      return;
    }
    try {
      const picked = await open({
        multiple: true,
        filters: [{ name: "图片", extensions: ["png", "jpg", "jpeg", "webp", "bmp"] }],
      });
      if (picked) addLocalPaths(Array.isArray(picked) ? picked : [picked]);
    } catch {
      toast.error("无法打开参考图选择器。");
    }
  }, [addLocalPaths, isSeedream, references.length]);

  const addLocalPathsRef = useRef(addLocalPaths);
  useEffect(() => { addLocalPathsRef.current = addLocalPaths; }, [addLocalPaths]);
  useEffect(() => {
    if (!isSeedream || !isDesktopRuntime()) return;
    let active = true;
    const subscription = getCurrentWebview().onDragDropEvent(({ payload }) => {
      if (!active || payload.type !== "drop" || !dockRef.current) return;
      const hit = document.elementFromPoint(payload.position.x / window.devicePixelRatio,
        payload.position.y / window.devicePixelRatio);
      if (hit && dockRef.current.contains(hit)) addLocalPathsRef.current(payload.paths);
    });
    void subscription.catch(() => undefined);
    return () => {
      active = false;
      void subscription.then(unlisten => unlisten(), () => undefined);
    };
  }, [isSeedream]);

  const mentionReference = (index: number) => {
    if (mentionAt === null || prompt[mentionAt] !== "@") return;
    const token = `@图片${index + 1} `;
    onPromptChange(prompt.slice(0, mentionAt) + token + prompt.slice(mentionAt + 1));
    setMentionAt(null);
    requestAnimationFrame(() => {
      promptRef.current?.focus();
      promptRef.current?.setSelectionRange(mentionAt + token.length, mentionAt + token.length);
    });
  };

  const mentionSubject = (subject: SeedreamSubject) => {
    if (mentionAt === null || prompt[mentionAt] !== "@") return;
    const next = [...references];
    const positions: number[] = [];
    for (const reference of subject.references) {
      const index = next.findIndex(item => reference.assetId
        ? item.kind === reference.kind && item.assetId === reference.assetId
          && item.providerConnectionId === reference.providerConnectionId
        : item.path === reference.path);
      positions.push(index >= 0 ? index + 1 : next.push(reference));
    }
    if (next.length > SEEDREAM_55_REFERENCE_LIMIT) {
      toast.error("加入该主体后会超过 10 张参考图，请先移除部分参考图。");
      return;
    }
    const token = `${subject.name}（${positions.map(position => `@图片${position}`).join("、")}${subject.description ? `，${subject.description}` : ""}） `;
    onReferencesChange(next);
    onPromptChange(prompt.slice(0, mentionAt) + token + prompt.slice(mentionAt + 1));
    setMentionAt(null);
    requestAnimationFrame(() => {
      promptRef.current?.focus();
      promptRef.current?.setSelectionRange(mentionAt + token.length, mentionAt + token.length);
    });
  };

  return (
    <div className={`create-dock${seedream55 ? " seedream55-dock" : ""}`}>
      <div
        ref={dockRef}
        className={`create-dock__surface${dropActive ? " is-drop-target" : ""}`}
        data-create-drop-zone="dock"
      >
        {dropActive ? (
          <span className="create-dock__drop-hint" aria-hidden="true">
            松开添加为参考素材
          </span>
        ) : null}
        <div className="create-dock__content">
          <div className="create-dock__references">
            {references.map((reference, referenceIndex) => {
              const src = referenceSrc(reference);
              return (
                <div
                  key={`${reference.kind}-${reference.assetId ?? reference.path}`}
                  className="create-reference"
                >
                  {src ? (
                    <img className="create-reference__media" src={src} alt="" />
                  ) : (
                    <span
                      className="create-reference__media create-reference__media--empty"
                      aria-hidden="true"
                    >
                      <Icon name="image-square" size="xs" />
                    </span>
                  )}
                  <button
                    type="button"
                    className="create-reference__remove"
                    aria-label={`移除参考 ${reference.name}`}
                    onClick={() => {
                      const position = referenceIndex + 1;
                      if (seedream55) {
                        setMentionAt(null);
                        onPromptChange(prompt.replace(/@图片(\d+)/g, (token, number: string) => {
                          const index = Number(number);
                          return index === position ? "" : index > position ? `@图片${index - 1}` : token;
                        }));
                      }
                      onReferencesChange(references.filter(item => item !== reference));
                    }}
                  >
                    <Icon name="x" size="2xs" aria-hidden="true" />
                  </button>
                </div>
              );
            })}
            <button
              type="button"
              className="create-reference-add"
              onClick={seedream55 ? () => void pickLocalFiles() : onOpenAssetLibrary}
              onDoubleClick={seedream55 ? undefined : () => void pickLocalFiles()}
              aria-label={seedream55 ? "上传参考" : "从素材库添加参考内容"}
            >
              <Icon name="plus" size="sm" aria-hidden="true" />
              {!seedream55 && <span className="create-reference-add__label">{CREATE_COPY.referenceTileLabel}</span>}
            </button>
          </div>

          <div className="create-dock__prompt" ref={mentionAnchor}>
            {/*
              富占位符：原站的占位文案里嵌着一枚可点的行内芯片，所以
              「输入文字或 @ 参考内容」里的「参考内容」比周围亮一倍并且能点。
              这里用覆盖层实现同一效果：输入框保持原生 textarea（中文输入法友好），
              占位文案单独一层，只有芯片可点。
            */}
            {prompt.length === 0 ? (
              <div className="create-dock__placeholder">
                <span>{placeholder.before} </span>
                {/*
                 * 行内芯片。
                 *
                 * 原站按创作类型给不同的芯片：
                 *   · 图片档：「主体」——点开是那块 240 宽的主体选择器；
                 *   · 视频档：「参考内容」——点开是素材库。
                 * 本地照此分档：图片档复用同一套主体浮层（Agent 浮坞里也是它）。
                 */}
                {placeholder.chip === "主体" ? (
                  <button
                    type="button"
                    className="create-dock__chip"
                    aria-haspopup="listbox"
                    aria-expanded={subjectOpen}
                    onClick={(event) => openSubjects(event.currentTarget)}
                  >
                    <JimengIcon name="subject" />
                    {!seedream55 && <span className="create-dock__chip-text">{placeholder.chip}</span>}
                  </button>
                ) : (
                  <button type="button" className="create-dock__chip" onClick={onOpenAssetLibrary}>
                    <JimengIcon name="subject" />
                    <span className="create-dock__chip-text">{placeholder.chip}</span>
                  </button>
                )}
                <span>{seedream55 ? " 主体，描述你想生成的图片。" : placeholder.after}</span>
              </div>
            ) : null}
            {/*
             * 主体浮层（240 宽，空态 + 创建主体）。
             *
             * 原站普通创作页有两个入口点开它：图片档占位文案里的「主体」芯片、
             * 工具条上的 `@ 主体` 按钮——**同一块浮层**，锚点按谁点的来定。
             * 视频档的占位芯片是「参考内容」（开素材库），但工具条那枚按钮
             * 仍然开主体浮层，所以浮层一直挂载。
             */}
            {!seedream55 && <CreateSubjectPicker
              trigger={null}
              anchorRef={subjectAnchorRef}
              subjects={subjects}
              selected={selectedSubjects}
              onChange={onSubjectsChange}
              onCreateSubject={onCreateSubject}
              open={subjectOpen}
              onOpenChange={setSubjectOpen}
            />}
            {seedream55 && <CreatePopover open={mentionAt !== null && prompt[mentionAt] === "@"}
              onClose={() => setMentionAt(null)} anchorRef={mentionAnchor} minWidth={240} ariaLabel="引用素材">
              <div className="seedream55-mentions">
                <div className="create-popover__title">主体</div>
                {seedreamSubjects.length === 0 && <span>你还没有创建过主体</span>}
                {seedreamSubjects.map(subject => <div className="seedream55-subject-row" key={subject.id}>
                  <button type="button" className="create-param-button" onClick={() => mentionSubject(subject)}>
                    {subject.name}{subject.category ? ` · ${subject.category}` : ""}
                  </button>
                  <button type="button" className="create-param-button" aria-label={`编辑主体 ${subject.name}`}
                    onClick={() => { setMentionAt(null); onEditSeedreamSubject?.(subject); }}>编辑</button>
                </div>)}
                <button type="button" className="create-param-button"
                  onClick={() => { setMentionAt(null); onEditSeedreamSubject?.(); }}>＋ 创建主体</button>
                {references.map((item, index) => <button key={item.assetId ?? item.path ?? index}
                  type="button" className="create-param-button" onClick={() => mentionReference(index)}>
                  图片{index + 1} · {item.name}
                </button>)}
                <button type="button" className="create-param-button" onClick={() => {
                  if (mentionAt !== null) onPromptChange(prompt.slice(0, mentionAt) + prompt.slice(mentionAt + 1));
                  setMentionAt(null);
                  onOpenAssetLibrary();
                }}>从资产库添加参考图</button>
              </div>
            </CreatePopover>}
            <ImeTextarea
              ref={promptRef}
              value={prompt}
              onValueChange={value => {
                onPromptChange(value);
                const cursor = promptRef.current?.selectionStart ?? value.length;
                if (seedream55) setMentionAt(value[cursor - 1] === "@" ? cursor - 1 : null);
              }}
              placeholder=""
              rows={3}
              aria-label="提示词"
              onKeyDown={event => {
                if ((!seedream55) || event.nativeEvent.isComposing || event.keyCode === 229) return;
                if (event.key === "Escape" && mentionAt !== null) {
                  event.stopPropagation();
                  setMentionAt(null);
                }
                if (event.key === "Enter" && (event.ctrlKey || event.metaKey) && canSubmit && !submitting) {
                  event.preventDefault();
                  onSubmit();
                }
              }}
            />
          </div>
        </div>

        {seedream55 && disabledHint && <div className="seedream55-dock__hint" role="status">{disabledHint}</div>}
        <CreateToolbar
          mode={mode}
          onModeChange={onModeChange}
          inline={inline}
          model={model}
          models={models}
          onModelChange={onModelChange}
          capabilities={capabilities}
          values={values}
          onParameterChange={onParameterChange}
          canSubmit={canSubmit}
          submitting={submitting}
          disabledHint={disabledHint}
          submitErrorId={submitErrorId}
          onSubmit={onSubmit}
          onOpenSubjects={openSubjects}
          onEnhanceText={enhanceText}
          seedream55={seedream55}
          onConfigureModel={onConfigureModel}
        />
      </div>
      {seedream55 && <div className="seedream55-disclaimer">以上内容由 AI 生成</div>}
    </div>
  );
}
