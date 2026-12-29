import { useId, useMemo, useRef, useState } from "react";
import { ErrorAlert } from "../../components/ErrorAlert";
import { Icon } from "../../components/Icon";
import { toMediaSrc } from "../../lib/backend";
import { toMediaProxyUrl } from "../../lib/mediaProxy";
import { useCreateArchive } from "./createArchive";
import { isLiveStatus } from "./createModel";
import { localCalendarDay } from "./createPageModel";
import { MarketingDialog } from "./CreateMarketingDialog";
import { CreateToolResultActions } from "./CreateToolResultActions";
import type { CreateRecord, CreateResultItem } from "./useCreateSession";

type HistoryMedia = { result: CreateResultItem; src: string; kind: "image" | "video" };
type HistoryRecord = { record: CreateRecord; title: string; kind: HistoryMedia["kind"]; media: readonly HistoryMedia[] };
const KIND_LABELS = { all: "全部", image: "图片", video: "视频" } as const;
const dateFormatter = new Intl.DateTimeFormat("zh-CN", { month: "short", day: "numeric", hour: "2-digit", minute: "2-digit" });

export function useMarketingHistory(records: readonly CreateRecord[]): readonly HistoryRecord[] {
  const { archive } = useCreateArchive();
  return useMemo(() => {
    const removedRecords = new Set(archive.removedRecords);
    const removedResults = new Set(archive.removedResults);
    return records.flatMap(record => {
      if (record.operation === "text_generation" || record.operation === "speech_generation" || removedRecords.has(record.taskId)) return [];
      const kind = record.operation === "video_generation" ? "video" : "image";
      const visible = record.results.filter(result => !removedResults.has(`${result.taskId}:${result.resultIndex}`));
      if (record.results.length && !visible.length) return [];
      const media = visible.flatMap<HistoryMedia>(result => {
        if (result.mediaType !== "video" && result.mediaType !== "image") return [];
        const src = result.finalPath ? toMediaSrc(result.finalPath) : result.remoteUrl ? toMediaProxyUrl(result.remoteUrl) : null;
        return src ? [{ result, src, kind: result.mediaType }] : [];
      });
      const title = archive.recordNames[record.taskId] ?? record.outputName ?? (kind === "video" ? "营销视频" : "营销图片");
      return [{ record, title, kind, media }];
    });
  }, [archive, records]);
}

export function MarketingHistoryThumbnails({ records }: { readonly records: readonly HistoryRecord[] }) {
  const recent = records.flatMap(entry => entry.media).slice(0, 3);
  return recent.length ? <span className="marketing-history-entry__media" aria-hidden="true">
    {recent.map(({ result, kind, src }) => kind === "video"
      ? <video key={`${result.taskId}:${result.resultIndex}`} src={src} muted playsInline preload="metadata" />
      : <img key={`${result.taskId}:${result.resultIndex}`} src={src} alt="" loading="lazy" />)}
  </span> : null;
}

export function CreateMarketingHistory({ records, onCancel, cancelError }: {
  readonly records: readonly HistoryRecord[];
  readonly onCancel: (taskId: string) => void;
  readonly cancelError: unknown;
}) {
  const [kind, setKind] = useState<keyof typeof KIND_LABELS>("all");
  const [search, setSearch] = useState("");
  const [searchOpen, setSearchOpen] = useState(false);
  const searchId = useId();
  const searchToggle = useRef<HTMLButtonElement>(null);
  const [period, setPeriod] = useState(0);
  const [oldestFirst, setOldestFirst] = useState(false);
  const [limit, setLimit] = useState(24);
  const [preview, setPreview] = useState<{ media: HistoryMedia; entry: HistoryRecord }>();
  const query = search.trim().toLocaleLowerCase();
  const firstDay = new Date();
  firstDay.setDate(firstDay.getDate() - Math.max(0, period - 1));
  const minDate = period ? localCalendarDay(firstDay.getTime()) : "";
  const filtered = records.filter(entry => (kind === "all" || entry.kind === kind)
    && (!minDate || localCalendarDay(entry.record.createdAt) >= minDate)
    && (!query || [entry.title, entry.record.prompt, entry.record.modelName].some(text => text.toLocaleLowerCase().includes(query))));
  const ordered = oldestFirst ? filtered.reverse() : filtered;
  const tiles = ordered.flatMap<{ entry: HistoryRecord; media: HistoryMedia | undefined }>(entry => entry.media.length
    ? entry.media.map(media => ({ entry, media })) : [{ entry, media: undefined }]);

  function closeSearch() {
    setSearchOpen(false);
    setSearch("");
    setLimit(24);
    searchToggle.current?.focus();
  }

  return <>
    <div className="marketing-history-filters">
      <div role="group" aria-label="产物类型" className="marketing-history-filters__kinds">
        {Object.entries(KIND_LABELS).map(([value, label]) => <button type="button" key={value} aria-pressed={kind === value}
          onClick={() => { setKind(value as keyof typeof KIND_LABELS); setLimit(24); }}>{label}</button>)}
      </div>
      <select aria-label="生成时间" value={period} onChange={event => { setPeriod(Number(event.target.value)); setLimit(24); }}>
        <option value={0}>全部时间</option><option value={1}>今天</option><option value={7}>最近 7 天</option><option value={30}>最近 30 天</option>
      </select>
      <select aria-label="历史排序" value={oldestFirst ? "oldest" : "newest"} onChange={event => { setOldestFirst(event.target.value === "oldest"); setLimit(24); }}>
        <option value="newest">最新优先</option><option value="oldest">最早优先</option>
      </select>
      <div className="marketing-history-filters__search-area">
        <button ref={searchToggle} type="button" className="marketing-history-filters__search-toggle" aria-expanded={searchOpen}
          aria-controls={searchId} aria-label="搜索生成历史" data-tooltip="搜索生成历史"
          onClick={() => searchOpen ? closeSearch() : setSearchOpen(true)}><Icon name="magnifying-glass" size="sm" /></button>
        <div id={searchId} hidden={!searchOpen}>
          {searchOpen && <input type="search" autoFocus aria-label="搜索生成历史" placeholder="搜索生成历史" value={search}
            onChange={event => { setSearch(event.target.value); setLimit(24); }}
            onKeyDown={event => {
              if (event.key !== "Escape" || event.nativeEvent.isComposing || event.nativeEvent.keyCode === 229) return;
              event.preventDefault();
              closeSearch();
            }} />}
        </div>
      </div>
    </div>
    {cancelError != null && <ErrorAlert error={cancelError} />}
    {tiles.length ? <div className="marketing-history-grid">
      {tiles.slice(0, limit).map(({ entry, media }, index) => {
        const { record, title } = entry;
        const date = dateFormatter.format(record.createdAt);
        const video = entry.kind === "video";
        const failure = record.error ?? record.results.find(result => result.error != null)?.error;
        return media ? <button type="button" className="marketing-history-tile" key={`${record.taskId}:${media.result.resultIndex}`}
          aria-label={`预览${KIND_LABELS[media.kind]} ${title}`} onClick={() => setPreview({ media, entry })}>
          <span className="marketing-history-tile__preview">
            {media.kind === "video" ? <><video src={media.src} muted playsInline preload="metadata" aria-hidden="true" />
              <span className="marketing-history-tile__play"><Icon name="play" size="sm" /></span></> : <img src={media.src} alt="" loading={index < 6 ? "eager" : "lazy"} />}
          </span>
          <span className="marketing-history-tile__label"><strong>{title}</strong><small>{date}</small></span>
        </button> : <article className="marketing-history-status" key={record.taskId}>
          <div><Icon name={video ? "film-strip" : "image-square"} size="sm" /><strong>{title}</strong></div>
          <small>{date}</small>
          {failure != null ? <details className="marketing-history-status__error">
            <summary>{record.status === "unknown" ? "状态待确认" : "生成遇到问题"}</summary>
            <ErrorAlert error={failure} />
          </details> : <p role="status">
            {isLiveStatus(record.status) ? "生成中…" : record.results.some(result => result.saveStatus === "pending" || result.saveStatus === "writing") ? "正在保存产物…" : "未生成产物"}
          </p>}
          {record.canCancelUpstream && <button type="button" onClick={() => onCancel(record.taskId)}>取消任务</button>}
        </article>;
      })}
    </div> : <p className="marketing-workbench__empty">{records.length ? "没有匹配的生成记录" : "暂无生成历史"}</p>}
    {tiles.length > limit && <button className="marketing-more" type="button" onClick={() => setLimit(value => value + 24)}>加载更多</button>}
    {preview && <MarketingDialog title={preview.entry.title} close={() => setPreview(undefined)} wide>
      {preview.media.kind === "video" ? <video className="marketing-history-media" src={preview.media.src} controls playsInline autoPlay />
        : <img className="marketing-history-media" src={preview.media.src} alt={preview.entry.title} />}
      <div className="marketing-history-detail">
        <p>{preview.entry.record.modelName} <span>{preview.entry.record.parameterLabels.join(" · ")}</span></p>
        <CreateToolResultActions src={preview.media.src} path={preview.media.result.finalPath} name={preview.entry.title} />
      </div>
    </MarketingDialog>}
  </>;
}
