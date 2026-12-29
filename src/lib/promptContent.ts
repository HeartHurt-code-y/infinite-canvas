import { Editor } from "@tiptap/core";
import { closeHistory } from "@tiptap/pm/history";
import type { Node as ProseMirrorNode } from "@tiptap/pm/model";
import { Selection } from "@tiptap/pm/state";
import { Mapping, StepMap } from "@tiptap/pm/transform";
import { autoLinkHintKey, currentAutoLinkHints, findAutoLinkHints, PromptAutoLinkPreview, setAutoLinkHints } from "./promptAutoLinkPreview";
import type { AutoLinkTags } from "./promptAutoLinkTags";
import { diffArrays } from "diff";
import type {
  ExplicitMediaInput,
  ExplicitMediaTarget,
  MediaReferenceTarget,
  MediaType,
  PromptSegment,
} from "./backend";
import {
  buildReferenceCatalog,
  candidateTarget,
  createPromptReference,
  normalizePromptReferenceText,
  rebindDanglingPromptReferences,
  refreshConnectedPromptReferencePositions,
  resolvePromptReferences,
  referenceQueryInText,
  referenceCandidateFromTarget,
  type PromptReferenceCandidate,
  type PromptReferenceRebind,
} from "./promptReferences";
import { scanOrdinalMentions, type PromptOrdinalInput, type PromptUnboundMention } from "./promptOrdinalMentions";
import { promptReferencePreview } from "./promptReferencePreview";
import { decodeMediaReferenceTarget, sameMediaReferenceTarget } from "./promptReferenceTarget";
import {
  appendStyledText,
  normalizePromptTextStyle,
  PROMPT_INLINE_MARKS,
  samePromptTextStyle,
  serializePromptTextMarkdown,
  type PromptBlockKind,
  type PromptInlineMark,
  type PromptTextStyle,
} from "./promptRichText";
import {
  createPromptTiptapExtensions,
  plainTextToTiptapContent,
  promptAttachmentToTiptapNode,
  PROMPT_TIPTAP_MARK_REFERENCE_NODE,
  promptDocumentFromTiptapJson,
  promptDocumentToTiptapJson,
  promptMarkReferenceToTiptapNode,
  promptReferenceToTiptapNode,
  promptReferenceTargetFromElement,
  type PromptMarkReferencePresentation,
} from "./promptTiptap";

export type { PromptMarkReferencePresentation } from "./promptTiptap";

export const PROMPT_AUTO_DETECT_DEBOUNCE_MS = 200;
const PROMPT_REFERENCE_FRESH_MS = 2200;
export interface AutoMentionResolutionResult {
  readonly converted: number;
  readonly ambiguous: number;
  readonly pending: number;
  /**
   * 正文里写了、但读不出确定序号的位置词（「第一张」「图3」）。它们保持原样，
   * 报给调用方是为了让状态条能说清楚「为什么这一处没绑定」，而不是笼统地说没识别到。
   */
  readonly unbound: readonly PromptUnboundMention[];
}

const NO_UNBOUND: readonly PromptUnboundMention[] = [];

function unboundPromptOrdinals(
  document: PromptContentDocumentV1,
  inputs: readonly PromptOrdinalInput[],
  mode: "all" | "explicit",
): readonly PromptUnboundMention[] {
  const issues = document.items.flatMap(item => item.kind === "text" && item.block !== "code"
    ? scanOrdinalMentions(item.text, inputs, mode).unbound
    : []);
  return [...new Map(issues.map(issue => [issue.text, issue])).values()];
}

export function describePromptContentCandidates<T extends PromptReferenceCandidate>(
  candidates: readonly T[],
  ambiguousPattern?: string,
) {
  const catalog = buildReferenceCatalog(candidates);
  return {
    aliases: catalog.aliases,
    ambiguousPatternCount: catalog.ambiguousPatternCount,
    ambiguityOptions: ambiguousPattern == null ? [] : catalog.options(ambiguousPattern),
    search: (query: string) => catalog.search(query),
  };
}

export type { PromptBlockKind, PromptInlineMark, PromptTextStyle } from "./promptRichText";

/**
 * 提示内容的持久化真相。DOM、dataset、chip class 与零宽光标锚点只属于 adapter。
 * text 条目可携带富格式（见 PromptTextStyle）；缺省字段即普通段落纯文本，
 * 与 v1 存量文档逐字节兼容。
 */
export interface PromptContentDocumentV1 {
  readonly schema: "prompt-content";
  readonly version: 1;
  readonly items: readonly PromptContentItem[];
}

export type PromptContentItem =
  | PromptContentTextItem
  | PromptContentMediaReferenceItem
  | PromptContentMarkReferenceItem
  | PromptContentPendingReferenceItem
  | PromptContentAttachmentItem;

/** 直接插入编辑器的媒体/文件附件；不挂在画布节点上，提交时随显式媒体输入发出。 */
export interface PromptContentAttachmentItem {
  readonly kind: "attachment";
  readonly attachmentId: string;
  /** local_asset / local_base64_asset / local_file 之一；不带 canvasNodeKey。 */
  readonly target: MediaReferenceTarget;
  readonly name: string;
  /** "document" 目前仅向前兼容存储：生成通道尚不支持文档 target，摄取侧暂只收媒体文件。 */
  readonly mediaType: "image" | "video" | "audio" | "document";
  /** 是否为所在块的最后一个行内节点（见 PromptContentMediaReferenceItem.trailing）。 */
  readonly trailing?: boolean;
  /**
   * 所在块的类型（"bullet" / "ordered" / "blockquote" / 标题 …）与缩进层级。
   *
   * chip 本身不带正文，早期只靠 `trailing` 猜「它属于哪个块」—— 而「块末尾的
   * chip」与「下一个块开头的 chip」在条目序列上完全同形，判错就会把两个列表项
   * 焊成一个（第二个列表项整条消失，且每次落盘都从编辑器 JSON 重新推导 →
   * 固化进存档）。
   *
   * 正向转换时块上下文是**已知**的（`walkInline` 拿得到 style），存下来即可
   * 让反向转换精确还原。缺省（undefined）表示「旧存档，没有块信息」：反向
   * 转换退回按 `trailing` 猜的旧路径，行为与加字段之前完全一致。
   */
  readonly block?: string;
  readonly indent?: number;
}

export interface PromptContentTextItem extends PromptTextStyle {
  readonly kind: "text";
  readonly text: string;
}

export interface PromptContentMediaReferenceItem {
  readonly kind: "media_reference";
  readonly mentionId: string;
  /** 画布实例身份独立于来源身份存在，避免相同来源的重复节点被错误合并。 */
  readonly canvasNodeKey: string;
  readonly target: MediaReferenceTarget;
  readonly displayNameSnapshot: string;
  readonly learnedPattern?: string;
  readonly aliasSnapshot?: string;
  /**
   * 建立引用时它在目标节点媒体清单里的位置（0 起）。素材被换成另一份、又填回同一个
   * 位置时，靠它判断「这一处引用要跟着新素材走」，而不是按名称去猜。
   */
  readonly slotSnapshot?: number;
  /**
   * 这个引用是不是**所在块的最后一个行内节点**。
   *
   * canonical 把 chip 存成独立条目后，「列表项里夹了一个 @引用」与
   * 「列表项末尾放了个 @引用、下一行才是新列表项」在条目序列上**完全同形**，
   * 反向转换无法判断该不该合并 —— 判错就会把一个列表项裂成两个、
   * 有序列表编号错位（AGENTS.md 明令禁止的「存盘后结构永久损坏」）。
   *
   * 靠这个标记区分：块内中间的 chip（trailing 不为 true）后面还有同块文本，
   * 说明它和后面的文本属于**同一个**列表项；块末尾的 chip（trailing=true）
   * 后面即使还有同块文本，那也是**下一个**列表项。
   *
   * 缺省（undefined）按「**块末尾**」处理：旧存档没有这个字段，而旧行为是
   * 「chip 视为块末尾、下一个同块条目另起列表项」。若把缺省当成「块中间」，
   * 旧存档的 chip 会被并进下一个列表项 —— 列表项被吞掉、有序编号错位，
   * 且每次落盘都从编辑器 JSON 重新推导，一次重开就固化成 AGENTS.md 明令禁止的
   * 「存盘后结构永久损坏」。
   */
  readonly trailing?: boolean;
  /**
   * 所在块的类型与缩进层级。
   *
   * chip 本身不带正文，早期只靠 `trailing` 猜「它属于哪个块」—— 而「块末尾的
   * chip」与「下一个块开头的 chip」在条目序列上完全同形，判错就会把两个列表项
   * 焊成一个（第二个列表项整条消失，且每次落盘都从编辑器 JSON 重新推导 →
   * 固化进存档）。
   *
   * 正向转换时块上下文是**已知**的（`walkInline` 拿得到 style），存下来即可让
   * 反向转换精确还原。缺省（undefined）表示「旧存档，没有块信息」：反向转换
   * 退回按 `trailing` 猜的旧路径，行为与加字段之前完全一致。
   */
  readonly block?: string;
  readonly indent?: number;
}

export interface PromptContentPendingReferenceItem {
  readonly kind: "pending_reference";
  readonly normalizedPattern: string;
  readonly displayText: string;
  readonly candidateCount: number;
  /**
   * 这个待确认引用是不是**所在块的最后一个行内节点**。
   *
   * 与其它 chip 同义：块内中间（trailing 非 true）说明它与后面的同块文本属于
   * **同一个**列表项；块末尾（trailing=true）说明后面的同块文本属于**下一个**。
   *
   * 缺省按「块末尾」处理：待确认 chip 没有这个字段的旧存档，正向转换也从未写过
   * 它，若按「块中间」解释，待确认 chip 后面的**下一个列表项**会被并进当前项
   * ——列表结构被吞并（普通 UI 即可触发：列表项末尾输入一个歧义的 @素材名）。
   */
  readonly trailing?: boolean;
  /** 所在块的类型与缩进层级（见 PromptContentMediaReferenceItem.block）。 */
  readonly block?: string;
  readonly indent?: number;
}

/**
 * 标注引用：引用的是画面上的区域标记（视频局部编辑），没有可下载的来源身份。
 * 它在编辑态里保留「可整块删除、不会从中间被切开」的引用身份；导出提示词时展开为
 * 自述正文，因此冻结段与持久化文档里只会出现 text / media_reference 两种条目。
 */
export interface PromptContentMarkReferenceItem {
  readonly kind: "mark_reference";
  readonly mentionId: string;
  /** 标记的稳定身份；编号会随删除变化，引用必须按它对齐区域。 */
  readonly markId: string;
  /** 插入当时的编号快照；展示编号由 presentation 提供，导出使用最新编号。 */
  readonly labelSnapshot: string;
  /** 不含编号的区域描述（颜色、工具、画面范围）。 */
  readonly descriptionSnapshot: string;
  readonly color: string;
  /** 是否为所在块的最后一个行内节点（见 PromptContentMediaReferenceItem.trailing）。 */
  readonly trailing?: boolean;
  /** 所在块的类型与缩进层级（见 PromptContentMediaReferenceItem.block）。 */
  readonly block?: string;
  readonly indent?: number;
}

/** 插入标注引用时的输入；mentionId 由会话生成，同一个标记可以被引用多次。 */
export interface PromptMarkReferenceInput {
  readonly markId: string;
  readonly label: string;
  readonly description: string;
  readonly color: string;
  /** 没有明确输入光标时追加到末尾；元素标记的异步识别不把新引用插到文首。 */
  readonly append?: boolean;
  /** 交互插入的元素引用两侧留空格，避免与已有正文连在一起。 */
  readonly padded?: boolean;
  /**
   * 该标记所在画面的缩略图（data URL），仅用于让 @ 候选看得见「这一处标的是什么」。
   * 取帧是异步的，因此可能缺省；缺省时候选退回标记色占位框。
   */
  readonly thumbnail?: string | undefined;
}

/** 标注引用展开为提示词正文的统一写法。 */
export function formatMarkReferenceText(label: string, description: string): string {
  return `${label}（${description}）`;
}

export interface PromptContentConnection {
  readonly key: string;
  readonly name: string;
  readonly kind: MediaType;
  readonly target: ExplicitMediaTarget;
  /** 显式媒体输入的角色（如首帧/参考图/文档/网页）；缺省时由后端按素材类型推导。 */
  readonly role?: string;
  /** 该素材在目标生成节点媒体清单里的位置（0 起），与 @ 候选共享同一份位置信息。 */
  readonly slotIndex?: number | undefined;
}

function appendPromptAttachments(
  connections: readonly PromptContentConnection[],
  items: readonly PromptContentItem[],
): PromptContentConnection[] {
  const inputs = [...connections];
  for (const item of items) {
    if (item.kind !== "attachment") continue;
    const target = { ...item.target, canvasNodeKey: item.target.canvasNodeKey ?? `attachment:${item.attachmentId}` };
    if (inputs.some(input => sameMediaReferenceTarget(target, input.target))) continue;
    inputs.push({ key: target.canvasNodeKey, name: item.name, kind: target.mediaType,
      target, role: item.mediaType === "document" ? "document" : "" });
  }
  return inputs;
}

/** Editing and submission use the same attachment identity and append order. */
export function promptContentReferenceCandidates(
  candidates: readonly PromptReferenceCandidate[],
  attachments: readonly PromptContentAttachmentItem[],
  mixedReferenceOrder = false,
): readonly PromptReferenceCandidate[] {
  const inputs = candidates.map(candidate => ({ key: candidate.canvasNodeKey, name: candidate.name,
    kind: candidate.kind, target: candidateTarget(candidate) }));
  const all = appendPromptAttachments(inputs, attachments);
  const counters = new Map<MediaType, number>();
  let contentIndex = 0;
  for (const [index, candidate] of candidates.entries()) {
    counters.set(candidate.kind, Math.max(counters.get(candidate.kind) ?? 0,
      candidate.typePosition ?? (counters.get(candidate.kind) ?? 0) + 1));
    contentIndex = Math.max(contentIndex, candidate.contentIndex ?? index + 1);
  }
  const connected = mixedReferenceOrder ? candidates.map((candidate, index) => ({
    ...candidate, displayPosition: candidate.contentIndex ?? index + 1,
  })) : candidates;
  return [...connected, ...all.slice(inputs.length).map(input => {
    const typePosition = (counters.get(input.kind) ?? 0) + 1;
    counters.set(input.kind, typePosition);
    const index = ++contentIndex;
    return referenceCandidateFromTarget({ canvasNodeKey: input.key, name: input.name,
      target: input.target as MediaReferenceTarget, typePosition, contentIndex: index,
      displayPosition: mixedReferenceOrder ? index : undefined });
  })];
}

export type PromptContentIssue =
  | {
      readonly kind: "pending_reference";
      readonly normalizedPattern: string;
      readonly displayText: string;
      readonly candidateCount: number;
    }
  | {
      readonly kind: "disconnected_reference";
      readonly mentionId: string;
      readonly canvasNodeKey: string;
      readonly displayName: string;
    }
  | {
      readonly kind: "reference_identity_changed";
      readonly mentionId: string;
      readonly canvasNodeKey: string;
      readonly displayName: string;
    }
  | { readonly kind: "unbound_ordinal_reference"; readonly text: string; readonly candidateCount: number }
  | { readonly kind: "empty_prompt" };

export interface PromptContentView {
  readonly document: PromptContentDocumentV1;
  readonly segments: readonly PromptSegment[];
  readonly plainText: string;
  readonly characterCount: number;
  readonly referenceCount: number;
  readonly pendingCount: number;
  readonly attachmentCount: number;
  readonly issues: readonly PromptContentIssue[];
}

/** 新冻结的输入必须携带完整编号；历史请求 DTO 仍可兼容没有编号的旧数据。 */
type NumberedExplicitMediaInput = ExplicitMediaInput & {
  readonly typePosition: number;
  readonly contentIndex: number;
};

export type PromptGenerationPreparation =
  | {
      readonly ok: true;
      readonly frozen: {
        readonly segments: readonly PromptSegment[];
        readonly explicitMedia: readonly NumberedExplicitMediaInput[];
        readonly mentionedCanvasNodeKeys: ReadonlySet<string>;
        readonly plainText: string;
      };
    }
  | { readonly ok: false; readonly issues: readonly PromptContentIssue[] };

export type PromptPlainTextPreparation =
  | { readonly ok: true; readonly text: string }
  | { readonly ok: false; readonly issues: readonly PromptContentIssue[] };

export interface PromptConnectionUpdateOptions {
  /**
   * 画布上仍然存在的节点 key。缺省表示调用方不知道实例存亡，此时不做任何自愈重连。
   * 只有「被引用的实例已经不在画布上」才允许按来源/同名素材重连；仅解除连线时节点还在，
   * 引用保持灰化交给用户决定。
   */
  readonly aliveCanvasNodeKeys?: ReadonlySet<string> | undefined;
  readonly mixedReferenceOrder?: boolean | undefined;
}

export interface PromptContentEditorSession {
  attach(element: HTMLDivElement | null, attributes?: Readonly<Record<string, string>>): void;
  /** 只刷新空态占位，不替换文档或重建会话。 */
  setPlaceholder(placeholder?: string): void;
  isComposing(): boolean;
  /**
   * 连线集合变化时的唯一入口：同步候选、自愈失效引用、刷新 chip 状态、识别正文里新出现的 @。
   * 返回本次自动重连的引用（空数组表示没有自愈发生），供调用方按重连原因给出反馈。
   */
  updateConnections(
    candidates: readonly PromptReferenceCandidate[],
    options?: PromptConnectionUpdateOptions,
  ): readonly PromptReferenceRebind[];
  acceptNativeInput(): PromptContentView;
  insertReference(candidate: PromptReferenceCandidate): PromptContentView;
  /** 在光标处插入标注引用；同一标记可以插入多次，每次都是独立的引用身份。 */
  insertMarkReference(input: PromptMarkReferenceInput): PromptContentView;
  /** 标记被删除后同步删除它的引用，避免提示词里留下指向不存在区域的描述。 */
  removeMarkReferences(markIds: readonly string[]): number;
  /** 更新标注引用的展示编号与所属帧；只影响渲染，不改写文档里的快照。 */
  updateMarkReferencePresentation(
    presentation: ReadonlyMap<string, PromptMarkReferencePresentation>,
  ): void;
  pastePlainText(text: string, previewAutoLink?: boolean): AutoMentionResolutionResult;
  previewAutoLink(): void;
  updateAutoLinkTags(tags: AutoLinkTags | undefined): void;
  clearAutoLink(reject?: boolean): boolean;
  acceptAutoLink(all: boolean, index?: number): boolean;
  autoLinkHintCount(): number;
  autoResolve(options?: {
    readonly fresh?: boolean;
    readonly mode?: "explicit" | "names";
  }): AutoMentionResolutionResult;
  confirmPending(pattern: string, candidate: PromptReferenceCandidate): number;
  reconcileConnections(): number;
  replaceText(text: string): AutoMentionResolutionResult;
  /**
   * 用纯文本替换内容，但**保留**已有的附件与已解析的 @引用。
   *
   * 为什么需要它：画布的撤销栈只存 `config.generatedPrompt` 这份**纯文本镜像**
   * （canonical 文档不在历史切片里）。撤销后用纯文本回灌 canonical，会把整篇
   * 文档压成一条纯文本 item —— 而附件（`attachment`）**根本不进 plainText**
   * （见 `viewFromDocument`：附件只计数、不进正文），所以附件会被**永久丢弃**，
   * 用户无从察觉。@引用的素材身份绑定也会退化成「按名字重新认领」。
   *
   * 这个方法用于「撤销回灌」这条路径：文本回退、附件与引用保住。
   * 「整篇替换」（外部写入新提示词）仍用 `replaceText` —— 那时旧附件确实该清掉。
   */
  replaceTextKeepingAttachments(text: string): AutoMentionResolutionResult;
  aliases(): readonly { readonly candidateIndex: number; readonly label: string }[];
  ambiguityCount(): number;
  ambiguityOptions(
    pattern: string,
  ): ReturnType<ReturnType<typeof buildReferenceCatalog>["options"]>;
  mentionQueryAtCaret(): string | null;
  removeMentionQueryAtCaret(): boolean;
  pendingAt(target: EventTarget | null): {
    readonly normalizedPattern: string;
    readonly displayText: string;
  } | null;
  firstPending(): {
    readonly normalizedPattern: string;
    readonly displayText: string;
  } | null;
  freshResolvedNames(): readonly string[];
  read(): PromptContentView;
  snapshot(): PromptContentDocumentV1;
  restore(persisted: unknown): PromptContentView;
  preparePlainText(): PromptPlainTextPreparation;
  prepareGeneration(context: {
    readonly connections: readonly PromptContentConnection[];
    readonly allowMediaOnly: boolean;
    readonly mixedReferenceOrder?: boolean;
  }): PromptGenerationPreparation;
  focusIssue(issue: PromptContentIssue): boolean;
  /**
   * 把光标放进编辑器。
   *
 * 用途：画布上「自己编写内容」这类入口需要**聚焦已有编辑器**，
 * 而不是新建一个输入框 —— 编辑器里有 @引用与附件，焦点切过去用户接着写就行。
 * 编辑器还没挂载（节点未渲染）时返回 false，调用方据此决定是否退化处理。
   */
  focus(): boolean;
  /** Focus the rich text at the pointer position used to enter inline editing. */
  focusAtCoordinates(left: number, top: number): boolean;
  /** 应用/取消行内格式（粗体、斜体等）；无编辑器或输入法组合期间为空操作。 */
  toggleInlineMark(mark: PromptInlineMark): void;
  /** 切换块级结构；"paragraph" 表示退回普通段落。 */
  toggleBlockFormat(block: PromptBlockKind | "paragraph"): void;
  /** 光标处的当前格式状态，供工具栏高亮。 */
  activeFormats(): {
    readonly marks: readonly PromptInlineMark[];
    readonly block: PromptBlockKind | "paragraph";
  };
  /** 订阅格式状态变化（选择区或内容事务）；返回退订函数。 */
  subscribeFormatChanges(listener: () => void): () => void;
  /** 在光标处插入媒体/文件附件；摄取方负责先完成暂存，这里只落文档。 */
  insertAttachments(attachments: readonly PromptContentAttachmentItem[]): PromptContentView;
}

export interface PromptContentModule {
  /** 订阅节点提示内容，供画布摘要读取；DOM 卸载时仍保留原会话。 */
  subscribe(nodeKey: string, listener: () => void): () => void;
  adoptEditor(nodeKey: string, session: PromptContentEditorSession | null): void;
  remove(nodeKey: string): PromptContentDocumentV1 | null;
  restoreDocument(nodeKey: string, document: PromptContentDocumentV1): void;
  replaceText(
    nodeKey: string,
    text: string,
    candidates: readonly PromptReferenceCandidate[],
  ): AutoMentionResolutionResult | null;
  /**
   * 用纯文本替换内容但保留附件与 @引用（撤销回灌用）。
   * 语义见 `PromptContentEditorSession.replaceTextKeepingAttachments`。
   */
  replaceTextKeepingAttachments(
    nodeKey: string,
    text: string,
    candidates: readonly PromptReferenceCandidate[],
  ): AutoMentionResolutionResult | null;
  preparePlainText(nodeKey: string): PromptPlainTextPreparation | null;
  prepareGeneration(
    nodeKey: string,
    context: {
      readonly connections: readonly PromptContentConnection[];
      readonly allowMediaOnly: boolean;
      readonly mixedReferenceOrder?: boolean;
    },
  ): PromptGenerationPreparation | null;
  focusIssue(nodeKey: string, issue: PromptContentIssue): boolean;
  read(nodeKey: string): PromptContentView | null;
  snapshotAll(nodeKeys?: ReadonlySet<string>): Readonly<Record<string, PromptContentDocumentV1>>;
  restoreAll(
    persisted: Readonly<Record<string, PromptContentDocumentV1 | string>>,
  ): { readonly ok: true } | { readonly ok: false; readonly invalidNodeKeys: readonly string[] };
  /**
   * 只恢复快照里有的节点，不动其它节点（撤销用；语义见实现）。
   */
  restoreSubset(
    persisted: Readonly<Record<string, PromptContentDocumentV1 | string>>,
  ): { readonly ok: true } | { readonly ok: false; readonly invalidNodeKeys: readonly string[] };
}

const EMPTY_DOCUMENT: PromptContentDocumentV1 = {
  schema: "prompt-content",
  version: 1,
  items: [],
};

/** 提示词输入框的默认占位文案；复用该编辑器的场景可传入更贴合自身的文案。 */
const DEFAULT_PROMPT_PLACEHOLDER = "描述画面…输入 @ 选择已连接素材";

const BLOCK_ELEMENTS = new Set(["DIV", "P", "LI"]);

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value != null && !Array.isArray(value);
}

function appendText(items: PromptContentItem[], text: string): void {
  appendStyledText(
    items,
    text.replaceAll("\u200b", "").replaceAll("\r\n", "\n").replaceAll("\r", "\n"),
  );
}

function endsWithNewline(items: readonly PromptContentItem[]): boolean {
  const last = items.at(-1);
  return last?.kind === "text" && last.text.endsWith("\n");
}

/** 白名单读取 DOM；未知标签只递归提取文字，不保留 HTML、style 或事件属性。 */
function documentFromDom(root: HTMLElement): PromptContentDocumentV1 {
  const items: PromptContentItem[] = [];
  const walk = (parent: Node) => {
    const children = Array.from(parent.childNodes);
    children.forEach((child, index) => {
      if (child.nodeType === Node.TEXT_NODE) {
        appendText(items, child.textContent ?? "");
        return;
      }
      if (!(child instanceof HTMLElement)) return;
      if (child.tagName === "SCRIPT" || child.tagName === "STYLE") return;
      if (child.tagName === "BR") {
        appendText(items, "\n");
        return;
      }
      const mentionId = child.dataset["mentionId"];
      if (mentionId != null) {
        const target = promptReferenceTargetFromElement(child);
        const canvasNodeKey = child.dataset["canvasNodeKey"] ?? "";
        if (mentionId && target && canvasNodeKey) {
          const learnedPattern = child.dataset["autoPattern"];
          items.push({
            kind: "media_reference",
            mentionId,
            canvasNodeKey,
            target,
            displayNameSnapshot: child.dataset["displayName"] ?? "",
            ...(learnedPattern
              ? { learnedPattern: normalizePromptReferenceText(learnedPattern) }
              : {}),
            ...(child.dataset["autoAlias"] ? { aliasSnapshot: child.dataset["autoAlias"] } : {}),
          });
        } else {
          appendText(items, child.dataset["displayName"] ?? child.textContent ?? "");
        }
        return;
      }
      const ambiguousPattern = child.dataset["ambiguousPattern"];
      if (ambiguousPattern != null) {
        items.push({
          kind: "pending_reference",
          normalizedPattern: normalizePromptReferenceText(ambiguousPattern),
          displayText: child.dataset["displayName"] ?? ambiguousPattern,
          candidateCount: Math.max(2, Number.parseInt(child.dataset["candidateCount"] ?? "2", 10)),
        });
        return;
      }
      const isBlock = BLOCK_ELEMENTS.has(child.tagName);
      if (isBlock && items.length > 0 && !endsWithNewline(items)) appendText(items, "\n");
      walk(child);
      if (isBlock && index < children.length - 1 && !endsWithNewline(items))
        appendText(items, "\n");
    });
  };
  walk(root);
  return { schema: "prompt-content", version: 1, items };
}

function decodePersistedPromptContent(value: unknown): PromptContentDocumentV1 | null {
  const structured = decodePromptContentDocument(value);
  if (structured != null) return structured;
  if (typeof value !== "string") return null;
  /*
   * 用 DOMParser 解析，而不是 template.innerHTML + cloneNode：
   * template 的内容虽然惰性，但 cloneNode 进**活动文档**后，`<img src=x onerror=…>`
   * 这类节点的插入步骤会执行——任何以字符串形式存进存档的提示词都成了脚本执行入口。
   * DOMParser 得到的 document 不激活，其中的元素不会触发任何加载或事件。
   */
  const parsed = new DOMParser().parseFromString(value, "text/html");
  return documentFromDom(parsed.body);
}

export function decodePromptContentDocument(value: unknown): PromptContentDocumentV1 | null {
  if (
    !isRecord(value) ||
    value["schema"] !== "prompt-content" ||
    value["version"] !== 1 ||
    !Array.isArray(value["items"])
  ) {
    return null;
  }
  const items: PromptContentItem[] = [];
  const mentionIds = new Set<string>();
  for (const raw of value["items"]) {
    if (!isRecord(raw)) return null;
    if (raw["kind"] === "text" && typeof raw["text"] === "string") {
      const style = normalizePromptTextStyle({
        ...(Array.isArray(raw["marks"])
          ? {
              marks: raw["marks"].filter(
                (mark): mark is PromptInlineMark => typeof mark === "string",
              ),
            }
          : {}),
        ...(typeof raw["block"] === "string" ? { block: raw["block"] as PromptBlockKind } : {}),
        ...(typeof raw["indent"] === "number" ? { indent: raw["indent"] } : {}),
      });
      appendStyledText(
        items,
        raw["text"].replaceAll("\u200b", "").replaceAll("\r\n", "\n").replaceAll("\r", "\n"),
        style,
      );
      continue;
    }
    if (
      raw["kind"] === "pending_reference" &&
      typeof raw["normalizedPattern"] === "string" &&
      typeof raw["displayText"] === "string" &&
      typeof raw["candidateCount"] === "number"
    ) {
      items.push({
        kind: "pending_reference",
        normalizedPattern: normalizePromptReferenceText(raw["normalizedPattern"]),
        displayText: raw["displayText"],
        candidateCount: Math.max(2, Math.floor(raw["candidateCount"])),
        // 缺省 = true（视为块末尾），理由同 media_reference.trailing。
        trailing: raw["trailing"] !== false,
        // 块上下文：随存档保留（缺失 = 旧存档，反向转换退回按 trailing 猜的旧路径）。
        ...decodeChipBlockContext(raw),
      });
      continue;
    }
    if (
      raw["kind"] === "attachment" &&
      typeof raw["attachmentId"] === "string" &&
      raw["attachmentId"] &&
      typeof raw["name"] === "string" &&
      (raw["mediaType"] === "image" ||
        raw["mediaType"] === "video" ||
        raw["mediaType"] === "audio" ||
        raw["mediaType"] === "document")
    ) {
      // 附件不属于任何画布实例：decode 强制要求实例键，这里给合成键穿透。
      const target = decodeMediaReferenceTarget(raw["target"], `attachment:${raw["attachmentId"]}`);
      if (target == null) return null;
      items.push({
        kind: "attachment",
        attachmentId: raw["attachmentId"],
        target,
        name: raw["name"],
        mediaType: raw["mediaType"],
        // 缺省 = true（视为块末尾），理由同 media_reference.trailing。
        trailing: raw["trailing"] !== false,
        // 块上下文：随存档保留（缺失 = 旧存档，反向转换退回按 trailing 猜的旧路径）。
        ...decodeChipBlockContext(raw),
      });
      continue;
    }
    if (
      raw["kind"] === "mark_reference" &&
      typeof raw["mentionId"] === "string" &&
      raw["mentionId"] &&
      typeof raw["markId"] === "string" &&
      raw["markId"] &&
      typeof raw["labelSnapshot"] === "string" &&
      typeof raw["descriptionSnapshot"] === "string" &&
      typeof raw["color"] === "string"
    ) {
      if (mentionIds.has(raw["mentionId"])) return null;
      mentionIds.add(raw["mentionId"]);
      items.push({
        kind: "mark_reference",
        mentionId: raw["mentionId"],
        markId: raw["markId"],
        labelSnapshot: raw["labelSnapshot"],
        descriptionSnapshot: raw["descriptionSnapshot"],
        color: raw["color"],
        // 缺省 = true（视为块末尾），理由同 media_reference.trailing。
        trailing: raw["trailing"] !== false,
        // 块上下文：随存档保留（缺失 = 旧存档，反向转换退回按 trailing 猜的旧路径）。
        ...decodeChipBlockContext(raw),
      });
      continue;
    }
    if (
      raw["kind"] === "media_reference" &&
      typeof raw["mentionId"] === "string" &&
      raw["mentionId"] &&
      typeof raw["canvasNodeKey"] === "string" &&
      raw["canvasNodeKey"] &&
      typeof raw["displayNameSnapshot"] === "string"
    ) {
      if (mentionIds.has(raw["mentionId"])) return null;
      const target = decodeMediaReferenceTarget(raw["target"], raw["canvasNodeKey"]);
      if (target == null) return null;
      mentionIds.add(raw["mentionId"]);
      items.push({
        kind: "media_reference",
        mentionId: raw["mentionId"],
        canvasNodeKey: raw["canvasNodeKey"],
        target,
        displayNameSnapshot: raw["displayNameSnapshot"],
        ...(typeof raw["learnedPattern"] === "string"
          ? { learnedPattern: normalizePromptReferenceText(raw["learnedPattern"]) }
          : {}),
        ...(typeof raw["aliasSnapshot"] === "string"
          ? { aliasSnapshot: raw["aliasSnapshot"] }
          : {}),
        // 位置快照必须随存档保留：换图靠它认出「这个位置的素材被换成了另一份」。
        ...(typeof raw["slotSnapshot"] === "number" &&
        Number.isInteger(raw["slotSnapshot"]) &&
        raw["slotSnapshot"] >= 0
          ? { slotSnapshot: raw["slotSnapshot"] }
          : {}),
        /*
         * 「是否块末尾」必须随存档保留，否则落盘再读回后无法判断该不该合并列表项。
         *
         * 缺省（字段缺失）= **true**（视为块末尾）：`trailing` 是后来才加的字段，
         * 旧存档里没有它，而旧行为是「chip 视为块末尾、下一个同块条目另起列表项」。
         * 若把缺省当成「块中间」，旧存档的 chip 会被并进下一个列表项 ——
         * 列表项被吞掉、有序编号错位，且每次落盘都会从编辑器 JSON 重新推导，
         * 一次重开就固化成 AGENTS.md 明令禁止的「存盘后结构永久损坏」。
         */
        trailing: raw["trailing"] !== false,
        // 块上下文：随存档保留（缺失 = 旧存档，反向转换退回按 trailing 猜的旧路径）。
        ...decodeChipBlockContext(raw),
      });
      continue;
    }
    return null;
  }
  return { schema: "prompt-content", version: 1, items };
}

/**
 * 从存档条目里取出 chip 的块上下文（`block` / `indent`）。
 *
 * 缺失就**不写**这两个字段 —— 表示「这是旧存档，没有块信息」，反向转换会退回
 * 按 `trailing` 猜的旧路径，行为与加这个字段之前完全一致。
 *
 * `indent` 只在 > 0 时保留（与文本条目的 `style.indent` 口径一致：0 是缺省层级）。
 */
function decodeChipBlockContext(raw: Record<string, unknown>): {
  readonly block?: string;
  readonly indent?: number;
} {
  const block = typeof raw["block"] === "string" && raw["block"] ? raw["block"] : null;
  const indent = raw["indent"];
  return {
    ...(block != null ? { block } : {}),
    ...(typeof indent === "number" && Number.isInteger(indent) && indent > 0 ? { indent } : {}),
  };
}

export function isPromptContentDocument(value: unknown): value is PromptContentDocumentV1 {
  return decodePromptContentDocument(value) != null;
}

function promptContentItemEqual(first: PromptContentItem, second: PromptContentItem): boolean {
  if (first.kind !== second.kind) return false;
  if (first.kind === "text") {
    return (
      second.kind === "text" && first.text === second.text && samePromptTextStyle(first, second)
    );
  }
  if (first.kind === "pending_reference") {
    return (
      second.kind === "pending_reference" &&
      first.normalizedPattern === second.normalizedPattern &&
      first.displayText === second.displayText &&
      first.candidateCount === second.candidateCount &&
      sameChipBlockContext(first, second)
    );
  }
  if (first.kind === "attachment") {
    return (
      second.kind === "attachment" &&
      first.attachmentId === second.attachmentId &&
      first.name === second.name &&
      first.mediaType === second.mediaType &&
      (first.trailing ?? false) === (second.trailing ?? false) &&
      sameChipBlockContext(first, second) &&
      sameMediaReferenceTarget(first.target, second.target)
    );
  }
  if (first.kind === "mark_reference") {
    return (
      second.kind === "mark_reference" &&
      first.mentionId === second.mentionId &&
      first.markId === second.markId &&
      first.labelSnapshot === second.labelSnapshot &&
      first.descriptionSnapshot === second.descriptionSnapshot &&
      first.color === second.color &&
      (first.trailing ?? false) === (second.trailing ?? false) &&
      sameChipBlockContext(first, second)
    );
  }
  if (second.kind !== "media_reference") return false;
  return (
    first.mentionId === second.mentionId &&
    first.canvasNodeKey === second.canvasNodeKey &&
    first.displayNameSnapshot === second.displayNameSnapshot &&
    (first.learnedPattern ?? "") === (second.learnedPattern ?? "") &&
    (first.aliasSnapshot ?? "") === (second.aliasSnapshot ?? "") &&
    (first.slotSnapshot ?? -1) === (second.slotSnapshot ?? -1) &&
    /*
     * `trailing` 必须参与比较：它是决定「列表项要不要与后面的同块文本合并」
     * 与「有序编号怎么算」的结构性字段。两份结构不同的文档若被判为相同，
     * 自动识别就会误以为「内容没变」而短路掉修复。
     */
    (first.trailing ?? false) === (second.trailing ?? false) &&
    /*
     * 块上下文同理：它决定 chip 属于哪个列表项。漏掉它，两份**归属不同**的文档
     * 会被判为相同 → 反向转换按错误的归属重建 → 列表项被吞并。
     */
    sameChipBlockContext(first, second) &&
    sameMediaReferenceTarget(first.target, second.target)
  );
}

/**
 * 两个 chip 的块上下文是否一致。
 *
 * 块上下文（`block` / `indent`）决定 chip 落在哪个列表项 / 引用块 / 标题里，
 * 属于结构性字段 —— 与 `trailing` 同等重要，必须参与相等判定。
 *
 * 缺省按「无块上下文」比较（`undefined` 与 `undefined` 相等；`undefined` 与
 * 实际值不等）—— 旧存档没有这两个字段，新旧文档因此不会被误判为相同。
 */
function sameChipBlockContext(
  first: { readonly block?: string | undefined; readonly indent?: number | undefined },
  second: { readonly block?: string | undefined; readonly indent?: number | undefined },
): boolean {
  return first.block === second.block && first.indent === second.indent;
}

/** 结构化比较两份 canonical document 是否等价，用于判断自动识别是否真正改动了内容。 */
function promptDocumentsEqual(
  first: PromptContentDocumentV1,
  second: PromptContentDocumentV1,
): boolean {
  if (first.items.length !== second.items.length) return false;
  return first.items.every((item, index) => promptContentItemEqual(item, second.items[index]!));
}

/**
 * 比较两份「提示词快照集合」是否等价（按节点 key 索引）。
 *
 * ## 为什么需要它
 *
 * 撤销/重做与提示词快照的同步是**双向**的：
 *
 *   提示词变了 → 更新 store 快照 → 撤销时 store 快照恢复 → 灌回提示词模块
 *   → 提示词模块 `restoreAll` 会**无条件 notify**（即使内容没变）→ 又触发
 *   「提示词变了 → 更新 store 快照」→ 引用变了 → 撤销订阅再灌一次 → **无限递归**。
 *
 * 只比引用挡不住这个循环（每次 `snapshotAll` 都是新对象，引用必然不同）。
 * 必须比**内容**：内容没变就不写 store，循环到此为止。
 *
 * 这也是性能所需：提示词模块的 notify 不只在内容变化时触发，写入 store 之前
 * 先比一次内容，能避免大量无谓的 store 写入。
 */
export function promptContentDocumentMapsEqual(
  first: Readonly<Record<string, PromptContentDocumentV1>>,
  second: Readonly<Record<string, PromptContentDocumentV1>>,
): boolean {
  const firstKeys = Object.keys(first);
  const secondKeys = Object.keys(second);
  if (firstKeys.length !== secondKeys.length) return false;
  return firstKeys.every((key) => {
    const left = first[key];
    const right = second[key];
    if (left == null || right == null) return left === right;
    return promptDocumentsEqual(left, right);
  });
}

function viewFromDocument(
  document: PromptContentDocumentV1,
  connections: readonly PromptContentConnection[] = [],
): PromptContentView {
  const segments: PromptSegment[] = [];
  const plain: string[] = [];
  const issues: PromptContentIssue[] = [];
  const byKey = new Map(connections.map((connection) => [connection.key, connection] as const));
  for (const item of document.items) {
    if (item.kind === "attachment") {
      const target = { ...item.target, canvasNodeKey: item.target.canvasNodeKey ?? `attachment:${item.attachmentId}` };
      if (!byKey.has(target.canvasNodeKey)) byKey.set(target.canvasNodeKey, { key: target.canvasNodeKey, name: item.name,
        kind: target.mediaType, target });
    }
  }
  let referenceCount = 0;
  let pendingCount = 0;
  let attachmentCount = 0;
  /*
   * 有序列表的 markdown 投影编号：**按缩进层级分别计数**。
   *
   * 编辑器（tiptap）把每一层嵌套列表渲染成独立的 `orderedList` 节点，
   * **每层都从 1 重新起算**（见 `promptTiptap.ts` 建嵌套层的逻辑）。
   * 之前这里用的是一个扁平的计数器，父层与嵌套层共用 —— 于是
   * 「1. 甲 / 1.1 乙 / 2. 丙」在编辑器里显示 1 / 1 / 2，模型收到的却是 1 / 2 / 3，
   * 连父层第二项的编号都被带偏。AGENTS.md 把「有序列表编号少算一项」列为
   * 禁止的结构损坏，这里必须与编辑器口径一致。
   *
   * 两条补充规则（否则仍会与编辑器不一致）：
   *   1. 遇到**任何非 ordered 的块**（段落 / 无序列表 / 引用 / 标题 / 分割线）
   *      都要**清空全部层级**的计数器：编辑器里非列表块必然切断列表序列，
   *      之后的有序列表是从 1 重新起算的。
   *   2. 计数器按**缩进层级**分桶，父层与嵌套层互不干扰。
   */
  const orderedCounters = new Map<number, number>();
  for (const item of document.items) {
    if (item.kind === "text") {
      const orderedNumber =
        item.block === "ordered"
          ? (() => {
              const depth = item.indent ?? 0;
              const next = (orderedCounters.get(depth) ?? 0) + 1;
              orderedCounters.set(depth, next);
              // 深层结束或换块时，上层的计数不再延续。
              for (const key of orderedCounters.keys()) {
                if (key > depth) orderedCounters.delete(key);
              }
              return next;
            })()
          : undefined;
      if (item.block !== "ordered") {
        // 非列表块切断列表序列：所有层级清零。
        orderedCounters.clear();
      }
      const text = serializePromptTextMarkdown(item.text, item, orderedNumber);
      segments.push({ kind: "text", text });
      /*
       * 这里刻意**不**给 plainText 补块级之间的换行：发给供应商的文本走的是
       * segments（Rust 侧 media.rs 逐段 push_str，段间没有分隔符），而 plainText
       * 是它的界面镜像。两边必须一致——只给一边补换行会让「界面看到的」与
       * 「模型收到的」不是同一份文本。
       *
       * 块级结构自定界这件事由 canonical 文档本身保证（标题/列表/引用/代码块/
       * 分割线各自独立成条，见 promptRichText 的 appendStyledText 语义）。
       * 若要让模型也收到分行文本，应在 segments 侧统一补，而不是只补镜像。
       */
      plain.push(text);
      continue;
    }
    if (item.kind === "pending_reference") {
      pendingCount += 1;
      plain.push(item.displayText);
      issues.push({
        kind: "pending_reference",
        normalizedPattern: item.normalizedPattern,
        displayText: item.displayText,
        candidateCount: item.candidateCount,
      });
      continue;
    }
    if (item.kind === "attachment") {
      attachmentCount += 1;
      continue;
    }
    // 标注引用没有可断言的来源身份（不依赖连线，也不会失效），按正文计入即可。
    if (item.kind === "mark_reference") {
      const text = formatMarkReferenceText(item.labelSnapshot, item.descriptionSnapshot);
      segments.push({ kind: "text", text });
      plain.push(text);
      continue;
    }
    referenceCount += 1;
    plain.push(`@${item.displayNameSnapshot}`);
    segments.push({
      kind: "media_reference",
      mentionId: item.mentionId,
      target: item.target,
      displayNameSnapshot: item.displayNameSnapshot,
    });
    const connection = byKey.get(item.canvasNodeKey);
    if (connection == null) {
      issues.push({
        kind: "disconnected_reference",
        mentionId: item.mentionId,
        canvasNodeKey: item.canvasNodeKey,
        displayName: item.displayNameSnapshot,
      });
    } else if (!sameMediaReferenceTarget(item.target, connection.target)) {
      issues.push({
        kind: "reference_identity_changed",
        mentionId: item.mentionId,
        canvasNodeKey: item.canvasNodeKey,
        displayName: item.displayNameSnapshot,
      });
    }
  }
  const plainText = plain.join("").replaceAll("\u200b", "");
  return {
    document,
    segments,
    plainText,
    characterCount: plainText.length,
    referenceCount,
    pendingCount,
    attachmentCount,
    issues,
  };
}

/** 单个文字、引用和段落边界各占一个比较单元，位置使用 ProseMirror 的 UTF-16 坐标。 */
function documentTokens(document: ProseMirrorNode) {
  const tokens: { key: string; size: number }[] = [];
  const visit = (node: ProseMirrorNode) => {
    if (node.isText) {
      const marks = JSON.stringify(node.marks.map((mark) => JSON.stringify(mark.toJSON())));
      for (const character of node.text ?? "")
        tokens.push({ key: `text:${marks}:${character}`, size: character.length });
    } else if (node.isLeaf) {
      tokens.push({ key: `leaf:${JSON.stringify(node.toJSON())}`, size: node.nodeSize });
    } else {
      tokens.push({ key: `open:${node.type.name}:${JSON.stringify(node.attrs)}`, size: 1 });
      node.forEach(visit);
      tokens.push({ key: `close:${node.type.name}`, size: 1 });
    }
  };
  document.forEach(visit);
  return tokens;
}

function documentChanges(current: ProseMirrorNode, next: ProseMirrorNode) {
  const changes = diffArrays(documentTokens(current), documentTokens(next), {
    comparator: (left, right) => left.key === right.key,
  });
  const ranges: { from: number; to: number; nextFrom: number; nextTo: number }[] = [];
  let oldPosition = 0;
  let newPosition = 0;
  let pending: (typeof ranges)[number] | null = null;
  for (const change of changes) {
    const size = change.value.reduce((sum, token) => sum + token.size, 0);
    if (!change.added && !change.removed) {
      if (pending) ranges.push(pending);
      pending = null;
      oldPosition += size;
      newPosition += size;
      continue;
    }
    pending ??= { from: oldPosition, to: oldPosition, nextFrom: newPosition, nextTo: newPosition };
    if (change.removed) oldPosition += size;
    if (change.added) newPosition += size;
    pending.to = oldPosition;
    pending.nextTo = newPosition;
  }
  if (pending) ranges.push(pending);
  return ranges;
}

class PromptContentEditorSessionImplementation implements PromptContentEditorSession {
  private host: HTMLDivElement | null = null;
  private editor: Editor | null = null;
  private candidates: readonly PromptReferenceCandidate[] = [];
  private document: PromptContentDocumentV1 = EMPTY_DOCUMENT;
  private readonly freshMentionIds = new Set<string>();
  private readonly freshTimers = new Map<string, number>();
  private readonly handlePaste = () => true;
  private composing = false;
  private readonly formatListeners = new Set<() => void>();
  private readonly emitFormatChanges = () => {
    for (const listener of this.formatListeners) listener();
  };
  private compositionEndTimer: number | null = null;
  private pendingConnections = false;
  /** 最近一次同步进来的画布存活节点 key；缺省表示调用方不提供实例存亡，自愈重连保持关闭。 */
  private aliveCanvasNodeKeys: ReadonlySet<string> | null = null;
  private mixedReferenceOrder = false;
  private markReferencePresentation: ReadonlyMap<string, PromptMarkReferencePresentation> =
    new Map();
  private placeholder: string;
  private readonly replaceable: boolean;

  constructor(placeholder: string = DEFAULT_PROMPT_PLACEHOLDER, replaceable = false) {
    this.placeholder = placeholder;
    this.replaceable = replaceable;
  }
  private pendingRestore: PromptContentDocumentV1 | null = null;
  private readonly rejectedAutoLink = new Set<string>();
  private autoLinkTags: AutoLinkTags | undefined;
  private autoLinkScope: {
    readonly doc: ProseMirrorNode;
    readonly selection: Selection;
    readonly range: { readonly caret: number } | { readonly from: number; readonly to: number };
  } | null = null;
  /** 最近一次输入法组合提交的文本；输入法把 "@" 作为组合内容提交时，键盘事件里看不到它。 */
  private compositionText = "";
  private readonly handleCompositionStart = () => {
    this.clearAutoLink();
    if (this.compositionEndTimer != null) window.clearTimeout(this.compositionEndTimer);
    this.compositionEndTimer = null;
    this.compositionText = "";
    this.composing = true;
    return false;
  };
  private readonly handleCompositionEnd = (_view: unknown, event: CompositionEvent) => {
    this.compositionText = typeof event.data === "string" ? event.data : "";
    // 等浏览器的最终 input 和 ProseMirror 的 compositionend 都结束，再读取提交值。
    if (this.compositionEndTimer != null) window.clearTimeout(this.compositionEndTimer);
    this.compositionEndTimer = window.setTimeout(() => {
      this.compositionEndTimer = null;
      this.composing = false;
      this.syncFromEditor();
      const pendingRestore = this.pendingRestore;
      this.pendingRestore = null;
      if (pendingRestore != null) this.restore(pendingRestore);
      if (this.pendingMarkReferencePresentation)
        this.updateMarkReferencePresentation(this.markReferencePresentation);
      if (this.pendingConnections) {
        this.pendingConnections = false;
        // 组合结束后按最新候选补做自愈重连，再刷新 chip 状态。
        this.rebindDanglingReferences();
        this.reconcileConnections();
      }
      // 带上提交文本：外层据此判断这次输入是否插入了 @（macOS 输入法提交 @ 的唯一线索）。
      this.notify(this.compositionText);
      this.compositionText = "";
    }, 0);
    return false;
  };
  private readonly handleDOMEvents = {
    compositionstart: this.handleCompositionStart,
    compositionend: this.handleCompositionEnd,
  };

  isComposing(): boolean {
    return this.composing || (this.editor?.view.composing ?? false);
  }

  setPlaceholder(placeholder: string = DEFAULT_PROMPT_PLACEHOLDER): void {
    if (this.placeholder === placeholder) return;
    this.placeholder = placeholder;
    if (this.editor != null && !this.isComposing()) {
      this.editor.view.dispatch(this.editor.state.tr.setMeta("addToHistory", false));
    }
  }

  attach(element: HTMLDivElement | null, attributes: Readonly<Record<string, string>> = {}): void {
    if (this.host === element && this.editor != null) {
      this.editor.setOptions({
        editorProps: {
          attributes: this.editorAttributes(attributes),
          handlePaste: this.handlePaste,
          handleDOMEvents: this.handleDOMEvents,
        },
      });
      return;
    }
    if (this.editor != null) {
      this.syncFromEditor();
      this.editor.destroy();
      this.editor = null;
    }
    if (this.compositionEndTimer != null) window.clearTimeout(this.compositionEndTimer);
    this.compositionEndTimer = null;
    this.composing = false;
    this.host = element;
    if (element == null) return;
    this.editor = new Editor({
      element,
      extensions: [...createPromptTiptapExtensions(() => this.placeholder, this.replaceable), PromptAutoLinkPreview],
      content: promptDocumentToTiptapJson(this.document, this.presentation()),
      injectCSS: false,
      editorProps: {
        attributes: this.editorAttributes(attributes),
        // 富文本粘贴由 React 外层统一转成 text/plain，再走素材自动识别。
        handlePaste: this.handlePaste,
        handleDOMEvents: this.handleDOMEvents,
      },
      onUpdate: ({ editor }) => {
        if (this.isComposing()) return;
        this.document = promptDocumentFromTiptapJson(editor.getJSON());
        this.emitFormatChanges();
      },
    });
    // 格式状态（加粗、标题等）随每个事务变化，工具栏据此高亮。
    this.editor.on("transaction", this.emitFormatChanges);
  }

  updateConnections(
    candidates: readonly PromptReferenceCandidate[],
    options?: PromptConnectionUpdateOptions,
  ): readonly PromptReferenceRebind[] {
    if (this.candidates !== candidates) this.clearAutoLink();
    this.candidates = candidates;
    if (options?.aliveCanvasNodeKeys != null)
      this.aliveCanvasNodeKeys = options.aliveCanvasNodeKeys;
    if (options?.mixedReferenceOrder != null)
      this.mixedReferenceOrder = options.mixedReferenceOrder;
    const rebound = this.rebindDanglingReferences();
    this.reconcileConnections();
    // 连线集合变化后自动识别提示词中已有的 @素材名 纯文本，转换为高亮引用。
    // fresh=false：不触发新引用的高亮动画，避免连接素材时闪烁。
    this.autoResolve({ fresh: false });
    return rebound;
  }

  acceptNativeInput(): PromptContentView {
    this.syncFromEditor();
    return this.read();
  }

  private editorAttributes(attributes: Readonly<Record<string, string>>): Record<string, string> {
    return {
      class: "prompt-mention__input nodrag nowheel",
      role: "textbox",
      "aria-multiline": "true",
      spellcheck: "true",
      ...attributes,
    };
  }

  private presentation() {
    const view = this.read();
    const aliases = this.aliases();
    return {
      connectedCanvasNodeKeys: new Set(this.candidates.map((candidate) => candidate.canvasNodeKey)),
      invalidMentionIds: new Set(
        view.issues.flatMap((issue) => ("mentionId" in issue ? [issue.mentionId] : [])),
      ),
      referenceLabelsByKey: new Map(
        this.candidates.map((candidate, index) => [candidate.canvasNodeKey, aliases[index]!.label]),
      ),
      referencePreviewsByKey: new Map(this.candidates.map(candidate => [candidate.canvasNodeKey,
        { url: promptReferencePreview(candidate), kind: candidate.kind }])),
      markReferencesByMarkId: this.markReferencePresentation,
      freshMentionIds: this.freshMentionIds,
    };
  }

  /**
   * ProseMirror 的 DOMObserver 在真实输入中会先于外层 React onInput 完成；测试里的
   * 直接 DOM 写入没有 beforeinput，因此在读取前显式 flush，确保兼容既有测试工具。
   * forceFlush 只负责取消 20ms 合并计时器（没有计时器时它是空操作），随后仍要 flush()
   * 才会处理 takeRecords 里还没交付的变更——否则刚提交的 "@" 与光标会读到旧值，
   * macOS 输入法提交后候选和正文都会晚一步。
   */
  private flushDomObserver(): void {
    const view = this.editor?.view as
      (Editor["view"] & { domObserver?: { flush(): void; forceFlush?(): void } }) | undefined;
    const observer = view?.domObserver;
    if (observer == null) return;
    if (typeof observer.forceFlush === "function") observer.forceFlush();
    observer.flush();
  }

  private syncFromEditor(): void {
    if (this.editor == null) return;
    // IME 组合期间不读取/不强制同步 DOM：候选拼音尚未提交，提前 flush 会被
    // ProseMirror 当作已完成文本提交，破坏输入法组合状态。组合结束后的 input
    // 事件会再次触发同步。
    if (this.isComposing()) return;
    this.flushDomObserver();
    this.document = promptDocumentFromTiptapJson(this.editor.getJSON());
  }

  private applyDocument(preserveSelection = true, addToHistory = true): void {
    if (this.editor == null) return;
    const next = this.editor.schema.nodeFromJSON(
      promptDocumentToTiptapJson(this.document, this.presentation()),
    );
    next.check();
    const current = this.editor.state.doc;
    if (current.eq(next)) return;
    // 多处转换分别替换，保留它们之间未变化的正文及选区；从后向前应用以保持源坐标。
    const transaction = this.editor.state.tr;
    for (const change of documentChanges(current, next).reverse())
      transaction.replace(change.from, change.to, next.slice(change.nextFrom, change.nextTo));
    if (!preserveSelection) transaction.setSelection(Selection.atEnd(transaction.doc));
    this.editor.view.dispatch(
      transaction.setMeta("preventUpdate", true).setMeta("addToHistory", addToHistory),
    );
    this.document = promptDocumentFromTiptapJson(this.editor.getJSON());
  }

  /**
   * 通知外层「编辑器内容已变化」（派发 input 事件）。
   * 带上本次提交的文本：输入法提交 "@" 时 keydown 只报 229，外层只有靠这份 data
   * 才知道这次输入真的插入了 @（候选菜单据此打开）。
   */
  private notify(data = ""): void {
    this.emitFormatChanges();
    const dom = this.editor?.view.dom;
    if (dom == null) return;
    dom.dispatchEvent(
      typeof InputEvent === "function"
        ? new InputEvent("input", { bubbles: true, data })
        : new Event("input", { bubbles: true }),
    );
  }

  private rememberFreshMentions(ids: readonly string[]): void {
    for (const id of ids) {
      this.freshMentionIds.add(id);
      const previous = this.freshTimers.get(id);
      if (previous != null) window.clearTimeout(previous);
      const timer = window.setTimeout(() => {
        this.freshTimers.delete(id);
        this.freshMentionIds.delete(id);
        const chip = this.editor?.view.dom.querySelector<HTMLElement>(
          `[data-mention-id="${CSS.escape(id)}"]`,
        );
        chip?.classList.remove("is-fresh");
        if (chip) delete chip.dataset["auto"];
      }, PROMPT_REFERENCE_FRESH_MS);
      this.freshTimers.set(id, timer);
    }
  }

  private resolveReferences(
    mode: "explicit" | "names",
    fresh = true,
    forceApply = false,
  ): AutoMentionResolutionResult {
    const result = resolvePromptReferences(this.document, this.candidates, { mode });
    if (fresh) this.rememberFreshMentions(result.freshMentionIds);
    const changed = !promptDocumentsEqual(result.document, this.document);
    this.document = result.document;
    if (changed || forceApply) this.applyDocument();
    return {
      converted: result.converted,
      ambiguous: result.ambiguous,
      pending: result.pending,
      unbound: mode === "names" ? unboundPromptOrdinals(result.document, this.candidates, "all") : NO_UNBOUND,
    };
  }

  insertReference(candidate: PromptReferenceCandidate): PromptContentView {
    const connected = this.candidates.find(
      (entry) =>
        entry.canvasNodeKey === candidate.canvasNodeKey &&
        sameMediaReferenceTarget(candidateTarget(entry), candidateTarget(candidate)),
    );
    if (connected == null || this.isComposing()) return this.read();
    const index = this.candidates.indexOf(connected);
    const reference = createPromptReference(connected, { alias: this.aliases()[index]!.label });
    if (this.editor != null) {
      this.editor
        .chain()
        .focus()
        .insertContent(promptReferenceToTiptapNode(reference, this.presentation()))
        .run();
      this.syncFromEditor();
    } else {
      this.document = {
        schema: "prompt-content",
        version: 1,
        items: [...this.document.items, reference],
      };
    }
    this.notify();
    this.editor?.commands.focus();
    return this.read();
  }

  insertMarkReference(input: PromptMarkReferenceInput): PromptContentView {
    if (this.isComposing()) return this.read();
    const item: PromptContentMarkReferenceItem = {
      kind: "mark_reference",
      mentionId: `mark-${globalThis.crypto.randomUUID()}`,
      markId: input.markId,
      labelSnapshot: input.label,
      descriptionSnapshot: input.description,
      color: input.color,
    };
    if (this.editor != null) {
      const content = promptMarkReferenceToTiptapNode(item, this.presentation());
      this.editor
        .chain()
        .focus(input.append ? "end" : undefined)
        .insertContent(input.padded ? [{ type: "text", text: " " }, content, { type: "text", text: " " }] : content)
        .run();
      this.syncFromEditor();
    } else {
      this.document = {
        schema: "prompt-content",
        version: 1,
        items: [...this.document.items, ...(input.padded ? [{ kind: "text" as const, text: " " }, item, { kind: "text" as const, text: " " }] : [item])],
      };
    }
    this.notify();
    this.editor?.commands.focus();
    return this.read();
  }

  removeMarkReferences(markIds: readonly string[]): number {
    if (this.isComposing() || markIds.length === 0) return 0;
    this.syncFromEditor();
    const removed = new Set(markIds);
    const items = this.document.items.filter(
      (item) => item.kind !== "mark_reference" || !removed.has(item.markId),
    );
    const count = this.document.items.length - items.length;
    if (count === 0) return 0;
    this.document = { schema: "prompt-content", version: 1, items };
    // 保留选区：删除的是 chip 而不是正文，光标不该跳到文档末尾。
    this.applyDocument();
    this.notify();
    return count;
  }

  private pendingMarkReferencePresentation = false;

  updateMarkReferencePresentation(
    presentation: ReadonlyMap<string, PromptMarkReferencePresentation>,
  ): void {
    this.markReferencePresentation = presentation;
    this.pendingMarkReferencePresentation = this.isComposing();
    if (this.editor == null || this.pendingMarkReferencePresentation) return;
    const transaction = this.editor.state.tr;
    this.editor.state.doc.descendants((node, position) => {
      if (node.type.name !== PROMPT_TIPTAP_MARK_REFERENCE_NODE) return;
      const shown = this.markReferencePresentation.get(String(node.attrs["markId"] ?? ""));
      const label = shown?.label ?? null;
      const frameLabel = shown?.frameLabel ?? null;
      const offFrame = shown?.offFrame ?? false;
      const thumbnailUrl = shown?.thumbnailUrl ?? null;
      const hasAlternatives = shown?.hasAlternatives ?? false;
      if (
        label === node.attrs["label"] &&
        frameLabel === node.attrs["frameLabel"] &&
        offFrame === node.attrs["offFrame"] &&
        thumbnailUrl === node.attrs["thumbnailUrl"] &&
        hasAlternatives === node.attrs["hasAlternatives"]
      )
        return;
      transaction.setNodeMarkup(
        position,
        undefined,
        { ...node.attrs, label, frameLabel, offFrame, thumbnailUrl, hasAlternatives },
        node.marks,
      );
    });
    // 展示信息只影响渲染，和连线协调一样不进撤销历史。
    if (transaction.docChanged)
      this.editor.view.dispatch(
        transaction.setMeta("preventUpdate", true).setMeta("addToHistory", false),
      );
  }

  pastePlainText(text: string, previewAutoLink = false): AutoMentionResolutionResult {
    this.syncFromEditor();
    const before = this.editor?.state.selection.from;
    this.clearAutoLink();
    if (this.editor != null) {
      const content = plainTextToTiptapContent(text);
      if (content.length > 0) this.editor.commands.insertContent(content);
      this.syncFromEditor();
    } else {
      const items = [...this.document.items];
      appendText(items, text);
      this.document = { schema: "prompt-content", version: 1, items };
    }
    const pasted = this.editor?.state;
    const result = this.resolveReferences("explicit");
    const editor = this.editor;
    if (previewAutoLink && editor && before !== undefined && pasted) {
      // Explicit @ in the paste can replace text with atoms before a later match.
      // Map the inserted range through that edit before finding the batch.
      const mapping = new Mapping();
      if (!pasted.doc.eq(editor.state.doc)) {
        for (const change of documentChanges(pasted.doc, editor.state.doc).reverse()) {
          mapping.appendMap(new StepMap([change.from, change.to - change.from, change.nextTo - change.nextFrom]));
        }
      }
      this.showAutoLink({ from: mapping.map(before, -1), to: mapping.map(pasted.selection.to, 1) });
    }
    this.notify();
    return result;
  }

  private showAutoLink(scope: { readonly caret: number } | { readonly from: number; readonly to: number }) {
    const editor = this.editor;
    if (!editor || this.isComposing() || !editor.view.hasFocus() || !editor.state.selection.empty) return;
    this.autoLinkScope = { doc: editor.state.doc, selection: editor.state.selection, range: scope };
    const hints = findAutoLinkHints(editor.state.doc, this.candidates, this.aliases(), scope, this.rejectedAutoLink, this.autoLinkTags);
    const current = currentAutoLinkHints(editor);
    if (hints.length === current.length && hints.every((hint, i) =>
      hint.key === current[i]?.key && hint.from === current[i].from && hint.to === current[i].to)) return;
    setAutoLinkHints(editor, hints);
  }

  updateAutoLinkTags(tags: AutoLinkTags | undefined): void {
    if (tags === this.autoLinkTags) return;
    this.autoLinkTags = tags;
    // A response may arrive after paste. Re-scan only the original range if the same editor
    // still has focus, and the text and selection have not changed in the meantime.
    const editor = this.editor;
    const scope = this.autoLinkScope;
    if (editor && scope && scope.doc === editor.state.doc && scope.selection.eq(editor.state.selection)) {
      this.showAutoLink(scope.range);
    }
  }

  previewAutoLink(): void {
    const editor = this.editor;
    if (!editor || currentAutoLinkHints(editor).length > 0) return;
    this.showAutoLink({ caret: editor.state.selection.head });
  }

  autoLinkHintCount(): number {
    return this.editor ? currentAutoLinkHints(this.editor).length : 0;
  }

  clearAutoLink(reject = false): boolean {
    this.autoLinkScope = null;
    const editor = this.editor;
    if (!editor) return false;
    const hints = currentAutoLinkHints(editor);
    if (!hints.length) return false;
    if (reject) {
      for (const hint of hints) {
        if (this.rejectedAutoLink.size >= 200) this.rejectedAutoLink.clear();
        this.rejectedAutoLink.add(hint.key);
      }
    }
    setAutoLinkHints(editor, []);
    return true;
  }

  acceptAutoLink(all: boolean, index = 0): boolean {
    const editor = this.editor;
    if (!editor || this.isComposing()) return false;
    const hints = currentAutoLinkHints(editor);
    const selected = all ? hints : hints.slice(index, index + 1);
    if (!selected.length) return false;
    const tr = editor.state.tr;
    const presentation = this.presentation();
    for (const hint of [...selected].reverse()) {
      const live = this.candidates.find(candidate =>
        candidate.canvasNodeKey === hint.candidate.canvasNodeKey &&
        sameMediaReferenceTarget(candidateTarget(candidate), candidateTarget(hint.candidate)));
      if (!live) {
        this.clearAutoLink();
        return false;
      }
      const ref = createPromptReference(live, { alias: hint.label });
      const atom = editor.schema.nodeFromJSON(promptReferenceToTiptapNode(ref, presentation));
      tr.replaceWith(hint.replace ? hint.from : hint.to, hint.to, atom);
    }
    tr.setMeta(autoLinkHintKey, hints.filter(hint => !selected.includes(hint)).map(hint => ({
      ...hint, from: tr.mapping.map(hint.from, 1), to: tr.mapping.map(hint.to, -1),
    })));
    editor.view.dispatch(closeHistory(tr));
    editor.view.dispatch(closeHistory(editor.state.tr).setMeta("addToHistory", false));
    this.notify();
    return true;
  }

  autoResolve(options?: {
    readonly fresh?: boolean;
    readonly mode?: "explicit" | "names";
  }): AutoMentionResolutionResult {
    if (this.isComposing())
      return { converted: 0, ambiguous: 0, pending: this.read().pendingCount, unbound: NO_UNBOUND };
    this.syncFromEditor();
    const result = this.resolveReferences(options?.mode ?? "explicit", options?.fresh ?? true);
    if (result.converted > 0 || result.ambiguous > 0) this.notify();
    return result;
  }

  confirmPending(pattern: string, candidate: PromptReferenceCandidate): number {
    if (this.isComposing()) return 0;
    this.syncFromEditor();
    const catalog = buildReferenceCatalog(this.candidates);
    const normalized = normalizePromptReferenceText(pattern);
    const option = catalog
      .options(normalized)
      .find((entry) =>
        sameMediaReferenceTarget(candidateTarget(entry.candidate), candidateTarget(candidate)),
      );
    if (option == null) return 0;
    const freshIds: string[] = [];
    this.document = {
      ...this.document,
      items: this.document.items.map((item) => {
        if (item.kind !== "pending_reference" || item.normalizedPattern !== normalized) return item;
        const reference = createPromptReference(option.candidate, { alias: option.alias });
        freshIds.push(reference.mentionId);
        return reference;
      }),
    };
    this.rememberFreshMentions(freshIds);
    this.applyDocument();
    if (freshIds.length > 0) this.notify();
    return freshIds.length;
  }

  /**
   * 被引用的素材不在这次连线里时，把失效引用原地重绑到当前候选，并保留 mentionId 与已确认
   * 的选择：素材节点被删掉后重新连上（同源/同名），或原来占的位置被另一份素材顶上（换图）。
   * 自动重连是连线变化的副作用，不进撤销历史：否则撤销会把已经无处可指的灰化引用放回来，
   * 下一次同步还会再连一次。
   */
  private rebindDanglingReferences(): readonly PromptReferenceRebind[] {
    if (this.aliveCanvasNodeKeys == null) return [];
    if (this.isComposing()) {
      this.pendingConnections = true;
      return [];
    }
    const result = rebindDanglingPromptReferences(
      this.document,
      this.candidates,
      this.aliveCanvasNodeKeys,
      this.mixedReferenceOrder,
    );
    if (result.rebinds.length === 0) return [];
    this.document = result.document;
    // 重新连上的引用按「刚识别到」闪一次高亮，用户能直接看出哪几处自愈了。
    this.rememberFreshMentions(result.rebinds.map((rebind) => rebind.mentionId));
    this.applyDocument(true, false);
    this.notify();
    return result.rebinds;
  }

  reconcileConnections(): number {
    if (this.isComposing()) {
      this.pendingConnections = true;
      return 0;
    }
    this.syncFromEditor();
    // 顺序调整只改有效引用的位置快照；按实例与来源身份匹配，不触发换绑。
    // 下方逐个更新 ProseMirror atom 属性，不重建正文，也不写入编辑器撤销历史。
    this.document = refreshConnectedPromptReferencePositions(this.document, this.candidates);
    // Presentation updates only touch atoms and never enter the user's undo history.
    if (this.editor != null) {
      const presentation = this.presentation();
      const references = new Map(
        this.document.items.flatMap((item) =>
          item.kind === "media_reference" ? [[item.mentionId, item] as const] : [],
        ),
      );
      const transaction = this.editor.state.tr;
      this.editor.state.doc.descendants((node, position) => {
        const item = references.get(String(node.attrs["mentionId"] ?? ""));
        if (item == null) return;
        const attrs = { ...node.attrs, ...promptReferenceToTiptapNode(item, presentation).attrs };
        if (!node.sameMarkup(node.type.create(attrs, null, node.marks)))
          transaction.setNodeMarkup(position, undefined, attrs, node.marks);
      });
      if (transaction.docChanged)
        this.editor.view.dispatch(
          transaction.setMeta("preventUpdate", true).setMeta("addToHistory", false),
        );
    }
    return 0;
  }

  replaceTextKeepingAttachments(text: string): AutoMentionResolutionResult {
    /*
     * 保留当前文档里的附件与已解析的 @引用，只把正文换成新文本。
     *
     * 保留项的顺序：附件与引用按它们在原文档里的相对顺序排在正文之后。
     * 纯文本镜像里没有位置信息，无法还原「附件夹在正文中间」的样子 ——
     * 保守地排在后面，至少**不丢内容**（丢内容不可逆，位置不精确可修）。
     *
     * 已解析的 @引用（`media_reference`）原样保留 target 与 mentionId：
     * 重新按名字认领（`replaceText` 的做法）会在素材改名或同名歧义时绑错目标，
     * 而这里保住的是**确切的**素材身份。
     */
    const preserved = (this.document?.items ?? []).filter(
      (item) =>
        item.kind === "attachment" ||
        item.kind === "media_reference" ||
        item.kind === "mark_reference",
    );
    const items: PromptContentItem[] = text ? [{ kind: "text", text }] : [];
    preserved.forEach((item, index) => {
      const trailing = index === preserved.length - 1;
      items.push(trailing ? { ...item, trailing: true } : { ...item, trailing: false });
    });
    const next: PromptContentDocumentV1 = {
      schema: "prompt-content",
      version: 1,
      items,
    };
    this.document = next;
    // 直接应用：保留项已经是解析好的，不能再走 resolveReferences（那会按名字
    // 重新认领 @引用，把确切的素材身份换成「名字相同就算」的模糊匹配）。
    if (this.editor != null) {
      this.applyDocument(false, false);
    }
    this.notify();
    return { converted: 0, ambiguous: 0, pending: this.read().pendingCount, unbound: NO_UNBOUND };
  }

  replaceText(text: string): AutoMentionResolutionResult {
    const next: PromptContentDocumentV1 = {
      schema: "prompt-content",
      version: 1,
      items: text ? [{ kind: "text", text }] : [],
    };
    if (this.isComposing()) {
      this.pendingRestore = resolvePromptReferences(next, this.candidates, {
        mode: "explicit",
      }).document;
      return { converted: 0, ambiguous: 0, pending: this.read().pendingCount, unbound: NO_UNBOUND };
    }
    this.document = next;
    const result = this.resolveReferences("explicit", true, true);
    // 将解析后的文档应用到 tiptap 编辑器，否则 UI 不会更新（仅设置 this.document 不够）。
    // preserveSelection=false：完全替换后选区移到末尾；addToHistory=false：程序化替换不进入撤销历史。
    if (this.editor != null) {
      this.applyDocument(false, false);
    }
    this.notify();
    return result;
  }

  aliases() {
    return buildReferenceCatalog(this.candidates).aliases;
  }
  ambiguityCount(): number {
    return buildReferenceCatalog(this.candidates).ambiguousPatternCount;
  }
  ambiguityOptions(pattern: string) {
    return buildReferenceCatalog(this.candidates).options(pattern);
  }

  private mentionQueryContext(): { query: string; from: number; to: number } | null {
    if (this.editor == null || this.isComposing()) return null;
    this.flushDomObserver();
    const { $from, empty } = this.editor.state.selection;
    if (!empty) return null;
    // Atom nodes and hard breaks terminate a query, as does the current text block.
    const prefix = $from.parent.textBetween(0, $from.parentOffset, "\n", "\ufffc");
    const query = referenceQueryInText(prefix);
    return query == null
      ? null
      : { query: query.query, from: $from.pos - prefix.length + query.start, to: $from.pos };
  }

  mentionQueryAtCaret(): string | null {
    return this.mentionQueryContext()?.query ?? null;
  }

  removeMentionQueryAtCaret(): boolean {
    const context = this.mentionQueryContext();
    if (this.editor == null || context == null) return false;
    this.editor.chain().focus().deleteRange({ from: context.from, to: context.to }).run();
    this.syncFromEditor();
    return true;
  }

  pendingAt(target: EventTarget | null) {
    if (!(target instanceof HTMLElement) || this.host == null) return null;
    const pending = target.closest<HTMLElement>("[data-ambiguous-pattern]");
    if (pending == null || !this.host.contains(pending)) return null;
    const normalizedPattern = pending.dataset["ambiguousPattern"];
    if (!normalizedPattern) return null;
    return { normalizedPattern, displayText: pending.dataset["displayName"] ?? normalizedPattern };
  }

  firstPending() {
    const pending = this.host?.querySelector<HTMLElement>("[data-ambiguous-pattern]");
    return pending == null ? null : this.pendingAt(pending);
  }

  freshResolvedNames(): readonly string[] {
    if (this.host == null) return [];
    return Array.from(
      new Set(
        Array.from(this.host.querySelectorAll<HTMLElement>("[data-mention-id][data-auto='true']"))
          .map((chip) => chip.dataset["displayName"] ?? "")
          .filter(Boolean),
      ),
    );
  }

  read(): PromptContentView {
    const connections: PromptContentConnection[] = this.candidates.map((candidate) => ({
      key: candidate.canvasNodeKey,
      name: candidate.name,
      kind: candidate.kind,
      target: candidateTarget(candidate),
    }));
    return viewFromDocument(this.document, connections);
  }

  snapshot(): PromptContentDocumentV1 {
    this.acceptNativeInput();
    return structuredClone(this.document);
  }

  restore(persisted: unknown): PromptContentView {
    const decoded = decodePersistedPromptContent(persisted);
    if (decoded == null) return this.read();
    this.syncFromEditor();
    // 父层回传同一份快照时，不重建 DOM，也不把光标映射到整段文档的末尾。
    if (promptDocumentsEqual(decoded, this.document)) {
      this.pendingRestore = null;
      return this.read();
    }
    if (this.isComposing()) {
      this.pendingRestore = decoded;
      return this.read();
    }
    this.document = decoded;
    this.freshMentionIds.clear();
    if (this.editor != null) {
      this.applyDocument(false, false);
      this.notify();
    }
    return this.read();
  }

  preparePlainText(): PromptPlainTextPreparation {
    const view = this.acceptNativeInput();
    const issues = view.issues.filter((issue) => issue.kind === "pending_reference");
    if (issues.length > 0) return { ok: false, issues };
    const text = view.plainText.trim();
    return text ? { ok: true, text } : { ok: false, issues: [{ kind: "empty_prompt" }] };
  }

  prepareGeneration(context: {
    readonly connections: readonly PromptContentConnection[];
    readonly allowMediaOnly: boolean;
    readonly mixedReferenceOrder?: boolean;
  }): PromptGenerationPreparation {
    // One ordered plan supplies the alias catalog and the frozen request. URL
    // inputs reserve positions; pasted files join after canvas/URL connections.
    this.syncFromEditor();
    const effectiveConnections = appendPromptAttachments(context.connections, this.document.items);
    const previewByKey = new Map(this.candidates.map(candidate => [candidate.canvasNodeKey, candidate.previewUrl]));
    const positionByKey = new Map<string, { typePosition: number; contentIndex: number }>();
    const kindCounts = new Map<MediaType, number>();
    let contentIndex = 0;
    for (const connection of effectiveConnections) {
      const typePosition = (kindCounts.get(connection.kind) ?? 0) + 1;
      kindCounts.set(connection.kind, typePosition);
      positionByKey.set(connection.key, { typePosition, contentIndex: ++contentIndex });
    }
    this.updateConnections(
      effectiveConnections.flatMap((connection) =>
        connection.target.kind === "url"
          ? []
          : [
              referenceCandidateFromTarget({
                canvasNodeKey: connection.key,
                name: connection.name,
                target: connection.target,
                previewUrl: previewByKey.get(connection.key) ?? null,
                ...positionByKey.get(connection.key),
                displayPosition: context.mixedReferenceOrder ? positionByKey.get(connection.key)?.contentIndex : undefined,
                ...(connection.slotIndex === undefined ? {} : { slotIndex: connection.slotIndex }),
              }),
            ],
      ),
      { mixedReferenceOrder: context.mixedReferenceOrder },
    );
    // A suggestion is an editor decoration. Only accepted chips and explicit @
    // references may become media segments in the frozen request.
    this.autoResolve({ fresh: false, mode: "explicit" });
    const view = viewFromDocument(this.document, effectiveConnections);
    const blocking = view.issues;
    if (blocking.length > 0) return { ok: false, issues: blocking };
    const numberedInputs = effectiveConnections.map(connection => ({
      kind: connection.kind,
      ...positionByKey.get(connection.key),
    }));
    // 只有显式 @ 编号表达了必须有对应素材的意图。裸编号即使看起来像
    // 「音频一」，也可能只是「音频一体化」这样的正文。
    const unbound = unboundPromptOrdinals(this.document, numberedInputs, "explicit")
      .find(item => item.reason === "out-of-range");
    if (unbound) return { ok: false, issues: [{ kind: "unbound_ordinal_reference", text: unbound.text, candidateCount: unbound.candidateCount }] };
    const hasContent =
      view.segments.some((segment) => segment.kind === "text" && Boolean(segment.text.trim())) ||
      view.referenceCount > 0 ||
      view.attachmentCount > 0 ||
      (context.connections.length > 0 && context.allowMediaOnly);
    if (!hasContent) return { ok: false, issues: [{ kind: "empty_prompt" }] };

    // 统一媒体编号来源：先按连线顺序，再按文档中的附件顺序分配
    //   typePosition = 供应商提示词中的同类序号；
    //   contentIndex = 全局序号（决定请求体 metadata.content 数组顺序）。
    // UI 混排标签可显示 contentIndex，引用始终通过素材身份找到这两个编号。
    const connectionByKey = new Map(
      effectiveConnections.map((connection) => [connection.key, connection]),
    );
    const segments = view.segments.map((segment) => {
      if (segment.kind !== "media_reference") return segment;
      const canvasNodeKey = segment.target.canvasNodeKey;
      const position = canvasNodeKey != null ? positionByKey.get(canvasNodeKey) : undefined;
      if (position == null) return segment;
      return {
        ...segment,
        displayNameSnapshot:
          connectionByKey.get(canvasNodeKey!)?.name ?? segment.displayNameSnapshot,
        typePosition: position.typePosition,
        contentIndex: position.contentIndex,
      };
    });

    const mentionedCanvasNodeKeys = new Set(
      this.document.items.flatMap((item) =>
        item.kind === "media_reference" ? [item.canvasNodeKey] : [],
      ),
    );
    const explicitMedia: NumberedExplicitMediaInput[] = effectiveConnections.map((connection) => {
      const position = positionByKey.get(connection.key)!;
      return {
        target: structuredClone(connection.target),
        role: connection.role ?? "",
        displayNameSnapshot: connection.name,
        ...position,
      };
    });
    return {
      ok: true,
      frozen: {
        segments: structuredClone(segments),
        explicitMedia,
        mentionedCanvasNodeKeys,
        plainText: view.plainText,
      },
    };
  }

  focusIssue(issue: PromptContentIssue): boolean {
    if (this.host == null) return false;
    if (issue.kind === "unbound_ordinal_reference") return this.focus();
    const selector =
      issue.kind === "pending_reference"
        ? `[data-ambiguous-pattern="${CSS.escape(issue.normalizedPattern)}"]`
        : issue.kind === "disconnected_reference" || issue.kind === "reference_identity_changed"
          ? `[data-mention-id="${CSS.escape(issue.mentionId)}"]`
          : null;
    if (selector == null) return false;
    const target = this.host.querySelector<HTMLElement>(selector);
    if (target == null) return false;
    target.focus();
    target.click();
    return true;
  }

  focus(): boolean {
    if (this.editor == null) return false;
    // 组合期间抢焦点会让输入法丢掉候选窗口，因此先落在编辑器上再交给 TipTap。
    if (this.isComposing()) return false;
    this.editor.commands.focus();
    return true;
  }

  focusAtCoordinates(left: number, top: number): boolean {
    if (this.editor == null || this.isComposing()) return false;
    const position = this.editor.view.posAtCoords({ left, top });
    this.editor.commands.focus(position?.pos ?? "end");
    return true;
  }

  toggleInlineMark(mark: PromptInlineMark): void {
    if (this.editor == null || this.isComposing()) return;
    this.editor.chain().focus().toggleMark(mark).run();
    this.syncFromEditor();
    this.notify();
  }

  toggleBlockFormat(block: PromptBlockKind | "paragraph"): void {
    if (this.editor == null || this.isComposing()) return;
    const chain = this.editor.chain().focus();
    if (block === "paragraph") chain.setParagraph();
    else if (block === "heading1") chain.toggleHeading({ level: 1 });
    else if (block === "heading2") chain.toggleHeading({ level: 2 });
    else if (block === "heading3") chain.toggleHeading({ level: 3 });
    else if (block === "bullet") chain.toggleBulletList();
    else if (block === "ordered") chain.toggleOrderedList();
    else if (block === "blockquote") chain.toggleBlockquote();
    else if (block === "code") chain.toggleCodeBlock();
    else if (block === "hr") chain.setHorizontalRule();
    chain.run();
    this.syncFromEditor();
    this.notify();
  }

  activeFormats(): {
    readonly marks: readonly PromptInlineMark[];
    readonly block: PromptBlockKind | "paragraph";
  } {
    const editor = this.editor;
    if (editor == null) return { marks: [], block: "paragraph" };
    const marks = PROMPT_INLINE_MARKS.filter((mark) => editor.isActive(mark));
    let block: PromptBlockKind | "paragraph" = "paragraph";
    if (editor.isActive("heading", { level: 1 })) block = "heading1";
    else if (editor.isActive("heading", { level: 2 })) block = "heading2";
    else if (editor.isActive("heading", { level: 3 })) block = "heading3";
    else if (editor.isActive("bulletList")) block = "bullet";
    else if (editor.isActive("orderedList")) block = "ordered";
    else if (editor.isActive("blockquote")) block = "blockquote";
    else if (editor.isActive("codeBlock")) block = "code";
    return { marks: [...marks], block };
  }

  subscribeFormatChanges(listener: () => void): () => void {
    this.formatListeners.add(listener);
    return () => {
      this.formatListeners.delete(listener);
    };
  }

  insertAttachments(attachments: readonly PromptContentAttachmentItem[]): PromptContentView {
    if (attachments.length === 0 || this.isComposing()) return this.read();
    if (this.editor != null) {
      this.editor
        .chain()
        .focus()
        .insertContent(attachments.map((item) => promptAttachmentToTiptapNode(item)))
        .run();
      this.syncFromEditor();
    } else {
      this.document = {
        schema: "prompt-content",
        version: 1,
        items: [...this.document.items, ...attachments],
      };
    }
    this.notify();
    return this.read();
  }
}

/** 每个生成节点只创建一个 handle；挂载、放大重挂与调用方共享同一 canonical document。 */
export function createPromptContentEditorSession(
  candidates: readonly PromptReferenceCandidate[] = [],
  placeholder: string = DEFAULT_PROMPT_PLACEHOLDER,
  replaceable = false,
): PromptContentEditorSession {
  const session = new PromptContentEditorSessionImplementation(placeholder, replaceable);
  session.updateConnections(candidates);
  return session;
}

class PromptContentModuleImplementation implements PromptContentModule {
  private readonly sessions = new Map<string, PromptContentEditorSession>();
  private pendingRestore = new Map<string, PromptContentDocumentV1>();
  private readonly listeners = new Map<string, Set<() => void>>();
  private readonly sessionSubscriptions = new Map<string, () => void>();

  subscribe(nodeKey: string, listener: () => void): () => void {
    let listeners = this.listeners.get(nodeKey);
    if (listeners == null) {
      listeners = new Set();
      this.listeners.set(nodeKey, listeners);
    }
    listeners.add(listener);
    return () => {
      listeners.delete(listener);
      if (listeners.size === 0) this.listeners.delete(nodeKey);
    };
  }

  private notify(nodeKey: string): void {
    for (const listener of this.listeners.get(nodeKey) ?? []) listener();
  }

  private observeSession(nodeKey: string, session: PromptContentEditorSession): void {
    this.sessionSubscriptions.get(nodeKey)?.();
    this.sessionSubscriptions.set(
      nodeKey,
      session.subscribeFormatChanges(() => this.notify(nodeKey)),
    );
  }

  adoptEditor(nodeKey: string, session: PromptContentEditorSession | null): void {
    // DOM adapter 暂时卸载时保留原 handle；只有 remove 才删除 canonical content。
    if (session == null) return;
    const previous = this.sessions.get(nodeKey);
    if (previous != null && previous !== session) session.restore(previous.snapshot());
    const pending = this.pendingRestore.get(nodeKey);
    if (pending != null) {
      session.restore(pending);
      this.pendingRestore.delete(nodeKey);
    }
    this.sessions.set(nodeKey, session);
    if (previous !== session) this.observeSession(nodeKey, session);
    this.notify(nodeKey);
  }

  remove(nodeKey: string): PromptContentDocumentV1 | null {
    const session = this.sessions.get(nodeKey);
    const pending = this.pendingRestore.get(nodeKey);
    this.sessions.delete(nodeKey);
    this.pendingRestore.delete(nodeKey);
    this.sessionSubscriptions.get(nodeKey)?.();
    this.sessionSubscriptions.delete(nodeKey);
    this.notify(nodeKey);
    return session?.snapshot() ?? pending ?? null;
  }

  replaceText(
    nodeKey: string,
    text: string,
    candidates: readonly PromptReferenceCandidate[],
  ): AutoMentionResolutionResult | null {
    let session = this.sessions.get(nodeKey);
    if (session == null) {
      // Source updates also apply to restored nodes that have never entered the viewport.
      session = createPromptContentEditorSession(candidates);
      this.sessions.set(nodeKey, session);
      this.observeSession(nodeKey, session);
      this.pendingRestore.delete(nodeKey);
    }
    session.updateConnections(candidates);
    const result = session.replaceText(text);
    this.notify(nodeKey);
    return result;
  }

  replaceTextKeepingAttachments(
    nodeKey: string,
    text: string,
    candidates: readonly PromptReferenceCandidate[],
  ): AutoMentionResolutionResult | null {
    let session = this.sessions.get(nodeKey);
    if (session == null) {
      /*
       * 编辑器还没挂载（节点从未进入视口）：文档在 `pendingRestore` 里。
       *
       * 必须**先把它恢复到新建的 session**，再谈「保留附件」—— 否则新建的是空
       * session，保留源是空的，附件与 @引用照样全丢；而且 `pendingRestore` 一删，
       * 节点进入视口时连原文都没有了。
       */
      const pending = this.pendingRestore.get(nodeKey);
      session = createPromptContentEditorSession(candidates);
      this.sessions.set(nodeKey, session);
      this.observeSession(nodeKey, session);
      this.pendingRestore.delete(nodeKey);
      if (pending != null) session.restore(pending);
    }
    session.updateConnections(candidates);
    const result = session.replaceTextKeepingAttachments(text);
    this.notify(nodeKey);
    return result;
  }

  /**
   * **按快照里有的节点**逐个恢复，不动快照之外的节点。
   *
   * ## 为什么不能直接用 `restoreAll`
   *
   * `restoreAll` 的语义是「整个画布回到这份快照」—— 快照里没有的节点会被
   * **清空**（`session.restore(EMPTY_DOCUMENT)`）。那是**存档恢复**该有的语义。
   *
   * 但**撤销**的语义不同：撤销只回滚一步，不该把「这一步之外」的内容清掉。
   * 具体例子：用户删掉一个提示词节点 → 撤销 → 节点回来了。若这期间快照里
   * 恰好没有那个节点的键（因为快照是「上一次 config 写入」时刻的），用
   * `restoreAll` 会把它的提示词**清空** —— 节点回来了，内容没了。
   *
   * 所以这里只恢复快照里**明确存在**的节点，其余一律不动。
   */
  restoreSubset(persisted: Readonly<Record<string, PromptContentDocumentV1>>): {
    readonly ok: boolean;
    readonly invalidNodeKeys: readonly string[];
  } {
    const invalidNodeKeys: string[] = [];
    const plan = new Map<string, PromptContentDocumentV1>();
    for (const [nodeKey, value] of Object.entries(persisted)) {
      const decoded = typeof value === "string" ? decodePromptContentDocument(value) : value;
      if (decoded == null) {
        invalidNodeKeys.push(nodeKey);
        continue;
      }
      plan.set(nodeKey, decoded);
    }
    for (const [nodeKey, document] of plan) {
      const session = this.sessions.get(nodeKey);
      if (session) session.restore(document);
      else this.pendingRestore.set(nodeKey, document);
    }
    for (const nodeKey of plan.keys()) this.notify(nodeKey);
    return { ok: invalidNodeKeys.length === 0, invalidNodeKeys };
  }

  restoreDocument(nodeKey: string, document: PromptContentDocumentV1): void {
    const decoded = decodePersistedPromptContent(document);
    if (decoded == null) throw new Error("提示内容存档无效。");
    const session = this.sessions.get(nodeKey);
    if (session) session.restore(decoded);
    else this.pendingRestore.set(nodeKey, decoded);
    this.notify(nodeKey);
  }

  preparePlainText(nodeKey: string): PromptPlainTextPreparation | null {
    let session = this.sessions.get(nodeKey);
    if (session == null) {
      const pending = this.pendingRestore.get(nodeKey);
      if (pending == null) return null;
      session = createPromptContentEditorSession();
      session.restore(pending);
      this.pendingRestore.delete(nodeKey);
      this.sessions.set(nodeKey, session);
      this.observeSession(nodeKey, session);
    }
    return session.preparePlainText();
  }

  prepareGeneration(
    nodeKey: string,
    context: {
      readonly connections: readonly PromptContentConnection[];
      readonly allowMediaOnly: boolean;
      readonly mixedReferenceOrder?: boolean;
    },
  ): PromptGenerationPreparation | null {
    let session = this.sessions.get(nodeKey);
    if (session == null) {
      // 预览节点尚未打开编辑器时，也从原存档冻结请求；不能依赖 DOM 挂载或清空草稿。
      session = createPromptContentEditorSession();
      const pending = this.pendingRestore.get(nodeKey);
      if (pending != null) session.restore(pending);
      this.pendingRestore.delete(nodeKey);
      this.sessions.set(nodeKey, session);
      this.observeSession(nodeKey, session);
    }
    return session.prepareGeneration(context);
  }

  focusIssue(nodeKey: string, issue: PromptContentIssue): boolean {
    return this.sessions.get(nodeKey)?.focusIssue(issue) ?? false;
  }

  read(nodeKey: string): PromptContentView | null {
    const pending = this.pendingRestore.get(nodeKey);
    return this.sessions.get(nodeKey)?.read() ?? (pending ? viewFromDocument(pending, []) : null);
  }

  snapshotAll(nodeKeys?: ReadonlySet<string>): Readonly<Record<string, PromptContentDocumentV1>> {
    const keys = nodeKeys ?? new Set([...this.sessions.keys(), ...this.pendingRestore.keys()]);
    const snapshots: Record<string, PromptContentDocumentV1> = {};
    for (const nodeKey of keys) {
      const session = this.sessions.get(nodeKey);
      const pending = this.pendingRestore.get(nodeKey);
      /*
       * 既没有会话也没有待恢复内容 → 这个节点**从来没有过**提示词。
       *
       * 落盘快照的 key 集合现在按「画布里现存的节点」求交集（而不是手工登记
       * 节点类型），若对没有提示词的节点也写一条空文档，素材/产物这类节点
       * 就会在存档里堆出大量空条目 —— 白占体积，还让「文档是否相等」的比较
       * 多出无意义的差异。
       */
      if (session == null && pending == null) continue;
      snapshots[nodeKey] = session?.snapshot() ?? pending ?? EMPTY_DOCUMENT;
    }
    return snapshots;
  }

  restoreAll(
    persisted: Readonly<Record<string, PromptContentDocumentV1 | string>>,
  ): { readonly ok: true } | { readonly ok: false; readonly invalidNodeKeys: readonly string[] } {
    const plan = new Map<string, PromptContentDocumentV1>();
    const invalidNodeKeys: string[] = [];
    for (const [nodeKey, raw] of Object.entries(persisted)) {
      const decoded = decodePersistedPromptContent(raw);
      if (decoded == null) invalidNodeKeys.push(nodeKey);
      else plan.set(nodeKey, decoded);
    }
    if (invalidNodeKeys.length > 0) return { ok: false, invalidNodeKeys };

    // 完整计划验证后才改写；未出现在新文档中的旧节点内容一并清空。
    for (const [nodeKey, session] of this.sessions) {
      session.restore(plan.get(nodeKey) ?? EMPTY_DOCUMENT);
    }
    this.pendingRestore = new Map([...plan].filter(([nodeKey]) => !this.sessions.has(nodeKey)));
    for (const nodeKey of this.listeners.keys()) this.notify(nodeKey);
    return { ok: true };
  }
}

export function createPromptContentModule(): PromptContentModule {
  return new PromptContentModuleImplementation();
}

/**
 * 从提示词文本中摘除 markdown 格式，返回纯文本内容。
 *
 * 核心逻辑：
 * 1. 如果文本包含 ```markdown / ``` 代码块，只提取第一个代码块内的内容，
 *    过滤掉代码块以外的所有解释性文字（LLM 常见输出模式）。
 * 2. 对提取的内容（或全文，如果没有代码块）清理 markdown 格式标记：
 *    分隔线、标题、列表、加粗、斜体、行内代码、链接、引用、多余空行。
 *
 * 用于提示词生成节点输出同步到图片/视频生成节点时，自动清理 markdown 格式。
 */
export function stripMarkdown(text: string): string {
  if (!text) return "";
  let result = text;

  // 1. 如果包含代码块，只提取第一个代码块内的内容，过滤掉外面的所有文字
  const codeBlockMatch = result.match(/```(?:markdown|md)?\s*\n([\s\S]*?)```/i);
  if (codeBlockMatch && codeBlockMatch[1] != null) {
    result = codeBlockMatch[1];
  } else {
    // 处理行内代码块（没有换行的情况）
    const inlineCodeBlockMatch = result.match(/```([\s\S]*?)```/);
    if (inlineCodeBlockMatch && inlineCodeBlockMatch[1] != null) {
      result = inlineCodeBlockMatch[1];
    }
  }

  // 2. 删除分隔线 ---、___、***
  result = result.replace(/^[-_*]{3,}\s*$/gm, "");

  // 3. 标题 #、##、### 等 → 只保留标题文本
  result = result.replace(/^#{1,6}\s+/gm, "");

  // 4. 无序列表 -、*、+ → 只保留列表项文本（保留缩进）
  result = result.replace(/^([ \t]*)[-*+]\s+/gm, "$1");

  // 5. 有序列表 1.、2. → 只保留列表项文本（保留缩进）
  result = result.replace(/^([ \t]*)\d+[.)]\s+/gm, "$1");

  // 6. 加粗 **text** 或 __text__ → 只保留文本
  result = result.replace(/\*\*([^*]+)\*\*/g, "$1");
  result = result.replace(/__([^_]+)__/g, "$1");

  // 7. 斜体 *text* 或 _text_ → 只保留文本
  result = result.replace(/\*([^*]+)\*/g, "$1");
  result = result.replace(/_([^_]+)_/g, "$1");

  // 8. 行内代码 `text` → 只保留文本
  result = result.replace(/`([^`]+)`/g, "$1");

  // 9. 删除链接 [text](url) → 只保留文本
  result = result.replace(/\[([^\]]+)\]\([^)]+\)/g, "$1");

  // 10. 删除图片 ![alt](url) → 只保留 alt 文本
  result = result.replace(/!\[([^\]]*)\]\([^)]+\)/g, "$1");

  // 11. 删除引用 >
  result = result.replace(/^>\s?/gm, "");

  // 12. 合并多余空行（3个及以上换行 → 2个换行）
  result = result.replace(/\n{3,}/g, "\n\n");

  // 13. 去除每行首尾空白（但保留缩进结构）
  result = result
    .split("\n")
    .map((line) => line.trimEnd())
    .join("\n");

  return result.trim();
}

/**
 * 清洗模型生成的提示词正文：移除正文之后的附加说明（元信息）与多余省略号。
 *
 * 模型常在提示词正文后追加类似「无需额外补问，…可直接用于生成…」的说明段落，
 * 这类内容不属于提示词本身，输出到画布前应剥离。
 *
 * 策略：
 * 1. 按段落分割，从末尾向前移除匹配附加说明模式的段落；
 * 2. 移除段落开头的省略号（… / ... / 。。。）；
 * 3. 修剪首尾空白与多余空行。
 */
export function cleanGeneratedPrompt(text: string): string {
  if (!text) return "";
  // 附加说明模式：出现在正文之后的元信息段落。
  const trailingMetaPatterns = [
    /^无需额外补问/i,
    /^可直接用于/i,
    /^以上(提示词|内容|是|为|已)/i,
    /^注[：:]/,
    /^说明[：:]/,
    /^请注意/i,
    /^希望(这|对|能)/i,
    /^如果(你|您|需要)/i,
    /^如有/i,
    /^祝你/i,
    /^谢谢/i,
    /^以下是/i,
    /^下面是/i,
    /^根据(你的|您的|以上|参考图)/i,
    /^已(经|根据|完成)/i,
    /^这段(提示词|内容)/i,
    /^该(提示词|内容)/i,
    /^此(提示词|内容)/i,
  ];
  const isTrailingMeta = (paragraph: string): boolean => {
    const trimmed = paragraph.trim().replace(/^[…。.\s]+/, "");
    return trailingMetaPatterns.some((pattern) => pattern.test(trimmed));
  };

  const paragraphs = text.split(/\n{2,}/);
  // 从末尾向前移除附加说明段落，遇到非附加说明段落即停止。
  // 至少保留一段：整段提示词若恰好命中前缀（如「根据参考图…」），不能被清成空字符串。
  while (paragraphs.length > 1 && isTrailingMeta(paragraphs[paragraphs.length - 1]!)) {
    paragraphs.pop();
  }
  let result = paragraphs.join("\n\n");

  // 移除段落开头的省略号（三点号）。
  result = result.replace(/^[…。.]{2,}\s*/gm, "");

  // 合并多余空行并修剪。
  result = result.replace(/\n{3,}/g, "\n\n").trim();
  return result;
}
