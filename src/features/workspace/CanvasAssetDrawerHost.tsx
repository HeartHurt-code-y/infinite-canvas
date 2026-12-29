import { useMemo, type ComponentProps } from "react";
import { useStore } from "zustand";
import { useCanvas, useCanvasStore, type CanvasNodeEntry } from "../canvas/canvasStore";
import { toMediaSrc } from "../../lib/backend";
import { canvasGroupMemberName, isMediaGroupMember, isUploadableOutput } from "./assetGroups";
import { CanvasAssetDrawer } from "./CanvasAssetDrawer";
import type { CanvasDrawerNode, CanvasDrawerNodeKind } from "./CanvasNodeList";
import { imageNodePreview } from "./imageNodeResults";
import { outputNodeReferenceTarget, type OutputNodeData } from "./workspaceModel";

type DrawerProps = ComponentProps<typeof CanvasAssetDrawer>;

function drawerNodeKind(entry: CanvasNodeEntry): CanvasDrawerNodeKind {
  if (entry.type === "screenplay") return entry.data.config.scriptGenerator?.variant === "legacy" || !entry.data.config.scriptGenerator
    ? "screenplay" : "script";
  if (entry.type === "videoClip" || entry.type === "director" || entry.type === "shotBreakdown") return entry.type;
  if (entry.type === "output") return entry.data.mediaType;
  if (entry.type === "asset") {
    const resource = entry.data.libraryResource;
    return resource?.kind === "guidance" ? "style" : resource?.kind ?? entry.data.kind;
  }
  if (entry.type === "gen" && entry.data.kind === "video" && entry.data.config.videoSwitch) return "videoSwitch";
  if (entry.type === "gen" && entry.data.kind !== "prompt") return entry.data.kind;
  return "text";
}

export function canvasDrawerOutput(entry: CanvasNodeEntry, embedded: OutputNodeData | undefined) {
  if (entry.type === "output") return entry.data;
  if (entry.type !== "gen") return undefined;
  return (entry.data.kind === "image" ? imageNodePreview(entry.data) : null) ?? embedded;
}

/** 节点订阅留在侧栏内，画布节点移动时无需刷新工作台外壳。 */
export function CanvasAssetDrawerHost({
  embeddedOutputOwners, startingNodeKeys, activeTasks, startErrors,
  ...props
}: Omit<DrawerProps, "nodes" | "groups"> & {
  readonly embeddedOutputOwners: Readonly<Record<string, string>>;
  readonly startingNodeKeys: ReadonlySet<string>;
  readonly activeTasks: ReadonlyMap<string, unknown>;
  readonly startErrors: Readonly<Record<string, string>>;
}) {
  const store = useCanvasStore();
  const nodesById = useStore(store, (state) => state.nodesById);
  const groups = useCanvas((state) => state.groups);
  const outlineOpen = props.tab === "canvas";
  const nodes = useMemo((): readonly CanvasDrawerNode[] => {
    if (!outlineOpen) return [];
    const entries = Object.values(nodesById);
    const embedded = new Map<string, OutputNodeData>();
    for (const entry of entries) {
      if (entry.type === "output") {
        const owner = embeddedOutputOwners[entry.data.key];
        if (owner) embedded.set(owner, entry.data);
      }
    }
    return entries.filter((entry) => !embeddedOutputOwners[entry.data.key])
      .map((entry) => {
        const { data } = entry;
        const kind = drawerNodeKind(entry);
        const output = canvasDrawerOutput(entry, embedded.get(data.key));
        const src = output?.finalPath ? toMediaSrc(output.finalPath) : output?.previewSrc ?? null;
        const playable = kind === "video" || kind === "videoSwitch" || kind === "audio";
        const playback = playable ? entry.type === "asset" ? entry.data.videoUrl ?? entry.data.previewUrl : src : null;
        const thumbnail = entry.type === "asset" ? entry.data.previewUrl === playback ? null : entry.data.previewUrl
          : entry.type === "director" ? entry.data.previewUrl : output?.mediaType === "image" ? src : null;
        const text = entry.type === "gen" && entry.data.kind === "prompt"
          ? entry.data.config.generatedPrompt || entry.data.config.sourcePrompt
          : output?.textContent ?? null;
        const mediaAsset = entry.type === "asset" && isMediaGroupMember(entry.data);
        const savedOutput = output?.finalPath && isUploadableOutput(output) ? output : null;
        return {
          id: data.key,
          name: canvasGroupMemberName(data),
          kind,
          thumbnail,
          playback,
          text,
          groupId: data.parentId,
          createdAtMs: typeof data.createdAtMs === "number" && data.createdAtMs > 0 && Number.isFinite(data.createdAtMs)
            ? data.createdAtMs : 0,
          status: startingNodeKeys.has(data.key) || activeTasks.has(data.key) ? "running"
            : startErrors[data.key] ? "failed" : null,
          canRename: entry.type !== "result" && (entry.type !== "output" || !!entry.data.finalPath),
          canDownload: mediaAsset || savedOutput != null,
          canSendToAgent: mediaAsset || (savedOutput != null && outputNodeReferenceTarget(savedOutput) != null),
        };
      });
  }, [nodesById, embeddedOutputOwners, outlineOpen, startingNodeKeys, activeTasks, startErrors]);
  return <CanvasAssetDrawer {...props} nodes={nodes} groups={groups} />;
}
