import { useMemo, useState } from "react";
import { useQuery } from "@tanstack/react-query";
import { Background, Handle, Position, ReactFlow, type Edge, type Node, type NodeProps } from "@xyflow/react";
import { save } from "@tauri-apps/plugin-dialog";
import { writeTextFile } from "@tauri-apps/plugin-fs";
import { revealItemInDir } from "@tauri-apps/plugin-opener";
import { backendErrorMessage, canvasDocumentClient, toMediaSrc, type CanvasDocumentRecord } from "../../lib/backend";
import { toast } from "../../lib/toast";
import { isDraftNewerThan, readCanvasDraft } from "../canvas/canvasDocumentDraft";
import { createCanvasState, type PersistedPromptContent } from "../canvas/canvasStore";

type PreviewMedia = { kind: "image" | "video" | "audio"; src: string };
type PreviewNode = Node<{
  label: string;
  text?: string | null;
  media?: PreviewMedia;
  localPath?: string;
  open: (id: string) => void;
}, "readOnly">;

function ReadOnlyNode({ id, data }: NodeProps<PreviewNode>) {
  return (
    <div>
      <Handle type="target" position={Position.Left} />
      <button onClick={() => data.open(id)}>{data.label}</button>
      <Handle type="source" position={Position.Right} />
    </div>
  );
}

const previewNodeTypes = { readOnly: ReadOnlyNode };

const generationLabels = {
  image: "图片",
  video: "视频",
  audio: "音频",
  prompt: "文本",
};

function savedPrompt(content: PersistedPromptContent | undefined): string {
  if (typeof content === "string") {
    return new DOMParser().parseFromString(content, "text/html").body.textContent ?? "";
  }
  return content?.items.map((item) => {
    if (item.kind === "text") return item.text;
    if (item.kind === "media_reference") return `@${item.displayNameSnapshot}`;
    if (item.kind === "attachment") return `@${item.name}`;
    return "";
  }).join("") ?? "";
}

function readPreview(
  document: unknown,
  open: (id: string) => void,
): { nodes: PreviewNode[]; edges: Edge[] } | null {
  const canvas = createCanvasState();
  const restored = canvas.commands.restoreDocument(document);
  if (!restored.ok) return null;
  const snapshot = canvas.getSnapshot();
  const nodes: PreviewNode[] = [];
  function append(
    node: { key: string; x: number; y: number },
    data: Omit<PreviewNode["data"], "open">,
  ) {
    nodes.push({
      id: node.key,
      type: "readOnly",
      position: { x: node.x, y: node.y },
      data: { ...data, open },
    });
  }

  for (const asset of snapshot.nodes.asset) {
    const src = asset.kind === "video" ? asset.videoUrl : asset.previewUrl;
    const kind = asset.kind;
    append(asset, {
      label: asset.name,
      ...(src && (kind === "image" || kind === "video" || kind === "audio") ? { media: { kind, src } } : {}),
    });
  }
  for (const node of snapshot.nodes.gen) {
    append(node, {
      label: node.name || generationLabels[node.kind],
      text: savedPrompt(restored.promptContents[node.key]),
    });
  }
  for (const node of snapshot.nodes.output) {
    const localPath = node.finalPath;
    append(node, {
      label: node.customName || node.name || "生成结果",
      text: node.textContent ?? null,
      ...(localPath ? { localPath } : {}),
      ...(localPath && node.mediaType !== "text"
        ? { media: { kind: node.mediaType, src: toMediaSrc(localPath) } }
        : {}),
    });
  }
  for (const node of snapshot.nodes.screenplay) append(node, { label: "剧本" });
  for (const node of snapshot.nodes.videoClip) {
    append(node, { label: "智能剪辑", text: savedPrompt(restored.promptContents[node.key]) });
  }
  for (const node of snapshot.nodes.director) append(node, { label: "导演台" });
  for (const node of snapshot.nodes.shotBreakdown) append(node, { label: "逐帧拉片" });
  for (const node of snapshot.nodes.result) append(node, { label: "生成结果" });

  const edges = snapshot.graph.edges.map(({ id, fromKey, toKey }) => ({
    id, source: fromKey, target: toKey,
  }));
  return { nodes, edges };
}

async function exportCanvas(project: CanvasDocumentRecord) {
  try {
    const name = project.title.replace(/[<>:"/\\|?*]/g, "_").trim() || "画布";
    const path = await save({
      defaultPath: `${name}.json`,
      filters: [{ name: "画布文档", extensions: ["json"] }],
    });
    if (path) await writeTextFile(path, JSON.stringify(project.document, null, 2));
  } catch (error) {
    toast.error(backendErrorMessage(error) || "无法导出画布。");
  }
}

function CanvasPreview({ project }: { project: CanvasDocumentRecord }) {
  const [selectedId, setSelectedId] = useState<string>();
  const preview = useMemo(() => readPreview(project.document, setSelectedId), [project.document]);
  const selected = preview?.nodes.find(({ id }) => id === selectedId)?.data;
  return (
    <section className="canvas-license-preview" aria-label={project.title}>
      <div className="canvas-license-preview-heading">
        <h3>{project.title}</h3>
        <button onClick={() => void exportCanvas(project)}>导出画布 JSON</button>
      </div>
      {preview?.nodes.length ? (
        <div className="canvas-license-graph">
          <ReactFlow
            nodes={preview.nodes}
            edges={preview.edges}
            nodeTypes={previewNodeTypes}
            nodesDraggable={false}
            nodesConnectable={false}
            nodesFocusable={false}
            edgesReconnectable={false}
            deleteKeyCode={null}
            selectionKeyCode={null}
            colorMode="dark"
            fitView
            minZoom={0.05}
          >
            <Background />
          </ReactFlow>
        </div>
      ) : <p>{preview ? "这张画布还没有节点。" : "此画布无法预览，可以导出原始文档。"}</p>}
      {selected ? (
        <div className="canvas-license-node">
          <h4>{selected.label}</h4>
          {selected.text ? <p>{selected.text}</p> : null}
          {selected.media?.kind === "image" ? <img src={selected.media.src} alt={selected.label} /> : null}
          {selected.media?.kind === "video" ? <video src={selected.media.src} controls preload="metadata" /> : null}
          {selected.media?.kind === "audio" ? <audio src={selected.media.src} controls preload="metadata" /> : null}
          {selected.localPath ? (
            <button onClick={() => void revealItemInDir(selected.localPath!).catch(() => toast.error("找不到该本地文件。"))}>
              在文件夹中显示成品
            </button>
          ) : null}
        </div>
      ) : null}
    </section>
  );
}

export function ReadOnlyCanvasLibrary() {
  const [selectedId, setSelectedId] = useState<string>();
  const catalog = useQuery({
    queryKey: ["readonly-canvas-catalog"],
    queryFn: canvasDocumentClient.list,
  });
  const activeId = selectedId ?? catalog.data?.[0]?.id;
  const project = useQuery({
    queryKey: ["readonly-canvas-document", activeId],
    enabled: activeId != null,
    queryFn: async () => {
      const record = await canvasDocumentClient.get(activeId!);
      const draft = readCanvasDraft(record.id);
      return draft && isDraftNewerThan(draft, record.updatedAt)
        ? { ...record, title: draft.title, document: draft.document }
        : record;
    },
  });
  return (
    <section className="canvas-license-library" aria-label="只读项目">
      <aside>
        <h2>只读项目</h2>
        {catalog.isPending ? <p role="status">正在读取项目…</p> : null}
        {catalog.isError ? (
          <button onClick={() => void catalog.refetch()}>重试读取项目</button>
        ) : null}
        {catalog.data?.length === 0 ? <p>本机暂无画布。</p> : null}
        {catalog.data?.map(({ id, title }) => (
          <button key={id} aria-pressed={activeId === id} onClick={() => setSelectedId(id)}>
            {title}
          </button>
        ))}
      </aside>
      {project.data ? <CanvasPreview key={project.data.id} project={project.data} /> : null}
      {project.isError ? <button onClick={() => void project.refetch()}>重试打开画布</button> : null}
    </section>
  );
}
