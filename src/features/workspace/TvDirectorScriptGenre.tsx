import { useEffect, useEffectEvent, useRef, useState } from "react";
import { ChevronLeft, ChevronRight, Pencil, Plus, X } from "lucide-react";
import { DIRECTOR_SCRIPT_CATALOG, type DirectorPresetOption } from "./tvDirector";

const genres = DIRECTOR_SCRIPT_CATALOG.genres;
const genreStep = 48;

function wrapIndex(index: number) {
  return ((index % genres.length) + genres.length) % genres.length;
}

function GenreWheel({ value, unavailable, mirrored = false, onChange }: {
  readonly value: string;
  readonly unavailable: string;
  readonly mirrored?: boolean;
  readonly onChange: (key: string) => void;
}) {
  const activeIndex = Math.max(0, genres.findIndex(genre => genre.key === value));
  const wheel = useRef<HTMLDivElement>(null);
  const pointer = useRef<{ id: number; startY: number; dragging: boolean } | null>(null);
  const [offset, setOffset] = useState(0);

  function moveBy(steps: number) {
    const direction = Math.sign(steps);
    let index = wrapIndex(activeIndex + steps);
    if (genres[index]?.key === unavailable) index = wrapIndex(index + direction);
    const next = genres[index];
    if (next) onChange(next.key);
    return next?.key;
  }

  const onWheel = useEffectEvent((steps: number) => moveBy(steps));
  useEffect(() => {
    const element = wheel.current;
    if (!element) return;
    let delta = 0;
    let lastScroll = 0;
    const scroll = (event: WheelEvent) => {
      event.preventDefault();
      if (pointer.current?.dragging) return;
      if (event.timeStamp - lastScroll > 140) delta = 0;
      lastScroll = event.timeStamp;
      delta += event.deltaY * (event.deltaMode === 0 ? 1 : genreStep);
      const steps = Math.trunc(delta / genreStep);
      if (!steps) return;
      delta -= steps * genreStep;
      onWheel(steps);
    };
    element.addEventListener("wheel", scroll, { passive: false });
    return () => element.removeEventListener("wheel", scroll);
  }, []);

  return <div className="director-preset__wheel" data-mirrored={mirrored || undefined}
    role="group" aria-label={mirrored ? "融合题材列表" : "主类型"}>
    <div className="director-preset__wheel-window" ref={wheel} data-dragging={offset !== 0 || undefined}
      onPointerDown={event => {
        if (!event.isPrimary || event.button !== 0) return;
        pointer.current = { id: event.pointerId, startY: event.clientY, dragging: false };
      }}
      onPointerMove={event => {
        const gesture = pointer.current;
        if (!gesture || gesture.id !== event.pointerId) return;
        const distance = event.clientY - gesture.startY;
        if (!gesture.dragging && Math.abs(distance) < 5) return;
        if (!gesture.dragging) event.currentTarget.setPointerCapture(event.pointerId);
        gesture.dragging = true;
        setOffset(distance);
      }}
      onPointerUp={event => {
        const gesture = pointer.current;
        if (!gesture || gesture.id !== event.pointerId) return;
        if (gesture.dragging) moveBy(Math.round((gesture.startY - event.clientY) / genreStep));
        pointer.current = null;
        setOffset(0);
      }}
      onLostPointerCapture={() => { pointer.current = null; setOffset(0); }}
      onPointerCancel={() => { pointer.current = null; setOffset(0); }}
      onKeyDown={event => {
        if (event.key !== "ArrowDown" && event.key !== "ArrowUp") return;
        event.preventDefault();
        const next = moveBy(event.key === "ArrowDown" ? 1 : -1);
        if (next) wheel.current?.querySelector<HTMLButtonElement>("[data-genre-key=" + CSS.escape(next) + "]")?.focus({ preventScroll: true });
      }}>
      {genres.map((genre, index) => {
        const half = Math.floor(genres.length / 2);
        const distance = wrapIndex(index - activeIndex + half) - half;
        return <button key={genre.key} data-genre-key={genre.key} type="button" aria-pressed={index === activeIndex}
          disabled={genre.key === unavailable} tabIndex={index === activeIndex ? 0 : -1}
          style={{ translate: "0 " + ((distance * genreStep + offset) - genreStep / 2) + "px" }}
          onClick={() => onChange(genre.key)}>
          <span aria-hidden="true">{genre.coverUrl ? <img src={genre.coverUrl} alt="" draggable={false} /> : <Pencil size={16} />}</span>
          <span>{genre.name}</span>
        </button>;
      })}
    </div>
    {mirrored ? <ChevronRight size={12} aria-hidden="true" /> : <ChevronLeft size={12} aria-hidden="true" />}
  </div>;
}

function GenrePreview({ genre, fusion, text, onText }: {
  readonly genre: DirectorPresetOption | undefined;
  readonly fusion?: boolean;
  readonly text: string;
  readonly onText: (value: string) => void;
}) {
  if (!genre) return null;
  return <div className="director-preset__genre-preview" data-fusion={fusion || undefined}>
    {genre.freeInput ? <textarea aria-label={fusion ? "自定义融合题材" : "自定义主类型"} placeholder="输入其他题材类型…"
      maxLength={20} value={text} onChange={event => onText(event.target.value)} /> : <>
      {genre.coverUrl ? <img src={genre.coverUrl} alt="" draggable={false} /> : null}
      <span>{genre.name}</span>
    </>}
  </div>;
}

export function TvDirectorScriptGenre({ genre, fusion, customGenre, customFusion, onGenre, onFusion, onCustomGenre, onCustomFusion }: {
  readonly genre: DirectorPresetOption | undefined;
  readonly fusion: DirectorPresetOption | undefined;
  readonly customGenre: string;
  readonly customFusion: string;
  readonly onGenre: (key: string) => void;
  readonly onFusion: (key: string) => void;
  readonly onCustomGenre: (text: string) => void;
  readonly onCustomFusion: (text: string) => void;
}) {
  return <div className="director-preset__genre-stage">
    <GenreWheel value={genre?.key ?? ""} unavailable={fusion?.key ?? ""} onChange={onGenre} />
    <div className="director-preset__genre-display" data-paired={!!fusion || undefined}>
      <GenrePreview genre={genre} text={customGenre} onText={onCustomGenre} />
      {fusion ? <>
        <GenrePreview genre={fusion} fusion text={customFusion} onText={onCustomFusion} />
        <button type="button" className="director-preset__fusion-remove" aria-label="移除融合题材"
          onClick={() => onFusion("")}><X size={12} aria-hidden="true" /></button>
      </> : <button type="button" className="director-preset__fusion-add"
        onClick={() => onFusion(genres.find(item => item.key !== genre?.key)?.key ?? "")}>
        <Plus size={24} aria-hidden="true" />融合题材
      </button>}
    </div>
    {fusion ? <GenreWheel value={fusion.key} unavailable={genre?.key ?? ""} mirrored onChange={onFusion} /> : null}
  </div>;
}
