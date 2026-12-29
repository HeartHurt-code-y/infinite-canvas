import { useEffect, useState } from "react";
import { createPortal } from "react-dom";
import { ChevronLeft, ChevronRight, Plus, Search, SlidersHorizontal, Star, X } from "lucide-react";
import { ImeInput, ImeTextarea } from "../../components/ImeTextField";
import { useModalFocusTrap } from "../../components/useModalFocusTrap";
import { EMPTY_FILM_GUIDANCE, filmGuidanceInstruction, type FilmGuidance } from "../../lib/filmGuidance";
import { filmGuidancePresets, localFilmStyles, type FilmGuidanceKind } from "./filmGuidancePresets";
import compositionIcon from "./assets/film-guidance/composition.png";
import paletteIcon from "./assets/film-guidance/palette.png";
import styleIcon from "./assets/film-guidance/style.png";
import toggleIcon from "./assets/film-guidance/toggle.png";
import styleFrame from "./assets/film-guidance/style-frame.png";
import "./CanvasFilmGuidance.css";

const guideFields = {
  style: { title: "风格", select: "选择影视风格", icon: styleIcon },
  palette: { title: "配色", select: "选择配色", icon: paletteIcon },
  composition: { title: "构图", select: "选择构图", icon: compositionIcon },
};
const guideOrder = ["style", "palette", "composition"] as const;
const libraryPreference = "canvas.filmGuidance.presets";

type LibraryTab = "mine" | "official" | "lib" | "recent";
type FilmGuideHistory = { readonly favorites: readonly string[]; readonly recent: readonly string[] };

function readLibrary(): FilmGuideHistory {
  const empty = { favorites: [], recent: [] };
  try {
    const data = JSON.parse(localStorage.getItem(libraryPreference) ?? "null");
    if (!data) return empty;
    return {
      favorites: Array.isArray(data.favorites) ? data.favorites.filter((item: unknown) => typeof item === "string") : [],
      recent: Array.isArray(data.recent) ? data.recent.filter((item: unknown) => typeof item === "string") : [],
    };
  } catch { return empty; }
}

function findGuidancePreset(kind: FilmGuidanceKind, guide: FilmGuidance) {
  if (kind === "palette") {
    return filmGuidancePresets.palette.find(preset => preset.colors?.join().toLowerCase() === guide.palette.join().toLowerCase());
  }
  const options = kind === "style" ? [...filmGuidancePresets.style, ...localFilmStyles] : filmGuidancePresets.composition;
  return options.find(preset => preset.instruction === guide[kind] || preset.name === guide[kind]);
}

export function CanvasFilmGuidanceToggle({ expanded, controls, onToggle }: {
  readonly expanded: boolean;
  readonly controls: string;
  readonly onToggle: () => void;
}) {
  return <button type="button" className="canvas-film-guidance-trigger" aria-label="影视指导" aria-expanded={expanded}
    aria-controls={controls} data-tooltip="影视指导" onClick={onToggle}><img src={toggleIcon} alt="" draggable={false} /></button>;
}

function Swatches({ colors }: { readonly colors: readonly string[] }) {
  return <span className="canvas-film-swatches" aria-hidden="true">{colors.map((color, index) =>
    <span key={index} style={{ backgroundColor: color }} />)}</span>;
}

export function CanvasFilmGuidance({ id, active, expanded, value, onApply }: {
  readonly id: string;
  readonly active: boolean;
  readonly expanded: boolean;
  readonly value: FilmGuidance | undefined;
  readonly onApply: (value: FilmGuidance | undefined) => void;
}) {
  const [picker, setPicker] = useState<FilmGuidanceKind>();
  const guide = value ?? EMPTY_FILM_GUIDANCE;
  const apply = (next: FilmGuidance) => onApply(filmGuidanceInstruction(next) ? next : undefined);
  useEffect(() => {
    if (!active || !expanded) setPicker(undefined);
  }, [active, expanded]);

  return <div className="canvas-film-guidance" id={id} role="region" aria-label="影视指导" data-expanded={expanded}
    data-reserve-editor-space=""
    aria-hidden={!expanded || undefined} inert={!expanded}>
    <div className="canvas-film-guidance__cards">{guideOrder.map(kind => {
      const { title, select, icon } = guideFields[kind];
      const preset = findGuidancePreset(kind, guide);
      const name = kind === "palette"
        ? guide.palette.length ? guide.paletteName || preset?.name || "自定义配色" : ""
        : preset?.name || guide[kind];
      return <div className="canvas-film-guidance__card" key={kind}>
        <button type="button" aria-label={name ? title + "：" + name : select} aria-haspopup="dialog"
          aria-expanded={picker === kind} onClick={() => setPicker(kind)}>
          <span className="canvas-film-guidance__preview" data-selected={Boolean(name)}>
            {preset?.image ? <img src={preset.image} alt="" draggable={false} />
              : kind === "palette" && name ? <Swatches colors={guide.palette} /> : <img src={icon} alt="" draggable={false} />}
          </span>
          <span className="canvas-film-guidance__label" data-selected={Boolean(name)}>{name || title}</span>
        </button>
        {name && <button type="button" className="canvas-film-guidance__clear" aria-label={"清除" + title} data-tooltip={"清除" + title}
          onClick={() => apply(kind === "palette" ? { ...guide, palette: [], paletteName: undefined } : { ...guide, [kind]: "" })}><X size={12} /></button>}
      </div>;
    })}</div>
    {active && expanded && picker && <FilmGuidancePicker key={picker} kind={picker} guide={guide} onApply={apply} onClose={() => setPicker(undefined)} />}
  </div>;
}

function FilmGuidancePicker({ kind, guide, onApply, onClose }: {
  readonly kind: FilmGuidanceKind;
  readonly guide: FilmGuidance;
  readonly onApply: (value: FilmGuidance) => void;
  readonly onClose: () => void;
}) {
  const { title } = guideFields[kind];
  const trap = useModalFocusTrap({ active: true, onEscape: onClose });
  const [tab, setTab] = useState<LibraryTab>("official");
  const [query, setQuery] = useState("");
  const [selection, setSelection] = useState(findGuidancePreset(kind, guide)?.id);
  const [gridStyle, setGridStyle] = useState(false);
  const [editing, setEditing] = useState(false);
  const [draft, setDraft] = useState(guide);
  const [library, setLibrary] = useState(readLibrary);
  const styles = kind === "style";
  const tabs: readonly (readonly [LibraryTab, string])[] = styles
    ? [["mine", "我的风格库"], ["official", "影视风格库"], ["recent", "最近使用"]]
    : [["mine", "我的" + title], ["official", "官方" + title]];
  const official = filmGuidancePresets[kind];
  const all = styles ? [...official, ...localFilmStyles] : official;
  const source = tab === "official" ? official : tab === "lib" ? localFilmStyles :
    tab === "recent" ? library.recent.flatMap(id => all.find(preset => preset.id === id) ?? []) :
    all.filter(preset => library.favorites.includes(preset.id));
  const options = source.filter(preset => preset.name.includes(query.trim()));
  const selected = options.find(preset => preset.id === selection) ?? (styles && tab === "official" && !gridStyle ? options[0] : undefined);
  const carousel = styles && tab === "official" && !gridStyle;
  const index = selected ? options.indexOf(selected) : -1;
  const canApply = editing ? kind === "palette" ? draft.palette.length > 0
    : Boolean(draft[kind].trim() || (kind === "style" && draft.rhythm.trim())) : selected != null;

  function persist(next: FilmGuideHistory) {
    setLibrary(next);
    try { localStorage.setItem(libraryPreference, JSON.stringify(next)); }
    catch { /* 画布上的选择仍可正常保存。 */ }
  }

  function toggleFavorite(id: string) {
    const favorites = library.favorites.includes(id) ? library.favorites.filter(item => item !== id) : [...library.favorites, id];
    persist({ ...library, favorites });
  }

  function confirm() {
    if (!canApply) return;
    if (editing) onApply(draft);
    else if (selected) {
      onApply(kind === "palette" ? { ...guide, palette: selected.colors ?? [], paletteName: selected.name }
        : { ...guide, [kind]: selected.instruction });
      if (styles) persist({ ...library, recent: [selected.id, ...library.recent.filter(id => id !== selected.id)].slice(0, 30) });
    }
    onClose();
  }

  function beginEdit() {
    setTab("mine");
    setEditing(true);
    setDraft(guide);
  }

  return createPortal(<div className="canvas-tool-backdrop canvas-film-picker-backdrop" onPointerDown={event => {
    if (event.target === event.currentTarget) onClose();
  }}>
    <section ref={trap.ref} {...trap.containerProps} className="canvas-film-picker" role="dialog" aria-modal="true" aria-label={"影视指导 · " + title}>
      <header className="canvas-film-picker__header">
        <nav aria-label={title + "来源"}>{tabs.map(([next, label]) => <button type="button" key={next} aria-pressed={tab === next}
          onClick={() => { setTab(next); setEditing(false); setQuery(""); setSelection(findGuidancePreset(kind, guide)?.id); }}>{label}</button>)}</nav>
        <button type="button" className="canvas-film-picker__icon" aria-label="关闭" onClick={onClose}><X size={16} /></button>
      </header>
      <div className="canvas-film-picker__tools">
        {!editing && <label><Search size={16} aria-hidden="true" /><ImeInput type="search" aria-label={"搜索" + title} placeholder={"搜索" + title}
          value={query} onValueChange={setQuery} /></label>}
        {!editing && (kind === "palette" || tab === "mine") && <button type="button" className="canvas-film-picker__new"
          onClick={beginEdit}><Plus size={16} />{kind === "palette" ? "创建配色" : "自定义" + title}</button>}
        {!editing && styles && tab === "official" && <button type="button" className="canvas-film-picker__icon" aria-label="切换视图"
          aria-pressed={gridStyle} onClick={() => setGridStyle(value => !value)}><SlidersHorizontal size={16} /></button>}
      </div>
      {editing ? <div className="canvas-film-picker__custom">
        {kind === "palette" ? <>
          <label>配色名称<ImeInput value={draft.paletteName ?? ""} maxLength={60}
            onValueChange={paletteName => setDraft(previous => ({ ...previous, paletteName }))} /></label>
          <div className="canvas-film-picker__colors">{draft.palette.map((color, offset) => <div key={offset}>
            <input type="color" aria-label={"颜色 " + (offset + 1)} value={color}
              onChange={event => {
                const next = [...draft.palette];
                next[offset] = event.target.value;
                setDraft(previous => ({ ...previous, palette: next }));
              }} />
            <button type="button" className="canvas-film-picker__icon" aria-label={"移除颜色 " + (offset + 1)}
              onClick={() => setDraft(previous => ({ ...previous, palette: previous.palette.filter((_, index) => index !== offset) }))}><X size={14} /></button>
          </div>)}
          <button type="button" className="canvas-film-picker__new" disabled={draft.palette.length >= 5}
            onClick={() => setDraft(previous => ({ ...previous, palette: [...previous.palette, "#888888"] }))}><Plus size={16} />添加颜色</button></div>
        </> : <>
          <label>{title}<ImeTextarea rows={3} maxLength={240} value={draft[kind]}
            onValueChange={text => setDraft(previous => ({ ...previous, [kind]: text }))} /></label>
          {styles && <label>画面节奏<ImeTextarea rows={3} maxLength={240} value={draft.rhythm}
            onValueChange={rhythm => setDraft(previous => ({ ...previous, rhythm }))} /></label>}
        </>}
      </div> : carousel && selected ? <div className="canvas-film-picker__carousel">
        <div className="canvas-film-picker__slides">
          {options.slice(Math.max(0, index - 1), index + 2).map(preset => <button type="button" className="canvas-film-picker__slide"
            key={preset.id} data-offset={options.indexOf(preset) - index} aria-label={preset.name} aria-pressed={preset.id === selected.id}
            onClick={() => setSelection(preset.id)}>
            <img src={preset.image} alt="" draggable={false} />
            {preset.id === selected.id && <img className="canvas-film-picker__style-frame" src={styleFrame} alt="" draggable={false} />}
          </button>)}
          <button type="button" className="canvas-film-picker__step" data-side="previous" aria-label="上一个" disabled={index <= 0}
            onClick={() => setSelection(options[index - 1]?.id)}><ChevronLeft size={16} /></button>
          <button type="button" className="canvas-film-picker__step" data-side="next" aria-label="下一个" disabled={index >= options.length - 1}
            onClick={() => setSelection(options[index + 1]?.id)}><ChevronRight size={16} /></button>
        </div>
        <div className="canvas-film-picker__style-title"><span>{selected.name}</span>
          <button type="button" className="canvas-film-picker__star" aria-label="收藏" aria-pressed={library.favorites.includes(selected.id)}
            onClick={() => toggleFavorite(selected.id)}><Star size={16} fill="currentColor" /></button>
        </div>
      </div> : <div className="canvas-film-picker__scroll">
        {options.length ? <div className="canvas-film-picker__grid">{options.map(preset => <article key={preset.id}>
          <button type="button" className="canvas-film-picker__choice" aria-label={preset.name} aria-pressed={preset.id === selected?.id}
            onClick={() => setSelection(preset.id)}>
            <span className="canvas-film-picker__photo">
              {preset.image ? <img src={preset.image} alt="" loading="lazy" draggable={false} /> : <span>{preset.instruction}</span>}
              {preset.colors && <Swatches colors={preset.colors} />}
            </span><span>{preset.name}</span>
          </button>
          <button type="button" className="canvas-film-picker__star" aria-label={"收藏 " + preset.name}
            aria-pressed={library.favorites.includes(preset.id)} onClick={() => toggleFavorite(preset.id)}><Star size={14} fill="currentColor" /></button>
        </article>)}</div> : <p className="canvas-film-picker__empty">{query ? "没有匹配的" + title : "暂无" + title}</p>}
      </div>}
      <footer className="canvas-film-picker__footer">
        {!editing && selected?.image && <img src={selected.image} alt="" draggable={false} />}
        <div><button type="button" onClick={onClose}>取消</button>
          <button type="button" data-primary disabled={!canApply} onClick={confirm}>确定</button></div>
      </footer>
    </section>
  </div>, document.body);
}
