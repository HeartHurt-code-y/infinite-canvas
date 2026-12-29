import { readFile } from "@tauri-apps/plugin-fs";
import { Fragment, useEffect, useLayoutEffect, useRef, useState, type PointerEvent, type RefObject } from "react";
import { createPortal } from "react-dom";
import { CanvasSelect } from "../../components/CanvasSelect";
import { isInsideFormField, useEscapeHandler } from "../../components/escapeArbiter";
import { placeTooltip } from "../../components/floatingLayer";
import {
  backendErrorMessage, localBase64AssetClient, pickLocalMediaFiles, toMediaSrc, type ProviderCatalogEntry,
} from "../../lib/backend";
import { formatErrorMessage } from "../../lib/errorFormat";
import { toMediaProxyUrl } from "../../lib/mediaProxy";
import { ATLASCLOUD_ADAPTER_ID } from "../../lib/providerAdapters";
import { prepareCanvasMediaSource } from "../../lib/videoLocalEdit";
import { useCanvasCommands, useCanvasStore } from "../canvas/canvasStore";
import { ElementEditDraftCard, ElementEditRecords, ElementEditToolbar, type ElementPreviewImage } from "./CanvasElementEditControls";
import type { ListFeatureAssets } from "./CanvasFeatureAssetPicker";
import type { CanvasFeatureMediaSession } from "./CanvasFeatureMediaEditor";
import { CanvasTextImagePicker } from "./CanvasTextResource";
import { findCanvasLocalEditSource, type CanvasLocalEditSource } from "./canvasDerivedImage";
import { recognizeImagePoint } from "./imagePointRecognition";
import {
  clampElementRect, compileElementEdits, drawElementMarkup, elementBrushBounds, elementCanvas, elementRect,
  elementSourceIdentity, resizeElementRect,
  ELEMENT_BOX_MIN_PX, ELEMENT_BRUSH, ELEMENT_CORNERS, ELEMENT_CORNER_LABELS, ELEMENT_EDIT_LIMIT, ELEMENT_EDIT_MODELS,
  type ElementCorner, type ElementEditDocument, type ElementEditRecord, type ElementPoint, type ElementRect,
  type ElementReference, type StartElementEdit,
} from "./imageElementEdit";
import { isImageGenerationModel, type NodeModelSelection } from "./workspaceModel";
import "./CanvasElementEditor.css";
import "./canvasElementHandles.css";

interface Props {
  readonly session: CanvasFeatureMediaSession;
  readonly providers: readonly ProviderCatalogEntry[];
  readonly imageSelection: NodeModelSelection;
  readonly recognitionSelection: NodeModelSelection;
  readonly canvasId: string;
  readonly listAssets: ListFeatureAssets;
  readonly onStart: StartElementEdit;
  readonly onClose: () => void;
}

export function CanvasElementEditor(props: Props) {
  const { session, onClose } = props;
  const [prepared, setPrepared] = useState<{ source: CanvasLocalEditSource; image: ElementPreviewImage } | null>(null);
  const [error, setError] = useState<string | null>(null);
  useEffect(() => {
    let disposed = false;
    let release: (() => Promise<void>) | undefined;
    const img = new Image();
    setPrepared(null);
    setError(null);
    void (async () => {
      const input = session.source;
      let source: CanvasLocalEditSource;
      if ("target" in input) {
        const local = await prepareCanvasMediaSource(input.target);
        if (disposed) { await local.release(); return; }
        release = local.release;
        source = { ...input, finalPath: local.path };
      } else {
        if (!input.finalPath) throw new Error("请等待原图保存完成后再编辑。");
        source = input;
      }
      const src = toMediaSrc(source.finalPath!);
      const url = toMediaProxyUrl(src) ?? src;
      img.onload = () => {
        if (!disposed && img.naturalWidth && img.naturalHeight)
          setPrepared({ source, image: { src: url, width: img.naturalWidth, height: img.naturalHeight } });
      };
      img.onerror = () => { if (!disposed) setError("无法读取图片，请重新选择原图。"); };
      img.src = url;
    })().catch(failure => { if (!disposed) setError(backendErrorMessage(failure)); });
    return () => { disposed = true; img.onload = img.onerror = null; void release?.(); };
  }, [session]);

  useEscapeHandler({ canHandle: () => !prepared, handle: onClose }, !prepared);
  return prepared ? <ElementEditor key={session.nodeKey + elementSourceIdentity(prepared.source)} {...props} {...prepared} />
    : createPortal(<div className="canvas-element-loading">
      <span role={error ? "alert" : "status"}>{error ?? "正在读取元素编辑原图…"}</span>
      <button type="button" onClick={onClose}>关闭</button>
    </div>, document.body);
}

const GUIDE = { point: "标记你想要修改的对象", box: "框选你想要修改的对象", brush: "画出你想要修改的对象" };
const MODEL_HELP = "没有可用的图生图模型。请在全局设置中启用一个，再回到这里生成。";
const modelKey = (providerId: string, modelId: string) => `${providerId}::${modelId}`;
const relativeStyle = (rect: ElementRect) => ({
  left: rect.x * 100 + "%", top: rect.y * 100 + "%", width: rect.width * 100 + "%", height: rect.height * 100 + "%",
});
const percent = (value: number) => Math.max(0, Math.min(1, value));

export function useElementAnchor(nodeKey: string, image: Pick<ElementPreviewImage, "width" | "height">, allowInert = false) {
  const [bounds, setBounds] = useState<DOMRect | null>(null);
  useLayoutEffect(() => {
    const locate = () => {
      const node = document.querySelector<HTMLElement>(`.react-flow__node[data-id="${CSS.escape(nodeKey)}"]`);
      const media = node?.querySelector<HTMLElement>(".canvas-asset-node__visual, .canvas-node-preview__media");
      const box = media?.getBoundingClientRect();
      if (!box?.width || !box.height || media?.closest(allowInert ? "[hidden]" : "[hidden],[inert]")) { setBounds(null); return; }
      const scale = Math.min(box.width / image.width, box.height / image.height);
      const width = image.width * scale, height = image.height * scale;
      const x = box.x + (box.width - width) / 2, y = box.y + (box.height - height) / 2;
      setBounds(current => current && Math.abs(current.x - x) < .1 && Math.abs(current.y - y) < .1 &&
        Math.abs(current.width - width) < .1 && Math.abs(current.height - height) < .1 ? current : new DOMRect(x, y, width, height));
    };
    locate();
    // React Flow moves nodes using transform; its changes do not fire resize events.
    const timer = window.setInterval(locate, 90);
    window.addEventListener("resize", locate);
    return () => { window.clearInterval(timer); window.removeEventListener("resize", locate); };
  }, [nodeKey, image.width, image.height, allowInert]);
  return bounds;
}

function useElementLayers(bounds: DOMRect | null, focus: ElementRect | null, cardVisible: boolean,
  stage: RefObject<HTMLDivElement | null>, toolbar: RefObject<HTMLDivElement | null>,
  panel: RefObject<HTMLDivElement | null>, card: RefObject<HTMLDivElement | null>) {
  useLayoutEffect(() => {
    const anchor = stage.current;
    if (!anchor || !bounds) return;
    const place = (layer: HTMLDivElement | null, anchorRect: DOMRect, preferAbove: boolean, gap: number) => {
      if (!layer) return;
      const { width, height } = layer.getBoundingClientRect();
      const pos = placeTooltip(anchor, { anchorRect, preferAbove, gap, measuredWidth: width, measuredHeight: height });
      layer.style.transform = `translate3d(${pos.left}px, ${pos.top}px, 0)`;
    };
    const layout = () => {
      const barAnchor = new DOMRect(bounds.x, bounds.y - 24, bounds.width, 0);
      place(toolbar.current, barAnchor, true, 26);
      panel.current?.style.setProperty("--element-records-max", `${Math.max(36, Math.min(96, window.innerHeight - bounds.bottom - 163))}px`);
      place(panel.current, bounds, false, 11);
      const popup = card.current;
      if (!popup || !focus) return;
      const { width, height } = popup.getBoundingClientRect();
      const leftEdge = bounds.x + focus.x * bounds.width;
      const rightEdge = leftEdge + focus.width * bounds.width;
      const y = bounds.y + focus.y * bounds.height;
      const variant = popup.dataset["placement"];
      const x = rightEdge + (variant === "move" ? 4 : variant === "compact" ? 2 : 0);
      const viewportWidth = document.documentElement.clientWidth;
      const left = x + width > viewportWidth - 8 && leftEdge - width >= 8 ? leftEdge - width : x;
      const top = variant === "move" ? y - 51 : Math.max(bounds.y, y - (variant === "compact" ? 50 : variant === "expanded" ? 0 : 54));
      const cardAnchor = new DOMRect(left + width / 2, Math.max(8, top), 0, 0);
      place(popup, cardAnchor, false, 0);
      // If a small window forces the card onto the records, keep both actionable.
      const p = panel.current?.getBoundingClientRect(), c = popup.getBoundingClientRect();
      if (p && c.left < p.right && c.right > p.left && c.top < p.bottom && c.bottom > p.top && p.top - height - 8 >= 8)
        place(popup, new DOMRect(cardAnchor.x, p.top, 0, 0), true, 8);
    };
    layout();
    const observer = new ResizeObserver(layout);
    for (const layer of [toolbar.current, panel.current, card.current]) if (layer) observer.observe(layer);
    window.addEventListener("resize", layout);
    return () => { observer.disconnect(); window.removeEventListener("resize", layout); };
  }, [bounds, cardVisible, focus, stage, toolbar, panel, card]);
}

type Gesture = {
  readonly id: number;
  readonly kind: "box" | "brush" | "move" | "resize";
  readonly start: ElementPoint;
  readonly bounds: DOMRect;
  readonly record: ElementEditRecord;
  readonly corner?: ElementCorner;
  readonly points?: ElementPoint[];
};

function stagePoint(event: PointerEvent<HTMLElement>, rect: DOMRect): ElementPoint {
  return { x: percent((event.clientX - rect.x) / rect.width), y: percent((event.clientY - rect.y) / rect.height) };
}

function ElementMarks({ image, bounds, records, active }: {
  readonly image: ElementPreviewImage; readonly bounds: DOMRect;
  readonly records: readonly ElementEditRecord[]; readonly active: ElementEditRecord | null;
}) {
  const { width, height } = bounds;
  const shortSide = Math.min(width, height);
  return <div className="canvas-element-marks" aria-hidden="true">
    <img src={image.src} alt="" draggable={false} />
    {[...records.filter(record => record.id !== active?.id), ...(active ? [active] : [])].map(record => {
      const { rect, target } = record;
      return <Fragment key={record.id}>
        {record.selection !== "brush" || record === active
          ? <span className={target ? "is-origin" : ""} style={relativeStyle(rect)} /> : null}
        {target ? <span style={relativeStyle(target)} /> : null}
        {target || record.selection === "brush" ? <svg viewBox={`0 0 ${width} ${height}`}>
          {target ? ELEMENT_CORNERS.map(corner => {
            const x = Number(corner.endsWith("e")), y = Number(corner.startsWith("s"));
            return <line key={corner} x1={(rect.x + x * rect.width) * width} y1={(rect.y + y * rect.height) * height}
              x2={(target.x + x * target.width) * width} y2={(target.y + y * target.height) * height} />;
          }) : record.strokes.map((points, index) => points.length === 1 ? (
            <circle key={index} cx={points[0]!.x * width} cy={points[0]!.y * height} r={record.brushSize * shortSide / 2} />
          ) : <polyline key={index} points={points.map(p => `${p.x * width},${p.y * height}`).join(" ")}
            strokeWidth={record.brushSize * shortSide} />)}
        </svg> : null}
      </Fragment>;
    })}
  </div>;
}

function ElementEditor({ session, source, image, providers, imageSelection, recognitionSelection, canvasId, listAssets, onStart, onClose }: Props & {
  readonly source: CanvasLocalEditSource;
  readonly image: ElementPreviewImage;
}) {
  const store = useCanvasStore(), commands = useCanvasCommands();
  const nodeKey = session.nodeKey;
  const identity = elementSourceIdentity(source);
  const entry = store.getState().nodesById[nodeKey];
  const saved = entry && (entry.type === "asset" || entry.type === "output" || entry.type === "gen" && entry.data.kind === "image")
    ? entry.data.elementEdits : undefined;
  const initial = saved?.version === 1 && saved.sourceIdentity === identity ? saved : undefined;
  const [records, setRecords] = useState<readonly ElementEditRecord[]>(() => initial?.records ?? []);
  const [draft, setDraft] = useState<ElementEditRecord | null>(() => initial?.draft ?? null);
  const [tool, setTool] = useState<ElementEditRecord["selection"]>(() => initial?.draft?.selection ?? "point");
  const [brushSize, setBrushSize] = useState(ELEMENT_BRUSH.initial);
  const [redo, setRedo] = useState<readonly { record: ElementEditRecord; draft: boolean }[]>([]);
  const [pointWork, setPointWork] = useState<{ point: ElementPoint; error: string | null } | null>(null);
  const [visionOverride, setVisionOverride] = useState<NodeModelSelection>();
  const [editModelKey, setEditModelKey] = useState<string>();
  const [transient, setTransient] = useState<ElementEditRecord | null>(null);
  const [referencePicker, setReferencePicker] = useState(false);
  const [referenceBusy, setReferenceBusy] = useState(false);
  const [draftError, setDraftError] = useState<string | null>(null);
  const [issue, setIssue] = useState<string | null>(null);
  const [submitError, setSubmitError] = useState<string | null>(null);
  const [submitting, setSubmitting] = useState(false);
  const bounds = useElementAnchor(nodeKey, image);
  const stage = useRef<HTMLDivElement>(null), toolbar = useRef<HTMLDivElement>(null);
  const panel = useRef<HTMLDivElement>(null), card = useRef<HTMLDivElement>(null);
  const focusedStage = useRef(false);
  const gesture = useRef<Gesture | null>(null), generation = useRef<AbortController | null>(null);
  const importing = useRef<AbortController | null>(null), recognitionToken = useRef(0);

  const editModels = providers.flatMap(({ provider, models }) => provider.enabled && !provider.paused
    ? models.filter(model => isImageGenerationModel(model) && model.operations.includes("image_to_image"))
      .map(model => ({ providerId: provider.id, modelDefinitionId: model.definitionId,
        key: modelKey(provider.id, model.definitionId), label: `${provider.displayName} · ${model.displayName}`,
        remoteId: model.remoteModelId.toLowerCase(), nativeMarkup: provider.adapterId === ATLASCLOUD_ADAPTER_ID &&
          ELEMENT_EDIT_MODELS.some(id => id === model.remoteModelId.toLowerCase()) })) : []);
  const editModel = editModels.find(model => model.key === editModelKey) ??
    editModels.find(model => model.key === modelKey(imageSelection.providerId, imageSelection.modelDefinitionId)) ??
    editModels.find(model => model.nativeMarkup && model.remoteId === ELEMENT_EDIT_MODELS[0]) ??
    editModels.find(model => model.nativeMarkup) ?? editModels[0];
  const visionModels = providers.flatMap(({ provider, models }) => provider.enabled && !provider.paused
    ? models.filter(model => model.operations.includes("text_generation"))
      .map(model => ({ providerId: provider.id, modelDefinitionId: model.definitionId, remoteId: model.remoteModelId,
        key: modelKey(provider.id, model.definitionId), label: provider.displayName + " · " + model.displayName,
        providerName: provider.displayName })) : []);
  const matchVision = (selection: NodeModelSelection | undefined) => selection && visionModels.find(model =>
    model.providerId === selection.providerId && model.modelDefinitionId === selection.modelDefinitionId);
  const vision = matchVision(visionOverride) ?? matchVision(initial?.recognitionModel) ??
    visionModels.find(model => model.remoteId === "glm-5.3-flash" && model.providerName.toLowerCase().includes("maigateway")) ??
    visionModels.find(model => model.remoteId === "glm-5.3-flash") ?? matchVision(recognitionSelection);
  const visionProviderId = vision?.providerId, visionModelId = vision?.modelDefinitionId;
  const recognizing = Boolean(pointWork && !pointWork.error);
  const editing = !!draft && records.some(record => record.id === draft.id);
  const active = transient ?? draft;
  const focus = draft ? draft.target ?? draft.rect : pointWork ? { ...pointWork.point, width: 0, height: 0 } : null;
  const showDraft = Boolean(draft && !transient && (draft.action !== "move" || draft.target));
  useElementLayers(bounds, focus, showDraft || pointWork != null, stage, toolbar, panel, card);
  useLayoutEffect(() => {
    if (!bounds || focusedStage.current) return;
    focusedStage.current = true;
    stage.current?.focus({ preventScroll: true });
  }, [bounds]);

  const persist = (nextRecords: readonly ElementEditRecord[], nextDraft: ElementEditRecord | null) => {
    const live = findCanvasLocalEditSource(store, nodeKey, source)?.owner;
    if (!live) return;
    const elementEdits: ElementEditDocument = { version: 1, sourceIdentity: identity, records: nextRecords, draft: nextDraft,
      ...(visionProviderId && visionModelId ? { recognitionModel: { providerId: visionProviderId, modelDefinitionId: visionModelId } } : {}) };
    if (live.type === "asset") commands.patchNode("asset", nodeKey, node => ({ ...node, elementEdits }));
    if (live.type === "output") commands.patchNode("output", nodeKey, node => ({ ...node, elementEdits }));
    if (live.type === "gen" && live.data.kind === "image") commands.patchNode("gen", nodeKey, node => ({ ...node, elementEdits }));
  };
  // Only committed state is written to the document; pointer previews and model loading remain local.
  const persistRef = useRef(persist);
  useLayoutEffect(() => { persistRef.current = persist; });
  useEffect(() => { if (records.length || draft || initial) persistRef.current(records, draft); },
    [records, draft, identity, visionProviderId, visionModelId, Boolean(initial)]);
  useEffect(() => {
    const previous = document.activeElement;
    return () => {
      generation.current?.abort(); importing.current?.abort(); recognitionToken.current++;
      if (previous instanceof HTMLElement && previous.isConnected && document.activeElement === document.body)
        previous.focus({ preventScroll: true });
    };
  }, []);

  function clearDraft() {
    recognitionToken.current++;
    importing.current?.abort();
    gesture.current = null;
    setTransient(null); setDraft(null); setPointWork(null); setDraftError(null); setIssue(null);
  }
  function close() {
    if (generation.current) return;
    clearDraft();
    if (records.length || draft) persist([], null);
    onClose();
  }
  useEscapeHandler({ canHandle: () => !referencePicker, handle: close }, true);
  function changeDraft(patch: Partial<ElementEditRecord>) {
    setDraft(current => current ? { ...current, ...patch } : current);
    setDraftError(null);
  }
  function undo() {
    if (generation.current) return;
    if (draft || transient || pointWork) {
      if (draft) setRedo(previous => [...previous, { record: draft, draft: true }]);
      clearDraft();
    } else {
      const last = records.at(-1);
      if (!last) return;
      setRedo(previous => [...previous, { record: last, draft: false }]);
      setRecords(records.slice(0, -1));
    }
    setSubmitError(null);
  }
  function redoEdit() {
    const next = redo.at(-1);
    if (!next || draft || transient || pointWork || generation.current) return;
    setTool(next.record.selection);
    if (next.draft) setDraft(next.record);
    else setRecords([...records, next.record]);
    setRedo(redo.slice(0, -1));
    setSubmitError(null);
  }
  function chooseTool(next: ElementEditRecord["selection"]) {
    if (next === tool) return;
    clearDraft(); setTool(next); setRedo([]); setSubmitError(null);
  }
  function fresh(selection: ElementEditRecord["selection"], rect: ElementRect, size: DOMRect): ElementEditRecord {
    return { id: crypto.randomUUID(), selection, rect, label: "选区", strokes: [], action: null, prompt: "",
      brushSize: brushSize / Math.min(size.width, size.height) };
  }
  function hasSpace() {
    if (records.length < ELEMENT_EDIT_LIMIT) return true;
    setIssue(`最多添加 ${ELEMENT_EDIT_LIMIT} 处编辑`);
    return false;
  }
  async function recognize(point: ElementPoint) {
    if (!bounds || draft || recognizing || !hasSpace()) return;
    if (!visionProviderId || !visionModelId) {
      setPointWork({ point, error: "请在全局设置中选择支持识图的提示词模型，或改用框选、画笔。" });
      return;
    }
    const token = ++recognitionToken.current;
    setPointWork({ point, error: null }); setIssue(null); setSubmitError(null);
    try {
      if (!findCanvasLocalEditSource(store, nodeKey, source)) throw new Error("原图已变化，请重新选择。");
      const path = source.finalPath!;
      const candidates = await recognizeImagePoint({ path, target: { kind: "local_file", path, mediaType: "image" } }, point, {
        canvasId, sourceNodeId: nodeKey + ":element-recognition",
        providerConnectionId: visionProviderId, modelDefinitionId: visionModelId,
      }, () => {
        if (token !== recognitionToken.current) return false;
        if (!findCanvasLocalEditSource(store, nodeKey, source)) throw new Error("原图已变化，请重新选择。");
        return true;
      });
      if (candidates == null || token !== recognitionToken.current) return;
      const [first] = candidates;
      if (!first) {
        setPointWork({ point, error: "识别模型未返回包含点击位置的选区。可以改用框选或画笔。" });
        return;
      }
      setPointWork(null);
      setDraft({ ...fresh("point", first.bbox, bounds), label: first.label, approximate: first.approximate, candidates });
      setRedo([]);
    } catch (failure) {
      if (token === recognitionToken.current) setPointWork({ point, error: `点选识别失败。\n${formatErrorMessage(failure)}` });
    }
  }

  function begin(event: PointerEvent<HTMLElement>, kind: Gesture["kind"], record?: ElementEditRecord, corner?: ElementCorner) {
    if (event.button !== 0 || generation.current || recognizing || gesture.current || !stage.current) return;
    const box = stage.current.getBoundingClientRect();
    if (!box.width || !box.height) return;
    const start = stagePoint(event, box);
    event.preventDefault(); event.stopPropagation();
    stage.current.focus({ preventScroll: true });
    setIssue(null); setSubmitError(null);
    const origin = record ?? fresh(kind === "brush" ? "brush" : "box", { ...start, width: 0, height: 0 }, box);
    gesture.current = { id: event.pointerId, kind, start, bounds: box, record: origin,
      ...(kind === "brush" ? { points: [start] } : {}), ...(corner ? { corner } : {}) };
    stage.current.setPointerCapture(event.pointerId);
  }
  function pointerDown(event: PointerEvent<HTMLDivElement>) {
    if (event.button !== 0 || submitting || recognizing || gesture.current) return;
    if (draft?.action === "move" || (event.target as Element).closest("button")) return;
    if (draft && (draft.selection !== "brush" || tool !== "brush" || draft.action)) return;
    if (!draft && !hasSpace()) return;
    if (tool === "point") {
      event.preventDefault(); event.stopPropagation();
      event.currentTarget.focus({ preventScroll: true });
      void recognize(stagePoint(event, event.currentTarget.getBoundingClientRect()));
    } else begin(event, tool, draft ?? undefined);
  }
  function updateGesture(current: Gesture, point: ElementPoint, complete: boolean): ElementEditRecord {
    const { kind, record, start, bounds: size } = current;
    if (kind === "box") return { ...record, rect: elementRect(start, point) };
    if (kind === "brush") {
      const points = current.points!;
      const last = points.at(-1)!;
      if (Math.hypot((point.x - last.x) * size.width, (point.y - last.y) * size.height) >= .8) points.push(point);
      const stroke = [...points];
      if (complete && stroke.length > 2) stroke.push(stroke[0]!);
      const strokes = [...record.strokes, stroke];
      return { ...record, strokes, rect: elementBrushBounds(strokes, record.brushSize, size) };
    }
    const origin = record.target ?? record.rect;
    if (kind === "resize" && current.corner) {
      const resized = resizeElementRect(origin, point, current.corner, size);
      return record.target ? { ...record, target: resized } : { ...record, rect: resized, approximate: undefined };
    }
    return { ...record, target: clampElementRect({ ...origin, x: origin.x + point.x - start.x, y: origin.y + point.y - start.y }) };
  }
  function pointerMove(event: PointerEvent<HTMLDivElement>) {
    const current = gesture.current;
    if (!current || current.id !== event.pointerId) return;
    setTransient(updateGesture(current, stagePoint(event, current.bounds), false));
  }
  function finishGesture(event: PointerEvent<HTMLDivElement>, cancelled = false) {
    const current = gesture.current;
    if (!current || current.id !== event.pointerId) return;
    gesture.current = null; setTransient(null);
    if (cancelled) return;
    const point = stagePoint(event, current.bounds);
    const result = updateGesture(current, point, true);
    if (current.kind === "box" && (result.rect.width * current.bounds.width < ELEMENT_BOX_MIN_PX ||
      result.rect.height * current.bounds.height < ELEMENT_BOX_MIN_PX)) {
      setIssue("选区太小，请扩大标记范围");
      return;
    }
    if (current.kind === "move" && !current.record.target &&
      Math.hypot((point.x - current.start.x) * current.bounds.width, (point.y - current.start.y) * current.bounds.height) < 2) return;
    setDraft(result); setRedo([]); setDraftError(null);
  }

  function saveDraft() {
    if (!draft || !draft.action || referenceBusy) return;
    const prompt = draft.prompt.trim();
    if (draft.action === "modify" && !prompt) { setDraftError("请输入修改描述"); return; }
    if (draft.action === "move" && !draft.target) { setDraftError("请选择移动目标位置"); return; }
    const record = { ...draft, prompt };
    setRecords(editing ? records.map(item => item.id === record.id ? record : item) : [...records, record]);
    clearDraft(); setRedo([]); setSubmitError(null);
    stage.current?.focus({ preventScroll: true });
  }
  function editRecord(record: ElementEditRecord) {
    if (draft || submitting) return;
    setDraft(record); setTool(record.selection); setRedo([]); setSubmitError(null);
  }
  function removeRecord(id: string) {
    setRecords(current => current.filter(item => item.id !== id));
    clearDraft(); setRedo([]); setSubmitError(null);
    stage.current?.focus({ preventScroll: true });
  }
  function attachReference(draftId: string, reference: ElementReference) {
    setDraft(current => current?.id === draftId && current.action === "modify" ? { ...current, reference } : current);
    setDraftError(null);
  }
  async function uploadReference() {
    if (!draft || importing.current) return;
    const { id } = draft;
    const controller = new AbortController();
    importing.current = controller;
    setReferenceBusy(true);
    try {
      const [path] = await pickLocalMediaFiles(["image"], { multiple: false, title: "选择参考图片" });
      if (!path || controller.signal.aborted) return;
      const asset = await localBase64AssetClient.importAsset({ localPath: path });
      controller.signal.throwIfAborted();
      if (asset.mediaType !== "image") throw new Error("请选择图片作为参考图。");
      attachReference(id, { name: asset.name, target: { kind: "local_base64_asset", assetId: asset.id, mediaType: "image" } });
    } catch (failure) {
      if (!controller.signal.aborted) setDraftError(backendErrorMessage(failure));
    } finally {
      if (importing.current === controller) { importing.current = null; setReferenceBusy(false); }
    }
  }
  async function submit() {
    if (generation.current || draft || !editModel || !records.length) return;
    const controller = new AbortController();
    generation.current = controller;
    setSubmitting(true); setIssue(null); setSubmitError(null);
    try {
      if (!findCanvasLocalEditSource(store, nodeKey, source)) throw new Error("原图已变化，请关闭后重新编辑。");
      const compiled = compileElementEdits(records, editModel.nativeMarkup);
      const bytes = await readFile(source.finalPath!);
      controller.signal.throwIfAborted();
      const bitmap = await createImageBitmap(new Blob([new Uint8Array(bytes)]));
      try {
        controller.signal.throwIfAborted();
        const scale = Math.min(1, Math.sqrt(16_777_216 / (bitmap.width * bitmap.height)));
        const original = elementCanvas(Math.max(1, Math.round(bitmap.width * scale)), Math.max(1, Math.round(bitmap.height * scale)));
        original.drawImage(bitmap, 0, 0, original.canvas.width, original.canvas.height);
        const markup = elementCanvas(original.canvas.width, original.canvas.height);
        drawElementMarkup(markup, records);
        if (!editModel.nativeMarkup) original.drawImage(markup.canvas, 0, 0);
        const document: ElementEditDocument = { version: 1, sourceIdentity: identity, records, draft: null,
          ...(visionProviderId && visionModelId ? { recognitionModel: { providerId: visionProviderId, modelDefinitionId: visionModelId } } : {}) };
        await onStart(nodeKey, source, { document, providerId: editModel.providerId, modelDefinitionId: editModel.modelDefinitionId,
          image: original.canvas, markup: editModel.nativeMarkup ? markup.canvas : undefined, ...compiled, signal: controller.signal });
        if (!controller.signal.aborted) onClose();
      } finally { bitmap.close(); }
    } catch (failure) {
      if (!controller.signal.aborted) setSubmitError(backendErrorMessage(failure));
    } finally {
      generation.current = null;
      if (!controller.signal.aborted) setSubmitting(false);
    }
  }

  const selection = active?.target ?? active?.rect;
  const moving = draft?.action === "move";
  const blocked = records.length && !editModel ? MODEL_HELP : null;
  return createPortal(<div className="canvas-element-editor" data-element-editor="" onPointerDown={event => event.stopPropagation()}
    onMouseDown={event => event.stopPropagation()} onClick={event => event.stopPropagation()} onDoubleClick={event => event.stopPropagation()}
    onKeyDown={event => {
      if (event.defaultPrevented || event.nativeEvent.isComposing || event.keyCode === 229 || isInsideFormField(event.target)) return;
      const key = event.key.toLowerCase();
      if ((event.ctrlKey || event.metaKey) && (key === "z" || key === "y")) {
        event.preventDefault(); event.stopPropagation();
        if (event.shiftKey || key === "y") redoEdit(); else undo();
      }
    }}>
    {bounds ? <>
      <div ref={stage} className={`canvas-element-stage nodrag nopan nowheel tool-${tool}`} role="group" aria-label="元素编辑画布"
        tabIndex={0} style={{ left: bounds.x, top: bounds.y, width: bounds.width, height: bounds.height }}
        onPointerDown={pointerDown} onPointerMove={pointerMove} onPointerUp={finishGesture}
        onPointerCancel={event => finishGesture(event, true)} onLostPointerCapture={event => finishGesture(event, true)}
        onKeyDown={event => {
          if (event.nativeEvent.isComposing || event.keyCode === 229 || event.defaultPrevented || submitting) return;
          if (event.target === event.currentTarget && event.key === "Enter") {
            event.preventDefault(); event.stopPropagation();
            if (!draft && tool === "point") void recognize({ x: .5, y: .5 });
            else if (!draft && tool === "box" && hasSpace()) setDraft(fresh("box", { x: .3, y: .3, width: .4, height: .4 }, bounds));
            else if (draft?.action) saveDraft();
          } else if (draft && draft.selection !== "brush" && event.key.startsWith("Arrow")) {
            const rect = draft.target ?? draft.rect, step = event.shiftKey ? .05 : .01;
            const dx = event.key === "ArrowRight" ? step : event.key === "ArrowLeft" ? -step : 0;
            const dy = event.key === "ArrowDown" ? step : event.key === "ArrowUp" ? -step : 0;
            const handle = event.target instanceof HTMLElement ? event.target.dataset["elementCorner"] : undefined;
            const corner = ELEMENT_CORNERS.find(value => value === handle);
            event.preventDefault(); event.stopPropagation();
            if (corner) {
              const point = { x: rect.x + (corner.endsWith("e") ? rect.width : 0) + dx,
                y: rect.y + (corner.startsWith("s") ? rect.height : 0) + dy };
              const next = resizeElementRect(rect, point, corner, bounds);
              changeDraft(moving ? { target: next } : { rect: next, approximate: undefined });
            } else {
              const next = clampElementRect({ ...rect, x: rect.x + dx, y: rect.y + dy });
              changeDraft(moving ? { target: next } : { rect: next });
            }
          }
        }}>
        <ElementMarks image={image} bounds={bounds} records={records} active={active} />
        {!records.length && !active && !pointWork ? <div className="canvas-element-stage__guide"><span>{GUIDE[tool]}</span></div> : null}
        {pointWork ? <span className="canvas-element-stage__point" style={{ left: pointWork.point.x * 100 + "%", top: pointWork.point.y * 100 + "%" }} /> : null}
        {issue ? <div className="canvas-element-stage__issue" role="status">{issue}</div> : null}
        {selection && draft ? <div className="canvas-element-selection" style={relativeStyle(selection)}>
          {moving ? <button type="button" className="canvas-element-selection__move" aria-label="拖动对象到想要的位置"
            onPointerDown={event => begin(event, "move", draft)}>
            {!draft.target && !transient ? <span>拖动对象到想要的位置</span> : null}
          </button> : null}
          {ELEMENT_CORNERS.map(corner => (moving ? draft.target : draft.selection === "point") ? <button type="button" key={corner}
            className={`canvas-element-handle handle-${corner}`} data-element-corner={corner}
            aria-label={`调整${moving ? "移动目标" : "选区"}${ELEMENT_CORNER_LABELS[corner]}角`}
            onPointerDown={event => begin(event, "resize", draft, corner)}><span /></button>
            : <span key={corner} className={`canvas-element-handle handle-${corner}`} aria-hidden="true"><span /></span>)}
        </div> : null}
      </div>
      <ElementEditToolbar layerRef={toolbar} tool={tool} brushSize={brushSize} canUndo={!!(draft || pointWork || records.length)}
        busy={submitting} onTool={chooseTool} onUndo={undo} onClose={close} onBrushSize={size => {
          setBrushSize(size);
          if (draft?.selection === "brush") {
            const ratio = size / Math.min(bounds.width, bounds.height);
            changeDraft({ brushSize: ratio, rect: elementBrushBounds(draft.strokes, ratio, bounds) });
          }
        }} />
      <ElementEditRecords layerRef={panel} image={image} records={records} submitting={submitting}
        draftActive={!!(draft || transient || pointWork)} issue={blocked ?? submitError} failed={!blocked && !!submitError}
        modelPicker={editModel ? <CanvasSelect ariaLabel="元素编辑生成模型" value={editModel.key}
          options={editModels.map(({ key, label }) => ({ value: key, label }))}
          searchable menuWidth={350} preferAbove disabled={submitting} onChange={key => { setEditModelKey(key); setSubmitError(null); }} /> : null}
        onClose={close} onEdit={editRecord} onDelete={removeRecord} onGenerate={() => void submit()} />
      {showDraft && draft ? <ElementEditDraftCard layerRef={card} image={image} draft={draft} editing={editing}
        error={draftError} referenceBusy={referenceBusy} onPrompt={prompt => changeDraft({ prompt })}
        onAction={action => changeDraft({ action, ...(action === "move" ? { target: undefined, reference: undefined } : {}) })}
        onCandidate={index => {
          const candidate = draft.candidates?.[index];
          if (candidate) changeDraft({ label: candidate.label, rect: candidate.bbox, approximate: candidate.approximate });
        }}
        onSave={saveDraft} onDelete={() => removeRecord(draft.id)} onLocal={() => void uploadReference()}
        onHistory={() => setReferencePicker(true)} onRemoveReference={() => changeDraft({ reference: undefined })} />
      : pointWork ? <div ref={card} className="canvas-element-popup canvas-element-float canvas-element-popup__status" data-placement="actions">
        {recognizing ? <span role="status"><span className="canvas-element-spinner" />识别中...</span> : <>
          <span role="alert">{pointWork.error}</span>
          {visionModels.length ? <CanvasSelect ariaLabel="更换识别模型" value={vision?.key ?? ""}
            options={visionModels.map(model => ({ value: model.key, label: model.label }))} menuWidth={272}
            onChange={key => setVisionOverride(visionModels.find(model => model.key === key))} /> : null}
          <div className="canvas-element-popup__recovery">
            <button type="button" onClick={clearDraft}>取消</button>
            {vision ? <button type="button" onClick={() => void recognize(pointWork.point)}>重试</button> : null}
          </div>
        </>}
      </div> : null}
    </> : <div className="canvas-element-loading"><span role="status">原图不在当前视口</span><button type="button" onClick={close}>关闭</button></div>}
    {referencePicker && draft ? <CanvasTextImagePicker historyOnly historyCanvasId={canvasId}
      targets={[]} listAssets={listAssets} hasCloud={false} onBack={() => setReferencePicker(false)}
      onChoose={() => {}} onChooseAsset={() => {}}
      onChooseFile={async (path, signal) => {
        if (!path) return;
        signal.throwIfAborted();
        const name = path.split(/[\\/]/).at(-1) ?? "参考图";
        attachReference(draft.id, { name, target: { kind: "local_file", path, mediaType: "image" }, previewUrl: toMediaSrc(path) });
        setReferencePicker(false);
      }} /> : null}
  </div>, document.body);
}
