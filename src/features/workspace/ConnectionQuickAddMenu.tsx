import { useEffect, useId, useLayoutEffect, useRef, type KeyboardEvent } from "react";
import { createPortal } from "react-dom";
import { useEscapeHandler } from "../../components/escapeArbiter";
import { CANVAS_ADD_NODE_CHOICES, CANVAS_QUICK_ADD_CHOICES, type CanvasQuickAddKind } from "./canvasQuickAddCatalog";
import { LibTVMediaIcon } from "./LibTVMediaIcon";
import "./ConnectionQuickAddMenu.css";

export interface ConnectionQuickAddMenuProps {
  readonly position: { readonly x: number; readonly y: number };
  readonly aboveTrigger?: boolean;
  readonly connectionHandle?: "source" | "target" | undefined;
  readonly allowedKinds?: readonly CanvasQuickAddKind[] | undefined;
  readonly hint?: string | undefined;
  readonly triggerElement?: HTMLElement | null;
  readonly portSide?: "left" | "right" | undefined;
  readonly onSelect: (kind: CanvasQuickAddKind) => void;
  readonly onUpload: () => void;
  readonly onHistory: () => void;
  readonly onSearch: () => void;
  readonly onClose: () => void;
}

const MARGIN = 8;
function positionMenu(element: HTMLElement, x: number, y: number) {
  const { width, height } = element.getBoundingClientRect();
  element.style.left = Math.max(MARGIN, Math.min(x, document.documentElement.clientWidth - width - MARGIN)) + "px";
  element.style.top = Math.max(MARGIN, Math.min(y, window.innerHeight - height - MARGIN)) + "px";
}

export function ConnectionQuickAddMenu({
  position, aboveTrigger = false, connectionHandle, hint, triggerElement, portSide, onSelect, onUpload, onHistory,
  onSearch, onClose, allowedKinds,
}: ConnectionQuickAddMenuProps) {
  const descriptionId = useId();
  const menu = useRef<HTMLDivElement>(null);
  const previousFocus = useRef<HTMLElement | null>(null);
  const connectionMode = connectionHandle != null;
  const choices = allowedKinds
    ? CANVAS_QUICK_ADD_CHOICES.filter(({ kind }) => allowedKinds.includes(kind))
    : connectionMode ? CANVAS_QUICK_ADD_CHOICES : CANVAS_ADD_NODE_CHOICES;
  useLayoutEffect(() => {
    const element = menu.current;
    if (!element) return;
    const port = portSide ? triggerElement?.querySelector(".canvas-flow-handle__circle") : null;
    if (port) {
      const rect = port.getBoundingClientRect();
      const width = element.getBoundingClientRect().width;
      const left = rect.left - 8 - width;
      const right = rect.right + 8;
      const rightFits = right + width + MARGIN <= document.documentElement.clientWidth;
      const x = portSide === "left"
        ? left >= MARGIN || !rightFits ? left : right
        : rightFits || left < MARGIN ? right : left;
      positionMenu(element, x, rect.top);
    } else {
      const { width, height } = element.getBoundingClientRect();
      const dockTop = triggerElement?.closest(".canvas-bottom-dock")?.getBoundingClientRect().top ?? position.y;
      positionMenu(element, aboveTrigger ? position.x - width / 2 : position.x,
        aboveTrigger ? dockTop - height - MARGIN : position.y);
    }
  }, [aboveTrigger, portSide, triggerElement, position.x, position.y]);
  useLayoutEffect(() => {
    if (!portSide || !triggerElement) return;
    triggerElement.setAttribute("aria-expanded", "true");
    return () => triggerElement.removeAttribute("aria-expanded");
  }, [portSide, triggerElement]);
  useLayoutEffect(() => {
    const active = document.activeElement;
    if (active instanceof HTMLElement && !menu.current?.contains(active)) previousFocus.current = active;
    menu.current?.querySelector<HTMLButtonElement>("[data-node-choice]")?.focus({ preventScroll: true });
  }, []);
  useEffect(() => {
    const outside = (event: PointerEvent) => {
      if (event.target instanceof Node && !menu.current?.contains(event.target) &&
          !triggerElement?.contains(event.target)) onClose();
    };
    document.addEventListener("pointerdown", outside, true);
    window.addEventListener("resize", onClose);
    return () => {
      document.removeEventListener("pointerdown", outside, true);
      window.removeEventListener("resize", onClose);
    };
  }, [onClose, triggerElement]);
  useEscapeHandler({ canHandle: () => true, handle: () => {
    onClose();
    const restore = triggerElement ?? previousFocus.current;
    if (restore?.isConnected) restore.focus({ preventScroll: true });
  } }, true);

  const handleKeyDown = (event: KeyboardEvent<HTMLDivElement>) => {
    if (event.key === "Escape") return;
    event.stopPropagation();
    if (event.nativeEvent.isComposing || event.keyCode === 229) return;
    const rows = Array.from(menu.current?.querySelectorAll<HTMLButtonElement>("[data-menu-row]") ?? []);
    if (!rows.length) return;
    const index = rows.findIndex(button => button === document.activeElement);
    const next = event.key === "ArrowDown" ? (index + 1) % rows.length :
      event.key === "ArrowUp" ? (index <= 0 ? rows.length - 1 : index - 1) :
        event.key === "Home" ? 0 : event.key === "End" ? rows.length - 1 : null;
    if (next != null) {
      event.preventDefault();
      rows[next]?.focus();
    }
  };

  return createPortal(
    <div onKeyDown={handleKeyDown} onKeyUp={event => event.stopPropagation()}
      onBlur={event => {
        if (event.relatedTarget instanceof Node && !event.currentTarget.contains(event.relatedTarget) &&
          !triggerElement?.contains(event.relatedTarget)) onClose();
      }}
      onPointerDown={event => event.stopPropagation()} onPointerUp={event => event.stopPropagation()}
      onMouseDown={event => event.stopPropagation()} onClick={event => event.stopPropagation()}
      onDoubleClick={event => event.stopPropagation()} onWheel={event => event.stopPropagation()}
      onContextMenu={event => { event.preventDefault(); event.stopPropagation(); }}>
      <div ref={menu} role="menu" aria-label="添加节点"
        aria-describedby={connectionMode && hint ? descriptionId : undefined}
        className="connection-quick-add-menu nodrag nopan nowheel"
        style={{ left: position.x, top: position.y }}>
          <div className="connection-quick-add-menu__heading" role="presentation">
            <span>{connectionMode ? (hint?.includes("接入") ? "添加上下文" : "引用该节点生成") : "添加节点"}</span>
            {connectionMode && hint ? <span id={descriptionId} className="sr-only">{hint}</span> : null}
            {!connectionMode ? <button type="button" role="menuitem" data-menu-row=""
              className="connection-quick-add-menu__search" aria-label="搜索画布节点" data-tooltip="搜索画布节点"
              onClick={onSearch}>
              <LibTVMediaIcon name="menu-q4-search-small" size={16} />
            </button> : null}
          </div>
          {choices.map(({ kind, label, icon, badge, available }) => (
            <button key={kind} type="button" role="menuitem" data-menu-row="" data-node-choice=""
              data-tooltip={available === false ? label + "暂未接入" : undefined}
              className="connection-quick-add-menu__item"
              onClick={() => onSelect(kind)}>
              <LibTVMediaIcon name={icon} size={18} /><span>{label}</span>
              {badge ? <span className="connection-quick-add-menu__badge">{badge}</span> : null}
            </button>
          ))}
          {!connectionMode ? <>
            <div className="connection-quick-add-menu__separator" role="separator"><span /></div>
            <div className="connection-quick-add-menu__heading" role="presentation">添加资源</div>
            <button type="button" role="menuitem" data-menu-row="" className="connection-quick-add-menu__item" onClick={onUpload}>
              <LibTVMediaIcon name="menu-q4-upload" size={18} /><span>上传</span>
            </button>
            <button type="button" role="menuitem" data-menu-row="" className="connection-quick-add-menu__item" onClick={onHistory}>
              <LibTVMediaIcon name="menu-q4-history" size={18} /><span>从生成历史选择</span>
            </button>
          </> : null}
      </div>
    </div>, document.body,
  );
}
