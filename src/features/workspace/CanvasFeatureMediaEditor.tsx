import { readFile } from "@tauri-apps/plugin-fs";
import { useEffect, useId, useRef, useState, type ComponentProps } from "react";
import { createPortal } from "react-dom";
import { ErrorAlert } from "../../components/ErrorAlert";
import { CanvasSelect } from "../../components/CanvasSelect";
import { useModalFocusTrap } from "../../components/useModalFocusTrap";
import { toMediaSrc, type MediaReferenceTarget, type ProviderCatalogEntry } from "../../lib/backend";
import { toMediaProxyUrl } from "../../lib/mediaProxy";
import { resolveImageUpscaler } from "../../lib/canvasImage";
import { prepareCanvasMediaSource } from "../../lib/videoLocalEdit";
import { useCanvasCommands, useCanvasStore } from "../canvas/canvasStore";
import { CanvasAudioResultEdit } from "./CanvasAudioResultEdit";
import { saveCanvasDerivedImages, type CanvasLocalEditSource } from "./canvasDerivedImage";
import type { CanvasFeatureAction, CanvasFeatureTarget, CanvasInlineFeatureRequest } from "./canvasFeatureCatalog";
import { CanvasImageTransformEditor } from "./CanvasImageInlineEditor";
import { CanvasImageRegionEditor, type StartImageRegionEdit } from "./CanvasImageRegionEditor";
import { CanvasVideoOpeningEditor, type StartOpeningLayerSplit } from "./CanvasVideoOpeningEditor";
import { LibTVMediaIcon } from "./LibTVMediaIcon";
import type { OutputNodeData, NodeModelSelection } from "./workspaceModel";
import { CanvasElementEditor } from "./CanvasElementEditor";
import type { StartElementEdit } from "./imageElementEdit";
import type { ListFeatureAssets } from "./CanvasFeatureAssetPicker";
import { CanvasMultiAngleEditor, type StartMultiAngle } from "./CanvasMultiAngleEditor";
import { CanvasRelightEditor, type StartRelight } from "./CanvasRelightEditor";
import { CanvasEmotionEditor } from "./CanvasEmotionEditor";
import type { StartPortraitEmotion } from "./portraitEmotion";

type MediaAction = Extract<CanvasFeatureAction, { kind: "image" | "image-local" | "image-camera" | "image-relight" | "image-emotion" | "audio" | "video-opening" }>;
export interface CanvasFeatureMediaSession {
  readonly action: MediaAction;
  readonly label: string;
  readonly nodeKey: string;
  readonly source: OutputNodeData | { readonly key: string; readonly name: string; readonly target: MediaReferenceTarget };
}

type GridLayout = { columns: readonly number[]; rows: readonly number[] };
type GridUpscale = (keys: readonly string[], scale: 2 | 4) => Promise<void>;

function equalDivisions(count: number) {
  return Array.from({ length: count + 1 }, (_, index) => index / count);
}

async function splitGrid(path: string, grid: GridLayout, selected: ReadonlySet<number>) {
  const bytes = await readFile(path);
  const bitmap = await createImageBitmap(new Blob([new Uint8Array(bytes)]));
  try {
    const columns = grid.columns.length - 1;
    return [...selected].sort((left, right) => left - right).map(index => {
      const x = index % columns;
      const y = Math.floor(index / columns);
      const left = Math.floor(grid.columns[x]! * bitmap.width);
      const top = Math.floor(grid.rows[y]! * bitmap.height);
      const width = Math.floor(grid.columns[x + 1]! * bitmap.width) - left;
      const height = Math.floor(grid.rows[y + 1]! * bitmap.height) - top;
      if (width < 1 || height < 1) throw new Error("图片太小，无法按所选宫格切分。");
      const canvas = document.createElement("canvas");
      canvas.width = width;
      canvas.height = height;
      const context = canvas.getContext("2d");
      if (!context) throw new Error("无法创建图片画布。");
      context.drawImage(bitmap, left, top, width, height, 0, 0, width, height);
      return { canvas, name: "宫格切分 " + (index + 1), cell: { row: y, column: x } };
    });
  } finally {
    bitmap.close();
  }
}

export function CanvasFeatureMediaEditor(props: ComponentProps<typeof LegacyFeatureMediaEditor> & {
  readonly onElements: StartElementEdit;
  readonly onMultiAngle: StartMultiAngle;
  readonly onRelight: StartRelight;
  readonly onPortraitEmotion: StartPortraitEmotion;
  readonly imageSelection: NodeModelSelection;
  readonly recognitionSelection: NodeModelSelection;
  readonly canvasId: string;
  readonly listAssets: ListFeatureAssets;
  readonly hasCloud: boolean;
  readonly referenceTargets: readonly (CanvasFeatureTarget & { readonly target: MediaReferenceTarget })[];
}) {
  if (props.session.action.kind === "image-emotion") {
    return <CanvasEmotionEditor key={props.session.nodeKey} session={props.session} providers={props.providers}
      defaultSelection={props.imageSelection} recognitionSelection={props.recognitionSelection}
      canvasId={props.canvasId} onStart={props.onPortraitEmotion} onClose={props.onClose} />;
  }
  if (props.session.action.kind === "image-relight") {
    return <CanvasRelightEditor key={props.session.nodeKey} session={props.session} providers={props.providers}
      defaultSelection={props.imageSelection} onStart={props.onRelight} onClose={props.onClose} />;
  }
  return props.session.action.kind === "image-camera"
    ? <CanvasMultiAngleEditor key={props.session.nodeKey} session={props.session} providers={props.providers} defaultSelection={props.imageSelection}
        onStart={props.onMultiAngle} onClose={props.onClose} />
    : props.session.action.kind === "image-local" && props.session.action.mode === "elements"
    ? <CanvasElementEditor session={props.session} providers={props.providers} onStart={props.onElements}
        recognitionSelection={props.recognitionSelection} canvasId={props.canvasId} listAssets={props.listAssets}
        imageSelection={props.imageSelection} onClose={props.onClose} />
    : <LegacyFeatureMediaEditor {...props} />;
}

function LegacyFeatureMediaEditor({ session, providers, onImageRegion, onOpeningLayerSplit, onGridUpscale, onClose,
  canvasId, imageSelection, videoSelection, listAssets, hasCloud, referenceTargets }: {
  readonly session: CanvasFeatureMediaSession;
  readonly providers: readonly ProviderCatalogEntry[];
  readonly onImageRegion: StartImageRegionEdit;
  readonly onOpeningLayerSplit: StartOpeningLayerSplit;
  readonly onGridUpscale: GridUpscale;
  readonly onClose: () => void;
  readonly canvasId: string;
  readonly imageSelection: NodeModelSelection;
  readonly videoSelection: NodeModelSelection;
  readonly listAssets: ListFeatureAssets;
  readonly hasCloud: boolean;
  readonly referenceTargets: readonly (CanvasFeatureTarget & { readonly target: MediaReferenceTarget })[];
}) {
  const { action, label, source, nodeKey } = session;
  const [original, setOriginal] = useState<{ source: CanvasLocalEditSource; src: string } | null>(null);
  const [error, setError] = useState<unknown>(null);
  useEffect(() => {
    let disposed = false;
    let release: (() => Promise<void>) | undefined;
    void (async () => {
      try {
        if ("target" in source) {
          const local = await prepareCanvasMediaSource(source.target);
          if (disposed) {
            await local.release();
            return;
          }
          release = local.release;
          setOriginal({ source: { ...source, finalPath: local.path }, src: toMediaProxyUrl(local.src) ?? local.src });
        } else {
          if (!source.finalPath) throw new Error("等待素材保存后重试。");
          const src = toMediaSrc(source.finalPath);
          setOriginal({ source, src: toMediaProxyUrl(src) ?? src });
        }
      } catch (failure) {
        if (!disposed) setError(failure);
      }
    })();
    return () => { disposed = true; void release?.(); };
  }, [source]);
  const titleId = useId();
  const opening = action.kind === "video-opening";
  const childHandlesEscape = original != null && (opening || action.kind === "image" || (action.kind === "image-local" && action.mode !== "grid"));
  const trap = useModalFocusTrap({ active: true, onEscape: childHandlesEscape ? undefined : onClose });
  return createPortal(
    <div className="canvas-all-features-scrim">
      <section ref={trap.ref} {...trap.containerProps}
        className={opening ? "canvas-feature-edit canvas-feature-edit--opening" : "canvas-feature-edit"}
        role="dialog" aria-modal="true" aria-labelledby={titleId}>
        <header><h2 id={titleId} className={opening ? "sr-only" : undefined}>{label}</h2>{childHandlesEscape ? null : (
          <button type="button" aria-label="关闭" onClick={onClose}>
            <LibTVMediaIcon name={opening ? "close-n" : "library-q4-close"} size={opening ? 18 : 16} />
          </button>
        )}</header>
        {error ? <ErrorAlert error={error} /> : original ? action.kind === "video-opening" ? (
          <CanvasVideoOpeningEditor src={original.src} source={original.source} nodeKey={nodeKey} providers={providers}
            canvasId={canvasId} imageSelection={imageSelection} videoSelection={videoSelection}
            listAssets={listAssets} hasCloud={hasCloud} referenceTargets={referenceTargets}
            onSplit={onOpeningLayerSplit} onClose={onClose} />
        ) : (
          <FeatureEditorBody action={action} label={label} nodeKey={nodeKey} original={original}
            providers={providers} onImageRegion={onImageRegion} onGridUpscale={onGridUpscale} onClose={onClose} />
        ) : <p role="status">正在读取原素材…</p>}
      </section>
    </div>, document.body,
  );
}

function FeatureEditorBody({ action, nodeKey, original, providers, onImageRegion, onGridUpscale, onClose }: {
  readonly action: Exclude<MediaAction, { kind: "video-opening" }>;
  readonly label: string;
  readonly nodeKey: string;
  readonly original: { source: CanvasLocalEditSource; src: string };
  readonly providers: readonly ProviderCatalogEntry[];
  readonly onImageRegion: StartImageRegionEdit;
  readonly onGridUpscale: GridUpscale;
  readonly onClose: () => void;
}) {
  const [mediaHost, setMediaHost] = useState<HTMLDivElement | null>(null);
  const [pixelSize, setPixelSize] = useState<{ width: number; height: number } | null>(null);
  const [duration, setDuration] = useState<number | null>(null);
  const [failure, setFailure] = useState<unknown>(null);
  const [saving, setSaving] = useState(false);
  const [grid, setGrid] = useState<GridLayout>(() => action.kind === "image-local" && action.mode === "grid"
    ? { columns: equalDivisions(action.columns), rows: equalDivisions(action.rows ?? action.columns) }
    : { columns: equalDivisions(3), rows: equalDivisions(3) });
  const [scale, setScale] = useState<2 | 4>(2);
  const columns = grid.columns.length - 1;
  const rows = grid.rows.length - 1;
  const cellCount = columns * rows;
  const adjusted = (["columns", "rows"] as const).some(axis => grid[axis].some((value, index) => value !== index / (grid[axis].length - 1)));
  const [selectedCells, setSelectedCells] = useState<ReadonlySet<number>>(() => new Set(
    Array.from({ length: cellCount }, (_, index) => index),
  ));
  const updateGrid = (axis: keyof typeof grid, value: number) => {
    const size = Math.max(1, Math.min(5, Math.trunc(value) || 1));
    if (size === grid[axis].length - 1) return;
    setGrid(current => ({ ...current, [axis]: equalDivisions(size) }));
    const count = axis === "columns" ? size * rows : columns * size;
    setSelectedCells(new Set(Array.from({ length: count }, (_, index) => index)));
  };
  const moveDivider = (axis: keyof GridLayout, index: number, value: number) => {
    if (!pixelSize) return;
    const pixels = axis === "columns" ? pixelSize.width : pixelSize.height;
    setGrid(current => {
      const track = current[axis];
      const before = track[index - 1]!, after = track[index + 1]!;
      const gap = Math.min((after - before) / 2, Math.max(0.025, 1 / pixels));
      const divider = Math.max(before + gap, Math.min(after - gap, value));
      return { ...current, [axis]: track.map((point, position) => position === index ? divider : point) };
    });
  };
  const pending = useRef<AbortController | null>(null);
  const player = useRef<HTMLAudioElement>(null);
  const [audioRequest, setAudioRequest] = useState<CanvasInlineFeatureRequest | undefined>(() =>
    action.kind === "audio" && original.source.finalPath ? {
      nodeKey, sourcePath: original.source.finalPath, action, onHandled: () => setAudioRequest(undefined),
    } : undefined);
  const commands = useCanvasCommands();
  const store = useCanvasStore();
  useEffect(() => () => pending.current?.abort(), []);
  const save = async (destination: "canvas" | "storyboard" | "upscale") => {
    if (pending.current || !original.source.finalPath || !selectedCells.size) return;
    const controller = new AbortController();
    pending.current = controller;
    setSaving(true);
    setFailure(null);
    try {
      const images = action.kind === "image-local" && action.mode === "grid"
        ? await splitGrid(original.source.finalPath, grid, selectedCells) : [];
      const keys = await saveCanvasDerivedImages({ images, store, commands, nodeKey, output: original.source, signal: controller.signal,
        storyboard: destination === "storyboard", selectResult: destination !== "upscale" });
      controller.signal.throwIfAborted();
      if (destination === "upscale") await onGridUpscale(keys, scale);
      if (!controller.signal.aborted) onClose();
    } catch (error) {
      if (!controller.signal.aborted) setFailure(error);
    } finally {
      pending.current = null;
      if (!controller.signal.aborted) setSaving(false);
    }
  };
  if (action.kind === "audio") return <>
    <audio ref={player} src={original.src} preload="metadata" onLoadedMetadata={event => {
      const seconds = event.currentTarget.duration;
      if (Number.isFinite(seconds) && seconds > 0) setDuration(seconds);
    }} onError={() => setFailure(new Error("无法播放这份音频。"))} />
    {failure ? <ErrorAlert error={failure} /> : <CanvasAudioResultEdit nodeKey={nodeKey} output={original.source}
      duration={duration} playerRef={player} providerCatalog={providers} exporting={false}
      featureRequest={audioRequest} onApplied={onClose} />}
  </>;
  if (action.kind === "image-camera" || action.kind === "image-relight" || action.kind === "image-emotion") return null;
  const ratio = pixelSize ? pixelSize.width / pixelSize.height : 1.5;
  const mode = action.mode;
  const isGrid = action.kind === "image-local" && action.mode === "grid";
  return <>
    <div className="canvas-feature-edit__image-stage" ref={setMediaHost}
      style={{ width: `min(72vw, 640px, ${38 * ratio}vh, ${360 * ratio}px)`, aspectRatio: ratio }}>
      <img src={original.src} alt={original.source.name ?? "源图片"}
        className={action.mode === "rotate" ? "canvas-feature-edit__hidden-image" : undefined}
        onLoad={event => setPixelSize({ width: event.currentTarget.naturalWidth, height: event.currentTarget.naturalHeight })}
        onError={() => setFailure(new Error("无法读取图片预览。"))} />
      {mode === "crop" || mode === "rotate" ? (
        <CanvasImageTransformEditor mode={mode} nodeKey={nodeKey} output={original.source} mediaHost={mediaHost} onClose={onClose} />
      ) : mode !== "grid" ? (
        <CanvasImageRegionEditor mode={mode} mediaHost={mediaHost} pixelSize={pixelSize} source={original.source}
          nodeKey={nodeKey} providers={providers} onStart={onImageRegion} onClose={onClose} />
      ) : null}
      {isGrid && pixelSize ? <div className="canvas-image-grid-overlay" role="group" aria-label="选择切分区域"
        style={{ gridTemplateColumns: grid.columns.slice(1).map((value, index) => `${(value - grid.columns[index]!) * 100}%`).join(" "),
          gridTemplateRows: grid.rows.slice(1).map((value, index) => `${(value - grid.rows[index]!) * 100}%`).join(" ") }}>
        {Array.from({ length: cellCount }, (_, index) => <button key={index} type="button" aria-label={`第 ${index + 1} 格`}
          aria-pressed={selectedCells.has(index)} disabled={saving} onClick={() => setSelectedCells(current => {
            const next = new Set(current);
            if (next.has(index)) next.delete(index);
            else next.add(index);
            return next;
          })}>{index + 1}</button>)}
        {(["columns", "rows"] as const).flatMap(axis => grid[axis].slice(1, -1).map((value, offset) => {
          const index = offset + 1;
          const vertical = axis === "columns";
          return <div key={axis + index} role="separator" aria-orientation={vertical ? "vertical" : "horizontal"}
            aria-label={`${vertical ? "列" : "行"}分界线 ${index}`} tabIndex={saving ? -1 : 0}
            aria-valuenow={Math.round(value * 100)} aria-valuemin={0} aria-valuemax={100}
            className={`canvas-image-grid-divider canvas-image-grid-divider--${axis}`}
            style={vertical ? { left: `${value * 100}%` } : { top: `${value * 100}%` }}
            onPointerDown={event => { if (!saving && event.button === 0) event.currentTarget.setPointerCapture(event.pointerId); }}
            onPointerMove={event => {
              if (saving || !event.currentTarget.hasPointerCapture(event.pointerId) || !mediaHost) return;
              const rect = mediaHost.getBoundingClientRect();
              moveDivider(axis, index, vertical ? (event.clientX - rect.left) / rect.width : (event.clientY - rect.top) / rect.height);
            }} onKeyDown={event => {
              const back = vertical ? "ArrowLeft" : "ArrowUp", forward = vertical ? "ArrowRight" : "ArrowDown";
              if (saving || (event.key !== back && event.key !== forward)) return;
              event.preventDefault();
              moveDivider(axis, index, value + (event.key === back ? -0.01 : 0.01));
            }} />;
        }))}
      </div> : null}
    </div>
    {failure ? <ErrorAlert error={failure} /> : null}
    {isGrid ? <footer className="canvas-image-grid-footer">{action.custom ? <div className="canvas-image-grid-dimensions">
      <label>列数<input aria-label="宫格列数" type="number" min={1} max={5} value={columns} disabled={saving}
        onChange={event => updateGrid("columns", event.currentTarget.valueAsNumber)} /></label>
      <label>行数<input aria-label="宫格行数" type="number" min={1} max={5} value={rows} disabled={saving}
        onChange={event => updateGrid("rows", event.currentTarget.valueAsNumber)} /></label>
    </div> : null}
      <span role="status">{selectedCells.size ? `已选 ${selectedCells.size} 格` : "点击选中要切分的宫格"}</span>
      <button type="button" disabled={saving || !pixelSize} onClick={() => setSelectedCells(
        selectedCells.size === cellCount ? new Set() : new Set(Array.from({ length: cellCount }, (_, index) => index)),
      )}>{selectedCells.size === cellCount ? "取消全选" : "全选"}</button>
      {adjusted ? <button type="button" disabled={saving} onClick={() => setGrid({ columns: equalDivisions(columns), rows: equalDivisions(rows) })}>重置分界线</button> : null}
      <button type="button" disabled={saving || !pixelSize || !selectedCells.size} onClick={() => void save("storyboard")}>创建分镜组</button>
      <CanvasSelect ariaLabel="高清倍数" value={String(scale)} disabled={saving} onChange={value => setScale(value === "4" ? 4 : 2)}
        options={[{ value: "2", label: "2× 高清" }, { value: "4", label: "4× 高清" }]} />
      <button type="button" disabled={saving || !pixelSize || !selectedCells.size || !resolveImageUpscaler(providers)}
        data-tooltip="为每个选中格子提交一张高清图" onClick={() => void save("upscale")}>生成高清图</button>
      <button type="button" disabled={saving || !pixelSize || !selectedCells.size} onClick={() => void save("canvas")}>
        发送到画布
      </button>
    </footer> : null}
  </>;
}
