import { useRef, useState } from "react";
import { toolOutpaintGeometry, type ToolImageSize, type ToolOutpaintFrame } from "./createToolDimensions";

const clamp = (value: number, min: number, max: number) => Math.min(max, Math.max(min, value));
const CORNERS = ["nw", "ne", "se", "sw"] as const;

export function CreateToolOutpaint({ src, name, frame, disabled, onChange }: {
  readonly src: string;
  readonly name: string;
  readonly frame: ToolOutpaintFrame;
  readonly disabled: boolean;
  readonly onChange: (value: ToolOutpaintFrame) => void;
}) {
  const [size, setSize] = useState<ToolImageSize>();
  const box = useRef<HTMLDivElement>(null);
  const drag = useRef<{ pointer: number; x: number; y: number; start: ToolOutpaintFrame; factorX: number; factorY: number } | undefined>(undefined);
  const resize = useRef<{ pointer: number; x: number; y: number; diagonalX: number; diagonalY: number; start: ToolOutpaintFrame } | undefined>(undefined);
  const extent = size ? toolOutpaintGeometry(size.width, size.height, frame) : undefined;
  const aspect = extent ? extent.width / extent.height : 1;
  return <>
    <div className="create-tool-outpaint-stage">
      <div className="create-tool-outpaint-workspace">
        <div ref={box} className="create-tool-outpaint-preview" style={{ aspectRatio: aspect, width: `min(${100 * frame.multiplier / 3}%, ${90 * aspect * frame.multiplier}px)` }}>
          <img src={src} alt={name} draggable={false} onLoad={event => setSize({ width: event.currentTarget.naturalWidth, height: event.currentTarget.naturalHeight })}
            style={size && extent ? { width: `${100 * size.width / extent.width}%`, height: `${100 * size.height / extent.height}%`,
              left: `${100 * extent.x / extent.width}%`, top: `${100 * extent.y / extent.height}%` } : undefined}
            onPointerDown={event => {
              if (disabled || !size || !extent || !box.current || event.button !== 0) return;
              const bounds = box.current.getBoundingClientRect();
              drag.current = { pointer: event.pointerId, x: event.clientX, y: event.clientY, start: frame,
                factorX: bounds.width * (extent.width - size.width) / extent.width,
                factorY: bounds.height * (extent.height - size.height) / extent.height };
              event.currentTarget.setPointerCapture(event.pointerId);
            }} onPointerMove={event => {
              const current = drag.current;
              if (!current || event.pointerId !== current.pointer) return;
              onChange({ ...current.start, x: clamp(current.start.x + (event.clientX - current.x) / current.factorX, 0, 1),
                y: clamp(current.start.y + (event.clientY - current.y) / current.factorY, 0, 1) });
            }} onLostPointerCapture={() => { drag.current = undefined; }} />
          {extent && CORNERS.map(corner => <button key={corner} type="button" className="create-tool-outpaint-handle" data-corner={corner}
            aria-label="调整扩图范围" disabled={disabled} onPointerDown={event => {
              if (event.button !== 0 || !box.current) return;
              const bounds = box.current.getBoundingClientRect();
              resize.current = { pointer: event.pointerId, x: event.clientX, y: event.clientY, start: frame,
                diagonalX: bounds.width / 2 * (corner.endsWith("e") ? 1 : -1),
                diagonalY: bounds.height / 2 * (corner.startsWith("s") ? 1 : -1) };
              event.currentTarget.setPointerCapture(event.pointerId);
            }} onPointerMove={event => {
              const current = resize.current;
              if (!current || event.pointerId !== current.pointer) return;
              const { diagonalX, diagonalY } = current;
              const projection = ((event.clientX - current.x) * diagonalX + (event.clientY - current.y) * diagonalY) /
                (diagonalX ** 2 + diagonalY ** 2);
              const multiplier = Math.round(clamp(current.start.multiplier * (1 + projection), 1.05, 3) * 100) / 100;
              onChange({ ...current.start, multiplier });
            }} onLostPointerCapture={() => { resize.current = undefined; }}
            onKeyDown={event => {
              if (!["ArrowUp", "ArrowDown", "ArrowLeft", "ArrowRight"].includes(event.key)) return;
              event.preventDefault();
              const increment = event.key === "ArrowUp" || event.key === "ArrowRight" ? .1 : -.1;
              onChange({ ...frame, multiplier: Math.round(clamp(frame.multiplier + increment, 1.05, 3) * 100) / 100 });
            }} />)}
        </div>
      </div>
      <div className="create-tool-toggle" aria-label="扩图倍率">
        {[1.5, 2, 3].map(multiplier => <button type="button" key={multiplier} disabled={disabled}
          aria-pressed={frame.multiplier === multiplier} onClick={() => onChange({ ...frame, multiplier })}>{multiplier}x</button>)}
      </div>
    </div>
    <div className="create-tool-toggle" aria-label="扩图画幅">
      {["原比例", "1:1", "3:4", "9:16", "4:3", "16:9"].map(ratio => <button type="button" key={ratio} disabled={disabled}
        aria-pressed={frame.ratio === ratio} onClick={() => onChange({ ...frame, ratio })}>{ratio}</button>)}
    </div>
  </>;
}
