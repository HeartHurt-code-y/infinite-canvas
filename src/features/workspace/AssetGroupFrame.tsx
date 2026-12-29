import { NodeResizer, useStoreApi } from "@xyflow/react";
import { useCallback, useId, useLayoutEffect, useRef, useState, type CSSProperties } from "react";
import { createPortal } from "react-dom";
import { BookmarkPlus, ChevronDown, Columns3, Download, Grid2X2, Play, Rows3, Square, Ungroup } from "lucide-react";
import { CanvasSelect } from "../../components/CanvasSelect";
import { useEscapeHandler } from "../../components/escapeArbiter";
import { FloatingLayerParentContext } from "../create/floatingLayerFamily";
import { useDismissOnOutside, useFloatingLayerAnchor } from "../create/useFloatingLayerAnchor";
import type { CanvasGroupMember } from "./assetGroups";
import type { CanvasGroup } from "../canvas/canvasGroups";
import type { CanvasNodeRect } from "./workspaceModel";

const GROUP_COLORS = [
  ["灰色", "#7A7A7A"], ["红色", "#E74C3C"], ["橙色", "#F28A2E"], ["黄色", "#F4B740"], ["绿色", "#2ECC71"],
  ["青色", "#08B6DD"], ["蓝色", "#3B82F6"], ["紫色", "#8B5CF6"], ["粉色", "#F63B97"], ["白色", "#E6E6E6"],
] as const;
const GROUP_LAYOUTS = [
  { value: "grid", label: "网格排列", icon: <Grid2X2 size={16} /> },
  { value: "horizontal", label: "横向排列", icon: <Columns3 size={16} /> },
  { value: "vertical", label: "纵向排列", icon: <Rows3 size={16} /> },
] as const;
type GroupLayout = typeof GROUP_LAYOUTS[number]["value"];

function CanvasGroupToolbar({ anchor, group, onColor, onLayout, onUngroup, onDownload, onSavePreset, downloading, onRun, progress, onStoryboard }: {
  readonly anchor: React.RefObject<HTMLDivElement | null>;
  readonly group: CanvasGroup;
  readonly onColor: (color: string | null) => void;
  readonly onLayout: (layout: GroupLayout) => void;
  readonly onUngroup: () => void;
  readonly onDownload?: (() => void) | undefined;
  readonly onSavePreset?: (() => void) | undefined;
  readonly downloading: boolean;
  readonly onRun: () => void;
  readonly progress?: string | undefined;
  readonly onStoryboard?: (() => void) | undefined;
}) {
  const [colors, setColors] = useState(false);
  const colorButton = useRef<HTMLButtonElement>(null);
  const colorsId = useId();
  const width = (group.purpose === "storyboard" ? 272 : 414) + (onDownload ? 42 : 0) + (onSavePreset ? 42 : 0) + (progress ? 44 : 0);
  const { ref: toolbar, layerId } = useFloatingLayerAnchor<HTMLDivElement>({
    open: true, anchorRef: anchor, minWidth: width, maxWidth: width, align: "center",
    preferAbove: true, followAnchor: true, fitContent: true, gap: 20,
  });
  const { ref: picker, layerId: pickerId } = useFloatingLayerAnchor<HTMLDivElement>({
    open: colors, anchorRef: colorButton, preferAbove: true, minWidth: 228, maxWidth: 228, fitContent: true, followAnchor: true,
  });
  const closeColors = useCallback(() => setColors(false), []);
  useDismissOnOutside(colors, picker, colorButton, closeColors, pickerId);
  useEscapeHandler({ canHandle: () => colors, handle: () => { closeColors(); colorButton.current?.focus(); } }, colors);
  return createPortal(
    <div ref={toolbar} className="canvas-asset-group-toolbar nodrag nopan" role="toolbar" aria-label="分组工具"
      onPointerDown={event => event.stopPropagation()} onMouseDown={event => event.stopPropagation()}
      onClick={event => event.stopPropagation()}>
      <FloatingLayerParentContext.Provider value={layerId}>
        <button ref={colorButton} type="button" aria-label="颜色" data-tooltip="颜色" aria-expanded={colors}
          aria-controls={colors ? colorsId : undefined} onClick={() => setColors(value => !value)}>
          <span className="canvas-asset-group-toolbar__swatch" style={{ background: group.color ?? "#7a7a7a" }} />
        </button>
        <CanvasSelect ariaLabel="布局" value="" options={GROUP_LAYOUTS} preferAbove menuWidth={150} onChange={value => {
          const next = GROUP_LAYOUTS.find(item => item.value === value);
          if (next) onLayout(next.value);
        }} triggerValue={{ label: "", icon: <Grid2X2 size={18} /> }} chevronIcon={<ChevronDown size={14} />} />
        <span className="canvas-asset-group-toolbar__divider" />
        <button type="button" onClick={onRun}>{progress ? <Square size={17} aria-hidden="true" /> : <Play size={17} aria-hidden="true" />}
          {progress ? `停止运行 (${progress})` : "运行分组"}
        </button>
        {group.purpose !== "storyboard" ? <button type="button" aria-disabled={!onStoryboard}
          data-tooltip={onStoryboard ? undefined : "组内仅包含图片节点时可转换"} onClick={onStoryboard}>
          <Grid2X2 size={18} aria-hidden="true" />转换为分镜组
        </button> : null}
        <button type="button" onClick={onUngroup}><Ungroup size={18} aria-hidden="true" />解组</button>
        {onSavePreset && <button type="button" aria-label="保存为节点组预设" data-tooltip="保存为节点组预设" onClick={onSavePreset}>
          <BookmarkPlus size={18} aria-hidden />
        </button>}
        {onDownload ? <><span className="canvas-asset-group-toolbar__divider" />
          <button type="button" aria-label="下载全部" data-tooltip="下载全部" disabled={downloading} onClick={onDownload}>
            <Download size={18} aria-hidden="true" />
          </button></> : null}
        {colors ? createPortal(
          <div ref={picker} id={colorsId} className="canvas-asset-group-colors nodrag nopan" role="group" aria-label="分组颜色"
            onPointerDown={event => event.stopPropagation()} onClick={event => event.stopPropagation()}>
            {GROUP_COLORS.map(([label, color]) => <button key={color} type="button" aria-label={label} aria-pressed={group.color === color}
              onClick={() => { onColor(group.color === color ? null : color); closeColors(); colorButton.current?.focus(); }}>
              <span className="canvas-asset-group-toolbar__swatch" style={{ background: color }} />
            </button>)}
          </div>, document.body,
        ) : null}
      </FloatingLayerParentContext.Provider>
    </div>, document.body,
  );
}

/**
 * 框选结束的回调早于选区订阅。在 React Flow 内部同步读当前选中的真实节点。
 */
export function CanvasMarqueeSelectionReader({
  selectableKeysRef,
  readSelectionRef,
}: {
  readonly selectableKeysRef: { readonly current: ReadonlySet<string> };
  readonly readSelectionRef: { current: () => readonly string[] };
}) {
  const store = useStoreApi();
  useLayoutEffect(() => {
    readSelectionRef.current = () => {
      const keys = selectableKeysRef.current;
      const selected: string[] = [];
      // 框选在松手前就把选中写进节点查找表；受控 nodes 要等下一帧才会跟上。
      for (const node of store.getState().nodeLookup.values()) {
        if (node.selected === true && keys.has(node.id)) selected.push(node.id);
      }
      return selected;
    };
    return () => {
      readSelectionRef.current = () => [];
    };
  }, [selectableKeysRef, readSelectionRef, store]);
  return null;
}

export function CanvasSelectionGroupControls({ onGroup, onStoryboard, canMakeStoryboard }: {
  readonly onGroup: () => void;
  readonly onStoryboard: () => void;
  readonly canMakeStoryboard: boolean;
}) {
  return <CanvasSelect ariaLabel="成组" value="" preferAbove menuWidth={170}
    options={[
      { value: "group", label: "成组", icon: <Ungroup size={18} /> },
      { value: "storyboard", label: "合并为分镜组", icon: <Grid2X2 size={18} />, disabled: !canMakeStoryboard,
        description: canMakeStoryboard ? undefined : "请选择 2 到 25 个未成组的图片节点" },
    ]}
    triggerValue={{ label: "成组", icon: <Ungroup size={18} /> }} chevronIcon={<ChevronDown size={14} />}
    onChange={value => { if (value === "group") onGroup(); else if (canMakeStoryboard) onStoryboard(); }} />;
}

/** 组名支持整组拖动和双击改名。 */
export function AssetGroupFrame({
  group,
  members,
  selected,
  toolbarVisible,
  ordinary,
  onSelect,
  onRename,
  onColor,
  onLayout,
  onUngroup,
  onResize,
  onDownload,
  onSavePreset,
  downloading,
  onRun,
  progress,
  onStoryboard,
}: {
  readonly group: CanvasGroup;
  readonly members: readonly CanvasGroupMember[];
  readonly selected: boolean;
  readonly toolbarVisible: boolean;
  readonly ordinary: boolean;
  readonly onSelect: () => void;
  readonly onRename: (name: string) => void;
  readonly onColor: (color: string | null) => void;
  readonly onLayout: (layout: GroupLayout) => void;
  readonly onUngroup: () => void;
  readonly onResize: (frame: CanvasNodeRect) => void;
  readonly onDownload?: (() => void) | undefined;
  readonly onSavePreset?: (() => void) | undefined;
  readonly downloading: boolean;
  readonly onRun: () => void;
  readonly progress?: string | undefined;
  readonly onStoryboard?: (() => void) | undefined;
}) {
  const [renaming, setRenaming] = useState(false);
  const [draftName, setDraftName] = useState(group.name);
  const titleRef = useRef<HTMLButtonElement>(null);
  const frameRef = useRef<HTMLDivElement>(null);
  const renameActiveRef = useRef(false);
  const finishRename = (save: boolean, restoreFocus = false) => {
    if (!renameActiveRef.current) return;
    renameActiveRef.current = false;
    if (save && draftName.trim()) onRename(draftName.trim());
    setRenaming(false);
    if (restoreFocus) window.requestAnimationFrame(() => titleRef.current?.focus());
  };
  return (
    <div
      ref={frameRef}
      className="canvas-asset-group"
      data-ordinary={ordinary ? "true" : undefined}
      data-selected={selected ? "true" : undefined}
      data-purpose={group.purpose}
      style={group.color ? { "--group-color": group.color } as CSSProperties : undefined}
      role="group"
      aria-label={`${group.name}，${members.length} 个节点`}
    >
      {toolbarVisible && ordinary && !renaming ? <NodeResizer minWidth={120} minHeight={80}
        color="var(--canvas-node-border-selected)" handleClassName="canvas-asset-group__resize"
        onResizeEnd={(_, frame) => onResize(frame)} /> : null}
      {!renaming ? <button
        ref={titleRef}
        type="button"
        className="canvas-asset-group__chip"
        aria-label={`选择整组 ${group.name}`}
        title={group.name}
        onClick={event => {
          if (event.shiftKey || event.ctrlKey || event.metaKey) return;
          event.stopPropagation();
          onSelect();
        }}
        onDoubleClick={(event) => {
          event.stopPropagation();
          renameActiveRef.current = true;
          setDraftName(group.name);
          setRenaming(true);
        }}
      >
        {group.name}
      </button> : null}
      {renaming ? (
        <form
          className="canvas-asset-group__rename nodrag nopan"
          onSubmit={(event) => {
            event.preventDefault();
            finishRename(true, true);
          }}
        >
          <input
            aria-label="分组名称"
            autoFocus
            value={draftName}
            onChange={(event) => setDraftName(event.target.value)}
            onFocus={(event) => event.target.select()}
            onBlur={() => finishRename(true)}
            onKeyDown={(event) => {
              event.stopPropagation();
              if (event.nativeEvent.isComposing || event.keyCode === 229) return;
              if (event.key === "Escape") {
                event.preventDefault();
                finishRename(false, true);
              }
            }}
          />
        </form>
      ) : null}
      {(ordinary || group.purpose === "storyboard") && toolbarVisible && !renaming ? <CanvasGroupToolbar anchor={frameRef} group={group} onColor={onColor}
        onLayout={onLayout} onUngroup={onUngroup} onDownload={onDownload} onSavePreset={onSavePreset} downloading={downloading}
        onRun={onRun} progress={progress} onStoryboard={onStoryboard} /> : null}
    </div>
  );
}
