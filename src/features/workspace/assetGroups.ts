import { DIRECTOR_NODE_SIZE } from "./directorScene";
import {
  assetNodeDimensions,
  nearestAvailableNodePosition,
  outputNodeDimensions,
  genNodeDimensions,
  SCRIPT_GENERATOR_NODE_SIZE,
  VIDEO_CLIP_NODE_WIDTH,
  VIDEO_CLIP_NODE_HEIGHT,
  PROMPT_NODE_WIDTH,
  PROMPT_NODE_HEIGHT,
  RESULT_NODE_WIDTH,
  RESULT_NODE_HEIGHT,
  type AssetItem,
  type AssetNodeData,
  type CanvasNodeRect,
  type OutputNodeData,
} from "./workspaceModel";
import type { CanvasNodeData } from "../canvas/canvasStore";

/** 普通组可组织任意画布节点，组本身不参与执行。 */
export type CanvasGroupMember = CanvasNodeData;

interface GroupableNode {
  readonly key: string;
  readonly x: number;
  readonly y: number;
  readonly name?: string | null;
  readonly libraryPickOrder?: number;
  readonly parentId?: string;
  readonly measured?: { readonly width: number; readonly height: number };
}

/** React Flow 中父节点的 id 前缀，避免与媒体节点的 id 冲突。 */
export const ASSET_GROUP_FLOW_PREFIX = "asset-group:";

const GROUP_PAD = 20;
/** 成员标题在媒体卡片上方，留在分组边框内。 */
const GROUP_NODE_LABEL_GAP = 36;

export const ASSET_PLACE_GAP = 36;

export interface AssetGroupMembership<T extends GroupableNode = CanvasGroupMember> {
  readonly groupId: string;
  readonly members: readonly T[];
}

export function assetGroupKey(): string {
  return `group-${Math.random().toString(36).slice(2, 10)}`;
}

export function assetGroupFlowId(groupId: string): string {
  return `${ASSET_GROUP_FLOW_PREFIX}${groupId}`;
}

export function assetGroupIdFromFlowId(flowId: string): string | null {
  if (!flowId.startsWith(ASSET_GROUP_FLOW_PREFIX)) return null;
  const groupId = flowId.slice(ASSET_GROUP_FLOW_PREFIX.length);
  return groupId === "" ? null : groupId;
}

/** 素材库多选的身份：同一素材在不同来源或供应商下不是同一次点选。 */
export function assetPickKey(
  asset: Pick<AssetItem, "id" | "source" | "providerConnectionId">,
): string {
  return `${asset.source ?? "cloud"}\u0000${asset.providerConnectionId ?? ""}\u0000${asset.id}`;
}

function withoutAssetGroup<T extends GroupableNode>(node: T): T {
  const { parentId, ...rest } = node;
  void parentId;
  return rest as T;
}

export function isUploadableOutput(node: CanvasGroupMember): node is OutputNodeData {
  return (
    "resultKey" in node &&
    (node.mediaType === "image" || node.mediaType === "video" || node.mediaType === "audio") &&
    node.finalPath != null
  );
}

export function isMediaGroupMember(
  node: CanvasGroupMember,
): node is AssetNodeData | OutputNodeData {
  return ("assetId" in node && !node.libraryResource) || "resultKey" in node;
}

export function canvasGroupMemberName(node: CanvasGroupMember): string {
  if ("name" in node && node.name) return node.name;
  if ("resultKey" in node) return "产物";
  if (!("kind" in node)) return "结果展示";
  switch (node.kind) {
    case "prompt":
      return "提示词";
    case "image":
      return "图片生成";
    case "video":
      return "视频生成";
    case "screenplay":
      return "剧本";
    case "video_clip":
      return "智能剪辑";
    case "audio":
      return "音频素材";
    default:
      return "节点";
  }
}

function finitePickOrder(node: GroupableNode): number | null {
  const value = node.libraryPickOrder;
  return typeof value === "number" && Number.isFinite(value) ? value : null;
}

/**
 * 生成输入顺序：先按素材库点选序号，没有序号的旧节点再按从上到下、从左到右。
 */
export function compareLibraryPickOrder(left: GroupableNode, right: GroupableNode): number {
  const leftOrder = finitePickOrder(left);
  const rightOrder = finitePickOrder(right);
  if (leftOrder != null && rightOrder != null && leftOrder !== rightOrder) {
    return leftOrder - rightOrder;
  }
  if (leftOrder != null && rightOrder == null) return -1;
  if (leftOrder == null && rightOrder != null) return 1;
  if (left.y !== right.y) return left.y - right.y;
  if (left.x !== right.x) return left.x - right.x;
  if (left.key < right.key) return -1;
  if (left.key > right.key) return 1;
  return 0;
}

/** 下一次投放使用的点选序号，接在画布上已有序号之后。 */
export function nextLibraryPickOrder(nodes: readonly GroupableNode[]): number {
  let max = 0;
  for (const node of nodes) {
    const order = finitePickOrder(node);
    if (order != null && order > max) max = order;
  }
  return max + 1;
}

/** 分组创建后保留到最后一个成员移除，成员按点选顺序排列。 */
export function assetGroupsFromNodes<T extends GroupableNode>(
  nodes: readonly T[],
): readonly AssetGroupMembership<T>[] {
  const buckets = new Map<string, T[]>();
  for (const node of nodes) {
    const groupId = node.parentId;
    if (typeof groupId !== "string" || groupId === "") continue;
    const bucket = buckets.get(groupId);
    if (bucket == null) buckets.set(groupId, [node]);
    else bucket.push(node);
  }
  const groups: AssetGroupMembership<T>[] = [];
  for (const [groupId, members] of buckets) {
    groups.push({ groupId, members: [...members].sort(compareLibraryPickOrder) });
  }
  return groups;
}

/**
 * 把框选到的素材收成一个新组。
 * 已经是同一整组时不改数据。
 */
export function regroupAssetNodes<T extends GroupableNode>(
  nodes: readonly T[],
  memberKeys: readonly string[],
  newGroupId: string,
  minimum = 2,
): readonly T[] | null {
  const selected = new Set(memberKeys);
  const selectedNodes = nodes.filter((node) => selected.has(node.key));
  if (selectedNodes.length < minimum) return null;

  const shared = selectedNodes[0]?.parentId;
  const alreadyGrouped =
    typeof shared === "string" &&
    shared !== "" &&
    selectedNodes.every((node) => node.parentId === shared) &&
    nodes.every((node) => node.parentId !== shared || selected.has(node.key));
  if (alreadyGrouped && minimum === 2) return null;

  let changed = false;
  const next = nodes.map((node) => {
    if (selected.has(node.key)) {
      if (node.parentId === newGroupId) return node;
      changed = true;
      return { ...node, parentId: newGroupId };
    }
    return node;
  });
  return changed ? next : null;
}

export function dissolveAssetGroupNodes<T extends GroupableNode>(
  nodes: readonly T[],
  groupId: string,
): readonly T[] | null {
  let changed = false;
  const next = nodes.map((node) => {
    if (node.parentId !== groupId) return node;
    changed = true;
    return withoutAssetGroup(node);
  });
  return changed ? next : null;
}

function memberSize(node: CanvasGroupMember): { readonly width: number; readonly height: number } {
  const measured = node.measured;
  if (measured != null && measured.width > 0 && measured.height > 0) return measured;
  if ("assetId" in node) return assetNodeDimensions(node);
  if ("resultKey" in node) return outputNodeDimensions(node);
  if (!("kind" in node)) return { width: RESULT_NODE_WIDTH, height: RESULT_NODE_HEIGHT };
  switch (node.kind) {
    case "image":
    case "video":
    case "audio":
    case "prompt":
      return genNodeDimensions(node.kind);
    case "screenplay":
      return { width: SCRIPT_GENERATOR_NODE_SIZE, height: SCRIPT_GENERATOR_NODE_SIZE };
    case "video_clip":
      return { width: VIDEO_CLIP_NODE_WIDTH, height: VIDEO_CLIP_NODE_HEIGHT };
    case "director":
      return { width: DIRECTOR_NODE_SIZE, height: DIRECTOR_NODE_SIZE };
    case "shot_breakdown":
      return { width: 320, height: 389 };
    default:
      return { width: PROMPT_NODE_WIDTH, height: PROMPT_NODE_HEIGHT };
  }
}

/** 包住全部成员，四周留白并包含成员标题。 */
export function assetGroupBounds(members: readonly CanvasGroupMember[]): CanvasNodeRect {
  if (members.length === 0) return { x: 0, y: 0, width: 0, height: 0 };
  let minX = Number.POSITIVE_INFINITY;
  let minY = Number.POSITIVE_INFINITY;
  let maxX = Number.NEGATIVE_INFINITY;
  let maxY = Number.NEGATIVE_INFINITY;
  for (const node of members) {
    const size = memberSize(node);
    minX = Math.min(minX, node.x);
    minY = Math.min(minY, node.y);
    maxX = Math.max(maxX, node.x + size.width);
    maxY = Math.max(maxY, node.y + size.height);
  }
  return {
    x: minX - GROUP_PAD,
    y: minY - GROUP_PAD - GROUP_NODE_LABEL_GAP,
    width: maxX - minX + GROUP_PAD * 2,
    height: maxY - minY + GROUP_PAD * 2 + GROUP_NODE_LABEL_GAP,
  };
}

/**
 * 按点选顺序把素材排成网格，锚点是整组中心。
 * 每个格子都会避开已经占用的区域，返回值下标与传入顺序一致。
 */
export function layoutAssetPlacements(
  count: number,
  anchor: { readonly x: number; readonly y: number },
  cell: { readonly width: number; readonly height: number },
  occupied: readonly CanvasNodeRect[],
): readonly { readonly x: number; readonly y: number }[] {
  if (count <= 0) return [];
  const columns = Math.ceil(Math.sqrt(count));
  const rows = Math.ceil(count / columns);
  const stepX = cell.width + ASSET_PLACE_GAP;
  const stepY = cell.height + ASSET_PLACE_GAP;
  const gridWidth = columns * cell.width + (columns - 1) * ASSET_PLACE_GAP;
  const gridHeight = rows * cell.height + (rows - 1) * ASSET_PLACE_GAP;
  const originX = anchor.x - gridWidth / 2;
  const originY = anchor.y - gridHeight / 2;
  const placed: { x: number; y: number }[] = [];
  const busy = [...occupied];
  for (let index = 0; index < count; index += 1) {
    const desired: CanvasNodeRect = {
      x: originX + (index % columns) * stepX,
      y: originY + Math.floor(index / columns) * stepY,
      width: cell.width,
      height: cell.height,
    };
    const position = nearestAvailableNodePosition(desired, busy);
    placed.push(position);
    busy.push({ ...desired, x: position.x, y: position.y });
  }
  return placed;
}
