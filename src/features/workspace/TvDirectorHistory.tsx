import { useState, type FormEvent } from "react";
import { Pencil, Search, Trash2 } from "lucide-react";
import { directorRunIds, type DirectorThread } from "./tvDirector";

const historyDate = new Intl.DateTimeFormat("zh-CN", { month: "2-digit", day: "2-digit", hour: "2-digit", minute: "2-digit" });
const relativeDate = new Intl.RelativeTimeFormat("zh-CN", { numeric: "auto" });

function compactTime(timestamp: number) {
  const minutes = Math.max(0, Math.floor((Date.now() - timestamp) / 60000));
  if (minutes < 1) return "刚刚";
  if (minutes < 60) return relativeDate.format(-minutes, "minute");
  if (minutes < 1440) return relativeDate.format(-Math.floor(minutes / 60), "hour");
  return relativeDate.format(-Math.floor(minutes / 1440), "day");
}

function excerpt(message: string, keyword: string) {
  const normalized = message.replace(/\s+/gu, " ").trim();
  const match = keyword ? normalized.toLocaleLowerCase().indexOf(keyword) : -1;
  const start = Math.max(0, match - 18);
  const end = Math.min(normalized.length, Math.max(start + 65, match + keyword.length));
  const before = (start ? "…" : "") + normalized.slice(start, match >= 0 ? match : end);
  if (match < 0) return before + (end < normalized.length ? "…" : "");
  return <>{before}<mark>{normalized.slice(match, match + keyword.length)}</mark>
    {normalized.slice(match + keyword.length, end)}{end < normalized.length ? "…" : ""}</>;
}

function threadProgress(thread: DirectorThread, executingId: string | null, runningId: string | null) {
  if (thread.turns.some(turn => turn.id === runningId || turn.id === executingId)) return "执行中";
  for (let index = thread.turns.length - 1; index >= 0; index -= 1) {
    const turn = thread.turns[index]!;
    if (turn.status === "pending") return "待查询";
    const run = turn.plan ? directorRunIds(turn.plan) : [];
    const outstanding = run.filter(id => !turn.jobs?.some(job => job.draftId === id && job.status === "complete"));
    if (!outstanding.length) continue;
    if (turn.mediaDeferred) return "已暂缓";
    return turn.jobs?.some(job => job.status === "recorded") ? "待核对" : "待确认";
  }
  return undefined;
}

export function TvDirectorHistory({ threads, activeId, executingId, runningId, compact = false, onChoose, onRename, onDelete }: {
  readonly threads: readonly DirectorThread[];
  readonly activeId: string;
  readonly executingId: string | null;
  readonly runningId: string | null;
  readonly compact?: boolean;
  readonly onChoose: (id: string) => void;
  readonly onRename: (id: string, title: string) => boolean;
  readonly onDelete: (id: string) => boolean;
}) {
  const [query, setQuery] = useState("");
  const [rename, setRename] = useState<{ id: string; title: string } | null>(null);
  const [deleteId, setDeleteId] = useState<string | null>(null);
  const keyword = query.trim().replace(/\s+/gu, " ").toLocaleLowerCase();
  const matches = (value: string) => value.replace(/\s+/gu, " ").toLocaleLowerCase().includes(keyword);
  const visible = threads.flatMap(thread => {
    if (compact && !thread.turns.length) return [];
    const hit = keyword && !compact ? [...thread.turns].reverse().find(turn => matches(turn.input) || (turn.plan?.reply && matches(turn.plan.reply))) : undefined;
    if (keyword && !hit && !matches(thread.title)) return [];
    const message = hit ? (matches(hit.input) ? hit.input : hit.plan?.reply) : thread.turns.at(-1)?.input;
    return [{ thread, message }];
  });

  function submitRename(event: FormEvent) {
    event.preventDefault();
    if (rename?.title.trim() && onRename(rename.id, rename.title.trim())) setRename(null);
  }

  return <div className="tv-director__history" data-screenplay-history={compact || undefined}
    role={compact ? "dialog" : undefined} aria-label={compact ? "历史对话" : undefined} onKeyDown={event => {
    if (event.key !== "Escape" || event.nativeEvent.isComposing || event.nativeEvent.keyCode === 229 || (!rename && !deleteId)) return;
    event.preventDefault();
    setRename(null);
    setDeleteId(null);
  }}>
    {compact ? <strong className="tv-director__history-heading">历史对话</strong> : null}
    <label className="tv-director__history-search">
      <Search size={16} aria-hidden="true" />
      <input aria-label="搜索历史对话" placeholder={compact ? "搜索历史对话" : "搜索标题或消息"} value={query} autoFocus
        onChange={event => { setQuery(event.target.value); setRename(null); setDeleteId(null); }} />
    </label>
    {!visible.length ? <p role="status">{compact && !keyword ? "暂无历史对话" : "没有匹配的对话"}</p> : null}
    <ul>
      {visible.map(({ thread, message }) => {
        const status = threadProgress(thread, executingId, runningId);
        const executing = status === "执行中";
        const timestamp = thread.updatedAt ?? thread.createdAt;
        return <li key={thread.id}>
          {rename?.id === thread.id ? <form onSubmit={submitRename}>
            <input aria-label="对话名称" value={rename.title} maxLength={80} autoFocus
              onFocus={event => event.currentTarget.select()}
              onChange={event => setRename({ id: thread.id, title: event.target.value })} />
            <button type="submit" disabled={!rename.title.trim()}>保存</button>
            <button type="button" onClick={() => setRename(null)}>取消</button>
          </form> : <div className="tv-director__history-row">
            <button type="button" aria-current={thread.id === activeId} onClick={() => onChoose(thread.id)}>
              <span className="tv-director__history-title">{excerpt(thread.title, keyword)}</span>
              {compact && thread.turns.some(turn => turn.intent === "script_original") ?
                <small className="tv-director__history-script">剧本</small> :
                !compact && message ? <small className="tv-director__history-snippet">{excerpt(message, keyword)}</small> : null}
              {timestamp != null || status ? <span className="tv-director__history-meta">
                {timestamp != null ? <time>{compact ? compactTime(timestamp) : historyDate.format(timestamp)}</time> : null}
                {status ? <span data-status={status}>{status}</span> : null}
              </span> : null}
            </button>
            <button type="button" aria-label={`重命名 ${thread.title}`} data-tooltip="重命名对话"
              onClick={() => { setDeleteId(null); setRename({ id: thread.id, title: thread.title }); }}>
              <Pencil size={15} aria-hidden="true" />
            </button>
            <button type="button" aria-label={`删除 ${thread.title}`} disabled={executing}
              data-tooltip={executing ? "这轮正在执行，结束后可删除" : "删除对话"}
              onClick={() => { setRename(null); setDeleteId(thread.id); }}>
              <Trash2 size={15} aria-hidden="true" />
            </button>
          </div>}
          {deleteId === thread.id ? <div className="tv-director__history-confirm" role="group" aria-label="确认删除对话">
            <p>删除「{thread.title}」的历史记录？</p>
            <button type="button" onClick={() => setDeleteId(null)} autoFocus>取消</button>
            <button type="button" disabled={executing} onClick={() => { if (onDelete(thread.id)) setDeleteId(null); }}>确认删除</button>
          </div> : null}
        </li>;
      })}
    </ul>
  </div>;
}
