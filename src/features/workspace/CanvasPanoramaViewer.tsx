import { useCallback, useEffect, useId, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { useModalFocusTrap } from "../../components/useModalFocusTrap";
import { backendErrorMessage } from "../../lib/backend";
import { toast } from "../../lib/toast";
import { useCanvasCommands, useCanvasStore } from "../canvas/canvasStore";
import { saveCanvasDerivedImages, type CanvasLocalEditSource } from "./canvasDerivedImage";
import { LibTVMediaIcon, type LibTVMediaIconName } from "./LibTVMediaIcon";
import { createPanoramaViewport, DEFAULT_PANORAMA_VIEW, type PanoramaView, type PanoramaViewport } from "./panoramaViewport";
import { assetNodeDimensions, createImageNodeConfig, genNodeDimensions, genNodeKey, nearestAvailableNodePosition, type NodeModelSelection } from "./workspaceModel";
import "./CanvasPanoramaViewer.css";

export interface CanvasPanoramaViewerProps {
  readonly nodeKey: string;
  readonly src: string;
  readonly name: string;
  readonly source: CanvasLocalEditSource | null;
  readonly modelSelection?: NodeModelSelection | undefined;
  readonly onClose?: (() => void) | undefined;
}

export function CanvasPanoramaViewer({ nodeKey, src, name, source, modelSelection, onClose }: CanvasPanoramaViewerProps) {
  const store = useCanvasStore();
  const commands = useCanvasCommands();
  const [host, setHost] = useState<HTMLDivElement | null>(null);
  const viewport = useRef<PanoramaViewport | null>(null);
  const view = useRef<PanoramaView>({ ...DEFAULT_PANORAMA_VIEW });
  const [fullscreen, setFullscreen] = useState(!!onClose);
  const [flat, setFlat] = useState(false);
  const [grid, setGrid] = useState(false);
  const [help, setHelp] = useState(false);
  const [ready, setReady] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [retry, setRetry] = useState(0);
  const [saving, setSaving] = useState(false);
  const pending = useRef<AbortController | null>(null);
  const surface = useRef<HTMLDivElement>(null);
  const titleId = useId(), hintId = useId();
  const closeFullscreen = useCallback(() => { if (onClose) onClose(); else setFullscreen(false); }, [onClose]);
  const trap = useModalFocusTrap({ active: fullscreen, onEscape: closeFullscreen, initialFocusRef: surface });
  const update = useCallback((next: PanoramaView) => {
    view.current = { yaw: next.yaw % 360, pitch: Math.max(-89, Math.min(89, next.pitch)), fov: Math.max(30, Math.min(110, next.fov)) };
    viewport.current?.view(view.current);
    if (surface.current) { surface.current.dataset["yaw"] = String(view.current.yaw); surface.current.dataset["pitch"] = String(view.current.pitch); surface.current.dataset["fov"] = String(view.current.fov); }
  }, []);
  useEffect(() => {
    if (!host || flat) return;
    let alive = true;
    setReady(false); setError(null);
    try {
      viewport.current = createPanoramaViewport(host, src, view.current,
        (width, height) => { if (alive) { setReady(true); host.dataset["sourceWidth"] = String(width); host.dataset["sourceHeight"] = String(height); } },
        failure => { if (alive) { setError(failure.message); setReady(false); } });
    } catch (failure) { setError(backendErrorMessage(failure)); }
    return () => { alive = false; viewport.current?.dispose(); viewport.current = null; };
  }, [host, src, flat, retry]);
  useEffect(() => () => pending.current?.abort(), []);
  useEffect(() => {
    const element = surface.current;
    if (!element || flat) return;
    let dragging: { id: number; x: number; y: number; view: PanoramaView } | null = null;
    const down = (event: PointerEvent) => {
      if (event.button !== 0 || (event.target as Element).closest("button")) return;
      event.preventDefault(); event.stopPropagation(); element.focus({ preventScroll: true });
      dragging = { id: event.pointerId, x: event.clientX, y: event.clientY, view: { ...view.current } };
      element.setPointerCapture(event.pointerId);
    };
    const move = (event: PointerEvent) => {
      if (!dragging || event.pointerId !== dragging.id) return;
      const rect = element.getBoundingClientRect();
      const gain = view.current.fov / Math.max(1, rect.height);
      update({ ...dragging.view, yaw: dragging.view.yaw - (event.clientX - dragging.x) * gain,
        pitch: dragging.view.pitch + (event.clientY - dragging.y) * gain });
    };
    const up = () => { dragging = null; };
    const wheel = (event: WheelEvent) => { event.preventDefault(); event.stopPropagation(); update({ ...view.current, fov: view.current.fov + Math.sign(event.deltaY) * 4 }); };
    element.addEventListener("pointerdown", down); element.addEventListener("pointermove", move);
    element.addEventListener("pointerup", up); element.addEventListener("pointercancel", up); element.addEventListener("lostpointercapture", up);
    element.addEventListener("wheel", wheel, { passive: false });
    return () => { element.removeEventListener("pointerdown", down); element.removeEventListener("pointermove", move); element.removeEventListener("pointerup", up);
      element.removeEventListener("pointercancel", up); element.removeEventListener("lostpointercapture", up); element.removeEventListener("wheel", wheel); };
  }, [host, flat, update]);

  const capture = async (count: 1 | 4 | 12) => {
    if (!source?.finalPath || pending.current || !viewport.current) return;
    const controller = new AbortController(); pending.current = controller;
    setSaving(true); setError(null);
    try {
      const images = viewport.current.capture(count).map((image, index) => ({ canvas: image.canvas,
        name: count === 1 ? name + " · 当前视角" : name + " · " + Math.round(image.yaw) + "° · " + (index + 1) }));
      const keys = await saveCanvasDerivedImages({ images, store, commands, nodeKey, output: source, signal: controller.signal,
        columns: count === 12 ? 4 : count === 4 ? 2 : 1 });
      controller.signal.throwIfAborted();
      // Each captured image remains an ordinary canvas reference, ready for editing/generation.
      if (modelSelection?.providerId && modelSelection.modelDefinitionId) {
        const state = store.getState();
        const occupied = Object.values(state.nodesById).map(entry => ({ x: entry.data.x, y: entry.data.y,
          ...(entry.type === "asset" ? assetNodeDimensions(entry.data) : entry.data.measured ?? { width: 622, height: 400 }) }));
        const nodes = keys.flatMap(key => {
          const asset = state.nodesById[key]; if (asset?.type !== "asset") return [];
          const position = nearestAvailableNodePosition({ x: asset.data.x, y: asset.data.y + assetNodeDimensions(asset.data).height + 24,
            ...genNodeDimensions("image") }, occupied);
          occupied.push({ ...position, ...genNodeDimensions("image") });
          return [{ type: "gen" as const, data: { key: genNodeKey(), kind: "image" as const, name: asset.data.name,
            ...position, config: createImageNodeConfig(modelSelection, true) }, fromKey: key }];
        });
        if (commands.insertSubgraph(nodes.map(({ type, data }) => ({ type, data })), nodes.map(({ data, fromKey }) => ({ id: fromKey + "->" + data.key, fromKey, toKey: data.key }))) !== "applied")
          throw new Error("截图已保存到画布，生成节点未能创建，请从截图节点继续创建。");
        if (count > 1) {
          const id = "panorama-group-" + crypto.randomUUID();
          commands.groupNodes([...keys, ...nodes.map(node => node.data.key)], id,
            { group: { id, name: `全景截图 · ${count} 个视角` }, positions: [] });
        }
      }
      toast.success(`${keys.length} 个视角已保存到素材库并放回画布`);
    } catch (failure) { if (!controller.signal.aborted) setError(backendErrorMessage(failure)); }
    finally {
      if (!controller.signal.aborted) { setSaving(false); surface.current?.focus({ preventScroll: true }); }
      pending.current = null;
    }
  };
  const control = (label: string, icon: LibTVMediaIconName, action: () => void, disabled = false, pressed?: boolean) =>
    <button type="button" aria-label={label} data-tooltip={label} aria-pressed={pressed} disabled={disabled} onClick={action}><LibTVMediaIcon name={icon} size={16} /></button>;
  const content = <section ref={trap.ref} {...(fullscreen ? trap.containerProps : {})} className={`canvas-panorama${fullscreen ? " canvas-panorama--fullscreen" : ""}`}
    role={fullscreen ? "dialog" : "region"} aria-modal={fullscreen || undefined} aria-labelledby={titleId}
    onPointerDown={event => event.stopPropagation()} onMouseDown={event => event.stopPropagation()} onClick={event => event.stopPropagation()}
    onDoubleClick={event => event.stopPropagation()}>
    <h2 id={titleId} className={fullscreen ? "canvas-panorama__title" : "sr-only"}>{name} · 720° 全景</h2>
    <div ref={surface} className="canvas-panorama__surface nodrag nopan nowheel" tabIndex={0} role="group" aria-label="全景视角" aria-describedby={hintId}
      onKeyDown={event => {
        if (event.nativeEvent.isComposing || event.keyCode === 229 || event.ctrlKey || event.metaKey || event.altKey) return;
        const key = event.key.toLowerCase();
        const step = event.shiftKey ? 10 : 3;
        if (["arrowleft", "arrowright", "arrowup", "arrowdown", "w", "a", "s", "d", "q", "e", "+", "-", "=", "r", "home"].includes(key)) {
          event.preventDefault(); event.stopPropagation();
          if (key === "r" || key === "home") update({ ...DEFAULT_PANORAMA_VIEW });
          else update({ yaw: view.current.yaw + (["arrowleft", "a"].includes(key) ? -step : ["arrowright", "d"].includes(key) ? step : 0),
            pitch: view.current.pitch + (["arrowup", "w"].includes(key) ? step : ["arrowdown", "s"].includes(key) ? -step : 0),
            fov: view.current.fov + (["q", "+", "="].includes(key) ? -step : ["e", "-"].includes(key) ? step : 0) });
        } else if (event.key === "Escape" && !fullscreen) { event.preventDefault(); event.stopPropagation(); setFlat(true); }
      }}>
      {flat ? <img src={src} alt={name + "等距柱状全景原图"} draggable={false} /> : <div ref={setHost} className="canvas-panorama__renderer" />}
      {!flat && !ready && !error ? <span className="canvas-panorama__loading" role="status">正在载入全景图…</span> : null}
      {grid && !flat ? <div className="canvas-panorama__grid" aria-hidden="true"><i /><i /><i /><i /></div> : null}
      {!flat ? <span className="canvas-panorama__badge">720°</span> : null}
    </div>
    <div className="canvas-panorama__controls nodrag nopan" role="toolbar" aria-label="全景工具">
      {control(flat ? "进入全景预览" : "退出全景预览", "toolbar-q4-panorama", () => setFlat(!flat), false, !flat)}
      <span className="canvas-panorama__divider" />
      {control("截取当前视角", "cut", () => void capture(1), !ready || flat || saving || !source?.finalPath)}
      {control("截取四个视角", "grid-3x3", () => void capture(4), !ready || flat || saving || !source?.finalPath)}
      {control("截取十二个视角", "imageset", () => void capture(12), !ready || flat || saving || !source?.finalPath)}
      {control("重置视角", "rotate", () => update({ ...DEFAULT_PANORAMA_VIEW }), flat)}
      {control("构图网格", "grid-3x3", () => setGrid(!grid), flat, grid)}
      {control("操作说明", "help", () => setHelp(!help), false, help)}
      {control(fullscreen ? "退出全屏预览" : "全屏预览全景图", fullscreen ? "close" : "fullscreen", () => fullscreen ? closeFullscreen() : setFullscreen(true))}
    </div>
    <p id={hintId} className={help ? "canvas-panorama__help" : "sr-only"}>拖拽环视 · 滚轮缩放 · W/A/S/D 或方向键转向 · Q/E 缩放 · R 重置 · Esc 退出</p>
    {saving ? <div className="canvas-panorama__message" role="status">正在保存视角到画布…</div> : null}
    {error ? <div className="canvas-panorama__error" role="alert">{error}<button type="button" onClick={() => { setError(null); setRetry(value => value + 1); }}>重新载入</button></div> : null}
  </section>;
  return fullscreen ? createPortal(content, document.body) : content;
}
