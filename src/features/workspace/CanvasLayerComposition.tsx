import { useEffect, useRef, useState, type PointerEvent } from "react";
import { ArrowDown, ArrowUp, Eye, EyeOff } from "lucide-react";
import { ErrorAlert } from "../../components/ErrorAlert";
import { generationClient } from "../../lib/backend";
import { toast } from "../../lib/toast";
import { useCanvasCommands, useCanvasStore } from "../canvas/canvasStore";
import { saveCanvasDerivedImage } from "./canvasDerivedImage";
import { CanvasToolDialog } from "./CanvasToolDialog";
import { canvasToolStorage } from "./canvasToolStorage";
import { boxFromLayer, readLayerImage } from "./openingLayers";
import { imageLayerInfo } from "./imageNodeResults";
import type { OutputNodeData } from "./workspaceModel";
import "./CanvasLayerComposition.css";

interface LayerImage {
  readonly name: string;
  readonly image: HTMLImageElement;
  readonly width: number;
  readonly height: number;
}

interface LayerEdit {
  readonly id: string;
  readonly x: number;
  readonly y: number;
  readonly scale: number;
  readonly rotation: number;
  readonly blur: number;
  readonly opacity: number;
  readonly visible: boolean;
}

interface Composition {
  readonly width: number;
  readonly height: number;
  readonly sources: ReadonlyMap<string, LayerImage>;
  readonly defaults: readonly LayerEdit[];
  readonly missingPlacement: boolean;
}

interface SavedComposition {
  readonly id: string;
  readonly layers: readonly LayerEdit[];
}

async function loadComposition(taskId: string, signal: AbortSignal): Promise<Composition> {
  const task = await generationClient.getProgress(taskId);
  signal.throwIfAborted();
  const entries = task.results.flatMap(record => {
    const meta = imageLayerInfo(record.source);
    return meta ? [{ record, meta, z: meta.zIndex }] : [];
  }).sort((a, b) => a.z - b.z);
  if (!entries.length || entries.some(({ record }) => record.saveStatus !== "succeeded" || !record.finalPath)) {
    throw new Error("图层尚未全部保存。请在生成历史确认任务产物后重试。");
  }
  const decoded = await Promise.all(entries.map(async entry => ({ ...entry, image: await readLayerImage(entry.record.finalPath!, signal) })));
  const base = decoded.find(entry => entry.z === 0) ?? decoded.reduce((largest, entry) =>
    entry.image.naturalWidth * entry.image.naturalHeight > largest.image.naturalWidth * largest.image.naturalHeight ? entry : largest);
  const { naturalWidth: width, naturalHeight: height } = base.image;
  let missingPlacement = false;
  const sources = new Map<string, LayerImage>();
  const defaults = decoded.map(({ record, image, meta, z }): LayerEdit => {
    const id = taskId + "#" + record.resultIndex;
    const full = image.naturalWidth === width && image.naturalHeight === height;
    const bounds = full ? { x: 0, y: 0, width: 1, height: 1 } : boxFromLayer(meta.boundingBox, width, height);
    if (!bounds) missingPlacement = true;
    const layerWidth = bounds?.width ?? Math.min(1, image.naturalWidth / width);
    const layerHeight = bounds?.height ?? Math.min(1, image.naturalHeight / height);
    sources.set(id, { name: typeof meta.name === "string" && meta.name ? meta.name : z === 0 ? "底图" : "图层 " + z,
      image, width: layerWidth, height: layerHeight });
    return { id, x: (bounds?.x ?? (1 - layerWidth) / 2) + layerWidth / 2,
      y: (bounds?.y ?? (1 - layerHeight) / 2) + layerHeight / 2,
      scale: 1, rotation: 0, blur: 0, opacity: 1, visible: true };
  });
  return { width, height, sources, defaults, missingPlacement };
}

function paint(canvas: HTMLCanvasElement, composition: Composition, layers: readonly LayerEdit[], maximum: number) {
  const factor = Math.min(1, maximum / Math.max(composition.width, composition.height));
  const width = Math.max(1, Math.round(composition.width * factor));
  const height = Math.max(1, Math.round(composition.height * factor));
  if (canvas.width !== width) canvas.width = width;
  if (canvas.height !== height) canvas.height = height;
  const context = canvas.getContext("2d");
  if (!context) throw new Error("无法合成图层。");
  context.clearRect(0, 0, width, height);
  for (const layer of layers) {
    const source = composition.sources.get(layer.id);
    if (!source || !layer.visible) continue;
    const w = width * source.width * layer.scale;
    const h = height * source.height * layer.scale;
    context.save();
    context.translate(width * layer.x, height * layer.y);
    context.rotate(layer.rotation * Math.PI / 180);
    context.globalAlpha = layer.opacity;
    if (layer.blur > 0) context.filter = "blur(" + (layer.blur * Math.min(width, height) / 1000) + "px)";
    context.drawImage(source.image, -w / 2, -h / 2, w, h);
    context.restore();
  }
}

const clampPosition = (value: number) => Math.max(-1, Math.min(2, value));
const adjusters = [
  { key: "x", label: "水平位置", min: -100, max: 200, step: .1, factor: 100, unit: "%" },
  { key: "y", label: "垂直位置", min: -100, max: 200, step: .1, factor: 100, unit: "%" },
  { key: "scale", label: "缩放", min: 5, max: 350, step: 1, factor: 100, unit: "%" },
  { key: "rotation", label: "旋转", min: -180, max: 180, step: 1, factor: 1, unit: "°" },
  { key: "blur", label: "景深模糊", min: 0, max: 30, step: .5, factor: 1, unit: "" },
  { key: "opacity", label: "不透明度", min: 0, max: 100, step: 1, factor: 100, unit: "%" },
] as const;

export function CanvasLayerComposition({ canvasId, nodeKey, source, onSaved, onClose }: {
  readonly canvasId: string;
  readonly nodeKey: string;
  readonly source: OutputNodeData;
  readonly onSaved: () => void;
  readonly onClose: () => void;
}) {
  const { taskId } = source;
  const store = useCanvasStore();
  const commands = useCanvasCommands();
  const id = canvasId + "/" + taskId;
  const [composition, setComposition] = useState<Composition | null>(null);
  const [layers, setLayers] = useState<readonly LayerEdit[]>([]);
  const [selectedId, setSelectedId] = useState<string>();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<unknown>(null);
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const operation = useRef<AbortController | null>(null);
  const drag = useRef<{ pointer: number; left: number; top: number; layer: LayerEdit; width: number; height: number } | null>(null);

  useEffect(() => {
    const controller = new AbortController();
    void Promise.all([loadComposition(taskId, controller.signal),
      canvasToolStorage<SavedComposition | undefined>("layerCompositions", "readonly", store => store.get(id))])
      .then(([source, saved]) => {
        if (controller.signal.aborted) return;
        const edits = saved?.layers.filter(layer => source.sources.has(layer.id)) ?? [];
        const complete = [...edits, ...source.defaults.filter(layer => !edits.some(edit => edit.id === layer.id))];
        setComposition(source);
        setLayers(complete);
        setSelectedId(complete.at(-1)?.id);
      }).catch(failure => { if (!controller.signal.aborted) setError(failure); });
    return () => { controller.abort(); operation.current?.abort(); };
  }, [id, taskId]);

  useEffect(() => {
    if (composition && canvasRef.current) paint(canvasRef.current, composition, layers, 1080);
  }, [composition, layers]);

  const selected = layers.find(layer => layer.id === selectedId);
  const index = layers.findIndex(layer => layer.id === selectedId);
  function update(id: string, changes: Partial<LayerEdit>) {
    setLayers(current => current.map(layer => layer.id === id ? { ...layer, ...changes } : layer));
  }
  function reorder(direction: -1 | 1) {
    setLayers(current => {
      if (index < 0 || !current[index + direction]) return current;
      const next = [...current];
      [next[index], next[index + direction]] = [next[index + direction]!, next[index]!];
      return next;
    });
  }
  function move(event: PointerEvent<HTMLCanvasElement>) {
    const current = drag.current;
    if (current?.pointer !== event.pointerId) return;
    update(current.layer.id, {
      x: clampPosition(current.layer.x + (event.clientX - current.left) / current.width),
      y: clampPosition(current.layer.y + (event.clientY - current.top) / current.height),
    });
  }
  async function save(send: boolean) {
    if (!composition || operation.current) return;
    const controller = new AbortController();
    operation.current = controller;
    setBusy(true); setError(null);
    try {
      await canvasToolStorage("layerCompositions", "readwrite", store => store.put({ id, layers } satisfies SavedComposition));
      controller.signal.throwIfAborted();
      if (send) {
        const result = document.createElement("canvas");
        paint(result, composition, layers, Infinity);
        await saveCanvasDerivedImage({ canvas: result, name: "图层合成", store, commands, nodeKey, output: source, signal: controller.signal });
        onSaved();
        toast.success("合成图已添加到画布");
        onClose();
      } else toast.success("图层编辑已保存");
    } catch (failure) {
      if (!controller.signal.aborted) setError(failure);
    } finally {
      operation.current = null;
      if (!controller.signal.aborted) setBusy(false);
    }
  }
  return <CanvasToolDialog title="图层编辑" wide busy={busy} onClose={onClose}>
    <div className="canvas-tool-stack">
      {error ? <ErrorAlert error={error} label="图层编辑失败" /> : null}
      {!composition && !error ? <p role="status">正在读取分离图层…</p> : null}
      {composition && <>
        {composition.missingPlacement && <p className="canvas-tool-muted">部分图层缺少原始坐标，已居中放置，可以手动调整。</p>}
        <div className="layer-composition">
          <div className="layer-composition__stage">
            <canvas ref={canvasRef} role="img" aria-label="图层合成预览" onPointerDown={event => {
              if (!selected?.visible || event.button !== 0 || busy) return;
              const bounds = event.currentTarget.getBoundingClientRect();
              drag.current = { pointer: event.pointerId, left: event.clientX, top: event.clientY, layer: selected, width: bounds.width, height: bounds.height };
              event.currentTarget.setPointerCapture(event.pointerId);
            }} onPointerMove={move} onLostPointerCapture={() => { drag.current = null; }} />
          </div>
          <div className="canvas-tool-stack">
            <ul className="layer-composition__layers" aria-label="图层">
              {[...layers].reverse().map(layer => {
                const name = composition.sources.get(layer.id)?.name ?? layer.id;
                return <li key={layer.id}>
                  <button type="button" aria-pressed={layer.id === selectedId} disabled={busy} onClick={() => setSelectedId(layer.id)}>{name}</button>
                  <button type="button" aria-label={(layer.visible ? "隐藏 " : "显示 ") + name} disabled={busy}
                    onClick={() => update(layer.id, { visible: !layer.visible })}>{layer.visible ? <Eye size={16} aria-hidden /> : <EyeOff size={16} aria-hidden />}</button>
                </li>;
              })}
            </ul>
            {!!selected && <div className="canvas-tool-stack canvas-tool-pane">
              <div className="canvas-tool-bar">
                <button type="button" disabled={busy || index >= layers.length - 1} onClick={() => reorder(1)}><ArrowUp size={14} aria-hidden />上移</button>
                <button type="button" disabled={busy || index <= 0} onClick={() => reorder(-1)}><ArrowDown size={14} aria-hidden />下移</button>
              </div>
              {adjusters.map(item => <label className="layer-composition__adjustment" key={item.key}>
                <span>{item.label} <output>{Number((selected[item.key] * item.factor).toFixed(1))}{item.unit}</output></span>
                <input type="range" disabled={busy} min={item.min} max={item.max} step={item.step}
                  value={selected[item.key] * item.factor} onChange={event => update(selected.id, { [item.key]: event.target.valueAsNumber / item.factor })} />
              </label>)}
              <button type="button" disabled={busy} onClick={() => update(selected.id, composition.defaults.find(layer => layer.id === selected.id) ?? {})}>重置当前图层</button>
            </div>}
          </div>
        </div>
        <div className="canvas-tool-actions">
          <button type="button" disabled={busy} onClick={() => void save(false)}>保存布局</button>
          <button type="button" data-primary disabled={busy || !layers.some(layer => layer.visible && layer.opacity > 0)}
            onClick={() => void save(true)}>合成到画布</button>
        </div>
      </>}
    </div>
  </CanvasToolDialog>;
}
