import { useCallback, useEffect, useId, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { useQuery } from "@tanstack/react-query";
import { useEscapeHandler } from "../../components/escapeArbiter";
import { backendErrorMessage, generationClient, toMediaSrc, type GenerationTaskSummary } from "../../lib/backend";
import { toMediaProxyUrl } from "../../lib/mediaProxy";
import { useDismissOnOutside, useFloatingLayerAnchor } from "../create/useFloatingLayerAnchor";
import { LibTVMediaIcon } from "./LibTVMediaIcon";
import { imageResultSizeAdjustment, type ImageNodeResult } from "./imageNodeResults";

const LIMIT = 10;
const historyDate = new Intl.DateTimeFormat("zh-CN", {
  year: "numeric", month: "2-digit", day: "2-digit", hour: "2-digit", minute: "2-digit", hour12: false,
});

export type SelectImageResult = (nodeKey: string, resultKey: string, savedVersion?: ImageNodeResult) => void;

export function CanvasImageNodeHistory({ nodeKey, tasks, current, busy, onSelect }: {
  readonly nodeKey: string;
  readonly tasks: readonly GenerationTaskSummary[];
  readonly current: ImageNodeResult;
  readonly busy: boolean;
  readonly onSelect: SelectImageResult;
}) {
  const [open, setOpen] = useState(false);
  const anchor = useRef<HTMLButtonElement>(null);
  const id = useId();
  const candidates = tasks.filter(task => task.status === "succeeded" &&
    (task.operation === "text_to_image" || task.operation === "image_to_image"))
    .sort((a, b) => b.createdAt - a.createdAt).slice(0, LIMIT);
  const available = !busy && candidates.some(task => task.id !== current.taskId);
  const expanded = available && open;
  const close = useCallback(() => setOpen(false), []);
  const { ref, layerId } = useFloatingLayerAnchor<HTMLDivElement>({
    open: expanded, anchorRef: anchor, minWidth: 223, maxWidth: 223, maxHeight: 254, followAnchor: true,
    sideMenuParent: ".canvas-video-node-history",
  });
  const history = useQuery({
    queryKey: ["canvas-image-node-history", nodeKey, candidates.map(task => task.id)],
    enabled: expanded,
    retry: false,
    staleTime: 30_000,
    queryFn: async () => {
      const versions = await Promise.all(candidates.map(async task => {
        const detail = await generationClient.getProgress(task.id);
        const request = detail.logicalRequest as { parameters?: Record<string, unknown> } | null;
        const panorama = request?.parameters?.["scene"] === "720_panoramic";
        return detail.results.flatMap((result): ImageNodeResult[] => {
          if (result.mediaType !== "image" || result.saveStatus !== "succeeded" || !result.finalPath) return [];
          const sizeAdjustment = imageResultSizeAdjustment(result.source);
          return [{ taskId: result.taskId, resultIndex: result.resultIndex, resultKey: `${result.taskId}#${result.resultIndex}`,
            finalPath: result.finalPath, name: task.outputName ?? null, panorama, ...(sizeAdjustment ? { sizeAdjustment } : {}) }];
        });
      }));
      return versions.flat().slice(0, LIMIT);
    },
  });
  useDismissOnOutside(expanded, ref, anchor, close, layerId);
  useEscapeHandler({ canHandle: () => expanded, handle: () => { close(); anchor.current?.focus(); } }, expanded);
  useEffect(() => { if (!available) close(); }, [available, close]);
  useEffect(() => { if (expanded) ref.current?.focus({ preventScroll: true }); }, [expanded, ref]);
  const rows = history.data?.some(result => result.resultKey === current.resultKey)
    ? history.data : [current, ...(history.data ?? [])].slice(0, LIMIT);

  return <div className="canvas-video-node-history nodrag nopan" onPointerDown={event => event.stopPropagation()}
    onMouseDown={event => event.stopPropagation()} onClick={event => event.stopPropagation()}>
    <button ref={anchor} type="button" className="canvas-video-node-history__trigger" aria-label="节点历史"
      aria-haspopup="dialog" aria-expanded={expanded} aria-controls={expanded ? id : undefined} disabled={!available}
      data-tooltip={busy ? "生成中，暂不可切换版本" : available ? "节点历史" : "当前节点无历史版本"}
      onClick={() => setOpen(value => !value)}>
      <LibTVMediaIcon name="library-q4-history" size={18} />
    </button>
    {expanded ? createPortal(<div ref={ref} id={id} tabIndex={-1} role="dialog" aria-label="节点历史"
      className="canvas-video-node-history__panel nodrag nopan nowheel"
      onPointerDown={event => event.stopPropagation()} onMouseDown={event => event.stopPropagation()}
      onClick={event => event.stopPropagation()} onDoubleClick={event => event.stopPropagation()}>
      <div className="canvas-video-node-history__header"><span>节点历史</span><span>{rows.length}/{LIMIT}</span></div>
      {history.isPending ? <p role="status" className="canvas-image-history-notice">正在读取历史图片…</p> : null}
      {history.isError ? <div role="status" className="canvas-image-history-notice">
        {backendErrorMessage(history.error)} <button type="button" onClick={() => void history.refetch()}>重新读取</button>
      </div> : null}
      <div className="canvas-video-node-history__list">
        {rows.map(version => {
          const task = candidates.find(entry => entry.id === version.taskId);
          const raw = version.finalPath ? toMediaSrc(version.finalPath) : version.previewSrc;
          const selected = version.resultKey === current.resultKey;
          return <div className="canvas-video-node-history__row" key={version.resultKey}>
            <button type="button" aria-pressed={selected} onClick={() => {
              if (!selected) onSelect(nodeKey, version.resultKey, version);
              close();
              anchor.current?.focus({ preventScroll: true });
            }}>
              <span className="canvas-video-node-history__thumbnail">{raw ? <img src={toMediaProxyUrl(raw) ?? raw} alt="" /> : null}</span>
              <span className="canvas-video-node-history__timestamp">{task ? historyDate.format(task.createdAt) : version.name ?? "生成结果"}</span>
              {selected ? <small>当前</small> : null}
            </button>
          </div>;
        })}
      </div>
    </div>, document.body) : null}
  </div>;
}
