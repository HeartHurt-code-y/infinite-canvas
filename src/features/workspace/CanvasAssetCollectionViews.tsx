import { useId, useLayoutEffect, useRef, useState, type CSSProperties, type ReactNode } from "react";
import { createPortal } from "react-dom";
import { Download, Ellipsis, Folder, PlusSquare, Trash2 } from "lucide-react";
import { useEscapeHandler } from "../../components/escapeArbiter";
import { toMediaProxyUrl } from "../../lib/mediaProxy";
import type { CanvasHistoryMediaItem } from "../../lib/backend";
import { FloatingLayerParentContext } from "../create/floatingLayerFamily";
import { useDismissOnOutside, useFloatingLayerAnchor } from "../create/useFloatingLayerAnchor";
import { AssetCard } from "./AssetLibraryViews";
import type { AssetLibraryView } from "./CanvasAssetLibraryDialog";
import { ASSET_KIND_LABELS, type AssetItem } from "./workspaceModel";

export type LibraryItem = {
  readonly key: string;
  readonly asset: AssetItem;
  readonly createdAt?: number;
  readonly history?: CanvasHistoryMediaItem;
};

export type LibraryAction = "place" | "edit" | "agent" | "save" | "metadata" | "download" | "delete";
export type LibraryLayout = "grid" | "list";

const dateLabel = new Intl.DateTimeFormat("sv-SE", { year: "numeric", month: "2-digit", day: "2-digit" });
const actionLabels: Record<LibraryAction, string> = {
  place: "添加到画布",
  edit: "去画布编辑",
  agent: "添加到 Agent",
  save: "保存到资产",
  metadata: "编辑资产",
  download: "下载",
  delete: "删除",
};

export function libraryDate(value?: number) {
  return value != null && value > 0 && Number.isFinite(value) ? dateLabel.format(value) : "日期未知";
}

export function libraryItemActions(item: LibraryItem, view: AssetLibraryView): LibraryAction[] {
  const actions: LibraryAction[] = ["place"];
  if (item.history) actions.push("edit");
  actions.push("agent");
  if (view !== "saved") actions.push("save");
  if (view === "saved" && (item.asset.id.startsWith("local-b64-") || item.asset.providerConnectionId)) actions.push("metadata");
  actions.push("download");
  if (item.history || item.asset.id.startsWith("local-b64-") || item.asset.providerConnectionId) actions.push("delete");
  return actions;
}

export function LibraryPopover({ label, trigger, className, children, role = "menu", wide = false, above = false, align = "end", active = false }: {
  readonly label: string;
  readonly trigger: ReactNode;
  readonly className?: string;
  readonly children: (close: () => void) => ReactNode;
  readonly role?: "menu" | "dialog";
  readonly wide?: boolean;
  readonly above?: boolean;
  readonly align?: "start" | "center" | "end";
  readonly active?: boolean;
}) {
  const id = useId();
  const [open, setOpen] = useState(false);
  const anchorRef = useRef<HTMLButtonElement>(null);
  const layer = useFloatingLayerAnchor<HTMLDivElement>({
    open, anchorRef, align, gap: 4, preferAbove: above, fitContent: true,
    minWidth: wide ? 240 : 168, maxWidth: wide ? 260 : 208, maxHeight: 470,
  });
  const close = () => {
    setOpen(false);
    anchorRef.current?.focus({ preventScroll: true });
  };
  useDismissOnOutside(open, layer.ref, anchorRef, () => setOpen(false), layer.layerId);
  useEscapeHandler({ canHandle: () => !anchorRef.current?.closest("[inert]"), handle: close, priority: 2 }, open);
  useLayoutEffect(() => {
    if (!open) return;
    const focus = role === "menu" ? layer.ref.current?.querySelector<HTMLElement>('[role="menuitem"]:not(:disabled)') : null;
    (focus ?? layer.ref.current)?.focus({ preventScroll: true });
  }, [layer.ref, open, role]);
  const portal = anchorRef.current?.closest(".canvas-library-form, .canvas-asset-library:not(.canvas-asset-library--inline)") ?? document.body;
  return <>
    <button ref={anchorRef} type="button" className={className} aria-label={label} aria-haspopup={role}
      aria-expanded={open} aria-controls={open ? id : undefined} data-tooltip={label} data-active={active || undefined} onClick={() => setOpen(!open)}>
      {trigger}
    </button>
    {open && createPortal(<FloatingLayerParentContext.Provider value={layer.layerId}>
      <div ref={layer.ref} id={id} className="canvas-library-popover" role={role} aria-label={label} tabIndex={-1}
        onKeyDown={event => {
          if (role !== "menu") return;
          const items = [...event.currentTarget.querySelectorAll<HTMLElement>('[role="menuitem"]:not(:disabled)')];
          if (!items.length) return;
          const current = items.indexOf(document.activeElement as HTMLElement);
          const index = event.key === "Home" ? 0 : event.key === "End" ? items.length - 1 :
            event.key === "ArrowDown" ? (current + 1) % items.length :
            event.key === "ArrowUp" ? (current <= 0 ? items.length - 1 : current - 1) : null;
          if (index == null) return;
          event.preventDefault();
          items[index]?.focus();
        }}>{children(close)}</div>
    </FloatingLayerParentContext.Provider>, portal)}
  </>;
}

export function LibraryMenuAction({ action, label, onClick }: {
  readonly action: LibraryAction;
  readonly label?: string | undefined;
  readonly onClick: () => void;
}) {
  const icon = action === "place" ? <PlusSquare size={16} /> : action === "download" ? <Download size={16} /> :
    action === "delete" ? <Trash2 size={16} /> : action === "save" ? <Folder size={16} /> : null;
  return <button type="button" role="menuitem" data-danger={action === "delete" || undefined} onClick={onClick}>
    {icon}{label ?? actionLabels[action]}
  </button>;
}

function LibraryTile({ item, view, expanded, selected, selecting, layout, onPick, onPreview, onDrop, onAction }: {
  readonly item: LibraryItem;
  readonly view: AssetLibraryView;
  readonly expanded: boolean;
  readonly selected: boolean;
  readonly selecting: boolean;
  readonly layout: LibraryLayout;
  readonly onPick: () => void;
  readonly onPreview: () => void;
  readonly onDrop: (x: number, y: number) => void;
  readonly onAction: (action: LibraryAction) => void;
}) {
  const [duration, setDuration] = useState(0);
  const audio = item.asset.kind === "audio" ? toMediaProxyUrl(item.asset.previewUrl, { assetId: item.asset.id }) : null;
  const directActions = expanded && view !== "saved" && layout === "grid" ? [
    { action: "place", icon: PlusSquare }, { action: "download", icon: Download }, { action: "delete", icon: Trash2 },
  ] as const : [];
  return <article className="canvas-library-tile" data-layout={layout} data-selecting={selecting || undefined}
    data-selected={selected || undefined} data-kind={item.asset.kind}>
    <div className="canvas-library-tile__visual">
      <AssetCard asset={item.asset} onPreview={selecting ? onPick : onPreview} onDropToCanvas={onDrop} onDuration={setDuration} />
      {audio ? <audio src={audio} preload="metadata" aria-hidden="true"
        onLoadedMetadata={event => setDuration(event.currentTarget.duration)} /> : null}
      {duration > 0 && Number.isFinite(duration) ? <span className="canvas-library-tile__duration">{duration.toFixed(1)}s</span> : null}
    </div>
    {layout === "list" && <button className="canvas-library-tile__name" type="button" onClick={selecting ? onPick : onPreview}>
      <strong>{item.asset.name}</strong><span>{ASSET_KIND_LABELS[item.asset.kind]}{item.asset.meta ? ` · ${item.asset.meta}` : ""}</span>
    </button>}
    <input className="canvas-library-tile__check" type="checkbox" aria-label={`选择 ${item.asset.name}`}
      checked={selected} onChange={onPick} />
    {directActions.length > 0 ? <div className="canvas-library-tile__actions">
      {directActions.map(({ action, icon: Icon }) => <button key={action} type="button" aria-label={actionLabels[action]}
        data-tooltip={actionLabels[action]} onClick={() => onAction(action)}><Icon size={16} /></button>)}
    </div> : <LibraryPopover label="更多" className="canvas-library-tile__more" trigger={<Ellipsis size={16} />}>
      {close => libraryItemActions(item, view).map(action => <LibraryMenuAction key={action}
        label={view === "uploads" && action === "agent" ? "添加到 Chat" : undefined}
        action={action} onClick={() => { close(); onAction(action); }} />)}
    </LibraryPopover>}
  </article>;
}

export function CanvasAssetCollection({ items, view, expanded, selected, layout, density, onPick, onPickGroup, onPreview, onDrop, onAction }: {
  readonly items: readonly LibraryItem[];
  readonly view: AssetLibraryView;
  readonly expanded: boolean;
  readonly selected: ReadonlySet<string>;
  readonly layout: LibraryLayout;
  readonly density: number;
  readonly onPick: (item: LibraryItem) => void;
  readonly onPickGroup: (items: readonly LibraryItem[]) => void;
  readonly onPreview: (item: LibraryItem) => void;
  readonly onDrop: (item: LibraryItem, x: number, y: number) => void;
  readonly onAction: (action: LibraryAction, item: LibraryItem) => void;
}) {
  const groups = new Map<string, LibraryItem[]>();
  for (const item of items) {
    const date = view === "saved" || (view === "uploads" && expanded) ? "" : libraryDate(item.createdAt);
    const group = groups.get(date);
    if (group) group.push(item);
    else groups.set(date, [item]);
  }
  return <div className="canvas-library-collection" data-layout={layout} style={{ "--library-density": `${density}px` } as CSSProperties}>
    {[...groups].map(([date, entries]) => <div key={date} className="canvas-library-collection__group">
      {date && <div className="canvas-library-collection__date"><h4>{date}</h4>
        <input type="checkbox" aria-label={`选择 ${date} 的资产`} checked={entries.every(item => selected.has(item.key))}
          ref={element => {
            if (element) element.indeterminate = entries.some(item => selected.has(item.key)) && !element.checked;
          }} onChange={() => onPickGroup(entries)} />
      </div>}
      <div className="canvas-library-collection__grid">
        {entries.map(item => <LibraryTile key={item.key} item={item} view={view} expanded={expanded}
          selected={selected.has(item.key)} selecting={selected.size > 0} layout={layout}
          onPick={() => onPick(item)} onPreview={() => onPreview(item)} onDrop={(x, y) => onDrop(item, x, y)}
          onAction={action => onAction(action, item)} />)}
      </div>
    </div>)}
  </div>;
}
