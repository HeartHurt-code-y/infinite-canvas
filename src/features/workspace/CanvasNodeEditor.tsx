import { useCallback, useContext, useLayoutEffect, useRef, useState, type PointerEvent, type ReactNode } from "react";
import { createPortal } from "react-dom";
import { Icon } from "../../components/Icon";
import { LibTVMediaIcon } from "./LibTVMediaIcon";
import { CanvasReferencePickingContext } from "./canvasReferencePicking";
import { CanvasImageMarkingContext } from "./CanvasImageMarking";
import { videoNodeEditorPlacement } from "./videoNodeEditorPlacement";
import type { CanvasNodeRect } from "./workspaceModel";
import "./VideoGenerationNode.css";
import "./CanvasNodePresentation.css";

const INITIAL_EXPANDED_SIZE = { width: 800, height: 600 };
const RESIZE_EDGES = ["n", "s", "w", "e", "nw", "ne", "sw", "se"] as const;
type ResizeEdge = (typeof RESIZE_EDGES)[number];

interface EditorSelection {
  readonly anchorNode: Node;
  readonly anchorOffset: number;
  readonly focusNode: Node;
  readonly focusOffset: number;
}

function selectionOffset(node: Node, offset: number): number {
  return Math.min(offset, node.nodeValue?.length ?? node.childNodes.length);
}

/** 编辑区保留在视口独立层；只更新几何位置，平移和缩放不重建输入 DOM。 */
export function CanvasNodeEditorShell({
  nodeKey,
  kindLabel = "视频生成",
  name,
  anchor,
  open,
  onClose,
  children,
  leading,
  headingActions,
  panelWidth,
  compact = false,
  panelGap,
  screenGap = false,
}: {
  readonly nodeKey: string;
  readonly kindLabel?: string;
  readonly name: string;
  readonly anchor: CanvasNodeRect;
  readonly open: boolean;
  readonly onClose: () => void;
  readonly children: ReactNode;
  readonly leading?: ReactNode;
  readonly headingActions?: ReactNode;
  readonly panelWidth?: number;
  readonly compact?: boolean;
  readonly panelGap?: number;
  readonly screenGap?: boolean;
}) {
  const anchorRef = useRef<HTMLDivElement>(null);
  const elementRef = useRef<HTMLElement>(null);
  const lastControl = useRef<HTMLElement | null>(null);
  const lastSelection = useRef<EditorSelection | null>(null);
  const [expanded, setExpanded] = useState(false);
  const [portalHost, setPortalHost] = useState<HTMLDivElement | null>(null);
  const [expandedSize, setExpandedSize] = useState(INITIAL_EXPANDED_SIZE);
  const resize = useRef<{
    readonly pointer: number;
    readonly edge: ResizeEdge;
    readonly x: number;
    readonly y: number;
    readonly width: number;
    readonly height: number;
  } | null>(null);
  const mediaKind = kindLabel === "视频生成" ? "video" : kindLabel === "图片生成" ? "image" :
    kindLabel === "音频生成" ? "audio" : undefined;
  const reference = useContext(CanvasReferencePickingContext);
  const pickingReference = reference?.session?.targetKey === nodeKey;
  const marking = useContext(CanvasImageMarkingContext);
  const pickingElement = marking?.targetKey === nodeKey;
  const expandedOpen = open && expanded && !compact && !pickingReference && !pickingElement;
  const floating = expandedOpen && mediaKind !== undefined;
  useLayoutEffect(() => {
    if (!open || compact || pickingReference || pickingElement) setExpanded(false);
  }, [open, compact, pickingReference, pickingElement]);

  useLayoutEffect(() => {
    if (!mediaKind || !anchorRef.current) return;
    const host = document.createElement("div");
    host.className = "video-node-editor-host";
    anchorRef.current.appendChild(host);
    setPortalHost(host);
    return () => host.remove();
  }, [mediaKind]);

  const rememberFocus = useCallback((element: EventTarget | null = document.activeElement) => {
    if (!(element instanceof HTMLElement) || !elementRef.current?.contains(element)) return;
    if (
      !element.matches(
        "input:not([type='file']), select, textarea, [contenteditable='true'], button[data-video-settings-trigger]",
      )
    )
      return;
    lastControl.current = element;
    if (element.isContentEditable) {
      const selection = window.getSelection();
      if (
        selection?.anchorNode && selection.focusNode &&
        element.contains(selection.anchorNode) && element.contains(selection.focusNode)
      ) {
        lastSelection.current = {
          anchorNode: selection.anchorNode,
          anchorOffset: selection.anchorOffset,
          focusNode: selection.focusNode,
          focusOffset: selection.focusOffset,
        };
      }
    }
  }, []);
  const restoreFocus = useCallback(() => {
    const control = lastControl.current;
    if (!control?.isConnected || elementRef.current?.hidden) return;
    const panel = control.closest<HTMLElement>("[data-video-settings-panel]");
    if (panel?.hidden) {
      elementRef.current
        ?.querySelector<HTMLElement>(
          `[data-video-settings-trigger="${panel.dataset["videoSettingsPanel"]}"]`,
        )
        ?.click();
      requestAnimationFrame(() => control.focus({ preventScroll: true }));
      return;
    }
    if (control.closest("[hidden]")) return;
    const selection = lastSelection.current;
    control.focus({ preventScroll: true });
    if (
      control.isContentEditable && selection &&
      control.contains(selection.anchorNode) && control.contains(selection.focusNode)
    ) {
      window.getSelection()?.setBaseAndExtent(
        selection.anchorNode,
        selectionOffset(selection.anchorNode, selection.anchorOffset),
        selection.focusNode,
        selectionOffset(selection.focusNode, selection.focusOffset),
      );
    }
  }, []);

  useLayoutEffect(() => {
    if (!floating) resize.current = null;
    const parent = floating ? document.body : anchorRef.current;
    if (!portalHost || !parent || portalHost.parentElement === parent) return;
    // 只移动 portal 的宿主。编辑器、@ 引用、撤销历史与参数控件保留同一棵树。
    const focused = document.activeElement instanceof HTMLElement &&
      elementRef.current?.contains(document.activeElement) ? document.activeElement : null;
    rememberFocus();
    parent.appendChild(portalHost);
    const frame = requestAnimationFrame(() => {
      if (lastControl.current) {
        restoreFocus();
      } else {
        const prompt = floating ? elementRef.current?.querySelector<HTMLElement>("[contenteditable='true']") : null;
        (prompt ?? focused)?.focus({ preventScroll: true });
      }
    });
    return () => cancelAnimationFrame(frame);
  }, [floating, portalHost, rememberFocus, restoreFocus]);

  useLayoutEffect(() => {
    const editor = elementRef.current;
    const stage = anchorRef.current?.closest<HTMLElement>(".canvas-viewport");
    if (!open || !editor || !stage) return;
    const audioScroll = mediaKind === "audio" ? editor.querySelector<HTMLElement>(".video-node-editor__scroll") : null;
    if (expandedOpen) {
      editor.style.visibility = "";
      editor.style.left = "";
      editor.style.top = "";
      editor.style.width = "";
      editor.style.maxHeight = "";
      return;
    }
    const viewport = stage.querySelector<HTMLElement>(".react-flow__viewport");
    const nodes = stage.querySelector(".react-flow__nodes");
    const docks = [
      ...(stage.closest(".canvas-stage") ?? stage).querySelectorAll<HTMLElement>(
        ".canvas-creation-dock, .canvas-viewport-dock",
      ),
    ];
    let observedNode: Element | null = null;
    const nodeObserver =
      typeof MutationObserver === "undefined" ? null : new MutationObserver(() => place());
    const place = () => {
      const preview = document.getElementById(`node-preview-${nodeKey}`);
      const wrapper = preview?.closest(".react-flow__node") ?? null;
      if (wrapper !== observedNode) {
        nodeObserver?.disconnect();
        observedNode = wrapper;
        if (wrapper)
          nodeObserver?.observe(wrapper, { attributes: true, attributeFilter: ["style", "class"] });
      }
      editor.style.visibility = wrapper?.classList.contains("dragging") ? "hidden" : "";
      const bounds = stage.getBoundingClientRect();
      const transform = viewport?.style.transform ?? "";
      const scale = /scale\(([-\d.e]+)\)/u.exec(transform);
      const translate = /translate\(([-\d.e]+)px,\s*([-\d.e]+)px\)/u.exec(transform);
      const zoom = Number(scale?.[1] ?? 1) || 1;
      const stageWidth = stage.clientWidth || bounds.width || window.innerWidth;
      const rect = preview?.getBoundingClientRect();
      const node =
        rect && rect.width > 0
          ? {
              x: rect.left - bounds.left,
              y: rect.top - bounds.top,
              width: rect.width,
              height: rect.height,
            }
          : {
              x: anchor.x * zoom + Number(translate?.[1] ?? 0),
              y: anchor.y * zoom + Number(translate?.[2] ?? 0),
              width: anchor.width * zoom,
              height: anchor.height * zoom,
            };
      const rootFont = Number.parseFloat(getComputedStyle(document.documentElement).fontSize) || 16;
      const clearance = getComputedStyle(stage)
        .getPropertyValue("--size-studio-dock-clearance")
        .trim();
      let bottomClearance = clearance.endsWith("rem")
        ? Number.parseFloat(clearance) * rootFont
        : Number.parseFloat(clearance) || 88;
      // 短/窄窗口会把视口工具坞抬高或换行，固定底部距离不足以保留点击区域。
      // 按当前画布工具坞的真实上边界预留空间，编辑器与生成按钮一起向内避让。
      for (const dock of docks) {
        const dockBounds = dock.getBoundingClientRect();
        if (
          dockBounds.width > 0 &&
          dockBounds.height > 0 &&
          dockBounds.top < bounds.bottom &&
          dockBounds.bottom > bounds.top &&
          dockBounds.left < bounds.right &&
          dockBounds.right > bounds.left
        ) {
          bottomClearance = Math.max(bottomClearance, bounds.bottom - dockBounds.top);
        }
      }
      const leadingRegion = editor.querySelector<HTMLElement>(":scope > [data-reserve-editor-space]");
      // Keep the editor anchored when the leading region expands or collapses.
      const reservedHeight = leadingRegion
        ? Math.max(0, leadingRegion.scrollHeight - leadingRegion.offsetHeight)
        : 0;
      const box = videoNodeEditorPlacement(
        node,
        {
          width: stageWidth,
          height: stage.clientHeight || bounds.height || window.innerHeight,
        },
        Math.max(editor.offsetHeight + reservedHeight, audioScroll?.scrollHeight ?? 0),
        zoom,
        bottomClearance,
        panelWidth,
        screenGap && panelGap != null ? panelGap / zoom : panelGap,
        mediaKind === "audio",
      );
      editor.style.left = `${box.left + stage.scrollLeft}px`;
      editor.style.top = `${box.top + stage.scrollTop}px`;
      editor.style.width = `${box.width}px`;
      editor.style.maxHeight = `${box.maxHeight}px`;
    };
    place();
    let frame = 0;
    const schedule = () => {
      if (frame) return;
      frame = requestAnimationFrame(() => {
        frame = 0;
        place();
      });
    };
    const resize = typeof ResizeObserver === "undefined" ? null : new ResizeObserver(schedule);
    resize?.observe(stage);
    resize?.observe(editor);
    for (const dock of docks) resize?.observe(dock);
    const observer = typeof MutationObserver === "undefined" ? null : new MutationObserver(place);
    if (viewport) observer?.observe(viewport, { attributes: true, attributeFilter: ["style"] });
    if (nodes) observer?.observe(nodes, { childList: true });
    window.addEventListener("resize", place);
    stage.addEventListener("scroll", schedule);
    return () => {
      resize?.disconnect();
      observer?.disconnect();
      nodeObserver?.disconnect();
      window.removeEventListener("resize", place);
      stage.removeEventListener("scroll", schedule);
      if (frame) cancelAnimationFrame(frame);
    };
  }, [anchor.x, anchor.y, anchor.width, anchor.height, nodeKey, open, expandedOpen, portalHost, panelWidth, panelGap, screenGap, mediaKind]);

  useLayoutEffect(() => {
    if (!open) return;
    const explicitOpen =
      document.activeElement instanceof HTMLElement &&
      document.activeElement.dataset["openNodeEditor"] === nodeKey;
    if (lastControl.current) restoreFocus();
    else if (explicitOpen)
      elementRef.current
        ?.querySelector<HTMLElement>("[role='textbox'], textarea")
        ?.focus({ preventScroll: true });
    const capture = () => rememberFocus();
    document.addEventListener("pointerdown", capture, true);
    document.addEventListener("selectionchange", capture);
    return () => {
      document.removeEventListener("pointerdown", capture, true);
      document.removeEventListener("selectionchange", capture);
    };
  }, [nodeKey, open, portalHost, rememberFocus, restoreFocus]);

  const toggleExpanded = () => {
    if (pickingReference) reference.setSession(null);
    if (pickingElement) marking.stop();
    rememberFocus();
    setExpanded(!expandedOpen);
    if (!mediaKind) requestAnimationFrame(restoreFocus);
  };

  const startResize = (edge: ResizeEdge, event: PointerEvent<HTMLDivElement>) => {
    if (event.button !== 0 || resize.current) return;
    const rect = event.currentTarget.parentElement?.getBoundingClientRect();
    if (!rect) return;
    event.preventDefault();
    event.stopPropagation();
    event.currentTarget.setPointerCapture(event.pointerId);
    resize.current = {
      pointer: event.pointerId, edge, x: event.clientX, y: event.clientY,
      width: rect.width, height: rect.height,
    };
  };

  const moveResize = (event: PointerEvent<HTMLDivElement>) => {
    const start = resize.current;
    if (!start || start.pointer !== event.pointerId) return;
    const horizontal = start.edge.includes("e") ? 1 : start.edge.includes("w") ? -1 : 0;
    const vertical = start.edge.includes("s") ? 1 : start.edge.includes("n") ? -1 : 0;
    const width = Math.min(Math.floor(window.innerWidth * 0.9), Math.max(660,
      Math.round(start.width + horizontal * 2 * (event.clientX - start.x))));
    const height = Math.min(Math.floor(window.innerHeight * 0.9), Math.max(360,
      Math.round(start.height + vertical * 2 * (event.clientY - start.y))));
    setExpandedSize((size) => size.width === width && size.height === height ? size : { width, height });
  };

  const presentation = (
    <div className="video-node-editor-presentation" data-floating={floating ? "" : undefined}>
      {expandedOpen ? (
        <div
          className="video-node-editor__backdrop"
          aria-hidden="true"
          onPointerDown={(event) => event.stopPropagation()}
          onMouseDown={(event) => {
            event.preventDefault();
            event.stopPropagation();
            toggleExpanded();
          }}
        />
      ) : null}
      <div className="video-node-editor-window" style={floating ? expandedSize : undefined}>
      <aside
        ref={elementRef}
        id={`node-editor-${nodeKey}`}
        className={`video-node-editor canvas-node-editor${expandedOpen ? " is-expanded" : ""}${compact ? " is-compact" : ""}`}
        data-media-kind={mediaKind}
        hidden={!open}
        role={expandedOpen ? "dialog" : undefined}
        /*
         * 刻意**不**声明 `aria-modal`。
         *
         * 这个编辑区是**画布节点的一部分**，不是一个独立模态：展开时用户要的是
         * 「在这个节点里编辑」，而 `aria-modal="true"` 会让读屏屏蔽整个画布 ——
         * 正好屏蔽掉用户此刻仍然需要参照的其它节点。
         *
         * 它还带来一个连带后果：`aria-modal` 元素在画布子树内，焦点陷阱的
         * 「冻结背景」按 body 直接子节点做豁免（子树里含 aria-modal 就跳过），
         * 于是画布整体被免于冻结，背景始终可聚焦。
         */
        aria-label={`${kindLabel}编辑区：${name}`}
        data-video-node-key={kindLabel === "视频生成" ? nodeKey : undefined}
        data-node-key={nodeKey}
        onPointerDown={(event) => event.stopPropagation()}
        onMouseDown={(event) => event.stopPropagation()}
        onBlurCapture={(event) => rememberFocus(event.target)}
        onFocusCapture={(event) => rememberFocus(event.target)}
        onKeyDown={(event) => {
          // Portal 浮层的 React 事件仍会冒泡到这里；由浮层自己的 Escape 处理者关闭。
          if (event.target instanceof Node && !event.currentTarget.contains(event.target)) return;
          if (event.nativeEvent.isComposing || event.keyCode === 229) return;
          if (event.key === "Escape") {
            if (pickingReference || pickingElement) return;
            // Tiptap 会默认消费 Escape；引用候选和设置弹层通过 stopPropagation
            // 优先收起自身，冒泡到这里的 Escape 仍须关闭当前编辑层。
            event.preventDefault();
            event.stopPropagation();
            if (expandedOpen) toggleExpanded();
            else onClose();
            return;
          }
          if (event.defaultPrevented || event.key !== "Tab" || !expandedOpen) return;
          const controls = [
            ...(elementRef.current?.querySelectorAll<HTMLElement>(
              'button:not(:disabled), input:not(:disabled):not([type="file"]), select:not(:disabled), textarea:not(:disabled), [contenteditable="true"]',
            ) ?? []),
          ].filter(
            (element) => !element.closest("[hidden]") && element.getClientRects().length > 0,
          );
          const first = controls[0];
          const last = controls.at(-1);
          if (event.shiftKey && document.activeElement === first) {
            event.preventDefault();
            last?.focus();
          } else if (!event.shiftKey && document.activeElement === last) {
            event.preventDefault();
            first?.focus();
          }
        }}
      >
        {leading}
        <div className="video-node-editor__heading">
          <h2 className="sr-only">{name}</h2>
          {headingActions}
          <button
            type="button"
            aria-label={
              expandedOpen
                ? `收起放大${kindLabel === "视频生成" ? "视频" : kindLabel}编辑器`
                : mediaKind === "audio" ? "展开输入框" : "放大编辑提示词"
            }
            aria-expanded={expandedOpen}
            data-tooltip={expandedOpen ? "收起" : "展开编辑"}
            onMouseDown={(event) => {
              rememberFocus();
              event.preventDefault();
            }}
            onClick={toggleExpanded}
          >
            {mediaKind ? expandedOpen ? (
              <svg width="16" height="16" viewBox="0 0 16 16" fill="none" aria-hidden="true">
                <path d="M2 14 7 9M3 9h4v4M14 2 9 7M13 7H9V3" stroke="currentColor" strokeLinecap="round" strokeLinejoin="round" />
              </svg>
            ) : <LibTVMediaIcon name="expand" size={16} /> : <Icon name="corners-out" aria-hidden="true" size="sm" />}
          </button>
          {!mediaKind ? <button
            className="video-node-editor__close"
            type="button"
            aria-label={`收起${kindLabel === "视频生成" ? "视频" : kindLabel}编辑区`}
            onMouseDown={() => rememberFocus()}
            onClick={() => {
              setExpanded(false);
              onClose();
            }}
          >
            <Icon name="x" aria-hidden="true" size="sm" />
          </button> : null}
        </div>
        <div className="video-node-editor__scroll">{children}</div>
      </aside>
      {floating ? RESIZE_EDGES.map((edge) => (
        <div
          key={edge}
          className="video-node-editor__resize"
          data-edge={edge}
          aria-hidden="true"
          onPointerDown={(event) => startResize(edge, event)}
          onPointerMove={moveResize}
          onLostPointerCapture={(event) => {
            if (resize.current?.pointer === event.pointerId) resize.current = null;
          }}
        />
      )) : null}
      </div>
    </div>
  );
  return (
    <>
      <div ref={anchorRef} className="video-node-editor-anchor">
        {mediaKind ? null : presentation}
      </div>
      {portalHost ? createPortal(presentation, portalHost) : null}
    </>
  );
}
