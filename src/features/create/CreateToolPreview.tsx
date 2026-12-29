import { useEffect, useRef, useState, type MouseEvent } from "react";
import { convertFileSrc } from "@tauri-apps/api/core";
import { readFile } from "@tauri-apps/plugin-fs";
import { isDesktopRuntime } from "../../lib/ipc";
import { CreateToolResultActions } from "./CreateToolResultActions";
import { prepareCanvasMediaSource } from "../../lib/videoLocalEdit";
import { DEFAULT_PANORAMA_VIEW, createPanoramaViewport, type PanoramaViewport } from "../workspace/panoramaViewport";
import { referenceTargetOf, type CreateReference } from "./useCreateSession";
import { toolOutpaintGeometry, type ToolOutpaintFrame } from "./createToolDimensions";

export function toolMediaSrc(reference: CreateReference): string {
  if (reference.kind === "local_file" && reference.path) return convertFileSrc(reference.path);
  return reference.previewUrl ?? "";
}

export type ToolPoint = { readonly x: number; readonly y: number };
export type ToolRegion = {
  readonly width: number;
  readonly height: number;
  readonly runs: readonly (readonly [x: number, y: number, length: number])[];
};
export type ToolStroke = {
  readonly points: readonly ToolPoint[];
  readonly brush: number;
  readonly erase: boolean;
  readonly region?: ToolRegion;
  readonly alpha?: { readonly canvas: HTMLCanvasElement; readonly preview: string };
};

export function selectConnectedColor(image: ImageBitmap, point: ToolPoint): ToolRegion {
  const canvas = document.createElement("canvas");
  const scale = Math.min(1, 320 / Math.max(image.width, image.height));
  const width = canvas.width = Math.max(1, Math.round(image.width * scale));
  const height = canvas.height = Math.max(1, Math.round(image.height * scale));
  const context = canvas.getContext("2d", { willReadFrequently: true });
  if (!context) throw new Error("无法读取快速选择区域。");
  context.drawImage(image, 0, 0, width, height);
  const { data } = context.getImageData(0, 0, width, height);
  const start = Math.min(height - 1, Math.floor(point.y * height)) * width + Math.min(width - 1, Math.floor(point.x * width));
  const seen = new Uint8Array(width * height);
  const stack = [start];
  while (stack.length) {
    const pixel = stack.pop()!;
    if (seen[pixel]) continue;
    const offset = 4 * pixel, reference = 4 * start;
    const delta = Math.max(...[0, 1, 2, 3].map(channel => Math.abs(data[offset + channel]! - data[reference + channel]!)));
    if (delta > 28) { seen[pixel] = 1; continue; }
    seen[pixel] = 2;
    if (pixel % width > 0) stack.push(pixel - 1);
    if (pixel % width < width - 1) stack.push(pixel + 1);
    if (pixel >= width) stack.push(pixel - width);
    if (pixel + width < seen.length) stack.push(pixel + width);
  }
  const runs: [number, number, number][] = [];
  for (let y = 0; y < height; y++) {
    let x = 0;
    while (x < width) {
      if (seen[y * width + x] !== 2) { x++; continue; }
      const begin = x++;
      while (x < width && seen[y * width + x] === 2) x++;
      runs.push([begin, y, x - begin]);
    }
  }
  return { width, height, runs };
}

export function drawToolStroke(context: CanvasRenderingContext2D, stroke: ToolStroke) {
  const { width, height } = context.canvas;
  if (stroke.alpha) {
    context.drawImage(stroke.alpha.canvas, 0, 0, width, height);
    return;
  }
  if (stroke.region) {
    const region = stroke.region;
    for (const [x, y, length] of region.runs) {
      const left = Math.round(x * width / region.width), top = Math.round(y * height / region.height);
      context.fillRect(left, top, Math.round((x + length) * width / region.width) - left, Math.round((y + 1) * height / region.height) - top);
    }
    return;
  }
  const start = stroke.points[0];
  if (!start) return;
  context.lineCap = context.lineJoin = "round";
  context.lineWidth = stroke.brush * width;
  context.beginPath();
  if (stroke.points.length === 1) {
    context.arc(start.x * width, start.y * height, context.lineWidth / 2, 0, Math.PI * 2);
    context.fill();
    return;
  }
  context.moveTo(start.x * width, start.y * height);
  for (const point of stroke.points.slice(1)) context.lineTo(point.x * width, point.y * height);
  context.stroke();
}

export async function loadToolImage(reference: CreateReference) {
  const path = reference.kind === "local_file" ? reference.path : undefined;
  let blob: Blob;
  if (path) {
    blob = new Blob([new Uint8Array(await readFile(path))]);
  } else {
    const prepared = await prepareCanvasMediaSource(referenceTargetOf(reference));
    try { blob = new Blob([new Uint8Array(await readFile(prepared.path))]); }
    finally { await prepared.release(); }
  }
  return createImageBitmap(blob);
}

export async function loadToolMask(reference: CreateReference, strokes: readonly ToolStroke[], frame?: ToolOutpaintFrame) {
  const image = await loadToolImage(reference);
  try { return createToolMask(image, strokes, frame); }
  finally { image.close(); }
}

function createToolMask(image: ImageBitmap, strokes: readonly ToolStroke[], frame?: ToolOutpaintFrame) {
  const { width, height } = image;
  if (!width || !height) throw new Error("请等待原图载入。");
  const geometry = toolOutpaintGeometry(width, height, frame);
  const fullWidth = geometry.width;
  const fullHeight = geometry.height;
  if (fullWidth / fullHeight > 3 || fullHeight / fullWidth > 3) throw new Error("当前模型支持 1:3 至 3:1 的输出比例。");
  const pixels = Math.min(1_572_864, Math.max(700_000, fullWidth * fullHeight));
  const targetWidth = Math.ceil(Math.sqrt(pixels * fullWidth / fullHeight) / 16) * 16;
  const targetHeight = Math.ceil(Math.sqrt(pixels * fullHeight / fullWidth) / 16) * 16;
  const base = document.createElement("canvas"), mask = document.createElement("canvas");
  base.width = mask.width = targetWidth;
  base.height = mask.height = targetHeight;
  const context = base.getContext("2d"), alpha = mask.getContext("2d");
  if (!context || !alpha) throw new Error("无法创建编辑蒙版。");
  const x = Math.round(targetWidth * geometry.x / fullWidth);
  const y = Math.round(targetHeight * geometry.y / fullHeight);
  const imageWidth = Math.round(targetWidth * width / fullWidth);
  const imageHeight = Math.round(targetHeight * height / fullHeight);
  if (frame) {
    const right = targetWidth - x - imageWidth;
    const bottom = targetHeight - y - imageHeight;
    context.drawImage(image, 0, 0, width, 1, x, 0, imageWidth, y);
    context.drawImage(image, 0, height - 1, width, 1, x, y + imageHeight, imageWidth, bottom);
    context.drawImage(image, 0, 0, 1, height, 0, y, x, imageHeight);
    context.drawImage(image, width - 1, 0, 1, height, x + imageWidth, y, right, imageHeight);
    context.drawImage(image, 0, 0, 1, 1, 0, 0, x, y);
    context.drawImage(image, width - 1, 0, 1, 1, x + imageWidth, 0, right, y);
    context.drawImage(image, 0, height - 1, 1, 1, 0, y + imageHeight, x, bottom);
    context.drawImage(image, width - 1, height - 1, 1, 1, x + imageWidth, y + imageHeight, right, bottom);
  }
  context.drawImage(image, x, y, imageWidth, imageHeight);
  alpha.fillRect(x, y, imageWidth, imageHeight);
  for (const stroke of strokes) {
    alpha.globalCompositeOperation = stroke.erase ? "source-over" : "destination-out";
    drawToolStroke(alpha, stroke);
  }
  if (!frame && !alpha.getImageData(0, 0, targetWidth, targetHeight).data.some((value, index) => index % 4 === 3 && value < 255)) {
    throw new Error("请先用画笔选择要编辑的区域。");
  }
  return { image: base, mask };
}

export function pointInToolPreview(event: MouseEvent<Element>): ToolPoint {
  const bounds = event.currentTarget.getBoundingClientRect();
  return { x: Math.max(0, Math.min(1, (event.clientX - bounds.left) / bounds.width)),
    y: Math.max(0, Math.min(1, (event.clientY - bounds.top) / bounds.height)) };
}

export function CreateToolPanorama({ src }: { readonly src: string }) {
  const host = useRef<HTMLDivElement>(null);
  const viewport = useRef<PanoramaViewport | null>(null);
  const view = useRef({ ...DEFAULT_PANORAMA_VIEW });
  const drag = useRef<ToolPoint | null>(null);
  const [ready, setReady] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [snapshot, setSnapshot] = useState<string>();
  const [saving, setSaving] = useState(false);
  useEffect(() => {
    if (!host.current) return;
    let instance: PanoramaViewport;
    try {
      instance = createPanoramaViewport(host.current, src, view.current, () => setReady(true), failure => setError(failure.message));
      viewport.current = instance;
    } catch (failure) {
      setError(failure instanceof Error ? failure.message : "无法载入全景图。");
      return;
    }
    return () => { instance.dispose(); viewport.current = null; };
  }, [src]);
  const move = (yaw: number, pitch: number) => {
    view.current = { ...view.current, yaw: view.current.yaw + yaw, pitch: Math.min(85, Math.max(-85, view.current.pitch + pitch)) };
    viewport.current?.view(view.current);
  };
  const capture = async () => {
    setSaving(true);
    setError(null);
    try {
      const canvas = viewport.current?.capture(1)[0]?.canvas;
      if (!canvas) return;
      if (isDesktopRuntime()) {
        const { saveToolPanoramaSnapshot } = await import("./createToolFiles");
        setSnapshot(await saveToolPanoramaSnapshot(canvas));
      } else {
        const link = document.createElement("a");
        link.href = canvas.toDataURL("image/png");
        link.download = "全景截图.png";
        link.click();
      }
    } catch (failure) { setError(failure instanceof Error ? failure.message : "无法截图。"); }
    finally { setSaving(false); }
  };
  return <div>
    <div className="create-tool-panorama" ref={host} tabIndex={0} aria-label="交互全景预览，拖动或按方向键查看"
      onPointerDown={event => { event.currentTarget.setPointerCapture(event.pointerId); drag.current = { x: event.clientX, y: event.clientY }; }}
      onPointerUp={() => { drag.current = null; }} onLostPointerCapture={() => { drag.current = null; }}
      onPointerMove={event => { if (!drag.current) return; move((drag.current.x - event.clientX) / 4, (event.clientY - drag.current.y) / 4); drag.current = { x: event.clientX, y: event.clientY }; }}
      onKeyDown={event => {
        const directions: Record<string, [number, number]> = { ArrowLeft: [-10, 0], ArrowRight: [10, 0], ArrowUp: [0, 10], ArrowDown: [0, -10] };
        const offset = directions[event.key];
        if (offset) { event.preventDefault(); move(...offset); }
      }} />
    <div className="create-tool-inline">
      <button type="button" disabled={!ready || saving} onClick={() => void capture()}>{saving ? "正在保存视角…" : "截取当前视角"}</button>
      <button type="button" disabled={!ready} onClick={() => {
        view.current = { ...DEFAULT_PANORAMA_VIEW };
        viewport.current?.view(view.current);
      }}>重置视角</button>
    </div>
    {snapshot && <div role="group" aria-label="当前视角截图"><img src={convertFileSrc(snapshot)} alt="当前视角" />
      <CreateToolResultActions src={convertFileSrc(snapshot)} path={snapshot} name="全景截图.png" label="下载当前视角" /></div>}
    {error && <p role="alert">{error}</p>}
  </div>;
}
