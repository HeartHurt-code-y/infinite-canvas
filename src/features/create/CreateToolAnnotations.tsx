import { useRef, useState, type RefObject } from "react";
import { loadToolImage, pointInToolPreview, type ToolPoint } from "./CreateToolPreview";
import type { CreateReference } from "./useCreateSession";

type Shape = "box" | "brush" | "arrow" | "text" | "point";
const labels: Readonly<Record<Shape, string>> = { box: "矩形", brush: "画笔", arrow: "箭头", text: "文字", point: "标记" };
export interface ToolAnnotation {
  readonly id: string;
  readonly shape: Shape;
  readonly points: readonly ToolPoint[];
  readonly text: string;
  readonly time?: number;
}
export function describeToolAnnotations(items: readonly ToolAnnotation[], start = 0) {
  const point = ({ x, y }: ToolPoint) => `(${Math.round(x * 100)}%, ${Math.round(y * 100)}%)`;
  return items.map((item, index) => `${index + 1}. ${labels[item.shape]}${item.time == null ? "" : `（${Math.max(0, item.time - start).toFixed(1)} 秒）`}：${point(item.points[0]!)}${item.points.length > 1 ? ` 至 ${point(item.points.at(-1)!)}` : ""}${item.text ? `，${item.text}` : ""}`);
}

export async function rasterToolAnnotations(reference: CreateReference, items: readonly ToolAnnotation[]) {
  const bitmap = await loadToolImage(reference);
  try {
    const base = document.createElement("canvas"), layer = document.createElement("canvas");
    const scale = Math.min(1, 3840 / Math.max(bitmap.width, bitmap.height));
    base.width = layer.width = Math.max(1, Math.round(bitmap.width * scale));
    base.height = layer.height = Math.max(1, Math.round(bitmap.height * scale));
    const image = base.getContext("2d"), markup = layer.getContext("2d");
    if (!image || !markup) throw new Error("无法生成标注图层。");
    image.drawImage(bitmap, 0, 0, base.width, base.height);
    const pen = Math.max(2, layer.width / 140);
    markup.strokeStyle = markup.fillStyle = "#ed2228";
    markup.lineWidth = pen; markup.lineJoin = markup.lineCap = "round";
    markup.font = `bold ${Math.max(12, pen * 3)}px sans-serif`;
    for (const [index, item] of items.entries()) {
      const pts = item.points.map(p => [p.x * layer.width, p.y * layer.height] as const);
      const [x, y] = pts[0]!, [ex, ey] = pts.at(-1)!;
      if (item.shape === "box") { markup.strokeRect(Math.min(x, ex), Math.min(y, ey), Math.abs(ex - x), Math.abs(ey - y)); continue; }
      if (item.shape === "text") { markup.fillText(item.text, x, y); continue; }
      markup.beginPath();
      if (pts.length === 1) {
        markup.arc(x, y, item.shape === "point" ? pen * 2.2 : pen / 2, 0, 2 * Math.PI);
        markup.fill();
        if (item.shape === "point") {
          markup.fillStyle = "#ffffff"; markup.textAlign = "center"; markup.textBaseline = "middle";
          markup.fillText(String(index + 1), x, y);
          markup.textAlign = "start"; markup.textBaseline = "alphabetic"; markup.fillStyle = "#ed2228";
        }
        continue;
      }
      markup.moveTo(x, y);
      for (const [px, py] of pts.slice(1)) markup.lineTo(px, py);
      if (item.shape === "arrow") {
        const angle = Math.atan2(ey - y, ex - x);
        for (const side of [-.45, .45]) {
          markup.moveTo(ex, ey); markup.lineTo(ex - pen * 5 * Math.cos(angle + side), ey - pen * 5 * Math.sin(angle + side));
        }
      }
      markup.stroke();
    }
    return { image: base, layer };
  } finally { bitmap.close(); }
}

function annotationDrawable(item: ToolAnnotation, rank: number) {
  const start = item.points[0]!, end = item.points.at(-1)!;
  const x = start.x * 100, y = start.y * 100, ex = end.x * 100, ey = end.y * 100;
  const dx = ex - x, dy = ey - y;
  const angle = Math.atan2(dy, dx), head = (angleOffset: number) =>
    `${ex - 4 * Math.cos(angle + angleOffset)},${ey - 4 * Math.sin(angle + angleOffset)}`;
  switch (item.shape) {
    case "box": return <rect x={Math.min(x, ex)} y={Math.min(y, ey)} width={Math.abs(dx)} height={Math.abs(dy)} />;
    case "brush": return item.points.length === 1 ? <circle cx={x} cy={y} r={.7} />
      : <polyline points={item.points.map(point => `${point.x * 100},${point.y * 100}`).join(" ")} />;
    case "arrow": return <polyline points={`${x},${y} ${ex},${ey} ${head(.45)} ${ex},${ey} ${head(-.45)}`} />;
    case "text": return <text x={x} y={y} fontSize="4" stroke="none">{item.text}</text>;
    case "point": return <><circle cx={x} cy={y} r={1.8} /><text x={x} y={y} textAnchor="middle" dominantBaseline="central" fontSize="2.5" stroke="none">{rank}</text></>;
  }
}

export function CreateToolAnnotations({ src, name, player, items, onChange, range }: {
  readonly src: string; readonly name: string; readonly items: readonly ToolAnnotation[];
  readonly onChange: (items: readonly ToolAnnotation[]) => void;
  readonly player?: RefObject<HTMLVideoElement | null> | undefined;
  readonly range?: readonly [number, number] | undefined;
}) {
  const draft = useRef<ToolAnnotation | null>(null);
  const [displayDraft, setDisplayDraft] = useState<ToolAnnotation | null>(null);
  const [mode, setMode] = useState<Shape | "erase">("point");
  const [text, setText] = useState("");
  const [time, setTime] = useState(range?.[0] ?? 0);
  const [past, setPast] = useState<readonly (readonly ToolAnnotation[])[]>([]);
  const [future, setFuture] = useState<readonly (readonly ToolAnnotation[])[]>([]);
  const update = (next: readonly ToolAnnotation[]) => { setPast(history => [...history, items]); setFuture([]); onChange(next); };
  const activeAt = (item: ToolAnnotation) => item.time == null || Math.abs(time - item.time) <= .3;
  const clampTime = (position: number) => range ? Math.min(range[1], Math.max(range[0], position)) : position;
  const add = (shape: Shape, point: ToolPoint) => ({
    id: crypto.randomUUID(), shape, points: [point], text: shape === "text" ? text.trim() : "",
    ...(player?.current ? { time: clampTime(player.current.currentTime) } : {}),
  });
  return <div className="create-tool-annotations">
    <div className="create-tool-inline" role="group" aria-label="画面标注工具">
      {(["box", "brush", "arrow", "text", "erase", "point"] as const).map(shape => <button type="button" key={shape}
        aria-pressed={mode === shape} onClick={() => setMode(shape)}>{shape === "erase" ? "橡皮擦" : labels[shape]}</button>)}
      <button type="button" disabled={!past.length} onClick={() => {
        setFuture(history => [items, ...history]); onChange(past.at(-1)!); setPast(history => history.slice(0, -1));
      }}>撤销</button>
      <button type="button" disabled={!future.length} onClick={() => {
        setPast(history => [...history, items]); onChange(future[0]!); setFuture(history => history.slice(1));
      }}>重做</button>
    </div>
    {mode === "text" && <label>标注文字<input type="text" maxLength={100} value={text} onChange={event => setText(event.target.value)} /></label>}
    <div className="create-tool-preview">
      {player ? <video ref={player} controls playsInline src={src} onLoadedMetadata={event => {
        if (range) event.currentTarget.currentTime = range[0];
      }} onSeeking={event => {
        const target = event.currentTarget;
        const next = clampTime(target.currentTime);
        if (Math.abs(next - target.currentTime) > .001) target.currentTime = next;
      }} onTimeUpdate={event => {
        const target = event.currentTarget;
        if (range && !target.paused && target.currentTime >= range[1]) { target.pause(); target.currentTime = range[0]; }
        setTime(target.currentTime);
      }} /> : <img src={src} alt={name} />}
      <svg className="create-tool-overlay create-tool-annotation-overlay" data-video={!!player} viewBox="0 0 100 100" preserveAspectRatio="none"
        role="button" tabIndex={0} aria-label="在预览上添加标注"
        onKeyDown={event => {
          if (event.key !== "Enter" && event.key !== " ") return;
          event.preventDefault();
          if (mode === "point" || (mode === "text" && text.trim())) update([...items, add(mode, { x: .5, y: .5 })]);
        }}
        onPointerDown={event => {
          if (event.button !== 0 || !event.isPrimary) return;
          const p = pointInToolPreview(event);
          player?.current?.pause();
          if (mode === "erase") {
            const nearby = [...items].reverse().filter(activeAt).find(item => {
              if (item.shape === "box") {
                const a = item.points[0]!, b = item.points.at(-1)!;
                return p.x >= Math.min(a.x, b.x) && p.x <= Math.max(a.x, b.x) && p.y >= Math.min(a.y, b.y) && p.y <= Math.max(a.y, b.y);
              }
              return item.points.some(q => Math.hypot(p.x - q.x, p.y - q.y) < .08);
            });
            if (nearby) update(items.filter(item => item.id !== nearby.id));
            return;
          }
          if (mode === "text" && !text.trim()) return;
          if (mode === "point" || mode === "text") { update([...items, add(mode, p)]); return; }
          event.currentTarget.setPointerCapture(event.pointerId);
          draft.current = add(mode, p); setDisplayDraft(draft.current);
        }}
        onPointerMove={event => {
          if (!draft.current || !event.currentTarget.hasPointerCapture(event.pointerId)) return;
          const p = pointInToolPreview(event), current = draft.current;
          draft.current = { ...current, points: current.shape === "brush" ? [...current.points, p] : [current.points[0]!, p] };
          setDisplayDraft(draft.current);
        }}
        onPointerUp={() => { if (draft.current) update([...items, draft.current]); draft.current = null; setDisplayDraft(null); }}
        onLostPointerCapture={() => { draft.current = null; setDisplayDraft(null); }}>
        {[...items, ...(displayDraft ? [displayDraft] : [])].map((item, index) => activeAt(item)
          ? <g key={item.id} strokeWidth=".55" strokeLinecap="round" strokeLinejoin="round">{annotationDrawable(item, index + 1)}</g> : null)}
      </svg>
    </div>
    {items.length > 0 && <ul className="create-tool-annotation-list">{describeToolAnnotations(items).map((caption, index) => {
      const item = items[index]!;
      return <li key={item.id}>
        {item.time == null ? <span>{caption}</span> : <button type="button" onClick={() => {
          if (player?.current) { player.current.pause(); player.current.currentTime = item.time!; }
        }}>{caption}</button>}
        <button type="button" aria-label={`删除标注 ${index + 1}`} onClick={() => update(items.filter(mark => mark.id !== item.id))}>删除</button>
      </li>;
    })}</ul>}
  </div>;
}
