import { createContext, useContext, useEffect, useRef, useState, type RefObject } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import type { ProviderCatalogEntry } from "../../lib/backend";
import { backendErrorMessage, frontendLog, generationClient } from "../../lib/backend";
import { prepareCanvasMediaSource } from "../../lib/videoLocalEdit";
import { toMediaProxyUrl } from "../../lib/mediaProxy";
import { ErrorAlert } from "../../components/ErrorAlert";
import type { PromptContentEditorSession, PromptContentModule } from "../../lib/promptContent";
import { RETAKE_RANGE_PREFIX, RETAKE_MAX_RANGES, RETAKE_MIN_RANGE, insertRetakeRange, removeRetakeRangePrompt, resizeRetakeRange, retakeGaps,
  retakeJobActive, retakeRangeLabel, syncRetakeDocument, videoRetakeClient, type RetakeRange, type VideoRetakeDraft, type VideoRetakeJob } from "../../lib/videoRetake";
import { LibTVMediaIcon } from "./LibTVMediaIcon";
import "./CanvasVideoRetake.css";

export const CanvasVideoRetakeContext = createContext<{
  readonly open: (key: string) => void;
  readonly complete: (job: VideoRetakeJob) => void;
} | null>(null);
function sourcePreviewElement(key: string) {
  return document.getElementById(`node-preview-${key}`) ?? document.querySelector<HTMLElement>(`.react-flow__node[data-id="${CSS.escape(key)}"]`);
}
export function canvasRetakeSourceDuration(key: string): number | undefined {
  const duration = sourcePreviewElement(key)?.querySelector("video")?.duration;
  return duration != null && Number.isFinite(duration) && duration > 0 ? duration : undefined;
}
export function CanvasVideoRetakeButton({ nodeKey, showLabel = false }: { readonly nodeKey: string; readonly showLabel?: boolean }) {
  const context = useContext(CanvasVideoRetakeContext);
  const [duration, setDuration] = useState<number | null>(null);
  useEffect(() => {
    const preview = sourcePreviewElement(nodeKey);
    const update = () => {
      const video = preview?.querySelector("video");
      setDuration(video && Number.isFinite(video.duration) && video.duration > 0 ? video.duration : null);
    };
    update(); preview?.addEventListener("loadedmetadata", update, true);
    const observer = new MutationObserver(update);
    if (preview) observer.observe(preview, { childList: true, subtree: true });
    return () => { preview?.removeEventListener("loadedmetadata", update, true); observer.disconnect(); };
  }, [nodeKey]);
  const disabled = duration != null && duration < 4;
  return <button type="button" aria-label="片段重拍" disabled={!context || disabled}
    data-tooltip={disabled ? "当前仅支持时长不少于 4 秒的视频进行片段重拍" : "片段重拍"}
    onClick={() => context?.open(nodeKey)}><LibTVMediaIcon name="segment-remake" size={16} />{showLabel ? <span>片段重拍</span> : null}</button>;
}

export function useVideoRetakeJob(nodeKey: string, draft: VideoRetakeDraft | undefined) {
  const context = useContext(CanvasVideoRetakeContext);
  const query = useQuery({ queryKey: ["canvas-video-retake", draft?.jobId],
    queryFn: () => videoRetakeClient.get(draft!.jobId!), enabled: !!draft?.jobId, staleTime: 800,
    refetchInterval: query => retakeJobActive(query.state.data) ? 1500 : false, retry: false });
  useEffect(() => {
    if (query.data?.status === "completed" && query.data.outputPath && query.data.sourceNodeId === nodeKey) context?.complete(query.data);
  }, [context, nodeKey, query.data]);
  return { ...query, busy: !!draft?.jobId && query.isPending || retakeJobActive(query.data) };
}

function useRetakeSource(draft: VideoRetakeDraft, active = true) {
  const [state, setState] = useState<{ key: string; src: string | null; error: unknown }>({ key: "", src: null, error: null });
  const key = JSON.stringify(draft.target);
  useEffect(() => {
    if (!active) return;
    let disposed = false, release: (() => Promise<void>) | undefined;
    void prepareCanvasMediaSource(draft.target).then(source => {
      if (disposed) { void source.release(); return; }
      release = source.release; setState({ key, src: toMediaProxyUrl(source.src) ?? source.src, error: null });
    }, error => { if (!disposed) setState({ key, src: null, error }); });
    return () => { disposed = true; void release?.(); };
  }, [active, draft.target, key]);
  return state.key === key ? state : { src: null, error: null };
}
export function CanvasVideoRetakePreview({ nodeKey, draft, onActivate }: { readonly nodeKey: string; readonly draft: VideoRetakeDraft; readonly onActivate: () => void }) {
  const { src, error } = useRetakeSource(draft);
  const video = useRef<HTMLVideoElement>(null);
  useEffect(() => {
    const seek = (event: Event) => {
      const detail = (event as CustomEvent<{ key: string; time?: number; toggle?: boolean }>).detail;
      if (detail?.key !== nodeKey || !video.current) return;
      if (detail.time != null) video.current.currentTime = Math.max(0, Math.min(draft.sourceDuration, detail.time));
      if (detail.toggle) { if (video.current.paused) void video.current.play().catch(() => {}); else video.current.pause(); }
    };
    window.addEventListener("canvas-retake-seek", seek);
    return () => window.removeEventListener("canvas-retake-seek", seek);
  }, [draft.sourceDuration, nodeKey]);
  return <div className="canvas-retake-preview" onDoubleClick={event => event.stopPropagation()}>
    <span className="canvas-retake-source-label"><LibTVMediaIcon name="segment-remake" size={12} />{draft.sourceName}</span>
    {error ? <ErrorAlert error={error} /> : src ? <video ref={video} src={src} controls playsInline preload="metadata"
      aria-label={`${draft.sourceName} · 重拍原视频`} onPointerDown={event => event.stopPropagation()} onClick={onActivate}
      onTimeUpdate={event => window.dispatchEvent(new CustomEvent("canvas-retake-time", { detail: { key: nodeKey, time: event.currentTarget.currentTime } }))} />
      : <span role="status">正在读取原视频…</span>}
  </div>;
}

export function CanvasVideoRetakeTimeline({ nodeKey, draft, sessionRef, promptContents, onChange, disabled, active }: {
  readonly nodeKey: string; readonly draft: VideoRetakeDraft; readonly sessionRef: RefObject<PromptContentEditorSession | null>;
  readonly promptContents?: PromptContentModule | undefined; readonly onChange: (draft: VideoRetakeDraft) => void;
  readonly disabled: boolean; readonly active: boolean;
}) {
  const track = useRef<HTMLDivElement>(null);
  const drag = useRef<{ pointer: number; original: readonly RetakeRange[] } | null>(null);
  const pendingSeek = useRef<number | null>(null);
  const latest = useRef(draft); latest.current = draft;
  const [ranges, setRanges] = useState(draft.ranges);
  const [time, setTime] = useState(0);
  const [selected, setSelected] = useState<string | null>(draft.ranges[0]?.id ?? null);
  const [hover, setHover] = useState<{ start: number; end: number } | null>(null);
  const [thumbs, setThumbs] = useState<string[]>([]);
  const { src } = useRetakeSource(draft, active);
  const persist = (next: readonly RetakeRange[]) => { setRanges(next); onChange({ ...latest.current, ranges: next }); };
  const syncRef = useRef(false);
  useEffect(() => {
    if (!drag.current) setRanges(draft.ranges);
    setSelected(current => draft.ranges.some(range => range.id === current) ? current : draft.ranges[0]?.id ?? null);
  }, [draft.ranges]);
  useEffect(() => () => { if (pendingSeek.current != null) cancelAnimationFrame(pendingSeek.current); }, []);
  useEffect(() => {
    const update = (event: Event) => { const detail = (event as CustomEvent<{ key: string; time: number }>).detail; if (detail.key === nodeKey) setTime(detail.time); };
    window.addEventListener("canvas-retake-time", update);
    const preview = document.getElementById(`node-preview-${nodeKey}`)?.querySelector("video");
    if (preview) setTime(preview.currentTime);
    return () => window.removeEventListener("canvas-retake-time", update);
  }, [nodeKey]);
  // Keep time chips in the shared canonical editor, including when the editor is reopened.
  useEffect(() => {
    if (!active || !promptContents) return;
    const update = () => {
      if (syncRef.current || sessionRef.current?.isComposing()) return;
      const document = promptContents.snapshotAll(new Set([nodeKey]))[nodeKey];
      if (!document) return;
      const source = document.items.find(item => item.kind === "media_reference" && item.canvasNodeKey === draft.sourceNodeKey) ?? {
        kind: "media_reference" as const, mentionId: crypto.randomUUID(), canvasNodeKey: draft.sourceNodeKey, target: draft.target,
        displayNameSnapshot: draft.sourceName, aliasSnapshot: "视频1", slotSnapshot: 0, trailing: false,
      };
      const synced = syncRetakeDocument(document, draft.ranges, source);
      if (JSON.stringify(synced) !== JSON.stringify(document)) {
        syncRef.current = true;
        promptContents.restoreDocument(nodeKey, synced);
        syncRef.current = false;
      }
      sessionRef.current?.updateMarkReferencePresentation(new Map(draft.ranges.map(range => [RETAKE_RANGE_PREFIX + range.id,
        { label: retakeRangeLabel(range), frameLabel: "", offFrame: false }])));
    };
    update(); return promptContents.subscribe(nodeKey, update);
  }, [active, draft.ranges, draft.sourceNodeKey, nodeKey, promptContents, sessionRef]);
  useEffect(() => {
    if (!src || !active) return;
    let disposed = false;
    const video = document.createElement("video"); video.crossOrigin = "anonymous"; video.src = src; video.muted = true; video.preload = "auto";
    setThumbs([]);
    const wait = (name: string) => new Promise<void>((resolve, reject) => {
      const done = () => { cleanup(); resolve(); }, fail = () => { cleanup(); reject(new Error("无法抽取视频缩略图")); };
      const timeout = window.setTimeout(fail, 12000);
      const cleanup = () => { clearTimeout(timeout); video.removeEventListener(name, done); video.removeEventListener("error", fail); };
      video.addEventListener(name, done, { once: true }); video.addEventListener("error", fail, { once: true });
    });
    void (async () => {
      if (video.readyState < 2) await wait("loadeddata");
      const canvas = document.createElement("canvas"); canvas.width = 164; canvas.height = 92;
      const context = canvas.getContext("2d"); if (!context) return;
      const images: string[] = [];
      for (let i = 0; i < 12 && !disposed; i++) {
        const next = Math.min(video.duration - .01, Math.max(.001, (i + .5) / 12 * video.duration));
        const seeked = wait("seeked"); video.currentTime = next; await seeked;
        context.drawImage(video, 0, 0, 164, 92); images.push(canvas.toDataURL("image/jpeg", .55));
      }
      if (!disposed) setThumbs(images);
    })().catch(error => { if (!disposed) frontendLog("warn", "[canvas-retake] 时间轴缩略图读取失败：" + backendErrorMessage(error)); }).finally(() => { video.removeAttribute("src"); video.load(); });
    return () => { disposed = true; video.removeAttribute("src"); video.load(); };
  }, [active, src]);
  const seek = (next: number) => { setTime(next); window.dispatchEvent(new CustomEvent("canvas-retake-seek", { detail: { key: nodeKey, time: next } })); };
  const at = (x: number) => { const box = track.current?.getBoundingClientRect(); return box?.width ? Math.max(0, Math.min(draft.sourceDuration, (x - box.left) / box.width * draft.sourceDuration)) : 0; };
  const percent = (value: number) => `${Math.max(0, Math.min(100, value / draft.sourceDuration * 100))}%`;
  const remove = (id: string) => {
    if (disabled || ranges.length <= 1 || sessionRef.current?.isComposing()) return;
    const next = ranges.filter(range => range.id !== id);
    const document = promptContents?.snapshotAll(new Set([nodeKey]))[nodeKey];
    if (document && promptContents) {
      const remaining = removeRetakeRangePrompt(document, id);
      if (remaining !== document) {
        syncRef.current = true;
        try { promptContents.restoreDocument(nodeKey, remaining); }
        finally { syncRef.current = false; }
      }
    }
    persist(next);
    setSelected(current => current === id ? next[0]?.id ?? null : current);
    track.current?.focus({ preventScroll: true });
  };
  const insert = (nextTime: number) => {
    const next = insertRetakeRange(ranges, nextTime, draft.sourceDuration);
    if (next === ranges) return;
    setHover(null);
    persist(next);
    setSelected(next.find(range => !ranges.some(old => old.id === range.id))?.id ?? null);
  };
  const cancelPendingSeek = () => {
    if (pendingSeek.current != null) cancelAnimationFrame(pendingSeek.current);
    pendingSeek.current = null;
  };
  const resize = (range: RetakeRange, edge: "start" | "end", value: number, commit: boolean) => {
    const next = resizeRetakeRange(latest.current.ranges, range.id, edge, value, draft.sourceDuration);
    if (commit) persist(next);
    else setRanges(next);
    const boundary = next.find(item => item.id === range.id)?.[edge];
    if (boundary != null) seek(boundary);
  };
  const resetDrag = (pointer: number) => {
    if (drag.current?.pointer !== pointer) return;
    cancelPendingSeek();
    setRanges(drag.current.original);
    drag.current = null;
  };
  return <div className="canvas-retake-timeline" data-retake-node={nodeKey} role="group" aria-label="片段重拍时间轴"
    onKeyDown={event => {
      if (event.nativeEvent.isComposing || event.keyCode === 229) return;
      if ((event.key === "Delete" || event.key === "Backspace") && selected) { event.preventDefault(); event.stopPropagation(); remove(selected); }
    }}>
    <div ref={track} className="canvas-retake-track" data-segment-remake-track="" tabIndex={disabled ? -1 : 0} role="group" aria-label="重拍选段，按 Enter 添加片段，按空格播放或暂停"
      onKeyDown={event => { if (event.nativeEvent.isComposing || event.keyCode === 229) return; if (!disabled && event.key === "Enter" && event.target === event.currentTarget) { event.preventDefault(); event.stopPropagation(); insert(time); } else if (event.key === " " && event.target === event.currentTarget) { event.preventDefault(); event.stopPropagation(); window.dispatchEvent(new CustomEvent("canvas-retake-seek", { detail: { key: nodeKey, toggle: true } })); } }}
      onPointerMove={event => { if (!drag.current && !disabled) setHover(retakeGaps(ranges, draft.sourceDuration).find(gap => at(event.clientX) >= gap.start && at(event.clientX) <= gap.end) ?? null); }}
      onPointerLeave={() => setHover(null)} onClick={event => { if (!disabled && event.detail > 0) { track.current?.focus({ preventScroll: true }); insert(at(event.clientX)); } }}>
      <div className="canvas-retake-thumbs">{thumbs.map((src, index) => <img key={index} src={src} alt="" draggable={false} />)}</div>
      {retakeGaps(ranges, draft.sourceDuration).map(gap => <span key={gap.start} className="canvas-retake-gap" style={{ left: percent(gap.start), width: percent(gap.end-gap.start) }}
        data-tooltip={ranges.length && !disabled && ranges.length < RETAKE_MAX_RANGES ? gap.end-gap.start >= RETAKE_MIN_RANGE-1e-6 ? "点击可截取新片段" : "剩余片段不足 4.1 秒" : undefined}>
        {!ranges.length && hover?.start === gap.start ? <span>{gap.end-gap.start >= RETAKE_MIN_RANGE-1e-6 ? "点击可截取新片段" : "剩余片段不足 4.1 秒"}</span> : null}
      </span>)}
      {ranges.map(range => <div key={range.id} className={`canvas-retake-range${selected === range.id ? " is-selected" : ""}`} data-retake-range={range.id}
        style={{ left: percent(range.start), width: percent(range.end-range.start) }} onClick={event => { event.stopPropagation(); setSelected(range.id); }}>
        <span className="canvas-retake-range-duration">{(range.end-range.start).toFixed(1)}s</span>
        <button className="canvas-retake-range-select" type="button" disabled={disabled} aria-pressed={selected === range.id}
          aria-label={`选择片段 ${retakeRangeLabel(range)}`} onClick={event => { event.stopPropagation(); setSelected(range.id); }} />
        {ranges.length > 1 ? <button type="button" className="canvas-retake-range-delete" aria-label={`删除片段 ${retakeRangeLabel(range)}`} disabled={disabled} onClick={event => { event.stopPropagation(); remove(range.id); }}><LibTVMediaIcon name="trash" size={12} /></button> : null}
        {(["start", "end"] as const).map(edge => <button key={edge} type="button" role="slider" className={`canvas-retake-handle is-${edge}`} disabled={disabled}
          aria-label={`片段 ${retakeRangeLabel(range)} 的${edge === "start" ? "开始" : "结束"}时间`} aria-valuemin={0} aria-valuemax={draft.sourceDuration} aria-valuenow={range[edge]}
          aria-valuetext={`${range[edge].toFixed(1)} 秒`} data-segment-remake-handle={edge}
          onClick={event => event.stopPropagation()} onPointerDown={event => {
            if (disabled || event.button !== 0 || drag.current) return;
            event.stopPropagation(); setSelected(range.id); setHover(null);
            drag.current = { pointer: event.pointerId, original: draft.ranges };
            event.currentTarget.setPointerCapture(event.pointerId);
          }}
          onPointerMove={event => {
            if (drag.current?.pointer !== event.pointerId) return;
            const x = event.clientX;
            cancelPendingSeek();
            pendingSeek.current = requestAnimationFrame(() => { pendingSeek.current = null; resize(range, edge, at(x), false); });
          }}
          onPointerUp={event => {
            if (drag.current?.pointer !== event.pointerId) return;
            cancelPendingSeek(); drag.current = null;
            resize(range, edge, at(event.clientX), true);
            if (event.currentTarget.hasPointerCapture(event.pointerId)) event.currentTarget.releasePointerCapture(event.pointerId);
          }}
          onPointerCancel={event => resetDrag(event.pointerId)}
          onLostPointerCapture={event => resetDrag(event.pointerId)}
          onKeyDown={event => {
            if (event.nativeEvent.isComposing || event.keyCode === 229) return;
            const delta = event.key === "ArrowLeft" ? -.1 : event.key === "ArrowRight" ? .1 : 0;
            if (delta) { event.preventDefault(); event.stopPropagation(); setSelected(range.id); resize(range, edge, range[edge] + delta * (event.shiftKey ? 10 : 1), true); }
          }}><i /></button>)}
      </div>)}
      <button type="button" role="slider" aria-label="回放进度" aria-valuemin={0} aria-valuemax={draft.sourceDuration} aria-valuenow={time}
        className="canvas-retake-playhead" style={{ left: percent(time) }} onClick={event => event.stopPropagation()}
        onPointerDown={event => { event.stopPropagation(); event.currentTarget.setPointerCapture(event.pointerId); seek(at(event.clientX)); }}
        onPointerMove={event => { if (event.currentTarget.hasPointerCapture(event.pointerId)) seek(at(event.clientX)); }}
        onPointerUp={event => { if (event.currentTarget.hasPointerCapture(event.pointerId)) event.currentTarget.releasePointerCapture(event.pointerId); }}
        onKeyDown={event => { const next = event.key === "ArrowLeft" ? time-.1 : event.key === "ArrowRight" ? time+.1 : event.key === "Home" ? 0 : event.key === "End" ? draft.sourceDuration : null; if (next != null) { event.preventDefault(); event.stopPropagation(); seek(Math.max(0, Math.min(draft.sourceDuration, next))); } }} />
    </div>
    <span className="canvas-retake-count">{ranges.length}/5 个片段</span>
  </div>;
}

export function CanvasVideoRetakeStatus({ job, error, onOpenTask, providers }: {
  readonly job: VideoRetakeJob | null | undefined; readonly error: unknown; readonly onOpenTask: (id: string) => void;
  readonly providers: readonly ProviderCatalogEntry[];
}) {
  const queryClient = useQueryClient();
  const [actionError, setActionError] = useState<unknown>(null), [busy, setBusy] = useState(false);
  const action = async (run: () => Promise<VideoRetakeJob>) => { setBusy(true); setActionError(null); try { const next = await run(); queryClient.setQueryData(["canvas-video-retake", next.id], next); } catch (failure) { setActionError(failure); } finally { setBusy(false); } };
  const createdCount = !job || job.progress < 5 ? 0 : Math.min(job.childTaskIds.length, Math.floor((job.progress - 5) / 75 * job.childTaskIds.length + 1e-6) + 1);
  const openChild = async (id: string) => { try { await generationClient.getProgress(id); onOpenTask(id); } catch { setActionError("这个片段尚未建立生成记录，请等待处理进度更新。"); } };
  void providers;
  if (!job && !error) return null;
  const label = job ? ({ preparing: "正在准备重拍片段", generating: "正在重拍片段", assembling: "正在合成重拍结果", completed: "重拍结果已保存", failed: "片段重拍失败", cancelled: "片段重拍已停止", interrupted: "重拍已中断，等待继续" } as const)[job.status] : "读取重拍任务失败";
  return <div className="canvas-retake-status" aria-live="polite">
    <span>{label}{job && retakeJobActive(job) ? ` · ${Math.round(job.progress)}%` : ""}</span>
    {job && retakeJobActive(job) ? <button type="button" disabled={busy} onClick={() => { void action(() => videoRetakeClient.cancel(job.id)); }}>停止</button> : null}
    {job && (job.status === "interrupted" || job.status === "failed") ? <button type="button" disabled={busy} data-tooltip="继续读取原任务和处理已保存的结果，不重新提交已有片段" onClick={() => { void action(() => videoRetakeClient.resume(job.id)); }}>继续处理</button> : null}
    {job?.childTaskIds.map((id, index) => <button key={id} type="button" disabled={index >= createdCount}
      data-tooltip={index >= createdCount ? "任务尚未提交" : undefined} onClick={() => { void openChild(id); }}>
      {job.childTaskIds.length === 1 ? "重拍任务" : `片段 ${index + 1} 任务`}</button>)}
    {error || actionError || job?.error ? <ErrorAlert error={error ?? actionError ?? job?.error} /> : null}
  </div>;
}
