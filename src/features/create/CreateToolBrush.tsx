import { useEffect, useId, useRef, useState } from "react";
import { pointInToolPreview, selectConnectedColor, type ToolStroke } from "./CreateToolPreview";

type Mode = "brush" | "erase" | "pan" | "quick";

export function CreateToolBrush({ src, name, strokes, onChange, selectSource, onAutoSelect, onError }: {
  readonly src: string; readonly name: string; readonly strokes: readonly ToolStroke[];
  readonly onChange: (strokes: readonly ToolStroke[]) => void;
  readonly selectSource?: () => Promise<ImageBitmap>;
  readonly onAutoSelect?: (signal: AbortSignal) => Promise<ToolStroke>;
  readonly onError?: (error: unknown) => void;
}) {
  const maskId = useId();
  const scroll = useRef<HTMLDivElement>(null);
  const pointer = useRef<{ x: number; y: number; left: number; top: number } | undefined>(undefined);
  const stroke = useRef<ToolStroke | undefined>(undefined);
  const [live, setLive] = useState<ToolStroke>();
  const [redo, setRedo] = useState<readonly ToolStroke[]>([]);
  const [mode, setMode] = useState<Mode>("brush");
  const [brush, setBrush] = useState(0.04);
  const [brushPixels, setBrushPixels] = useState(32);
  const [imageWidth, setImageWidth] = useState(0);
  const [zoom, setZoom] = useState(100);
  const [ratio, setRatio] = useState(1);
  const [selecting, setSelecting] = useState(false);
  const [automatic, setAutomatic] = useState(false);
  const autoRequest = useRef<AbortController | undefined>(undefined);
  const cutout = !!onAutoSelect;
  const strokeWidth = cutout ? brushPixels / Math.max(1, imageWidth) : brush;
  useEffect(() => () => autoRequest.current?.abort(), []);
  const finish = (commit: boolean) => {
    if (commit && stroke.current) { onChange([...strokes, stroke.current]); setRedo([]); }
    stroke.current = undefined; pointer.current = undefined; setLive(undefined);
  };
  const list = live ? [...strokes, live] : strokes;
  const undo = () => {
    if (selecting || !strokes.length) return;
    setRedo(previous => [strokes.at(-1)!, ...previous]);
    onChange(strokes.slice(0, -1));
  };
  const redoStroke = () => {
    if (selecting || !redo.length) return;
    onChange([...strokes, redo[0]!]);
    setRedo(redo.slice(1));
  };
  return <div className="create-tool-brush" onKeyDown={event => {
    if (!cutout || event.nativeEvent.isComposing || event.keyCode === 229 || (!event.ctrlKey && !event.metaKey) || event.altKey) return;
    const key = event.key.toLowerCase();
    if (key !== "z" && key !== "y") return;
    event.preventDefault();
    if (key === "y" || event.shiftKey) redoStroke();
    else undo();
  }}>
    <div className="create-tool-inline" role="group" aria-label="蒙版工具">
      {([["brush", "画笔"], ["erase", "橡皮擦"], ["pan", "移动"]] as const).map(([value, label]) =>
        <button type="button" key={value} disabled={selecting} aria-pressed={mode === value} onClick={() => setMode(value)}>{label}</button>)}
      {onAutoSelect && <button type="button" disabled={selecting} onClick={() => {
        if (autoRequest.current) return;
        const request = new AbortController();
        autoRequest.current = request;
        setAutomatic(true);
        setSelecting(true);
        void onAutoSelect(request.signal).then(mask => {
          if (request.signal.aborted) return;
          onChange([...strokes, mask]);
          setRedo([]);
        }).catch(error => { if (!request.signal.aborted) onError?.(error); }).finally(() => {
          if (autoRequest.current !== request) return;
          autoRequest.current = undefined;
          setAutomatic(false);
          setSelecting(false);
        });
      }}>自动选择主体</button>}
      {selectSource && <button type="button" disabled={selecting} aria-pressed={mode === "quick"} onClick={() => setMode("quick")}>快速选择</button>}
      {(mode === "brush" || mode === "erase") && <label>{mode === "erase" ? "橡皮擦" : "画笔"} · 尺寸<input type="range"
        min={cutout ? 6 : .01} max={cutout ? 80 : .15} step={cutout ? 1 : .01} disabled={selecting}
        value={cutout ? brushPixels : brush} onChange={event => (cutout ? setBrushPixels : setBrush)(event.currentTarget.valueAsNumber)} />
        {cutout && <output>{brushPixels}</output>}</label>}
      <button type="button" disabled={selecting || !strokes.length} onClick={undo}>撤销</button>
      <button type="button" disabled={selecting || !redo.length} onClick={redoStroke}>重做</button>
    </div>
    {automatic && <div className="create-tool-inline"><span role="status">正在自动识别…</span>
      <button type="button" onClick={() => autoRequest.current?.abort()}>取消</button></div>}
    <div className="create-tool-brush-stage" ref={scroll}>
      <div className="create-tool-brush-image" style={{ width: `${zoom}%` }}>
        <img draggable={false} src={src} alt={name} onLoad={event => {
          const { naturalWidth, naturalHeight } = event.currentTarget;
          if (naturalWidth > 0 && naturalHeight > 0) {
            setImageWidth(naturalWidth);
            setRatio(naturalHeight / naturalWidth);
          }
        }} />
        <svg className="create-tool-overlay" data-mode={mode} viewBox={`0 0 100 ${100 * ratio}`}
          preserveAspectRatio="none" aria-label="编辑选区蒙版"
          onPointerDown={event => {
            if (event.button !== 0 || !event.isPrimary || selecting || (cutout && !imageWidth)) return;
            event.preventDefault();
            if (mode === "quick" && selectSource) {
              const point = pointInToolPreview(event);
              setSelecting(true);
              void selectSource().then(image => {
                try {
                  const region = selectConnectedColor(image, point);
                  onChange([...strokes, { points: [], brush, erase: false, region }]);
                  setRedo([]);
                } finally { image.close(); }
              }).catch(onError).finally(() => setSelecting(false));
              return;
            }
            event.currentTarget.setPointerCapture(event.pointerId);
            if (mode === "pan") {
              const area = scroll.current;
              if (area) pointer.current = { x: event.clientX, y: event.clientY, left: area.scrollLeft, top: area.scrollTop };
              return;
            }
            stroke.current = { points: [pointInToolPreview(event)], brush: strokeWidth, erase: mode === "erase" };
            setLive(stroke.current);
          }}
          onPointerMove={event => {
            if (!event.currentTarget.hasPointerCapture(event.pointerId)) return;
            if (pointer.current && scroll.current) {
              scroll.current.scrollLeft = pointer.current.left + pointer.current.x - event.clientX;
              scroll.current.scrollTop = pointer.current.top + pointer.current.y - event.clientY;
            } else if (stroke.current) {
              stroke.current = { ...stroke.current, points: [...stroke.current.points, pointInToolPreview(event)] };
              setLive(stroke.current);
            }
          }}
          onPointerUp={() => finish(true)} onLostPointerCapture={() => finish(false)}>
          <defs><mask id={maskId} maskUnits="userSpaceOnUse" x={0} y={0} width={100} height={100 * ratio}>
            <rect width={100} height={100 * ratio} fill="black" />
            {list.map(({ points, erase, brush, region, alpha }, index) => alpha
              ? <g key={index}><rect width={100} height={100 * ratio} fill="black" />
                <image href={alpha.preview} width={100} height={100 * ratio} preserveAspectRatio="none" /></g>
              : region
              ? <path key={index} transform={`scale(${100 / region.width},${100 * ratio / region.height})`}
                  fill={erase ? "black" : "white"}
                  d={region.runs.map(([x, y, length]) => `M${x} ${y}h${length}v1h-${length}Z`).join("")} />
              : points.length === 1
              ? <circle key={index} cx={points[0]!.x * 100} cy={points[0]!.y * 100 * ratio} r={brush * 50} fill={erase ? "black" : "white"} />
              : <polyline key={index} points={points.map(point => `${point.x * 100},${point.y * 100 * ratio}`).join(" ")}
                stroke={erase ? "black" : "white"} strokeWidth={brush * 100} strokeLinecap="round" strokeLinejoin="round" fill="none" />)}
          </mask></defs>
          <rect width={100} height={100 * ratio} mask={`url(#${maskId})`} fill="var(--color-create-tools-brush)" />
        </svg>
      </div>
    </div>
    <div className="create-tool-inline" role="group" aria-label="预览缩放">
      <button type="button" disabled={zoom <= 50} onClick={() => setZoom(value => value - 25)}>缩小</button>
      <button type="button" onClick={() => setZoom(100)}>{zoom}%</button>
      <button type="button" disabled={zoom >= 300} onClick={() => setZoom(value => value + 25)}>放大</button>
    </div>
  </div>;
}
