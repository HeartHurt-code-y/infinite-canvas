import { useCallback, useEffect, useId, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { useEscapeHandler } from "../../components/escapeArbiter";
import { toMediaSrc, type GenerationTaskSummary } from "../../lib/backend";
import { toMediaProxyUrl } from "../../lib/mediaProxy";
import { useDismissOnOutside, useFloatingLayerAnchor } from "../create/useFloatingLayerAnchor";
import { LibTVMediaIcon } from "./LibTVMediaIcon";
import { TASK_STATUS_LABELS, type OutputNodeData } from "./workspaceModel";
import "./CanvasVideoNodeHistory.css";

const LIMIT = 10;
const dateFormat = new Intl.DateTimeFormat("zh-CN", {
  year: "numeric", month: "2-digit", day: "2-digit", hour: "2-digit", minute: "2-digit", hour12: false,
});

export function CanvasVideoNodeHistory({ visible, busy, current, outputs, tasks, selectedKey, onSelect, onPreview, onOpenTask, media = "video" }: {
  readonly visible: boolean;
  readonly busy: boolean;
  readonly current?: OutputNodeData | null | undefined;
  readonly outputs: readonly OutputNodeData[];
  readonly tasks: readonly GenerationTaskSummary[];
  readonly selectedKey: string | null;
  readonly onSelect: (key: string | null) => void;
  readonly onPreview?: ((key: string) => void) | undefined;
  readonly onOpenTask: (id: string) => void;
  readonly media?: "audio" | "video";
}) {
  const anchor = useRef<HTMLButtonElement>(null);
  const id = useId();
  const [open, setOpen] = useState(false);
  const taskById = new Map(tasks.map(task => [task.id, task]));
  const versions = outputs.filter(output => output.key !== current?.key).map(output => ({ output, task: taskById.get(output.taskId) }));
  const playableTaskIds = new Set(outputs.map(output => output.taskId));
  if (current) playableTaskIds.add(current.taskId);
  const rows = [
    ...versions,
    ...tasks.filter(task => !playableTaskIds.has(task.id) && ["failed", "interrupted", "cancelled"].includes(task.status))
      .map(task => ({ output: null, task })),
  ].sort((a, b) => (b.task?.createdAt ?? 0) - (a.task?.createdAt ?? 0)).slice(0, LIMIT);
  const canOpen = visible && !busy && rows.length > 0;
  const expanded = canOpen && open;
  const close = useCallback(() => setOpen(false), []);
  const { ref, layerId } = useFloatingLayerAnchor<HTMLDivElement>({
    open: expanded, anchorRef: anchor, minWidth: 223, maxWidth: 223, maxHeight: 254, followAnchor: true,
    sideMenuParent: ".canvas-video-node-history",
  });
  useDismissOnOutside(expanded, ref, anchor, close, layerId);
  useEscapeHandler({ canHandle: () => expanded, handle: () => { close(); anchor.current?.focus(); } }, expanded);
  useEffect(() => { if (!canOpen) close(); }, [canOpen, close]);
  useEffect(() => {
    if (expanded) ref.current?.querySelector<HTMLButtonElement>("button[aria-pressed='true'], button")?.focus({ preventScroll: true });
  }, [expanded, ref]);
  if (!visible) return null;

  const renderRow = (output: OutputNodeData | null, task: GenerationTaskSummary | undefined, isCurrent: boolean) => {
    const raw = output?.finalPath ? toMediaSrc(output.finalPath) : output?.previewSrc;
    const src = raw ? toMediaProxyUrl(raw) ?? raw : null;
    const timestamp = task?.createdAt ? dateFormat.format(task.createdAt) : output?.name ?? "生成结果";
    const label = isCurrent ? "当前" : !output && task ? TASK_STATUS_LABELS[task.status] : undefined;
    return <div className="canvas-video-node-history__row" key={isCurrent ? "current" : output?.key ?? task?.id}>
      <button type="button" aria-pressed={isCurrent ? selectedKey == null : output ? selectedKey === output.key : undefined}
        onClick={() => {
          if (isCurrent || output) onSelect(isCurrent ? null : output!.key);
          else if (task) { close(); onOpenTask(task.id); }
        }}>
        <span className="canvas-video-node-history__thumbnail">{src
          ? media === "audio" ? <LibTVMediaIcon name="audio" size={15} />
            : <video src={src.includes("#") ? src : src + "#t=0.1"} muted playsInline preload="metadata" />
          : <LibTVMediaIcon name="warning-circle-filled" size={15} />}</span>
        <span className="canvas-video-node-history__timestamp" title={timestamp}>{timestamp}</span>
        {label ? <small>{label}</small> : null}
      </button>
      {!isCurrent && output && onPreview ? <button type="button" aria-label={`预览：${timestamp}`} data-tooltip="全屏预览"
        onClick={() => onPreview(output.key)}><LibTVMediaIcon name="broad-picture" size={15} /></button> : null}
    </div>;
  };
  return <div className="canvas-video-node-history nodrag nopan">
    <button ref={anchor} type="button" className="canvas-video-node-history__trigger"
      aria-label="节点历史" aria-expanded={expanded} aria-controls={expanded ? id : undefined} aria-haspopup="dialog"
      data-tooltip={busy ? "生成中，暂不可查看历史" : canOpen ? "节点历史" : "当前节点无历史版本"}
      disabled={!canOpen} onClick={event => { event.stopPropagation(); setOpen(value => !value); }}>
      <LibTVMediaIcon name="library-q4-history" size={18} />
    </button>
    {expanded ? createPortal(<div ref={ref} id={id} className="canvas-video-node-history__panel nodrag nopan nowheel"
      role="dialog" aria-label="节点历史" onPointerDown={event => event.stopPropagation()}
      onMouseDown={event => event.stopPropagation()} onClick={event => event.stopPropagation()}
      onDoubleClick={event => event.stopPropagation()}>
      <div className="canvas-video-node-history__header">
        <span>节点历史</span><span data-tooltip="仅保留最近 10 条，更早的记录可在生成历史中查看">{rows.length}/{LIMIT} ⓘ</span>
      </div>
      <div className="canvas-video-node-history__list">
        {renderRow(current ?? null, current ? taskById.get(current.taskId) : undefined, true)}
        {rows.map(row => renderRow(row.output, row.task, false))}
      </div>
    </div>, document.body) : null}
  </div>;
}
