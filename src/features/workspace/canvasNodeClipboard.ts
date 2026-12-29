import type { PromptContentDocumentV1 } from "../../lib/promptContent";
import {
  PROMPT_TIPTAP_MEDIA_REFERENCE_NODE,
  promptDocumentFromTiptapJson,
  promptDocumentToTiptapJson,
} from "../../lib/promptTiptap";
import type { ExplicitMediaTarget } from "../../lib/backend";
import type { CanvasDocumentV2, CanvasNodeEntry } from "../canvas/canvasStore";
import type { AssetEdgeData } from "./workspaceModel";
import { assetGroupsFromNodes } from "./assetGroups";
import { decodeCanvasGroups, type CanvasGroups } from "../canvas/canvasGroups";
import { scriptSourceSignature, scriptTableFingerprint } from "./scriptGeneratorModel";

export interface CanvasNodeClipboard {
  readonly groups: CanvasGroups;
  readonly nodes: readonly CanvasNodeEntry[];
  readonly edges: readonly AssetEdgeData[];
  readonly promptContents: Readonly<Record<string, PromptContentDocumentV1>>;
  readonly skippedPendingOutputs: number;
}

const CLIPBOARD_STORAGE_KEY = "infinite-canvas:node-clipboard:v1";
const CLIPBOARD_TTL_MS = 30 * 24 * 60 * 60 * 1000;
const CLIPBOARD_MAX_CHARS = 4_500_000;

export function readStoredCanvasClipboard(): CanvasNodeClipboard | null {
  try {
    const raw = localStorage.getItem(CLIPBOARD_STORAGE_KEY);
    if (!raw) return null;
    const stored = JSON.parse(raw) as { snapshot?: CanvasNodeClipboard; expiresAt?: number };
    const snapshot = stored?.snapshot;
    if (typeof stored?.expiresAt === "number" && stored.expiresAt >= Date.now() && snapshot &&
      Array.isArray(snapshot.nodes) && snapshot.nodes.length && Array.isArray(snapshot.edges) &&
      snapshot.groups && snapshot.promptContents) return snapshot;
    localStorage.removeItem(CLIPBOARD_STORAGE_KEY);
  } catch {
    // Clipboard data can still be kept in memory if browser storage is unavailable.
  }
  return null;
}

export function storeCanvasClipboard(snapshot: CanvasNodeClipboard) {
  try {
    const raw = JSON.stringify({ snapshot, expiresAt: Date.now() + CLIPBOARD_TTL_MS });
    if (raw.length <= CLIPBOARD_MAX_CHARS) localStorage.setItem(CLIPBOARD_STORAGE_KEY, raw);
    else localStorage.removeItem(CLIPBOARD_STORAGE_KEY);
  } catch {
    try { localStorage.removeItem(CLIPBOARD_STORAGE_KEY); } catch { /* Memory clipboard still works. */ }
  }
}

function copyName(name: string) {
  return name.endsWith(" - 副本") ? name : name + " - 副本";
}

const documentNodes = (document: CanvasDocumentV2): CanvasNodeEntry[] => [
  ...document.assetNodes.map((data) => ({ type: "asset" as const, data })),
  ...document.genNodes.map((data) => ({ type: "gen" as const, data })),
  ...(document.screenplayNodes ?? []).map((data) => ({ type: "screenplay" as const, data })),
  ...(document.videoClipNodes ?? []).map((data) => ({ type: "videoClip" as const, data })),
  ...(document.directorNodes ?? []).map((data) => ({ type: "director" as const, data })),
  ...(document.shotBreakdownNodes ?? []).map((data) => ({ type: "shotBreakdown" as const, data })),
  ...document.resultNodes.map((data) => ({ type: "result" as const, data })),
  ...(document.outputNodes ?? []).map((data) => ({ type: "output" as const, data })),
];

/** Freeze the selected graph at copy time. A pending output has no durable media to copy. */
export function captureCanvasNodes(
  document: CanvasDocumentV2,
  selectedKeys: ReadonlySet<string>,
  edgeMode: "internal" | "incoming" | "none" = "internal",
): CanvasNodeClipboard {
  const all = documentNodes(document);
  const skippedPendingOutputs = all.filter(
    (entry) =>
      entry.type === "output" &&
      selectedKeys.has(entry.data.key) &&
      entry.data.finalPath == null &&
      entry.data.textContent == null,
  ).length;
  const nodes = all.filter(
    (entry) =>
      selectedKeys.has(entry.data.key) &&
      (entry.type !== "output" || entry.data.finalPath != null || entry.data.textContent != null),
  );
  const copiedKeys = new Set(nodes.map((entry) => entry.data.key));
  const promptContents = Object.fromEntries(
    Object.entries(document.promptContents).filter(([key]) => copiedKeys.has(key)),
  );
  const metadata = decodeCanvasGroups(
    document.groups,
    Object.fromEntries(all.map((entry) => [entry.data.key, entry])),
  );
  const groups = Object.fromEntries(
    assetGroupsFromNodes(all.map((entry) => entry.data))
      .filter(
        (group) =>
          group.members.every((member) => selectedKeys.has(member.key)) &&
          group.members.some((member) => copiedKeys.has(member.key)),
      )
      .map((group) => [group.groupId, metadata[group.groupId]!]),
  );
  return structuredClone({
    groups,
    nodes,
    edges: edgeMode === "none" ? [] : document.assetEdges.filter(
      (edge) => copiedKeys.has(edge.toKey) && (copiedKeys.has(edge.fromKey) || edgeMode === "incoming"),
    ),
    promptContents,
    skippedPendingOutputs,
  });
}

export interface PastedCanvasNodes {
  readonly groups: CanvasGroups;
  readonly nodes: readonly CanvasNodeEntry[];
  readonly edges: readonly AssetEdgeData[];
  readonly promptContents: Readonly<Record<string, PromptContentDocumentV1>>;
  readonly keys: readonly string[];
}

/** Remap the captured graph and reconcile mixed prompt chips for normal clipboard pastes. */
export function pasteCanvasNodes(
  clipboard: CanvasNodeClipboard,
  offset: { readonly x: number; readonly y: number },
  newKey: (entry: CanvasNodeEntry) => string,
  renameCopies = false,
): PastedCanvasNodes {
  const keysByOldKey = new Map(clipboard.nodes.map((entry) => [entry.data.key, newKey(entry)]));
  const groupIds = new Map(
    Object.keys(clipboard.groups).map((id) => [id, `group-${crypto.randomUUID()}`]),
  );
  const groups = Object.fromEntries(
    Object.entries(clipboard.groups).map(([id, group]) => {
      const copiedId = groupIds.get(id)!;
      const childNodeIds = group.childNodeIds?.flatMap(key => {
        const copiedKey = keysByOldKey.get(key);
        return copiedKey ? [copiedKey] : [];
      });
      return [copiedId, { ...group, id: copiedId, name: renameCopies ? copyName(group.name) : group.name,
        ...(group.frame ? { frame: { ...group.frame, x: group.frame.x + offset.x, y: group.frame.y + offset.y } } : {}),
        ...(childNodeIds ? { childNodeIds } : {}),
      }];
    }),
  );
  const incomingByTarget = new Map<string, Set<string>>();
  for (const edge of clipboard.edges) {
    const incoming = incomingByTarget.get(edge.toKey) ?? new Set<string>();
    incoming.add(edge.fromKey);
    incomingByTarget.set(edge.toKey, incoming);
  }
  const copiedInputKey = (targetKey: string, sourceKey: string): string | null =>
    incomingByTarget.get(targetKey)?.has(sourceKey) === true
      ? (keysByOldKey.get(sourceKey) ?? sourceKey)
      : null;
  const copiedConnectedSource = (targetKey: string, sourceKey: string): string | null => {
    const pending = [targetKey];
    const visited = new Set<string>();
    while (pending.length) {
      const key = pending.pop()!;
      if (visited.has(key)) continue;
      visited.add(key);
      for (const parent of incomingByTarget.get(key) ?? []) {
        if (parent === sourceKey) return keysByOldKey.get(sourceKey) ?? sourceKey;
        pending.push(parent);
      }
    }
    return null;
  };
  const remapBinding = <T extends { readonly key: string; readonly target: ExplicitMediaTarget }>(
    targetKey: string,
    binding: T | null,
  ): T | null => {
    if (binding == null) return null;
    const copiedKey = copiedInputKey(targetKey, binding.key);
    return copiedKey == null
      ? binding
      : { ...binding, key: copiedKey, target: { ...binding.target, canvasNodeKey: copiedKey } };
  };
  const nodes = clipboard.nodes.map((source): CanvasNodeEntry => {
    const entry = structuredClone(source);
    const previousGroup = entry.data.parentId;
    delete (entry.data as { parentId?: string }).parentId;
    const copiedGroup = previousGroup == null ? undefined : groupIds.get(previousGroup);
    if (copiedGroup != null) Object.assign(entry.data, { parentId: copiedGroup });
    if (renameCopies && copiedGroup == null && "name" in entry.data && entry.data.name) {
      const name = copyName(entry.data.name);
      Object.assign(entry.data, { name });
      if (entry.type === "output") Object.assign(entry.data, { customName: name });
    }
    const key = keysByOldKey.get(entry.data.key)!;
    const position = { key, x: entry.data.x + offset.x, y: entry.data.y + offset.y };
    switch (entry.type) {
      case "asset": {
        const data = entry.data;
        return { type: "asset", data: { ...data, ...position,
          ...(data.frameCapture ? { frameCapture: { ...data.frameCapture,
            sourceNodeKey: keysByOldKey.get(data.frameCapture.sourceNodeKey) ?? data.frameCapture.sourceNodeKey } } : {}),
        } };
      }
      case "output": {
        const data = entry.data;
        return {
          type: "output",
          data: {
            ...data,
            ...position,
            sourceNodeId: keysByOldKey.get(data.sourceNodeId) ?? data.sourceNodeId,
            standalone: true,
          },
        };
      }
      case "gen": {
        if (entry.data.kind === "prompt") {
          const { imagePromptReverse: _imagePromptReverse, videoPromptReverse: _videoPromptReverse, ...config } = entry.data.config;
          return { type: "gen", data: { ...entry.data, ...position, config: {
            ...config,
            ...(config.inputSlots && { inputSlots: config.inputSlots.map(key =>
              key == null ? null : copiedConnectedSource(entry.data.key, key)) }),
          } } };
        }
        if (entry.data.kind === "image") {
          const config = entry.data.config;
          const generation = entry.data.imageGeneration;
          const savedImages = generation?.results.filter(result => result.finalPath) ?? [];
          const selectedResultKey = generation?.selectedResultKey;
          return {
            type: "gen",
            data: {
              ...entry.data,
              ...position,
              ...(generation ? {
                imageGeneration: {
                  taskIds: [],
                  results: savedImages,
                  ...(selectedResultKey && savedImages.some(result => result.resultKey === selectedResultKey)
                    ? { selectedResultKey } : {}),
                },
              } : {}),
              config: {
                ...config,
                // 翻译是原节点的一次付费任务，副本只复制创作配置。
                translationTask: null,
                ...(config.inputSlots == null
                  ? {}
                  : {
                      inputSlots: config.inputSlots.map((sourceKey) =>
                        sourceKey == null ? null : copiedConnectedSource(entry.data.key, sourceKey),
                      ),
                    }),
              },
            },
          };
        }
        if (entry.data.kind === "audio") {
          // 音频节点的配置没有视频节点那套「素材角色 / 绿幕 / 白模」绑定，
          // 只需要把输入槽位里的素材 key 换成副本 key。
          const config = entry.data.config;
          return {
            type: "gen",
            data: {
              ...entry.data,
              ...position,
              config: {
                ...config,
                ...(config.inputSlots == null
                  ? {}
                  : {
                      inputSlots: config.inputSlots.map((sourceKey) =>
                        sourceKey == null ? null : copiedInputKey(entry.data.key, sourceKey),
                      ),
                    }),
              },
            },
          };
        }
        const config = entry.data.config;
        const mediaRoles = config.mediaRoles
          ? Object.fromEntries(
              Object.entries(config.mediaRoles).flatMap(([sourceKey, role]) => {
                const copiedKey = copiedInputKey(entry.data.key, sourceKey);
                return copiedKey == null ? [] : [[copiedKey, role]];
              }),
            )
          : undefined;
        return {
          type: "gen",
          data: {
            ...entry.data,
            ...position,
            config: {
              ...config,
              ...(config.inputSlots == null
                ? {}
                : {
                    inputSlots: config.inputSlots.map((sourceKey) =>
                      sourceKey == null ? null : copiedConnectedSource(entry.data.key, sourceKey),
                    ),
                  }),
              ...(mediaRoles == null ? {} : { mediaRoles }),
              ...(config.continuation == null ? {} : { continuation: (() => {
                const draft = config.continuation;
                const sourceNodeKey = copiedConnectedSource(entry.data.key, draft.sourceNodeKey) ?? draft.sourceNodeKey;
                return { ...draft, id: crypto.randomUUID(), sourceNodeKey, edgeId: `${sourceNodeKey}->${position.key}`,
                  target: { ...draft.target, canvasNodeKey: sourceNodeKey }, clipJobId: undefined, submission: undefined };
              })() }),
              ...(config.subjectEdit == null ? {} : { subjectEdit: (() => {
                const draft = config.subjectEdit;
                const remap = (key: string) => copiedConnectedSource(entry.data.key, key) ?? key;
                const sourceNodeKey = remap(draft.sourceNodeKey);
                return { ...draft, taskId: crypto.randomUUID(), sourceNodeKey,
                  sourceTarget: { ...draft.sourceTarget, canvasNodeKey: sourceNodeKey },
                  marks: draft.marks.map(mark => ({ ...mark, cropNodeKey: remap(mark.cropNodeKey),
                    ...(mark.replacementNodeKey ? { replacementNodeKey: remap(mark.replacementNodeKey) } : {}) })),
                };
              })() }),
              ...(config.retake == null ? {} : { retake: { ...config.retake, jobId: undefined,
                sourceNodeKey: keysByOldKey.get(config.retake.sourceNodeKey) ?? config.retake.sourceNodeKey,
                target: { ...config.retake.target, canvasNodeKey: keysByOldKey.get(config.retake.sourceNodeKey) ?? config.retake.sourceNodeKey },
              } }),
              ...(config.upscaleTask == null ? {} : { upscaleTask: {
                ...config.upscaleTask, clientTaskId: crypto.randomUUID(),
                sourceNodeKey: keysByOldKey.get(config.upscaleTask.sourceNodeKey) ?? config.upscaleTask.sourceNodeKey,
                target: { ...config.upscaleTask.target,
                  canvasNodeKey: keysByOldKey.get(config.upscaleTask.sourceNodeKey) ?? config.upscaleTask.sourceNodeKey },
              } }),
              ...(config.mattingTask == null ? {} : { mattingTask: {
                ...config.mattingTask, clientTaskId: crypto.randomUUID(),
                sourceNodeKey: keysByOldKey.get(config.mattingTask.sourceNodeKey) ?? config.mattingTask.sourceNodeKey,
                target: { ...config.mattingTask.target,
                  canvasNodeKey: keysByOldKey.get(config.mattingTask.sourceNodeKey) ?? config.mattingTask.sourceNodeKey },
              } }),
              ...(config.depthTask == null ? {} : { depthTask: { ...config.depthTask, jobId: crypto.randomUUID(),
                sourceNodeKey: keysByOldKey.get(config.depthTask.sourceNodeKey) ?? config.depthTask.sourceNodeKey,
                source: { ...config.depthTask.source, canvasNodeKey: keysByOldKey.get(config.depthTask.sourceNodeKey) ?? config.depthTask.sourceNodeKey },
              }, depthOutput: undefined }),
              ...(config.subtitleEraseTask == null ? {} : { subtitleEraseTask: {
                ...config.subtitleEraseTask, clientTaskId: crypto.randomUUID(),
                sourceNodeKey: keysByOldKey.get(config.subtitleEraseTask.sourceNodeKey) ?? config.subtitleEraseTask.sourceNodeKey,
                target: { ...config.subtitleEraseTask.target,
                  canvasNodeKey: keysByOldKey.get(config.subtitleEraseTask.sourceNodeKey) ?? config.subtitleEraseTask.sourceNodeKey },
              } }),
              ...(config.storyboard == null ? {} : { storyboard: {
                ...config.storyboard,
                shots: config.storyboard.shots.map(shot => ({ ...shot, id: crypto.randomUUID(), document: {
                  ...shot.document,
                  items: shot.document.items.map(item => {
                    if (item.kind !== "media_reference") return item;
                    const copiedKey = keysByOldKey.get(item.canvasNodeKey);
                    return copiedKey == null ? item : { ...item, canvasNodeKey: copiedKey, target: { ...item.target, canvasNodeKey: copiedKey } };
                  }),
                } })),
              } }),
              ...(config.whiteModelControl == null
                ? {}
                : {
                    whiteModelControl: {
                      ...config.whiteModelControl,
                      source: remapBinding(entry.data.key, config.whiteModelControl.source),
                      sceneReference: remapBinding(
                        entry.data.key,
                        config.whiteModelControl.sceneReference,
                      ),
                      mappings: config.whiteModelControl.mappings.map((mapping) => ({
                        ...mapping,
                        reference: remapBinding(entry.data.key, mapping.reference),
                      })),
                    },
                  }),
              ...(config.greenScreen == null
                ? {}
                : {
                    greenScreen: {
                      ...config.greenScreen,
                      phase: "prepare" as const,
                      preparationTasks: [],
                      source: remapBinding(entry.data.key, config.greenScreen.source),
                      subjectReference: remapBinding(
                        entry.data.key,
                        config.greenScreen.subjectReference,
                      ),
                      foregrounds: config.greenScreen.foregrounds.map((binding) =>
                        remapBinding(entry.data.key, binding)!,
                      ),
                      background: remapBinding(entry.data.key, config.greenScreen.background),
                    },
                  }),
            },
          },
        };
      }
      case "screenplay": {
        const script = entry.data.config.scriptGenerator;
        const remapAssets = (assets: NonNullable<typeof script>["assets"]) => assets.map((asset) => {
          if (asset.reference?.kind !== "canvas") return asset;
          const copied = copiedConnectedSource(entry.data.key, asset.reference.sourceKey);
          return copied == null ? asset : { ...asset, reference: { kind: "canvas" as const, sourceKey: copied } };
        });
        const remappedAssets = script ? remapAssets(script.assets) : [];
        const remapShots = (
          shots: NonNullable<typeof script>["shots"],
          oldAssets: NonNullable<typeof script>["assets"],
          newAssets: NonNullable<typeof script>["assets"],
        ) => shots.map((shot) => shot.composedFrom === scriptSourceSignature(shot, oldAssets)
          ? { ...shot, composedFrom: scriptSourceSignature(shot, newAssets) } : shot);
        const remappedShots = script ? remapShots(script.shots, script.assets, remappedAssets) : [];
        const previous = script?.previous;
        const previousAssets = previous ? remapAssets(previous.assets) : [];
        return {
          type: "screenplay",
          data: {
            ...entry.data,
            ...position,
            config: {
              ...entry.data.config,
              ...(script == null ? {} : { scriptGenerator: {
                ...script,
                // 复制创作内容，不复制原画布的付费任务或结果选用身份。
                batches: [], frameSelections: {},
                shots: remappedShots,
                assets: remappedAssets,
                ...(previous == null ? {} : { previous: {
                  ...previous, assets: previousAssets,
                  shots: remapShots(previous.shots, previous.assets, previousAssets),
                  afterFingerprint: previous.afterFingerprint === scriptTableFingerprint(script.shots, script.assets)
                    ? scriptTableFingerprint(remappedShots, remappedAssets) : previous.afterFingerprint,
                } }),
              } }),
            },
          },
        };
      }
      case "shotBreakdown": {
        const { run: _run, ...content } = entry.data;
        return { type: "shotBreakdown", data: { ...content, ...position } };
      }
      case "director":
        return { ...entry, data: { ...entry.data, ...position,
          panoramaKey: entry.data.panoramaKey ? copiedConnectedSource(entry.data.key, entry.data.panoramaKey) ?? null : null,
          scene: { ...entry.data.scene, objects: entry.data.scene.objects.map(item => item.imageKey
            ? { ...item, imageKey: copiedConnectedSource(entry.data.key, item.imageKey) ?? undefined } : item) },
        } };
      case "videoClip":
        return { ...entry, data: { ...entry.data, ...position, config: {
          ...entry.data.config, submission: null, agentSubmission: null, renderDeliveries: [],
          timeline: (entry.data.config.timeline ?? []).map(clip => ({ ...clip, target: {
            ...clip.target, canvasNodeKey: clip.target.canvasNodeKey ? keysByOldKey.get(clip.target.canvasNodeKey) ?? null : null,
          } })),
        } } };
      case "result":
        return { ...entry, data: { ...entry.data, ...position } } as CanvasNodeEntry;
    }
  });
  const edges = clipboard.edges.map((edge) => {
    const fromKey = keysByOldKey.get(edge.fromKey) ?? edge.fromKey;
    const toKey = keysByOldKey.get(edge.toKey)!;
    return { id: `${fromKey}->${toKey}`, fromKey, toKey };
  });
  const promptContents = Object.fromEntries(
    Object.entries(clipboard.promptContents).map(([oldKey, document]) => {
      const removed = new Set<string>();
      const attachmentKeys = new Set(document.items.flatMap(item => item.kind === "attachment"
        ? [item.target.canvasNodeKey ?? `attachment:${item.attachmentId}`] : []));
      const remapped = {
        ...document,
        items: document.items.map((item) => {
          if (item.kind !== "media_reference") return item;
          const copiedKey = keysByOldKey.get(item.canvasNodeKey) ?? copiedConnectedSource(oldKey, item.canvasNodeKey);
          if (!copiedKey && !attachmentKeys.has(item.canvasNodeKey)) removed.add(item.mentionId);
          return copiedKey == null
            ? item
            : {
                ...item,
                canvasNodeKey: copiedKey,
                target: { ...item.target, canvasNodeKey: copiedKey },
              };
        }),
      };
      if (!removed.size) return [keysByOldKey.get(oldKey)!, remapped];
      // Remove the inline atom inside its block so rich text on either side keeps its structure.
      const json = promptDocumentToTiptapJson(remapped);
      const prune = (node: typeof json): void => {
        if (!node.content) return;
        node.content = node.content.filter(child =>
          child.type !== PROMPT_TIPTAP_MEDIA_REFERENCE_NODE || !removed.has(child.attrs?.["mentionId"]));
        node.content.forEach(prune);
      };
      prune(json);
      return [keysByOldKey.get(oldKey)!, promptDocumentFromTiptapJson(json)];
    }),
  );
  return { nodes, edges, promptContents, groups, keys: nodes.map((entry) => entry.data.key) };
}
