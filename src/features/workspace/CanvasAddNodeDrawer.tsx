import { useCallback, useEffect, useEffectEvent, useLayoutEffect, useRef, useState, type PointerEvent } from "react";
import { createPortal } from "react-dom";
import { useEscapeHandler } from "../../components/escapeArbiter";
import { useFloatingLayerAnchor } from "../create/useFloatingLayerAnchor";
import { CANVAS_ADD_NODE_CHOICES, type CanvasQuickAddKind } from "./canvasQuickAddCatalog";
import { LibTVMediaIcon, type LibTVMediaIconName } from "./LibTVMediaIcon";
import "./CanvasAddNodeDrawer.css";

export const CANVAS_ADD_NODE_DRAWER_ID = "canvas-add-node-drawer";

type Point = { readonly x: number; readonly y: number };
type NodeDrag = {
  readonly pointerId: number;
  readonly kind: CanvasQuickAddKind;
  readonly icon: LibTVMediaIconName;
  readonly origin: Point;
  moved: boolean;
};

const SCRIPT_SUBMENU_CHOICES: readonly {
  readonly kind: CanvasQuickAddKind;
  readonly label: string;
  readonly icon: LibTVMediaIconName;
}[] = [
  { kind: "screenplay", label: "脚本", icon: "menu-q4-script" },
  { kind: "screenplay_legacy", label: "脚本（旧版）", icon: "menu-q4-script" },
];

export function CanvasAddNodeDrawer({ pinned, transient, focusOnOpen, trigger, onPin, onDismiss, onChoose }: {
  readonly pinned: boolean;
  readonly transient: boolean;
  readonly focusOnOpen: boolean;
  readonly trigger: HTMLButtonElement | null;
  readonly onPin: () => void;
  readonly onDismiss: () => void;
  readonly onChoose: (kind: CanvasQuickAddKind, dropPoint?: Point) => void;
}) {
  const drawer = useRef<HTMLElement>(null);
  const scriptTriggerRef = useRef<HTMLButtonElement>(null);
  const closeSubmenuTimer = useRef<number | undefined>(undefined);
  const drag = useRef<NodeDrag | null>(null);
  const suppressClick = useRef(false);
  const [scriptSubmenuOpen, setScriptSubmenuOpen] = useState(false);
  const [preview, setPreview] = useState<(Point & { icon: LibTVMediaIconName }) | null>(null);
  const dismiss = useEffectEvent(onDismiss);
  const chooseDroppedNode = useEffectEvent(onChoose);

  const scriptSubmenuLayer = useFloatingLayerAnchor<HTMLDivElement>({
    open: scriptSubmenuOpen,
    anchorRef: scriptTriggerRef,
    placement: "right-start",
    minWidth: 168,
    maxWidth: 220,
    maxHeight: 200,
    gap: 8,
  });

  const cancelScriptSubmenuClose = useCallback(() => {
    window.clearTimeout(closeSubmenuTimer.current);
    closeSubmenuTimer.current = undefined;
  }, []);

  const scheduleScriptSubmenuClose = useCallback(() => {
    cancelScriptSubmenuClose();
    closeSubmenuTimer.current = window.setTimeout(() => {
      closeSubmenuTimer.current = undefined;
      setScriptSubmenuOpen(false);
    }, 120);
  }, [cancelScriptSubmenuClose]);

  useEffect(() => () => cancelScriptSubmenuClose(), [cancelScriptSubmenuClose]);

  useEscapeHandler(
    {
      canHandle: () => scriptSubmenuOpen,
      handle: () => {
        cancelScriptSubmenuClose();
        setScriptSubmenuOpen(false);
        scriptTriggerRef.current?.focus({ preventScroll: true });
      },
    },
    scriptSubmenuOpen,
  );

  useLayoutEffect(() => {
    if (focusOnOpen) drawer.current?.querySelector<HTMLButtonElement>("[data-add-node-kind]")?.focus();
  }, [focusOnOpen]);

  useEffect(() => {
    let timer: number | undefined;
    const cancelDismissal = () => {
      window.clearTimeout(timer);
      timer = undefined;
    };
    const isInside = (target: EventTarget | null) =>
      target instanceof Node &&
      (drawer.current?.contains(target) ||
        scriptSubmenuLayer.ref.current?.contains(target) ||
        trigger?.contains(target));
    const pointerDown = (event: globalThis.PointerEvent) => {
      if (!isInside(event.target)) {
        setScriptSubmenuOpen(false);
        dismiss();
      }
    };
    const clearDrag = () => {
      const current = drag.current;
      drag.current = null;
      if (current?.moved) {
        suppressClick.current = true;
        setPreview(null);
      }
      return current;
    };
    const pointerMove = (event: globalThis.PointerEvent) => {
      const current = drag.current;
      if (current && event.pointerId === current.pointerId) {
        cancelDismissal();
        if ((event.buttons & 1) === 0) {
          clearDrag();
          return;
        }
        const { clientX: x, clientY: y } = event;
        if (!current.moved && Math.hypot(x - current.origin.x, y - current.origin.y) < 5) return;
        current.moved = true;
        setScriptSubmenuOpen(false);
        setPreview({ x, y, icon: current.icon });
        return;
      }
      if (pinned || !transient || event.pointerType !== "mouse") return;
      if (isInside(event.target) || drawer.current?.querySelector(":focus-visible")) cancelDismissal();
      else if (timer == null) timer = window.setTimeout(() => {
        timer = undefined;
        if (!drag.current && !drawer.current?.querySelector(":focus-visible")) {
          setScriptSubmenuOpen(false);
          dismiss();
        }
      }, 150);
    };
    const endDrag = (event: globalThis.PointerEvent) => {
      if (event.pointerId !== drag.current?.pointerId) return;
      const current = clearDrag();
      if (current?.moved && event.type === "pointerup") {
        chooseDroppedNode(current.kind, { x: event.clientX, y: event.clientY });
      }
    };
    if (!pinned) document.addEventListener("pointerdown", pointerDown, true);
    document.addEventListener("pointermove", pointerMove, { passive: true });
    document.addEventListener("pointerup", endDrag, true);
    document.addEventListener("pointercancel", endDrag, true);
    window.addEventListener("blur", clearDrag);
    return () => {
      cancelDismissal();
      document.removeEventListener("pointerdown", pointerDown, true);
      document.removeEventListener("pointermove", pointerMove);
      document.removeEventListener("pointerup", endDrag, true);
      document.removeEventListener("pointercancel", endDrag, true);
      window.removeEventListener("blur", clearDrag);
    };
  }, [pinned, scriptSubmenuLayer.ref, transient, trigger]);

  const startDrag = (event: PointerEvent<HTMLButtonElement>, kind: CanvasQuickAddKind, icon: LibTVMediaIconName) => {
    if (!event.isPrimary || event.button !== 0) return;
    suppressClick.current = false;
    if (event.pointerType === "touch") return;
    const { pointerId, clientX, clientY } = event;
    drag.current = { pointerId, kind, icon, origin: { x: clientX, y: clientY }, moved: false };
  };

  const pinLabel = pinned ? "取消固定侧栏" : "固定侧栏";
  return (
    <section id={CANVAS_ADD_NODE_DRAWER_ID} ref={drawer} className="canvas-add-node-drawer" aria-label="添加节点"
      data-pinned={pinned || undefined}>
      <header className="canvas-rail-drawer__heading">
        <h2>添加节点</h2>
        <button type="button" aria-label={pinLabel} aria-pressed={pinned} data-tooltip={pinLabel} onClick={onPin}>
          <LibTVMediaIcon name={pinned ? "icon-sidebar-left" : "icon-sidebar-left-unpinned"} size={14} />
        </button>
      </header>
      <div className="canvas-add-node-drawer__list">
        {CANVAS_ADD_NODE_CHOICES.map(({ kind, label, icon }) => {
          if (kind === "screenplay") {
            return (
              <button
                ref={scriptTriggerRef}
                type="button"
                key={kind}
                data-add-node-kind={kind}
                className={`canvas-add-node-drawer__row${scriptSubmenuOpen ? " is-submenu-open" : ""}`}
                aria-haspopup="menu"
                aria-expanded={scriptSubmenuOpen}
                onPointerEnter={(event) => {
                  if (event.pointerType !== "mouse") return;
                  cancelScriptSubmenuClose();
                  setScriptSubmenuOpen(true);
                }}
                onPointerLeave={(event) => {
                  if (event.pointerType !== "mouse") return;
                  scheduleScriptSubmenuClose();
                }}
                onKeyDown={(event) => {
                  if (event.key === "ArrowRight") {
                    event.preventDefault();
                    cancelScriptSubmenuClose();
                    setScriptSubmenuOpen(true);
                    requestAnimationFrame(() =>
                      scriptSubmenuLayer.ref.current?.querySelector<HTMLButtonElement>("button")?.focus(),
                    );
                  }
                }}
                onClick={() => {
                  cancelScriptSubmenuClose();
                  setScriptSubmenuOpen((current) => !current);
                }}
              >
                <span className="canvas-add-node-drawer__icon">
                  <LibTVMediaIcon name={icon} size={18} />
                </span>
                <span className="canvas-add-node-drawer__label">{label}</span>
                <LibTVMediaIcon name="feature-chevron" size={18} className="canvas-add-node-drawer__chevron" />
              </button>
            );
          }
          return (
            <button
              type="button"
              key={kind}
              data-add-node-kind={kind}
              className="canvas-add-node-drawer__row"
              onPointerEnter={(event) => {
                if (event.pointerType === "mouse" && scriptSubmenuOpen) {
                  scheduleScriptSubmenuClose();
                }
              }}
              onPointerDown={(event) => startDrag(event, kind, icon)}
              onClick={(event) => {
                if (event.detail !== 0 && suppressClick.current) return;
                onChoose(kind);
              }}
            >
              <span className="canvas-add-node-drawer__icon">
                <LibTVMediaIcon name={icon} size={18} />
              </span>
              <span className="canvas-add-node-drawer__label">{kind === "video_clip" ? "剪辑器" : label}</span>
            </button>
          );
        })}
      </div>
      {scriptSubmenuOpen
        ? createPortal(
            <div
              ref={scriptSubmenuLayer.ref}
              role="menu"
              aria-label="脚本类型"
              className="canvas-add-node-submenu"
              onPointerEnter={(event) => {
                if (event.pointerType === "mouse") cancelScriptSubmenuClose();
              }}
              onPointerLeave={(event) => {
                if (event.pointerType === "mouse") scheduleScriptSubmenuClose();
              }}
              onKeyDown={(event) => {
                if (event.key === "ArrowLeft") {
                  event.preventDefault();
                  setScriptSubmenuOpen(false);
                  scriptTriggerRef.current?.focus({ preventScroll: true });
                }
              }}
            >
              {SCRIPT_SUBMENU_CHOICES.map((option) => (
                <button
                  key={option.kind}
                  type="button"
                  role="menuitem"
                  className="canvas-add-node-submenu__item"
                  onPointerDown={(event) => startDrag(event, option.kind, option.icon)}
                  onClick={(event) => {
                    if (event.detail !== 0 && suppressClick.current) return;
                    setScriptSubmenuOpen(false);
                    onChoose(option.kind);
                  }}
                >
                  <span>{option.label}</span>
                </button>
              ))}
            </div>,
            document.body,
          )
        : null}
      {preview ? createPortal(
        <span className="canvas-add-node-drawer__icon canvas-add-node-drag-preview" aria-hidden="true"
          style={{ left: preview.x, top: preview.y }}><LibTVMediaIcon name={preview.icon} size={18} /></span>,
        document.body,
      ) : null}
    </section>
  );
}
