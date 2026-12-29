import { ArrowUp, Folder, FolderPlus, X } from "lucide-react";
import { useEffect, useId, useLayoutEffect, useRef, useState, type CSSProperties } from "react";
import { createPortal } from "react-dom";
import { useModalFocusTrap } from "../../components/useModalFocusTrap";
import type { ConnectedLocalFolder } from "../../lib/localFolders";
import { CANVAS_ADD_NODE_DRAWER_ID } from "./CanvasAddNodeDrawer";
import { CANVAS_ALL_FEATURES_ID } from "./CanvasAllFeaturesDialog";
import { CanvasMainIcon } from "./CanvasMainIcons";
import {
  playToolboxMotion,
  SIDEBAR_HOVER_PROTECTED_ATTR,
  stopToolboxMotion,
} from "./canvasRailHover";
import { LibTVMediaIcon } from "./LibTVMediaIcon";
import type { CanvasQuickAddKind } from "./canvasQuickAddCatalog";
import { CREATION_SQUARE_ID } from "./CanvasCreationSquare";
import { preloadProviderSettingsDialog } from "./deferredDialogLoaders";

const RAIL_GROUPS = [
  {
    label: "资源",
    items: [
      { icon: "outline", label: "节点列表" },
      { icon: "square", label: "素材广场" },
      { icon: "assets", label: "资产库" },
    ],
  },
  {
    label: "全局功能",
    items: [
      { icon: "nodes", label: "添加节点" },
      { icon: "toolbox", label: "全部功能" },
    ],
  },
  {
    label: "快捷工具",
    items: [
      { icon: "settings", label: "设置" },
      { icon: "keyboard", label: "快捷键" },
      { icon: "help", label: "教程" },
    ],
  },
] as const;

export type CanvasMainTool = (typeof RAIL_GROUPS)[number]["items"][number]["icon"];
export type CanvasMainHoverTool = "outline" | "nodes" | "toolbox";

export function CanvasMainRail({
  pressed,
  pinned = false,
  disabled,
  onChoose,
  onHover,
  onHoverPointerMove,
  onHoverLeave,
  isHoverProtected,
}: {
  readonly pressed: Partial<Record<CanvasMainTool, boolean>>;
  readonly pinned?: boolean;
  readonly disabled: boolean;
  readonly onChoose: (tool: CanvasMainTool, trigger: HTMLButtonElement, pointer: boolean) => void;
  readonly onHover: (tool: CanvasMainHoverTool, trigger: HTMLButtonElement) => void;
  readonly onHoverPointerMove?: (clientX: number, clientY: number) => void;
  readonly onHoverLeave?: (clientX: number, clientY: number, relatedTarget: EventTarget | null) => void;
  readonly isHoverProtected?: (tool: CanvasMainHoverTool, clientX: number, clientY: number) => boolean;
}) {
  return (
    <aside
      className="canvas-main-rail"
      data-sidebar-pinned={pinned}
      onPointerMove={
        onHoverPointerMove
          ? (event) => {
              if (event.pointerType === "mouse") onHoverPointerMove(event.clientX, event.clientY);
            }
          : undefined
      }
      onPointerLeave={
        onHoverLeave
          ? (event) => {
              if (event.pointerType === "mouse") {
                onHoverLeave(event.clientX, event.clientY, event.relatedTarget);
              }
            }
          : undefined
      }
    >
      <nav aria-label="画布功能菜单">
        {RAIL_GROUPS.map(({ label, items }, index) => (
          <div key={label} className="canvas-main-rail__group" role="group" aria-label={label}>
            {index < 2 ? <span className="canvas-main-rail__divider" aria-hidden="true" /> : null}
            {items.map(({ icon, label: name }) => {
              const hoverOpens = icon === "outline" || icon === "nodes" || icon === "toolbox";
              return (
                <button
                  key={icon}
                  type="button"
                  aria-label={name}
                  aria-pressed={pressed[icon] === true}
                  disabled={disabled && icon !== "outline" && icon !== "assets" && icon !== "settings"}
                  aria-controls={
                    icon === "outline" || icon === "assets"
                      ? "canvas-asset-drawer"
                      : icon === "square"
                        ? CREATION_SQUARE_ID
                        : icon === "nodes" && pressed.nodes
                          ? CANVAS_ADD_NODE_DRAWER_ID
                          : icon === "toolbox" && pressed.toolbox
                            ? CANVAS_ALL_FEATURES_ID
                            : icon === "settings"
                              ? "global-settings-dialog"
                              : undefined
                  }
                  aria-expanded={
                    icon === "nodes" || icon === "toolbox" || icon === "settings"
                      ? pressed[icon] === true
                      : undefined
                  }
                  className="canvas-main-rail__button"
                  data-canvas-tool={icon}
                  data-hover-opens={hoverOpens ? "" : undefined}
                  data-sidebar-hover-entry={hoverOpens ? icon : undefined}
                  data-tooltip={index === 2 ? name : undefined}
                  onPointerEnter={
                    hoverOpens
                      ? (event) => {
                          if (event.pointerType !== "mouse") return;
                          const target = event.currentTarget;
                          const isProtected =
                            !pinned && isHoverProtected?.(icon, event.clientX, event.clientY) === true;
                          target.toggleAttribute(SIDEBAR_HOVER_PROTECTED_ATTR, isProtected);
                          if (isProtected) {
                            if (icon === "toolbox") stopToolboxMotion(target);
                          } else {
                            if (icon === "toolbox") playToolboxMotion(target);
                          }
                          if (!pinned) onHover(icon, target);
                        }
                      : icon === "settings"
                        ? preloadProviderSettingsDialog
                        : undefined
                  }
                  onPointerLeave={
                    hoverOpens
                      ? (event) => {
                          const target = event.currentTarget;
                          target.removeAttribute(SIDEBAR_HOVER_PROTECTED_ATTR);
                          if (icon === "toolbox") stopToolboxMotion(target);
                        }
                      : undefined
                  }
                  onFocus={icon === "settings" ? preloadProviderSettingsDialog : undefined}
                  onClick={(event) => {
                    const target = event.currentTarget;
                    if (hoverOpens && target.hasAttribute(SIDEBAR_HOVER_PROTECTED_ATTR)) {
                      target.removeAttribute(SIDEBAR_HOVER_PROTECTED_ATTR);
                      if (icon === "toolbox") playToolboxMotion(target);
                    }
                    onChoose(icon, target, event.detail > 0);
                  }}
                >
                  <span className="canvas-main-rail__icon">
                    <CanvasMainIcon name={icon} />
                  </span>
                  {index < 2 ? <span className="canvas-main-rail__label">{name}</span> : null}
                </button>
              );
            })}
          </div>
        ))}
      </nav>
    </aside>
  );
}

const EMPTY_AGENT_PROMPTS = [
  "帮我做一个10秒的创意视频",
  "帮我做一个韦斯安德森风格创意短片",
  "生成一个3D卡通的青蛙形象",
  "生成一个剧本，风格是校园青春疼痛文学，1分钟以内",
] as const;

const EMPTY_ACTIONS = [
  { kind: "connect-folder", label: "连接本地文件夹", icon: "folderAdd" },
  { kind: "image", label: "生成图片", icon: "menu-q4-image" },
  { kind: "video", label: "生成视频", icon: "icon-video-gen" },
  { kind: "audio", label: "生成音频", icon: "menu-q4-audio" },
] as const;

function AgentButton({
  open,
  compact,
  onClick,
}: {
  readonly open: boolean;
  readonly compact?: boolean;
  readonly onClick: () => void;
}) {
  const [promptIndex, setPromptIndex] = useState(0);
  const [hovered, setHovered] = useState(false);

  useEffect(() => {
    if (open || compact || hovered) return;
    if (window.matchMedia("(prefers-reduced-motion: reduce)").matches) return;
    const timer = window.setInterval(() => {
      if (document.hidden) return;
      setPromptIndex((current) => (current + 1) % EMPTY_AGENT_PROMPTS.length);
    }, 3000);
    return () => window.clearInterval(timer);
  }, [compact, hovered, open]);

  if (open) return null;
  if (compact) {
    return (
      <button
        type="button"
        className="canvas-agent-entry is-compact"
        aria-label="打开创作Agent"
        aria-haspopup="dialog"
        onClick={onClick}
      >
        <span className="canvas-agent-entry__text">创作Agent</span>
      </button>
    );
  }
  return (
    <button
      type="button"
      className="canvas-agent-entry"
      data-empty-border-area=""
      aria-label="打开创作Agent"
      aria-haspopup="dialog"
      onPointerEnter={() => setHovered(true)}
      onPointerLeave={() => setHovered(false)}
      onClick={onClick}
    >
      <span className="canvas-agent-entry__prompt-slot" aria-live="off">
        <span key={promptIndex} className="canvas-agent-entry__prompt-item">
          {EMPTY_AGENT_PROMPTS[promptIndex]}
        </span>
      </span>
      <span className="canvas-agent-entry__arrow" aria-hidden="true">
        <ArrowUp size={18} strokeWidth={1.75} />
      </span>
    </button>
  );
}

function FolderPickerModal({
  folders,
  onPick,
  onAttachNew,
  onClose,
}: {
  readonly folders: readonly ConnectedLocalFolder[];
  readonly onPick: (folderId: string) => void;
  readonly onAttachNew: () => void;
  readonly onClose: () => void;
}) {
  const trap = useModalFocusTrap({ active: true, onEscape: onClose });
  return createPortal(
    <div
      className="canvas-export-settings__backdrop"
      onMouseDown={(event) => {
        if (event.target === event.currentTarget) onClose();
      }}
      onDoubleClick={(event) => event.stopPropagation()}
    >
      <div
        ref={trap.ref}
        {...trap.containerProps}
        role="dialog"
        aria-modal="true"
        aria-labelledby="canvas-folder-picker-title"
        className="canvas-folder-picker-modal"
      >
        <div className="canvas-folder-picker-modal__header">
          <h2 id="canvas-folder-picker-title">选择要打开的文件夹</h2>
          <button
            type="button"
            className="canvas-export-settings__close"
            aria-label="关闭"
            onClick={onClose}
          >
            <X size={16} aria-hidden="true" />
          </button>
        </div>
        <ul className="canvas-folder-picker-modal__list">
          {folders.map((folder) => (
            <li key={folder.id}>
              <button
                type="button"
                className="canvas-folder-picker-modal__item"
                title={folder.path}
                onClick={() => onPick(folder.id)}
              >
                <Folder size={16} aria-hidden="true" />
                <span>{folder.displayName}</span>
              </button>
            </li>
          ))}
        </ul>
        <div className="canvas-folder-picker-modal__footer">
          <button
            type="button"
            className="canvas-folder-picker-modal__add"
            onClick={onAttachNew}
          >
            <FolderPlus size={14} aria-hidden="true" />
            <span>连接新文件夹</span>
          </button>
        </div>
      </div>
    </div>,
    document.body,
  );
}

export function CanvasEmptyHome({
  hasNodes,
  directorOpen,
  onCreate,
  onAgent,
  onConnectLocalFolder,
  folderPickerFolders,
  onPickConnectedFolder,
  onAttachAnotherFolder,
  onCloseFolderPicker,
}: {
  readonly hasNodes: boolean;
  readonly directorOpen: boolean;
  readonly onCreate: (kind: CanvasQuickAddKind) => void;
  readonly onAgent: () => void;
  readonly onConnectLocalFolder: () => void;
  readonly folderPickerFolders: readonly ConnectedLocalFolder[] | null;
  readonly onPickConnectedFolder: (folderId: string) => void;
  readonly onAttachAnotherFolder: () => void;
  readonly onCloseFolderPicker: () => void;
}) {
  const iconPaintId = useId();
  const containerRef = useRef<HTMLDivElement>(null);
  const measureOffsetsRef = useRef<() => void>(() => undefined);

  useEffect(() => {
    const container = containerRef.current;
    if (!container || hasNodes) return;
    const reducedMotion = window.matchMedia("(prefers-reduced-motion: reduce)").matches;
    const state = {
      x: 0,
      y: 0,
      targetX: 0,
      targetY: 0,
      power: 0,
      targetPower: 0,
      primed: false,
    };
    let rafId = 0;
    let lastTime = 0;

    const measureOffsets = () => {
      const bounds = container.getBoundingClientRect();
      container.querySelectorAll<HTMLElement>("[data-empty-border-area]").forEach((el) => {
        const rect = el.getBoundingClientRect();
        el.style.setProperty("--empty-spot-ox", `${rect.left - bounds.left}px`);
        el.style.setProperty("--empty-spot-oy", `${rect.top - bounds.top}px`);
      });
    };
    measureOffsetsRef.current = measureOffsets;

    const tick = (now: number) => {
      rafId = 0;
      const dt = lastTime ? Math.min(0.05, (now - lastTime) / 1000) : 1 / 60;
      lastTime = now;
      const posFactor = reducedMotion ? 1 : 1 - Math.exp(-dt / 0.12);
      const powerTau = state.targetPower > state.power ? 0.05 : 0.147;
      const powerFactor = reducedMotion ? 1 : 1 - Math.exp(-dt / powerTau);
      state.x += (state.targetX - state.x) * posFactor;
      state.y += (state.targetY - state.y) * posFactor;
      state.power += (state.targetPower - state.power) * powerFactor;
      container.style.setProperty("--empty-spot-x", `${state.x.toFixed(2)}px`);
      container.style.setProperty("--empty-spot-y", `${state.y.toFixed(2)}px`);
      container.style.setProperty("--empty-spot-power", state.power.toFixed(4));
      if (
        Math.abs(state.targetX - state.x) < 0.1 &&
        Math.abs(state.targetY - state.y) < 0.1 &&
        Math.abs(state.targetPower - state.power) < 0.002
      ) {
        lastTime = 0;
      } else {
        rafId = requestAnimationFrame(tick);
      }
    };

    const schedule = () => {
      if (!rafId) rafId = requestAnimationFrame(tick);
    };

    const onPointerMove = (event: PointerEvent) => {
      if (!state.primed || state.power < 0.02) measureOffsets();
      const bounds = container.getBoundingClientRect();
      state.targetX = event.clientX - bounds.left;
      state.targetY = event.clientY - bounds.top;
      if (!state.primed || state.power < 0.02) {
        state.x = state.targetX;
        state.y = state.targetY;
        state.primed = true;
      }
      state.targetPower = 1;
      schedule();
    };

    const onPointerLeave = () => {
      state.targetPower = 0;
      schedule();
    };

    const resizeObserver = typeof ResizeObserver === "undefined" ? null : new ResizeObserver(measureOffsets);
    resizeObserver?.observe(container);
    container.addEventListener("pointermove", onPointerMove);
    container.addEventListener("pointerdown", onPointerMove);
    container.addEventListener("pointerleave", onPointerLeave);
    container.addEventListener("pointercancel", onPointerLeave);
    measureOffsets();

    return () => {
      cancelAnimationFrame(rafId);
      resizeObserver?.disconnect();
      container.removeEventListener("pointermove", onPointerMove);
      container.removeEventListener("pointerdown", onPointerMove);
      container.removeEventListener("pointerleave", onPointerLeave);
      container.removeEventListener("pointercancel", onPointerLeave);
      container.style.removeProperty("--empty-spot-power");
      measureOffsetsRef.current = () => undefined;
    };
  }, [hasNodes]);

  useLayoutEffect(() => {
    measureOffsetsRef.current();
  });

  if (hasNodes) return <AgentButton compact open={directorOpen} onClick={onAgent} />;

  return (
    <div
      ref={containerRef}
      className="canvas-home"
      style={{ "--canvas-home-icon-paint": `url(#${iconPaintId})` } as CSSProperties}
    >
      <svg className="canvas-home__paint" width="0" height="0" aria-hidden="true" focusable="false">
        <defs>
          <linearGradient id={iconPaintId} x1="15%" y1="10%" x2="85%" y2="90%">
            <stop offset="0" stopColor="#f5f5f5" />
            <stop offset=".5" stopColor="#d6d6d6" />
            <stop offset="1" stopColor="#969696" />
          </linearGradient>
        </defs>
      </svg>
      <p className="canvas-home__hint">
        双击画布 <CanvasMainIcon name="pointer" size={18} /> 创建节点
      </p>
      <div className="canvas-home__cards">
        {EMPTY_ACTIONS.map(({ kind, label, icon }) => (
          <button
            key={kind}
            type="button"
            className="canvas-home__card"
            data-empty-border-area=""
            onClick={kind === "connect-folder" ? onConnectLocalFolder : () => onCreate(kind)}
          >
            {kind === "connect-folder" ? (
              <CanvasMainIcon name="folderAdd" size={20} />
            ) : (
              <LibTVMediaIcon name={icon} size={20} />
            )}
            <span>{label}</span>
          </button>
        ))}
      </div>
      <div className="canvas-home__agent">
        <AgentButton open={directorOpen} onClick={onAgent} />
      </div>
      {folderPickerFolders && folderPickerFolders.length > 0 ? (
        <FolderPickerModal
          folders={folderPickerFolders}
          onPick={onPickConnectedFolder}
          onAttachNew={onAttachAnotherFolder}
          onClose={onCloseFolderPicker}
        />
      ) : null}
    </div>
  );
}
