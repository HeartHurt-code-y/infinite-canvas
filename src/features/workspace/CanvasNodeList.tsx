import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { createPortal } from "react-dom";
import { Check, CheckSquare, LoaderCircle, Minus, Navigation, Star, TriangleAlert, X } from "lucide-react";
import { useEscapeHandler } from "../../components/escapeArbiter";
import { ImeInput } from "../../components/ImeTextField";
import { toMediaProxyUrl } from "../../lib/mediaProxy";
import type { CanvasGroups } from "../canvas/canvasGroups";
import { useFloatingLayerAnchor } from "../create/useFloatingLayerAnchor";
import { CanvasNodeActionsMenu } from "./CanvasNodeActionsMenu";
import { LibTVMediaIcon, type LibTVMediaIconName } from "./LibTVMediaIcon";
import "./CanvasNodeList.css";

const NODE_TYPES = {
  text: ["文本", "icon-text"],
  script: ["脚本", "icon-script-ai"],
  image: ["图片", "icon-image-filled"],
  video: ["视频", "icon-play-filled-small"],
  director: ["导演台", "menu-q4-director"],
  videoClip: ["剪辑器", "menu-q4-smart-clip"],
  audio: ["音频", "thumbnail-audio"],
  shotBreakdown: ["逐帧拉片", "smart-breakdown"],
  videoSwitch: ["元素替换", "icon-play-filled-small"],
  screenplay: ["剧本", "icon-script-ai"],
  style: ["风格", "style-cube"],
  effect: ["特效", "lens-aperture"],
} as const satisfies Record<string, readonly [string, LibTVMediaIconName]>;

export type CanvasDrawerNodeKind = keyof typeof NODE_TYPES;
export type CanvasNodeListAction = "duplicate" | "download" | "agent" | "remove";
type View = "list" | "grid";

export interface CanvasDrawerNode {
  readonly id: string;
  readonly name: string;
  readonly kind: CanvasDrawerNodeKind;
  readonly thumbnail: string | null;
  readonly playback: string | null;
  readonly text: string | null;
  readonly groupId: string | undefined;
  readonly createdAtMs: number;
  readonly status: "running" | "failed" | null;
  readonly canRename: boolean;
  readonly canDownload: boolean;
  readonly canSendToAgent: boolean;
}

export interface CanvasNodeListProps {
  readonly active: boolean;
  readonly pinButton: ReactNode;
  readonly nodes: readonly CanvasDrawerNode[];
  readonly groups: CanvasGroups;
  readonly selectedNodeKeys: ReadonlySet<string>;
  readonly onLocateNode: (id: string) => void;
  readonly onLocateGroup: (id: string) => void;
  readonly onPreviewNode: (id: string) => void;
  readonly onRenameNode: (id: string, name: string) => void;
  readonly onNodeAction: (id: string, action: CanvasNodeListAction) => void;
  readonly referenceSelection?: ReadonlyMap<string, boolean> | null;
  readonly onPickReferences?: (keys: readonly string[]) => void;
  readonly searchRequest: number;
}

const VIEW_KEY = "canvas-node-list-view";
const RATING_KEY = "canvas-node-list-ratings";
const VIEWS = [["grid", "宫格", "layout-window"], ["list", "列表", "icon-list-bullets"]] as const;
const RATINGS = [5, 4, 3, 2, 1] as const;
const MENU_CLASS = "canvas-node-list-menu";
const COLLATOR = new Intl.Collator("zh-CN", { numeric: true, sensitivity: "base" });

function readNodeRatings(): Record<string, number> {
  try {
    const raw: unknown = JSON.parse(localStorage.getItem(RATING_KEY) ?? "{}");
    if (!raw || typeof raw !== "object" || Array.isArray(raw)) return {};
    const out: Record<string, number> = {};
    for (const [key, value] of Object.entries(raw)) {
      if (typeof value === "number" && Number.isInteger(value) && value >= 1 && value <= 5) {
        out[key] = value;
      }
    }
    return out;
  } catch {
    return {};
  }
}

function writeNodeRatings(ratings: Record<string, number>) {
  try {
    localStorage.setItem(RATING_KEY, JSON.stringify(ratings));
  } catch {
    /* ignore storage errors */
  }
}

function nodeTitle(node: CanvasDrawerNode) {
  return node.name.trim() || "未命名节点";
}

function NodeThumbnail({ node }: { readonly node: CanvasDrawerNode }) {
  return <span className="canvas-node-list__thumbnail" data-status={node.status ?? undefined}>
    {node.status === "running" && !node.thumbnail ? <LoaderCircle size={14} aria-label="生成中" role="img" />
      : node.status === "failed" && !node.thumbnail ? <TriangleAlert size={14} aria-label="生成失败" role="img" />
      : <LibTVMediaIcon name={NODE_TYPES[node.kind][1]} size={14} />}
    {node.thumbnail ? <img key={node.thumbnail} src={toMediaProxyUrl(node.thumbnail) ?? node.thumbnail}
      alt="" loading="lazy" decoding="async" draggable={false}
      onError={event => { event.currentTarget.hidden = true; }} /> : null}
  </span>;
}

function NodeRow({ node, selected, view, rating, batchMode, batchChecked, referenceSelection, onLocate, onPick, onToggleBatch, onRate, onRename, onAction }: {
  readonly node: CanvasDrawerNode;
  readonly selected: boolean;
  readonly view: View;
  readonly rating: number;
  readonly batchMode: boolean;
  readonly batchChecked: boolean;
  readonly referenceSelection: CanvasNodeListProps["referenceSelection"];
  readonly onLocate: () => void;
  readonly onPick: () => void;
  readonly onToggleBatch: () => void;
  readonly onRate: (value: number) => void;
  readonly onRename: CanvasNodeListProps["onRenameNode"];
  readonly onAction: CanvasNodeListProps["onNodeAction"];
}) {
  const [renaming, setRenaming] = useState(false);
  const [draft, setDraft] = useState("");
  const renameInput = useRef<HTMLInputElement>(null);
  const rowButton = useRef<HTMLButtonElement>(null);
  const finished = useRef(false);
  const name = nodeTitle(node);
  const locateLabel = "定位到节点 " + name;
  const picking = referenceSelection != null && !selected;
  const picked = referenceSelection?.get(node.id);
  useLayoutEffect(() => {
    if (renaming) {
      renameInput.current?.focus({ preventScroll: true });
      renameInput.current?.select();
    }
  }, [renaming]);
  const beginRename = () => {
    finished.current = false;
    setDraft(name);
    setRenaming(true);
  };
  const finishRename = (save: boolean, restoreFocus = false) => {
    if (finished.current) return;
    finished.current = true;
    setRenaming(false);
    if (save && draft.trim() && draft.trim() !== name) onRename(node.id, draft.trim());
    if (restoreFocus) window.requestAnimationFrame(() => rowButton.current?.focus({ preventScroll: true }));
  };

  return <li className="canvas-node-list__node" data-node-list-key={node.id}
    data-current={selected || undefined} data-picked={(picked || batchChecked) || undefined}>
    {renaming ? (
      <div className="canvas-node-list__row">
        <NodeThumbnail node={node} />
        <ImeInput ref={renameInput} aria-label="节点名称" maxLength={120} value={draft} onValueChange={setDraft}
          onBlur={() => finishRename(true)}
          onKeyDown={event => {
            if (event.nativeEvent.isComposing || event.keyCode === 229 || (event.key !== "Escape" && event.key !== "Enter")) return;
            event.preventDefault();
            event.stopPropagation();
            finishRename(event.key === "Enter", true);
          }} />
      </div>
    ) : <>
      <button type="button" ref={rowButton} className="canvas-node-list__row"
        aria-current={selected ? "true" : undefined} aria-pressed={batchMode ? batchChecked : picking ? (picked ?? false) : undefined}
        aria-label={batchMode ? (batchChecked ? "取消勾选 " : "勾选 ") + name : picking ? (picked ? "取消选择 " : "选择 ") + name : locateLabel}
        disabled={picking && picked === undefined} onClick={batchMode ? onToggleBatch : picking ? onPick : onLocate}
        onDoubleClick={view === "list" && !referenceSelection && !batchMode && node.canRename ? beginRename : undefined}>
        <NodeThumbnail node={node} />
        <span className="canvas-node-list__name">{name}</span>
        {rating > 0 && !batchMode ? (
          <span className="canvas-node-list__rating" aria-label={`${rating} 星`} title={`${rating} 星`}>
            <Star size={11} fill="currentColor" aria-hidden="true" />
            <span>{rating}</span>
          </span>
        ) : null}
        {batchMode ? (
          <span className={`canvas-node-list__batch-check${batchChecked ? " is-checked" : ""}`} aria-hidden="true">
            {batchChecked ? <Check size={12} /> : null}
          </span>
        ) : referenceSelection && (selected || picked) ? (
          <span className="canvas-node-list__mark" aria-hidden="true">{selected ? <Navigation size={14} /> : <Check size={14} />}</span>
        ) : null}
      </button>
      {!referenceSelection && !batchMode ? (
        <div className="canvas-node-list__row-tools">
          {view === "list" ? <button type="button" className="canvas-node-list__row-tool"
            aria-label={"在画布中查看 " + name} data-tooltip="定位到节点" onClick={onLocate}>
            <LibTVMediaIcon name="node-list-locate" size={14} />
          </button> : null}
          <CanvasNodeActionsMenu label={"更多操作 " + name} triggerClassName="canvas-node-list__row-tool"
            icon={<LibTVMediaIcon name="more-s" size={14} />} menuClassName={MENU_CLASS} menuWidth={176} menuAlign="end">
            {view === "list" && node.canRename ? <button type="button" onClick={beginRename}>重命名</button> : null}
            <button type="button" onClick={() => onAction(node.id, "duplicate")}>复制</button>
            {node.canDownload ? <button type="button" onClick={() => onAction(node.id, "download")}>另存为 / 下载</button> : null}
            {node.canSendToAgent ? <button type="button" onClick={() => onAction(node.id, "agent")}>添加到Agent</button> : null}
            <div className="canvas-node-list-menu__divider" />
            <div className="canvas-node-list-menu__heading">评级</div>
            <div className="canvas-node-list-menu__stars" role="group" aria-label="设置节点评级">
              {[1, 2, 3, 4, 5].map(star => (
                <button
                  key={star}
                  type="button"
                  className={`canvas-node-list-menu__star${rating >= star ? " is-active" : ""}`}
                  aria-label={`${star} 星`}
                  aria-pressed={rating === star}
                  onClick={() => onRate(rating === star ? 0 : star)}
                >
                  <Star size={13} fill={rating >= star ? "currentColor" : "none"} />
                </button>
              ))}
            </div>
            <div className="canvas-node-list-menu__divider" />
            <button type="button" className="is-danger" onClick={() => onAction(node.id, "remove")}>删除</button>
          </CanvasNodeActionsMenu>
        </div>
      ) : null}
    </>}
  </li>;
}

function NodePreview({ node, anchor, onEnter, onLeave, onOpen }: {
  readonly node: CanvasDrawerNode;
  readonly anchor: HTMLElement;
  readonly onEnter: () => void;
  readonly onLeave: () => void;
  readonly onOpen: () => void;
}) {
  const anchorRef = useRef<HTMLElement>(anchor);
  const { ref } = useFloatingLayerAnchor<HTMLElement>({
    open: true, anchorRef, minWidth: 246, maxWidth: 246, maxHeight: 248, placement: "right-start",
    anchorRect: () => {
      const rect = anchor.getBoundingClientRect();
      return new DOMRect(rect.x, rect.y + (rect.height - 248) / 2, rect.width, rect.height);
    },
    gap: 8, align: "start", followAnchor: true,
  });
  const playback = node.playback ? (toMediaProxyUrl(node.playback) ?? node.playback) : null;
  const date = node.createdAtMs > 0 ? new Date(node.createdAtMs) : null;
  const dateLabel = date && Number.isFinite(date.getTime()) ? date.toLocaleDateString("sv-SE") : "—";
  const hasMedia = node.thumbnail != null || playback != null;
  return createPortal(<section ref={ref} className="canvas-node-list-preview" aria-label="节点素材预览"
    onPointerEnter={onEnter} onPointerLeave={onLeave}>
    {node.text ? <div className="canvas-node-list-preview__text">{node.text}</div> :
      playback && node.kind === "audio" ? <div className="canvas-node-list-preview__audio">
        <LibTVMediaIcon name={NODE_TYPES.audio[1]} size={48} />
        <audio src={playback} controls preload="none" aria-label={nodeTitle(node)} />
      </div> :
      <button type="button" className="canvas-node-list-preview__cover" aria-label={hasMedia ? "放大预览素材" : "节点默认封面"}
        disabled={!hasMedia} onClick={onOpen}>
        {playback ? <video src={playback} autoPlay muted loop playsInline preload="metadata" poster={node.thumbnail ?? undefined} />
          : <NodeThumbnail node={node} />}
      </button>}
    <div className="canvas-node-list-preview__info">
      <strong>{nodeTitle(node)}</strong>
      <span><LibTVMediaIcon name={NODE_TYPES[node.kind][1]} size={14} />{NODE_TYPES[node.kind][0]} · <time>{dateLabel}</time></span>
    </div>
  </section>, document.body);
}

export function CanvasNodeList({
  active, pinButton, nodes, groups, selectedNodeKeys, onLocateNode, onLocateGroup, onPreviewNode, onRenameNode, onNodeAction,
  referenceSelection, onPickReferences, searchRequest,
}: CanvasNodeListProps) {
  const [searchOpen, setSearchOpen] = useState(false);
  const [query, setQuery] = useState("");
  const [filter, setFilter] = useState<CanvasDrawerNodeKind | "all">("all");
  const [ratingFilter, setRatingFilter] = useState<number>(0);
  const [ratings, setRatings] = useState<Record<string, number>>(() => readNodeRatings());
  const [batchMode, setBatchMode] = useState(false);
  const [batchSelected, setBatchSelected] = useState<ReadonlySet<string>>(() => new Set());
  const [view, setView] = useState<View>(() => {
    try { return localStorage.getItem(VIEW_KEY) === "grid" ? "grid" : "list"; } catch { return "list"; }
  });
  const [folded, setFolded] = useState<ReadonlySet<string>>(() => new Set());
  const [groupViews, setGroupViews] = useState<ReadonlyMap<string, View>>(() => new Map());
  const [preview, setPreview] = useState<{ id: string; anchor: HTMLElement } | null>(null);
  const previewTimer = useRef<number | undefined>(undefined);
  const scrollRef = useRef<HTMLDivElement>(null);
  const inputRef = useRef<HTMLInputElement>(null);
  const searchTrigger = useRef<HTMLButtonElement>(null);
  const handledSearch = useRef(0);
  const needle = query.trim().toLocaleLowerCase();

  const clearPreviewTimer = useCallback(() => window.clearTimeout(previewTimer.current), []);
  const closePreview = useCallback(() => { clearPreviewTimer(); setPreview(null); }, [clearPreviewTimer]);
  const schedulePreviewClose = () => {
    clearPreviewTimer();
    previewTimer.current = window.setTimeout(closePreview, 150);
  };
  const changeSearch = (open: boolean) => {
    closePreview();
    setSearchOpen(open);
    if (!open) {
      setQuery("");
      requestAnimationFrame(() => searchTrigger.current?.focus({ preventScroll: true }));
    }
  };
  useEscapeHandler({ canHandle: () => preview != null, handle: closePreview }, active && preview != null);
  useEffect(() => clearPreviewTimer, [clearPreviewTimer]);
  useEffect(() => {
    if (!active) {
      closePreview();
      setSearchOpen(false);
      setQuery("");
      setBatchMode(false);
      setBatchSelected(new Set());
    } else if (searchRequest !== handledSearch.current) {
      handledSearch.current = searchRequest;
      setSearchOpen(true);
    }
  }, [active, closePreview, searchRequest]);
  useEffect(() => {
    if (active && searchOpen) {
      inputRef.current?.focus({ preventScroll: true });
      inputRef.current?.select();
    }
  }, [active, searchOpen, searchRequest]);
  useEffect(() => {
    if (active) scrollRef.current?.querySelector('[aria-current="true"]')
      ?.scrollIntoView({ block: "nearest", inline: "nearest" });
  }, [active, selectedNodeKeys]);

  const { rootBlocks, visibleGroups, visibleNodes } = useMemo(() => {
    const rootNodes: CanvasDrawerNode[] = [];
    const members = new Map<string, CanvasDrawerNode[]>();
    const visibleNodes = new Map<string, CanvasDrawerNode>();
    const terms = needle ? needle.split(/\s+/) : [];
    for (const node of nodes) {
      if (filter !== "all" && filter !== node.kind) continue;
      if (ratingFilter > 0 && (ratings[node.id] ?? 0) !== ratingFilter) continue;
      const termsIn = (nodeTitle(node) + " " + NODE_TYPES[node.kind][0] + " " + node.kind).toLocaleLowerCase();
      if (!terms.every(term => termsIn.includes(term))) continue;
      visibleNodes.set(node.id, node);
      const groupId = node.groupId;
      if (!groupId || !groups[groupId]) rootNodes.push(node);
      else {
        const items = members.get(groupId);
        if (items) items.push(node);
        else members.set(groupId, [node]);
      }
    }
    const sort = (items: CanvasDrawerNode[]) => items.sort((a, b) =>
      b.createdAtMs - a.createdAtMs || COLLATOR.compare(nodeTitle(a), nodeTitle(b)));
    const visibleGroups = Object.values(groups).filter(group => members.has(group.id) ||
      (filter === "all" && terms.every(term => group.name.toLocaleLowerCase().includes(term))))
      .map(group => ({ group, nodes: sort(members.get(group.id) ?? []) }));
    const entries = [
      ...rootNodes.map(node => ({ kind: "node" as const, node, time: node.createdAtMs, name: nodeTitle(node) })),
      ...visibleGroups.map(entry => ({ kind: "group" as const, ...entry, time: entry.nodes[0]?.createdAtMs ?? 0, name: entry.group.name })),
    ].sort((a, b) => b.time - a.time || COLLATOR.compare(a.name, b.name));
    const rootBlocks: (
      { kind: "nodes"; key: string; nodes: CanvasDrawerNode[] } |
      { kind: "group"; group: CanvasGroups[string]; nodes: CanvasDrawerNode[] }
    )[] = [];
    for (const entry of entries) {
      if (entry.kind === "group") rootBlocks.push(entry);
      else {
        const previous = rootBlocks.at(-1);
        if (previous?.kind === "nodes") previous.nodes.push(entry.node);
        else rootBlocks.push({ kind: "nodes", key: previous?.group.id ?? "root", nodes: [entry.node] });
      }
    }
    return { rootBlocks, visibleGroups, visibleNodes };
  }, [filter, groups, needle, nodes, ratingFilter, ratings]);

  const setNodeRating = useCallback((id: string, value: number) => {
    setRatings(previous => {
      const next = { ...previous };
      if (value >= 1 && value <= 5) next[id] = value;
      else delete next[id];
      writeNodeRatings(next);
      return next;
    });
  }, []);

  const toggleBatchNode = useCallback((id: string) => {
    setBatchSelected(previous => {
      const next = new Set(previous);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });
  }, []);

  const batchNodes = useMemo(
    () => [...batchSelected].flatMap(id => {
      const node = visibleNodes.get(id);
      return node ? [node] : [];
    }),
    [batchSelected, visibleNodes],
  );

  const exitBatchMode = () => {
    setBatchMode(false);
    setBatchSelected(new Set());
  };

  const changeFolded = (groupIds: readonly string[], collapse: boolean) => {
    setFolded(previous => {
      const next = new Set(previous);
      groupIds.forEach(id => { if (collapse) next.add(id); else next.delete(id); });
      return next;
    });
  };
  const allGroupsCollapsed = visibleGroups.length > 0 && visibleGroups.every(({ group }) => folded.has(group.id));
  const setListView = (next: View) => {
    closePreview();
    setView(next);
    setGroupViews(new Map());
    try { localStorage.setItem(VIEW_KEY, next); } catch { /* Keep the current view. */ }
  };
  const changeFilter = (next: typeof filter) => { closePreview(); setFilter(next); };
  const clearQuery = () => { setQuery(""); inputRef.current?.focus({ preventScroll: true }); };
  const renderRows = (items: readonly CanvasDrawerNode[], mode: View, rowKey?: string) => (
    <ul key={rowKey} className="canvas-node-list__rows" data-view={mode} aria-label="画布节点">
      {items.map(node => (
        <NodeRow key={node.id} node={node} view={mode} selected={selectedNodeKeys.has(node.id)}
          rating={ratings[node.id] ?? 0}
          batchMode={batchMode && !referenceSelection}
          batchChecked={batchSelected.has(node.id)}
          referenceSelection={referenceSelection} onRename={onRenameNode} onAction={onNodeAction}
          onToggleBatch={() => toggleBatchNode(node.id)}
          onRate={value => setNodeRating(node.id, value)}
          onLocate={() => { closePreview(); onLocateNode(node.id); }}
          onPick={() => onPickReferences?.([node.id])} />
      ))}
    </ul>
  );
  const previewNode = preview ? visibleNodes.get(preview.id) : undefined;
  if (!active) return null;
  return <div className="canvas-node-list">
    <header className="canvas-node-list__header">
      {searchOpen ? <div className="canvas-node-list__search">
        <LibTVMediaIcon name="icon-search" size={14} />
        <ImeInput ref={inputRef} type="search" aria-label="搜索节点列表" placeholder="搜索节点列表"
          value={query} onValueChange={setQuery} onKeyDown={event => {
            if (event.nativeEvent.isComposing || event.keyCode === 229 || event.key !== "Escape") return;
            event.preventDefault();
            event.stopPropagation();
            changeSearch(false);
          }} />
        <button type="button" className="canvas-node-list__tool"
          aria-label={query ? "清空搜索节点列表" : "关闭搜索"} onClick={query ? clearQuery : () => changeSearch(false)}>
          <LibTVMediaIcon name="icon-close-medium" size={14} />
        </button>
      </div> : <>
        <h2>节点列表</h2>
        {filter !== "all" ? <button type="button" className="canvas-node-list__filter-chip"
          aria-label={"清除" + NODE_TYPES[filter][0] + "筛选"} onClick={() => changeFilter("all")}>
          {NODE_TYPES[filter][0]}<LibTVMediaIcon name="icon-close-medium" size={12} />
        </button> : null}
        {ratingFilter > 0 ? <button type="button" className="canvas-node-list__filter-chip"
          aria-label={`清除 ${ratingFilter} 星筛选`} onClick={() => setRatingFilter(0)}>
          {ratingFilter} 星<LibTVMediaIcon name="icon-close-medium" size={12} />
        </button> : null}
        <div className="canvas-node-list__tools">
          {!referenceSelection ? (
            <button type="button" className="canvas-node-list__tool"
              aria-label={batchMode ? "退出批量选择" : "批量选择节点"}
              aria-pressed={batchMode}
              data-tooltip={batchMode ? "退出批量选择" : "批量选择"}
              disabled={!nodes.length}
              onClick={() => {
                closePreview();
                if (batchMode) exitBatchMode();
                else setBatchMode(true);
              }}>
              <CheckSquare size={14} />
            </button>
          ) : null}
          <button type="button" ref={searchTrigger} className="canvas-node-list__tool"
            aria-label="搜索节点列表" aria-expanded={false} data-tooltip="搜索节点列表"
            disabled={!nodes.length && !Object.keys(groups).length} onClick={() => changeSearch(true)}>
            <LibTVMediaIcon name="icon-search" size={14} />
          </button>
          <CanvasNodeActionsMenu label="筛选节点列表" tooltip="筛选节点列表" menuWidth={200} menuMaxHeight={520} menuAlign="end"
            menuClassName={MENU_CLASS} triggerClassName="canvas-node-list__tool"
            icon={<LibTVMediaIcon name="node-list-adjust" size={14} />}>
            <div className="canvas-node-list-menu__heading">文件类型</div>
            <div className="canvas-node-list-menu__types">
              {(Object.keys(NODE_TYPES) as CanvasDrawerNodeKind[]).filter(kind =>
                (kind !== "style" && kind !== "effect") || nodes.some(node => node.kind === kind) || filter === kind
              ).map(kind => (
                <button key={kind} type="button" aria-pressed={filter === kind}
                  onClick={() => changeFilter(filter === kind ? "all" : kind)}>
                  {NODE_TYPES[kind][0]}{filter === kind ? <LibTVMediaIcon name="check" size={16} /> : null}
                </button>
              ))}
            </div>
            <div className="canvas-node-list-menu__divider" />
            <div className="canvas-node-list-menu__heading">评级</div>
            <button type="button" aria-pressed={ratingFilter === 0} onClick={() => setRatingFilter(0)}>
              <span>所有评级</span>
              {ratingFilter === 0 ? <LibTVMediaIcon name="check" size={16} /> : null}
            </button>
            {RATINGS.map(star => (
              <button key={star} type="button" aria-pressed={ratingFilter === star}
                onClick={() => setRatingFilter(ratingFilter === star ? 0 : star)}>
                <span>{star} 星</span>
                {ratingFilter === star ? <LibTVMediaIcon name="check" size={16} /> : null}
              </button>
            ))}
            <div className="canvas-node-list-menu__divider" />
            <div className="canvas-node-list-menu__heading">视图</div>
            {VIEWS.map(([mode, label, icon]) => (
              <button key={mode} type="button" aria-pressed={view === mode} onClick={() => setListView(mode)}>
                <LibTVMediaIcon name={icon} size={18} /><span>{label}</span>
                {view === mode ? <LibTVMediaIcon name="check" size={16} /> : null}
              </button>
            ))}
          </CanvasNodeActionsMenu>
          <CanvasNodeActionsMenu label="分组展开与收起" tooltip="分组展开与收起" menuWidth={160} menuAlign="end"
            menuClassName={MENU_CLASS} triggerClassName="canvas-node-list__tool"
            icon={<LibTVMediaIcon name={allGroupsCollapsed ? "icon-list-collapse" : "icon-list-expand"} size={14} />}>
            <button type="button" disabled={visibleGroups.length === 0}
              onClick={() => changeFolded(visibleGroups.map(({ group }) => group.id), false)}>展开全部分组</button>
            <button type="button" disabled={visibleGroups.length === 0}
              onClick={() => changeFolded(visibleGroups.map(({ group }) => group.id), true)}>收起全部分组</button>
          </CanvasNodeActionsMenu>
          {pinButton}
        </div>
      </>}
    </header>
    {rootBlocks.length ? (
      <div ref={scrollRef} className="canvas-node-list__scroll" data-view={view} onScroll={closePreview}
        onPointerDownCapture={closePreview}
        onPointerOver={event => {
          if (event.pointerType !== "mouse" || referenceSelection || !(event.target instanceof Element) ||
            event.target.closest(".canvas-node-list__row-tools, input")) return;
          const anchor = event.target.closest<HTMLElement>("[data-node-list-key]");
          if (!anchor || (event.relatedTarget instanceof Node && anchor.contains(event.relatedTarget))) return;
          const id = anchor.dataset["nodeListKey"];
          const node = id ? visibleNodes.get(id) : undefined;
          if (!node) return;
          clearPreviewTimer();
          previewTimer.current = window.setTimeout(() => {
            if (anchor.isConnected && !document.querySelector("." + MENU_CLASS)) setPreview({ id: node.id, anchor });
          }, preview ? 0 : 500);
        }}
        onPointerOut={event => {
          if (!(event.target instanceof Element)) return;
          const row = event.target.closest("[data-node-list-key]");
          if (row && (!(event.relatedTarget instanceof Node) || !row.contains(event.relatedTarget))) schedulePreviewClose();
        }}>
        {rootBlocks.map(block => {
          if (block.kind === "nodes") return renderRows(block.nodes, view, "rows-after-" + block.key);
          const { group, nodes: members } = block;
          const expanded = !folded.has(group.id);
          const mode = groupViews.get(group.id) ?? view;
          const candidates = referenceSelection ? members.filter(node => referenceSelection.has(node.id)) : [];
          const pickedCount = candidates.filter(node => referenceSelection?.get(node.id)).length;
          const disclosureLabel = (expanded ? "收起" : "展开") + group.name;
          return <section key={group.id} className="canvas-node-list__group" data-view={mode} aria-label={group.name}>
            <div className="canvas-node-list__group-heading">
              <button type="button" aria-label={disclosureLabel} className="canvas-node-list__group-disclosure"
                aria-expanded={expanded} onClick={() => changeFolded([group.id], expanded)}>
                <LibTVMediaIcon name={expanded ? "icon-chevron-down-small" : "icon-chevron-right-small"} size={14} />
              </button>
              {referenceSelection ? (
                <button type="button" className="canvas-node-list__group-pick" role="checkbox"
                  aria-label={"选择整组 " + group.name} disabled={!candidates.length}
                  aria-checked={pickedCount === candidates.length && pickedCount > 0 ? true : pickedCount > 0 ? "mixed" : false}
                  onClick={() => onPickReferences?.(candidates.map(node => node.id))}>
                  <span className="canvas-node-list__folder"><LibTVMediaIcon name="workspace-layer-group-thumb" size={24} /></span>
                  <span className="canvas-node-list__name">{group.name}</span>
                  {pickedCount ? (pickedCount === candidates.length ? <Check size={14} /> : <Minus size={14} />) : null}
                </button>
              ) : <>
                <button type="button" className="canvas-node-list__folder"
                  aria-label={"切换" + group.name + "宫格预览"} data-tooltip="切换列表 / 宫格" onClick={() => {
                    setGroupViews(previous => new Map(previous).set(group.id, mode === "list" ? "grid" : "list"));
                    if (!expanded) changeFolded([group.id], false);
                  }}><LibTVMediaIcon name="workspace-layer-group-thumb" size={24} /></button>
                <button type="button" className="canvas-node-list__group-name" onClick={() => changeFolded([group.id], expanded)}>
                  <span className="canvas-node-list__name">{group.name}</span>
                </button>
                <button type="button" className="canvas-node-list__row-tool canvas-node-list__group-locate"
                  aria-label={"定位到分组 " + group.name} data-tooltip="定位到分组" onClick={() => onLocateGroup(group.id)}>
                  <LibTVMediaIcon name="node-list-locate" size={14} />
                </button>
              </>}
            </div>
            {expanded && members.length ? renderRows(members, mode) : null}
          </section>;
        })}
      </div>
    ) : (
      <div className="canvas-node-list__empty" role="status" data-search-results={needle ? "empty" : undefined}>
        <LibTVMediaIcon name="page-cross" size={needle ? 28 : 32} />
        <div>
          <p>{needle ? "未找到节点" : filter === "all" ? "画布暂无节点" : "当前筛选下暂无节点"}</p>
          {needle ? <p>未找到匹配的资源，请尝试其他搜索词</p> : null}
        </div>
        {needle ? <button type="button" onClick={clearQuery}>清空关键词</button> : null}
      </div>
    )}
    {batchMode && !referenceSelection && batchNodes.length > 0 ? (
      <div className="canvas-node-list__batch" role="region" aria-label="批量操作">
        <button type="button" className="canvas-node-list__tool" aria-label="清除选择" onClick={exitBatchMode}>
          <X size={14} />
        </button>
        <span className="canvas-node-list__batch-count">已选 {batchNodes.length} 项</span>
        <div className="canvas-node-list__batch-actions">
          {batchNodes.some(node => node.canDownload) ? (
            <button type="button" onClick={() => {
              batchNodes.filter(node => node.canDownload).forEach(node => onNodeAction(node.id, "download"));
            }}>下载</button>
          ) : null}
          {batchNodes.some(node => node.canSendToAgent) ? (
            <button type="button" onClick={() => {
              batchNodes.filter(node => node.canSendToAgent).forEach(node => onNodeAction(node.id, "agent"));
              exitBatchMode();
            }}>添加到Agent</button>
          ) : null}
          <button type="button" className="is-danger" onClick={() => {
            batchNodes.forEach(node => onNodeAction(node.id, "remove"));
            exitBatchMode();
          }}>删除</button>
        </div>
      </div>
    ) : null}
    {active && preview && previewNode && preview.anchor.isConnected ? (
      <NodePreview key={previewNode.id} anchor={preview.anchor} node={previewNode}
        onEnter={clearPreviewTimer} onLeave={schedulePreviewClose}
        onOpen={() => { closePreview(); onPreviewNode(previewNode.id); }} />
    ) : null}
  </div>;
}
