import { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { ErrorAlert } from "../../components/ErrorAlert";
import { depthActive, depthNodeDimensions, videoDepthClient, type VideoDepthJob } from "../../lib/videoDepth";
import { canvasNodesOfState, useCanvasCommands, useCanvasStore } from "../canvas/canvasStore";
import { sameMediaReferenceTarget } from "../../lib/promptReferenceTarget";
import { LibTVMediaIcon } from "./LibTVMediaIcon";
import { CanvasNodeEditorShell } from "./CanvasNodeEditor";
import { assetNodeReferenceTarget, outputNodeReferenceTarget, type GenNodeData, type VideoNodeConfig } from "./workspaceModel";
import "./CanvasVideoDepth.css";

export const CanvasVideoDepthActionContext = createContext<((key: string) => void) | null>(null);
const DepthBeforeStartContext = createContext<() => Promise<unknown>>(async () => {});
export function CanvasVideoDepthButton({ nodeKey, showLabel = false }: { readonly nodeKey: string; readonly showLabel?: boolean }) {
  const open = useContext(CanvasVideoDepthActionContext);
  return open ? <button type="button" aria-label="深度动作捕捉" data-tooltip={showLabel ? undefined : "深度动作捕捉"}
    onClick={() => open(nodeKey)}><LibTVMediaIcon name="feature-glyph-scan-man" size={16} />{showLabel ? <span>深度动作捕捉</span> : null}</button> : null;
}

export function useVideoDepthJob(node: Extract<GenNodeData, { kind: "video" }>) {
  const store = useCanvasStore(), commands = useCanvasCommands();
  const beforeStart = useContext(DepthBeforeStartContext);
  const [job, setJob] = useState<VideoDepthJob | null>(null);
  const [failure, setFailure] = useState<unknown>(null);
  const [busy, setBusy] = useState(false);
  const [pollEpoch, setPollEpoch] = useState(0);
  const guarded = useRef(false);
  const jobId = node.config.depthTask?.jobId;
  useEffect(() => { setJob(null); setFailure(null); }, [jobId]);
  // A single owner lives with the result card, not with the transient editor.
  useEffect(() => {
    if (!jobId) return;
    let disposed = false, timer: number | undefined;
    const read = async () => {
      try {
        const receipt = await videoDepthClient.get(jobId);
        if (disposed) return;
        setJob(receipt); setFailure(null);
        const entry = store.getState().nodesById[node.key];
        if (entry?.type === "gen" && entry.data.kind === "video" && entry.data.config.depthTask?.jobId === jobId && receipt?.output && receipt.status === "succeeded") {
          const output = receipt.output;
          if (!canvasNodesOfState(store.getState(), "output").some(item => item.sourceNodeId === node.key && item.taskId === jobId && item.finalPath === output.path)) commands.addOutput({
            key: `depth-output-${jobId}`, taskId: jobId, sourceNodeId: node.key, resultKey: null, origin: "ai_media", standalone: false,
            mediaType: "video", name: output.name, finalPath: output.path, x: entry.data.x, y: entry.data.y,
            aspectRatio: (output.width ?? 16) / (output.height ?? 9),
          });
          if (entry.data.config.depthOutput?.jobId !== jobId) commands.patchNode("gen", node.key, current => current.kind === "video" ? {
            ...current, measured: depthNodeDimensions((receipt.output!.width ?? 16) / (receipt.output!.height ?? 9)),
            config: { ...current.config, depthOutput: { jobId, ...receipt.output! } },
          } : current);
        }
        if (receipt == null || depthActive(receipt)) timer = window.setTimeout(() => { void read(); }, receipt ? 1200 : 2500);
      } catch (error) {
        if (!disposed) { setFailure(error); timer = window.setTimeout(() => { void read(); }, 4000); }
      }
    };
    void read();
    return () => { disposed = true; window.clearTimeout(timer); };
  }, [jobId, node.key, store, commands, pollEpoch]);
  const start = useCallback(async (retry = false) => {
    const entry = store.getState().nodesById[node.key];
    if (guarded.current || entry?.type !== "gen" || entry.data.kind !== "video" || !entry.data.config.depthTask) return;
    guarded.current = true; setBusy(true); setFailure(null);
    try {
      const draft = entry.data.config.depthTask;
      await beforeStart();
      const current = store.getState().nodesById[node.key];
      if (current?.type !== "gen" || current.data.kind !== "video" || current.data.config.depthTask !== draft)
        throw new Error("提取参数已变化，请重新确认后提交。");
      const source = store.getState().nodesById[draft.sourceNodeKey];
      if (!source) throw new Error("来源视频已不存在，请重新选择素材。");
      // The frozen source identity is authoritative; changing the edge never changes an in-flight request.
      const sourceOutput = source.type === "gen" ? canvasNodesOfState(store.getState(), "output").filter(item => item.sourceNodeId === source.data.key).at(-1) : null;
      const target = source.type === "asset" ? assetNodeReferenceTarget(source.data)
        : source.type === "output" ? outputNodeReferenceTarget(source.data) : sourceOutput ? outputNodeReferenceTarget(sourceOutput) : null;
      if (target && !sameMediaReferenceTarget(target, draft.source)) throw new Error("来源视频已变化，请重新创建深度动作捕捉节点。");
      setJob(await videoDepthClient.start(draft, retry));
      setPollEpoch(value => value + 1);
    } catch (error) { setFailure(error); }
    finally { guarded.current = false; setBusy(false); }
  }, [node.key, store, beforeStart]);
  const cancel = useCallback(async () => {
    if (!jobId || guarded.current) return;
    guarded.current = true; setBusy(true);
    try { setJob(await videoDepthClient.cancel(jobId)); } catch (error) { setFailure(error); }
    finally { guarded.current = false; setBusy(false); }
  }, [jobId]);
  return { job, failure, busy, start, cancel };
}

type DepthState = ReturnType<typeof useVideoDepthJob>;
export const CanvasVideoDepthStateContext = createContext<ReadonlyMap<string, DepthState>>(new Map());
// Rendered once per result card. It also restores a completed result after reopening a canvas.
export function CanvasVideoDepthOwner({ node }: { readonly node: Extract<GenNodeData, { kind: "video" }> }) {
  const state = useVideoDepthJob(node);
  const bus = useContext(DepthStateBusContext);
  useEffect(() => { bus?.set(node.key, state); return () => { bus?.delete(node.key); }; }, [bus, node.key, state.job, state.failure, state.busy, state.start, state.cancel]);
  if (!state.job || state.job.status === "succeeded") return null;
  return <div className="canvas-depth-status" role="status">
    {depthActive(state.job) ? <LibTVMediaIcon name="icon-loading" size={18} className="spin-icon" /> : null}
    <span>{state.job.message}</span><small>{depthActive(state.job) ? `${Math.floor(state.job.progress)}%` : "点击节点可重新提取"}</small></div>;
}
type StateBus = { set: (key: string, state: DepthState) => void; delete: (key: string) => void };
export const DepthStateBusContext = createContext<StateBus | null>(null);
export function CanvasVideoDepthProvider({ onLaunch, beforeStart, children }: { readonly onLaunch: (key: string) => void;
  readonly beforeStart: () => Promise<unknown>; readonly children: ReactNode }) {
  const [states, setStates] = useState<ReadonlyMap<string, DepthState>>(() => new Map());
  const bus = useMemo<StateBus>(() => ({
    set: (key, value) => setStates(previous => {
      if (previous.get(key) === value) return previous;
      const next = new Map(previous); next.set(key, value); return next;
    }),
    delete: key => setStates(previous => { if (!previous.has(key)) return previous; const next = new Map(previous); next.delete(key); return next; }),
  }), []);
  return <CanvasVideoDepthActionContext.Provider value={onLaunch}><DepthStateBusContext.Provider value={bus}>
    <DepthBeforeStartContext.Provider value={beforeStart}><CanvasVideoDepthStateContext.Provider value={states}>{children}</CanvasVideoDepthStateContext.Provider></DepthBeforeStartContext.Provider>
  </DepthStateBusContext.Provider></CanvasVideoDepthActionContext.Provider>;
}

export function CanvasVideoDepthPanel({ node, open, onClose, onChange }: { readonly node: Extract<GenNodeData, { kind: "video" }>;
  readonly open: boolean; readonly onClose: () => void; readonly onChange: (key: string, config: VideoNodeConfig) => void }) {
  const state = useContext(CanvasVideoDepthStateContext).get(node.key);
  const task = node.config.depthTask;
  if (!task || state?.job?.status === "succeeded") return null;
  const active = depthActive(state?.job ?? null), started = state?.job != null;
  const error = state?.failure ?? state?.job?.error;
  const change = (resolution: 480 | 720) => { if (resolution === task.resolution) return; onChange(node.key, { ...node.config,
    depthTask: { ...task, resolution, jobId: crypto.randomUUID() }, depthOutput: undefined }); };
  return <CanvasNodeEditorShell nodeKey={node.key} name={node.name ?? "深度动作捕捉"} kindLabel="深度动作捕捉" compact panelWidth={350} panelGap={16}
    anchor={{ x: node.x, y: node.y, width: node.measured?.width ?? 350, height: node.measured?.height ?? 197 }} open={open} onClose={onClose}>
    <div className="canvas-depth-panel" aria-busy={state?.busy || active}>
      <div className="canvas-depth-panel__title">深度动作捕捉</div>
      <div className="canvas-depth-panel__settings"><span>清晰度</span><div role="group" aria-label="清晰度">
        {([480, 720] as const).map(resolution => <button key={resolution} type="button" aria-pressed={task.resolution === resolution}
          disabled={state?.busy || active} onClick={() => change(resolution)}>{resolution} P</button>)}
      </div></div>
      {state?.job ? <div className="canvas-depth-panel__progress" role="status"><span>{state.job.message}</span>
        {active ? <progress max={100} value={state.job.progress} aria-label="深度提取进度" /> : null}</div> : null}
      {error ? <ErrorAlert error={error} label="深度提取失败" /> : null}
      <div className="canvas-depth-panel__footer">
        {active ? <button type="button" disabled={state?.busy} onClick={() => { void state?.cancel(); }}>取消提取</button>
          : <button type="button" disabled={state?.busy || !state}
            data-tooltip={!started ? "首次使用将下载 GPU 运行环境与深度模型" : undefined}
            onClick={() => { void state?.start(started); }}>{state?.busy ? "正在准备…" : started ? "重新提取" : "确认提取"}</button>}
      </div>
    </div>
  </CanvasNodeEditorShell>;
}

