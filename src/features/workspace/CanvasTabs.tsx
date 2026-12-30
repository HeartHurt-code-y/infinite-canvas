import { Box, Check, Ellipsis, FolderOpen, Plus, Settings, Sparkles, Square, SquareCheck, SquareMinus, Trash2, X } from "lucide-react";
import { memo, useEffect, useId, useLayoutEffect, useRef, useState, type KeyboardEvent } from "react";
import { createPortal } from "react-dom";
import { useEscapeHandler } from "../../components/escapeArbiter";
import { HomeShellIcon } from "../home/DesktopHomeIcons";
import { useDismissOnOutside, useFloatingLayerAnchor } from "../create/useFloatingLayerAnchor";
import { CanvasContextMenu } from "./CanvasContextMenu";
import { LibTVMediaIcon } from "./LibTVMediaIcon";
import "./CanvasTabs.css";

export interface CanvasTabsProps {
  readonly canvases: readonly { readonly id: string; readonly name: string }[];
  readonly activeCanvasId: string;
  readonly busy?: boolean;
  readonly projectName: string;
  readonly onRenameProject: (name: string) => void;
  readonly onSelect: (id: string) => void;
  readonly onCreate: () => void;
  readonly onRename: (id: string, name: string) => void;
  readonly onDuplicate: (id: string) => void;
  readonly onDelete: (id: string) => void;
  readonly onDeleteMany?: ((ids: readonly string[]) => void) | undefined;
  readonly onOpenCreateStudio: () => void;
  readonly onOpenHome?: (() => void) | undefined;
  readonly onOpenProjects?: (() => void) | undefined;
  readonly onOpenThreeBox: () => void;
  readonly onOpenSettings?: ((trigger: HTMLButtonElement) => void) | undefined;
  readonly onClearCanvas?: (() => void) | undefined;
}

interface NameEdit { readonly id: string; readonly name: string }

export const CanvasTabs = memo(function CanvasTabs({
  canvases, activeCanvasId, busy = false, projectName, onRenameProject, onSelect, onCreate, onRename,
  onDuplicate, onDelete, onDeleteMany, onOpenCreateStudio, onOpenThreeBox, onOpenHome, onOpenProjects, onOpenSettings, onClearCanvas,
}: CanvasTabsProps) {
  const [open, setOpen] = useState(false);
  const [selection, setSelection] = useState<ReadonlySet<string> | null>(null);
  const [editing, setEditing] = useState<NameEdit | null>(null);
  const editRef = useRef<NameEdit | null>(null);
  const inputRef = useRef<HTMLInputElement>(null);
  const activeTabRef = useRef<HTMLButtonElement>(null);
  const triggerRef = useRef<HTMLButtonElement>(null);
  const restoreTriggerFocus = useRef(false);
  const selectAllRef = useRef<HTMLButtonElement>(null);
  const batchActionRef = useRef<HTMLButtonElement>(null);
  const [actions, setActions] = useState<{ id: string; x: number; y: number } | null>(null);
  const menuId = useId();
  const selecting = selection !== null;
  const selectedIds = selecting ? canvases.filter(canvas => selection.has(canvas.id)).map(canvas => canvas.id) : [];
  const allSelected = selectedIds.length > 0 && selectedIds.length === canvases.length;
  const layer = useFloatingLayerAnchor<HTMLDivElement>({
    open, anchorRef: triggerRef, minWidth: 214, maxWidth: 214, maxHeight: 320, preferAbove: false, gap: 6,
  });
  const close = (focus = true) => {
    setOpen(false);
    setSelection(null);
    if (focus) triggerRef.current?.focus({ preventScroll: true });
  };
  useDismissOnOutside(open, layer.ref, triggerRef, () => close(false), layer.layerId);
  useEscapeHandler({ canHandle: () => open, handle: () => close() }, open);

  useLayoutEffect(() => {
    if (open) layer.ref.current?.querySelector('[aria-checked="true"]')?.scrollIntoView({ block: "nearest" });
  }, [open, activeCanvasId, layer.ref]);

  useLayoutEffect(() => {
    if (selecting) selectAllRef.current?.focus({ preventScroll: true });
  }, [selecting]);

  useEffect(() => {
    if (!editing) return;
    inputRef.current?.focus();
    inputRef.current?.select();
  }, [editing?.id]);

  useEffect(() => {
    if (busy || editing || !restoreTriggerFocus.current) return;
    restoreTriggerFocus.current = false;
    activeTabRef.current?.focus({ preventScroll: true });
  }, [busy, editing]);

  useLayoutEffect(() => {
    activeTabRef.current?.scrollIntoView({ block: "nearest", inline: "nearest" });
  }, [activeCanvasId]);

  const beginRename = (id: string) => {
    const canvas = canvases.find(item => item.id === id);
    if (!canvas || busy) return;
    close(false);
    editRef.current = { id, name: canvas.name };
    setEditing(editRef.current);
  };
  const finishRename = (save: boolean, focus = false) => {
    const edit = editRef.current;
    if (!edit) return;
    editRef.current = null;
    restoreTriggerFocus.current = focus;
    setEditing(null);
    const name = edit.name.trim();
    if (save && name && name !== canvases.find(canvas => canvas.id === edit.id)?.name) onRename(edit.id, name);
  };
  const menuKeys = (event: KeyboardEvent<HTMLDivElement>) => {
    if (event.nativeEvent.isComposing || event.keyCode === 229 || event.defaultPrevented) return;
    if (event.key === "Tab") { close(false); return; }
    if (!["ArrowDown", "ArrowUp", "Home", "End"].includes(event.key)) return;
    const items = [...event.currentTarget.querySelectorAll<HTMLButtonElement>("button:not(:disabled)")];
    const current = items.indexOf(document.activeElement as HTMLButtonElement);
    const next = event.key === "Home" ? 0 : event.key === "End" ? items.length - 1
      : (current + (event.key === "ArrowDown" ? 1 : -1) + items.length) % items.length;
    event.preventDefault();
    event.stopPropagation();
    items[next]?.focus();
  };

  const tabKeys = (event: KeyboardEvent<HTMLButtonElement>, id: string, index: number) => {
    if (event.nativeEvent.isComposing || event.keyCode === 229) return;
    if (event.key === "F2") {
      event.preventDefault();
      beginRename(id);
      return;
    }
    if (!["ArrowLeft", "ArrowRight", "Home", "End"].includes(event.key)) return;
    event.preventDefault();
    const nextIndex = event.key === "Home" ? 0 : event.key === "End" ? canvases.length - 1
      : (index + (event.key === "ArrowRight" ? 1 : -1) + canvases.length) % canvases.length;
    const next = canvases[nextIndex];
    if (next) onSelect(next.id);
  };

  const showActions = (id: string, trigger: HTMLElement, fromList = false) => {
    const rect = trigger.getBoundingClientRect();
    if (fromList) close(false);
    setActions({ id, x: fromList ? rect.right + 4 : rect.left, y: fromList ? rect.top : rect.bottom + 4 });
  };

  return (
    <nav className="canvas-tabs" aria-label="画布管理" aria-busy={busy}>
      <input className="canvas-tabs__project-name" aria-label="空间名称" defaultValue={projectName} maxLength={120}
        spellCheck={false} onBlur={event => {
          const name = event.currentTarget.value.trim() || projectName;
          event.currentTarget.value = name;
          if (name !== projectName) onRenameProject(name);
        }}
        onKeyDown={event => {
          if (event.nativeEvent.isComposing || event.keyCode === 229) return;
          if (event.key !== "Escape" && event.key !== "Enter") return;
          event.preventDefault();
          event.stopPropagation();
          if (event.key === "Escape") event.currentTarget.value = projectName;
          event.currentTarget.blur();
        }} />
      <span className="canvas-tabs__project-divider" aria-hidden="true" />
      <button ref={triggerRef} type="button" className="canvas-tabs__top-action" aria-label="全部画布" data-tooltip="全部画布"
        aria-haspopup="menu" aria-expanded={open} aria-controls={open ? menuId : undefined}
        disabled={busy} onClick={() => { if (open) close(false); else setOpen(true); }}
        onKeyDown={event => {
          if (event.key !== "ArrowDown") return;
          event.preventDefault();
          setOpen(true);
          requestAnimationFrame(() => layer.ref.current?.querySelector<HTMLButtonElement>('[aria-checked="true"]')?.focus());
        }}><LibTVMediaIcon name="icon-list-bullets" size={16} /></button>
      <div className="canvas-tabs__list" role="tablist" aria-label="画布">
        {canvases.map((canvas, index) => {
          const current = canvas.id === activeCanvasId;
          const canClose = canvases.length > 1;
          return (
            <div key={canvas.id} className={`${current ? "canvas-tabs__item is-active" : "canvas-tabs__item"}${canClose ? " has-close" : ""}`}>
              <button ref={current ? activeTabRef : undefined} type="button" className="canvas-tabs__tab"
                id={`canvas-tab-${canvas.id}`} role="tab" aria-controls={current ? `canvas-panel-${canvas.id}` : undefined}
                aria-label={`切换到画布 ${canvas.name}`} aria-selected={current} tabIndex={current ? 0 : -1}
                disabled={busy || editing?.id === canvas.id} onClick={() => onSelect(canvas.id)}
                onContextMenu={event => { event.preventDefault(); showActions(canvas.id, event.currentTarget); }}
                onDoubleClick={() => beginRename(canvas.id)} onKeyDown={event => tabKeys(event, canvas.id, index)}>
                <LibTVMediaIcon name="panel-canvas" size={16} />
                <span className="canvas-tabs__name">{canvas.name}</span>
              </button>
              <button type="button" className="canvas-tabs__tab-more" aria-label={`更多操作：${canvas.name}`}
                aria-haspopup="menu" aria-expanded={actions?.id === canvas.id} disabled={busy || editing !== null}
                tabIndex={current ? 0 : -1} onClick={event => showActions(canvas.id, event.currentTarget)}>
                <Ellipsis size={16} aria-hidden="true" />
              </button>
              {canClose ? (
                <button
                  type="button"
                  className="canvas-tabs__tab-close"
                  aria-label={`关闭画布 ${canvas.name}`}
                  data-tooltip={onOpenProjects ? "移入回收站" : "删除画布"}
                  disabled={busy || editing !== null}
                  tabIndex={current ? 0 : -1}
                  onClick={event => {
                    event.stopPropagation();
                    onDelete(canvas.id);
                  }}
                >
                  <X size={13} strokeWidth={1.7} aria-hidden="true" />
                </button>
              ) : null}
              {editing?.id === canvas.id ? <input ref={inputRef} className="canvas-tabs__name-input" aria-label="画布名称"
                value={editing.name} maxLength={120} disabled={busy}
                onChange={event => { editRef.current = { ...editing, name: event.target.value }; setEditing(editRef.current); }}
                onBlur={() => finishRename(true)}
                onKeyDown={event => {
                  event.stopPropagation();
                  if (event.nativeEvent.isComposing || event.keyCode === 229) return;
                  if (event.key === "Enter" || event.key === "Escape") {
                    event.preventDefault(); finishRename(event.key === "Enter", true);
                  }
                }} /> : null}
            </div>
          );
        })}
      </div>
      <button type="button" className="canvas-tabs__top-action" aria-label="新建画布" data-tooltip="新建画布"
        disabled={busy} onClick={onCreate}><Plus size={16} strokeWidth={1.5} aria-hidden="true" /></button>
      {open ? createPortal(
        <div ref={layer.ref} id={menuId} className="canvas-tabs__switcher-menu" role="menu"
          aria-label={selecting ? "选择要删除的画布" : "全部画布"} onKeyDown={menuKeys}>
          <div className="canvas-tabs__menu-heading"><span>{selecting ? "选择画布" : "全部画布"}</span>
            <div className="canvas-tabs__menu-actions">
              {selecting ? <button type="button" role="menuitem" className="canvas-tabs__menu-action-text" onClick={() => {
                setSelection(null);
                requestAnimationFrame(() => batchActionRef.current?.focus({ preventScroll: true }));
              }}>取消</button> : <>
                {onDeleteMany ? <button ref={batchActionRef} type="button" role="menuitem" className="canvas-tabs__menu-action-text"
                  disabled={busy} onClick={() => setSelection(new Set())}>批量删除</button> : null}
              </>}
            </div>
          </div>
          {selecting ? <button ref={selectAllRef} type="button" role="menuitemcheckbox" className="canvas-tabs__studio"
            aria-checked={allSelected ? true : selectedIds.length ? "mixed" : false} disabled={busy}
            onClick={() => setSelection(new Set(allSelected ? [] : canvases.map(canvas => canvas.id)))}>
            {allSelected ? <SquareCheck size={14} aria-hidden="true" /> : selectedIds.length ? <SquareMinus size={14} aria-hidden="true" />
              : <Square size={14} aria-hidden="true" />}全选
          </button> : null}
          <div className="canvas-tabs__menu-list">
            {canvases.map(canvas => <div key={canvas.id} className="canvas-tabs__switcher-row">
              <button type="button" role={selecting ? "menuitemcheckbox" : "menuitemradio"}
                aria-checked={selecting ? selection.has(canvas.id) : canvas.id === activeCanvasId}
                aria-current={selecting && canvas.id === activeCanvasId ? true : undefined}
                className="canvas-tabs__switcher-item" disabled={busy}
                onClick={() => {
                  if (selecting) {
                    const next = new Set(selection);
                    if (next.has(canvas.id)) next.delete(canvas.id);
                    else next.add(canvas.id);
                    setSelection(next);
                  } else {
                    close();
                    if (canvas.id !== activeCanvasId) onSelect(canvas.id);
                  }
                }}>
                {selecting ? selection.has(canvas.id) ? <SquareCheck size={14} aria-hidden="true" /> : <Square size={14} aria-hidden="true" />
                  : <LibTVMediaIcon name="panel-canvas" size={16} />}
                <span className="canvas-tabs__switcher-name">{canvas.name}</span>
              </button>
              {canvas.id === activeCanvasId ? selecting ? <span className="canvas-tabs__batch-current">当前</span>
                : <Check className="canvas-tabs__current" size={14} aria-hidden="true" /> : null}
              {!selecting ? <button type="button" className="canvas-tabs__switcher-action canvas-tabs__more" aria-label={`更多操作：${canvas.name}`}
                aria-haspopup="menu" disabled={busy} onClick={event => showActions(canvas.id, event.currentTarget, true)}>
                <Ellipsis size={16} aria-hidden="true" /></button> : null}
            </div>)}
          </div>
          {selecting ? <div className="canvas-tabs__batch-actions">
            <span role="status">已选 {selectedIds.length} 张</span>
            <button type="button" role="menuitem" className="canvas-tabs__menu-action-text canvas-tabs__batch-trash"
              disabled={busy || !selectedIds.length} onClick={() => { close(); onDeleteMany?.(selectedIds); }}>移入回收站</button>
          </div> : <>
            {onOpenHome ? <button type="button" role="menuitem" className="canvas-tabs__studio" disabled={busy} onClick={() => { close(false); onOpenHome(); }}>
              <HomeShellIcon size={14} />返回首页
            </button> : null}
            {onOpenProjects ? <button type="button" role="menuitem" className="canvas-tabs__studio" disabled={busy} onClick={() => { close(); onOpenProjects(); }}>
              <FolderOpen size={14} aria-hidden="true" />项目管理
            </button> : null}
            <button type="button" role="menuitem" className="canvas-tabs__studio" onClick={() => { close(); onOpenCreateStudio(); }}>
              <Sparkles size={14} aria-hidden="true" />创作台
            </button>
            <button type="button" role="menuitem" className="canvas-tabs__studio" onClick={() => { close(false); onOpenThreeBox(); }}>
              <Box size={14} aria-hidden="true" />3D-BOX
            </button>
            {onOpenSettings ? <button type="button" role="menuitem" className="canvas-tabs__studio" onClick={() => {
              const trigger = triggerRef.current;
              close(false);
              if (trigger) onOpenSettings(trigger);
            }}><Settings size={14} aria-hidden="true" />全局设置</button> : null}
            {onClearCanvas ? <button type="button" role="menuitem" className="canvas-tabs__studio"
              onClick={() => { close(); onClearCanvas(); }}><Trash2 size={14} aria-hidden="true" />清空画布</button> : null}
          </>}
        </div>, document.body,
      ) : null}
      <CanvasContextMenu open={actions !== null} position={actions} onClose={() => { setActions(null); triggerRef.current?.focus(); }}
        items={[
          { id: "rename", label: "重命名", shortcut: "F2" },
          { id: "duplicate", label: "复制画布" },
          { id: "delete", label: onOpenProjects ? "移入回收站" : "删除", danger: true },
        ]}
        onSelect={action => {
          if (!actions) return;
          if (action === "rename") beginRename(actions.id);
          if (action === "duplicate") onDuplicate(actions.id);
          if (action === "delete") onDelete(actions.id);
        }} />
    </nav>
  );
});
