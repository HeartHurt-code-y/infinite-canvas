import { open, save } from "@tauri-apps/plugin-dialog";
import { copyFile } from "@tauri-apps/plugin-fs";
import { useEffect, useLayoutEffect, useMemo, useRef, useState, type CSSProperties, type ReactNode } from "react";
import { useModalFocusTrap } from "../../components/useModalFocusTrap";
import { CanvasSelect } from "../../components/CanvasSelect";
import { ErrorAlert } from "../../components/ErrorAlert";
import { useEscapeHandler } from "../../components/escapeArbiter";
import { backendErrorMessage, generationClient, toMediaSrc, type MediaReferenceTarget, type ProviderCatalogEntry } from "../../lib/backend";
import { prepareCanvasMediaSource } from "../../lib/videoLocalEdit";
import { videoPreparationClient } from "../../lib/videoPreparation";
import { isSeedance25VideoModel } from "../../lib/modelCapabilities";
import { toast } from "../../lib/toast";
import { useCanvasCommands, useCanvasStore } from "../canvas/canvasStore";
import { atlasLayerProviders } from "./CanvasLayerSeparation";
import { CanvasOpeningLayerEditor } from "./CanvasOpeningLayerEditor";
import { CanvasOpeningTemplates, OPENING_DEFAULT_STYLE, readOpeningPresets } from "./CanvasOpeningTemplates";
import { CanvasOpeningAdjustments, DEFAULT_OPENING_ADJUSTMENTS, paintOpeningAdjustments, type OpeningAdjustments } from "./CanvasOpeningAdjustments";
import { CanvasTextImagePicker } from "./CanvasTextResource";
import type { ListFeatureAssets } from "./CanvasFeatureAssetPicker";
import type { CanvasFeatureTarget } from "./canvasFeatureCatalog";
import { findCanvasLocalEditSource, planCanvasDerivedImage, type CanvasLocalEditSource } from "./canvasDerivedImage";
import { captureFrame, captureOpeningFilmstrip } from "./canvasVideoFrames";
import { LibTVMediaIcon } from "./LibTVMediaIcon";
import { copyOpeningFrame, paintOpeningLayers, waitForOpeningLayers, type OpeningLayer } from "./openingLayers";
import { openingGenerationCommand, openingModels, openingSelectionValue, readOpeningCanvas, saveOpeningCanvas,
  type OpeningProject, type OpeningVersion } from "./openingProject";
import { useOpeningProject } from "./useOpeningProject";
import { assetNodeReferenceTarget, type NodeModelSelection } from "./workspaceModel";
import "./CanvasOpeningTools.css";

export type StartOpeningLayerSplit = (imagePath: string, providerId: string, clientTaskId: string) => Promise<string>;
const clamp = (value: number, max = 1) => Math.max(0, Math.min(value, Math.max(0, max)));
type Tool = "select" | "layers" | "split" | "adjust";
interface EditState { readonly layers: readonly OpeningLayer[]; readonly adjustments: OpeningAdjustments }

function OpeningModal({ label, alert = false, onClose, children }: {
  readonly label: string; readonly alert?: boolean; readonly onClose: () => void; readonly children: ReactNode;
}) {
  const trap = useModalFocusTrap({ active: true, onEscape: onClose });
  return <div className={`canvas-opening-submodal${alert ? " canvas-opening-submodal--confirm" : ""}`}>
    <section ref={trap.ref} {...trap.containerProps} role={alert ? "alertdialog" : "dialog"} aria-modal="true" aria-label={label}>{children}</section>
  </div>;
}

function OpeningBlendTimeline({ thumbnails, duration, value, originSec, onChange }: {
  readonly thumbnails: readonly string[]; readonly duration: number; readonly value: number;
  readonly originSec: number; readonly onChange: (value: number) => void;
}) {
  const bar = useRef<HTMLDivElement>(null);
  const [thumbWidth, setThumbWidth] = useState(0);
  useLayoutEffect(() => {
    const element = bar.current; if (!element) return;
    const measure = () => setThumbWidth(element.getBoundingClientRect().width * 5 / Math.max(5, duration));
    measure(); const observer = new ResizeObserver(measure); observer.observe(element);
    return () => observer.disconnect();
  }, [duration]);
  return <div ref={bar} className="canvas-opening-blend-timeline" style={{ "--opening-blend-thumb": thumbWidth + "px" } as CSSProperties}>
    <div className="canvas-opening-blend-timeline__frames" aria-hidden="true">{thumbnails.map((src, i) => <img key={i} src={src} alt="" />)}</div>
    <span className="canvas-opening-blend-timeline__point" style={{ left: originSec / duration * 100 + "%" }} aria-hidden="true">◆</span>
    <input type="range" aria-label="融合片段起点" aria-valuetext={`${value.toFixed(2)}秒至${(value + 5).toFixed(2)}秒，保留视频截帧点`}
      min={0} max={Math.max(0, duration - 5)} step={.01} value={value} disabled={duration < 5.5}
      onChange={e => onChange(Math.max(Math.max(0, originSec - 5), Math.min(e.target.valueAsNumber, originSec, duration - 5)))} />
  </div>;
}

export function CanvasVideoOpeningEditor({ src, source, nodeKey, canvasId, providers, imageSelection, videoSelection,
  listAssets, hasCloud, referenceTargets, onSplit, onClose }: {
  readonly src: string; readonly source: CanvasLocalEditSource; readonly nodeKey: string; readonly canvasId: string;
  readonly providers: readonly ProviderCatalogEntry[]; readonly imageSelection: NodeModelSelection; readonly videoSelection: NodeModelSelection;
  readonly listAssets: ListFeatureAssets; readonly hasCloud: boolean;
  readonly referenceTargets: readonly (CanvasFeatureTarget & { readonly target: MediaReferenceTarget })[];
  readonly onSplit: StartOpeningLayerSplit; readonly onClose: () => void;
}) {
  const store = useCanvasStore(), commands = useCanvasCommands();
  const sourceIdentity = JSON.stringify("target" in source ? source.target : [source.key, source.taskId, source.resultKey, source.finalPath]);
  const { project, commit, error: projectError, start, refresh, hasPending } = useOpeningProject(canvasId, nodeKey, sourceIdentity, imageSelection, videoSelection);
  const [error, setError] = useState<unknown>(null);
  const [working, setWorking] = useState(false);
  const [editingPreset, setEditingPreset] = useState(false);
  const busy = useRef<AbortController | null>(null);
  const [recapturing, setRecapturing] = useState(false);
  const [picker, setPicker] = useState(false);
  const [replaceMenu, setReplaceMenu] = useState(false);
  const [blendPicker, setBlendPicker] = useState(false);
  const [blendDraft, setBlendDraft] = useState(0);
  const [deletingVersion, setDeletingVersion] = useState<OpeningVersion | null>(null);
  const [exitConfirm, setExitConfirm] = useState(false);
  const [tool, setTool] = useState<Tool>("select");
  const [base, setBase] = useState<HTMLCanvasElement | null>(null);
  const [motionPreviewRatio, setMotionPreviewRatio] = useState<{ id: string; ratio: number } | null>(null);
  const [edit, setEdit] = useState<EditState>({ layers: [], adjustments: DEFAULT_OPENING_ADJUSTMENTS });
  const [past, setPast] = useState<readonly EditState[]>([]), [future, setFuture] = useState<readonly EditState[]>([]);
  const [selectedLayer, setSelectedLayer] = useState<string | null>(null);
  const [dirty, setDirty] = useState(false);
  const [videoReady, setVideoReady] = useState(false);
  const [duration, setDuration] = useState(0), [ratio, setRatio] = useState(16 / 9), [time, setTime] = useState(0);
  const [thumbnails, setThumbnails] = useState<readonly string[]>([]);
  const video = useRef<HTMLVideoElement>(null), preview = useRef<HTMLCanvasElement>(null);
  const versionStrip = useRef<HTMLDivElement>(null), replaceControl = useRef<HTMLDivElement>(null);
  const drag = useRef<{ id: number; x: number; y: number; layer: OpeningLayer; snapshot: EditState; recorded: boolean } | null>(null);
  const layerProviders = atlasLayerProviders(providers);
  const [layerProviderId, setLayerProviderId] = useState("");
  const layerProvider = layerProviders.find(p => p.provider.id === layerProviderId) ?? layerProviders[0];
  const tab = project?.tab ?? "design";
  const versions = project?.versions ?? [];
  const selected = versions.find(v => v.id === project?.selectedVersionId);
  const design = project?.designVersionId === null ? undefined :
    project?.versions.find(v => v.id === project.designVersionId && v.status === "ready" && v.tab === "design") ??
    (project?.designVersionId === undefined ? project?.versions.filter(v => v.tab === "design" && v.status === "ready").at(-1) : undefined);
  const frame = project?.framePath ? { path: project.framePath, originSec: project.originSec } : null;
  const motionReference = project?.motionReference ?? (design?.path ? { path: design.path, originSec: design.originSec } : frame);
  const imagePath = selected?.tab === "design" && selected.status === "ready" ? selected.path
    : selected?.reference?.path ?? (tab === "motion" ? motionReference : frame)?.path;
  const originSec = motionReference?.originSec ?? null;
  const canBlend = duration >= 5 && originSec != null;
  const blend = !!project?.blend && canBlend;
  const blendStart = originSec == null ? 0 : Math.max(0, originSec - 5, Math.min(project?.blendStart ?? 0, originSec, duration - 5));
  const modelChoices = useMemo(() => openingModels(providers, tab, blend), [providers, tab, blend]);
  const selection = tab === "design" ? project?.imageSelection : project?.videoSelection;
  const model = modelChoices.find(m => selection && m.value === openingSelectionValue(selection)) ?? modelChoices[0];
  const selectedPending = selected?.status === "pending" || selected?.status === "unknown";
  const pendingInTab = versions.some(v => v.tab === tab && v.status === "pending");
  const uncertainInTab = versions.some(v => v.tab === tab && v.status === "unknown");
  const motionResult = selected?.tab === "motion" && selected.status === "ready" && !!selected.path;
  const canUseResult = selected?.status === "ready" && !!selected.path;
  const keyframe = !project?.framePath || recapturing;
  const update = (change: Partial<OpeningProject>) => { void commit(change).catch(failure => setError(backendErrorMessage(failure))); };

  useEffect(() => () => busy.current?.abort(), []);
  useEffect(() => {
    const strip = versionStrip.current;
    if (strip) strip.scrollLeft = strip.scrollWidth;
  }, [versions.length, keyframe]);
  useEffect(() => {
    if (!replaceMenu) return;
    const closeOutside = (event: PointerEvent) => {
      if (event.target instanceof Node && !replaceControl.current?.contains(event.target)) setReplaceMenu(false);
    };
    document.addEventListener("pointerdown", closeOutside, true);
    return () => document.removeEventListener("pointerdown", closeOutside, true);
  }, [replaceMenu]);
  useEffect(() => {
    const controller = new AbortController();
    void captureOpeningFilmstrip(src, controller.signal).then(images => { if (!controller.signal.aborted) setThumbnails(images); }, () => {});
    void videoPreparationClient.probe({ kind: "local_file", path: source.finalPath!, mediaType: "video" }).then(probe => {
      if (!controller.signal.aborted) { setDuration(probe.durationSeconds); if (probe.width && probe.height) setRatio(probe.width / probe.height); }
    }).catch(failure => { if (!controller.signal.aborted) setError(backendErrorMessage(failure)); });
    return () => controller.abort();
  }, [src, source.finalPath]);
  useEffect(() => {
    setBase(null);
    if (!imagePath) return;
    let disposed = false;
    void readOpeningCanvas(imagePath).then(canvas => {
      if (!disposed) { setBase(canvas); setEdit({ layers: [], adjustments: DEFAULT_OPENING_ADJUSTMENTS }); setPast([]); setFuture([]); setDirty(false); }
    }).catch(failure => { if (!disposed) setError(backendErrorMessage(failure)); });
    return () => { disposed = true; };
  }, [imagePath]);
  useLayoutEffect(() => {
    if (!base || !preview.current) return;
    const adjusted = document.createElement("canvas");
    paintOpeningAdjustments(adjusted, base, edit.adjustments);
    paintOpeningLayers(preview.current, adjusted, edit.layers);
  }, [base, edit, keyframe, selected?.id, selected?.status]);
  function changeEdit(next: EditState) { setPast(v => [...v, edit].slice(-40)); setFuture([]); setEdit(next); setDirty(true); }
  function undo() { const value = past.at(-1); if (value) { setPast(past.slice(0, -1)); setFuture([edit, ...future]); setEdit(value); setDirty(true); } }
  function redo() { const value = future[0]; if (value) { setPast([...past, edit]); setFuture(future.slice(1)); setEdit(value); setDirty(true); } }
  useEffect(() => {
    const handler = (event: KeyboardEvent) => {
      if (!dirty || event.defaultPrevented || event.isComposing || !(event.ctrlKey || event.metaKey) ||
        (event.target instanceof Element && event.target.closest("input,textarea,[contenteditable=true]"))) return;
      if (event.key.toLowerCase() === "z") { event.preventDefault(); event.stopPropagation(); if (event.shiftKey) redo(); else undo(); }
    };
    window.addEventListener("keydown", handler);
    return () => window.removeEventListener("keydown", handler);
  }, [dirty, past, future, edit]);
  function requestClose() { if (dirty) setExitConfirm(true); else onClose(); }
  useEscapeHandler({ canHandle: () => true, handle: () => {
    if (exitConfirm) setExitConfirm(false);
    else if (deletingVersion) setDeletingVersion(null);
    else if (picker) setPicker(false);
    else if (replaceMenu) setReplaceMenu(false);
    else if (blendPicker) setBlendPicker(false);
    else if (recapturing && project?.framePath) setRecapturing(false);
    else requestClose();
  } }, true);
  async function run(action: (signal: AbortSignal) => Promise<void>) {
    if (busy.current) return;
    const controller = new AbortController(); busy.current = controller; setWorking(true); setError(null);
    try { await action(controller.signal); }
    catch (failure) { if (!controller.signal.aborted) setError(backendErrorMessage(failure)); }
    finally { busy.current = null; if (!controller.signal.aborted) setWorking(false); }
  }
  async function addVersion(path: string, name: string, originSec: number | null) {
    const version: OpeningVersion = { id: crypto.randomUUID(), tab: "design", title: project?.title ?? "", name,
      createdAt: Date.now(), status: "ready", path, originSec };
    await commit(p => ({ ...p, versions: [...p.versions, version], selectedVersionId: version.id, designVersionId: version.id,
      motionReference: { path, originSec } }));
    return version;
  }
  async function chooseImage(target: MediaReferenceTarget) {
    await run(async signal => {
      const local = await prepareCanvasMediaSource(target);
      try {
        const canvas = await readOpeningCanvas(local.path); signal.throwIfAborted();
        const path = await saveOpeningCanvas(canvas); signal.throwIfAborted();
        if (tab === "motion") {
          await addVersion(path, "替换图片", null);
          await commit({ blend: false });
        } else {
          await commit({ framePath: path, originSec: null, selectedVersionId: null, designVersionId: null, motionReference: null, blend: false });
        }
        setPicker(false); setReplaceMenu(false); setTool("select");
      } finally { await local.release(); }
    });
  }
  async function generate() {
    if (!project || !model || pendingInTab) return;
    await run(async signal => {
      if (!findCanvasLocalEditSource(store, nodeKey, source)) throw new Error("来源已变化，请重新打开片头工具。");
      const reference = tab === "design" ? frame : motionReference;
      if (!reference) throw new Error("请选择一张参考图片。");
      let clipPath: string | undefined;
      let clipStart = 0;
      if (tab === "motion" && blend) {
        const target: MediaReferenceTarget = { kind: "local_file", path: source.finalPath!, mediaType: "video" };
        const probe = await videoPreparationClient.probe(target); signal.throwIfAborted();
        let resize: { width: number; height: number } | undefined;
        if (isSeedance25VideoModel(model.model.remoteModelId)) {
          const shortest = Math.min(probe.width, probe.height), longest = Math.max(probe.width, probe.height);
          const aspect = probe.width / probe.height, pixels = probe.width * probe.height;
          if (!shortest || aspect < .4 || aspect > 2.5) throw new Error("原片宽高比须在 0.4–2.5 之间，请先裁切画面。");
          // Leave a small rounding margin inside the provider's 407696–8295044 pixel range.
          const scale = Math.max(300 / shortest, Math.sqrt(410_000 / pixels), Math.min(1, 6000 / longest, Math.sqrt(8_280_000 / pixels)));
          let width = Math.round(probe.width * scale / 2) * 2, height = Math.round(probe.height * scale / 2) * 2;
          if (width / height > 2.5) width = Math.floor(height * 2.5 / 2) * 2;
          if (width / height < .4) height = Math.floor(width / .4 / 2) * 2;
          if (Math.min(width, height) < 300 || Math.max(width, height) > 6000 || width * height < 407_696 || width * height > 8_295_044) {
            throw new Error("无法适配模型参考视频尺寸，请先裁切画面。");
          }
          if (width !== probe.width || height !== probe.height) resize = { width, height };
        }
        const from = clamp(blendStart, probe.durationSeconds - 5);
        clipStart = from;
        let job = await videoPreparationClient.start({ source: target, name: "片名动效 · 融入原片", operation: "clip_video",
          startSeconds: from, endSeconds: from + 5, sourceIdentity: probe.sourceIdentity, format: "original", ...(resize ? { resize } : {}) });
        const deadline = Date.now() + 120_000;
        while (job.status !== "completed") {
          signal.throwIfAborted();
          if (["failed", "cancelled", "paused"].includes(job.status)) throw new Error(job.error ?? "视频片段截取失败。");
          if (Date.now() > deadline) throw new Error("视频片段仍在处理中，可在视频准备任务中查看。");
          await new Promise(resolve => setTimeout(resolve, 700)); job = await videoPreparationClient.get(job.jobId);
        }
        if (!job.output) throw new Error("视频片段没有保存到本地。");
        clipPath = job.output.path;
      }
      signal.throwIfAborted();
      const preset = readOpeningPresets(tab).find(p => p.id === (tab === "design" ? project.designPreset : project.motionPreset)) ?? readOpeningPresets(tab)[0]!;
      const input = await readOpeningCanvas(reference.path); signal.throwIfAborted();
      const command = openingGenerationCommand({ canvasId, nodeKey, title: project.title.trim(), tab, preset, imagePath: reference.path, model,
        ...(clipPath ? { clipPath, originOffset: (reference.originSec ?? 0) - clipStart } : {}), ratio: input.width / input.height });
      await start(command, tab, project.title.trim(), reference, preset.id);
    });
  }
  function applyEdits() {
    void run(async signal => {
      if (!preview.current) return;
      await document.fonts.ready; signal.throwIfAborted();
      const path = await saveOpeningCanvas(copyOpeningFrame(preview.current)); signal.throwIfAborted();
      await addVersion(path, tool === "adjust" ? "调色" : "图层编辑", selected ? selected.originSec : project?.originSec ?? null);
      if (edit.layers.some(layer => layer.kind === "image")) await commit({ splitTaskId: null, splitBasePath: null, splitVersionId: null });
      setDirty(false); setTool("select"); toast.success("已保存为新版本");
    });
  }
  async function splitLayers(existing = false) {
    if ((!existing && !layerProvider) || !project || !preview.current) return;
    await run(async signal => {
      const path = existing ? project.splitBasePath : await saveOpeningCanvas(copyOpeningFrame(preview.current!));
      if (!path) throw new Error("缺少待分离的图片。");
      const taskId = existing ? project.splitTaskId : crypto.randomUUID();
      if (!taskId) return;
      if (!existing && layerProvider) { await commit({ splitTaskId: taskId, splitBasePath: path, splitVersionId: selected?.id ?? null }); await onSplit(path, layerProvider.provider.id, taskId); }
      const original = await readOpeningCanvas(path);
      const layers = await waitForOpeningLayers(taskId, original, signal); signal.throwIfAborted();
      const blank = document.createElement("canvas"); blank.width = original.width; blank.height = original.height;
      setBase(blank); setEdit({ layers, adjustments: DEFAULT_OPENING_ADJUSTMENTS }); setSelectedLayer(layers.at(-1)?.id ?? null);
      setTool("layers"); setDirty(true);
    });
  }
  async function sendToCanvas(signal: AbortSignal) {
    if (!selected?.path || selected.status !== "ready") return;
    const existing = Object.values(store.getState().nodesById).find(e => e.type === "output" &&
      (e.data.key === "opening-" + selected.id || selected.taskId && e.data.taskId === selected.taskId && e.data.resultKey === selected.taskId + "#" + selected.resultIndex));
    if (existing) { toast.success("已发送到画布"); return; }
    const mediaType = selected.tab === "motion" ? "video" : "image";
    const { width, height } = mediaType === "video"
      ? await videoPreparationClient.probe({ kind: "local_file", path: selected.path, mediaType })
      : await readOpeningCanvas(selected.path);
    signal.throwIfAborted();
    const aspectRatio = width && height ? width / height : ratio;
    const placement = planCanvasDerivedImage(store, nodeKey, source, aspectRatio);
    const key = "opening-" + selected.id;
    if (commands.insertSubgraph([{ type: "output", data: { key, sourceNodeId: nodeKey, taskId: selected.taskId ?? selected.id,
      resultKey: selected.taskId ? selected.taskId + "#" + selected.resultIndex : null,
      origin: selected.taskId ? "generation" : "video_edit", standalone: true,
      mediaType, finalPath: selected.path,
      name: "创意片头", aspectRatio, x: placement.x, y: placement.y } }],
      [{ id: nodeKey + "->" + key, fromKey: nodeKey, toKey: key }]) !== "applied") {
      setError("产物已保存在生成历史，未能发送到当前画布。"); return;
    }
    toast.success("已发送到画布");
  }
  const replaceLayer = (layer: OpeningLayer) => changeEdit({ ...edit, layers: edit.layers.map(l => l.id === layer.id ? layer : l) });
  const closeTools = () => { setTool("select"); setEdit({ layers: [], adjustments: DEFAULT_OPENING_ADJUSTMENTS }); setDirty(false);
    if (imagePath) void readOpeningCanvas(imagePath).then(setBase).catch(e => setError(backendErrorMessage(e))); };
  const changeTab = (value: "design" | "motion") => {
    const reference = selected?.tab === "design" && selected.status === "ready" && selected.path
      ? { path: selected.path, originSec: selected.originSec } : undefined;
    setError(null);
    update({ tab: value, ...(value === "motion" && reference ? { motionReference: reference } : {}) });
  };
  const commitSelection = (version: OpeningVersion) => {
    const reference = version.tab === "design" && version.status === "ready" && version.path
      ? { path: version.path, originSec: version.originSec } : version.reference;
    update({ selectedVersionId: version.id, tab: version.tab,
      ...(reference ? { motionReference: reference } : {}),
      ...(version.tab === "design" && version.status === "ready" ? { designVersionId: version.id } : {}),
      ...(version.presetId ? version.tab === "design" ? { designPreset: version.presetId } : { motionPreset: version.presetId } : {}) });
  };
  function removeVersion(version: OpeningVersion) {
    void run(async () => {
      await commit(p => {
        const versions = p.versions.filter(v => v.id !== version.id);
        const next = p.selectedVersionId === version.id ? versions.at(-1) : undefined;
        return { ...p, versions,
          selectedVersionId: p.selectedVersionId === version.id ? next?.id ?? null : p.selectedVersionId,
          tab: next?.tab ?? p.tab,
          ...(p.designVersionId === version.id ? { designVersionId: null } : {}),
          ...(version.path && p.motionReference?.path === version.path ? { motionReference: null, blend: false } : {}) };
      });
      setDeletingVersion(null);
    });
  }
  const frameStyle = { aspectRatio: ratio, width: `min(100%, ${recapturing ? 701 : 558}px, ${ratio * (recapturing ? 47 : 40)}dvh)` };
  const filmstrip = <div className="canvas-feature-opening__strip"><div className="canvas-feature-opening__thumbs" aria-hidden="true">
    {thumbnails.map((image, i) => <span key={i}><img src={image} alt="" /></span>)}
  </div><input type="range" aria-label="拖动定位到选择的帧" aria-valuetext={time.toFixed(2) + " 秒"}
    min={0} max={Math.max(0, duration - .05)} step={.001} value={time}
    disabled={!videoReady || working} onChange={event => { setTime(event.target.valueAsNumber); if (video.current) video.current.currentTime = event.target.valueAsNumber; }} /></div>;
  return <div className="canvas-feature-opening" data-phase={keyframe ? "keyframe" : "editor"} data-recapture={recapturing || undefined}>
    <button type="button" className="canvas-opening-close" aria-label={recapturing ? "返回" : "关闭创意片头"} disabled={recapturing && working}
      onClick={recapturing ? () => setRecapturing(false) : requestClose}><LibTVMediaIcon name={recapturing ? "icon-chevron-left" : "close-n"} size={18} /></button>
    {!project ? <p role="status">{projectError ?? "正在读取片头工程…"}</p> : keyframe ? <>
      <div className="canvas-feature-opening__intro"><h3>{recapturing ? "请截取一帧进行片名设计" : "从这一刻，开始你的片头"}</h3>
        <p>{recapturing ? "从视频中截取静态帧，添加文字和动效" : "从视频中选择你喜欢的一帧，再为你的作品取个名字"}</p></div>
      <div className="canvas-feature-opening__keyframe-body">
        <div className="canvas-feature-opening__frame" style={frameStyle}>
          <video ref={video} src={src} muted playsInline preload="auto" onLoadedData={event => {
            const v = event.currentTarget; setVideoReady(true); setRatio(v.videoWidth / v.videoHeight); setDuration(v.duration);
            v.currentTime = Math.min(time, Math.max(0, v.duration - .05));
          }} onError={() => { setVideoReady(false); setError("视频无法读取，请检查原始素材。"); }} />
          {!recapturing ? filmstrip : null}
        </div>
        {recapturing ? <div className="canvas-opening-recapture-strip" style={{ width: frameStyle.width }}>{filmstrip}</div> : null}
        {!recapturing ? <div className="canvas-feature-opening__title-input"><input aria-label="片名" placeholder="写下你的片名" value={project.title}
          maxLength={60} disabled={working} onChange={e => update({ title: e.target.value })} /></div> : null}
      </div>
      <button type="button" className="canvas-feature-opening__primary" disabled={!videoReady || (!recapturing && !project.title.trim()) || working}
        onClick={() => { void run(async signal => { const frame = await captureFrame(src, "current", time, signal);
          const path = await saveOpeningCanvas(frame); signal.throwIfAborted();
          await commit({ framePath: path, originSec: time, tab, selectedVersionId: null, designVersionId: null, motionReference: null,
            blendStart: clamp(time - 2.5, duration - 5), blend: false }); setRecapturing(false); setBase(frame); }); }}>
        {working ? "正在截取…" : recapturing ? "选择此帧" : "进入设计"}</button>
    </> : <div className="canvas-feature-opening__editor">
      <aside className="canvas-feature-opening__sidebar">
        {tool === "layers" ? <><CanvasOpeningLayerEditor layers={edit.layers} selectedId={selectedLayer} onSelect={setSelectedLayer}
          onChange={replaceLayer} onRemove={id => { changeEdit({ ...edit, layers: edit.layers.filter(l => l.id !== id) }); setSelectedLayer(null); }}
          onReorder={(id, direction) => { const layers = [...edit.layers]; const i = layers.findIndex(l => l.id === id);
            if (i < 0 || !layers[i + direction]) return; [layers[i], layers[i + direction]] = [layers[i + direction]!, layers[i]!]; changeEdit({ ...edit, layers }); }}
          onClose={closeTools} onMerge={applyEdits} /><div className="canvas-opening-undo"><button type="button" disabled={!past.length} onClick={undo}>撤销</button>
            <button type="button" disabled={!future.length} onClick={redo}>重做</button></div></>
        : tool === "adjust" ? <CanvasOpeningAdjustments value={edit.adjustments} onChange={adjustments => changeEdit({ ...edit, adjustments })}
          onClose={closeTools} onApply={applyEdits} />
        : <><div className="canvas-opening-sidebar__scroll">
          <div ref={replaceControl} className="canvas-feature-opening__reference"><img src={toMediaSrc((tab === "motion" ? motionReference : frame)?.path ?? project.framePath!)} alt="片头画面" />
            <button type="button" aria-expanded={replaceMenu} disabled={working || pendingInTab || tool !== "select"} onClick={() => setReplaceMenu(v => !v)}>替换图片<LibTVMediaIcon name="icon-chevron-down-small" size={16} /></button>
            {replaceMenu ? <div className="canvas-opening-replace-menu">
              <button type="button" onClick={() => { setReplaceMenu(false); setTime(project.originSec ?? 0); setVideoReady(false); setRecapturing(true); }}>重新截帧</button>
              <button type="button" onClick={() => { setReplaceMenu(false); void open({ multiple: false, filters: [{ name: "图片", extensions: ["png", "jpg", "jpeg", "webp", "bmp", "gif", "avif"] }] })
                .then(path => typeof path === "string" ? chooseImage({ kind: "local_file", path, mediaType: "image" }) : undefined)
                .catch(failure => setError(backendErrorMessage(failure))); }}><LibTVMediaIcon name="upload" size={16} />从本地上传</button>
              <button type="button" onClick={() => { setReplaceMenu(false); setPicker(true); }}><LibTVMediaIcon name="library-q4-history" size={16} />历史图库</button></div> : null}
          </div>
          <div className="canvas-feature-opening__tabs" role="tablist" aria-label="片头编辑">
            {(["design", "motion"] as const).map(value => <button type="button" key={value} role="tab" aria-selected={tab === value}
              aria-pressed={tab === value} disabled={working || tool !== "select"} onClick={() => changeTab(value)}>
              <LibTVMediaIcon name={value === "design" ? "text-tag" : "animation"} size={18} />{value === "design" ? "片名设计" : "文字动效"}</button>)}
          </div>
          <p className="canvas-opening-sidebar__hint">{tab === "design" ? "生成前请确认图像无大面积文字，且片名拼写正确" : "生成前请确认图像包含清晰可见的片名，且片名拼写正确"}</p>
          {tab === "design" ? <div className="canvas-feature-edit__title-controls"><h3>片头标题</h3><input aria-label="片头标题" value={project.title} maxLength={60}
            disabled={working || pendingInTab || tool !== "select"} onChange={e => update({ title: e.target.value })} /></div>
            : <div className="canvas-opening-blend-control"><label>融入原片<input type="checkbox" role="switch" aria-label="融入原片"
              checked={blend} disabled={working || pendingInTab || tool !== "select" || !canBlend}
              data-tooltip={duration < 5 ? "原视频不足 5 秒，无法融入原片" : originSec == null ? "当前参考图非视频帧，不可进行融合" : "让片名动画与视频原片段自然融合"}
              onChange={e => update({ blend: e.target.checked })} /></label>
              {blend ? <button type="button" onClick={() => { setBlendDraft(blendStart); setBlendPicker(true); }} disabled={working || pendingInTab}>选择融合片段的位置 · {blendStart.toFixed(1)}s–{(blendStart + 5).toFixed(1)}s</button> : null}
              {duration < 5 ? <small>原视频不足 5 秒，仅支持单帧生成</small> : null}</div>}
          <CanvasOpeningTemplates key={tab} tab={tab} selected={tab === "design" ? project.designPreset : project.motionPreset}
            disabled={working || pendingInTab || tool !== "select"} onEditingChange={setEditingPreset}
            onSelect={preset => update(tab === "design" ? { designPreset: preset.id } : { motionPreset: preset.id })} />
        </div>
        <CanvasSelect ariaLabel={tab === "design" ? "片名设计模型" : "文字动效模型"} value={model?.value ?? ""} disabled={working || pendingInTab || tool !== "select"}
          options={modelChoices.map(m => ({ value: m.value, label: m.label }))} triggerValue={!model ? { label: "请在全局设置配置可用模型" } : undefined}
          onChange={value => { const chosen = modelChoices.find(m => m.value === value); if (chosen) update({ [tab === "design" ? "imageSelection" : "videoSelection"]:
            { providerId: chosen.provider.id, modelDefinitionId: chosen.model.definitionId } }); }} />
        <button type="button" className="canvas-opening-templates__primary" disabled={working || pendingInTab || editingPreset || tool !== "select" || !model || !project.title.trim() || tab === "motion" && !motionReference}
          data-tooltip={uncertainInTab ? "上次提交可能已受理，另建会产生独立的新请求。请先核对生成历史。" : "由所选供应商按实际请求计费"}
          onClick={() => { void generate(); }}><LibTVMediaIcon name={working || pendingInTab ? "icon-loading" : "icon-lightning-filled"} size={17}
            className={working || pendingInTab ? "spin-icon" : ""} />{working ? "正在准备…" : pendingInTab ? tab === "design" ? "片名设计中" : "动效生成中"
              : uncertainInTab ? tab === "design" ? "另建片名设计" : "另建动效" : tab === "design" ? "设计片名" : "生成动效"}</button>
        </>}
      </aside>
      <div className="canvas-feature-opening__stage">
        {!selected && tool === "select" ? <div className="canvas-opening-guide"><img src="/opening-presets/guide.webp" alt="选择关键帧、设计片名、生成动效" />
          <small>HOW IT WORKS</small><h2>一键制作创意片头</h2><p>从左侧选择风格开始，生成片头吧</p></div>
          : <div className="canvas-opening-stage__media" style={{ "--opening-ratio":
            motionResult && motionPreviewRatio?.id === selected?.id ? motionPreviewRatio?.ratio : base ? base.width / base.height : ratio } as CSSProperties}>
            {motionResult && selected?.path ? <video key={selected.id} src={toMediaSrc(selected.path)} controls playsInline aria-label="片名动效预览"
              onLoadedMetadata={event => {
                const media = event.currentTarget;
                if (media.videoWidth && media.videoHeight) setMotionPreviewRatio({ id: selected.id, ratio: media.videoWidth / media.videoHeight });
              }} />
              : <canvas ref={preview} className="canvas-feature-edit__title-preview" aria-label="片名设计预览" />}
            {tool === "layers" ? edit.layers.filter(l => l.visible).map(layer => <button key={layer.id} type="button" className="canvas-opening-stage__layer"
              aria-label={layer.kind === "image" ? layer.name : layer.text || "文字图层"} data-selected={selectedLayer === layer.id || undefined}
              style={layer.kind === "image" ? { left: layer.x * 100 + "%", top: layer.y * 100 + "%", width: layer.width * 100 + "%", height: layer.height * 100 + "%" }
                : { left: layer.x * 100 + "%", top: layer.y * 100 + "%", width: Math.min(90, Math.max(12, layer.size * Math.max(1, layer.text.length) / (base ? base.width / base.height : ratio))) + "%",
                  height: layer.size * 1.5 + "%", transform: `translate(-50%, -50%) rotate(${layer.rotation ?? 0}deg)` }}
              onPointerDown={event => { if (event.button !== 0) return; event.currentTarget.setPointerCapture(event.pointerId);
                event.currentTarget.focus({ preventScroll: true }); setSelectedLayer(layer.id);
                drag.current = { id: event.pointerId, x: event.clientX, y: event.clientY, layer, snapshot: edit, recorded: false }; }}
              onPointerMove={event => { const gesture = drag.current; const rect = event.currentTarget.parentElement?.getBoundingClientRect();
                if (!gesture || !rect || gesture.id !== event.pointerId) return;
                if (!gesture.recorded) { setPast(p => [...p, gesture.snapshot].slice(-40)); setFuture([]); gesture.recorded = true; setDirty(true); }
                const moved = { ...gesture.layer, x: clamp(gesture.layer.x + (event.clientX - gesture.x) / rect.width, layer.kind === "image" ? 1 - layer.width : 1),
                  y: clamp(gesture.layer.y + (event.clientY - gesture.y) / rect.height, layer.kind === "image" ? 1 - layer.height : 1) };
                setEdit(value => ({ ...value, layers: value.layers.map(l => l.id === layer.id ? moved : l) })); }}
              onLostPointerCapture={() => { drag.current = null; }} onClick={() => setSelectedLayer(layer.id)}
              onKeyDown={event => { const dx = Number(event.key === "ArrowRight") - Number(event.key === "ArrowLeft"), dy = Number(event.key === "ArrowDown") - Number(event.key === "ArrowUp");
                if (!dx && !dy) return; event.preventDefault(); event.stopPropagation(); replaceLayer({ ...layer,
                  x: clamp(layer.x + dx * .01, layer.kind === "image" ? 1 - layer.width : 1), y: clamp(layer.y + dy * .01, layer.kind === "image" ? 1 - layer.height : 1) }); }} />) : null}
            {selectedPending ? <div className="canvas-opening-stage__status" role="status"><LibTVMediaIcon name="icon-loading" size={32} className={selected?.status === "unknown" ? "" : "spin-icon"} />
              <h3>{selected?.status === "unknown" ? "提交结果待核对" : selected?.tab === "design" ? "片名设计中" : "动效生成中"}</h3>
              <p>{selected?.status === "unknown" ? selected.error : "退出不会中断生成进度"}</p><small>Task id · {selected?.taskId}</small></div> : null}
            {selected?.status === "failed" ? <div className="canvas-opening-stage__status" role="alert"><h3>生成失败</h3><p>{selected.error}</p><small>Task id · {selected.taskId}</small>
              {selected.taskId ? <button type="button" disabled={working} onClick={() => { void run(async () => {
                const progress = await generationClient.getProgress(selected.taskId!); setError(progress.finalError ?? selected.error);
              }); }}>查看完整报错</button> : null}</div> : null}
            {tool === "split" ? <div className="canvas-opening-stage__split"><LibTVMediaIcon name="icon-element" size={42} /><h3>图层分离</h3>
              <p>自动识别图中元素，拆分为独立图层</p>
              {layerProvider ? <CanvasSelect ariaLabel="图层分离供应商" value={layerProvider.provider.id} disabled={working}
                options={layerProviders.map(p => ({ value: p.provider.id, label: p.provider.displayName }))} onChange={setLayerProviderId} /> : <p>请在全局设置启用 Atlas Cloud</p>}
              <button type="button" className="canvas-opening-templates__primary" disabled={working || !layerProvider} onClick={() => { void splitLayers(); }}>
                {working ? "正在分离图层…" : "一键拆分"}</button>
              {project.splitTaskId && (project.splitVersionId === selected?.id || !project.splitVersionId) ? <button type="button"
                disabled={working} onClick={() => { void splitLayers(true); }}>继续读取图层</button> : null}
              <button type="button" disabled={working} onClick={closeTools}>取消分离</button></div> : null}
        {canUseResult && selected && tool === "select" ? <>
          <div className="canvas-opening-stage__top-tools"><button type="button" aria-label="下载片头产物" data-tooltip="下载" onClick={() => {
            void run(async () => {
              if (!selected.path) return;
              const ext = selected.path.match(/\.[a-z0-9]{1,8}$/i)?.[0] ?? (motionResult ? ".mp4" : ".png");
              const name = (selected.title || project.title).replace(/[<>:"/\\|?*]/g, "_");
              const path = await save({ defaultPath: "创意片头-" + name + ext });
              if (path) await copyFile(selected.path, path);
            });
          }}><LibTVMediaIcon name="download" size={18} /></button>
            <button type="button" aria-label="发送到画布" data-tooltip="发送到画布" disabled={working}
              onClick={() => { void run(sendToCanvas); }}><LibTVMediaIcon name="icon-canvas-add" size={18} /></button>
            {!motionResult ? <button type="button" aria-label="用此图生成文字动效" data-tooltip="文字动效" onClick={() => changeTab("motion")}>
              <LibTVMediaIcon name="animation" size={18} /></button> : null}</div>
          {!motionResult && base ? <div className="canvas-opening-stage__tools"><button type="button" onClick={() => { const id = crypto.randomUUID();
            changeEdit({ ...edit, layers: [...edit.layers, { id, kind: "text", text: "", x: .5, y: .5, visible: true, ...OPENING_DEFAULT_STYLE }] }); setSelectedLayer(id); setTool("layers");
          }}><LibTVMediaIcon name="text-edit" size={18} />添加文本</button>
            <button type="button" onClick={() => setTool("adjust")}><LibTVMediaIcon name="icon-generate-settings1" size={18} />调色</button>
            <button type="button" onClick={() => setTool("split")}><LibTVMediaIcon name="icon-element" size={18} />图层分离</button></div> : null}
        </> : null}
          </div>}
        {versions.length ? <div ref={versionStrip} className="canvas-opening-stage__versions" aria-label="片头版本">
          {versions.map((version, i) => <span key={version.id}><button type="button" aria-label={`${version.name} ${i + 1}`}
            data-tooltip={version.error || version.name} aria-pressed={selected?.id === version.id} disabled={working || dirty || tool !== "select"} onClick={() => commitSelection(version)}>
            {version.path ? version.tab === "motion" ? <><video src={toMediaSrc(version.path)} muted preload="metadata" />
              <LibTVMediaIcon name="icon-play-filled-small" size={22} className="canvas-opening-version-play" /></> : <img src={toMediaSrc(version.path)} alt="" />
              : <LibTVMediaIcon name={version.status === "failed" ? "close-n" : "icon-loading"} size={18} className={version.status === "pending" ? "spin-icon" : ""} />}
          </button><button type="button" className="canvas-opening-version-delete" aria-label={`删除版本 ${i + 1}`} disabled={working || version.status === "pending" || version.status === "unknown" || dirty}
            onClick={() => { if (version.status === "failed") removeVersion(version); else setDeletingVersion(version); }}>×</button></span>)}
        </div> : null}
      </div>
    </div>}
    {error || projectError ? <div className="canvas-opening-error"><ErrorAlert error={error ?? projectError} />
      {error ? <button type="button" onClick={() => setError(null)}>收起报错</button> : null}
      {hasPending ? <button type="button" onClick={() => { void refresh().catch(e => setError(backendErrorMessage(e))); }}>重新查询任务</button> : null}</div> : null}
    {picker ? <CanvasTextImagePicker targets={referenceTargets} listAssets={listAssets} hasCloud={hasCloud} onBack={() => setPicker(false)}
      onChoose={key => { const target = referenceTargets.find(t => t.key === key)?.target; if (target) void chooseImage(target); }}
      onChooseAsset={asset => { const target = assetNodeReferenceTarget({ key: "opening-reference", assetId: asset.id,
        source: asset.source ?? "cloud", providerConnectionId: asset.providerConnectionId ?? "", kind: asset.kind,
        name: asset.name, previewUrl: asset.previewUrl ?? null, videoUrl: asset.videoUrl ?? null, x: 0, y: 0 });
        if (target) void chooseImage(target); }}
      onChooseFile={async (path, signal) => { if (!path) return; signal.throwIfAborted(); await chooseImage({ kind: "local_file", path, mediaType: "image" }); }} /> : null}
    {blendPicker && project ? <OpeningModal label="选择融合片段的位置" onClose={() => setBlendPicker(false)}>
      <header><h3>在原视频中选择片名动效的融入片段</h3><button type="button" aria-label="关闭融合片段" onClick={() => setBlendPicker(false)}>×</button></header>
      <p>我们会参考片段画面，让文字动效自然融入视频</p><video src={src} controls playsInline onTimeUpdate={e => {
        if (e.currentTarget.currentTime >= blendDraft + 5) e.currentTarget.pause();
      }} onPlay={e => { if (e.currentTarget.currentTime < blendDraft || e.currentTarget.currentTime >= blendDraft + 5) e.currentTarget.currentTime = blendDraft; }} />
      <OpeningBlendTimeline thumbnails={thumbnails} duration={duration} value={blendDraft} originSec={originSec ?? 0}
        onChange={setBlendDraft} />
      <p>片段时长固定为 5s，支持左右拖动调整位置 · {blendDraft.toFixed(2)}s–{(blendDraft + 5).toFixed(2)}s</p>
      <button type="button" onClick={() => { update({ blendStart: blendDraft }); setBlendPicker(false); }}>确定</button></OpeningModal> : null}
    {deletingVersion ? <OpeningModal label="删除此版本？" alert onClose={() => setDeletingVersion(null)}><h3>删除此版本？</h3>
      <p>已发送到画布的产物会保留。</p><div><button type="button" onClick={() => setDeletingVersion(null)}>取消</button>
        <button type="button" disabled={working} onClick={() => removeVersion(deletingVersion)}>删除</button></div></OpeningModal> : null}
    {exitConfirm ? <OpeningModal label="退出创意片头？" alert onClose={() => setExitConfirm(false)}><h3>退出创意片头？</h3>
      <p>未保存的文本或图层编辑将丢失</p><div><button type="button" onClick={() => setExitConfirm(false)}>继续编辑</button>
        <button type="button" onClick={onClose}>退出</button></div></OpeningModal> : null}
  </div>;
}
