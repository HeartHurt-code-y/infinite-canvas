import { useCallback, useId, useLayoutEffect, useRef, useState, type FocusEvent, type KeyboardEvent } from "react";
import { createPortal } from "react-dom";
import { useEscapeHandler } from "../../components/escapeArbiter";
import { useDismissOnOutside, useFloatingLayerAnchor } from "../create/useFloatingLayerAnchor";
import { CANVAS_SHORTCUTS, canvasShortcutFor } from "./canvasShortcuts";

export type CanvasToolMode = "move" | "hand";

const TOOL_MODES = ["move", "hand"] as const;
const TOOL_LABELS = { move: "移动", hand: "抓手工具" } as const;

function ToolIcon({ mode }: { mode: CanvasToolMode }) {
  return <span className="canvas-pointer-tool__icon" data-mode={mode} aria-hidden="true" />;
}

export function CanvasPointerTool({ mode, handActive, onChoose }: {
  readonly mode: CanvasToolMode;
  readonly handActive: boolean;
  readonly onChoose: (mode: CanvasToolMode) => void;
}) {
  const [open, setOpen] = useState(false);
  const triggerRef = useRef<HTMLButtonElement>(null);
  const focusMenuOnOpen = useRef(false);
  const menuId = useId();
  const activeMode = handActive ? "hand" : "move";
  const { ref: menuRef, layerId } = useFloatingLayerAnchor<HTMLDivElement>({
    open, anchorRef: triggerRef, minWidth: 180, maxWidth: 180,
    preferAbove: true, fitContent: true, gap: 8, followAnchor: true,
  });
  useDismissOnOutside(open, menuRef, triggerRef, () => setOpen(false), layerId);

  const closeAndFocusTrigger = () => {
    setOpen(false);
    triggerRef.current?.focus({ preventScroll: true });
  };

  useEscapeHandler({
    canHandle: () => open && menuRef.current?.style.visibility !== "hidden",
    handle: closeAndFocusTrigger,
  }, open);

  const focusSelectedItem = useCallback(() => {
    menuRef.current?.querySelector<HTMLButtonElement>('[aria-checked="true"]')?.focus({ preventScroll: true });
  }, [menuRef]);

  useLayoutEffect(() => {
    if (open && focusMenuOnOpen.current) focusSelectedItem();
  }, [open, focusSelectedItem]);

  const closeOnFocusOut = (event: FocusEvent) => {
    if (open && event.relatedTarget !== triggerRef.current && !menuRef.current?.contains(event.relatedTarget)) {
      setOpen(false);
    }
  };

  const onMenuKeyDown = (event: KeyboardEvent<HTMLDivElement>) => {
    if (event.nativeEvent.isComposing || event.keyCode === 229) return;
    const shortcut = canvasShortcutFor(event.nativeEvent);
    if (shortcut === "move" || shortcut === "hand") {
      event.preventDefault();
      if (!event.repeat) onChoose(shortcut);
      return;
    }
    if (event.key === "Tab") {
      closeAndFocusTrigger();
      return;
    }
    const items = [...event.currentTarget.querySelectorAll<HTMLButtonElement>('[role="menuitemradio"]')];
    const focused = items.indexOf(document.activeElement as HTMLButtonElement);
    let next: number;
    switch (event.key) {
      case "ArrowDown": next = (focused + 1) % items.length; break;
      case "ArrowUp": next = (focused - 1 + items.length) % items.length; break;
      case "Home": next = 0; break;
      case "End": next = items.length - 1; break;
      default: return;
    }
    event.preventDefault();
    items[next]?.focus({ preventScroll: true });
  };

  return (
    <>
      <button
        ref={triggerRef}
        type="button"
        className="canvas-pointer-tool"
        aria-label={`${TOOL_LABELS[activeMode]}（${CANVAS_SHORTCUTS[activeMode][0].toUpperCase()}）`}
        aria-haspopup="menu"
        aria-expanded={open}
        aria-controls={open ? menuId : undefined}
        data-tooltip={open ? undefined : TOOL_LABELS[activeMode]}
        onClick={(event) => {
          focusMenuOnOpen.current = event.detail === 0;
          setOpen(previous => !previous);
        }}
        onBlur={closeOnFocusOut}
        onKeyDown={(event) => {
          if (event.key !== "ArrowDown" && event.key !== "ArrowUp") return;
          event.preventDefault();
          if (open) focusSelectedItem();
          else {
            focusMenuOnOpen.current = true;
            setOpen(true);
          }
        }}
      >
        <ToolIcon mode={activeMode} />
      </button>
      {open ? createPortal(
        <div
          ref={menuRef}
          id={menuId}
          className="canvas-pointer-menu"
          role="menu"
          aria-label="画布工具"
          onKeyDown={onMenuKeyDown}
          onBlur={closeOnFocusOut}
        >
          {TOOL_MODES.map(option => (
            <button
              key={option}
              type="button"
              role="menuitemradio"
              tabIndex={-1}
              aria-checked={mode === option}
              aria-keyshortcuts={CANVAS_SHORTCUTS[option][0].toUpperCase()}
              onClick={(event) => {
                onChoose(option);
                if (event.detail === 0) closeAndFocusTrigger();
                else setOpen(false);
              }}
            >
              <ToolIcon mode={option} />
              <span className="canvas-pointer-menu__label">{TOOL_LABELS[option]}</span>
              <kbd aria-hidden="true">{CANVAS_SHORTCUTS[option][0].toUpperCase()}</kbd>
            </button>
          ))}
        </div>,
        document.body,
      ) : null}
    </>
  );
}
