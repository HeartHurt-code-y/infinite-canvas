import { ArrowUp } from "@phosphor-icons/react/ArrowUp";
import { Crop } from "@phosphor-icons/react/Crop";
import { Lightning } from "@phosphor-icons/react/Lightning";
import { Scan } from "@phosphor-icons/react/Scan";
import { X } from "@phosphor-icons/react/X";
import { readFile } from "@tauri-apps/plugin-fs";
import { useEffect, useId, useLayoutEffect, useMemo, useRef, useState, type CSSProperties, type PointerEvent, type RefObject } from "react";
import { createPortal } from "react-dom";
import expressions from "../../assets/portrait-emotion/expressions.webp";
import { CanvasSelect } from "../../components/CanvasSelect";
import { ErrorAlert } from "../../components/ErrorAlert";
import { useEscapeHandler } from "../../components/escapeArbiter";
import { placeTooltip } from "../../components/floatingLayer";
import { useModalFocusTrap } from "../../components/useModalFocusTrap";
import { promptNodeClient, toMediaSrc, type ProviderCatalogEntry } from "../../lib/backend";
import { toMediaProxyUrl } from "../../lib/mediaProxy";
import { prepareCanvasMediaSource } from "../../lib/videoLocalEdit";
import { useCanvasCommands, useCanvasStore } from "../canvas/canvasStore";
import { findCanvasLocalEditSource, type CanvasLocalEditSource } from "./canvasDerivedImage";
import { useElementAnchor } from "./CanvasElementEditor";
import type { CanvasFeatureMediaSession } from "./CanvasFeatureMediaEditor";
import { CROP_HANDLES, cropToRatio, dragCrop, IMAGE_EDIT_RATIOS, type CropHandle } from "./CanvasImageInlineEditor";
import { elementCanvas, elementSourceIdentity, type ElementRect } from "./imageElementEdit";
import {
  EMOTION_COLUMNS, EMOTION_COUNTS, EMOTION_RESOLUTIONS, EMOTION_ROLE_LIMIT, FACE_RECOGNITION_PROMPT, NEUTRAL_EMOTION,
  PORTRAIT_EMOTIONS, readEmotionFaces, resolvePortraitEdit, resolvePortraitVision,
  type EmotionFace, type PortraitEmotionDraft, type StartPortraitEmotion,
} from "./portraitEmotion";
import type { NodeModelSelection } from "./workspaceModel";
import "./CanvasEmotionEditor.css";

interface Props {
  readonly session: CanvasFeatureMediaSession;
  readonly providers: readonly ProviderCatalogEntry[];
  readonly defaultSelection: NodeModelSelection;
  readonly recognitionSelection: NodeModelSelection;
  readonly canvasId: string;
  readonly onStart: StartPortraitEmotion;
  readonly onClose: () => void;
}

const resolutionOptions = EMOTION_RESOLUTIONS.map(value => ({ value, label: value }));
const countOptions = EMOTION_COUNTS.map(value => ({ value: String(value), label: `${value}张` }));
const cropOptions = IMAGE_EDIT_RATIOS.map(({ label, value }) => ({ label, value: String(value) }));
const rectStyle = ({ x, y, width, height }: ElementRect): CSSProperties => ({
  left: `${x * 100}%`, top: `${y * 100}%`, width: `${width * 100}%`, height: `${height * 100}%`,
});
const clamp = (value: number, min: number, max: number) => Math.max(min, Math.min(max, value));
const sameFace = (a: EmotionFace, b: EmotionFace) => a.box.x === b.box.x && a.box.y === b.box.y &&
  a.box.width === b.box.width && a.box.height === b.box.height;
const MODEL_MISSING = "请在全局设置中启用支持此分辨率的图片编辑模型。";

function resizePortraitCrop(rect: ElementRect, handle: CropHandle, dx: number, dy: number, ratio: number, minX: number, minY: number) {
  if (handle === "move") return dragCrop(rect, handle, dx, dy, ratio, minX, minY);
  if (handle.length === 2) {
    const fromY = dy * ratio * (handle === "ne" || handle === "sw" ? -1 : 1);
    return dragCrop(rect, handle, Math.abs(dx) >= Math.abs(fromY) ? dx : fromY, dy, ratio, minX, minY);
  }
  const horizontal = handle === "e" || handle === "w";
  const start = horizontal ? rect.x : rect.y, length = horizontal ? rect.width : rect.height;
  const negative = handle === "w" || handle === "n";
  const fixed = negative ? start + length : start;
  const max = Math.min(horizontal ? ratio : 1 / ratio, negative ? fixed : 1 - fixed);
  const min = Math.min(max, horizontal ? Math.max(minX, minY * ratio) : Math.max(minY, minX / ratio));
  const size = clamp(length + (horizontal ? dx : dy) * (negative ? -1 : 1), min, max);
  const edge = negative ? fixed - size : fixed;
  return horizontal ? { x: edge, width: size, height: size / ratio,
    y: clamp(rect.y + (rect.height - size / ratio) / 2, 0, 1 - size / ratio) }
    : { y: edge, height: size, width: size * ratio, x: clamp(rect.x + (rect.width - size * ratio) / 2, 0, 1 - size * ratio) };
}

export function CanvasEmotionEditor(props: Props) {
  const { session: { source: input }, onClose } = props;
  const [media, setMedia] = useState<{ source: CanvasLocalEditSource; image: HTMLImageElement } | null>(null);
  const [error, setError] = useState<unknown>(null);
  useEffect(() => {
    let disposed = false;
    let release: (() => Promise<void>) | undefined;
    const image = new Image();
    void (async () => {
      let source: CanvasLocalEditSource;
      if ("target" in input) {
        const local = await prepareCanvasMediaSource(input.target);
        if (disposed) { await local.release(); return; }
        release = local.release;
        source = { ...input, finalPath: local.path };
      } else {
        source = input;
      }
      if (!source.finalPath) throw new Error("请等待原图保存完成后再编辑。");
      const src = toMediaSrc(source.finalPath);
      image.src = toMediaProxyUrl(src) ?? src;
      await image.decode();
      if (!disposed) setMedia({ source, image });
    })().catch(failure => { if (!disposed) setError(failure); });
    return () => { disposed = true; void release?.().catch(() => {}); };
  }, [input]);
  useEscapeHandler({ canHandle: () => !media, handle: onClose }, !media);
  return media ? <EmotionEditor {...props} {...media} /> : createPortal(
    <div className="canvas-emotion-loading" data-canvas-image-tool>
      <button type="button" aria-label="关闭情绪调节" onClick={onClose}><X size={16} /></button>
      {error != null ? <ErrorAlert variant="inline" error={error} summaryText="无法读取原图。" hint="请重新选择可读取的图片。" />
        : <span role="status">正在读取原图…</span>}
    </div>, document.body);
}

function useEmotionLayers(bounds: DOMRect | null, crop: boolean, panelVisible: boolean,
  toolbar: RefObject<HTMLDivElement | null>, panel: RefObject<HTMLElement | null>) {
  useLayoutEffect(() => {
    if (!bounds) return;
    const position = (layer: HTMLElement | null, preferAbove: boolean) => {
      if (!layer) return;
      const { width, height } = layer.getBoundingClientRect();
      const point = placeTooltip(layer, { anchorRect: bounds, preferAbove, gap: 8, measuredWidth: width, measuredHeight: height });
      layer.style.transform = `translate3d(${point.left}px, ${point.top}px, 0)`;
    };
    const place = () => { position(toolbar.current, true); position(panel.current, false); };
    place();
    const observer = new ResizeObserver(place);
    if (toolbar.current) observer.observe(toolbar.current);
    if (panel.current) observer.observe(panel.current);
    return () => observer.disconnect();
  }, [bounds, crop, panelVisible, toolbar, panel]);
}

function RoleThumbnail({ image, box }: { readonly image: HTMLImageElement; readonly box: ElementRect }) {
  const scale = 24 / Math.min(box.width * image.naturalWidth, box.height * image.naturalHeight);
  const width = image.naturalWidth * scale, height = image.naturalHeight * scale;
  return <span className="canvas-emotion-role__thumbnail" aria-hidden="true" style={{ backgroundImage: `url(${JSON.stringify(image.src)})`,
    backgroundSize: `${width}px ${height}px`, backgroundPosition: `${12 - (box.x + box.width / 2) * width}px ${12 - (box.y + box.height / 2) * height}px` }} />;
}

function EmotionMatrix({ value, onChange, disabled }: {
  readonly value: number; readonly onChange: (index: number) => void; readonly disabled: boolean;
}) {
  const row = Math.floor(value / EMOTION_COLUMNS), col = value % EMOTION_COLUMNS;
  function point(event: PointerEvent<HTMLDivElement>) {
    const box = event.currentTarget.getBoundingClientRect();
    const x = clamp(Math.floor((event.clientX - box.left) * EMOTION_COLUMNS / box.width), 0, EMOTION_COLUMNS - 1);
    const y = clamp(Math.floor((event.clientY - box.top) * EMOTION_COLUMNS / box.height), 0, EMOTION_COLUMNS - 1);
    return y * EMOTION_COLUMNS + x;
  }
  return <div className="canvas-emotion-body" aria-disabled={disabled}>
    <div className="canvas-emotion-preview" aria-hidden="true" style={{ backgroundImage: `url(${expressions})`,
      backgroundPosition: `${col * 25}% ${row * 25}%` }} />
    <div className="canvas-emotion-matrix">
      <span data-axis="top">激动</span><span data-axis="bottom">平静</span>
      <span data-axis="left">亲近</span><span data-axis="right">疏离</span>
      <div className="canvas-emotion-points" role="radiogroup" aria-label="情绪定位"
        onPointerDown={event => {
          if (disabled || event.button !== 0) return;
          // Keep the initial button focused and take over moves for mouse, pen and touch.
          const next = point(event);
          event.currentTarget.setPointerCapture(event.pointerId);
          event.currentTarget.querySelector<HTMLButtonElement>(`[data-index="${next}"]`)?.focus({ preventScroll: true });
          onChange(next);
        }} onPointerMove={event => {
          if (!disabled && event.currentTarget.hasPointerCapture(event.pointerId)) onChange(point(event));
        }} onPointerUp={event => {
          if (!event.currentTarget.hasPointerCapture(event.pointerId)) return;
          const next = point(event);
          event.currentTarget.releasePointerCapture(event.pointerId);
          onChange(next);
          event.currentTarget.querySelector<HTMLButtonElement>(`[data-index="${next}"]`)?.focus({ preventScroll: true });
        }} onKeyDown={event => {
          if (disabled || event.altKey || event.metaKey || event.ctrlKey || event.nativeEvent.isComposing || event.keyCode === 229) return;
          const x = event.key === "ArrowLeft" ? -1 : event.key === "ArrowRight" ? 1 : 0;
          const y = event.key === "ArrowUp" ? -1 : event.key === "ArrowDown" ? 1 : 0;
          if (!x && !y) return;
          event.preventDefault(); event.stopPropagation();
          const next = clamp(row + y, 0, EMOTION_COLUMNS - 1) * EMOTION_COLUMNS + clamp(col + x, 0, EMOTION_COLUMNS - 1);
          onChange(next);
          event.currentTarget.querySelector<HTMLButtonElement>(`[data-index="${next}"]`)?.focus({ preventScroll: true });
        }}>
        {PORTRAIT_EMOTIONS.map(([label], index) => <button type="button" key={label} role="radio" aria-checked={value === index}
          aria-label={label} data-index={index} data-guide={Math.floor(index / EMOTION_COLUMNS) === row || index % EMOTION_COLUMNS === col}
          disabled={disabled} tabIndex={value === index ? 0 : -1} onClick={() => onChange(index)}><i /></button>)}
      </div>
    </div>
  </div>;
}

function ConfirmRoleReplacement({ onCancel, onConfirm }: { readonly onCancel: () => void; readonly onConfirm: () => void }) {
  const trap = useModalFocusTrap({ active: true, onEscape: onCancel });
  return <div className="canvas-emotion-confirm-scrim" data-canvas-image-tool onClick={event => {
    event.stopPropagation(); if (event.target === event.currentTarget) onCancel();
  }}>
    <section ref={trap.ref} {...trap.containerProps} className="canvas-emotion-confirm" role="alertdialog" aria-modal="true"
      aria-label="替换角色" tabIndex={-1}>
      <strong>替换角色</strong><p>当前已有角色，确认是否清除后手动选择新角色？</p>
      <footer><button type="button" onClick={onCancel}>取消</button><button type="button" onClick={onConfirm}>确认</button></footer>
    </section>
  </div>;
}

function EmotionEditor({ session: { nodeKey }, source, image, canvasId, providers, defaultSelection, recognitionSelection, onClose, onStart }:
  Props & { readonly source: CanvasLocalEditSource; readonly image: HTMLImageElement }) {
  const store = useCanvasStore(), commands = useCanvasCommands();
  const aspectRatio = image.naturalWidth / image.naturalHeight;
  const [confirmation, setConfirmation] = useState(false);
  const bounds = useElementAnchor(nodeKey, { width: image.naturalWidth, height: image.naturalHeight }, confirmation);
  const sourceIdentity = elementSourceIdentity(source);
  const [draft, setDraft] = useState<PortraitEmotionDraft>(() => {
    const entry = findCanvasLocalEditSource(store, nodeKey, source)?.owner;
    const saved = entry?.type === "asset" || entry?.type === "gen" || entry?.type === "output" ? entry.data.portraitEmotionDraft : undefined;
    return saved?.version === 1 && saved.sourceIdentity === sourceIdentity ? saved
      : { version: 1, sourceIdentity, roles: [], resolution: "2K", count: 1 };
  });
  const [faces, setFaces] = useState<readonly EmotionFace[]>([]);
  const [panelVisible, setPanelVisible] = useState(() => draft.roles.length > 0);
  const [activeId, setActiveId] = useState<string | undefined>(() => draft.roles[0]?.id);
  const [detecting, setDetecting] = useState(!draft.roles.length);
  const [detectionMessage, setDetectionMessage] = useState<string | null>(null);
  const [detectionError, setDetectionError] = useState<unknown>(null);
  const [crop, setCrop] = useState<ElementRect | null>(null);
  const [ratio, setRatio] = useState(-1);
  const [submitting, setSubmitting] = useState(false);
  const [issue, setIssue] = useState<{ readonly error: unknown; readonly source: "roles" | "generation"; readonly summaryText?: string } | null>(null);
  const issueId = useId(), detectionErrorId = useId();
  const toolbar = useRef<HTMLDivElement>(null), panel = useRef<HTMLElement>(null);
  const cropButton = useRef<HTMLButtonElement>(null), addButton = useRef<HTMLButtonElement>(null);
  const selection = useRef<HTMLDivElement>(null);
  const request = useRef<AbortController | null>(null);
  const recognitionStarted = useRef(false);
  const mounted = useRef(true);
  const drag = useRef<{ rect: ElementRect; handle: CropHandle; x: number; y: number } | null>(null);
  const role = draft.roles.find(entry => entry.id === activeId) ?? draft.roles[0];
  const edit = useMemo(() => resolvePortraitEdit(providers, defaultSelection, draft.resolution, aspectRatio, draft.count),
    [providers, defaultSelection, draft.resolution, aspectRatio, draft.count]);
  const vision = resolvePortraitVision(providers, recognitionSelection);
  const visionProviderId = vision?.providerId, visionModelId = vision?.modelDefinitionId;
  useEmotionLayers(bounds, crop != null, panelVisible, toolbar, panel);

  useEffect(() => {
    mounted.current = true;
    return () => { mounted.current = false; request.current?.abort(); };
  }, []);
  // Do not submit another vision request during a render, catalog refresh, or strict-mode remount.
  useEffect(() => {
    if (!detecting || recognitionStarted.current) return;
    if (!visionProviderId || !visionModelId) {
      setDetecting(false);
      setDetectionMessage("没有可用的识图模型，请手动框选人物。");
      return;
    }
    if (!source.finalPath) return;
    recognitionStarted.current = true;
    void promptNodeClient.run({ canvasId, sourceNodeId: `${nodeKey}:portrait-recognition`,
      providerConnectionId: visionProviderId, modelDefinitionId: visionModelId, mode: "video_prompt", generalText: true, task: "generate",
      userPrompt: FACE_RECOGNITION_PROMPT, visionImages: [{ target: { kind: "local_file", mediaType: "image", path: source.finalPath },
        displayName: source.name ?? "原图" }] }).then(result => {
      if (!mounted.current || !findCanvasLocalEditSource(store, nodeKey, source)) return;
      const detected = readEmotionFaces(result.rawModelOutput || result.optimizedPrompt);
      setFaces(detected);
      if (!detected.length) setDetectionMessage("未识别到人物，请手动框选。");
    }).catch(failure => {
      if (mounted.current) setDetectionError(failure);
    }).finally(() => { if (mounted.current) setDetecting(false); });
  }, [canvasId, detecting, nodeKey, source, store, visionModelId, visionProviderId]);
  useEffect(() => store.subscribe(() => {
    if (!findCanvasLocalEditSource(store, nodeKey, source) && !request.current) onClose();
  }), [nodeKey, onClose, source, store]);

  function save(next: PortraitEmotionDraft) {
    const owner = findCanvasLocalEditSource(store, nodeKey, source)?.owner;
    if (owner?.type === "asset") commands.patchNode("asset", nodeKey, node => ({ ...node, portraitEmotionDraft: next }));
    if (owner?.type === "gen") commands.patchNode("gen", nodeKey, node => ({ ...node, portraitEmotionDraft: next }));
    if (owner?.type === "output") commands.patchNode("output", nodeKey, node => ({ ...node, portraitEmotionDraft: next }));
    setDraft(next);
  }

  function choose(face: EmotionFace, replace = false) {
    const existing = !replace && draft.roles.find(entry => sameFace(entry, face));
    if (existing) { setActiveId(existing.id); return; }
    if (!replace && draft.roles.length >= EMOTION_ROLE_LIMIT) {
      setIssue({ source: "roles", error: `最多选择 ${EMOTION_ROLE_LIMIT} 位角色。` }); return;
    }
    const next = { ...face, id: crypto.randomUUID(), emotion: NEUTRAL_EMOTION };
    save({ ...draft, roles: replace ? [next] : [...draft.roles, next] });
    setIssue(null); setActiveId(next.id); setPanelVisible(true);
  }
  function beginCrop() {
    setConfirmation(false); setRatio(-1); setCrop(cropToRatio(1)); setIssue(null);
    window.requestAnimationFrame(() => selection.current?.focus({ preventScroll: true }));
  }
  function cancelCrop() {
    drag.current = null;
    setCrop(null);
    window.requestAnimationFrame(() => (panelVisible ? addButton : cropButton).current?.focus({ preventScroll: true }));
  }
  function confirmCrop() {
    if (!crop) return;
    choose({ box: crop, label: "手动框选人物" }, true); setCrop(null);
    window.requestAnimationFrame(() => panel.current?.querySelector<HTMLButtonElement>('[aria-checked="true"]')?.focus({ preventScroll: true }));
  }
  function chooseEmotion(emotion: number) {
    if (!role || role.emotion === emotion || submitting || crop) return;
    save({ ...draft, roles: draft.roles.map(entry => entry.id === role.id ? { ...entry, emotion } : entry) });
  }
  useEscapeHandler({ canHandle: () => !confirmation, handle: () => {
    if (submitting) return;
    if (crop) cancelCrop(); else onClose();
  } });

  async function generate() {
    if (!edit || !draft.roles.length || crop || request.current) return;
    const controller = new AbortController();
    request.current = controller;
    setSubmitting(true); setIssue(null);
    let preparingImage = true;
    try {
      if (!source.finalPath || !findCanvasLocalEditSource(store, nodeKey, source)) throw new Error("原图已变化，请关闭后重新编辑。");
      // The desktop preview can be cross-origin. Decode the local original so the crops can be exported.
      const bytes = await readFile(source.finalPath);
      controller.signal.throwIfAborted();
      const bitmap = await createImageBitmap(new Blob([new Uint8Array(bytes)]));
      let crops: HTMLCanvasElement[];
      try {
        controller.signal.throwIfAborted();
        crops = draft.roles.map(({ box }) => {
          const width = bitmap.width * box.width, height = bitmap.height * box.height;
          const scale = Math.min(1, 768 / Math.max(width, height));
          const ctx = elementCanvas(Math.max(1, Math.round(width * scale)), Math.max(1, Math.round(height * scale)));
          ctx.drawImage(bitmap, box.x * bitmap.width, box.y * bitmap.height, width, height, 0, 0, ctx.canvas.width, ctx.canvas.height);
          return ctx.canvas;
        });
      } finally { bitmap.close(); }
      preparingImage = false;
      await onStart(nodeKey, source, { signal: controller.signal, aspectRatio, roles: draft.roles, crops, count: draft.count, edit });
      if (mounted.current && !controller.signal.aborted) onClose();
    } catch (failure) {
      if (mounted.current && !controller.signal.aborted) setIssue({ source: "generation", error: failure,
        ...(preparingImage ? { summaryText: "无法读取或裁切原图。" } : {}) });
    } finally {
      request.current = null;
      if (mounted.current) setSubmitting(false);
    }
  }

  const toolDisabled = Boolean(crop || submitting);
  const candidates = [...faces, ...draft.roles.filter(entry => !faces.some(face => sameFace(face, entry)))];
  if (!bounds) return null;
  return createPortal(<div data-canvas-image-tool className="canvas-emotion-layer nodrag nopan nowheel"
    onPointerDown={event => event.stopPropagation()} onMouseDown={event => event.stopPropagation()}
    onClick={event => event.stopPropagation()}>
    <div className="canvas-emotion-image" data-cropping={Boolean(crop)} data-selecting={!panelVisible}
      style={{ width: bounds.width, height: bounds.height, transform: `translate3d(${bounds.x}px, ${bounds.y}px, 0)` }}
      onPointerMove={event => {
        if (!drag.current) return;
        const state = drag.current;
        setCrop(resizePortraitCrop(state.rect, state.handle, (event.clientX - state.x) / bounds.width, (event.clientY - state.y) / bounds.height,
          (ratio < 0 ? aspectRatio : ratio) / aspectRatio, Math.min(.25, 16 / bounds.width), Math.min(.25, 16 / bounds.height)));
      }} onPointerUp={() => { drag.current = null; }} onPointerCancel={() => { drag.current = null; }}
      onLostPointerCapture={() => { drag.current = null; }}>
      {crop ? <div ref={selection} className="canvas-image-inline__selection canvas-emotion-crop" style={rectStyle(crop)}
        aria-label="人物截取范围。用方向键移动，按住 Shift 调整大小。" tabIndex={0}
        onPointerDown={event => {
          if (event.button !== 0) return;
          const handle = (event.target as HTMLElement).dataset["cropHandle"] as CropHandle | undefined;
          drag.current = { rect: crop, handle: handle ?? "move", x: event.clientX, y: event.clientY };
          event.currentTarget.setPointerCapture(event.pointerId);
        }} onKeyDown={event => {
          const dx = event.key === "ArrowLeft" ? -1 : event.key === "ArrowRight" ? 1 : 0;
          const dy = event.key === "ArrowUp" ? -1 : event.key === "ArrowDown" ? 1 : 0;
          if ((!dx && !dy) || event.altKey || event.ctrlKey || event.metaKey || event.nativeEvent.isComposing || event.keyCode === 229) return;
          event.preventDefault(); event.stopPropagation();
          setCrop(dragCrop(crop, event.shiftKey ? "se" : "move", (dx || (event.shiftKey ? dy : 0)) * .015, dy * .015,
            (ratio < 0 ? aspectRatio : ratio) / aspectRatio, .05, .05));
        }}>
        <i aria-hidden="true" />
        {CROP_HANDLES.map(handle => <span key={handle} data-crop-handle={handle} />)}
      </div> : candidates.map((face, index) => {
        const selected = draft.roles.find(entry => sameFace(entry, face));
        return <button key={index} type="button" className="canvas-emotion-face" style={rectStyle(face.box)}
          aria-label={`选择人物 ${index + 1}：${face.label}`} aria-pressed={Boolean(selected)} data-active={selected?.id === role?.id && Boolean(selected)}
          aria-describedby={issue?.source === "roles" && !selected ? issueId : undefined}
          disabled={submitting} onClick={() => choose(face)} />;
      })}
    </div>
    {crop || !panelVisible ? <div className="canvas-emotion-toolbar" ref={toolbar} role="toolbar" aria-label={crop ? "截取人物" : "选择人物"}>
      <button type="button" className="canvas-emotion-close" aria-label={crop ? "取消人物截取" : "关闭人物选择"} onClick={crop ? cancelCrop : onClose}>
        <X size={16} />
      </button><span className="canvas-emotion-tool-icon"><Scan size={20} /></span>
      {crop ? <><span>请选择人物截取角色参考图</span>
        <CanvasSelect ariaLabel="截取比例" options={cropOptions} value={String(ratio)} menuWidth={118} onChange={value => {
          const next = Number(value); setRatio(next); setCrop(cropToRatio(next < 0 ? 1 : next / aspectRatio));
        }} />
        <button type="button" className="canvas-emotion-action" onClick={confirmCrop}>确认</button>
      </> : <>{detectionError != null && !detecting
        ? <ErrorAlert id={detectionErrorId} variant="inline" error={detectionError} label="人物识别失败：" hint="请手动框选人物。" />
        : <span role="status">{detecting ? "正在识别人物…" : detectionMessage ?? "请选择人物进行操作"}</span>}
        <button ref={cropButton} type="button" className="canvas-emotion-action"
          aria-describedby={detectionError != null && !detecting ? detectionErrorId : undefined} onClick={beginCrop}>手动框选</button></>}
    </div> : null}
    {panelVisible ? <section className="canvas-emotion-panel" ref={panel} role="dialog" aria-label="情绪调节">
      <header>
        <button type="button" className="canvas-emotion-close" aria-label="关闭情绪调节" disabled={submitting} onClick={crop ? cancelCrop : onClose}><X size={16} /></button>
        <strong>情绪调节</strong>
        <CanvasSelect ariaLabel="情绪调节分辨率" options={resolutionOptions} value={draft.resolution} disabled={toolDisabled} menuWidth={92}
          onChange={value => { const resolution = EMOTION_RESOLUTIONS.find(item => item === value); if (resolution) save({ ...draft, resolution }); }} />
        <CanvasSelect ariaLabel="情绪调节张数" options={countOptions} value={String(draft.count)} disabled={toolDisabled} menuWidth={92}
          onChange={value => { const count = EMOTION_COUNTS.find(item => item === Number(value)); if (count) save({ ...draft, count }); }} />
        <span className="canvas-emotion-billing" tabIndex={0} aria-label="供应商计费" data-tooltip={edit
          ? `${edit.provider.displayName} · ${edit.model.displayName}，按供应商实际用量计费。` : MODEL_MISSING}><Lightning size={16} weight="fill" /></span>
        <button type="button" className="canvas-emotion-generate" aria-label={submitting ? "正在提交情绪调节" : "生成情绪调节图片"}
          aria-describedby={issue?.source === "generation" ? issueId : undefined}
          disabled={toolDisabled || !edit || !role} data-tooltip={!edit ? MODEL_MISSING : "生成情绪调节图片"}
          onClick={() => { void generate(); }}>{submitting ? <i className="canvas-emotion-spinner" /> : <ArrowUp size={20} weight="bold" />}</button>
      </header>
      <div className="canvas-emotion-roles" aria-label="角色列表">
        {draft.roles.map((entry, index) => <div key={entry.id} className="canvas-emotion-role" data-active={entry.id === role?.id}>
          <button type="button" aria-pressed={entry.id === role?.id} disabled={toolDisabled} onClick={() => setActiveId(entry.id)}>
            <RoleThumbnail image={image} box={entry.box} />角色{index + 1}
          </button>
          <button type="button" className="canvas-emotion-remove" aria-label={`移除角色${index + 1}`} disabled={toolDisabled}
            onClick={() => { save({ ...draft, roles: draft.roles.filter(item => item.id !== entry.id) }); setIssue(null); }}><X size={12} /></button>
        </div>)}
        <button ref={addButton} type="button" className="canvas-emotion-add" disabled={toolDisabled}
          onClick={() => draft.roles.length ? setConfirmation(true) : beginCrop()}><Crop size={16} />手动添加</button>
      </div>
      <EmotionMatrix value={role?.emotion ?? NEUTRAL_EMOTION} onChange={chooseEmotion} disabled={toolDisabled || !role} />
      <footer>{issue ? <ErrorAlert id={issueId} variant="inline" error={issue.error}
        summaryText={issue.summaryText} label={issue.source === "generation" && !issue.summaryText ? "提交情绪调节失败：" : undefined}
        hint={issue.summaryText ? "请重新选择原图后再试。" : issue.source === "generation"
          ? "检查原图和模型设置后再试。" : "移除一位角色后再添加。"} />
        : crop || !role ? <span>请先添加人物后再进行情绪调节和生成</span>
        : !edit ? <span role="status">{MODEL_MISSING}</span>
        : <><span>情绪定位</span><span className="canvas-emotion-name" aria-live="polite">{PORTRAIT_EMOTIONS[role.emotion]?.[0]}</span></>}</footer>
    </section> : null}
    {confirmation ? <ConfirmRoleReplacement onCancel={() => setConfirmation(false)} onConfirm={beginCrop} /> : null}
  </div>, document.body);
}
