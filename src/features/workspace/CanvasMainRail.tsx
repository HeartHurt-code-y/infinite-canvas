import { ArrowUp, Folder, FolderPlus, X } from "lucide-react";
import { useEffect, useId, useLayoutEffect, useRef, useState, type CSSProperties } from "react";
import { createPortal } from "react-dom";
import { useModalFocusTrap } from "../../components/useModalFocusTrap";
import type { ConnectedLocalFolder } from "../../lib/localFolders";
import { CANVAS_ADD_NODE_DRAWER_ID } from "./CanvasAddNodeDrawer";
import { CANVAS_ALL_FEATURES_ID } from "./CanvasAllFeaturesDialog";
import { CanvasMainIcon } from "./CanvasMainIcons";
import {
  playSidebarIconMotion,
  SIDEBAR_HOVER_PROTECTED_ATTR,
  stopSidebarIconMotion,
  type SidebarMotionKind,
} from "./canvasRailHover";
import { LibTVMediaIcon } from "./LibTVMediaIcon";
import type { CanvasQuickAddKind } from "./canvasQuickAddCatalog";
import { CREATION_SQUARE_ID } from "./CanvasCreationSquare";
import { preloadProviderSettingsDialog } from "./deferredDialogLoaders";

const RAIL_GROUPS = [
  {
    label: "资源",
    items: [
      { icon: "outline", label: "节点列表", motion: "layers" as SidebarMotionKind },
      { icon: "square", label: "素材广场", motion: "shapes" as SidebarMotionKind },
      { icon: "assets", label: "资产库", motion: "folder" as SidebarMotionKind },
    ],
  },
  {
    label: "全局功能",
    items: [
      { icon: "nodes", label: "添加节点", motion: "nodes" as SidebarMotionKind },
      { icon: "toolbox", label: "全部功能", motion: "toolbox" as SidebarMotionKind },
      { icon: "studio3d", label: "3D-BOX", motion: "orbit" as SidebarMotionKind },
      { icon: "clip", label: "剪辑器", motion: "clapperboard" as SidebarMotionKind },
    ],
  },
  {
    label: "快捷工具",
    items: [
      { icon: "settings", label: "设置", motion: undefined },
      { icon: "keyboard", label: "快捷键", motion: undefined },
      { icon: "help", label: "教程", motion: undefined },
    ],
  },
] as const;

export type CanvasMainTool = (typeof RAIL_GROUPS)[number]["items"][number]["icon"];
export type CanvasMainHoverTool = "outline" | "square" | "assets" | "nodes" | "toolbox";

const THREE_D_BOX_INTRO_VIDEO = "/three-box/three-d-box-intro.mp4";
const THREE_D_BOX_INTRO_LEAVE_MS = 180;

function ThreeDBoxIntroPopover({
  anchor,
  onEnter,
  onLeave,
}: {
  readonly anchor: HTMLElement;
  readonly onEnter: () => void;
  readonly onLeave: () => void;
}) {
  const cardRef = useRef<HTMLDivElement>(null);
  const [layout, setLayout] = useState<{ left: number; top: number; arrowTop: number } | null>(null);

  useLayoutEffect(() => {
    const update = () => {
      const rect = anchor.getBoundingClientRect();
      const cardHeight = cardRef.current?.offsetHeight || 248;
      const margin = 8;
      const centerY = rect.top + rect.height / 2;
      const maxTop = Math.max(margin, window.innerHeight - cardHeight - margin);
      const top = Math.min(Math.max(margin, centerY - cardHeight / 2), maxTop);
      const arrowTop = Math.min(Math.max(18, centerY - top), Math.max(18, cardHeight - 18));
      setLayout({ left: rect.right + 8, top, arrowTop });
    };
    update();
    window.addEventListener("resize", update);
    window.addEventListener("scroll", update, true);
    return () => {
      window.removeEventListener("resize", update);
      window.removeEventListener("scroll", update, true);
    };
  }, [anchor]);

  return createPortal(
    <div
      ref={cardRef}
      className="canvas-three-box-intro"
      role="tooltip"
      style={
        layout
          ? ({
              left: `${layout.left}px`,
              top: `${layout.top}px`,
              "--intro-arrow-top": `${layout.arrowTop}px`,
            } as CSSProperties)
          : { left: "-9999px", top: "-9999px" }
      }
      onMouseEnter={onEnter}
      onMouseLeave={onLeave}
    >
      <span className="canvas-three-box-intro__arrow" aria-hidden="true" />
      <div className="canvas-three-box-intro__inner">
        <video
          className="canvas-three-box-intro__video"
          src={THREE_D_BOX_INTRO_VIDEO}
          draggable={false}
          autoPlay
          muted
          loop
          playsInline
          preload="metadata"
          aria-label="3D-BOX 功能介绍"
        />
        <div className="canvas-three-box-intro__body">
          <h2 className="canvas-three-box-intro__title">用 3D-BOX 精准掌控构图与运镜</h2>
          <p className="canvas-three-box-intro__desc">
            手动或借助 AI 搭建 3D 白模场景，自由调整人物站位与镜头视角，导出截图或白模视频作为生成参考。
          </p>
        </div>
      </div>
    </div>,
    document.body,
  );
}

export function CanvasMainRail({
  pressed,
  pinned = false,
  disabled,
  clipDisabled = false,
  hasUnseenAssets = false,
  onChoose,
  onHover,
  onHoverPointerMove,
  onHoverLeave,
  isHoverProtected,
}: {
  readonly pressed: Partial<Record<CanvasMainTool, boolean>>;
  readonly pinned?: boolean;
  readonly disabled: boolean;
  readonly clipDisabled?: boolean;
  readonly hasUnseenAssets?: boolean;
  readonly onChoose: (tool: CanvasMainTool, trigger: HTMLButtonElement, pointer: boolean) => void;
  readonly onHover: (tool: CanvasMainHoverTool, trigger: HTMLButtonElement) => void;
  readonly onHoverPointerMove?: (clientX: number, clientY: number) => void;
  readonly onHoverLeave?: (clientX: number, clientY: number, relatedTarget: EventTarget | null) => void;
  readonly isHoverProtected?: (tool: CanvasMainHoverTool, clientX: number, clientY: number) => boolean;
}) {
  const [studio3dAnchor, setStudio3dAnchor] = useState<HTMLButtonElement | null>(null);
  const studio3dTimerRef = useRef<number | null>(null);

  const anyDrawerOpen = Boolean(
    pressed.outline || pressed.assets || pressed.square || pressed.nodes || pressed.toolbox,
  );

  const clearStudio3dTimer = () => {
    if (studio3dTimerRef.current !== null) {
      window.clearTimeout(studio3dTimerRef.current);
      studio3dTimerRef.current = null;
    }
  };

  const openStudio3dIntro = (target: HTMLButtonElement, delayMs = 0) => {
    clearStudio3dTimer();
    if (disabled) return;
    if (delayMs > 0) {
      studio3dTimerRef.current = window.setTimeout(() => {
        studio3dTimerRef.current = null;
        setStudio3dAnchor(target);
      }, delayMs);
    } else {
      setStudio3dAnchor(target);
    }
  };

  const closeStudio3dIntro = (delayMs = 0) => {
    clearStudio3dTimer();
    if (delayMs > 0) {
      studio3dTimerRef.current = window.setTimeout(() => {
        studio3dTimerRef.current = null;
        setStudio3dAnchor(null);
      }, delayMs);
    } else {
      setStudio3dAnchor(null);
    }
  };

  useEffect(() => {
    if (disabled) closeStudio3dIntro(0);
  }, [disabled]);

  useEffect(() => {
    if (!studio3dAnchor) return;
    const onBlur = () => closeStudio3dIntro(0);
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === "Escape") closeStudio3dIntro(0);
    };
    window.addEventListener("blur", onBlur);
    window.addEventListener("keydown", onKeyDown);
    return () => {
      window.removeEventListener("blur", onBlur);
      window.removeEventListener("keydown", onKeyDown);
    };
  }, [studio3dAnchor]);

  useEffect(() => () => clearStudio3dTimer(), []);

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
            {items.map(({ icon, label: name, motion }) => {
              const hoverOpens =
                icon === "outline" ||
                icon === "square" ||
                icon === "assets" ||
                icon === "nodes" ||
                icon === "toolbox";
              const hoverHighlight = icon === "studio3d" || icon === "clip";
              const itemDisabled =
                (disabled && icon !== "outline" && icon !== "assets" && icon !== "settings") ||
                (icon === "clip" && clipDisabled);
              const showBadgeDot = icon === "assets" && hasUnseenAssets;
              return (
                <button
                  key={icon}
                  type="button"
                  aria-label={name}
                  aria-pressed={pressed[icon] === true}
                  disabled={itemDisabled}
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
                    icon === "nodes" ||
                    icon === "toolbox" ||
                    icon === "settings" ||
                    icon === "square" ||
                    icon === "assets" ||
                    icon === "outline"
                      ? pressed[icon] === true
                      : undefined
                  }
                  className="canvas-main-rail__button"
                  data-canvas-tool={icon}
                  data-icon={motion}
                  data-hover-opens={hoverOpens ? "" : undefined}
                  data-hover-highlight={hoverHighlight ? "" : undefined}
                  data-sidebar-hover-entry={hoverOpens ? icon : undefined}
                  data-tooltip={index === 2 ? name : undefined}
                  onPointerEnter={(event) => {
                    if (icon === "settings") {
                      preloadProviderSettingsDialog();
                      return;
                    }
                    if (event.pointerType !== "mouse" || itemDisabled) return;
                    const target = event.currentTarget;
                    if (hoverOpens) {
                      const isProtected =
                        !pinned && isHoverProtected?.(icon, event.clientX, event.clientY) === true;
                      target.toggleAttribute(SIDEBAR_HOVER_PROTECTED_ATTR, isProtected);
                      if (isProtected) {
                        stopSidebarIconMotion(target);
                      } else if (motion) {
                        playSidebarIconMotion(target);
                      }
                      if (!pinned) onHover(icon, target);
                    } else if (motion) {
                      playSidebarIconMotion(target);
                    }
                    if (icon === "studio3d") {
                      openStudio3dIntro(target, anyDrawerOpen ? 100 : 0);
                    }
                  }}
                  onPointerLeave={(event) => {
                    const target = event.currentTarget;
                    if (hoverOpens) {
                      target.removeAttribute(SIDEBAR_HOVER_PROTECTED_ATTR);
                    }
                    if (icon === "studio3d") {
                      closeStudio3dIntro(THREE_D_BOX_INTRO_LEAVE_MS);
                    }
                  }}
                  onFocus={(event) => {
                    if (icon === "settings") preloadProviderSettingsDialog();
                    if (icon === "studio3d" && event.currentTarget.matches(":focus-visible")) {
                      openStudio3dIntro(event.currentTarget, 0);
                    }
                  }}
                  onBlur={() => {
                    if (icon === "studio3d") closeStudio3dIntro(THREE_D_BOX_INTRO_LEAVE_MS);
                  }}
                  onClick={(event) => {
                    const target = event.currentTarget;
                    if (icon === "studio3d") closeStudio3dIntro(0);
                    if (hoverOpens && target.hasAttribute(SIDEBAR_HOVER_PROTECTED_ATTR)) {
                      target.removeAttribute(SIDEBAR_HOVER_PROTECTED_ATTR);
                      if (motion) playSidebarIconMotion(target);
                    }
                    onChoose(icon, target, event.detail > 0);
                  }}
                >
                  <span className="canvas-main-rail__icon">
                    <CanvasMainIcon name={icon} />
                    {showBadgeDot ? (
                      <span className="canvas-main-rail__dot" aria-label="有新资产" />
                    ) : null}
                  </span>
                  {index < 2 ? <span className="canvas-main-rail__label">{name}</span> : null}
                </button>
              );
            })}
          </div>
        ))}
      </nav>
      {studio3dAnchor ? (
        <ThreeDBoxIntroPopover
          anchor={studio3dAnchor}
          onEnter={clearStudio3dTimer}
          onLeave={() => closeStudio3dIntro(THREE_D_BOX_INTRO_LEAVE_MS)}
        />
      ) : null}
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
  working = false,
  onClick,
}: {
  readonly open: boolean;
  readonly compact?: boolean;
  readonly working?: boolean;
  readonly onClick: () => void;
}) {
  const [promptState, setPromptState] = useState<{ index: number; prev: number | null }>({
    index: 0,
    prev: null,
  });
  const [hovered, setHovered] = useState(false);
  const [clipOverlap, setClipOverlap] = useState(false);
  const [returning, setReturning] = useState(false);
  const wasOpenRef = useRef(open);
  const compactButtonRef = useRef<HTMLButtonElement>(null);

  useEffect(() => {
    if (wasOpenRef.current && !open) {
      setReturning(true);
      const timer = window.setTimeout(() => setReturning(false), 200);
      wasOpenRef.current = open;
      return () => window.clearTimeout(timer);
    }
    wasOpenRef.current = open;
  }, [open]);

  useEffect(() => {
    if (open || compact || hovered) return;
    if (window.matchMedia("(prefers-reduced-motion: reduce)").matches) return;
    const timer = window.setInterval(() => {
      if (document.hidden) return;
      setPromptState((current) => ({
        prev: current.index,
        index: (current.index + 1) % EMPTY_AGENT_PROMPTS.length,
      }));
    }, 3000);
    return () => window.clearInterval(timer);
  }, [compact, hovered, open]);

  // 对齐 LibTV useClipTimelineObstacles：迷你剪辑条与折叠态按钮重叠时自动收起冗余文字
  useLayoutEffect(() => {
    if (!compact || open) {
      setClipOverlap(false);
      return;
    }
    const btn = compactButtonRef.current;
    if (!btn) return;
    const checkOverlap = () => {
      const timeline = document.querySelector<HTMLElement>(
        "[data-mini-clip-timeline], .video-clip-timeline, .clip-timeline-dock",
      );
      if (!timeline || timeline.hasAttribute("data-mini-clip-waiting-layout")) {
        setClipOverlap(false);
        return;
      }
      const a = btn.getBoundingClientRect();
      const b = timeline.getBoundingClientRect();
      const intersects =
        b.width > 0 &&
        b.height > 0 &&
        a.left < b.right &&
        a.right > b.left &&
        a.top < b.bottom &&
        a.bottom > b.top;
      setClipOverlap(intersects);
    };
    const root = btn.closest<HTMLElement>("[data-canvas-root], .workspace-shell") ?? document.body;
    const ro = typeof ResizeObserver === "undefined" ? null : new ResizeObserver(checkOverlap);
    ro?.observe(btn);
    ro?.observe(root);
    window.addEventListener("resize", checkOverlap);
    checkOverlap();
    return () => {
      ro?.disconnect();
      window.removeEventListener("resize", checkOverlap);
    };
  }, [compact, open]);

  if (open) return null;
  if (compact) {
    return (
      <div className="canvas-agent-corner" data-clip-overlap={clipOverlap ? "true" : undefined}>
        <button
          ref={compactButtonRef}
          type="button"
          className={"canvas-agent-entry is-compact" + (working ? " is-working" : "")}
          data-action-id="canvas.v2.agent"
          data-guide-target="agent-entry"
          data-agent-returning={returning ? "" : undefined}
          aria-label="打开创作 Agent"
          aria-haspopup="dialog"
          onClick={onClick}
        >
          <span className="canvas-agent-entry__text">{working ? "创作 Agent 运行中…" : "创作 Agent"}</span>
        </button>
      </div>
    );
  }
  const activePrompt = EMPTY_AGENT_PROMPTS[promptState.index];
  const prevPrompt = promptState.prev !== null ? EMPTY_AGENT_PROMPTS[promptState.prev] : null;
  return (
    <button
      type="button"
      className={"canvas-agent-entry" + (working ? " is-working" : "")}
      data-empty-border-area=""
      data-action-id="canvas.v2.agent"
      data-guide-target="agent-entry"
      data-agent-returning={returning ? "" : undefined}
      aria-label="打开 Agent"
      aria-haspopup="dialog"
      title={activePrompt}
      onPointerEnter={() => setHovered(true)}
      onPointerLeave={() => setHovered(false)}
      onClick={onClick}
    >
      <span className="canvas-agent-entry__prompt-slot" aria-live="off">
        {prevPrompt !== null ? (
          <span key={`out-${promptState.prev}-${promptState.index}`} className="canvas-agent-entry__prompt-item is-exiting" aria-hidden="true">
            {prevPrompt}
          </span>
        ) : null}
        <span key={`in-${promptState.index}`} className="canvas-agent-entry__prompt-item is-entering">
          {activePrompt}
        </span>
      </span>
      <span className="canvas-agent-entry__arrow" data-agent-generate="true" aria-hidden="true">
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

function resizeArrivalWaveDots(
  canvas: HTMLCanvasElement,
  state: { dots: HTMLCanvasElement; width: number; height: number; dpr: number },
) {
  const width = canvas.clientWidth;
  const height = canvas.clientHeight;
  const dpr = Math.min(window.devicePixelRatio || 1, 2);
  canvas.width = Math.max(1, Math.round(width * dpr));
  canvas.height = Math.max(1, Math.round(height * dpr));
  state.width = width;
  state.height = height;
  state.dpr = dpr;
  state.dots.width = canvas.width;
  state.dots.height = canvas.height;
  const ctx = state.dots.getContext("2d");
  if (!ctx) return;
  ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
  ctx.clearRect(0, 0, width, height);
  ctx.fillStyle = getComputedStyle(canvas).color;
  ctx.beginPath();
  const cx = width / 2;
  const cy = height / 2;
  for (let y = cy % 24; y <= height; y += 24) {
    for (let x = cx % 24; x <= width; x += 24) {
      ctx.moveTo(x + 0.9, y);
      ctx.arc(x, y, 0.9, 0, Math.PI * 2);
    }
  }
  ctx.fill();
}

function drawArrivalRing(
  ctx: CanvasRenderingContext2D,
  state: { dots: HTMLCanvasElement; width: number; height: number },
  outerRadius: number,
  innerRadius: number,
  alpha: number,
) {
  if (!Number.isFinite(outerRadius) || outerRadius <= 0 || alpha <= 0.001) return;
  const cx = state.width / 2;
  const cy = state.height / 2;
  const inner = Number.isFinite(innerRadius) ? Math.max(0, innerRadius) : 0;
  ctx.save();
  ctx.beginPath();
  ctx.arc(cx, cy, outerRadius, 0, Math.PI * 2);
  if (inner > 0) ctx.arc(cx, cy, inner, 0, Math.PI * 2, true);
  ctx.clip("evenodd");
  ctx.globalAlpha = alpha;
  ctx.drawImage(state.dots, 0, 0, state.width, state.height);
  ctx.restore();
}

function CanvasArrivalWave() {
  const canvasRef = useRef<HTMLCanvasElement>(null);

  useEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas || window.matchMedia("(prefers-reduced-motion: reduce)").matches) return;
    const state = { dots: document.createElement("canvas"), width: 0, height: 0, dpr: 1 };
    let rafId = 0;
    let observer: ResizeObserver | null = null;
    rafId = requestAnimationFrame((start) => {
      resizeArrivalWaveDots(canvas, state);
      observer =
        typeof ResizeObserver === "undefined"
          ? null
          : new ResizeObserver(() => resizeArrivalWaveDots(canvas, state));
      observer?.observe(canvas);
      const step = (now: number) => {
        const progress = Math.min(1, Math.max(0, (now - start) / 980));
        const ctx = canvas.getContext("2d");
        if (ctx) {
          ctx.setTransform(state.dpr, 0, 0, state.dpr, 0, 0);
          ctx.clearRect(0, 0, state.width, state.height);
          const outer = 10 + progress * (0.92 * Math.hypot(state.width, state.height));
          const inner = Math.max(0, outer - (96 + 48 * progress));
          const fade = Math.pow(1 - progress, 1.35);
          drawArrivalRing(ctx, state, outer + 36, Math.max(0, inner - 36), 0.27 * fade);
          drawArrivalRing(ctx, state, outer, inner, 0.72 * fade);
        }
        if (progress < 1) {
          rafId = requestAnimationFrame(step);
        } else {
          canvas.getContext("2d")?.clearRect(0, 0, state.width, state.height);
        }
      };
      rafId = requestAnimationFrame(step);
    });
    return () => {
      cancelAnimationFrame(rafId);
      observer?.disconnect();
    };
  }, []);

  return <canvas ref={canvasRef} className="canvas-home__arrival-wave" aria-hidden="true" />;
}

export function CanvasEmptyHome({
  hasNodes,
  directorOpen,
  directorWorking = false,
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
  readonly directorWorking?: boolean;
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

  if (hasNodes) return <AgentButton compact open={directorOpen} working={directorWorking} onClick={onAgent} />;

  return (
    <>
      <CanvasArrivalWave />
      <div
        ref={containerRef}
        className="canvas-home"
        data-empty-canvas-guide-v2=""
        style={{ "--canvas-home-icon-paint": `url(#${iconPaintId})` } as CSSProperties}
      >
        <svg className="canvas-home__paint" width="0" height="0" aria-hidden="true" focusable="false">
          <defs>
            <linearGradient id={iconPaintId} x1="0" y1="0" x2="1" y2="1">
              <stop offset="0" stopColor="var(--empty-metal-light, #f5f5f5)" />
              <stop offset=".5" stopColor="var(--empty-metal-mid, #d6d6d6)" />
              <stop offset="1" stopColor="var(--empty-metal-dark, #969696)" />
            </linearGradient>
          </defs>
        </svg>
        <p className="canvas-home__hint">
          双击画布 <CanvasMainIcon name="pointer" size={18} /> 创建节点
        </p>
        <div className="canvas-home__cards">
          {EMPTY_ACTIONS.map(({ kind, label, icon }, index) => (
            <button
              key={kind}
              type="button"
              className="canvas-home__card"
              data-action-id={`canvas.v2.empty.${kind}`}
              data-empty-border-area=""
              style={{ "--empty-card-index": index } as CSSProperties}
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
          <AgentButton open={directorOpen} working={directorWorking} onClick={onAgent} />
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
    </>
  );
}
