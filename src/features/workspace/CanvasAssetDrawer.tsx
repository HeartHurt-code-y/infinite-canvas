import { useEffect, useLayoutEffect, useRef, useState, type PointerEvent, type ReactNode } from "react";
import { CanvasNodeList, type CanvasNodeListProps } from "./CanvasNodeList";
import { LibTVMediaIcon } from "./LibTVMediaIcon";
import "./CanvasAssetDrawer.css";

export type CanvasAssetDrawerTab = "canvas" | "assets";
export type CanvasAssetDrawerSubView = "library" | "local-folders";

const NODE_LIST_WIDTHS = [320, 420, 540] as const;
const NODE_LIST_WIDTH_KEY = "canvas-node-list-width";
const ASSET_PIN_KEY = "canvas-asset-library-pinned";
const ASSET_WIDTH_MIN = 240;
const ASSET_WIDTH_MAX = 480;
const NODE_LIST_ENTER_MS = 300;
const NODE_LIST_LEAVE_MS = 200;
// 来自 LibTV 1.1.15 实测的 Web Animations linear() 分段曲线（list-hover / list-leave）。
const NODE_LIST_ENTER_EASING = "linear(0 0%, 0.0359 3.4482758620689653%, 0.1208 6.896551724137931%, 0.2289 10.344827586206897%, 0.3438 13.793103448275863%, 0.4549 17.24137931034483%, 0.5566 20.689655172413794%, 0.6459 24.137931034482758%, 0.722 27.586206896551722%, 0.7854 31.034482758620687%, 0.8369 34.48275862068965%, 0.8782 37.93103448275862%, 0.9106 41.37931034482759%, 0.9356 44.827586206896555%, 0.9547 48.27586206896552%, 0.9689 51.72413793103449%, 0.9794 55.17241379310346%, 0.9869 58.62068965517243%, 0.9922 62.068965517241395%, 0.9959 65.51724137931036%, 0.9983 68.96551724137933%, 0.9999 72.4137931034483%, 1.0008 75.86206896551727%, 1.0013 79.31034482758623%, 1.0015 82.7586206896552%, 1.0015 86.20689655172416%, 1.0014 89.65517241379311%, 1.0013 93.10344827586208%, 1.0011 96.55172413793105%, 1 100%)";
const NODE_LIST_LEAVE_EASING = "linear(0 0%, 0.0763 5.2631578947368425%, 0.2349 10.526315789473685%, 0.409 15.789473684210527%, 0.5666 21.05263157894737%, 0.6955 26.315789473684212%, 0.7943 31.578947368421055%, 0.8662 36.8421052631579%, 0.9164 42.10526315789474%, 0.9502 47.36842105263158%, 0.972 52.631578947368425%, 0.9855 57.89473684210527%, 0.9936 63.15789473684211%, 0.998 68.42105263157895%, 1.0003 73.68421052631578%, 1.0013 78.94736842105263%, 1.0015 84.21052631578948%, 1.0014 89.47368421052632%, 1.0012 94.73684210526315%, 1 100%)";

function readDrawerPreference(key: string): string | null {
  try { return localStorage.getItem(key); } catch { return null; }
}

function writeDrawerPreference(key: string, value: string) {
  try { localStorage.setItem(key, value); } catch { /* The open drawer still works without storage. */ }
}

export function CanvasAssetDrawer({
  tab, children, localFoldersContent, assetsSubView = "library", onAssetsSubViewChange,
  onPinnedWidthChange, onTransientClose, ...listProps
}: Omit<CanvasNodeListProps, "active" | "pinButton"> & {
  readonly tab: CanvasAssetDrawerTab | null;
  readonly children: ReactNode;
  readonly localFoldersContent?: ReactNode;
  readonly assetsSubView?: CanvasAssetDrawerSubView;
  readonly onAssetsSubViewChange?: ((view: CanvasAssetDrawerSubView) => void) | undefined;
  readonly onPinnedWidthChange: (width: number | null) => void;
  readonly onTransientClose: (() => void) | undefined;
}) {
  const [nodeWidth, setNodeWidth] = useState<number>(() => {
    const saved = Number(readDrawerPreference(NODE_LIST_WIDTH_KEY));
    return NODE_LIST_WIDTHS.find(width => width === saved) ?? NODE_LIST_WIDTHS[0];
  });
  const [viewportWidth, setViewportWidth] = useState(() => document.documentElement.clientWidth);
  const [assetWidth, setAssetWidth] = useState(320);
  const [nodePinned, setNodePinned] = useState(false);
  const [assetPinned, setAssetPinned] = useState(() => readDrawerPreference(ASSET_PIN_KEY) === "true");
  const panelRef = useRef<HTMLElement>(null);
  const drag = useRef<{ x: number; width: number; current: number } | null>(null);
  const isNodeList = tab === "canvas";
  const pinned = isNodeList ? nodePinned : assetPinned;
  const availableWidths = NODE_LIST_WIDTHS.filter(width => width <= viewportWidth - 68);
  const width = isNodeList
    ? (availableWidths.find(candidate => candidate >= nodeWidth) ?? availableWidths.at(-1) ?? NODE_LIST_WIDTHS[0])
    : assetWidth;

  useEffect(() => {
    const measure = () => setViewportWidth(document.documentElement.clientWidth);
    window.addEventListener("resize", measure);
    return () => window.removeEventListener("resize", measure);
  }, []);

  useLayoutEffect(() => {
    if (tab === "assets") setAssetPinned(readDrawerPreference(ASSET_PIN_KEY) === "true");
  }, [tab]);

  useLayoutEffect(() => {
    const space = Math.max(0, viewportWidth - (isNodeList ? 68 : 64));
    onPinnedWidthChange(tab != null && pinned ? Math.min(width, space) : null);
  }, [tab, isNodeList, pinned, width, viewportWidth, onPinnedWidthChange]);

  useEffect(() => {
    if (tab == null || pinned || !onTransientClose) return;
    let dismissal: number | undefined;
    let exitAnimation: Animation | null = null;
    const triggerAttr = isNodeList ? '[data-canvas-tool="outline"]' : '[data-canvas-tool="assets"]';
    const cancelExit = () => {
      exitAnimation?.cancel();
      exitAnimation = null;
    };
    const clear = () => {
      window.clearTimeout(dismissal);
      dismissal = undefined;
    };
    const move = (event: globalThis.PointerEvent) => {
      if (event.pointerType !== "mouse" || !(event.target instanceof Element)) return;
      if (
        event.target.closest(
          `.canvas-asset-drawer, ${triggerAttr}, .canvas-node-list-menu, .canvas-node-list-preview, .canvas-panel-menu, [role="dialog"], [role="menu"]`,
        )
      ) {
        clear();
        cancelExit();
      } else if (dismissal == null && exitAnimation == null) {
        dismissal = window.setTimeout(() => {
          dismissal = undefined;
          if (
            drag.current ||
            document.querySelector(".canvas-node-list-menu, .canvas-panel-menu") ||
            panelRef.current?.querySelector("input:focus")
          ) {
            return;
          }
          const element = panelRef.current;
          if (!element || window.matchMedia("(prefers-reduced-motion: reduce)").matches) {
            onTransientClose();
            return;
          }
          exitAnimation = element.animate(
            [
              { opacity: 1, transform: "translateX(0)" },
              { opacity: 0, transform: "translateX(-4px)" },
            ],
            { duration: NODE_LIST_LEAVE_MS, easing: NODE_LIST_LEAVE_EASING, fill: "forwards" },
          );
          exitAnimation.onfinish = () => {
            onTransientClose();
          };
        }, 150);
      }
    };
    document.addEventListener("pointermove", move, { passive: true });
    return () => {
      clear();
      cancelExit();
      document.removeEventListener("pointermove", move);
    };
  }, [isNodeList, pinned, tab, onTransientClose]);

  const shownTab = useRef<CanvasAssetDrawerTab | null>(null);
  useLayoutEffect(() => {
    const previous = shownTab.current;
    shownTab.current = tab;
    if (tab !== "canvas" || previous === "canvas") return;
    const element = panelRef.current;
    if (!element || window.matchMedia("(prefers-reduced-motion: reduce)").matches) return;
    element.animate([
      { opacity: 0, transform: "translateX(-4px)" },
      { opacity: 1, transform: "translateX(0)" },
    ], { duration: NODE_LIST_ENTER_MS, easing: NODE_LIST_ENTER_EASING });
  }, [tab]);

  const changeWidth = (next: number, save = false) => {
    if (isNodeList) {
      const nearest = availableWidths.reduce<number>((closest, option) =>
        Math.abs(option - next) < Math.abs(closest - next) ? option : closest, NODE_LIST_WIDTHS[0]);
      setNodeWidth(nearest);
      if (drag.current) drag.current.current = nearest;
      if (save) writeDrawerPreference(NODE_LIST_WIDTH_KEY, String(nearest));
    } else {
      setAssetWidth(Math.min(ASSET_WIDTH_MAX, Math.max(ASSET_WIDTH_MIN, next)));
    }
  };
  const startResize = (event: PointerEvent<HTMLDivElement>) => {
    if (event.button !== 0 || drag.current) return;
    event.preventDefault();
    drag.current = { x: event.clientX, width, current: width };
    event.currentTarget.setPointerCapture(event.pointerId);
  };
  const pinLabel = pinned ? "取消固定侧栏" : "固定侧栏";
  const pinButton = (
    <button type="button" className={isNodeList ? "canvas-node-list__tool" : undefined}
      aria-pressed={pinned} aria-label={pinLabel} data-tooltip={pinLabel} onClick={() => {
        if (isNodeList) setNodePinned(!nodePinned);
        else {
          setAssetPinned(!assetPinned);
          writeDrawerPreference(ASSET_PIN_KEY, String(!assetPinned));
        }
      }}>
      <LibTVMediaIcon name={pinned ? "icon-sidebar-left" : "icon-sidebar-left-unpinned"} size={14} />
    </button>
  );
  return (
    <aside id="canvas-asset-drawer" ref={panelRef} className="canvas-asset-drawer"
      aria-label={tab === "assets" ? "资产库" : "节点列表"} data-tab={tab ?? undefined}
      data-pinned={pinned || undefined} hidden={tab == null} style={{ width }}>
      {tab === "assets" ? (
        <header className="canvas-rail-drawer__heading">
          {localFoldersContent && onAssetsSubViewChange ? (
            <div className="canvas-asset-drawer__subtabs" role="tablist" aria-label="资产来源">
              <button
                type="button"
                role="tab"
                aria-selected={assetsSubView === "library"}
                className={assetsSubView === "library" ? "is-active" : undefined}
                onClick={() => onAssetsSubViewChange("library")}
              >
                资产库
              </button>
              <button
                type="button"
                role="tab"
                aria-selected={assetsSubView === "local-folders"}
                className={assetsSubView === "local-folders" ? "is-active" : undefined}
                onClick={() => onAssetsSubViewChange("local-folders")}
              >
                本地文件夹
              </button>
            </div>
          ) : (
            <h2>资产库</h2>
          )}
          {pinButton}
        </header>
      ) : null}
      <CanvasNodeList {...listProps} active={isNodeList} pinButton={pinButton} />
      <div className="canvas-asset-drawer__assets" hidden={tab !== "assets" || (Boolean(localFoldersContent) && assetsSubView === "local-folders")}>{children}</div>
      {localFoldersContent ? (
        <div className="canvas-asset-drawer__assets" hidden={tab !== "assets" || assetsSubView !== "local-folders"}>
          {localFoldersContent}
        </div>
      ) : null}
      <div className="canvas-asset-drawer__resize" role="separator" aria-label="调整侧栏宽度"
        aria-orientation="vertical" aria-valuemin={isNodeList ? NODE_LIST_WIDTHS[0] : ASSET_WIDTH_MIN}
        aria-valuemax={isNodeList ? NODE_LIST_WIDTHS.at(-1) : ASSET_WIDTH_MAX}
        aria-valuenow={width} tabIndex={0} onPointerDown={startResize}
        onPointerMove={event => {
          if (drag.current && event.currentTarget.hasPointerCapture(event.pointerId)) {
            changeWidth(drag.current.width + event.clientX - drag.current.x);
          }
        }}
        onLostPointerCapture={() => {
          if (drag.current && isNodeList) writeDrawerPreference(NODE_LIST_WIDTH_KEY, String(drag.current.current));
          drag.current = null;
        }}
        onKeyDown={event => {
          if (event.key !== "ArrowLeft" && event.key !== "ArrowRight") return;
          event.preventDefault();
          event.stopPropagation();
          const step = event.key === "ArrowLeft" ? -1 : 1;
          const index = availableWidths.findIndex(candidate => candidate === width) + step;
          changeWidth(isNodeList ? (availableWidths[index] ?? width) : width + step * 16, true);
        }} />
    </aside>
  );
}
