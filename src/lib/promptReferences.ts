import type { MediaReferenceTarget, MediaType } from "./backend";
import type {
  PromptContentDocumentV1,
  PromptContentItem,
  PromptContentMediaReferenceItem,
} from "./promptContent";
import { safePromptReferenceBoundary, scanOrdinalMentions } from "./promptOrdinalMentions";
import { appendStyledText, pickPromptTextStyle } from "./promptRichText";
import { sameMediaReferenceTarget, sameMediaSourceIdentity } from "./promptReferenceTarget";
import referenceAliases from "../../shared/prompt-reference-aliases.json";

export const PROMPT_REFERENCE_LABELS: Readonly<Record<MediaType, readonly string[]>> = referenceAliases;

/** 引用规则只处理候选和 canonical document，不读取编辑器 DOM。 */
export interface PromptReferenceCandidate {
  readonly canvasNodeKey: string;
  readonly assetId: string;
  readonly providerConnectionId: string;
  readonly source?: "cloud" | "local";
  readonly referenceKind?:
    "asset" | "local_asset" | "local_base64_asset" | "local_result" | "local_file";
  readonly generationTaskId?: string;
  readonly resultIndex?: number;
  /** Rust 的 MediaType 含 "text"（Context-IR 文档引用），@ 引用从未排除过它。 */
  readonly kind: MediaType;
  readonly name: string;
  readonly previewUrl?: string | null | undefined;
  /**
   * 该素材在目标生成节点媒体清单里的位置（0 起）；只有生成节点连线带这个信息。
   * 引用会把这个位置记进自己的快照，用于判断「换图后是哪一处引用需要跟随新素材」。
   */
  readonly slotIndex?: number | undefined;
  /** Frozen numbering can reserve URL inputs that are not eligible for @ chips. */
  readonly typePosition?: number | undefined;
  readonly contentIndex?: number | undefined;
  /** Mixed-reference editors label the item by its position in the entire strip. */
  readonly displayPosition?: number | undefined;
}

export interface PromptReferencePattern {
  readonly text: string;
  readonly candidateIndexes: readonly number[];
}

export interface PromptReferenceAlias {
  readonly candidateIndex: number;
  readonly label: string;
}

export interface PromptReferenceOption<TCandidate extends PromptReferenceCandidate> {
  readonly candidate: TCandidate;
  readonly candidateIndex: number;
  readonly alias: string;
}

export interface PromptReferenceCatalog<TCandidate extends PromptReferenceCandidate> {
  readonly aliases: readonly PromptReferenceAlias[];
  readonly patterns: readonly PromptReferencePattern[];
  readonly ambiguousPatternCount: number;
  options(pattern: string): readonly PromptReferenceOption<TCandidate>[];
  search(query: string): readonly TCandidate[];
}

export interface PromptReferenceResolutionResult {
  readonly document: PromptContentDocumentV1;
  readonly converted: number;
  readonly ambiguous: number;
  readonly pending: number;
  readonly freshMentionIds: readonly string[];
}

const LABELS = PROMPT_REFERENCE_LABELS;
/**
 * 全角 "@"（U+FF20）。中文输入法在 macOS 上常把 Shift+2 提交成全角，
 * 用户心里它就是引用标记；与 greenScreen／whiteModelControl 的 NFKC 约定一致
 * （那里用 value.normalize("NFKC") 把全角 at-sign 折叠成 "@"）。
 */
const FULLWIDTH_AT_SIGN = "\uff20";
const LINE_BREAK = /[\r\n\u2028\u2029]/u;
const HORIZONTAL_SPACE = /[^\S\r\n\u2028\u2029]/u;

interface NormalizedText {
  readonly text: string;
  /** 每个归一化 UTF-16 单元对应的原文范围，大小写扩展与空白折叠均不会改错偏移。 */
  readonly starts: readonly number[];
  readonly ends: readonly number[];
}

function normalizedText(value: string): NormalizedText {
  let text = "";
  const starts: number[] = [];
  const ends: number[] = [];
  let cursor = 0;
  while (cursor < value.length) {
    const start = cursor;
    const codePoint = value.codePointAt(cursor)!;
    const character = String.fromCodePoint(codePoint);
    cursor += character.length;
    let normalized = character === FULLWIDTH_AT_SIGN ? "@" : character.toLowerCase();
    if (codePoint >= 0xff10 && codePoint <= 0xff19)
      normalized = String.fromCodePoint(codePoint - 0xfee0);
    if (HORIZONTAL_SPACE.test(character)) {
      while (cursor < value.length && HORIZONTAL_SPACE.test(value[cursor]!)) cursor += 1;
      normalized = " ";
    }
    text += normalized;
    for (let index = 0; index < normalized.length; index += 1) {
      starts.push(start);
      ends.push(cursor);
    }
  }
  return { text, starts, ends };
}

/** 词典、搜索和正文使用相同归一化；换行始终是引用的边界。 */
export function normalizePromptReferenceText(value: string): string {
  return normalizedText(value.trim()).text;
}

function nameStem(name: string): string | null {
  const dot = name.lastIndexOf(".");
  if (dot <= 0) return null;
  const stem = normalizePromptReferenceText(name.slice(0, dot));
  return stem.length >= 2 ? stem : null;
}

/** 混排标签的 @ 别名按展示编号，其它类型别名按同类编号。 */
export function buildReferenceCatalog<TCandidate extends PromptReferenceCandidate>(
  candidates: readonly TCandidate[],
): PromptReferenceCatalog<TCandidate> {
  const owners = new Map<string, Set<number>>();
  const counts = new Map<PromptReferenceCandidate["kind"], number>();
  const aliases: PromptReferenceAlias[] = [];
  const register = (value: string, index: number) => {
    const text = normalizePromptReferenceText(value);
    if (!text || LINE_BREAK.test(text)) return;
    const indexes = owners.get(text) ?? new Set<number>();
    indexes.add(index);
    owners.set(text, indexes);
  };
  candidates.forEach((candidate, candidateIndex) => {
    register(candidate.name, candidateIndex);
    const stem = nameStem(candidate.name);
    if (stem != null) register(stem, candidateIndex);
    const ordinal = candidate.typePosition ?? (counts.get(candidate.kind) ?? 0) + 1;
    counts.set(candidate.kind, Math.max(counts.get(candidate.kind) ?? 0, ordinal));
    const labels = LABELS[candidate.kind];
    const display = candidate.displayPosition ?? ordinal;
    aliases.push({ candidateIndex, label: `${labels[0]}${display}` });
    register(`${labels[0]}${display}`, candidateIndex);
    register(`${labels[0]} ${display}`, candidateIndex);
    for (const label of labels.slice(1)) register(`${label}${ordinal}`, candidateIndex);
  });
  const patterns: PromptReferencePattern[] = [...owners].map(([text, indexes]) => ({
    text,
    candidateIndexes: [...indexes],
  }));
  patterns.sort((first, second) => second.text.length - first.text.length);
  return {
    aliases,
    patterns,
    ambiguousPatternCount: patterns.filter((pattern) => pattern.candidateIndexes.length > 1).length,
    options(pattern) {
      const indexes = owners.get(normalizePromptReferenceText(pattern)) ?? [];
      return [...indexes].map((candidateIndex) => ({
        candidate: candidates[candidateIndex]!,
        candidateIndex,
        alias: aliases[candidateIndex]!.label,
      }));
    },
    search(query) {
      const normalized = normalizePromptReferenceText(query).replace(/^@/u, "");
      if (!normalized) return [...candidates];
      const indexes = new Set(
        patterns
          .filter((pattern) => pattern.text.includes(normalized))
          .flatMap((pattern) => pattern.candidateIndexes),
      );
      if (!owners.has(normalized)) {
        const ordinal = scanOrdinalMentions(normalized, candidates).matched.find(
          (match) => match.from === 0 && match.to === normalized.length,
        );
        if (ordinal != null) indexes.add(ordinal.candidateIndex);
      }
      return candidates.filter(
        (candidate, index) =>
          indexes.has(index) ||
          normalizePromptReferenceText(candidate.assetId).includes(normalized) ||
          normalizePromptReferenceText(candidate.canvasNodeKey).includes(normalized),
      );
    },
  };
}

/** 手动选择与文字识别均通过这个工厂生成同一来源身份。 */
export function candidateTarget(candidate: PromptReferenceCandidate): MediaReferenceTarget {
  const identity = { canvasNodeKey: candidate.canvasNodeKey, mediaType: candidate.kind };
  const kind = candidate.referenceKind ?? (candidate.source === "local" ? "local_asset" : "asset");
  switch (kind) {
    case "local_file":
      return { kind, path: candidate.assetId, ...identity };
    case "local_result":
      return {
        kind,
        generationTaskId: candidate.generationTaskId ?? "",
        resultIndex: candidate.resultIndex ?? 0,
        ...identity,
      };
    case "local_asset":
      return { kind, stagingJobId: candidate.assetId, ...identity };
    case "local_base64_asset":
      return { kind, assetId: candidate.assetId, ...identity };
    case "asset":
      return {
        kind,
        providerConnectionId: candidate.providerConnectionId,
        assetId: candidate.assetId,
        ...identity,
      };
  }
}

/** 将业务连线转换成统一候选；来源身份来自 target，画布实例来自调用方的连接 key。 */
export function referenceCandidateFromTarget(input: {
  readonly canvasNodeKey: string;
  readonly target: MediaReferenceTarget;
  readonly name: string;
  readonly previewUrl?: string | null;
  readonly slotIndex?: number | undefined;
  readonly typePosition?: number | undefined;
  readonly contentIndex?: number | undefined;
  readonly displayPosition?: number | undefined;
}): PromptReferenceCandidate {
  const { target } = input;
  const shared = {
    canvasNodeKey: input.canvasNodeKey,
    name: input.name,
    kind: target.mediaType,
    referenceKind: target.kind,
    source: target.kind === "asset" ? ("cloud" as const) : ("local" as const),
    providerConnectionId: target.kind === "asset" ? target.providerConnectionId : "",
    ...(input.previewUrl !== undefined ? { previewUrl: input.previewUrl } : {}),
    ...(input.slotIndex === undefined ? {} : { slotIndex: input.slotIndex }),
    ...(input.typePosition === undefined ? {} : { typePosition: input.typePosition }),
    ...(input.contentIndex === undefined ? {} : { contentIndex: input.contentIndex }),
    ...(input.displayPosition === undefined ? {} : { displayPosition: input.displayPosition }),
  };
  switch (target.kind) {
    case "asset":
      return { ...shared, assetId: target.assetId };
    case "local_asset":
      return { ...shared, assetId: target.stagingJobId };
    case "local_base64_asset":
      return { ...shared, assetId: target.assetId };
    case "local_file":
      return { ...shared, assetId: target.path };
    case "local_result":
      return {
        ...shared,
        assetId: `${target.generationTaskId}#${target.resultIndex}`,
        generationTaskId: target.generationTaskId,
        resultIndex: target.resultIndex,
      };
  }
}

export function createPromptReference(
  candidate: PromptReferenceCandidate,
  options?: { readonly alias?: string },
): PromptContentMediaReferenceItem {
  return {
    kind: "media_reference",
    mentionId: `mention-${globalThis.crypto.randomUUID()}`,
    canvasNodeKey: candidate.canvasNodeKey,
    target: candidateTarget(candidate),
    displayNameSnapshot: candidate.name,
    ...(options?.alias ? { aliasSnapshot: options.alias } : {}),
    // 引用记住自己占的是媒体清单里的第几位：素材被换成另一份时靠它认出替换关系。
    ...(candidate.slotIndex === undefined ? {} : { slotSnapshot: candidate.slotIndex }),
  };
}

/**
 * 连线顺序变化时，只刷新仍指向同一画布实例、同一媒体身份的引用位置。
 * 断开的引用保留最后一次有效位置，供该位置后来换图时识别；顺序变化本身绝不换绑。
 */
export function refreshConnectedPromptReferencePositions(
  document: PromptContentDocumentV1,
  candidates: readonly PromptReferenceCandidate[],
): PromptContentDocumentV1 {
  const aliases = buildReferenceCatalog(candidates).aliases;
  const byNodeKey = new Map<string, { candidate: PromptReferenceCandidate; alias: string }[]>();
  candidates.forEach((candidate, index) => {
    const entries = byNodeKey.get(candidate.canvasNodeKey) ?? [];
    entries.push({ candidate, alias: aliases[index]!.label });
    byNodeKey.set(candidate.canvasNodeKey, entries);
  });
  let changed = false;
  const items = document.items.map((item) => {
    if (item.kind !== "media_reference") return item;
    const connected = byNodeKey
      .get(item.canvasNodeKey)
      ?.find(({ candidate }) => sameMediaReferenceTarget(candidateTarget(candidate), item.target));
    if (connected == null) return item;
    const nextSlot = connected.candidate.slotIndex;
    const nextAlias = item.aliasSnapshot === undefined ? undefined : connected.alias;
    if (item.slotSnapshot === nextSlot && item.aliasSnapshot === nextAlias) return item;
    changed = true;
    const { slotSnapshot, aliasSnapshot, ...rest } = item;
    void slotSnapshot;
    void aliasSnapshot;
    return {
      ...rest,
      ...(nextAlias === undefined ? {} : { aliasSnapshot: nextAlias }),
      ...(nextSlot === undefined ? {} : { slotSnapshot: nextSlot }),
    };
  });
  return changed ? { ...document, items } : document;
}

/** 编辑器将当前文字块传进来，使用与解析器相同的 @ 边界读取光标查询。 */
export function referenceQueryInText(
  prefix: string,
): { readonly query: string; readonly start: number } | null {
  // 半角与全角 at-sign 都算引用标记，取离光标最近的那一个（全角是单个 UTF-16 单元，偏移不变）。
  const start = Math.max(prefix.lastIndexOf("@"), prefix.lastIndexOf(FULLWIDTH_AT_SIGN));
  if (start < 0) return null;
  const query = prefix.slice(start + 1);
  if (LINE_BREAK.test(query) || query.includes("\ufffc")) return null;
  if (!safePromptReferenceBoundary(prefix, start, prefix.length, true)) return null;
  return { query, start };
}

/**
 * explicit 是输入/粘贴默认模式；names 仅供用户主动要求批量识别裸名称及位置词时使用。
 * 已有 media/pending 项是明确的文档状态，不根据历史选择或连线变化重新猜测绑定；
 * 唯一的例外见 rebindDanglingPromptReferences：被引用的实例已经不在画布上时按来源/同名自愈。
 */
export function resolvePromptReferences(
  document: PromptContentDocumentV1,
  candidates: readonly PromptReferenceCandidate[],
  options: { readonly mode: "explicit" | "names" },
): PromptReferenceResolutionResult {
  const catalog = buildReferenceCatalog(candidates);
  const merged: PromptContentItem[] = [];
  for (const item of document.items) {
    // 只合并样式相同的相邻文本；不同格式的边界必须保留。
    if (item.kind === "text") appendStyledText(merged, item.text, pickPromptTextStyle(item));
    else merged.push(item);
  }
  const items: PromptContentItem[] = [];
  const freshMentionIds: string[] = [];
  let ambiguous = 0;
  for (const item of merged) {
    if (item.kind !== "text") {
      items.push(item);
      continue;
    }
    const normalized = normalizedText(item.text);
    const ordinalMatches = item.block !== "code" &&
      (options.mode === "names" || /[@＠]/u.test(item.text))
      ? new Map(scanOrdinalMentions(item.text, candidates, options.mode === "explicit" ? "explicit" : "all")
          .matched.map((match) => [match.from, match]))
      : undefined;
    let cursor = 0;
    let copiedUntil = 0;
    while (cursor < normalized.text.length) {
      const sourceStart = normalized.starts[cursor]!;
      const explicit = normalized.text[cursor] === "@";
      const patternStart = cursor + (explicit ? 1 : 0);
      const pattern =
        explicit || options.mode === "names"
          ? catalog.patterns.find((entry) => {
              const end = patternStart + entry.text.length;
              return (
                normalized.text.startsWith(entry.text, patternStart) &&
                // 不允许从一个扩展为多 UTF-16 单元的大小写字符中间截断。
                sourceStart !== normalized.starts[cursor - 1] &&
                normalized.ends[end - 1] !== normalized.ends[end] &&
                safePromptReferenceBoundary(normalized.text, cursor, end, explicit)
              );
            })
          : undefined;
      const patternEnd = patternStart + (pattern?.text.length ?? 0);
      const patternSourceEnd = pattern ? normalized.ends[patternEnd - 1]! : 0;
      const ordinal = ordinalMatches?.get(sourceStart);
      // 显式选择优先匹配目录里的标签或名称。裸位置词沿用同类编号，和 AutoLink 一致。
      const numbered = ordinal != null && (pattern == null || (!explicit && ordinal.to >= patternSourceEnd))
        ? ordinal
        : undefined;
      if (pattern == null && numbered == null) {
        cursor += 1;
        continue;
      }
      const sourceEnd = numbered?.to ?? patternSourceEnd;
      const candidateIndexes = numbered ? [numbered.candidateIndex] : pattern!.candidateIndexes;
      appendStyledText(items, item.text.slice(copiedUntil, sourceStart), pickPromptTextStyle(item));
      if (candidateIndexes.length === 1) {
        const candidateIndex = candidateIndexes[0]!;
        const candidate = candidates[candidateIndex]!;
        const alias =
          numbered != null || catalog.options(candidate.name).length > 1
            ? catalog.aliases[candidateIndex]!.label
            : undefined;
        const reference = createPromptReference(candidate, alias ? { alias } : undefined);
        items.push(reference);
        freshMentionIds.push(reference.mentionId);
      } else {
        items.push({
          kind: "pending_reference",
          normalizedPattern: pattern!.text,
          displayText: item.text.slice(normalized.starts[patternStart], sourceEnd),
          candidateCount: candidateIndexes.length,
        });
        ambiguous += 1;
      }
      copiedUntil = sourceEnd;
      if (numbered) {
        while (cursor < normalized.text.length && normalized.starts[cursor]! < sourceEnd) cursor += 1;
      } else {
        cursor = patternEnd;
      }
    }
    appendStyledText(items, item.text.slice(copiedUntil), pickPromptTextStyle(item));
  }
  return {
    document: { schema: "prompt-content", version: 1, items },
    converted: freshMentionIds.length,
    ambiguous,
    pending: items.filter((item) => item.kind === "pending_reference").length,
    freshMentionIds,
  };
}

/** 一处失效引用被重绑到哪个候选，以及凭什么认出来的。 */
export interface PromptReferenceRebind {
  readonly mentionId: string;
  readonly canvasNodeKey: string;
  readonly displayName: string;
  /**
   * identity：同一份素材被重新投放；
   * slot：原来占的媒体位置被换上了另一份素材（换图回填空槽）。
   */
  readonly matchedBy: "identity" | "slot";
}

export interface PromptReferenceRebindResult {
  readonly document: PromptContentDocumentV1;
  readonly rebinds: readonly PromptReferenceRebind[];
}

/**
 * Only a unique source identity can restore a deleted instance. A unique filename
 * is not identity: it can belong to the other side of a multi-reference prompt.
 */
function danglingReplacement(
  item: PromptContentMediaReferenceItem,
  candidates: readonly PromptReferenceCandidate[],
): {
  readonly candidateIndex: number;
  readonly matchedBy: PromptReferenceRebind["matchedBy"];
} | null {
  const identical: number[] = [];
  candidates.forEach((candidate, index) => {
    if (sameMediaSourceIdentity(candidateTarget(candidate), item.target)) identical.push(index);
  });
  if (identical.length === 1) return { candidateIndex: identical[0]!, matchedBy: "identity" };
  return null;
}

/**
 * 换图：引用原来占的媒体位置被另一份素材顶上（用户解绑旧的、连上新的）。
 *
 * 只有当这个位置确实被填上、且填进来的不是引用原本指向的那一份时才算替换：
 * 解绑后位置空着（用户就是不想再用它）不重绑，引用继续保持灰化等他决定。
 * 位置是唯一的——一个位置同时只能有一份素材——因此这里不存在猜错的余地，
 * 也不会像「按候选顺序推断」那样把一处引用错绑到别的素材上。
 */
function slotReplacement(
  item: PromptContentMediaReferenceItem,
  candidates: readonly PromptReferenceCandidate[],
): {
  readonly candidateIndex: number;
  readonly matchedBy: PromptReferenceRebind["matchedBy"];
} | null {
  if (item.slotSnapshot === undefined) return null;
  const occupants = candidates
    .map((candidate, index) => ({ candidate, index }))
    .filter(
      ({ candidate }) =>
        candidate.slotIndex === item.slotSnapshot &&
        candidate.kind === item.target.mediaType &&
        !sameMediaSourceIdentity(candidateTarget(candidate), item.target),
    );
  return occupants.length === 1 ? { candidateIndex: occupants[0]!.index, matchedBy: "slot" } : null;
}

/**
 * 失效引用重绑到哪个候选。
 *
 * 实例仍在画布上（只是被解绑）时只认「原位置被换上的素材」：那是换图，不是同名猜测。
 * 实例已经不在画布上时按「同源 → 原位置被同类型素材明确替换」判断，文件名不作为身份。
 */
function referenceReplacement(
  item: PromptContentMediaReferenceItem,
  candidates: readonly PromptReferenceCandidate[],
  referencedInstanceAlive: boolean,
): {
  readonly candidateIndex: number;
  readonly matchedBy: PromptReferenceRebind["matchedBy"];
} | null {
  if (referencedInstanceAlive) return slotReplacement(item, candidates);
  return danglingReplacement(item, candidates) ?? slotReplacement(item, candidates);
}

/**
 * 引用不再指向当前连着的那一份素材时，把它原地重绑到合适的候选：接入方式是
 * 「同源 → 原位置被同类型素材明确替换」，都不成立时交还用户处理。
 *
 * 实例已经不在画布上（素材节点被删掉后又连上新的）先检查同源；实例还在画布上时只认
 * 位置替换——解绑后原位置被另一份素材填上，或这个位置上的素材本身被换成了另一份，
 * 都是用户主动换图；解绑后位置空着则保持灰化，等他决定。
 * mentionId 原样保留，因此 DOM 身份、撤销栈与「已确认的同名引用」都不会被打断。
 */
export function rebindDanglingPromptReferences(
  document: PromptContentDocumentV1,
  candidates: readonly PromptReferenceCandidate[],
  aliveCanvasNodeKeys: ReadonlySet<string>,
  mixedReferenceOrder = false,
): PromptReferenceRebindResult {
  const aliases = buildReferenceCatalog(candidates).aliases;
  const items: PromptContentItem[] = [];
  const rebinds: PromptReferenceRebind[] = [];
  for (const item of document.items) {
    if (item.kind !== "media_reference") {
      items.push(item);
      continue;
    }
    const stillConnected = candidates.some(
      (candidate) =>
        candidate.canvasNodeKey === item.canvasNodeKey &&
        sameMediaReferenceTarget(candidateTarget(candidate), item.target),
    );
    if (stillConnected) {
      items.push(item);
      continue;
    }
    // 实例还在画布上、也还连着，但来源身份已经不是引用记下的那一份：用户把这个位置的
    // 素材本身换掉了（同一实例换了另一份图）。这个位置归他所有，同样算换图。
    const sameNodeIndex = candidates.findIndex(candidate => candidate.canvasNodeKey === item.canvasNodeKey);
    const instanceAlive = aliveCanvasNodeKeys.has(item.canvasNodeKey);
    // LibTV mixed badges follow their node ID, including when that node's media changes in place.
    const replacement = mixedReferenceOrder
      ? sameNodeIndex >= 0 && candidates[sameNodeIndex]!.kind === item.target.mediaType
        ? { candidateIndex: sameNodeIndex, matchedBy: "slot" as const }
        : null
      : instanceAlive && sameNodeIndex >= 0
        ? slotReplacement(item, candidates)
        : referenceReplacement(item, candidates, instanceAlive);
    if (replacement == null) {
      items.push(item);
      continue;
    }
    const candidate = candidates[replacement.candidateIndex]!;
    const target = candidateTarget(candidate);
    items.push({
      ...item,
      canvasNodeKey: candidate.canvasNodeKey,
      target,
      displayNameSnapshot: candidate.name,
      // 别名是连线顺序的下标快照；实例换位后旧快照会指向别的素材，跟着一起更新。
      ...(item.aliasSnapshot === undefined
        ? {}
        : { aliasSnapshot: aliases[replacement.candidateIndex]!.label }),
      // 位置快照跟着新素材走：换图后仍记得自己占的是第几位，下一次换图还能认出替换关系。
      ...(candidate.slotIndex === undefined ? {} : { slotSnapshot: candidate.slotIndex }),
    });
    rebinds.push({
      mentionId: item.mentionId,
      canvasNodeKey: candidate.canvasNodeKey,
      displayName: candidate.name,
      matchedBy: replacement.matchedBy,
    });
  }
  // 没有自愈发生时原样返回同一份文档，调用方可以直接按引用相等跳过重建。
  if (rebinds.length === 0) return { document, rebinds };
  return { document: { schema: "prompt-content", version: 1, items }, rebinds };
}
