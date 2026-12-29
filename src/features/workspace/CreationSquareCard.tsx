import { useRef, useState, type PointerEvent as ReactPointerEvent } from "react";
import { createPortal } from "react-dom";
import { Check, ChevronLeft, ChevronRight, Eye, MoreHorizontal, Pencil, UserRound } from "lucide-react";
import { squareTabs, type SquareItem } from "./creationSquareCatalog";

type Point = { x: number; y: number };

export function CreationSquareCard({ item, order, compactPreview, onToggle, onDetail, onEdit, onMenu, onDrop }: {
  item: SquareItem;
  order: number;
  compactPreview: boolean;
  onToggle: () => void;
  onDetail: () => void;
  onEdit?: (() => void) | undefined;
  onMenu: (at: Point) => void;
  onDrop?: ((point: Point) => void) | undefined;
}) {
  const drag = useRef<{ id: number; x: number; y: number; moved: boolean } | null>(null);
  const ghost = useRef<HTMLDivElement>(null);
  const ignoreClick = useRef(false);
  const [ghostStart, setGhostStart] = useState<Point | null>(null);
  const [frame, setFrame] = useState(0);
  const category = squareTabs.find(tab => tab.id === item.category)?.label ?? "";
  const character = item.category === "character";
  const prompt = item.category === "prompt";
  const showDetail = character || prompt || item.category === "style" || item.category === "rhythm" || item.category === "effect";
  const image = character ? item.gallery[frame]?.src : "image" in item ? item.image : undefined;
  const compactImage = character && compactPreview && frame === 0 ? item.compactImage : undefined;
  const preview = image ? <img src={image} alt="" draggable={false} loading="lazy" decoding="async" /> : null;
  const colors = item.category === "palette" ? item.guide.colors : undefined;
  const galleryLength = character ? item.gallery.length : 0;
  const selectLabel = character ? "选择" + item.name : prompt || item.category === "effect"
    ? `选择${category}：${item.name}` : item.name;

  const start = (event: ReactPointerEvent<HTMLButtonElement>) => {
    if (!onDrop || event.button !== 0 || event.pointerType === "touch") return;
    drag.current = { id: event.pointerId, x: event.clientX, y: event.clientY, moved: false };
    event.currentTarget.setPointerCapture(event.pointerId);
  };
  const move = (event: ReactPointerEvent<HTMLButtonElement>) => {
    const gesture = drag.current;
    if (!gesture || event.pointerId !== gesture.id) return;
    if (!gesture.moved && Math.hypot(event.clientX - gesture.x, event.clientY - gesture.y) < 6) return;
    if (!gesture.moved) {
      gesture.moved = true;
      ignoreClick.current = true;
      setGhostStart({ x: event.clientX, y: event.clientY });
    }
    if (ghost.current) ghost.current.style.transform = `translate3d(${event.clientX + 12}px,${event.clientY + 12}px,0)`;
  };
  const finish = (event: ReactPointerEvent<HTMLButtonElement>, dropped: boolean) => {
    const gesture = drag.current;
    if (!gesture || event.pointerId !== gesture.id) return;
    drag.current = null;
    if (!gesture.moved) return;
    setGhostStart(null);
    if (dropped) onDrop?.({ x: event.clientX, y: event.clientY });
    requestAnimationFrame(() => { ignoreClick.current = false; });
  };

  return <article className={`canvas-square-card canvas-square-card--${item.category}`} data-selected={order > 0}
    onContextMenu={event => {
      event.preventDefault();
      event.stopPropagation();
      onMenu({ x: event.clientX, y: event.clientY });
    }}>
    <div className="canvas-square-card__cover">
      <button type="button" className="canvas-square-card__select" aria-label={selectLabel} aria-pressed={order > 0}
        onClick={() => { if (!ignoreClick.current) onToggle(); }} onPointerDown={start} onPointerMove={move}
        onPointerUp={event => finish(event, true)} onPointerCancel={event => finish(event, false)}
        onLostPointerCapture={event => finish(event, false)}>
        {compactImage ? <picture className="canvas-square-card__compact-picture">
          <source media="(min-width: 388px) and (resolution: 1.5dppx)" srcSet={compactImage} />
          {preview}
        </picture> : preview ?? (prompt ? <span className="canvas-square-card__summary">{item.prompt.text}</span>
          : !colors?.length ? <UserRound size={32} aria-hidden="true" /> : null)}
        {colors?.length ? <span className="canvas-square-card__swatches" data-no-cover={!image}
          aria-label={colors.map(color => color.toUpperCase()).join(" ")}>
          {colors.map((color, index) => <i key={index} style={{ backgroundColor: color }} />)}
        </span> : null}
      </button>
      <span className="canvas-square-card__check" aria-hidden="true">{order || <Check size={12} />}</span>
      {character && onEdit ? <button type="button" className="canvas-square-card__edit"
        aria-label={"编辑角色" + item.name} onClick={onEdit}><Pencil size={14} aria-hidden="true" /></button> : null}
      {showDetail ? <button type="button" className="canvas-square-card__detail"
        aria-label={character ? `查看${item.name}的角色资产` : `查看${category}：${item.name}`} onClick={onDetail}>
        {prompt ? <Eye size={14} aria-hidden="true" /> : character ? "查看角色资产" : "查看" + category}
      </button> : null}
      {character && galleryLength > 1 ? <>
        <button type="button" className="canvas-square-card__slide is-previous" aria-label={`上一张${item.name}预览`}
          onClick={() => setFrame((frame + galleryLength - 1) % galleryLength)}><ChevronLeft size={13} /></button>
        <button type="button" className="canvas-square-card__slide is-next" aria-label={`下一张${item.name}预览`}
          onClick={() => setFrame((frame + 1) % galleryLength)}><ChevronRight size={13} /></button>
      </> : null}
    </div>
    <div className="canvas-square-card__caption">
      <span title={item.name}>{item.name}</span>
      <button type="button" aria-label={item.name + "更多操作"} aria-haspopup="menu" className="canvas-square-card__more"
        onClick={event => {
          const bounds = event.currentTarget.getBoundingClientRect();
          onMenu({ x: bounds.left, y: bounds.bottom + 4 });
        }}><MoreHorizontal size={14} aria-hidden="true" /></button>
    </div>
    {ghostStart ? createPortal(<div aria-hidden="true" className="canvas-square-drag" ref={ghost}
      style={{ transform: `translate3d(${ghostStart.x + 12}px,${ghostStart.y + 12}px,0)` }}>
      {image ? <img src={image} alt="" draggable={false} /> : null}<span>{item.name}</span>
    </div>, document.body) : null}
  </article>;
}
