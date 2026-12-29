import type { ClipAgentOutput, ClipEdit, ClipRenderJob } from "../../lib/videoClipEditing";
import type { CanvasNodeEntry, CanvasNodesById } from "../canvas/canvasStore";
import type { CanvasGroup } from "../canvas/canvasGroups";
import { OUTPUT_NODE_HEIGHT, OUTPUT_NODE_WIDTH, VIDEO_CLIP_NODE_CONNECTED_WIDTH, VIDEO_CLIP_NODE_HEIGHT,
  type AssetEdgeData, type CanvasNodeRect, type VideoClipNodeConfig, type VideoClipNodeData } from "./workspaceModel";

const columnWidth = Math.max(VIDEO_CLIP_NODE_CONNECTED_WIDTH, OUTPUT_NODE_WIDTH) + 112;
const rowHeight = Math.max(VIDEO_CLIP_NODE_HEIGHT, OUTPUT_NODE_HEIGHT) + 60;
const inset = 40;

export const clipMixGroupId = (outputId: string) => `clip-mix-${outputId}`;

export function clipMixCanvasBounds(anchor: CanvasNodeRect, output: ClipAgentOutput): CanvasNodeRect {
  return { x: anchor.x + anchor.width + 120, y: anchor.y,
    width: 5 * columnWidth + inset, height: output.mixSegments.length * rowHeight + 2 * inset };
}

export function clipMixCanvas(
  nodesById: CanvasNodesById, source: VideoClipNodeData, job: ClipRenderJob, output: ClipAgentOutput, frame: CanvasNodeRect,
) {
  const groupId = clipMixGroupId(output.id);
  const nodes: CanvasNodeEntry[] = [];
  const edges: AssetEdgeData[] = [];
  const addLink = (fromKey: string | null, toKey: string) => {
    if (fromKey) edges.push({ id: `${fromKey}->${toKey}`, fromKey, toKey });
  };
  const placement = (column: number, row: number) => ({
    x: frame.x + inset + columnWidth * column, y: frame.y + inset + rowHeight * row, parentId: groupId,
  });
  const addMedia = (suffix: string, fromKey: string, column: number, row: number,
    mediaType: "video" | "audio", name: string, path: string, taskId?: string) => {
    const key = `${groupId}-${suffix}`;
    nodes.push({ type: "output", data: { key, sourceNodeId: fromKey, taskId: taskId ?? key,
      name, finalPath: path, mediaType, resultKey: null, origin: "composition", ...placement(column, row) } });
    addLink(fromKey, key);
    return key;
  };
  const addEditor = (key: string, column: number, row: number, name: string,
    timeline: NonNullable<VideoClipNodeConfig["timeline"]>, timelineSettings: NonNullable<VideoClipNodeConfig["timelineSettings"]>,
    durationSeconds: number) => {
    nodes.push({ type: "videoClip", data: { key, kind: "video_clip", name, ...placement(column, row),
      config: { modeKey: "default", outputName: name, aspectRatio: source.config.aspectRatio,
        resolution: source.config.resolution, durationSeconds, timeline, timelineSettings } } });
  };
  const assemblyKey = `${groupId}-assembly`;
  const assemblyClips: ClipEdit[] = [];
  const centerRow = Math.floor((output.mixSegments.length - 1) / 2);
  for (const [index, segment] of output.mixSegments.entries()) {
    const editorKey = `${groupId}-edit-${index}`;
    const audio = segment.audio.map((item, audioIndex) => {
      const upstream = item.sourceNodeKey && nodesById[item.sourceNodeKey] ? item.sourceNodeKey : source.key;
      const key = addMedia(`audio-${index}-${audioIndex}`, upstream, 0, index, "audio", item.name, item.path);
      addLink(key, editorKey);
      return { ...item.track, target: { ...item.track.target, canvasNodeKey: key } };
    });
    const fromKey = segment.sourceNodeKey && nodesById[segment.sourceNodeKey] ? segment.sourceNodeKey : null;
    addLink(fromKey, editorKey);
    addEditor(editorKey, 1, index, `智能剪辑 · 分段 ${String(index + 1).padStart(2, "0")}`,
      [segment.clip], { ...job.settings, audio, overlays: [], localOnly: false }, 0);
    const mediaKey = addMedia(`video-${index}`, editorKey, 2, index, "video", segment.name, segment.path);
    addLink(mediaKey, assemblyKey);
    assemblyClips.push({ target: { kind: "local_file", path: segment.path, mediaType: "video", canvasNodeKey: mediaKey },
      name: segment.name, start: 0, end: segment.durationSeconds, volume: 1, fade: false,
      caption: job.settings.subtitles === "soft" ? segment.clip.caption : "" });
  }
  const overlays = job.settings.subtitles === "soft" ? job.settings.overlays.filter(item => item.kind === "subtitle") : [];
  addEditor(assemblyKey, 3, centerRow, "混剪成片", assemblyClips,
    { ...job.settings, muted: false, audioMuted: false, audio: [], overlays }, 0);
  addMedia("final", assemblyKey, 4, centerRow, "video", output.name, output.path, output.id);
  const group: CanvasGroup = {
    id: groupId, name: `素材混剪 · ${job.name}`, frame, childNodeIds: nodes.map(node => node.data.key),
  };
  return { nodes, edges, group };
}
