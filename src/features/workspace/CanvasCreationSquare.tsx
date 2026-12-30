import { useQuery } from "@tanstack/react-query";
import {
  ChevronLeft, ChevronRight, Clapperboard, Contrast, Grid2X2, List, Minimize2,
  Palette, Plus, ScanLine, SlidersHorizontal, Sparkles, Text, UserRound, X,
} from "lucide-react";
import { useEffect, useId, useLayoutEffect, useRef, useState, type CSSProperties, type KeyboardEvent } from "react";
import { CanvasSelect } from "../../components/CanvasSelect";
import { ImeInput } from "../../components/ImeTextField";
import { SearchableMultiSelect } from "../../components/SearchableMultiSelect";
import { backendErrorMessage, isDesktopRuntime } from "../../lib/backend";
import { listBrandModels } from "../../lib/brandModels";
import { copyTextToClipboard } from "../../lib/clipboard";
import { toast } from "../../lib/toast";
import { readRecentVideoEffects, readVideoEffectFavorites, saveVideoEffectFavorites } from "../../lib/videoEffectTemplates";
import { CanvasContextMenu, type CanvasContextMenuItem } from "./CanvasContextMenu";
import type { CharacterVoice } from "./CharacterVoicePicker";
import { CreationSquareCard } from "./CreationSquareCard";
import { CreationSquareDetail, CreationSquarePromptForm, SquareModal } from "./CreationSquareDetail";
import { CreationSquareGallery } from "./CreationSquareGallery";
import { CreationSquarePaletteEditor } from "./CreationSquarePaletteEditor";
import { LibTVMediaIcon } from "./LibTVMediaIcon";
import { CHARACTER_FIELDS, CHARACTER_LIBRARY_QUERY_KEY } from "./characterStudioModel";
import { readCanvasPromptPresets, updateCanvasPromptPresets, type CanvasPromptPreset } from "./canvasPromptPresetShelf";
import {
  squareCharacters, squareEffects, squareGuideCards, squarePaletteCards, squarePersonalCharacters, squarePromptCards, squareTabs,
  type SquareCategory, type SquareCharacterEditor, type SquareGuide, type SquareItem,
} from "./creationSquareCatalog";
import { squareGuidance } from "./creationSquareGuidance";
import { newSquarePalette, readSquarePalettes, updateSquarePalettes, type SquarePalette } from "./creationSquarePalettes";
import { squareOfficialPrompts } from "./creationSquarePrompts";
import "./CanvasCreationSquare.css";

export const CREATION_SQUARE_ID = "canvas-creation-square";

type Point = { x: number; y: number };
type Layout = "gallery" | "grid" | "list";
type SquareScope = "official" | "mine" | "recent";
type RoleFilter = "gender" | "age" | "region";
const roleFilters = ["gender", "age", "region"] as const;
const favoriteKey = "canvas-creation-square-favorites";
const recentKey = "canvas-creation-square-recent";
const squarePinKey = "canvas-material-square-pinned";
const DEFAULT_WIDTH = 320;
const MIN_WIDTH = 256;
const MAX_WIDTH = 640;
const categoryIcons = {
  character: UserRound, style: Contrast, palette: Palette, composition: ScanLine,
  rhythm: Clapperboard, effect: Sparkles, prompt: Text,
};

function readSquareIds(key: string): string[] {
  try {
    const stored: unknown = JSON.parse(localStorage.getItem(key) ?? "[]");
    return Array.isArray(stored) ? stored.filter((value): value is string => typeof value === "string") : [];
  } catch {
    return [];
  }
}

function readMyPrompts() {
  try { return { items: readCanvasPromptPresets(), error: null }; }
  catch (error) { return { items: [], error }; }
}

function readMyPalettes() {
  try { return { items: readSquarePalettes(), error: null }; }
  catch (error) { return { items: [], error }; }
}

function SquareTabStrip({ category, onChange, panelId, locked }: {
  category: SquareCategory;
  onChange: (category: SquareCategory) => void;
  panelId: string;
  locked: boolean;
}) {
  const scroll = useRef<HTMLDivElement>(null);
  const [edges, setEdges] = useState({ left: false, right: true });
  const drag = useRef<{ pointerId: number; x: number; left: number; moved: boolean } | null>(null);
  const skipClick = useRef(false);
  const measure = () => {
    const e = scroll.current;
    if (!e) return;
    const left = e.scrollLeft > 1;
    const right = e.scrollWidth - e.clientWidth - e.scrollLeft > 1;
    setEdges(current => current.left === left && current.right === right ? current : { left, right });
  };
  useEffect(() => {
    const e = scroll.current;
    if (!e) return;
    const resize = new ResizeObserver(measure);
    resize.observe(e);
    return () => resize.disconnect();
  }, []);
  const scrollTabs = (direction: -1 | 1) => scroll.current?.scrollBy({ left: direction * 112, behavior: "smooth" });
  const onKey = (event: KeyboardEvent<HTMLButtonElement>, index: number) => {
    if (locked) return;
    let next: number;
    switch (event.key) {
      case "ArrowLeft": next = (index - 1 + squareTabs.length) % squareTabs.length; break;
      case "ArrowRight": next = (index + 1) % squareTabs.length; break;
      case "Home": next = 0; break;
      case "End": next = squareTabs.length - 1; break;
      default: return;
    }
    const tab = squareTabs[next];
    if (!tab) return;
    event.preventDefault();
    onChange(tab.id);
    document.getElementById(panelId + tab.id)?.focus();
  };
  return <div className="canvas-square__tab-header">
    <div className="canvas-square__tab-controls" data-scroll-left={edges.left} data-scroll-right={edges.right}>
      <div ref={scroll} className="canvas-square__tab-scroll" role="group" aria-label="素材广场分类滚动区域" onScroll={measure}
        onWheel={event => {
          if (event.deltaX === 0) event.currentTarget.scrollLeft += event.deltaY;
        }}
        onPointerDown={event => {
          if (event.pointerType === "mouse" && event.button === 0) {
            drag.current = { pointerId: event.pointerId, x: event.clientX, left: event.currentTarget.scrollLeft, moved: false };
          }
        }}
        onPointerMove={event => {
          const gesture = drag.current;
          if (!gesture || gesture.pointerId !== event.pointerId) return;
          const movement = event.clientX - gesture.x;
          if (!gesture.moved && Math.abs(movement) < 5) return;
          if (!gesture.moved) {
            gesture.moved = true;
            skipClick.current = true;
            event.currentTarget.setPointerCapture(event.pointerId);
          }
          event.currentTarget.scrollLeft = gesture.left - movement;
        }}
        onPointerUp={() => { drag.current = null; requestAnimationFrame(() => { skipClick.current = false; }); }}
        onPointerCancel={() => { drag.current = null; skipClick.current = false; }}
        onPointerLeave={() => { if (drag.current && !drag.current.moved) drag.current = null; }}>
        <div role="tablist" aria-label="素材广场分类" className="canvas-square__tabs">
          {squareTabs.map(({ id, label }, index) => (
            <button key={id} type="button" role="tab" id={panelId + id} aria-controls={panelId}
              aria-selected={id === category} tabIndex={id === category ? 0 : -1} disabled={locked && id !== category}
              onClick={() => { if (!skipClick.current) onChange(id); }}
              onKeyDown={event => onKey(event, index)}>{label}</button>
          ))}
        </div>
      </div>
      {edges.left ? <button type="button" className="canvas-square__tab-arrow is-left" aria-label="向左滚动素材广场分类"
        onClick={() => scrollTabs(-1)}><ChevronLeft size={15} /></button> : null}
      {edges.right ? <button type="button" className="canvas-square__tab-arrow is-right" aria-label="向右滚动素材广场分类"
        onClick={() => scrollTabs(1)}><ChevronRight size={15} /></button> : null}
    </div>
  </div>;
}

export function CanvasCreationSquare({ onClose, onUse, onCharacterStudio, replace, transient = false, onTransientClose }: {
  onClose: () => void;
  onUse: (items: readonly SquareItem[], point?: Point) => Promise<boolean>;
  onCharacterStudio: (start: SquareCharacterEditor) => void;
  replace?: { category: SquareCategory; id: string; scope?: "lib" } | undefined;
  transient?: boolean | undefined;
  onTransientClose?: (() => void) | undefined;
}) {
  const panelId = useId();
  const [category, setCategory] = useState<SquareCategory>(replace?.category ?? "character");
  const [scopes, setScopes] = useState<Partial<Record<SquareCategory, SquareScope>>>({});
  const scope = scopes[category] ?? "official";
  const mine = scope === "mine";
  const tab = squareTabs.find(item => item.id === category)!;
  const [expanded, setExpanded] = useState(false);
  const [pinned, setPinned] = useState(() => {
    try { return localStorage.getItem(squarePinKey) === "true"; } catch { return false; }
  });
  const drawerRef = useRef<HTMLElement>(null);
  const [width, setWidth] = useState(DEFAULT_WIDTH);
  const [searchOpen, setSearchOpen] = useState(false);
  const [query, setQuery] = useState("");
  const [limit, setLimit] = useState(30);
  const [layouts, setLayouts] = useState<Partial<Record<SquareCategory, Layout>>>({});
  const layout = layouts[category] ?? (category === "style" || category === "rhythm" ? "gallery" : "grid");
  const [galleryChoice, setGalleryChoice] = useState<string>();
  const [roleFilter, setRoleFilter] = useState<Partial<Record<RoleFilter, readonly string[]>>>({});
  const [promptDensity, setPromptDensity] = useState(4);
  const [toolbarPopup, setToolbarPopup] = useState<"layout" | "filter" | "density" | null>(null);
  const [commercial, setCommercial] = useState(false);
  const [effectModel, setEffectModel] = useState("");
  const [favorites, setFavorites] = useState(() => readSquareIds(favoriteKey));
  const [recent, setRecent] = useState(() => readSquareIds(recentKey));
  const [recentEffects, setRecentEffects] = useState(readRecentVideoEffects);
  const [effectFavorites, setEffectFavorites] = useState(readVideoEffectFavorites);
  const [personal, setPersonal] = useState(readMyPrompts);
  const [palettes, setPalettes] = useState(readMyPalettes);
  const [selected, setSelected] = useState<readonly string[]>([]);
  const [detail, setDetail] = useState<SquareItem | null>(null);
  const [roleVoices, setRoleVoices] = useState<Partial<Record<string, CharacterVoice | undefined>>>({});
  const [menu, setMenu] = useState<{ item: SquareItem; at: Point } | null>(null);
  const [draft, setDraft] = useState<CanvasPromptPreset | null>(null);
  const [paletteDraft, setPaletteDraft] = useState<SquarePalette | null>(null);
  const [deletePalette, setDeletePalette] = useState<SquarePalette | null>(null);
  const [deletePrompt, setDeletePrompt] = useState<CanvasPromptPreset | null>(null);
  const [busy, setBusy] = useState(false);
  const busyRef = useRef(false);
  const listing = useRef<HTMLDivElement>(null);
  const [expandedBody, setExpandedBody] = useState<HTMLElement | null>(null);
  const searchToggle = useRef<HTMLButtonElement>(null);
  const filterToggle = useRef<HTMLButtonElement>(null);
  const resize = useRef<{ x: number; width: number } | null>(null);
  const roleQuery = useQuery({ queryKey: CHARACTER_LIBRARY_QUERY_KEY, queryFn: listBrandModels,
    enabled: category === "character" && mine && isDesktopRuntime(), retry: false });

  useLayoutEffect(() => {
    const shell = drawerRef.current?.closest<HTMLElement>(".workspace-shell");
    if (!shell) return;
    if (pinned && !expanded) {
      shell.style.setProperty("--canvas-square-pinned-width", `${width}px`);
    } else {
      shell.style.removeProperty("--canvas-square-pinned-width");
    }
    return () => {
      shell.style.removeProperty("--canvas-square-pinned-width");
    };
  }, [expanded, pinned, width]);

  const togglePin = () => {
    setPinned((current) => {
      const next = !current;
      try { localStorage.setItem(squarePinKey, String(next)); } catch { /* ignore */ }
      return next;
    });
  };

  useEffect(() => {
    if (!transient || pinned || expanded || !onTransientClose) return;
    let timer: number | undefined;
    const clear = () => {
      window.clearTimeout(timer);
      timer = undefined;
    };
    const onMove = (event: globalThis.PointerEvent) => {
      if (event.pointerType !== "mouse" || !(event.target instanceof Element)) return;
      if (
        event.target.closest(
          `#${CREATION_SQUARE_ID}, [data-canvas-tool="square"], [role="dialog"], [role="menu"], .canvas-context-menu`,
        )
      ) {
        clear();
      } else if (timer === undefined) {
        timer = window.setTimeout(() => {
          timer = undefined;
          if (
            resize.current ||
            detail !== null ||
            menu !== null ||
            draft !== null ||
            paletteDraft !== null ||
            deletePalette !== null ||
            deletePrompt !== null ||
            drawerRef.current?.querySelector("input:focus")
          ) {
            return;
          }
          onTransientClose();
        }, 150);
      }
    };
    document.addEventListener("pointermove", onMove, { passive: true });
    return () => {
      clear();
      document.removeEventListener("pointermove", onMove);
    };
  }, [transient, pinned, expanded, onTransientClose, detail, menu, draft, paletteDraft, deletePalette, deletePrompt]);

  const starred = (item: SquareItem) => item.category === "effect"
    ? effectFavorites.includes(item.effect.versionId) : favorites.includes(item.id);
  const mayFavorite = (item: SquareItem) => item.category !== "character" && item.category !== "prompt" && !("palette" in item && item.palette);
  const canEdit = (item: SquareItem) => item.category === "character" || (item.category === "prompt" && item.mine) ||
    ("palette" in item && item.palette !== undefined);
  const official: readonly SquareItem[] = category === "character" ? squareCharacters
    : category === "effect" ? squareEffects : category === "prompt" ? squarePromptCards(squareOfficialPrompts, false)
      : squareGuideCards(squareGuidance[category]);
  const promptPresets = category === "prompt" ? squarePromptCards(personal.items, true) : [];
  const available = [...official, ...promptPresets];
  const recentIds = category === "effect" ? recentEffects.map(String) : recent;
  const collection: readonly SquareItem[] = scope === "recent" ? recentIds.flatMap(id => available.find(item => item.id === id) ?? [])
    : !mine ? official
      : category === "character" ? squarePersonalCharacters(roleQuery.data ?? [])
        : category === "prompt" ? promptPresets
          : category === "palette" ? [...squarePaletteCards(palettes.items), ...official.filter(starred)]
            : available.filter(starred);
  const keyword = query.trim().toLocaleLowerCase();
  const matching = collection.filter(item => {
    if (keyword && !item.name.toLocaleLowerCase().includes(keyword) &&
      !(item.category === "prompt" && item.prompt.text.toLocaleLowerCase().includes(keyword)) &&
      !(item.category === "character" && item.description.toLocaleLowerCase().includes(keyword))) return false;
    if (item.category === "character" && expanded && roleFilters.some(key => {
      const values = roleFilter[key];
      return values && values.length > 0 && !values.includes(item.look[key] ?? "");
    })) return false;
    return item.category !== "effect" || ((!effectModel || item.effect.models.includes(effectModel)) &&
      (!commercial || item.effect.commercial));
  });
  const visibleLimit = category === "effect" ? Math.max(limit, 79) : limit;
  const cards = matching.slice(0, visibleLimit);
  const byId = new Map(collection.map(item => [item.id, item]));
  const selection = selected.flatMap(id => byId.get(id) ?? []);
  const galleryCategory = category === "style" || category === "rhythm";
  const layoutSwitch = (galleryCategory && scope === "official") || (category === "character" && expanded);
  const gallery = galleryCategory && scope === "official" && layout === "gallery";
  const canCreate = !keyword && !replace && (
    (category === "palette" && (mine || expanded)) ||
    (category === "character" && (mine || expanded)) || (category === "prompt" && mine));
  const createLabel = category === "character" ? (expanded ? "创建新角色" : "创建角色")
    : category === "palette" ? "创建配色" : "创建提示词预设";
  const detailIndex = detail == null ? -1 : matching.findIndex(item => item.id === detail.id);

  const resetListing = () => {
    setLimit(30);
    setSelected([]);
    setGalleryChoice(undefined);
    if (listing.current) listing.current.scrollTop = 0;
  };
  const chooseCategory = (value: SquareCategory) => {
    if (value === category || replace) return;
    setCategory(value);
    setQuery("");
    setSearchOpen(false);
    setToolbarPopup(null);
    resetListing();
    if (value === "prompt") setPersonal(readMyPrompts());
  };
  const chooseScope = (value: SquareScope) => {
    if (scope === value) return;
    setScopes(current => ({ ...current, [category]: value }));
    if (category === "prompt" && value === "mine") setPersonal(readMyPrompts());
    if (category === "palette" && value === "mine") setPalettes(readMyPalettes());
    resetListing();
  };
  const toggleSelection = (item: SquareItem) => setSelected(current => current.includes(item.id)
    ? current.filter(id => id !== item.id) : replace ? [item.id] : [...current, item.id]);
  const toggleFavorite = (item: SquareItem) => {
    try {
      if (item.category === "effect") {
        const id = item.effect.versionId;
        const latest = readVideoEffectFavorites();
        const next = latest.includes(id) ? latest.filter(value => value !== id) : [...latest, id];
        saveVideoEffectFavorites(next);
        setEffectFavorites(next);
      } else {
        const latest = readSquareIds(favoriteKey);
        const next = latest.includes(item.id) ? latest.filter(id => id !== item.id) : [...latest, item.id];
        localStorage.setItem(favoriteKey, JSON.stringify(next));
        setFavorites(next);
      }
    } catch (error) { toast.error(backendErrorMessage(error)); }
  };
  const use = async (items: readonly SquareItem[], point?: Point) => {
    if (busyRef.current || items.length === 0) return;
    busyRef.current = true;
    setBusy(true);
    try {
      const withVoices = items.map(item => {
        const voice = item.category === "character" ? roleVoices[item.id] : undefined;
        return voice ? { ...item, voice } : item;
      });
      if (!await onUse(withVoices, point)) return;
      setRecentEffects(readRecentVideoEffects());
      const ids = items.filter(item => item.category === "style" || item.category === "prompt").map(item => item.id);
      if (ids.length) {
        const next = [...new Set([...ids, ...readSquareIds(recentKey)])].slice(0, 100);
        setRecent(next);
        try { localStorage.setItem(recentKey, JSON.stringify(next)); } catch { /* history is optional */ }
      }
      setSelected([]);
      setDetail(null);
      setExpanded(false);
      if (replace) onClose();
    } catch (error) { toast.error(backendErrorMessage(error)); }
    finally { setBusy(false); busyRef.current = false; }
  };
  const edit = (item: SquareItem) => {
    setDetail(null);
    if (item.category === "character") onCharacterStudio({ kind: "edit", item: item.character });
    if (item.category === "prompt" && item.mine) setDraft(item.prompt);
    if ("palette" in item && item.palette) setPaletteDraft(item.palette);
  };
  const create = () => {
    if (category === "character") onCharacterStudio({ kind: "create" });
    if (category === "prompt") setDraft({ id: crypto.randomUUID(), name: "", text: "" });
    if (category === "palette") setPaletteDraft(newSquarePalette());
  };
  const persistPrompt = (change: (items: CanvasPromptPreset[]) => CanvasPromptPreset[]) => {
    try {
      setPersonal({ items: updateCanvasPromptPresets(change), error: null });
      return true;
    } catch (error) { toast.error(backendErrorMessage(error)); return false; }
  };
  const persistPalette = (change: (items: SquarePalette[]) => SquarePalette[]) => {
    try {
      setPalettes({ items: updateSquarePalettes(change), error: null });
      return true;
    } catch (error) { toast.error(backendErrorMessage(error)); return false; }
  };
  const copyPreset = (preset: CanvasPromptPreset) => {
    void copyTextToClipboard(preset.text).then(() => toast.success("已复制提示词"), error => toast.error(backendErrorMessage(error)));
  };
  const clampWidth = (value: number) => Math.max(MIN_WIDTH, Math.min(MAX_WIDTH, window.innerWidth - 84, value));
  const hideSearch = () => {
    setSearchOpen(false);
    setQuery("");
    resetListing();
    if (!expanded) requestAnimationFrame(() => searchToggle.current?.focus());
  };
  const onPanelKey = (event: KeyboardEvent<HTMLElement>) => {
    if (event.key !== "Escape" || event.nativeEvent.isComposing || event.keyCode === 229 || event.defaultPrevented) return;
    if (!toolbarPopup && !searchOpen && !selection.length) return;
    event.preventDefault();
    event.stopPropagation();
    if (toolbarPopup) { setToolbarPopup(null); filterToggle.current?.focus(); }
    else if (searchOpen) hideSearch();
    else setSelected([]);
  };
  const menuItems: CanvasContextMenuItem[] = menu == null ? [] : [
    { id: "use", label: replace ? "更换素材" : "添加至画布", disabled: busy },
    ...(canEdit(menu.item) ? [{ id: "edit", label: "编辑" + tab.label }] : []),
    ...(menu.item.category !== "composition" && menu.item.category !== "palette"
      ? [{ id: "detail", label: menu.item.category === "character" ? "查看角色资产" : "查看" + tab.label }] : []),
    ...(mayFavorite(menu.item) ? [{ id: "favorite", label: starred(menu.item) ? "取消收藏" : "收藏" }] : []),
    ...(menu.item.category === "prompt" ? [{ id: "copy", label: "复制提示词" }] : []),
    ...((menu.item.category === "prompt" && menu.item.mine) || ("palette" in menu.item && menu.item.palette)
      ? [{ id: "delete", label: "删除", danger: true }] : []),
  ];

  const sources: readonly { id: SquareScope; label: string }[] = [
    { id: "mine", label: expanded ? "我的" + tab.label : "我的" },
    { id: "official", label: category === "style" ? "影视风格" : expanded ? tab.official.replace(/库$/, "") : tab.official },
    ...((category === "style" || category === "effect" || category === "prompt") && (expanded || scope === "recent")
      ? [{ id: "recent" as const, label: "最近使用" }] : []),
  ];
  const originButtons = <div className="canvas-square__origins" role="group" aria-label="资源来源">
    {sources.map(source =>
      <button key={source.id} type="button" aria-pressed={scope === source.id} onClick={() => chooseScope(source.id)}>{source.label}</button>)}
  </div>;
  const searchLabel = expanded && category === "character" ? "搜索角色名称或描述"
    : expanded && category === "prompt" ? "搜索提示词预设" : tab.search;
  const searchField = <div className="canvas-square__search">
    <LibTVMediaIcon name="icon-search" size={15} />
    <ImeInput key={category} autoFocus type="search" aria-label={searchLabel} placeholder={searchLabel} value={query}
      onValueChange={value => { setQuery(value); resetListing(); }} />
    {!expanded || query ? <button type="button" aria-label={expanded ? "清空搜索" : "关闭搜索"} onClick={hideSearch}><X size={15} /></button> : null}
  </div>;
  const views = galleryCategory
    ? [{ value: "gallery" as const, label: "画廊", Icon: Palette }, { value: "grid" as const, label: "宫格", Icon: Grid2X2 }]
    : [{ value: "grid" as const, label: "宫格", Icon: Grid2X2 }, { value: "list" as const, label: "列表", Icon: List }];
  const catalog = <div id={panelId} role={expanded ? undefined : "tabpanel"}
    aria-labelledby={expanded ? undefined : panelId + category} className="canvas-square__catalog" data-category={category}>
    <div className="canvas-square__toolbar" data-search={searchOpen && !expanded}>
      {expanded ? <>
        {category === "character" ? <div className="canvas-square__role-filters">
          {roleFilters.map(key => <SearchableMultiSelect key={key} ariaLabel={CHARACTER_FIELDS[key].label}
            placeholder={CHARACTER_FIELDS[key].label} value={roleFilter[key] ?? []}
            options={CHARACTER_FIELDS[key].options.map(value => ({ value, label: value }))}
            onChange={value => { setRoleFilter(current => ({ ...current, [key]: value })); resetListing(); }} />)}
        </div> : null}
        {searchField}
      </> : originButtons}
      <div className="canvas-square__tools">
        {category === "character" && mine && !expanded ? <button type="button" className="canvas-square__tool"
          aria-label="添加角色" data-tooltip="添加角色" onClick={create}><Plus size={16} /></button> : null}
        {!expanded ? <button type="button" className="canvas-square__tool" ref={searchToggle} aria-label={tab.search} aria-expanded={searchOpen}
          onClick={() => { if (searchOpen) hideSearch(); else { setSearchOpen(true); setToolbarPopup(null); } }}>
          <LibTVMediaIcon name="icon-search" size={14} />
        </button> : null}
        {layoutSwitch ? <button type="button" className="canvas-square__tool" aria-label="视图" aria-expanded={toolbarPopup === "layout"}
          onClick={() => setToolbarPopup(toolbarPopup === "layout" ? null : "layout")}><SlidersHorizontal size={15} /></button> : null}
        {category === "prompt" && expanded ? <button type="button" className="canvas-square__tool" aria-label="视图管理"
          aria-expanded={toolbarPopup === "density"}
          onClick={() => setToolbarPopup(toolbarPopup === "density" ? null : "density")}><Grid2X2 size={15} /></button> : null}
        {category === "effect" ? <button type="button" className="canvas-square__tool" ref={filterToggle} aria-label="筛选特效"
          aria-expanded={toolbarPopup === "filter"} onClick={() => setToolbarPopup(toolbarPopup === "filter" ? null : "filter")}>
          <SlidersHorizontal size={15} />
        </button> : null}
        {!expanded ? <button type="button" className="canvas-square__expand" onClick={() => { setExpanded(true); setToolbarPopup(null); }}>
          <span><LibTVMediaIcon name="icon-arrow-expand-24" size={14} /></span><span>展开</span>
        </button> : null}
      </div>
      {searchOpen && !expanded ? searchField : null}
      {toolbarPopup === "layout" ? <div className="canvas-square__popup" role="menu" aria-label="视图">
        {views.map(({ value, label, Icon }) => <button type="button" key={value} role="menuitemradio" aria-checked={layout === value}
          onClick={() => { setLayouts(current => ({ ...current, [category]: value })); setToolbarPopup(null); }}>
          <Icon size={15} />{label}
        </button>)}
      </div> : null}
      {toolbarPopup === "density" ? <div className="canvas-square__popup" role="dialog" aria-label="视图管理">
        <label className="canvas-square__density">视图密度<input type="range" min="2" max="6" value={promptDensity}
          onChange={event => setPromptDensity(event.currentTarget.valueAsNumber)} /></label>
      </div> : null}
      {toolbarPopup === "filter" ? <div className="canvas-square__popup" aria-label="筛选特效">
        <label className="canvas-square__commercial">可商用<input type="checkbox" role="switch" checked={commercial}
          onChange={event => { setCommercial(event.currentTarget.checked); resetListing(); }} /></label>
        <div className="canvas-square__model-filter"><span>模型支持</span>
          <CanvasSelect ariaLabel="模型支持" value={effectModel} options={[{ value: "", label: "全部" },
            ...Array.from(new Set(squareEffects.flatMap(item => item.effect.models))).map(value => ({ value, label: value }))]}
            onChange={value => { setEffectModel(value); resetListing(); }} />
        </div>
      </div> : null}
    </div>
    <div ref={listing} className="canvas-square__scroll" data-selection={selection.length > 0}
      onPointerDown={() => { if (toolbarPopup) setToolbarPopup(null); }}>
      {mine && category === "character" && roleQuery.isFetching && !roleQuery.data ? <p role="status" className="canvas-square__empty">正在读取角色…</p> : null}
      {mine && category === "character" && roleQuery.error ? <p className="canvas-square__empty">
        <button type="button" onClick={() => void roleQuery.refetch()}>读取角色失败，重试</button>
      </p> : null}
      {mine && category === "prompt" && personal.error != null ? <p role="alert" className="canvas-square__empty">{backendErrorMessage(personal.error)}</p> : null}
      {mine && category === "palette" && palettes.error != null ? <p role="alert" className="canvas-square__empty">{backendErrorMessage(palettes.error)}</p> : null}
      {gallery ? <CreationSquareGallery items={matching.filter((item): item is SquareGuide => "guide" in item)}
        kind={category === "style" ? "风格" : "节奏"} activeId={galleryChoice} onActive={setGalleryChoice}
        onDetail={setDetail} onUse={item => void use([item])} busy={busy} isFavorite={starred} onFavorite={toggleFavorite} />
        : <div className={`canvas-square__grid${layoutSwitch && layout === "list" ? " is-list" : ""}`}
          style={expanded && category === "prompt" ? { "--square-card-width": Math.max(124, 850 / promptDensity) + "px" } as CSSProperties : undefined}>
        {canCreate ? <button type="button" className={`canvas-square__create canvas-square__create--${category}`}
          onClick={create}><Plus size={22} /><span>{createLabel}</span></button> : null}
        {cards.map(item => <CreationSquareCard key={item.id} item={item} order={selected.indexOf(item.id) + 1}
          compactPreview={!expanded && width === DEFAULT_WIDTH}
          onToggle={() => toggleSelection(item)}
          onDetail={() => setDetail(item)} onEdit={canEdit(item) ? () => edit(item) : undefined}
          onMenu={at => setMenu({ item, at })} onDrop={expanded || replace ? undefined : point => {
            void use(selected.includes(item.id) ? selection : [item], point);
          }} />)}
      </div>}
      {cards.length === 0 && !canCreate && !roleQuery.isFetching ? <p className="canvas-square__empty">
        {keyword || (category === "effect" && (commercial || effectModel)) ? "没有匹配的结果" : mine ? "暂无收藏" : "暂无资源"}
      </p> : null}
      {!gallery && matching.length > visibleLimit ? <button type="button" className="canvas-square__load-more" onClick={() => setLimit(visibleLimit + 30)}>加载更多</button> : null}
    </div>
    {selection.length ? <div className="canvas-square__selection">
      <div>
        <button type="button" aria-label="取消选择" className="canvas-square__clear" onClick={() => setSelected([])}><X size={14} /></button>
        <span>已选 {selection.length} 项</span>
        <button type="button" className="canvas-square__primary" disabled={busy}
          onClick={() => void use(selection)}>{replace ? "更换素材" : "添加到画布"}</button>
      </div>
    </div> : null}
  </div>;

  const pinLabel = pinned ? "取消固定侧栏" : "固定侧栏";
  return <>
    {expanded ? <SquareModal label="素材广场" variant="library" onClose={() => { setExpanded(false); setToolbarPopup(null); }}>
      <nav className="canvas-square-expanded__nav" aria-label="素材广场类型">
        <h2>素材广场</h2>
        {squareTabs.map(({ id, label }) => {
          const Icon = categoryIcons[id];
          return <button key={id} type="button" aria-pressed={id === category} disabled={Boolean(replace && id !== category)} onClick={() => chooseCategory(id)}>
            <Icon size={16} aria-hidden="true" />{label}
          </button>;
        })}
      </nav>
      <section ref={setExpandedBody} className="canvas-square-expanded__body" onKeyDown={onPanelKey}>
        <div className="canvas-square-expanded__header">
          {originButtons}
          <button type="button" aria-label="收起素材广场" data-tooltip="收起" onClick={() => setExpanded(false)}><Minimize2 size={16} /></button>
          <button type="button" aria-label="关闭素材广场" onClick={onClose}><X size={19} /></button>
        </div>
        {catalog}
      </section>
    </SquareModal> : <section ref={drawerRef} id={CREATION_SQUARE_ID} className="canvas-square" aria-label="素材广场"
      data-pinned={pinned || undefined}
      onKeyDown={onPanelKey} style={{ "--canvas-square-width": width + "px" } as CSSProperties}>
      <header className="canvas-rail-drawer__heading canvas-square__drawer-header">
        <h2>素材广场</h2>
        <button type="button" aria-label={pinLabel} aria-pressed={pinned} data-tooltip={pinLabel} onClick={togglePin}>
          <LibTVMediaIcon name={pinned ? "icon-sidebar-left" : "icon-sidebar-left-unpinned"} size={14} />
        </button>
      </header>
      <SquareTabStrip category={category} onChange={chooseCategory} panelId={panelId} locked={Boolean(replace)} />
      {catalog}
      <div className="canvas-square__resize" role="separator" tabIndex={0} aria-orientation="vertical" aria-label="调整侧栏宽度"
        aria-valuenow={width} aria-valuemin={MIN_WIDTH} aria-valuemax={MAX_WIDTH}
        onPointerDown={event => {
          if (event.button !== 0) return;
          resize.current = { x: event.clientX, width: event.currentTarget.parentElement?.getBoundingClientRect().width ?? width };
          event.currentTarget.setPointerCapture(event.pointerId);
        }}
        onPointerMove={event => { if (resize.current) setWidth(clampWidth(resize.current.width + event.clientX - resize.current.x)); }}
        onLostPointerCapture={() => { resize.current = null; }}
        onKeyDown={event => {
          if (event.key !== "ArrowLeft" && event.key !== "ArrowRight") return;
          event.preventDefault();
          setWidth(current => clampWidth(current + (event.key === "ArrowRight" ? 16 : -16)));
        }} />
    </section>}
    {detail ? <CreationSquareDetail key={detail.id} item={detail} busy={busy} onClose={() => setDetail(null)}
      previous={detailIndex > 0 ? () => setDetail(matching[detailIndex - 1] ?? null) : undefined}
      next={detailIndex >= 0 && detailIndex + 1 < matching.length ? () => setDetail(matching[detailIndex + 1] ?? null) : undefined}
      favorite={starred(detail)} onFavorite={mayFavorite(detail) ? () => toggleFavorite(detail) : undefined}
      onEdit={canEdit(detail) ? () => edit(detail) : undefined} onUse={() => void use([detail])}
      onCopy={detail.category === "prompt" ? () => copyPreset(detail.prompt) : undefined}
      selectedVoice={roleVoices[detail.id]} onVoiceChange={voice => setRoleVoices(current => ({ ...current, [detail.id]: voice }))}
      onCreateRole={() => { setDetail(null); onCharacterStudio({ kind: "create" }); }} /> : null}
    {draft ? <CreationSquarePromptForm key={draft.id} preset={draft} onClose={() => setDraft(null)} onSave={preset => {
      if (persistPrompt(items => [preset, ...items.filter(item => item.id !== preset.id)])) setDraft(null);
    }} /> : null}
    {paletteDraft ? <CreationSquarePaletteEditor key={paletteDraft.id} initial={paletteDraft} onClose={() => setPaletteDraft(null)}
      onSave={palette => {
        if (persistPalette(items => [palette, ...items.filter(item => item.id !== palette.id)])) {
          chooseScope("mine");
          setPaletteDraft(null);
        }
      }} /> : null}
    {deletePalette ? <SquareModal label="删除配色" variant="form" onClose={() => setDeletePalette(null)}>
      <div className="canvas-square-prompt-form"><p>删除「{deletePalette.name}」？</p>
        <footer className="canvas-square-detail__footer">
          <button type="button" className="canvas-square__secondary" onClick={() => setDeletePalette(null)}>取消</button>
          <button type="button" className="canvas-square__primary" onClick={() => {
            if (persistPalette(items => items.filter(item => item.id !== deletePalette.id))) setDeletePalette(null);
          }}>删除</button>
        </footer>
      </div>
    </SquareModal> : null}
    {deletePrompt ? <SquareModal label="删除提示词预设" variant="form" onClose={() => setDeletePrompt(null)}>
      <div className="canvas-square-prompt-form"><p>删除「{deletePrompt.name}」？</p>
        <footer className="canvas-square-detail__footer">
          <button type="button" className="canvas-square__secondary" onClick={() => setDeletePrompt(null)}>取消</button>
          <button type="button" className="canvas-square__primary" onClick={() => {
            if (persistPrompt(items => items.filter(item => item.id !== deletePrompt.id))) setDeletePrompt(null);
          }}>删除</button>
        </footer>
      </div>
    </SquareModal> : null}
    <CanvasContextMenu open={menu !== null} position={menu?.at ?? null} items={menuItems}
      portalHost={expanded ? expandedBody : undefined} onClose={() => setMenu(null)}
      onSelect={action => {
        const item = menu?.item;
        if (!item) return;
        if (action === "use") void use([item]);
        else if (action === "edit") edit(item);
        else if (action === "detail") setDetail(item);
        else if (action === "favorite") toggleFavorite(item);
        else if (action === "copy" && item.category === "prompt") {
          copyPreset(item.prompt);
        } else if (action === "delete" && item.category === "prompt" && item.mine) setDeletePrompt(item.prompt);
        else if (action === "delete" && "palette" in item && item.palette) setDeletePalette(item.palette);
      }} />
  </>;
}
