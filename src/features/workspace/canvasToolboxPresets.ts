import * as v from "valibot";
import catalog from "../../../shared/canvas-toolbox-presets.json";

const nullableText = v.optional(v.nullable(v.string()), null);
const nullableSize = v.optional(v.nullable(v.number()), null);
const node = v.object({
  id: v.pipe(v.string(), v.nonEmpty()),
  kind: v.picklist(["text", "image", "video"]),
  x: v.number(), y: v.number(), width: nullableSize, height: nullableSize,
  name: nullableText, media: v.array(v.string()), poster: nullableText,
  text: nullableText, prompt: nullableText, model: nullableText, mode: nullableText,
  action: nullableText, count: nullableSize,
  references: v.optional(v.record(v.string(), v.array(v.string())), {}),
  settings: v.nullable(v.record(v.string(), v.union([v.string(), v.number(), v.boolean()]))),
});
const preset = v.object({
  id: v.string(), name: v.string(), groupName: v.string(),
  nodes: v.pipe(v.array(node), v.minLength(1), v.maxLength(160)),
  edges: v.pipe(v.array(v.tuple([v.string(), v.string()])), v.maxLength(400)),
});
export type CanvasToolboxPreset = v.InferOutput<typeof preset>;
export const CANVAS_TOOLBOX_PRESETS = v.parse(v.array(preset), catalog);

export function toolboxCover(id: string): string {
  const cover = id === "arc-right" || id === "arc-left-wide" ? "arc-left" : id;
  return `/toolbox-presets/${cover}.webp`;
}

function record(value: unknown): Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value) ? value as Record<string, unknown> : {};
}

export function decodeTeamToolboxPreset(id: string, name: string, snapshot: string): CanvasToolboxPreset {
  const graph = record(JSON.parse(snapshot));
  const { nodes: rawNodes, edges } = graph;
  if (!Array.isArray(rawNodes) || !Array.isArray(edges)) throw new Error("工具箱快照缺少节点或连线。");
  const nodes = rawNodes.map(record);
  const groups = nodes.filter(({ data, type }) => (record(data)["type"] ?? type) === "group");
  if (groups.length > 1) throw new Error("当前画布仅支持单组工具箱快照。");
  const group = groups[0];
  const contentNodes = nodes.filter(item => item !== group);
  const keys = new Set(contentNodes.map(({ id }) => id));
  if (keys.size !== contentNodes.length) throw new Error("工具箱快照包含重复节点。");
  return v.parse(preset, {
    id, name, groupName: record(group?.["data"])["name"] ?? name,
    nodes: contentNodes.map(({ id, type, data, position, measured }) => {
      const { type: kind, name, nodeWidth, nodeHeight, url, poster, content, action, params: rawParams } = record(data);
      const { prompt, model, modeType, settings, count, ...params } = record(rawParams);
      const { x, y } = record(position);
      const { width, height } = record(measured);
      return {
        id, kind: kind ?? type, x, y, width: width ?? nodeWidth, height: height ?? nodeHeight,
        name, media: url ?? [], poster: Array.isArray(poster) ? poster[0] : poster,
        text: Array.isArray(content) ? content.filter(value => typeof value === "string").join("\n\n") : content,
        prompt, model, mode: modeType, action, count,
        references: Object.fromEntries(["imageList", "videoList", "textList", "mixedList"].map(key => {
          const values = params[key];
          return [key, Array.isArray(values) ? values.flatMap(value => {
            const { nodeId } = record(value);
            return typeof nodeId === "string" ? [nodeId] : [];
          }) : []];
        })),
        settings: Object.fromEntries(Object.entries(record(settings)).filter(([, value]) =>
          typeof value === "string" || typeof value === "number" || typeof value === "boolean")),
      };
    }),
    edges: edges.map(item => {
      const { source, target } = record(item);
      if (!keys.has(source) || !keys.has(target)) throw new Error("工具箱连线引用了快照外的节点。");
      return [source, target];
    }),
  });
}
