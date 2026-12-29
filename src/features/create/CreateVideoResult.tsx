import { useRef, useState } from "react";
import {
  backendErrorMessage, resumeGenerationResult, toMediaSrc, verifyLocalGenerationResult,
} from "../../lib/backend";
import type { CreateResultItem } from "./useCreateSession";
import "./CreateVideoResult.css";

type VideoResult = Pick<CreateResultItem, "taskId" | "resultIndex" | "saveStatus" | "finalPath" | "error">;

const videoSaveLabels: Readonly<Record<string, string>> = {
  pending: "等待保存视频",
  writing: "正在保存视频…",
  failed: "视频保存失败",
  interrupted: "视频保存中断",
  local_missing: "本地视频文件已丢失",
  conflict: "本地视频文件与原产物不一致",
};

/** Generated videos play from the saved result. Supplier links belong to the downloader. */
export function useCreateVideoResult(result: VideoResult | undefined) {
  const [failedSource, setFailedSource] = useState<string | null>(null);
  const [attempt, setAttempt] = useState<{ identity: string; version: number; error?: unknown }>();
  const [busy, setBusy] = useState(false);
  const inFlight = useRef(false);
  const identity = result ? `${result.taskId}:${result.resultIndex}` : "";
  const currentAttempt = attempt?.identity === identity ? attempt : undefined;
  const localPath = result?.saveStatus === "succeeded" ? result.finalPath : null;
  const version = currentAttempt?.version ?? 0;
  const url = localPath ? toMediaSrc(localPath) : null;
  const source = url && version ? `${url}?reload=${version}` : url;
  const unreadable = source !== null && source === failedSource;
  const status = result?.saveStatus ?? "";
  const saving = status === "pending" || status === "writing";
  const recoverable = status === "succeeded" && !localPath
    || ["failed", "interrupted", "local_missing", "conflict"].includes(status);

  async function recover() {
    if (!result || inFlight.current) return;
    const key = { taskId: result.taskId, resultIndex: result.resultIndex };
    inFlight.current = true;
    setBusy(true);
    setAttempt({ identity, version });
    try {
      const checked = status === "succeeded" ? await verifyLocalGenerationResult(key) : result;
      const saved = checked.saveStatus === "succeeded" ? checked : await resumeGenerationResult(key);
      const error = saved.saveStatus === "succeeded" ? undefined : saved.error ?? new Error("无法恢复视频文件");
      setAttempt({ identity, version: version + 1, error });
    } catch (error) {
      setAttempt({ identity, version, error });
    } finally {
      inFlight.current = false;
      setBusy(false);
    }
  }

  return {
    src: unreadable || busy ? null : source,
    localPath: status === "succeeded" && !busy && !unreadable ? localPath : null,
    onError: () => { if (source) setFailedSource(source); },
    busy,
    saving,
    message: busy ? "正在恢复视频…" : unreadable ? "无法读取或播放本地视频" :
      videoSaveLabels[status] ?? "视频文件不可用",
    error: currentAttempt?.error ?? (unreadable ? null : result?.error),
    recover: !busy && (unreadable || recoverable) ? recover : undefined,
  };
}

export function CreateVideoResultStatus({ video, onPreview }: {
  readonly video: ReturnType<typeof useCreateVideoResult>;
  readonly onPreview?: ((trigger: HTMLElement) => void) | undefined;
}) {
  return <div className="create-video-result-status">
    <span role={video.busy || video.saving ? "status" : undefined}>{video.message}</span>
    {video.error != null ? <small title={backendErrorMessage(video.error)}>{backendErrorMessage(video.error)}</small> : null}
    {video.recover || onPreview ? <div className="create-video-result-status__actions">
      {video.recover ? <button type="button" onClick={() => void video.recover?.()}>恢复原视频</button> : null}
      {onPreview ? <button type="button" onClick={event => onPreview(event.currentTarget)}>查看详情</button> : null}
    </div> : null}
  </div>;
}
