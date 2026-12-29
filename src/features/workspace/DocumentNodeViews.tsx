import { Icon } from "../../components/Icon";
import { useCallback, useEffect, useRef } from "react";
import {
  type ProviderCatalogEntry,
} from "../../lib/backend";

import { MarkdownView } from "../../components/MarkdownView";
import { ErrorAlert } from "../../components/ErrorAlert";
import { CanvasSelect } from "../../components/CanvasSelect";
import { ImeTextarea } from "../../components/ImeTextField";

import { NodeTypeIcon, PromptMentionInput } from "./PromptNodeViews";
import { AutoSizeThumb } from "./MediaNodeViews";
import type {
  AssetKind,
  CanvasNodeDimensions,
  GenNodeData,
  MentionCandidate,
  PromptNodeConfig,
  StaticNodeDescriptor,
} from "./workspaceModel";
import type { PromptContentEditorSession, PromptContentModule } from "../../lib/promptContent";
import {
  isTextGenerationModel,
  promptConversationRoleLabel,
} from "./workspaceModel";

/** 独立提示词节点：用文本模型生成/优化结果，并通过右侧端口下发给媒体生成节点。 */
export function CanvasPromptNode({
  node,
  descriptor,
  selected,
  dragging,
  running,
  streamingText,
  error,
  providerCatalog,
  sourceConnections,
  targetConnections,
  onSelect,
  onNodeDragStart,
  onUnlink,
  onConnectionStart,
  onSizeChange,
  onChange,
  onRun,
  promptContents,
  registerPromptInput,
  mentionCandidates,
  aliveCanvasNodeKeys,
  autoFocusOutput,
  onOutputFocusHandled,
  expandable = true,
}: {
  readonly expandable?: boolean;
  readonly node: Extract<GenNodeData, { kind: "prompt" }>;
  readonly descriptor: StaticNodeDescriptor;
  readonly selected: boolean;
  readonly dragging: boolean;
  readonly running: boolean;
  readonly streamingText: string | null;
  readonly error: string | null;
  readonly providerCatalog: readonly ProviderCatalogEntry[];
  /** 连入本节点的图片素材与图片/视频产物（多模态理解参考，按连线建立顺序）。 */
  readonly sourceConnections: readonly {
    readonly key: string;
    readonly name: string;
    readonly kind: AssetKind;
    readonly edgeId: string;
    readonly previewUrl: string | null;
  }[];
  readonly targetConnections: readonly {
    readonly key: string;
    readonly name: string;
    readonly kind: "image" | "video" | "audio";
    readonly edgeId: string;
  }[];
  readonly onSelect: (key: string) => void;
  readonly onNodeDragStart: (
    key: string,
    x: number,
    y: number,
    clientX: number,
    clientY: number,
  ) => void;
  /**
   * 删除节点：原站节点卡上没有叉号按钮，删除走「选中后按 Delete」。
   * 这里只保留 prop 形状以兼容父组件既有传参，卡片里不再渲染删除按钮。
   */
  readonly onRemove: (key: string) => void;
  readonly onUnlink: (edgeId: string) => void;
  readonly onConnectionStart: (key: string) => void;
  readonly onSizeChange: (key: string, dimensions: CanvasNodeDimensions) => void;
  readonly onChange: (config: PromptNodeConfig) => void;
  readonly onRun: (key: string) => void;
  readonly promptContents: PromptContentModule;
  readonly registerPromptInput: (
    nodeKey: string,
    session: PromptContentEditorSession | null,
  ) => void;
  readonly mentionCandidates: readonly MentionCandidate[];
  /** 画布上仍然存在的节点 key；用于把已删除素材的失效引用按同源/同名自愈重连。 */
  readonly aliveCanvasNodeKeys?: ReadonlySet<string> | undefined;
  /**
   * 打开后把光标放进输出编辑器。
   *
   * 画布上的「自己编写内容」会先打开独立编辑区，再把光标落进正文 ——
   * 用户点一下就能直接写，不用先找到输入框。
   */
  readonly autoFocusOutput?: boolean | undefined;
  /** 光标已落位（或落不了）后回报一次，画布据此清掉待办标记。 */
  readonly onOutputFocusHandled?: ((nodeKey: string) => void) | undefined;
}) {
  const nodeElementRef = useRef<HTMLDivElement>(null);
  const textModelProviders = providerCatalog
    .map((entry) => ({
      provider: entry.provider,
      models: entry.models.filter(isTextGenerationModel),
    }))
    .filter((entry) => entry.provider.enabled && entry.models.length > 0);
  const selectedProvider = textModelProviders.find(
    (entry) => entry.provider.id === node.config.modelSelection.providerId,
  );
  const availableModels = selectedProvider?.models ?? [];
  const selectedModel = availableModels.find(
    (model) => model.definitionId === node.config.modelSelection.modelDefinitionId,
  );
  const selectionReady = Boolean(selectedProvider && selectedModel);
  const taskLabel = node.config.task === "generate" ? "生成提示词" : "优化提示词";
  const conversation = node.config.conversation ?? [];
  const conversationRef = useRef<HTMLDivElement>(null);
  const promptOutputId = `prompt-output-${node.key}`;
  const promptStatusText = node.config.generatedPrompt
    ? `已生成 ${node.config.generatedPrompt.length} 字${conversation.length > 0 ? `，累计 ${conversation.length} 条对话` : ""}${sourceConnections.length > 0 ? `，并携带 ${sourceConnections.length} 个参考素材` : ""}`
    : "输出会作为下游节点的提示词请求参数";

  // 跟踪最后一次由外部（大模型生成）写入的文本，避免 onTextChange 回写时触发循环。
  // 初始化为 null，确保节点挂载时即使 generatedPrompt 已有值也会同步到编辑器。
  const lastExternalTextRef = useRef<string | null>(null);
  // 输出编辑器的会话：「自己编写内容」要把光标放进去（编辑器里已有 @引用与附件）。
  const outputSessionRef = useRef<PromptContentEditorSession | null>(null);
  // 大模型生成新提示词时，同步到 PromptMentionInput 的 session，并自动识别 @素材名。
  useEffect(() => {
    const next = node.config.generatedPrompt;
    /*
     * 守卫比的是「canonical 当前纯文本」而不是「上次外部写入的文本」。
     *
     * canonical 是唯一真源：`config.generatedPrompt` 只是它的**纯文本镜像**，
     * 用镜像回灌 canonical 是**有损**的（附件与 @引用会丢，块结构与 marks 也会
     * 被压平）。所以只有当 canonical 与镜像**确实不一致**时才回灌。
     *
     * 这样三种情形都自然正确：
     *  - 用户打字：canonical 已是最新的 → 两者一致 → 不回灌（附件不会丢）；
     *  - 撤销：canonical 已被历史快照精确恢复 → 两者一致 → 不回灌（恢复不被覆盖）；
     *  - 外部写入（AI 生成）：canonical 还没变 → 两者不一致 → 回灌。
     */
    const currentPlainText = promptContents.read(node.key)?.plainText ?? "";
    if (next === currentPlainText) return;
    lastExternalTextRef.current = next;
    if (next === "") {
      /*
       * 回到「没有提示词」：整体清空。
       *
       * 之前的 `if (next)` 守卫让空串**什么都不做** —— 撤销到空时编辑器里仍是
       * 新文字，而节点状态行按 `config.generatedPrompt` 显示 0 字，撤销看起来
       * 完全没有发生。
       */
      promptContents.replaceText(node.key, "", mentionCandidates);
      return;
    }
    /*
     * 用纯文本回灌 canonical，但**保留附件与 @引用**。
     *
     * 画布的撤销栈只存 `config.generatedPrompt` 这份纯文本镜像（canonical 文档
     * 不在历史切片里），撤销后只能靠它回灌。而附件**根本不进 plainText**
     * （`viewFromDocument` 里附件只计数、不进正文）—— 用 `replaceText` 回灌会把
     * 整篇文档压成一条纯文本，附件被**永久丢弃**，用户根本不知道发生过什么。
     *
     * 所以这里用「保留附件」的版本：文本回退，附件与 @引用的素材身份保住。
     *
     * 「整篇替换」（AI 生成新提示词）走的是另一条路：WorkspaceApp 在写 config
     * 之前会先清空模块里的文档，所以那时这里保不住任何附件 —— 旧附件确实该清掉。
     */
    promptContents.replaceTextKeepingAttachments(node.key, next, mentionCandidates);
  }, [node.config.generatedPrompt, node.key, promptContents, mentionCandidates]);

  const handlePromptTextChange = useCallback(
    (text: string) => {
      // 用户编辑产生的变化才回写到 generatedPrompt；外部写入触发的变化跳过。
      if (text === lastExternalTextRef.current) return;
      lastExternalTextRef.current = text;
      onChange({
        ...node.config,
        generatedPrompt: text,
      });
    },
    [node.config, onChange],
  );

  /** 输出编辑器的会话出口（稳定引用，避免编辑器每渲染一次就重挂一次会话）。 */
  const handleOutputSession = useCallback((session: PromptContentEditorSession | null) => {
    outputSessionRef.current = session;
  }, []);

  // 打开编辑区后把光标放进输出编辑器；落不进去（如编辑器还没挂上）也要回报，
  // 否则画布上的「待聚焦」标记会一直挂着。
  useEffect(() => {
    if (!autoFocusOutput) return;
    outputSessionRef.current?.focus();
    onOutputFocusHandled?.(node.key);
  }, [autoFocusOutput, node.key, onOutputFocusHandled]);

  // 新消息出现时把对话区滚动到底部。
  useEffect(() => {
    const element = conversationRef.current;
    if (element == null) return;
    element.scrollTop = element.scrollHeight;
  }, [conversation.length, running]);

  useEffect(() => {
    const element = nodeElementRef.current;
    if (element == null) return;
    const reportSize = () => {
      if (element.offsetWidth > 0 && element.offsetHeight > 0) {
        onSizeChange(node.key, { width: element.offsetWidth, height: element.offsetHeight });
      }
    };
    reportSize();
    if (typeof ResizeObserver === "undefined") return;
    const observer = new ResizeObserver(reportSize);
    observer.observe(element);
    return () => observer.disconnect();
  }, [node.key, onSizeChange]);

  return (
    <div
      ref={nodeElementRef}
      className={`canvas-gen-node canvas-gen-node--prompt${selected ? " is-selected" : ""}${dragging ? " is-dragging" : ""}`}
      data-connection-target={node.key}
      aria-busy={running}
      onMouseDown={(event) => {
        const target = event.target as HTMLElement;
        if (
          target.closest(
            "textarea, select, button, .canvas-prompt-node__body, .canvas-text-generator",
          )
        ) {
          onSelect(node.key);
          return;
        }
        onSelect(node.key);
        onNodeDragStart(node.key, node.x, node.y, event.clientX, event.clientY);
      }}
    >
      <div className="canvas-gen-node__header">
        <span className="canvas-gen-node__type canvas-gen-node__type--prompt">
          <span className="canvas-gen-node__type-icon" aria-hidden="true">
            <NodeTypeIcon kind="prompt" size={16} />
          </span>
          <span className="canvas-gen-node__type-copy">
            <strong>{descriptor.kindLabel}</strong>
            <small>{selectedModel?.displayName ?? "文本模型待配置"}</small>
          </span>
        </span>
      </div>

      <div className="canvas-prompt-node__body">
        <details className="canvas-prompt-node__guide nodrag">
          <summary>使用说明</summary>
          <strong>把创意变成可执行的提示词</strong>
          <span>每次生成或优化都会携带之前的对话。连接的图片、视频或文本可作为参考，最新输出会传给下游节点。</span>
        </details>
        {sourceConnections.length > 0 ? (
          <div className="canvas-prompt-node__connections">
            <span>参考素材（多模态理解）</span>
            <ul aria-label="已连入的参考素材">
              {sourceConnections.map((connection) => (
                <li key={connection.edgeId}>
                  <AutoSizeThumb
                    previewUrl={connection.previewUrl}
                    kind={connection.kind}
                    height="2.5rem"
                    maxWidth="7rem"
                  />
                  <span>{connection.name}</span>
                  <button
                    type="button"
                    aria-label={`解除连线：${connection.name}`}
                    onMouseDown={(event) => event.stopPropagation()}
                    onClick={() => onUnlink(connection.edgeId)}
                  >
                    <Icon name="x" aria-hidden="true" size="xs" />
                  </button>
                </li>
              ))}
            </ul>
          </div>
        ) : null}
        <div className="canvas-prompt-node__task" role="group" aria-label="提示词操作">
          <button
            type="button"
            aria-pressed={node.config.task === "generate"}
            className={node.config.task === "generate" ? "is-active" : ""}
            onMouseDown={(event) => event.stopPropagation()}
            onClick={() => onChange({ ...node.config, task: "generate" })}
          >
            生成
          </button>
          <button
            type="button"
            aria-pressed={node.config.task === "optimize"}
            className={node.config.task === "optimize" ? "is-active" : ""}
            onMouseDown={(event) => event.stopPropagation()}
            onClick={() => onChange({ ...node.config, task: "optimize" })}
          >
            优化
          </button>
        </div>
        <div className="canvas-prompt-node__fields">
          <label className="canvas-prompt-node__field">
            <span>文本模型供应商</span>
            <CanvasSelect
              ariaLabel="提示词文本模型供应商"
              value={node.config.modelSelection.providerId}
              options={[
                ...(node.config.modelSelection.providerId
                  ? []
                  : [{ value: "", label: "请选择供应商" }]),
                ...(node.config.modelSelection.providerId && !selectedProvider
                  ? [
                      {
                        value: node.config.modelSelection.providerId,
                        label: `${node.config.modelSelection.providerId}（不可用）`,
                      },
                    ]
                  : []),
                ...textModelProviders.map((entry) => ({
                  value: entry.provider.id,
                  label: entry.provider.displayName,
                })),
              ]}
              onChange={(providerId) => {
                const modelDefinitionId =
                  textModelProviders.find((entry) => entry.provider.id === providerId)?.models[0]
                    ?.definitionId ?? "";
                onChange({
                  ...node.config,
                  modelSelection: { providerId, modelDefinitionId },
                });
              }}
            />
          </label>
          <label className="canvas-prompt-node__field">
            <span>文本模型</span>
            <CanvasSelect
              ariaLabel="提示词文本模型"
              value={node.config.modelSelection.modelDefinitionId}
              options={[
                ...(node.config.modelSelection.modelDefinitionId
                  ? []
                  : [
                      {
                        value: "",
                        label: availableModels.length > 0 ? "请选择文本模型" : "没有可用文本模型",
                      },
                    ]),
                ...(node.config.modelSelection.modelDefinitionId && !selectedModel
                  ? [
                      {
                        value: node.config.modelSelection.modelDefinitionId,
                        label: `${node.config.modelSelection.modelDefinitionId}（不可用）`,
                      },
                    ]
                  : []),
                ...availableModels.map((model) => ({
                  value: model.definitionId,
                  label: model.displayName,
                })),
              ]}
              onChange={(modelDefinitionId) =>
                onChange({
                  ...node.config,
                  modelSelection: {
                    ...node.config.modelSelection,
                    modelDefinitionId,
                  },
                })
              }
            />
          </label>
        </div>
        <div
          ref={conversationRef}
          className="canvas-screenplay-node__conversation canvas-prompt-node__conversation nodrag"
          role="log"
          aria-label="提示词多轮对话"
          aria-live="polite"
        >
          {conversation.length === 0 && !(running && streamingText) ? (
            <div className="canvas-screenplay-node__empty">
              <strong>从一句创意或待优化提示词开始</strong>
              <span>每一轮都会带上之前的全部对话；最新输出会自动下发给连接的图片或视频节点。</span>
            </div>
          ) : (
            conversation.map((entry) => (
              <article
                key={entry.id}
                className={`canvas-screenplay-node__message is-${entry.role}`}
              >
                <span>{promptConversationRoleLabel(entry.role)}</span>
                <MarkdownView content={entry.content} />
              </article>
            ))
          )}
          {running && streamingText ? (
            // 流式草稿：模型还在生成时就把已收到的正文展示出来，任务完成后由
            // 节点配置里的完整结果取代（父组件在 finally 里清空本字段）。
            <article
              className="canvas-screenplay-node__message is-assistant is-streaming"
              data-testid="streaming-text"
            >
              <span>正在生成（已接收 {streamingText.length} 字符）</span>
              <MarkdownView content={streamingText} />
            </article>
          ) : null}
          {running ? (
            <div className="canvas-screenplay-node__thinking" role="status">
              <Icon name="circle-notch" aria-hidden="true" className="spin-icon" size="sm" />
              正在调用文本模型…
            </div>
          ) : null}
        </div>
        <label className="canvas-prompt-node__field">
          <span>{node.config.task === "generate" ? "创意 / 需求" : "待优化提示词"}</span>
          <ImeTextarea
            aria-label={node.config.task === "generate" ? "创意或需求" : "待优化提示词"}
            placeholder={node.config.task === "generate"
              ? "例如：雨夜站台，女孩撑伞等候列车，电影感"
              : "粘贴一段已有提示词，补充镜头、主体和风格细节"}
            value={node.config.sourcePrompt}
            disabled={running}
            onValueChange={(sourcePrompt) => onChange({ ...node.config, sourcePrompt })}
          />
        </label>
        <div className="canvas-screenplay-node__composer-actions canvas-prompt-node__composer-actions">
          <span>Ctrl / ⌘ + Enter 发送</span>
          <button
            type="button"
            className="canvas-gen-node__start canvas-gen-node__start--labeled canvas-prompt-node__run"
            data-canvas-generate=""
            aria-label={taskLabel}
            aria-describedby={error ? `text-node-error-${node.key}` : undefined}
            data-state={running ? "loading" : undefined}
            disabled={running || !selectionReady}
            title={!selectionReady ? "请先选择可用的文本模型" : `调用文本模型${taskLabel}`}
            onMouseDown={(event) => event.stopPropagation()}
            onClick={(event) => {
              event.stopPropagation();
              onSelect(node.key);
              onRun(node.key);
            }}
          >
            {running ? (
              <Icon name="circle-notch" aria-hidden="true" className="spin-icon" size="md" />
            ) : (
              <Icon name="sparkle" aria-hidden="true" size="md" />
            )}
            <span>{running ? "调用中" : taskLabel}</span>
          </button>
        </div>
        <div className="canvas-prompt-node__field">
          <label htmlFor={promptOutputId}>输出提示词</label>
          <div className="canvas-prompt-node__output-editor">
            <PromptMentionInput
              nodeKey={node.key}
              candidates={mentionCandidates}
              aliveCanvasNodeKeys={aliveCanvasNodeKeys}
              registerInput={registerPromptInput}
              labelledBy={promptOutputId}
              describedBy={promptOutputId}
              expandable={expandable}
              onTextChange={handlePromptTextChange}
              onSession={handleOutputSession}
            />
          </div>
        </div>
        <div className="canvas-prompt-node__status" role="status" aria-live="polite">
          <span className={node.config.generatedPrompt ? "is-ready" : ""}>{promptStatusText}</span>
        </div>
        {error ? (
          <ErrorAlert
            id={`text-node-error-${node.key}`}
            error={error}
            hint="检查本轮消息、上游内容、参考素材与文本模型设置后再试；已生成的正文会保留。"
          />
        ) : null}
        {targetConnections.length > 0 ? (
          <div className="canvas-prompt-node__connections">
            <span>已连接目标</span>
            <ul aria-label="已连接的生成节点">
              {targetConnections.map((connection) => (
                <li key={connection.edgeId}>
                  <span>
                    {connection.kind === "image"
                      ? "图片"
                      : connection.kind === "audio"
                        ? "音频"
                        : "视频"}
                    节点 · {connection.name}
                  </span>
                  <button
                    type="button"
                    aria-label={`解除连线：${connection.name}`}
                    onMouseDown={(event) => event.stopPropagation()}
                    onClick={() => onUnlink(connection.edgeId)}
                  >
                    <Icon name="x" aria-hidden="true" size="xs" />
                  </button>
                </li>
              ))}
            </ul>
          </div>
        ) : null}
      </div>
      <button
        type="button"
        className="node-port node-port--right node-port--prompt canvas-prompt-node__port"
        aria-label="拖出提示词连线"
        title="连接其他节点，传递输出文本与上游参考素材"
        onMouseDown={(event) => {
          event.stopPropagation();
          onConnectionStart(node.key);
        }}
        onClick={(event) => event.stopPropagation()}
      >
        <span className="sr-only">拖出提示词连线</span>
      </button>
    </div>
  );
}
