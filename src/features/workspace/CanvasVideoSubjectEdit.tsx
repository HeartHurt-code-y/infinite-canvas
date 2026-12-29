import { createContext, useContext, useEffect, useId, useLayoutEffect, useRef, useState, type PointerEvent } from "react";
import { createPortal } from "react-dom";
import { CanvasSelect } from "../../components/CanvasSelect";
import { ErrorAlert } from "../../components/ErrorAlert";
import { placeTooltip } from "../../components/floatingLayer";
import { useModalFocusTrap } from "../../components/useModalFocusTrap";
import { backendErrorMessage, promptNodeClient, toMediaSrc, type MediaReferenceTarget, type ProviderCatalogEntry } from "../../lib/backend";
import { prepareCanvasMediaSource, saveVideoEditFrame } from "../../lib/videoLocalEdit";
import { videoPreparationClient, type VideoPreparationProbe } from "../../lib/videoPreparation";
import { SUBJECT_MODES, clampSubjectRect, eraseSubjectStrokes, subjectMode, subjectStrokeRect, subjectSubmitIssue, subjectEditModels, subjectRecognitionPrompt, parseSubjectSuggestions, type PreparedSubject, type SubjectMark, type SubjectPoint, type SubjectReplacement, type SubjectTool, type VideoSubjectMode } from "../../lib/videoSubjectEdit";
import { captureFrame, captureOpeningFilmstrip } from "./canvasVideoFrames";
import type { CanvasFeatureTarget } from "./canvasFeatureCatalog";
import type { ListFeatureAssets } from "./CanvasFeatureAssetPicker";
import { CanvasTextImagePicker } from "./CanvasTextResource";
import { LibTVMediaIcon, type LibTVMediaIconName } from "./LibTVMediaIcon";
import { assetNodeReferenceTarget, type NodeModelSelection } from "./workspaceModel";
import "./CanvasVideoSubjectEdit.css";

export const CanvasVideoSubjectEditContext = createContext<((key: string, mode: VideoSubjectMode) => void) | null>(null);
export function CanvasVideoSubjectMenuItems({ nodeKey }: { readonly nodeKey: string }) {
  const open = useContext(CanvasVideoSubjectEditContext);
  if (!open) return null;
  return <>{SUBJECT_MODES.map(item => <button type="button" key={item.value} onClick={() => open(nodeKey, item.value)}>
    <LibTVMediaIcon name="feature-glyph-remove" size={16} />{item.label}</button>)}</>;
}
export interface VideoSubjectEditSession {
  readonly id: string;
  readonly key: string;
  readonly name: string;
  readonly target: MediaReferenceTarget;
  readonly mode: VideoSubjectMode;
  readonly modelSelection: NodeModelSelection;
  readonly isSourceCurrent: () => boolean;
  readonly close: () => void;
  readonly confirm: (subjects: readonly PreparedSubject[], probe: VideoPreparationProbe, mode: VideoSubjectMode, selection: NodeModelSelection) => Promise<void>;
}
interface Props {
  readonly session: VideoSubjectEditSession;
  readonly canvasId: string;
  readonly providers: readonly ProviderCatalogEntry[];
  readonly recognitionSelection: NodeModelSelection;
  readonly listAssets: ListFeatureAssets;
  readonly hasCloud: boolean;
  readonly targets: readonly (CanvasFeatureTarget & { readonly target: MediaReferenceTarget })[];
}
const TOOLS: readonly { value: SubjectTool; label: string; icon: LibTVMediaIconName }[] = [
  { value: "point", label: "点选", icon: "square-cursor" },
  { value: "box", label: "框选", icon: "image-region-rectangle" },
  { value: "brush", label: "画笔", icon: "image-region-brush" },
  { value: "eraser", label: "橡皮", icon: "feature-glyph-remove" },
];
const timeLabel = (time: number) => Math.floor(time / 60) + ":" + String(Math.floor(time % 60)).padStart(2, "0");
const center = (rect: SubjectMark["rect"]) => ({ x: rect.x + rect.width / 2, y: rect.y + rect.height / 2 });

export function CanvasVideoSubjectEdit({ session, canvasId, providers, recognitionSelection, listAssets, hasCloud, targets }: Props) {
  const [mode, setMode] = useState(session.mode), [tool, setTool] = useState<SubjectTool>("point");
  const [brushSize, setBrushSize] = useState(.04), [marks, setMarks] = useState<readonly SubjectMark[]>([]);
  const [selected, setSelected] = useState<string | null>(null), [pendingBox, setPendingBox] = useState<SubjectMark["rect"] | null>(null);
  const [stroke, setStroke] = useState<readonly SubjectPoint[]>([]), [currentTime, setCurrentTime] = useState(0);
  const [source, setSource] = useState<{ src: string; path: string; probe: VideoPreparationProbe } | null>(null);
  const [thumbnails, setThumbnails] = useState<readonly string[]>([]), [error, setError] = useState<unknown>(null);
  const [submitting, setSubmitting] = useState(false), [picker, setPicker] = useState<string | null>(null);
  const [preview, setPreview] = useState<SubjectReplacement | null>(null), [settings, setSettings] = useState(false);
  const [pointCursor, setPointCursor] = useState<SubjectPoint>({ x: .5, y: .5 });
  const [keyboard, setKeyboard] = useState(false), [notice, setNotice] = useState("");
  const [generationModel, setGenerationModel] = useState(() => {
    try {
      const saved = localStorage.getItem("canvas:subject-generation-model:v1");
      if (saved && subjectEditModels(providers).some(({ provider, model }) => provider.provider.id + "::" + model.definitionId === saved)) return saved;
    } catch { /* Keep the configured default when storage is unavailable. */ }
    return session.modelSelection.providerId + "::" + session.modelSelection.modelDefinitionId;
  });
  const [visionQuery, setVisionQuery] = useState("");
  const [vision, setVision] = useState(() => {
    try { const saved = localStorage.getItem("canvas:subject-recognition-model:v1"); if (saved) return saved; } catch { /* A temporary profile can disable storage. */ }
    return recognitionSelection.providerId + "::" + recognitionSelection.modelDefinitionId;
  });
  const video = useRef<HTMLVideoElement>(null), stage = useRef<HTMLDivElement>(null), card = useRef<HTMLDivElement>(null);
  const cardHost = useRef<HTMLDivElement>(null), abort = useRef(new AbortController()), liveMarks = useRef(marks);
  const active = useRef(true), submission = useRef(false), revision = useRef(0), requests = useRef(new Map<string, string>());
  const gesture = useRef<{ pointer: number; start: SubjectPoint; points: SubjectPoint[]; tool: SubjectTool } | null>(null);
  const erased = useRef(new Set<string>()), lastErase = useRef<SubjectPoint | null>(null);
  const titleId = useId();
  const close = () => { if (!submission.current) session.close(); };
  const trap = useModalFocusTrap({ active: true, onEscape: picker || preview ? undefined : close });
  const models = providers.filter(entry => entry.provider.enabled).flatMap(provider => provider.models
    .filter(model => model.operations.includes("text_generation"))
    .map(model => ({ value: provider.provider.id + "::" + model.definitionId, label: provider.provider.displayName + " · " + model.displayName,
      providerId: provider.provider.id, modelId: model.definitionId })));
  const visionModel = models.find(model => model.value === vision);
  const generationModels = subjectEditModels(providers).map(({ provider, model }) => ({ value: provider.provider.id + "::" + model.definitionId,
    label: provider.provider.displayName + " · " + model.displayName, providerId: provider.provider.id, modelDefinitionId: model.definitionId }));
  const selectedGeneration = generationModels.find(model => model.value === generationModel);
  useEffect(() => {
    if (!selectedGeneration) return;
    try { localStorage.setItem("canvas:subject-generation-model:v1", generationModel); } catch { /* Keep the current session usable. */ }
  }, [generationModel, selectedGeneration?.value]);
  useEffect(() => {
    if (!visionModel) return;
    try { localStorage.setItem("canvas:subject-recognition-model:v1", vision); } catch { /* Keep the current session usable. */ }
  }, [vision, visionModel?.value]);
  const update = (next: readonly SubjectMark[] | ((current: readonly SubjectMark[]) => readonly SubjectMark[])) => {
    const result = typeof next === "function" ? next(liveMarks.current) : next;
    liveMarks.current = result; revision.current++; setMarks(result);
  };
  const patch = (id: string, values: Partial<SubjectMark>) => update(current => current.map(mark => mark.id === id ? { ...mark, ...values } : mark));
  const remove = (id: string) => { requests.current.delete(id); update(current => current.filter(mark => mark.id !== id)); setSelected(current => current === id ? null : current); };
  const media = { width: source?.probe.width || 1, height: source?.probe.height || 1 };
  const current = marks.find(mark => mark.id === selected);
  const issue = subjectSubmitIssue(mode, marks);
  const seek = (time: number) => {
    if (!video.current || !source || submitting) return;
    video.current.pause(); video.current.currentTime = Math.max(0, Math.min(source.probe.durationSeconds - .04, time));
    setPendingBox(null); setSelected(null); setCurrentTime(video.current.currentTime);
  };
  useEffect(() => {
    active.current = true;
    const controller = new AbortController(); abort.current = controller;
    let release: (() => Promise<void>) | undefined;
    void (async () => {
      const prepared = await prepareCanvasMediaSource(session.target);
      release = prepared.release;
      if (controller.signal.aborted) { await prepared.release(); return; }
      const probe = await videoPreparationClient.probe(session.target);
      controller.signal.throwIfAborted();
      if (!session.isSourceCurrent()) throw new Error("来源已变化，请重新打开主体编辑。");
      setSource({ src: prepared.src, path: prepared.path, probe });
      const frames = await captureOpeningFilmstrip(prepared.src, controller.signal, 12);
      if (!controller.signal.aborted) setThumbnails(frames);
    })().catch(failure => { if (!controller.signal.aborted) setError(failure); });
    return () => { active.current = false; controller.abort(); requests.current.clear(); void release?.(); };
  }, [session]);
  useEffect(() => {
    const timer = window.setInterval(() => {
      if (!session.isSourceCurrent() && !submission.current) setError(new Error("来源已变化，请退出后重新打开主体编辑。"));
    }, 700);
    return () => window.clearInterval(timer);
  }, [session]);
  useLayoutEffect(() => {
    if (!current || !card.current || !cardHost.current || !stage.current) return;
    const place = () => {
      if (!card.current || !cardHost.current || !stage.current) return;
      const bounds = stage.current.getBoundingClientRect(), box = card.current.getBoundingClientRect();
      const anchorRect = new DOMRect(bounds.left + bounds.width * center(current.rect).x,
        bounds.top + current.rect.y * bounds.height, 0, current.rect.height * bounds.height);
      const placement = placeTooltip(stage.current, { anchorRect, measuredWidth: box.width, measuredHeight: box.height, gap: 10 });
      cardHost.current.style.transform = `translate(${placement.left}px, ${placement.top}px)`;
    };
    place(); const observer = new ResizeObserver(place); observer.observe(card.current); observer.observe(stage.current);
    window.addEventListener("resize", place);
    return () => { observer.disconnect(); window.removeEventListener("resize", place); };
  }, [current, mode]);
  const recognize = async (mark: SubjectMark) => {
    if (!source || !visionModel || !session.isSourceCurrent()) {
      patch(mark.id, { analyzing: false, error: !visionModel ? "请选择识别模型后重试" : "视频来源已变化，请重新打开" });
      setSettings(!visionModel); return;
    }
    const token = crypto.randomUUID(); requests.current.set(mark.id, token);
    patch(mark.id, { analyzing: true, error: undefined }); setError(null);
    try {
      const frame = await captureFrame(source.src, "current", mark.frameTime, abort.current.signal);
      const saved = await saveVideoEditFrame(frame.toDataURL("image/png"));
      if (!active.current || requests.current.get(mark.id) !== token) return;
      const prompt = subjectRecognitionPrompt(mark.point, mark.tool === "point" ? undefined : mark.rect);
      const result = await promptNodeClient.run({ canvasId, sourceNodeId: session.key + ":subject-recognition",
        providerConnectionId: visionModel.providerId, modelDefinitionId: visionModel.modelId, mode: "video_prompt", generalText: true,
        task: "generate", userPrompt: prompt, visionImages: [{ target: { kind: "local_file", path: saved.path, mediaType: "image" }, displayName: session.name }] });
      if (!active.current || requests.current.get(mark.id) !== token || !session.isSourceCurrent()) return;
      const candidates = parseSubjectSuggestions(result.rawModelOutput || result.optimizedPrompt, mark.point);
      patch(mark.id, { candidates, rect: candidates[0]!.bbox, selectedIndex: 0, analyzing: false, error: undefined });
    } catch (failure) {
      if (active.current && requests.current.get(mark.id) === token) { patch(mark.id, { analyzing: false, error: backendErrorMessage(failure) }); setError(failure); }
    }
  };
  const addMark = (kind: SubjectMark["tool"], point: SubjectPoint, rect: SubjectMark["rect"], points: readonly SubjectPoint[] = []) => {
    if (!source || submission.current) return;
    if (liveMarks.current.length >= subjectMode(mode).limit) { setNotice(`最多标记 ${subjectMode(mode).limit} 处`); return; }
    const mark: SubjectMark = { id: crypto.randomUUID(), tool: kind, point, rect: clampSubjectRect(rect), strokes: points.length ? [points] : [], brushSize,
      frameTime: video.current?.currentTime ?? currentTime, candidates: [], selectedIndex: 0, description: "", analyzing: true };
    update([...liveMarks.current, mark]); setSelected(mark.id); setNotice(""); void recognize(mark);
  };
  const at = (event: PointerEvent<HTMLElement>): SubjectPoint => {
    const bounds = stage.current!.getBoundingClientRect();
    return { x: Math.max(0, Math.min(1, (event.clientX - bounds.left) / bounds.width)), y: Math.max(0, Math.min(1, (event.clientY - bounds.top) / bounds.height)) };
  };
  const erase = (point: SubjectPoint) => {
    const from = lastErase.current ?? point; lastErase.current = point;
    for (const mark of liveMarks.current) {
      if (mark.tool !== "brush" || Math.abs(mark.frameTime - currentTime) > .12) continue;
      const radius = (brushSize + mark.brushSize) * Math.min(media.width, media.height) / 2;
      const remaining = eraseSubjectStrokes(mark.strokes, from, point, radius, media);
      if (!remaining.changed) continue;
      requests.current.delete(mark.id);
      if (!remaining.strokes.length) { remove(mark.id); erased.current.delete(mark.id); }
      else {
        const rect = subjectStrokeRect(remaining.strokes.flat(), mark.brushSize, media);
        patch(mark.id, { strokes: remaining.strokes, rect, point: center(rect), analyzing: false }); erased.current.add(mark.id);
      }
    }
  };
  const finishErasing = () => {
    lastErase.current = null;
    for (const id of erased.current) { const mark = liveMarks.current.find(mark => mark.id === id); if (mark) void recognize(mark); }
    erased.current.clear();
  };
  const down = (event: PointerEvent<HTMLDivElement>) => {
    if (event.button !== 0 || submitting || !source || pendingBox) return;
    event.preventDefault(); event.stopPropagation(); event.currentTarget.focus({ preventScroll: true }); video.current?.pause(); setKeyboard(false);
    const point = at(event); setPointCursor(point);
    if (tool === "point") { addMark("point", point, { x: point.x - .04, y: point.y - .04, width: .08, height: .08 }); return; }
    event.currentTarget.setPointerCapture(event.pointerId); gesture.current = { pointer: event.pointerId, start: point, points: [point], tool };
    if (tool === "eraser") { lastErase.current = null; erase(point); } else if (tool === "brush") setStroke([point]);
  };
  const move = (event: PointerEvent<HTMLDivElement>) => {
    const drag = gesture.current;
    if (!drag || drag.pointer !== event.pointerId) return;
    const point = at(event); setPointCursor(point);
    if (drag.tool === "eraser") erase(point);
    else if (drag.tool === "box") setPendingBox(clampSubjectRect({ x: Math.min(drag.start.x, point.x), y: Math.min(drag.start.y, point.y),
      width: Math.abs(point.x - drag.start.x), height: Math.abs(point.y - drag.start.y) }));
    else { drag.points.push(point); setStroke([...drag.points]); }
  };
  const up = (event: PointerEvent<HTMLDivElement>) => {
    const drag = gesture.current;
    if (!drag || drag.pointer !== event.pointerId) return;
    gesture.current = null;
    if (event.currentTarget.hasPointerCapture(event.pointerId)) event.currentTarget.releasePointerCapture(event.pointerId);
    if (drag.tool === "eraser") finishErasing();
    else if (drag.tool === "brush") {
      const rect = subjectStrokeRect(drag.points, brushSize, media); setStroke([]); addMark("brush", center(rect), rect, drag.points);
    } else if (drag.tool === "box") {
      const end = at(event), rect = clampSubjectRect({ x: Math.min(end.x, drag.start.x), y: Math.min(end.y, drag.start.y), width: Math.abs(end.x - drag.start.x), height: Math.abs(end.y - drag.start.y) });
      setPendingBox(rect.width < .005 || rect.height < .005 ? null : rect);
      if (rect.width < .005 || rect.height < .005) setNotice("选区太小，请扩大标记范围");
    }
  };
  const chooseReplacement = (id: string, replacement: SubjectReplacement) => {
    if (liveMarks.current.some(mark => mark.id === id)) patch(id, { replacement }); setPicker(null);
  };
  const submit = async () => {
    if (submission.current || issue || pendingBox || gesture.current || !source || !selectedGeneration) return;
    submission.current = true; setSubmitting(true); setError(null); const version = revision.current;
    try {
      if (!session.isSourceCurrent()) throw new Error("来源已变化，请重新打开主体编辑。");
      const subjects: PreparedSubject[] = [];
      for (const mark of liveMarks.current) {
        const frame = await captureFrame(source.src, "current", mark.frameTime, abort.current.signal), rect = clampSubjectRect(mark.rect);
        const crop = document.createElement("canvas");
        const x = Math.floor(rect.x * frame.width), y = Math.floor(rect.y * frame.height);
        const width = Math.max(1, Math.min(frame.width - x, Math.ceil(rect.width * frame.width)));
        const height = Math.max(1, Math.min(frame.height - y, Math.ceil(rect.height * frame.height)));
        const scale = Math.min(1, 720 / Math.max(width, height)); crop.width = Math.max(1, Math.round(width * scale)); crop.height = Math.max(1, Math.round(height * scale));
        const context = crop.getContext("2d"); if (!context) throw new Error("无法截取主体参考图。");
        context.drawImage(frame, x, y, width, height, 0, 0, crop.width, crop.height);
        const saved = await saveVideoEditFrame(crop.toDataURL("image/png"));
        abort.current.signal.throwIfAborted();
        if (!session.isSourceCurrent() || revision.current !== version) throw new Error("主体标记或源视频已变化，请重新确认。");
        subjects.push({ id: mark.id, label: mark.candidates[mark.selectedIndex]!.label, frameTime: mark.frameTime, rect,
          path: saved.path, width: saved.width, height: saved.height, description: mark.description, ...(mark.replacement ? { replacement: mark.replacement } : {}) });
      }
      const probe = await videoPreparationClient.probe(session.target);
      if (probe.sourceIdentity !== source.probe.sourceIdentity) throw new Error("源视频文件已变化，请重新打开主体编辑。");
      await session.confirm(subjects, probe, mode, { providerId: selectedGeneration.providerId, modelDefinitionId: selectedGeneration.modelDefinitionId });
    } catch (failure) { if (active.current) setError(failure); }
    finally { submission.current = false; if (active.current) setSubmitting(false); }
  };
  const selectedTime = source ? Math.min(11, Math.round(currentTime / source.probe.durationSeconds * 11)) : 0;
  return createPortal(<div className="canvas-subject-overlay">
    <div className="canvas-subject-backdrop" />
    <section ref={trap.ref} {...trap.containerProps} role="dialog" aria-modal="true" aria-labelledby={titleId} className="canvas-subject-stage"
      onPointerDown={event => event.stopPropagation()} onMouseDown={event => event.stopPropagation()}>
      <h2 className="sr-only" id={titleId}>{subjectMode(mode).label}</h2>
      <div className="canvas-subject-toolbar" role="toolbar" aria-label="主体编辑工具">
        <button type="button" className="canvas-subject-title" aria-label="退出主体编辑" disabled={submitting} onClick={close}>
          <LibTVMediaIcon name="close-n" size={12} /><span>{subjectMode(mode).label}</span><span className="canvas-subject-count">({marks.length}/{subjectMode(mode).limit})</span></button>
        <i />{TOOLS.map(item => <button key={item.value} type="button" className={"canvas-subject-tool" + (tool === item.value ? " is-active" : "")}
          aria-label={item.label} data-tooltip={item.label} aria-pressed={tool === item.value} disabled={submitting}
          onClick={() => { setTool(item.value); setPendingBox(null); setStroke([]); }}><LibTVMediaIcon name={item.icon} size={16} /></button>)}<i />
        {tool === "brush" || tool === "eraser" ? <label className="canvas-subject-size"><LibTVMediaIcon name="image-region-brush" size={16} />
          <input type="range" min={.01} max={.12} step={.005} value={brushSize} aria-label="画笔大小" disabled={submitting} onChange={event => setBrushSize(Number(event.target.value))} /></label> : null}
        <button type="button" className="canvas-subject-tool" aria-label="重置" data-tooltip="重置" disabled={submitting || (!marks.length && !pendingBox)}
          onClick={() => { requests.current.clear(); update([]); setSelected(null); setPendingBox(null); setNotice(""); }}><LibTVMediaIcon name="undo" size={16} /></button>
        <button type="button" className="canvas-subject-tool" aria-label="主体编辑设置" data-tooltip="主体编辑设置" aria-expanded={settings} onClick={() => setSettings(!settings)}><LibTVMediaIcon name="icon-generate-settings1" size={16} /></button>
      </div>
      {settings ? <div className="canvas-subject-settings">
        <CanvasSelect ariaLabel="主体编辑模式" value={mode} options={SUBJECT_MODES.map(item => ({ value: item.value, label: item.label,
          disabled: marks.length > item.limit, description: marks.length > item.limit ? `请先减少到 ${item.limit} 个标记` : undefined }))}
          disabled={submitting} onChange={value => { setMode(value as VideoSubjectMode); revision.current++; }} />
        <CanvasSelect ariaLabel="主体编辑生成模型" value={generationModel} options={generationModels} disabled={submitting} onChange={setGenerationModel} />
        <input type="search" aria-label="搜索主体识别模型" placeholder="搜索识别模型" value={visionQuery} onChange={event => setVisionQuery(event.target.value)} />
        <CanvasSelect ariaLabel="主体识别模型" value={vision} options={models.filter(model => model.value === vision || model.label.toLocaleLowerCase().includes(visionQuery.trim().toLocaleLowerCase()))}
          disabled={submitting || marks.some(mark => mark.analyzing)} onChange={setVision} />
      </div> : null}
      <div ref={stage} className="canvas-subject-frame">
        <span className="canvas-subject-label"><LibTVMediaIcon name="icon-video-gen" size={12} />{session.name}</span>
        {source ? <video ref={video} src={source.src} className="canvas-subject-video" muted playsInline preload="auto" crossOrigin="anonymous"
          onTimeUpdate={event => setCurrentTime(event.currentTarget.currentTime)} onSeeked={event => setCurrentTime(event.currentTarget.currentTime)}
          onError={() => setError(new Error("无法解码此视频，请更换可播放的视频后重试。"))} /> : <p role="status">正在读取原视频…</p>}
        {source ? <div className={"canvas-subject-marks is-" + tool} tabIndex={0} role="group" aria-label="标记主体，方向键移动光标，Enter 标记，Delete 删除选中的标记" aria-busy={submitting}
          onPointerDown={down} onPointerMove={move} onPointerUp={up} onPointerCancel={() => { gesture.current = null; setStroke([]); setPendingBox(null); }}
          onKeyDown={event => {
            if (event.nativeEvent.isComposing || event.keyCode === 229 || submitting || event.target !== event.currentTarget) return;
            const delta = event.shiftKey ? .1 : .02;
            if (["ArrowLeft", "ArrowRight", "ArrowUp", "ArrowDown"].includes(event.key)) {
              event.preventDefault(); event.stopPropagation(); setKeyboard(true); setPointCursor(point => ({ x: Math.max(.01, Math.min(.99, point.x + (event.key === "ArrowLeft" ? -delta : event.key === "ArrowRight" ? delta : 0))),
                y: Math.max(.01, Math.min(.99, point.y + (event.key === "ArrowUp" ? -delta : event.key === "ArrowDown" ? delta : 0))) }));
            } else if (event.key === "Enter") { event.preventDefault(); event.stopPropagation();
              if (tool === "eraser") { erase(pointCursor); finishErasing(); }
              else if (tool === "box") setPendingBox(clampSubjectRect({ x: pointCursor.x - .15, y: pointCursor.y - .15, width: .3, height: .3 }));
              else addMark(tool, pointCursor, { x: pointCursor.x - .04, y: pointCursor.y - .04, width: .08, height: .08 });
            } else if (event.key === "Delete" && selected) { event.preventDefault(); event.stopPropagation(); remove(selected); }
            else if (event.key === " ") { event.preventDefault(); event.stopPropagation(); if (video.current?.paused) void video.current.play().catch(setError); else video.current?.pause(); }
          }}>
          <svg viewBox={`0 0 ${media.width} ${media.height}`} preserveAspectRatio="none" className="canvas-subject-svg" aria-hidden="true">
            {marks.filter(mark => Math.abs(mark.frameTime - currentTime) < .12).map(mark => <g key={mark.id} className={mark.error ? "is-failed" : ""}>
              <rect x={mark.rect.x * media.width} y={mark.rect.y * media.height} width={mark.rect.width * media.width} height={mark.rect.height * media.height} fill="rgb(59 130 246 / 12%)" stroke="currentColor" strokeWidth={2} vectorEffect="non-scaling-stroke" />
              {mark.strokes.map((points, index) => <polyline key={index} points={points.map(point => `${point.x * media.width},${point.y * media.height}`).join(" ")} fill="none" stroke="rgb(59 130 246 / 35%)" strokeWidth={mark.brushSize * Math.min(media.width, media.height)} strokeLinecap="round" strokeLinejoin="round" />)}
            </g>)}
            {pendingBox ? <rect x={pendingBox.x * media.width} y={pendingBox.y * media.height} width={pendingBox.width * media.width} height={pendingBox.height * media.height} fill="rgb(59 130 246 / 15%)" stroke="currentColor" strokeDasharray="5 4" vectorEffect="non-scaling-stroke" /> : null}
            {stroke.length ? <polyline points={stroke.map(point => `${point.x * media.width},${point.y * media.height}`).join(" ")} fill="none" stroke="rgb(59 130 246 / 50%)" strokeWidth={brushSize * Math.min(media.width, media.height)} strokeLinecap="round" strokeLinejoin="round" /> : null}
          </svg>
          {keyboard ? <span className="canvas-subject-cursor" style={{ left: pointCursor.x * 100 + "%", top: pointCursor.y * 100 + "%" }} aria-hidden="true">+</span> : null}
          {marks.map((mark, index) => Math.abs(mark.frameTime - currentTime) < .12 ? <button key={mark.id} type="button" className={"canvas-subject-badge" + (mark.error ? " is-failed" : "") + (selected === mark.id ? " is-selected" : "")}
            style={{ left: mark.rect.x * 100 + "%", top: mark.rect.y * 100 + "%" }} aria-label={`标记 ${index + 1}：${mark.candidates[mark.selectedIndex]?.label ?? "分析中"}`}
            disabled={submitting} onPointerDown={event => event.stopPropagation()} onClick={event => { event.stopPropagation(); setSelected(selected === mark.id ? null : mark.id); }}>{index + 1}</button> : null)}
          {pendingBox && !gesture.current ? <div className="canvas-subject-box-confirm" style={{ left: Math.min(.9, Math.max(.1, pendingBox.x + pendingBox.width / 2)) * 100 + "%", top: Math.min(.85, pendingBox.y + pendingBox.height) * 100 + "%" }}
            onPointerDown={event => event.stopPropagation()}><button type="button" aria-label="取消框选" onClick={() => setPendingBox(null)}><LibTVMediaIcon name="close-n" size={16} /></button>
            <button type="button" aria-label="确认框选" onClick={() => { const rect = pendingBox; setPendingBox(null); addMark("box", center(rect), rect); }}><LibTVMediaIcon name="check" size={16} /></button></div> : null}
        </div> : null}
      </div>
      <div className="canvas-subject-track">
        <div className="canvas-subject-track-preview">{thumbnails[selectedTime] ? <img src={thumbnails[selectedTime]} alt="" /> : null}</div>
        <div className="canvas-subject-filmstrip">
          <div className="canvas-subject-thumbs" aria-hidden="true">{thumbnails.map((src, index) => <img src={src} key={index} alt="" />)}</div>
          <input type="range" min={0} max={source?.probe.durationSeconds ?? 1} step={.01} value={currentTime} aria-label="主体编辑视频位置" disabled={!source || submitting}
            onChange={event => seek(Number(event.target.value))} />
          <span className="canvas-subject-playhead" style={{ left: (source ? currentTime / source.probe.durationSeconds * 100 : 0) + "%" }} />
          {marks.map((mark, index) => <button key={mark.id} type="button" className={"canvas-subject-time-badge" + (mark.error ? " is-failed" : "")}
            style={{ left: (source ? mark.frameTime / source.probe.durationSeconds * 100 : 0) + "%" }} aria-label={`跳转到标记 ${index + 1}`} disabled={submitting}
            onClick={() => { seek(mark.frameTime); setSelected(mark.id); }}>{index + 1}</button>)}
        </div>
        {mode === "subjectRemove" ? <span className="canvas-subject-power" data-tooltip="按所选模型实际计费"><LibTVMediaIcon name="icon-lightning-filled" size={14} />--</span> : null}
        <button type="button" className={mode === "subjectRemove" ? "canvas-subject-submit" : "canvas-subject-confirm"}
          aria-label={mode === "subjectRemove" ? "提交主体消除" : "确定主体编辑"} data-tooltip={issue ?? (pendingBox ? "请先确认或取消框选" : mode === "subjectRemove" ? "提交" : "确定")}
          disabled={!source || !selectedGeneration || submitting || issue != null || pendingBox != null} onClick={() => void submit()}>
          {submitting ? <span className="canvas-subject-spinner" /> : mode === "subjectRemove" ? <LibTVMediaIcon name="up-arrow" size={18} /> : "确定"}</button>
      </div>
      <div className="canvas-subject-status" aria-live="polite"><span>{timeLabel(currentTime)} / {timeLabel(source?.probe.durationSeconds ?? 0)}</span>
        <span>{notice || (mode === "subjectRemove" ? "标记要消除的主体，系统自动抹除并融合背景" : issue && marks.length ? issue : "选择视频中的主体")}</span></div>
      {error != null ? <ErrorAlert error={error} /> : null}
      {current && Math.abs(current.frameTime - currentTime) < .12 ? <div ref={cardHost} className="canvas-subject-card-host"><div ref={card} className="canvas-subject-card" onPointerDown={event => event.stopPropagation()}>
        {current.analyzing ? <><span className="canvas-subject-spinner" /><span>分析中</span></> : current.error ? <><span className="canvas-subject-failed" data-tooltip={current.error}>识别失败</span>
          <button type="button" onClick={() => void recognize(current)} disabled={submitting}>重试</button></> : <>
          <CanvasSelect ariaLabel="选择主体" value={String(current.selectedIndex)} options={current.candidates.map((candidate, index) => ({ value: String(index), label: candidate.label }))}
            disabled={submitting} onChange={value => { const index = Number(value); patch(current.id, { selectedIndex: index, rect: current.candidates[index]!.bbox }); }} />
          {mode === "subjectModify" ? <input type="text" aria-label="主体修改描述" placeholder="描述想要如何更改画面" value={current.description} disabled={submitting}
            onChange={event => patch(current.id, { description: event.target.value })} /> : null}
          {mode === "subjectReplace" ? <><LibTVMediaIcon name="remix" size={16} /><button type="button" className="canvas-subject-replacement" aria-label="选择替换主体图" disabled={submitting}
            onClick={() => setPicker(current.id)}>{current.replacement ? <img src={current.replacement.src} alt={current.replacement.name} /> : <><LibTVMediaIcon name="plus-s" size={14} /><span>主体</span></>}</button>
            {current.replacement ? <button type="button" className="canvas-subject-tool" aria-label="预览替换主体图" onClick={() => setPreview(current.replacement!)}><LibTVMediaIcon name="broad-picture" size={14} /></button> : null}</> : null}
        </>}
        <button type="button" className="canvas-subject-tool" aria-label="删除标记" data-tooltip="删除标记" disabled={submitting} onClick={() => remove(current.id)}><LibTVMediaIcon name="close-n" size={12} /></button>
      </div></div> : null}
    </section>
    {picker ? <CanvasTextImagePicker targets={targets} listAssets={listAssets} hasCloud={hasCloud} historyCanvasId={canvasId}
      onBack={() => setPicker(null)} onChoose={key => { const item = targets.find(target => target.key === key); if (item) chooseReplacement(picker, { target: item.target, name: item.label, src: item.previewSrc ?? "" }); }}
      onChooseAsset={asset => chooseReplacement(picker, { target: assetNodeReferenceTarget({ key: "subject-replacement", assetId: asset.id, providerConnectionId: asset.providerConnectionId ?? "", source: asset.source ?? "cloud", kind: "image", name: asset.name, previewUrl: asset.previewUrl ?? null, videoUrl: null, x: 0, y: 0 }), name: asset.name, src: asset.previewUrl ?? "" })}
      onChooseFile={async (file, signal) => { if (!file) return; signal.throwIfAborted(); chooseReplacement(picker, { target: { kind: "local_file", path: file, mediaType: "image" }, name: file.split(/[\\/]/).pop() ?? "替换主体", src: toMediaSrc(file) }); }} /> : null}
    {preview ? <ReplacementPreview replacement={preview} close={() => setPreview(null)} /> : null}
  </div>, document.body);
}
function ReplacementPreview({ replacement, close }: { readonly replacement: SubjectReplacement; readonly close: () => void }) {
  const trap = useModalFocusTrap({ active: true, onEscape: close });
  return <div className="canvas-subject-preview"><section ref={trap.ref} {...trap.containerProps} role="dialog" aria-modal="true" aria-label="替换主体图预览">
    <button type="button" aria-label="关闭替换图预览" onClick={close}><LibTVMediaIcon name="close-n" size={18} /></button><img src={replacement.src} alt={replacement.name} /></section></div>;
}
