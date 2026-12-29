import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { avSeparationActive, avSeparationClient, type AvSeparationJob, type AvSeparationMode } from "../../lib/avSeparation";
import { backendErrorMessage, isDesktopRuntime, type MediaReferenceTarget, type ProviderCatalogEntry } from "../../lib/backend";
import { sameMediaReferenceTarget } from "../../lib/promptReferenceTarget";
import { toast } from "../../lib/toast";

export function useAvSeparation(options: {
  readonly canvasId: string; readonly active: boolean;
  readonly providers: readonly ProviderCatalogEntry[];
  readonly resolveSource: (key: string) => { target: MediaReferenceTarget; label: string } | undefined;
  readonly deliver: (job: AvSeparationJob) => Promise<void>;
}) {
  const current = useRef(options); current.current = options;
  const starting = useRef(new Set<string>());
  const notified = useRef(new Set<string>());
  const [jobs, setJobs] = useState<readonly AvSeparationJob[]>([]);
  const [startingKeys, setStartingKeys] = useState<ReadonlySet<string>>(new Set());
  const [epoch, setEpoch] = useState(0);
  useEffect(() => {
    setJobs([]);
    if (!options.active || !isDesktopRuntime()) return;
    let disposed = false, timer: number | undefined;
    const poll = async () => {
      try {
        const receipts = await avSeparationClient.list(options.canvasId);
        if (disposed) return;
        setJobs(previous => previous.length === receipts.length && previous.every((job, index) => {
          const next = receipts[index];
          return next?.jobId === job.jobId && next.status === job.status && next.message === job.message && next.outputs.length === job.outputs.length;
        }) ? previous : receipts);
        for (const job of receipts) {
          if (avSeparationActive(job) || notified.current.has(job.jobId)) continue;
          if (job.status === "completed") {
            const source = current.current.resolveSource(job.sourceNodeKey);
            const matched = source && sameMediaReferenceTarget(source.target, job.source);
            if (matched) await current.current.deliver(job);
            if (disposed) return;
            await avSeparationClient.acknowledge(job.jobId, job.canvasId);
            if (matched) {
              if (job.outputs.length === 2) toast.success(job.message, { id: job.jobId });
              else toast.warning(job.message, { id: job.jobId, duration: 8000 });
            }
          } else {
            toast.error(job.message, { id: job.jobId, duration: 10000,
              ...(job.remoteId ? { description: `AI MediaKit 任务：${job.remoteId}` } : {}),
              ...(job.status === "interrupted" ? { action: { label: "重新读取", onClick: () => {
                void avSeparationClient.resume(job.jobId, job.canvasId).then(() => {
                  notified.current.delete(job.jobId); setEpoch(value => value + 1);
                }).catch(error => toast.error(backendErrorMessage(error)));
              } } } : {}) });
            if (job.status === "failed") await avSeparationClient.acknowledge(job.jobId, job.canvasId);
          }
          notified.current.add(job.jobId);
        }
        if (!disposed) timer = window.setTimeout(() => { void poll(); }, receipts.some(avSeparationActive) ? 1200 : 5000);
      } catch (error) {
        if (!disposed) {
          toast.error("读取音视频分离进度失败", { id: "av-separation-read", description: backendErrorMessage(error) });
          timer = window.setTimeout(() => { void poll(); }, 6000);
        }
      }
    };
    void poll();
    return () => { disposed = true; window.clearTimeout(timer); };
  }, [options.canvasId, options.active, epoch]);
  const start = useCallback(async (key: string, mode: AvSeparationMode) => {
    const context = current.current;
    const token = context.canvasId + ":" + key;
    if (starting.current.has(token)) return;
    starting.current.add(token); setStartingKeys(new Set(starting.current));
    try {
      const existing = await avSeparationClient.list(context.canvasId);
      const interrupted = existing.find(job => job.sourceNodeKey === key && job.status === "interrupted");
      if (interrupted) {
        if (interrupted.mode !== mode) throw new Error("该视频的分离任务读取中断，请选择原操作重新读取进度。");
        await avSeparationClient.resume(interrupted.jobId, interrupted.canvasId);
        notified.current.delete(interrupted.jobId);
        setEpoch(value => value + 1);
        toast.info("正在重新读取原分离任务进度…");
        return;
      }
      if (existing.some(job => job.sourceNodeKey === key && (avSeparationActive(job) || job.status === "unknown" || job.status === "interrupted")))
        throw new Error("该视频已有分离任务，请等待完成；回执不明时请先到 AI MediaKit 核对。");
      const source = context.resolveSource(key);
      if (!source) throw new Error("原视频已变化，请重新选择素材。");
      const provider = context.providers.find(p => p.provider.enabled && !p.provider.paused && p.provider.adapterId === "volcengine_mediakit_v1");
      if (mode !== "av" && !provider) throw new Error("请先在供应商设置中启用火山 AI MediaKit 连接。");
      const job = await avSeparationClient.start({ jobId: crypto.randomUUID(), canvasId: context.canvasId,
        sourceNodeKey: key, source: source.target, name: source.label, mode,
        ...(mode !== "av" && provider ? { providerId: provider.provider.id } : {}) });
      toast.info(mode === "av" ? "正在分离音视频（导出音轨与无声视频），请稍候…" : "人声分离处理中，请稍候…", { id: job.jobId });
      if (current.current.canvasId === context.canvasId) { setJobs(value => [...value, job]); setEpoch(value => value + 1); }
    } catch (error) { toast.error(backendErrorMessage(error), { duration: 10000 }); }
    finally { starting.current.delete(token); setStartingKeys(new Set(starting.current)); }
  }, []);
  const busyKeys = useMemo(() => {
    const keys = new Set(jobs.filter(avSeparationActive).map(job => job.sourceNodeKey));
    for (const token of startingKeys) if (token.startsWith(options.canvasId + ":")) keys.add(token.slice(options.canvasId.length + 1));
    return keys;
  }, [jobs, startingKeys, options.canvasId]);
  const unknownKeys = useMemo(() => new Set(jobs.filter(job => job.status === "unknown").map(job => job.sourceNodeKey)), [jobs]);
  return { start, busyKeys, unknownKeys };
}
