import type { AssetEdgeData, GenNodeData } from "../workspace/workspaceModel";
import type { CanvasNodeEntry } from "./canvasStore";

type GenerationMediaConsumerEntry = {
  readonly type: "gen";
  readonly data: Extract<GenNodeData, { kind: "image" | "video" | "prompt" }>;
};

/**
 * 维护有序参考素材的节点。作为上游时，提示词节点仍转发其文本与参考素材。
 */
export function isGenerationMediaConsumer(
  entry: CanvasNodeEntry,
): entry is GenerationMediaConsumerEntry {
  return entry.type === "gen" && entry.data.kind !== "audio";
}

/**
 * 能给生成节点贡献直连媒体的来源才占槽位。提示词/剧本/智能剪辑只送文本或中转，
 * 让它们占槽会在参考清单里凭空多出空位，也会打乱图片编号。
 *
 * 智能剪辑节点尤其要排除：它本身**不是素材来源**（产物落在它右侧的输出节点上），
 * 也没有素材身份，占槽只会给生成节点凭空添一个永远填不满的空位。
 */
export function generationSourceOccupiesInputSlot(source: CanvasNodeEntry): boolean {
  return (
    (source.type !== "asset" || !source.data.libraryResource) &&
    source.type !== "gen" &&
    source.type !== "screenplay" &&
    source.type !== "videoClip"
  );
}

/** 进入目标的直连媒体来源，按连线数组先后去重。 */
export function occupyingGenerationInputKeys(
  incoming: readonly Pick<AssetEdgeData, "fromKey">[],
  getNode: (key: string) => CanvasNodeEntry | undefined,
): readonly string[] {
  const keys: string[] = [];
  const seen = new Set<string>();
  for (const edge of incoming) {
    if (seen.has(edge.fromKey)) continue;
    const source = getNode(edge.fromKey);
    if (!source || !generationSourceOccupiesInputSlot(source)) continue;
    seen.add(edge.fromKey);
    keys.push(edge.fromKey);
  }
  return keys;
}

/**
 * 新连线填最小空槽，没有空槽则追加。已在账本里的来源保持原位，避免重复占槽。
 */
export function assignGenerationInputSlot(
  slots: readonly (string | null)[],
  fromKey: string,
): readonly (string | null)[] {
  if (slots.includes(fromKey)) return slots;
  const emptyIndex = slots.findIndex((slot) => slot === null);
  if (emptyIndex < 0) return [...slots, fromKey];
  const next = [...slots];
  next[emptyIndex] = fromKey;
  return next;
}

/**
 * 把已经连上、却没写进槽位表的来源按连线先后插回去。
 *
 * 拖线到空白建节点的那条线曾经不写槽位；随后 connect 的图会占槽位 0，
 * 先连上的图变成「无槽位」被挤到最后。这里不填 reserved 的 null 空槽——
 * 那些空位是解绑留下的位置，缺账的旧连线只按它在连线数组里相对已入账来源的前后插入。
 */
export function adoptMissingGenerationInputSlots(
  slots: readonly (string | null)[],
  connectedKeysInOrder: readonly string[],
): readonly (string | null)[] {
  if (connectedKeysInOrder.every((key) => slots.includes(key))) return slots;
  const next = [...slots];
  for (const key of connectedKeysInOrder) {
    if (next.includes(key)) continue;
    let insertAt = 0;
    for (const previous of connectedKeysInOrder) {
      if (previous === key) break;
      const index = next.indexOf(previous);
      if (index >= 0) insertAt = index + 1;
    }
    next.splice(insertAt, 0, key);
  }
  return next;
}

/**
 * 按解析后的素材清单移动引用。多条引用可以共用一条连线，排序用各自的素材 key。
 * 空槽和暂未产出素材的直连槽保留，首次参与排序的上游素材追加到槽位表。
 */
export function reorderGenerationInputSlots(
  slots: readonly (string | null)[],
  connectedKeysInOrder: readonly string[],
  visibleKeysInOrder: readonly string[],
  sourceKey: string,
  targetKey: string,
): readonly (string | null)[] {
  const from = visibleKeysInOrder.indexOf(sourceKey);
  const to = visibleKeysInOrder.indexOf(targetKey);
  if (from < 0 || to < 0 || from === to) return slots;

  const visible = new Set(visibleKeysInOrder);
  const connected = new Set([...connectedKeysInOrder, ...visibleKeysInOrder]);
  const healed = adoptMissingGenerationInputSlots(slots, connectedKeysInOrder);
  const seen = new Set<string>();
  const occupied: number[] = [];
  const next = healed.map((slot, index) => {
    if (slot === null || !connected.has(slot) || seen.has(slot)) return null;
    seen.add(slot);
    if (visible.has(slot)) occupied.push(index);
    return slot;
  });
  for (const key of visibleKeysInOrder) {
    if (seen.has(key)) continue;
    occupied.push(next.length);
    next.push(key);
  }
  const order = [...visibleKeysInOrder];
  order.splice(from, 1);
  order.splice(to, 0, sourceKey);
  occupied.forEach((index, position) => {
    next[index] = order[position]!;
  });
  return next.every((key, index) => key === slots[index]) && next.length === slots.length
    ? slots
    : next;
}

export function withGenerationInputSlots(
  entry: CanvasNodeEntry,
  slots: readonly (string | null)[],
): CanvasNodeEntry {
  if (!isGenerationMediaConsumer(entry)) return entry;
  const data = entry.data;
  if (data.config.inputSlots === slots) return entry;
  if (data.kind === "prompt") {
    return { type: "gen", data: { ...data, config: { ...data.config, inputSlots: slots } } };
  }
  return {
    type: "gen",
    data: {
      ...data,
      config: { ...data.config, inputSlots: slots },
    },
  };
}

/**
 * 新写入的连线按 connect 同一套规则入账：占媒体槽的来源填空槽或追加。
 * 一次插入多条线时按 edges 数组顺序分配，保证拖线建节点的第一条线就是槽位 0。
 */
export function applyNewEdgesToGenerationInputSlots(
  nodesById: Readonly<Record<string, CanvasNodeEntry>>,
  newEdges: readonly AssetEdgeData[],
): Readonly<Record<string, CanvasNodeEntry>> {
  if (newEdges.length === 0) return nodesById;
  let next: Record<string, CanvasNodeEntry> | null = null;
  const write = (key: string, entry: CanvasNodeEntry) => {
    next ??= { ...nodesById };
    next[key] = entry;
  };
  for (const edge of newEdges) {
    const current = next ?? nodesById;
    const source = current[edge.fromKey];
    const target = current[edge.toKey];
    if (source == null || target == null) continue;
    if (!isGenerationMediaConsumer(target) || !generationSourceOccupiesInputSlot(source)) continue;
    const slots = assignGenerationInputSlot(target.data.config.inputSlots ?? [], edge.fromKey);
    if (slots === target.data.config.inputSlots) continue;
    write(edge.toKey, withGenerationInputSlots(target, slots));
  }
  return next ?? nodesById;
}
