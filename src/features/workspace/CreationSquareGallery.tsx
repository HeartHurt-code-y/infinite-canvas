import { useRef, type KeyboardEvent } from "react";
import { ChevronLeft, ChevronRight } from "lucide-react";
import { LibTVMediaIcon } from "./LibTVMediaIcon";
import type { SquareGuide } from "./creationSquareCatalog";

export function CreationSquareGallery({ items, kind, activeId, onActive, onDetail, onUse, isFavorite, onFavorite, busy }: {
  items: readonly SquareGuide[];
  kind: "风格" | "节奏";
  activeId: string | undefined;
  onActive: (id: string) => void;
  onDetail: (item: SquareGuide) => void;
  onUse: (item: SquareGuide) => void;
  isFavorite: (item: SquareGuide) => boolean;
  onFavorite: (item: SquareGuide) => void;
  busy: boolean;
}) {
  const found = items.findIndex(item => item.id === activeId);
  const index = Math.max(0, found);
  const lead = items[index];
  const pointer = useRef<number | null>(null);
  const suppressClick = useRef(false);
  const move = (offset: number) => {
    const target = items[index + offset];
    if (target) onActive(target.id);
  };
  const onKey = (event: KeyboardEvent) => {
    if (event.key !== "ArrowLeft" && event.key !== "ArrowRight") return;
    event.preventDefault();
    move(event.key === "ArrowLeft" ? -1 : 1);
  };
  if (!lead) return null;
  return <section className="canvas-square-gallery" aria-label={kind + "画廊"}>
    <div className="canvas-square-gallery__track" onKeyDown={onKey}
      onPointerDown={event => {
        if (event.button === 0 && !(event.target instanceof Element && event.target.closest(".canvas-square-gallery__arrow"))) {
          pointer.current = event.clientX;
          suppressClick.current = false;
        }
      }}
      onPointerUp={event => {
        if (pointer.current === null) return;
        const delta = event.clientX - pointer.current;
        pointer.current = null;
        if (Math.abs(delta) < 24) return;
        suppressClick.current = true;
        move(delta > 0 ? -1 : 1);
        requestAnimationFrame(() => { suppressClick.current = false; });
      }}
      onPointerCancel={() => { pointer.current = null; }}>
      {items.slice(Math.max(0, index - 2), index + 3).map(item => {
        const position = items.indexOf(item) - index;
        return <button type="button" key={item.id} className="canvas-square-gallery__cover"
          data-position={position} aria-pressed={position === 0} aria-label={item.name}
          onClick={() => {
            if (suppressClick.current) return;
            if (position === 0) onDetail(item);
            else onActive(item.id);
          }}>
          {item.image ? <img src={item.image} alt="" draggable={false} /> : null}
        </button>;
      })}
      <button type="button" className="canvas-square-gallery__arrow is-previous" aria-label="上一个"
        disabled={index === 0} onClick={() => move(-1)}><ChevronLeft size={16} /></button>
      <button type="button" className="canvas-square-gallery__arrow is-next" aria-label="下一个"
        disabled={index >= items.length - 1} onClick={() => move(1)}><ChevronRight size={16} /></button>
    </div>
    <div className="canvas-square-gallery__caption">
      <p>{lead.name}</p>
      <button type="button" aria-label={isFavorite(lead) ? "取消收藏" : "收藏"}
        aria-pressed={isFavorite(lead)} onClick={() => onFavorite(lead)}>
        <LibTVMediaIcon name={isFavorite(lead) ? "start-f" : "start-l"} size={15} />
      </button>
    </div>
    <div className="canvas-square-gallery__actions">
      <button type="button" className="canvas-square__secondary" onClick={() => onDetail(lead)}>查看{kind}</button>
      <button type="button" className="canvas-square__primary" disabled={busy} onClick={() => onUse(lead)}>添加到画布</button>
    </div>
  </section>;
}
