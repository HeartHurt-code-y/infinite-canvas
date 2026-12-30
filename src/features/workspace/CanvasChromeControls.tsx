import { useEffect, useRef, useState, type ReactNode } from "react";
import { createPortal } from "react-dom";
import { CanvasSelect } from "../../components/CanvasSelect";
import { useEscapeHandler } from "../../components/escapeArbiter";
import { useDismissOnOutside, useFloatingLayerAnchor } from "../create/useFloatingLayerAnchor";
import { CanvasMainIcon } from "./CanvasMainIcons";
import { CanvasPointerTool, type CanvasToolMode } from "./CanvasPointerTool";
import { LibTVMediaIcon } from "./LibTVMediaIcon";
import "./CanvasChromeControls.css";

export function CanvasChromeControls({ toolMode, handActive, onChooseTool, onOpenStoryboard, onFormatLayout,
  onRevertLayout, edgesVisible, onToggleEdges, zoomControl }: {
  readonly toolMode: CanvasToolMode;
  readonly handActive: boolean;
  readonly onChooseTool: (mode: CanvasToolMode) => void;
  readonly onOpenStoryboard: () => void;
  readonly onFormatLayout: () => boolean | void;
  readonly onRevertLayout?: (() => void) | undefined;
  readonly edgesVisible: boolean;
  readonly onToggleEdges: () => void;
  readonly zoomControl: ReactNode;
}) {
  const tidyRef = useRef<HTMLButtonElement>(null);
  const [tidyConfirmOpen, setTidyConfirmOpen] = useState(false);
  const [vertical, setVertical] = useState(() =>
    typeof window !== "undefined" ? window.innerWidth < 760 : false,
  );

  useEffect(() => {
    const update = () => setVertical(window.innerWidth < 760);
    window.addEventListener("resize", update);
    return () => window.removeEventListener("resize", update);
  }, []);

  const tidyLayer = useFloatingLayerAnchor<HTMLDivElement>({
    open: tidyConfirmOpen,
    anchorRef: tidyRef,
    preferAbove: true,
    align: "center",
    minWidth: 184,
    maxWidth: 224,
    maxHeight: 120,
    gap: 8,
  });

  useDismissOnOutside(
    tidyConfirmOpen,
    tidyLayer.ref,
    tidyRef,
    () => setTidyConfirmOpen(false),
    tidyLayer.layerId,
  );
  useEscapeHandler(
    {
      canHandle: () => tidyConfirmOpen,
      handle: () => {
        setTidyConfirmOpen(false);
        tidyRef.current?.focus({ preventScroll: true });
      },
    },
    tidyConfirmOpen,
  );

  return (
    <div
      className="canvas-main-viewport"
      role="group"
      aria-label="画布视图选项"
      data-toolbar-orientation={vertical ? "vertical" : "horizontal"}
    >
      <CanvasPointerTool mode={toolMode} handActive={handActive} onChoose={onChooseTool} />
      <span className="canvas-main-viewport__divider" aria-hidden="true" />
      <CanvasSelect className="canvas-main-viewport__view" ariaLabel="切换视图" value="nodes" menuWidth={150}
        triggerValue={{ label: "", icon: <CanvasMainIcon name="view" size={14} /> }}
        chevronIcon={<></>}
        options={[
          { value: "nodes", label: "节点画布", icon: <CanvasMainIcon name="view" size={14} /> },
          { value: "storyboard", label: "故事板", icon: <LibTVMediaIcon name="storyboard" size={14} /> },
        ]}
        onChange={value => { if (value === "storyboard") onOpenStoryboard(); }} />
      <button
        ref={tidyRef}
        type="button"
        aria-label="整理画布"
        aria-expanded={tidyConfirmOpen}
        data-tooltip="整理画布 · Alt+Shift+F"
        onClick={() => {
          const applied = onFormatLayout();
          if (applied !== false && onRevertLayout) setTidyConfirmOpen(true);
        }}
      >
        <CanvasMainIcon name="tidy" size={14} />
      </button>
      <button type="button" aria-label={edgesVisible ? "隐藏节点连线" : "显示节点连线"} aria-pressed={!edgesVisible}
        data-tooltip={edgesVisible ? "隐藏节点连线" : "显示节点连线"} onClick={onToggleEdges}>
        <CanvasMainIcon name="edges" size={14} />
      </button>
      <span className="canvas-main-viewport__divider" aria-hidden="true" />
      {zoomControl}
      {tidyConfirmOpen
        ? createPortal(
            <div ref={tidyLayer.ref} role="dialog" aria-label="整理画布确认" className="canvas-tidy-confirm">
              <p>是否保留整理结果？</p>
              <div className="canvas-tidy-confirm__actions">
                <button
                  type="button"
                  className="canvas-tidy-confirm__revert"
                  onClick={() => {
                    onRevertLayout?.();
                    setTidyConfirmOpen(false);
                  }}
                >
                  还原
                </button>
                <button
                  type="button"
                  className="canvas-tidy-confirm__keep"
                  onClick={() => setTidyConfirmOpen(false)}
                >
                  保留
                </button>
              </div>
            </div>,
            document.body,
          )
        : null}
    </div>
  );
}
