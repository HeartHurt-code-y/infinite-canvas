import { createContext, useCallback, useEffect, useMemo, useRef, useState } from "react";
import { open } from "@tauri-apps/plugin-dialog";
import { stat } from "@tauri-apps/plugin-fs";
import { useShallow } from "zustand/react/shallow";
import { backendErrorMessage, generationClient, localBase64AssetClient, textGenerationClient,
  type ProviderCatalogEntry } from "../../lib/backend";
import { sameMediaReferenceTarget } from "../../lib/promptReferenceTarget";
import { videoPreparationClient } from "../../lib/videoPreparation";
import { prepareCanvasMediaSource, saveVideoEditFrame } from "../../lib/videoLocalEdit";
import { toast } from "../../lib/toast";
import { useEscapeHandler } from "../../components/escapeArbiter";
import { canvasReadModelOfState, useCanvas, useCanvasCommands, useCanvasStore, type CanvasNodeEntry } from "../canvas/canvasStore";
import { captureFrame } from "./CanvasVideoResultActions";
import { assetNodeKey, createPromptNodeConfig, type NodeModelSelection, type OutputNodeData } from "./workspaceModel";
import { BREAKDOWN_DIMENSIONS, breakdownActive, breakdownModels, breakdownPrompt, parseBreakdownPlan,
  type BreakdownRun } from "./shotBreakdown";

export function breakdownSource(store: ReturnType<typeof useCanvasStore>, key: string) {
  return canvasReadModelOfState(store.getState()).resolveInputs(key).media.find(input => input.kind === "video");
}
export const CanvasShotBreakdownActionContext = createContext<((key: string) => void) | null>(null);
export const CanvasShotBreakdownContext = createContext<ReturnType<typeof useShotBreakdown> | null>(null);

function wait(signal: AbortSignal, milliseconds = 1200) {
  return new Promise<void>((resolve, reject) => {
    signal.throwIfAborted();
    const abort = () => { clearTimeout(timer); reject(signal.reason); };
    const timer = window.setTimeout(() => { signal.removeEventListener("abort", abort); resolve(); }, milliseconds);
    signal.addEventListener("abort", abort, { once: true });
  });
}

export function useShotBreakdown({ canvasId, catalog, defaultModel, onSettings }: {
  readonly canvasId: string;
  readonly catalog: readonly ProviderCatalogEntry[];
  readonly defaultModel: NodeModelSelection;
  readonly onSettings: () => void;
}) {
  const store = useCanvasStore(), commands = useCanvasCommands();
  const inflight = useRef(new Map<string, AbortController>());
  const starting = useRef(new Set<string>());
  const alive = useRef(true);
  const [picking, setPicking] = useState<string | null>(null);
  const options = useMemo(() => breakdownModels(catalog), [catalog]);
  const services = useRef({ canvasId, options, defaultModel });
  services.current = { canvasId, options, defaultModel };
  const runs = useCanvas(useShallow(state => state.nodes.shotBreakdown.map(n => n.key + ":" + (n.run?.id ?? "") + ":" + (n.run?.stage ?? ""))));

  const node = useCallback((key: string) => {
    const entry = store.getState().nodesById[key];
    return entry?.type === "shotBreakdown" ? entry.data : null;
  }, [store]);
  const updateRun = useCallback((key: string, id: string, patch: Partial<BreakdownRun>) => {
    commands.runWithCoalescedHistory(() => commands.patchNode("shotBreakdown", key, n =>
      n.run?.id === id ? { ...n, run: { ...n.run, ...patch } } : n));
  }, [commands]);
  const cancel = useCallback(async (key: string) => {
    const run = node(key)?.run;
    if (!run || !breakdownActive(run)) return;
    updateRun(key, run.id, { stage: "cancelled" });
    inflight.current.get(run.id)?.abort();
    const requests: Promise<unknown>[] = Object.values(run.mediaJobs).map(async id => {
      const job = await videoPreparationClient.get(id);
      if (job.status === "preparing" || job.status === "processing" || job.status === "paused") await videoPreparationClient.cancel(id);
    });
    if (run.taskId && run.stage !== "rendering") requests.push(generationClient.cancel(run.taskId));
    const receipts = await Promise.allSettled(requests);
    if (receipts.some(r => r.status === "rejected")) toast.error("本机已停止拉片，部分后台任务的取消回执未取得，请在生成历史核对。");
  }, [node, updateRun]);

  const drive = useCallback(async (key: string, runId: string) => {
    if (inflight.current.has(runId)) return;
    const controller = new AbortController(), signal = controller.signal;
    inflight.current.set(runId, controller);
    const current = () => {
      signal.throwIfAborted();
      const n = node(key), run = n?.run;
      if (!alive.current || !n || run?.id !== runId || !breakdownActive(run)) throw new DOMException("拉片已停止", "AbortError");
      const source = breakdownSource(store, key);
      if (!source || source.sourceKey !== run.sourceKey || !sameMediaReferenceTarget(source.target, run.source))
        throw new Error("来源视频已变化，拉片已停止。请确认素材后重新开始。");
      return { n, run };
    };
    let prepared: Awaited<ReturnType<typeof prepareCanvasMediaSource>> | undefined;
    try {
      let run = current().run;
      if (!run.plan) {
        if (!run.taskId) return;
        while (true) {
          current();
          const progress = await generationClient.getProgress(run.taskId);
          current();
          if (progress.summary.status === "succeeded") {
            const output = progress.textOutput?.rawModelOutput ?? progress.textOutput?.optimizedPrompt;
            if (!output) throw new Error("分析已结束，但没有返回镜头内容。请重新拉片。");
            const plan = parseBreakdownPlan(output, run.probe.durationSeconds);
            updateRun(key, runId, { plan, stage: "rendering", progress: 0 });
            run = current().run;
            break;
          }
          if (["failed", "cancelled", "interrupted"].includes(progress.summary.status))
            throw new Error(backendErrorMessage(progress.finalError ?? "分析任务已停止，请重新开始。"));
          await wait(signal);
        }
      }
      const plan = run.plan;
      if (!plan) return;
      const specs: { dimension: typeof BREAKDOWN_DIMENSIONS[number]["key"]; type: OutputNodeData["mediaType"]; name: string;
        text?: string; start?: number; end?: number; frame?: number }[] = [];
      for (const dimension of run.dimensions) {
        if (dimension === "musicRef") {
          specs.push({ dimension, type: "text", name: "音乐参考", text: plan.music });
          if (run.probe.audioStreams.length) specs.push({ dimension, type: "audio", name: "原片音轨", start: 0, end: run.probe.durationSeconds });
          continue;
        }
        for (const [i, shot] of plan.shots.entries()) {
          const title = `${String(i + 1).padStart(2, "0")} ${shot.title}`;
          specs.push({ dimension, type: dimension === "storyboard" ? "image" : "video", name: title,
            start: shot.start, end: shot.end, frame: shot.frameTime });
          specs.push({ dimension, type: "text", name: title + (dimension === "storyboard" ? " · 分镜" : " · 动态"),
            text: `## ${shot.title}\n\n${shot.start.toFixed(3)}s — ${shot.end.toFixed(3)}s\n\n${dimension === "storyboard" ? shot.description : shot.camera}\n\n${dimension === "storyboard" ? shot.imagePrompt : shot.videoPrompt}` });
        }
      }
      const columns = 3, cellWidth = 386, cellHeight = 380;
      const counts = new Map<string, number>();
      const origins = new Map<string, number>();
      if (!run.outputOrigin) {
        const previousBottom = Object.values(store.getState().nodesById).flatMap(e =>
          (e.type === "output" && e.data.sourceNodeId === key && e.data.taskId !== runId) ||
          (e.type === "gen" && e.data.breakdownResult?.sourceNodeId === key && e.data.breakdownResult.runId !== runId)
            ? [e.data.y + (e.data.measured?.height ?? 350) + 100] : []);
        updateRun(key, runId, { outputOrigin: { x: current().n.x + 520, y: Math.max(current().n.y + 24, ...previousBottom) } });
        run = current().run;
      }
      let groupY = run.outputOrigin!.y;
      for (const dimension of run.dimensions) {
        const count = specs.filter(s => s.dimension === dimension).length;
        origins.set(dimension, groupY);
        groupY += Math.ceil(count / columns) * cellHeight + 100;
      }
      for (const [index, spec] of specs.entries()) {
        const { n } = current();
        const outputKey = `breakdown-${runId}-${index}`, groupId = `breakdown-group-${runId}-${spec.dimension}`;
        const position = counts.get(spec.dimension) ?? 0;
        counts.set(spec.dimension, position + 1);
        if (store.getState().nodesById[outputKey]) continue;
        let finalPath: string | null = null;
        if (spec.type === "image") {
          prepared ??= await prepareCanvasMediaSource(run.source);
          current();
          const frame = await captureFrame(prepared.src, "current", spec.frame ?? 0, signal);
          current();
          finalPath = (await saveVideoEditFrame(frame.toDataURL("image/png"))).path;
        } else if (spec.type === "video" || spec.type === "audio") {
          let jobId = current().run.mediaJobs[outputKey];
          if (!jobId) {
            const job = await videoPreparationClient.start({ source: run.source, sourceIdentity: run.probe.sourceIdentity,
              name: spec.name, operation: spec.type === "video" ? "clip_video" : "extract_audio",
              startSeconds: spec.start ?? 0, endSeconds: spec.end ?? run.probe.durationSeconds, format: "wav" });
            try { current(); } catch (error) { void videoPreparationClient.cancel(job.jobId); throw error; }
            jobId = job.jobId;
            updateRun(key, runId, { mediaJobs: { ...current().run.mediaJobs, [outputKey]: jobId } });
          }
          while (true) {
            const job = await videoPreparationClient.get(jobId);
            current();
            if (job.status === "completed" && job.output) { finalPath = job.output.path; break; }
            if (["failed", "cancelled", "paused"].includes(job.status)) throw new Error(job.error || "媒体截取已停止，请重新开始。");
            await wait(signal, 500);
          }
        }
        current();
        const data: OutputNodeData = { key: outputKey, resultKey: `${runId}#${index}`, sourceNodeId: key, taskId: runId,
          standalone: true, mediaType: spec.type, origin: "shot_breakdown",
          finalPath, name: spec.name, ...(spec.text ? { textContent: spec.text } : {}),
          ...(spec.type === "image" || spec.type === "video" ? { aspectRatio: run.probe.width / run.probe.height } : {}),
          parentId: groupId, x: run.outputOrigin!.x + (position % columns) * cellWidth,
          y: (origins.get(spec.dimension) ?? n.y) + Math.floor(position / columns) * cellHeight };
        const entry: CanvasNodeEntry = spec.type === "text" ? { type: "gen", data: {
          key: outputKey, kind: "prompt", name: spec.name, x: data.x, y: data.y, parentId: groupId,
          breakdownResult: { sourceNodeId: key, runId },
          config: { ...createPromptNodeConfig(run.model, true), generatedPrompt: spec.text ?? "", textResource: true },
        } } : { type: "output", data };
        commands.insertSubgraph([entry], spec.type === "text" ? [] : [{ id: key + "->" + outputKey, fromKey: key, toKey: outputKey }], {
          groups: { [groupId]: { id: groupId, name: BREAKDOWN_DIMENSIONS.find(d => d.key === spec.dimension)!.title,
            purpose: "breakdown" } },
        });
        updateRun(key, runId, { progress: Math.round((index + 1) / specs.length * 100) });
      }
      current();
      updateRun(key, runId, { stage: "completed", progress: 100 });
    } catch (failure) {
      if (!signal.aborted && alive.current && node(key)?.run?.id === runId && breakdownActive(node(key)?.run)) {
        updateRun(key, runId, { stage: "failed", error: backendErrorMessage(failure) });
      }
    } finally {
      await prepared?.release();
      if (inflight.current.get(runId) === controller) inflight.current.delete(runId);
    }
  }, [commands, node, store, updateRun]);

  const start = useCallback(async (key: string) => {
    if (starting.current.has(key) || breakdownActive(node(key)?.run)) return;
    starting.current.add(key);
    let runId: string | undefined;
    try {
      const n = node(key), source = breakdownSource(store, key);
      if (!n || !source) throw new Error("上游视频未就绪，请上传视频或从画布选择。");
      if (!n.dimensions.length) return;
      const { options, defaultModel } = services.current;
      const preferred = n.modelSelection ?? defaultModel;
      const model = options.find(m => m.providerId === preferred.providerId && m.modelDefinitionId === preferred.modelDefinitionId) ?? options[0];
      if (!model) throw new Error("请在全局设置中启用可理解视频和音频的 Gemini 文本模型，再开始拉片。");
      const probe = await videoPreparationClient.probe(source.target);
      const checked = await prepareCanvasMediaSource(source.target);
      try { if ((await stat(checked.path)).size > 50 * 1024 * 1024) throw new Error("视频大小不能超过 50MB，请先截取或压缩视频。"); }
      finally { await checked.release(); }
      const currentSource = breakdownSource(store, key);
      const live = node(key);
      if (!alive.current || !live || JSON.stringify(live.dimensions) !== JSON.stringify(n.dimensions) ||
        JSON.stringify(live.modelSelection) !== JSON.stringify(n.modelSelection) || !currentSource || !sameMediaReferenceTarget(source.target, currentSource.target))
        throw new Error("来源或拆解设置已变化，请重新开始。");
      // Failed local extraction resumes from the saved plan; it does not buy another model call.
      const reusable = n.run?.plan && n.run.sourceKey === source.sourceKey && sameMediaReferenceTarget(n.run.source, source.target) &&
        JSON.stringify(n.run.dimensions) === JSON.stringify(n.dimensions) && n.run.stage === "failed";
      if (reusable && n.run) {
        runId = n.run.id;
        updateRun(key, runId, { stage: "rendering", error: "" });
        void drive(key, runId);
        return;
      }
      runId = crypto.randomUUID();
      const run: BreakdownRun = { id: runId, taskId: null, stage: "submitting", sourceKey: source.sourceKey,
        source: source.target, sourceName: source.name, probe, model, dimensions: n.dimensions, mediaJobs: {} };
      commands.patchNode("shotBreakdown", key, node => ({ ...node, run }));
      const taskId = await textGenerationClient.start({ canvasId: services.current.canvasId, sourceNodeId: key,
        providerConnectionId: model.providerId, modelDefinitionId: model.modelDefinitionId,
        userPrompt: breakdownPrompt(run.dimensions, probe), referenceInputs: [{ target: run.source, displayName: run.sourceName }] });
      if (!alive.current || node(key)?.run?.id !== runId || !breakdownActive(node(key)?.run)) {
        updateRun(key, runId, { taskId });
        void generationClient.cancel(taskId);
        return;
      }
      updateRun(key, runId, { taskId, stage: "analyzing" });
      void drive(key, runId);
    } catch (failure) {
      const error = backendErrorMessage(failure);
      if (runId) updateRun(key, runId, { stage: "failed", error });
      else toast.error(error);
    } finally { starting.current.delete(key); }
  }, [commands, drive, node, store, updateRun]);

  const attach = useCallback((key: string, sourceKey: string) => {
    if (!node(key) || breakdownActive(node(key)?.run)) return;
    const all = Object.values(store.getState().nodesById), source = store.getState().nodesById[sourceKey];
    const ready = source?.type === "asset" && source.data.kind === "video" && Boolean(source.data.assetId) ||
      source?.type === "output" && source.data.mediaType === "video" && Boolean(source.data.finalPath) ||
      source?.type === "gen" && source.data.kind === "video" && all.some(e => e.type === "output" &&
        e.data.sourceNodeId === sourceKey && e.data.mediaType === "video" && Boolean(e.data.finalPath));
    if (!ready) throw new Error("上游视频未就绪，请选择已经完成的视频素材。");
    const sources = canvasReadModelOfState(store.getState()).resolveInputs(key).media;
    if (sources.length === 1 && sources[0]?.sourceKey === sourceKey) return;
    const result = commands.connect(sourceKey, key);
    if (result.status === "rejected") throw new Error("请选择画布上已就绪的视频素材。");
    for (const edge of store.getState().assetEdges) if (edge.toKey === key && edge.fromKey !== sourceKey) commands.disconnect(edge.id);
  }, [commands, node, store]);
  const pick = useCallback((key: string) => {
    const hasVideo = Object.values(store.getState().nodesById).some(e =>
      e.type === "asset" && e.data.kind === "video" && Boolean(e.data.assetId) ||
      e.type === "output" && e.data.mediaType === "video" && Boolean(e.data.finalPath));
    if (!hasVideo) { toast.error("画布上暂无可用视频"); return; }
    setPicking(key);
  }, [store]);

  const upload = useCallback(async (key: string) => {
    try {
      const owner = node(key);
      if (!owner || breakdownActive(owner.run)) return;
      const localPath = await open({ title: "上传视频", multiple: false, directory: false,
        filters: [{ name: "视频", extensions: ["mp4", "mov", "webm", "mkv", "m4v", "avi"] }] });
      if (!localPath || Array.isArray(localPath) || node(key) !== owner) return;
      if ((await stat(localPath)).size > 50 * 1024 * 1024) throw new Error("视频大小不能超过 50MB。");
      const asset = await localBase64AssetClient.importAsset({ localPath });
      if (!alive.current || node(key) !== owner) return;
      if (asset.mediaType !== "video") throw new Error("请选择有效的视频文件。");
      const sourceKey = assetNodeKey();
      const entry: CanvasNodeEntry = { type: "asset", data: { key: sourceKey, assetId: asset.id, providerConnectionId: "", source: "local",
        kind: "video", name: asset.name, previewUrl: asset.previewUrl, videoUrl: asset.previewUrl, x: owner.x - 550, y: owner.y } };
      commands.insertSubgraph([entry], []);
      attach(key, sourceKey);
    } catch (failure) { toast.error(backendErrorMessage(failure)); }
  }, [attach, commands, node]);

  useEffect(() => {
    alive.current = true;
    return () => { alive.current = false; for (const controller of inflight.current.values()) controller.abort(); inflight.current.clear(); };
  }, [canvasId]);
  useEffect(() => {
    for (const entry of Object.values(store.getState().nodesById)) if (entry.type === "shotBreakdown" &&
      (entry.data.run?.stage === "analyzing" || entry.data.run?.stage === "rendering")) void drive(entry.data.key, entry.data.run.id);
  }, [runs, drive, store]);
  useEffect(() => {
    if (!picking) return;
    const select = (event: MouseEvent) => {
      const el = event.target instanceof Element ? event.target : null;
      if (el?.closest(".canvas-shot-pick-banner")) return;
      const sourceKey = el?.closest<HTMLElement>(".react-flow__node[data-id]")?.dataset["id"];
      if (!sourceKey || sourceKey === picking) return;
      const entry = store.getState().nodesById[sourceKey];
      const video = entry?.type === "asset" && entry.data.kind === "video" || entry?.type === "output" && entry.data.mediaType === "video" || entry?.type === "gen" && entry.data.kind === "video";
      if (!video) return;
      event.preventDefault(); event.stopPropagation();
      try { attach(picking, sourceKey); commands.selectNode(picking); setPicking(null); }
      catch (failure) { toast.error(backendErrorMessage(failure)); }
    };
    document.addEventListener("click", select, true);
    return () => document.removeEventListener("click", select, true);
  }, [attach, commands, picking, store]);
  useEscapeHandler({ canHandle: () => Boolean(picking), handle: () => setPicking(null) }, Boolean(picking));
  return useMemo(() => ({ start, cancel, upload, pick, options, picking, setPicking, onSettings }), [start, cancel, upload, pick, options, picking, onSettings]);
}
