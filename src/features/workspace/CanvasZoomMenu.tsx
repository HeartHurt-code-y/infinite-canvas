import { Check, ChevronDown, Ellipsis } from "lucide-react";
import { Fragment, useEffect, useId, useRef, type KeyboardEvent } from "react";
import { createPortal } from "react-dom";
import { useEscapeHandler } from "../../components/escapeArbiter";
import { useDismissOnOutside, useFloatingLayerAnchor } from "../create/useFloatingLayerAnchor";
import "./CanvasChromeMenus.css";

interface CanvasZoomMenuProps {
  readonly zoom: number;
  readonly step: number;
  readonly minZoom: number;
  readonly maxZoom: number;
  readonly onZoomChange: (next: number) => void;
  readonly onFitView: () => void;
  readonly open: boolean;
  readonly onOpenChange: (open: boolean) => void;
  readonly minimapVisible: boolean;
  readonly onToggleMinimap: () => void;
  readonly snapToGrid: boolean;
  readonly onToggleSnap: () => void;
}

export function CanvasZoomMenu({
  zoom, step, minZoom, maxZoom, onZoomChange, onFitView, open, onOpenChange,
  minimapVisible, onToggleMinimap, snapToGrid, onToggleSnap,
}: CanvasZoomMenuProps) {
  const trigger = useRef<HTMLButtonElement>(null);
  const input = useRef<HTMLInputElement>(null);
  const menuId = useId();
  const panel = useFloatingLayerAnchor<HTMLDivElement>({
    open, anchorRef: trigger, preferAbove: true, fitContent: true,
    minWidth: 200, maxWidth: 200, maxHeight: Number.POSITIVE_INFINITY, gap: 8,
  });
  const close = (focus = true) => {
    onOpenChange(false);
    if (focus) trigger.current?.focus({ preventScroll: true });
  };
  useDismissOnOutside(open, panel.ref, trigger, () => close(false), panel.layerId);
  useEscapeHandler({ canHandle: () => open, handle: () => close() }, open);
  useEffect(() => {
    if (open) {
      input.current?.focus({ preventScroll: true });
      input.current?.select();
    }
  }, [open]);

  const setZoom = (value: number) => onZoomChange(Math.min(maxZoom, Math.max(minZoom, Math.round(value))));
  const mod = /Macintosh|Mac OS X/.test(navigator.userAgent) ? "⌘" : "Ctrl";
  const actions = [
    { label: "放大", shortcut: mod + " +", run: () => setZoom(zoom + step) },
    { label: "缩小", shortcut: mod + " -", run: () => setZoom(zoom - step) },
    { label: "适合屏幕", shortcut: mod + " 0", run: onFitView },
    ...[50, 100, 200].map(value => ({
      label: `缩放至${value}%`, separator: value === 50, current: zoom === value, run: () => setZoom(value),
    })),
    { label: "显示小地图", separator: true, checked: minimapVisible, run: onToggleMinimap },
    { label: "网格吸附", checked: snapToGrid, run: onToggleSnap },
  ];
  const navigate = (event: KeyboardEvent<HTMLDivElement>) => {
    if (event.nativeEvent.isComposing || event.keyCode === 229) return;
    const items = [...event.currentTarget.querySelectorAll<HTMLElement>("input, button")];
    const index = items.indexOf(document.activeElement as HTMLElement);
    if (event.target === input.current && event.key !== "ArrowDown" && event.key !== "ArrowUp") return;
    if (!["ArrowDown", "ArrowUp", "Home", "End"].includes(event.key)) return;
    event.preventDefault();
    const next = event.key === "Home" ? 0 : event.key === "End" ? items.length - 1 :
      (index + items.length + (event.key === "ArrowDown" ? 1 : -1)) % items.length;
    items[next]?.focus();
  };

  return (
    <>
      <button type="button" ref={trigger} className="canvas-zoom-menu__trigger" aria-label="缩放选项"
        aria-haspopup="menu" aria-expanded={open} aria-controls={open ? menuId : undefined}
        onClick={() => onOpenChange(!open)}>
        <span className="canvas-zoom-menu__label-face">
          {zoom}% <ChevronDown size={11} strokeWidth={1.6} aria-hidden="true" className="canvas-zoom-menu__chevron" />
        </span>
        <span className="canvas-zoom-menu__dots-face" aria-hidden="true">
          <Ellipsis size={14} strokeWidth={1.6} />
        </span>
      </button>
      {open ? createPortal(
        <div ref={panel.ref} id={menuId} role="menu" aria-label="缩放" className="canvas-zoom-menu__panel" onKeyDown={navigate}>
          <label className="canvas-zoom-menu__entry">
            <input ref={input} type="text" inputMode="decimal" aria-label="缩放比例" defaultValue={String(zoom)}
              onKeyDown={event => {
                if (event.key !== "Enter" || event.nativeEvent.isComposing || event.keyCode === 229) return;
                event.preventDefault();
                const value = event.currentTarget.value.trim().replace(/%$/, "");
                if (value && Number.isFinite(Number(value))) setZoom(Number(value));
                close();
              }} />%
          </label>
          {actions.map(action => (
            <Fragment key={action.label}>
              {"separator" in action && action.separator ? <div className="canvas-zoom-menu__divider" role="separator" /> : null}
              <button type="button" role={"checked" in action ? "menuitemcheckbox" : "menuitem"}
                aria-checked={"checked" in action ? action.checked : undefined}
                aria-current={"current" in action && action.current ? true : undefined}
                className="canvas-zoom-menu__item" onClick={() => { action.run(); close(); }}>
                <span className="canvas-zoom-menu__label">{action.label}</span>
                {"shortcut" in action ? <kbd className="canvas-zoom-menu__shortcut">{action.shortcut}</kbd> : null}
                {("checked" in action && action.checked) || ("current" in action && action.current) ?
                  <Check size={14} aria-hidden="true" /> : null}
              </button>
            </Fragment>
          ))}
        </div>, document.body,
      ) : null}
    </>
  );
}
