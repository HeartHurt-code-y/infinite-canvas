import { useEffect, useId, useRef, useState, type CSSProperties, type MouseEvent } from "react";
import { CHARACTER_MARKS, type CharacterMark, type CharacterVisual } from "./characterStudioModel";
import { CharacterGpuRenderer, detectFaceRegionAuto, type DetectedFaceRegion } from "./characterGpuRenderer";

const DEFAULT_FACE = { x: 0.5, y: 0.28, radius: 0.24 };
const FULL_BODY_FACE = { x: 0.5, y: 0.14, radius: 0.12 };

export function CharacterMannequin() {
  const id = useId();
  const body = "M71 6C51 6 49 25 52 42l6 17-1 12c-7 7-25 8-33 17-9 11-9 37-10 53l-4 31-5 23c-3 13 0 24 3 24 3 0 2-11 4-13l2 9c1 5 5 4 5-2l2-24 9-32 7-33 3 29-2 30c-3 22-3 41 3 66l6 39 1 32-3 16-12 9c-4 5-1 7 5 7h18l7-5 1-13-1-36 3-31 4-45 3-15 4 15 4 45 3 31-1 36 1 13 7 5h18c6 0 9-2 5-7l-12-9-3-16 1-32 6-39c6-25 6-44 3-66l-2-30 3-29 7 33 9 32 2 24c0 6 4 7 5 2l2-9c2 2 1 13 4 13 3 0 6-11 3-24l-5-23-4-31c-1-16-1-42-10-53-8-9-26-10-33-17l-1-12 6-17C93 25 91 6 71 6Z";
  return <svg viewBox="0 0 146 358" aria-hidden="true" className="character-studio__mannequin">
    <defs>
      <linearGradient id={id + "-shade"} x2="1" y2="0">
        <stop stopColor="#232323" /><stop offset=".42" stopColor="#393939" /><stop offset=".72" stopColor="#2b2b2b" /><stop offset="1" stopColor="#1b1b1b" />
      </linearGradient>
      <clipPath id={id + "-outline"}><path d={body} /></clipPath>
    </defs>
    <path d={body} fill={`url(#${id}-shade)`} stroke="#454545" strokeWidth=".6" />
    <g clipPath={`url(#${id}-outline)`} fill="none" stroke="#a5a5a5" strokeOpacity=".14" strokeWidth=".5">
      {Array.from({ length: 33 }, (_, index) => {
        const y = 8 + index * 11;
        return <path key={index} d={`M0 ${y - 4} Q73 ${y + (index < 7 ? 17 : 7)} 146 ${y - 4}`} />;
      })}
      {Array.from({ length: 14 }, (_, index) => {
        const x = index * 11;
        return <path key={index} d={`M${x} 0 C${x - 3} 58 ${x + 4} 116 ${x} 175 S${x + 3} 280 ${x} 358`} />;
      })}
    </g>
  </svg>;
}

function influence(x: number, y: number, cx: number, cy: number, rx: number, ry: number) {
  const weight = Math.max(0, 1 - ((x - cx) / rx) ** 2 - ((y - cy) / ry) ** 2);
  return weight * weight;
}

function drawCharacter(canvas: HTMLCanvasElement, source: ImageData, visual: CharacterVisual, original: boolean) {
  const context = canvas.getContext("2d");
  if (!context) return;
  context.putImageData(source, 0, 0);
  if (original) return;
  const { width, height, data } = source;
  const { adjustments, marks } = visual;
  const face = visual.face ?? DEFAULT_FACE;
  const unit = Math.min(width, height);
  const radius = unit * face.radius;
  const cx = face.x * width;
  const cy = face.y * height;
  const leftEye = (adjustments["leftEyeSize"] ?? adjustments["eyeSize"] ?? 0) / 260;
  const rightEye = (adjustments["rightEyeSize"] ?? adjustments["eyeSize"] ?? 0) / 260;
  const nose = (adjustments["noseWidth"] ?? 0) / 220;
  const lips = (adjustments["lipWidth"] ?? 0) / 220;
  const faceWidth = (adjustments["faceWidth"] ?? 0) / 230;
  const complexion = (adjustments["complexion"] ?? 0) / 4;
  const skinTexture = ((adjustments["皮肤纹理（脸部）"] ?? 0) - (adjustments["质感磨皮"] ?? 0)) / 100;
  const skinWarmth = (adjustments["皮肤红润"] ?? 0) / 4;
  const skinBrighten = (adjustments["皮肤美白"] ?? 0) / 5;
  const bodyWidth = ((adjustments["bodyWidth"] ?? 0) - (adjustments["slimBody"] ?? 0)) / 350;
  if (leftEye || rightEye || nose || lips || faceWidth || complexion || bodyWidth || skinTexture || skinWarmth || skinBrighten) {
    const output = context.createImageData(width, height);
    for (let y = 0; y < height; y++) {
      for (let x = 0; x < width; x++) {
        const dx = x - cx;
        const faceWeight = influence(x, y, cx, cy, radius * 1.35, radius * 1.65);
        let sx = x - faceWidth * dx * faceWeight;
        let sy = y;
        if (bodyWidth) sx -= bodyWidth * (x - width / 2) * influence(x, y, width / 2, height * .67, width * .53, height * .42);
        if (faceWeight) {
          const eye = dx < 0 ? leftEye : rightEye;
          if (nose) sx -= nose * dx * influence(x, y, cx, cy + radius * .12, radius * .42, radius * .43);
          if (lips) sx -= lips * dx * influence(x, y, cx, cy + radius * .63, radius * .66, radius * .27);
          if (eye) {
            const ey = cy - radius * .27;
            const ex = cx + (dx < 0 ? -.45 : .45) * radius;
            const weight = eye * influence(x, y, ex, ey, radius * .42, radius * .35);
            sx -= (x - ex) * weight;
            sy -= (y - ey) * weight;
          }
        }
        const sampleX = Math.min(width - 1, Math.max(0, Math.round(sx)));
        const sampleY = Math.min(height - 1, Math.max(0, Math.round(sy)));
        const from = (sampleY * width + sampleX) * 4;
        const to = (y * width + x) * 4;
        const red = data[from]!;
        const green = data[from + 1]!;
        const blue = data[from + 2]!;
        const toneWeight = influence(x, y, cx, cy, radius * .82, radius * 1.14) *
          Math.min(1, Math.max(0, (red - blue - 6) / 20), Math.max(0, (red - green - 2) / 10));
        const tone = (complexion + skinBrighten) * toneWeight;
        const warmth = skinWarmth * toneWeight;
        const texture = skinTexture * toneWeight;
        const weight = texture && sampleX > 0 && sampleX < width - 1 && sampleY > 0 && sampleY < height - 1 ? texture : 0;
        for (let channel = 0; channel < 3; channel++) {
          const index = from + channel;
          const value = data[index]!;
          const detail = weight ? value - (data[index - 4]! + data[index + 4]! + data[index - width * 4]! + data[index + width * 4]!) / 4 : 0;
          output.data[to + channel] = value + detail * weight + tone + warmth * (channel === 0 ? 1 : -.25);
        }
        output.data[to + 3] = data[from + 3]!;
      }
    }
    context.putImageData(output, 0, 0);
  }
  drawMarks(context, marks);
}

function drawMarks(context: CanvasRenderingContext2D, marks: CharacterVisual["marks"]) {
  const { width, height } = context.canvas;
  const unit = Math.min(width, height);
  for (const mark of marks) {
    const x = mark.x * width;
    const y = mark.y * height;
    context.fillStyle = "#4c241ccb";
    if (mark.kind === "scar" || mark.kind === "deepScar") {
      context.beginPath();
      context.moveTo(x - unit * .022, y + unit * .012);
      context.quadraticCurveTo(x, y, x + unit * .026, y - unit * .017);
      context.strokeStyle = mark.kind === "deepScar" ? "#632f2bef" : "#986650ba";
      context.lineWidth = Math.max(1, unit * (mark.kind === "deepScar" ? .006 : .004));
      context.stroke();
      continue;
    }
    if (mark.kind === "freckles" || mark.kind === "fullFreckles") {
      const clusters = mark.kind === "fullFreckles" ? [-.065, 0, .065] : [0];
      for (const cluster of clusters) for (const [dx, dy] of [[-.027, .003], [-.017, -.007], [-.005, .005], [.009, -.004], [.02, .005], [.026, -.008]] as const) {
        context.beginPath();
        context.arc(x + (dx + cluster) * unit, y + dy * unit, Math.max(0.7, unit * .0022), 0, Math.PI * 2);
        context.fill();
      }
    } else {
      context.beginPath();
      context.arc(x, y, Math.max(1.2, unit * .004), 0, Math.PI * 2);
      context.fill();
    }
  }
}

export async function renderCharacterMarks(src: string, marks: CharacterVisual["marks"]) {
  const image = new Image();
  image.crossOrigin = "anonymous";
  image.src = src;
  await image.decode();
  const frame = document.createElement("canvas");
  frame.width = image.naturalWidth;
  frame.height = image.naturalHeight;
  const context = frame.getContext("2d");
  if (!context) throw new Error("无法合成角色特征。");
  context.drawImage(image, 0, 0);
  drawMarks(context, marks);
  return frame.toDataURL("image/png");
}

export function CharacterStudioPreview({
  src, compareSrc, candidateSrc, fullBody, visual, mode, mark, onChange, onPick, onSavePreview, disabled, comparing,
}: {
  readonly src?: string | null | undefined;
  readonly compareSrc?: string | null | undefined;
  readonly candidateSrc?: string | null | undefined;
  readonly fullBody: boolean;
  readonly visual: CharacterVisual;
  readonly mode: "body" | "face";
  readonly mark: CharacterMark | null;
  readonly onChange: (value: CharacterVisual) => void;
  readonly onPick: () => void;
  readonly onSavePreview: (png: string) => void;
  readonly disabled: boolean;
  readonly comparing: boolean;
}) {
  const cpuCanvas = useRef<HTMLCanvasElement>(null);
  const gpuCanvas = useRef<HTMLCanvasElement>(null);
  const marksCanvas = useRef<HTMLCanvasElement>(null);
  const gpuRendererRef = useRef<CharacterGpuRenderer | null>(null);
  const loadedImageRef = useRef<HTMLImageElement | null>(null);
  const [gpuFailed, setGpuFailed] = useState(false);
  const [gpuReady, setGpuReady] = useState<{ src: string; width: number; height: number } | null>(null);
  const [source, setSource] = useState<{ src: string; pixels: ImageData } | null>(null);
  const [autoFace, setAutoFace] = useState<{ src: string; region: DetectedFaceRegion } | null>(null);
  const [unreadable, setUnreadable] = useState<string | null>(null);
  const original = comparing;
  const [locating, setLocating] = useState(false);
  const pixels = source?.src === src ? source?.pixels : undefined;
  const gpuActive = !gpuFailed && gpuReady?.src === src && process.env.NODE_ENV !== "test";
  const changed = Object.values(visual.adjustments).some(Boolean) || visual.marks.length > 0;
  const detectedFace = autoFace && autoFace.src === src ? autoFace.region : undefined;
  const face = visual.face ?? detectedFace ?? (fullBody || (pixels && pixels.height >= pixels.width * 1.65) ? FULL_BODY_FACE : DEFAULT_FACE);
  const faceView = mode === "face" && !locating;
  const framing: CSSProperties | undefined = faceView ? {
    transformOrigin: `${face.x * 100}% ${face.y * 100}%`,
    transform: `translate(${(0.5 - face.x) * 100}%, ${(0.34 - face.y) * 100}%) scale(2.25)`,
  } : undefined;
  const alternate = comparing ? compareSrc : candidateSrc;

  // 初始化 WebGL2 GPU 精修渲染器
  useEffect(() => {
    const canvas = gpuCanvas.current;
    if (gpuFailed || !canvas || process.env.NODE_ENV === "test") return;
    try {
      const renderer = new CharacterGpuRenderer(canvas, () => {
        setGpuFailed(true);
        setGpuReady(null);
      });
      gpuRendererRef.current = renderer;
      return () => {
        renderer.dispose();
        gpuRendererRef.current = null;
      };
    } catch {
      setGpuFailed(true);
      return undefined;
    }
  }, [gpuFailed]);

  useEffect(() => {
    if (!src) return;
    let active = true;
    const image = new Image();
    image.crossOrigin = "anonymous";
    image.onload = () => {
      if (!active) return;
      loadedImageRef.current = image;
      // 1. 尝试上传至 WebGL2 GPU（最高 1536px）
      if (gpuRendererRef.current && !gpuFailed) {
        try {
          const dims = gpuRendererRef.current.uploadImage(image);
          setGpuReady({ src, width: dims.width, height: dims.height });
        } catch {
          setGpuFailed(true);
          setGpuReady(null);
        }
      }
      // 2. 同时构建 CPU 2D 兜底缓冲（720px）
      const buffer = document.createElement("canvas");
      const scale = Math.min(1, 720 / Math.max(image.naturalWidth, image.naturalHeight));
      buffer.width = Math.max(1, Math.round(image.naturalWidth * scale));
      buffer.height = Math.max(1, Math.round(image.naturalHeight * scale));
      const context = buffer.getContext("2d");
      try {
        if (!context) throw new Error();
        context.drawImage(image, 0, 0, buffer.width, buffer.height);
        setSource({ src, pixels: context.getImageData(0, 0, buffer.width, buffer.height) });
        setUnreadable(null);
      } catch {
        setUnreadable(src);
      }
      // 3. 本地自动人脸关键区检测（零外网）
      void detectFaceRegionAuto(image, fullBody).then((region) => {
        if (active && region) setAutoFace({ src, region });
      });
    };
    image.onerror = () => { if (active) setUnreadable(src); };
    image.src = src;
    return () => { active = false; image.onload = null; image.onerror = null; };
  }, [src, fullBody, gpuFailed]);

  // GPU 60fps 渲染 + 透明标记叠层
  useEffect(() => {
    if (!gpuActive || !gpuRendererRef.current || !gpuReady) return;
    const frame = requestAnimationFrame(() => {
      gpuRendererRef.current?.render(visual, face, original);
      const overlay = marksCanvas.current;
      if (overlay) {
        if (overlay.width !== gpuReady.width || overlay.height !== gpuReady.height) {
          overlay.width = gpuReady.width;
          overlay.height = gpuReady.height;
        }
        const ctx = overlay.getContext("2d");
        if (ctx) {
          ctx.clearRect(0, 0, overlay.width, overlay.height);
          if (!original) drawMarks(ctx, visual.marks);
        }
      }
    });
    return () => cancelAnimationFrame(frame);
  }, [gpuActive, gpuReady, visual, face, original]);

  // CPU 2D 自动降级渲染
  useEffect(() => {
    const element = cpuCanvas.current;
    if (gpuActive || !pixels || !element) return;
    const frame = requestAnimationFrame(() => drawCharacter(element, pixels, { ...visual, face }, original));
    return () => cancelAnimationFrame(frame);
  }, [gpuActive, pixels, visual, face, original]);

  function place(event: MouseEvent<HTMLCanvasElement>) {
    if (original || alternate || disabled || (!mark && !locating)) return;
    const rect = event.currentTarget.getBoundingClientRect();
    const x = Math.max(0, Math.min(1, (event.clientX - rect.left) / rect.width));
    const y = Math.max(0, Math.min(1, (event.clientY - rect.top) / rect.height));
    if (locating) {
      onChange({ ...visual, face: { ...face, x, y } });
      setLocating(false);
    } else if (mark && visual.marks.length < 12) {
      onChange({ ...visual, marks: [...visual.marks, { kind: mark, x, y }] });
    }
  }

  async function rerunAutoDetect() {
    const img = loadedImageRef.current;
    if (!img) return;
    const region = await detectFaceRegionAuto(img, fullBody);
    if (region) {
      if (src) setAutoFace({ src, region });
      onChange({ ...visual, face: { x: region.x, y: region.y, radius: region.radius } });
    }
  }

  function exportPreviewPng() {
    if (gpuActive && gpuCanvas.current && gpuReady) {
      gpuRendererRef.current?.render(visual, face, false);
      const merged = document.createElement("canvas");
      merged.width = gpuReady.width;
      merged.height = gpuReady.height;
      const ctx = merged.getContext("2d");
      if (!ctx) return;
      ctx.drawImage(gpuCanvas.current, 0, 0);
      drawMarks(ctx, visual.marks);
      onSavePreview(merged.toDataURL("image/png"));
      return;
    }
    if (cpuCanvas.current && pixels) {
      drawCharacter(cpuCanvas.current, pixels, { ...visual, face }, false);
      onSavePreview(cpuCanvas.current.toDataURL("image/png"));
    }
  }

  const interactiveReady = gpuActive || Boolean(pixels);

  return <div className="character-studio__preview" data-preview-engine={gpuActive ? "webgl2" : "cpu2d"}>
    <div className="character-studio__preview-picture">
      <canvas ref={gpuCanvas} className="character-studio__pixels" hidden={!gpuActive}
        data-place={!original && !alternate && (locating || !!mark)} onClick={place}
        style={framing} aria-label={original ? "原始参考图" : "GPU 角色造型预览"} />
      {gpuActive ? <canvas ref={marksCanvas} className="character-studio__marks-overlay" style={framing} aria-hidden="true" /> : null}
      {!gpuActive && pixels ? <canvas ref={cpuCanvas} width={pixels.width} height={pixels.height}
        className="character-studio__pixels" data-place={!original && !alternate && (locating || !!mark)} onClick={place}
        style={framing}
        aria-label={original ? "原始参考图" : "角色造型预览"} /> : null}
      {!interactiveReady ? (src ? <img src={src} alt="角色参考图" style={framing} /> : <CharacterMannequin />) : null}
      {alternate && alternate !== src ? <img className="character-studio__comparison" src={alternate}
        alt={comparing ? "原始参考图" : "待采用的造型"} style={framing} /> : null}
    </div>
    <p role="status">
      {interactiveReady ? <span className={`character-studio__engine-tag${gpuActive ? " is-gpu" : ""}`}>{gpuActive ? "WebGL2 GPU" : "CPU 2D"}</span> : null}
      {original ? "原图对比" : candidateSrc ? "候选造型预览" : !src ? "选一张参考图，即可预览造型" :
        unreadable === src ? "此图可用于生成，实时预览需要可读的本机参考图" :
        mode === "face" && !original && interactiveReady && locating ? "在原图上点击脸部中心" :
        interactiveReady && mark ? `在预览上点击放置${CHARACTER_MARKS[mark]}` :
        mode === "face" ? (detectedFace && !visual.face ? "脸部预览（已自动识别人脸）" : "脸部预览") : "全身预览"}
    </p>
    <div className="character-studio__actions">
      {!src ? <button type="button" onClick={onPick}>选择参考图</button> : null}
      {interactiveReady && mode === "face" && !candidateSrc ? <>
        <button type="button" disabled={disabled || original} onClick={() => { void rerunAutoDetect(); }}>自动识别脸部</button>
        <button type="button" aria-pressed={locating} disabled={disabled || original}
          onClick={() => setLocating(value => !value)}>{locating ? "返回脸部预览" : "手动定位脸部"}</button>
      </> : null}
      {interactiveReady && changed && !candidateSrc ? <>
        <button type="button" disabled={disabled || original} onClick={exportPreviewPng}>保存预览为参考图</button>
      </> : null}
    </div>
  </div>;
}
