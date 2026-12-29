import { useState } from "react";
import { useInfiniteQuery, useQuery } from "@tanstack/react-query";
import { CanvasSelect } from "../../components/CanvasSelect";
import { ErrorAlert } from "../../components/ErrorAlert";
import { generationClient, toMediaSrc, type GenerationTaskCursor, type GenerationTaskSummary } from "../../lib/backend";
import { LibTVMediaIcon } from "./LibTVMediaIcon";
import { VideoMiddleFrame } from "./VideoMiddleFrame";

const TYPES = [
  { id: "all", label: "全部" }, { id: "image", label: "图片" },
  { id: "video", label: "视频" }, { id: "audio", label: "音频" },
] as const;
type HistoryKind = (typeof TYPES)[number]["id"];

function HistoryCard({ task, kind, onOpen }: {
  readonly task: GenerationTaskSummary;
  readonly kind: HistoryKind;
  readonly onOpen: () => void;
}) {
  const detail = useQuery({
    queryKey: ["asset-library-history-detail", task.id, task.updatedAt],
    queryFn: () => generationClient.get(task.id),
    retry: false,
  });
  const result = detail.data?.results.find(item => item.finalPath && item.mediaType !== "text" &&
    (kind === "all" || item.mediaType === kind));
  const src = result?.finalPath ? toMediaSrc(result.finalPath) : null;
  return <button type="button" className="canvas-asset-history__item" onClick={onOpen}>
    <span className="canvas-asset-history__preview">
      {result?.mediaType === "image" && src ? <img src={src} loading="lazy" alt="" /> :
        result?.mediaType === "video" && src ? <VideoMiddleFrame src={src} objectFit="cover" /> :
          <LibTVMediaIcon name={result?.mediaType === "audio" ? "thumbnail-audio" : "library-q4-history"} size={26} />}
    </span>
    <span>{result?.displayName ?? task.outputName ?? task.remoteModelIdSnapshot ?? "生成记录"}</span>
  </button>;
}

export function CanvasAssetHistory({ canvasId, onOpen }: {
  readonly canvasId: string | null;
  readonly onOpen: (taskId: string) => void;
}) {
  const [kind, setKind] = useState<HistoryKind>("all");
  const [order, setOrder] = useState("newest");
  const history = useInfiniteQuery({
    queryKey: ["asset-library-history", canvasId, kind, order],
    initialPageParam: null as GenerationTaskCursor | null,
    queryFn: ({ pageParam }) => generationClient.list({
      canvasId, limit: 18, cursor: pageParam, oldestFirst: order === "oldest",
      ...(kind === "all" ? {} : { savedMediaType: kind }),
    }),
    getNextPageParam: page => page.nextCursor ?? undefined,
  });
  const tasks = history.data?.pages.flatMap(page => page.items) ?? [];
  const empty = kind === "all" && history.isSuccess && !tasks.length;
  return <section className="canvas-asset-history" aria-label="生成历史">
    <div className="canvas-asset-library__toolbar">
      <div className="canvas-asset-library__types" role="group" aria-label="素材类型">
        {TYPES.map(type => <button type="button" key={type.id} onClick={() => setKind(type.id)} aria-pressed={kind === type.id}>
          <span>{type.label}</span>{empty && <small>0</small>}
        </button>)}
      </div>
      <CanvasSelect ariaLabel="视图管理" className="canvas-asset-history__views" menuWidth={180} menuGap={4}
        menuClassName="canvas-panel-menu" menuAlign="end" triggerValue={{ label: "", icon: <LibTVMediaIcon name="panel-view-settings" /> }}
        value={order} options={[{ value: "newest", label: "时间倒序" }, { value: "oldest", label: "时间正序" }]}
        chevronIcon={false} onChange={setOrder} />
    </div>
    {history.isError ? <ErrorAlert error={history.error} label="读取生成历史失败" action={
      <button type="button" onClick={() => { void history.refetch(); }}>重试</button>
    } /> : tasks.length ? <div className="canvas-asset-history__scroll">
      <div className="canvas-asset-history__grid">{tasks.map(task => <HistoryCard key={task.id} task={task} kind={kind}
        onOpen={() => onOpen(task.id)} />)}</div>
      {history.hasNextPage && <button type="button" className="canvas-asset-history__more" disabled={history.isFetchingNextPage}
        onClick={() => { void history.fetchNextPage(); }}>加载更多</button>}
    </div> : <div className="canvas-asset-history__empty" role="status">
      <LibTVMediaIcon name="page-cross" size={32} />
      <strong>{history.isPending ? "正在读取生成历史…" : "暂无历史记录"}</strong>
    </div>}
  </section>;
}
