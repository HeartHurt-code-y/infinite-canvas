import {
  assetGroupBounds,
  assetGroupIdFromFlowId,
  assetGroupsFromNodes,
  regroupAssetNodes,
  dissolveAssetGroupNodes,
} from "../workspace/assetGroups";
import type { CanvasNodeEntry, CanvasNodesById, CanvasStoreNodeChange } from "./canvasStore";
import type { CanvasNodeRect } from "../workspace/workspaceModel";

/** 组框几何与子节点顺序随画布文档持久化。 */
export interface CanvasGroup {
  readonly id: string;
  readonly name: string;
  readonly color?: string | null;
  readonly frame?: CanvasNodeRect;
  readonly childNodeIds?: readonly string[];
  readonly purpose?: "character" | "storyboard" | "breakdown" | "video-switch";
  readonly standaloneStoryboardImageGrid?: true;
}

export type CanvasGroups = Readonly<Record<string, CanvasGroup>>;
export const EMPTY_CANVAS_GROUPS: CanvasGroups = {};

export function reconcileCanvasGroups(
  groups: CanvasGroups,
  nodesById: CanvasNodesById,
): CanvasGroups {
  const memberships = assetGroupsFromNodes(Object.values(nodesById).map((entry) => entry.data));
  const next = Object.fromEntries(
    memberships.map(({ groupId, members }) => {
      const group = groups[groupId] ?? { id: groupId, name: "分组" };
      const remaining = new Set(members.map(member => member.key));
      const childNodeIds = [...(group.childNodeIds ?? []).filter(key => remaining.delete(key)), ...remaining];
      const unchanged = group.childNodeIds?.length === childNodeIds.length &&
        group.childNodeIds.every((key, index) => key === childNodeIds[index]);
      const frame = group.frame ?? assetGroupBounds(members);
      return [groupId, frame === group.frame && unchanged
        ? group : { ...group, frame, childNodeIds }];
    }),
  );
  for (const [id, group] of Object.entries(groups)) {
    if (next[id] == null && group.frame) next[id] = group.childNodeIds?.length === 0 ? group : { ...group, childNodeIds: [] };
  }
  return Object.keys(groups).length === Object.keys(next).length &&
    Object.entries(next).every(([id, group]) => groups[id] === group)
    ? groups
    : next;
}

export function containCanvasGroupMembers(frame: CanvasNodeRect, bounds: CanvasNodeRect): CanvasNodeRect {
  const x = Math.min(frame.x, bounds.x);
  const y = Math.min(frame.y, bounds.y);
  const width = Math.max(frame.x + frame.width, bounds.x + bounds.width) - x;
  const height = Math.max(frame.y + frame.height, bounds.y + bounds.height) - y;
  return x === frame.x && y === frame.y && width === frame.width && height === frame.height
    ? frame : { x, y, width, height };
}

function decodeFrame(input: unknown): CanvasNodeRect | undefined {
  if (typeof input !== "object" || input == null) return;
  const { x, y, width, height } = input as Partial<CanvasNodeRect>;
  if (typeof x === "number" && typeof y === "number" && typeof width === "number" && typeof height === "number" &&
    [x, y, width, height].every(Number.isFinite) && width >= 120 && height >= 80) return { x, y, width, height };
}

export function decodeCanvasGroups(value: unknown, nodesById: CanvasNodesById): CanvasGroups {
  const groups: Record<string, CanvasGroup> = {};
  if (typeof value === "object" && value != null && !Array.isArray(value)) {
    for (const [id, raw] of Object.entries(value)) {
      if (typeof raw !== "object" || raw == null || Array.isArray(raw)) continue;
      const record = raw as Record<string, unknown>;
      const frame = decodeFrame(record["frame"]);
      groups[id] = {
        id,
        name:
          typeof record["name"] === "string" && record["name"].trim()
            ? record["name"].trim()
            : "未命名分组",
        ...(frame ? { frame } : {}),
        ...(Array.isArray(record["childNodeIds"]) ? { childNodeIds: record["childNodeIds"].filter((key): key is string => typeof key === "string") } : {}),
        ...(typeof record["color"] === "string" && /^#[\da-f]{6}$/i.test(record["color"]) ? { color: record["color"] } : {}),
        ...(record["standaloneStoryboardImageGrid"] === true ? { standaloneStoryboardImageGrid: true } : {}),
        ...(record["purpose"] === "character" || record["purpose"] === "storyboard" || record["purpose"] === "breakdown" ||
          record["purpose"] === "video-switch" ? { purpose: record["purpose"] } : {}),
      };
    }
  }
  return reconcileCanvasGroups(groups, nodesById);
}

function replaceGroupMembers(
  nodesById: CanvasNodesById,
  members: readonly CanvasNodeEntry["data"][],
): CanvasNodesById {
  return Object.fromEntries(
    members.map((data) => [
      data.key,
      nodesById[data.key]!.data === data
        ? nodesById[data.key]!
        : ({ ...nodesById[data.key]!, data } as CanvasNodeEntry),
    ]),
  );
}

export function regroupCanvasNodes(
  nodesById: CanvasNodesById,
  keys: readonly string[],
  groupId: string,
  minimum = 2,
): CanvasNodesById | null {
  const next = regroupAssetNodes(
    Object.values(nodesById).map((entry) => entry.data),
    keys,
    groupId,
    minimum,
  );
  return next == null ? null : replaceGroupMembers(nodesById, next);
}

export function dissolveCanvasGroup(
  nodesById: CanvasNodesById,
  groupId: string,
): CanvasNodesById | null {
  const next = dissolveAssetGroupNodes(
    Object.values(nodesById).map((entry) => entry.data),
    groupId,
  );
  return next == null ? null : replaceGroupMembers(nodesById, next);
}

/** React Flow 提供父级相对坐标，画布文档仍用全局坐标供媒体和连线模块读取。 */
export function expandCanvasGroupPositionChanges(
  nodesById: CanvasNodesById,
  groups: CanvasGroups,
  changes: readonly CanvasStoreNodeChange[],
): readonly CanvasStoreNodeChange[] {
  const explicitKeys = new Set(
    changes.filter((change) => change.type === "position").map((change) => change.key),
  );
  const movedGroups = new Map(changes.flatMap(change => {
    const id = assetGroupIdFromFlowId(change.key);
    return id && change.type === "position" ? [[id, change.position] as const] : [];
  }));
  return changes.flatMap((change): CanvasStoreNodeChange[] => {
    const groupId = assetGroupIdFromFlowId(change.key);
    if (groupId == null) {
      const owner = nodesById[change.key]?.data.parentId;
      const frame = owner ? groups[owner]?.frame : undefined;
      const parent = owner ? movedGroups.get(owner) ?? frame : undefined;
      if (change.type === "position" && change.parentRelative && parent) {
        return [{ type: "position", key: change.key,
          position: { x: parent.x + change.position.x, y: parent.y + change.position.y } }];
      }
      return [change];
    }
    if (change.type !== "position") return [];
    const members = Object.values(nodesById)
      .filter((entry) => entry.data.parentId === groupId)
      .map((entry) => entry.data);
    if (!members.length) return [];
    const bounds = groups[groupId]?.frame ?? assetGroupBounds(members);
    return members
      .filter((member) => !explicitKeys.has(member.key))
      .map((member) => ({
        type: "position",
        key: member.key,
        position: {
          x: member.x + change.position.x - bounds.x,
          y: member.y + change.position.y - bounds.y,
        },
      }));
  });
}
