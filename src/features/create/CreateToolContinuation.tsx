import { useContext, useEffect, useRef, useState } from "react";
import { ErrorAlert } from "../../components/ErrorAlert";
import { toMediaSrc, type MediaReferenceTarget } from "../../lib/backend";
import { decodeMediaReferenceTarget } from "../../lib/promptReferenceTarget";
import { clipJobActive, clipRenderClient, CLIP_JOB_LABEL, DEFAULT_CLIP_SETTINGS, type ClipRenderJob } from "../../lib/videoClipEditing";
import { videoPreparationClient } from "../../lib/videoPreparation";
import { CreateConversationCanvas } from "./createConversations";
import { CreateToolResultActions } from "./CreateToolResultActions";

export function continuationSource(request: unknown): MediaReferenceTarget | null {
  if (typeof request !== "object" || request == null || !("explicitMedia" in request) || !Array.isArray(request.explicitMedia)) return null;
  const target: unknown = request.explicitMedia[0]?.target;
  const node = typeof target === "object" && target != null && "canvasNodeKey" in target && typeof target.canvasNodeKey === "string"
    ? target.canvasNodeKey : "create-extension-source";
  const decoded = decodeMediaReferenceTarget(target, node);
  return decoded?.mediaType === "video" ? decoded : null;
}

const FORMATS = [["16:9", 16/9], ["9:16", 9/16], ["4:3", 4/3], ["3:4", 3/4], ["1:1", 1], ["21:9", 21/9]] as const;

export function CreateToolContinuation({ id, resultIndex, source }: {
  readonly id: string; readonly resultIndex: number; readonly source: MediaReferenceTarget;
}) {
  const canvasId = useContext(CreateConversationCanvas);
  const creating = useRef(false);
  const [busy, setBusy] = useState(false);
  const [refreshVersion, refreshAgain] = useState(0);
  const [render, setRender] = useState<ClipRenderJob>();
  const [error, setError] = useState<unknown>();
  useEffect(() => {
    let mounted = true;
    let timer: ReturnType<typeof setTimeout> | undefined;
    const refresh = async () => {
      try {
        const next = (await clipRenderClient.list(canvasId)).find(job => job.id === id);
        if (!mounted || !next) return;
        setRender(next);
        if (clipJobActive(next)) timer = setTimeout(() => void refresh(), 1200);
      } catch (failure) { if (mounted) setError(failure); }
    };
    void refresh();
    return () => { mounted = false; clearTimeout(timer); };
  }, [canvasId, id, refreshVersion]);

  const assemble = async () => {
    if (creating.current) return;
    creating.current = true; setBusy(true); setError(null);
    try {
      if (render && (render.status === "failed" || render.status === "interrupted")) {
        setRender(await clipRenderClient.resume(id));
      } else {
        const tail = { kind: "local_result", generationTaskId: id, resultIndex, mediaType: "video" } as const;
        const [original, continuation] = await Promise.all([videoPreparationClient.probe(source), videoPreparationClient.probe(tail)]);
        const ratio = original.width / original.height;
        const format = FORMATS.reduce((best, entry) => Math.abs(Math.log(entry[1]/ratio)) < Math.abs(Math.log(best[1]/ratio)) ? entry : best);
        const resolution = Math.min(original.width, original.height) >= 1000 ? "1080P" : Math.min(original.width, original.height) >= 700 ? "720P" : "480P";
        setRender(await clipRenderClient.start({ requestId: id, canvasId, sourceNodeId: `create-extension:${id}`,
          name: "视频延长成片", params: { aspectRatio: format[0], durationSeconds: 0, resolution },
          planner: null, settings: { ...DEFAULT_CLIP_SETTINGS, localOnly: true, subtitles: "hidden" },
          clips: [{ target: source, sourceIdentity: original.sourceIdentity, name: "原片", start: 0, end: original.durationSeconds, volume: 1, fade: false, caption: "" },
            { target: tail, sourceIdentity: continuation.sourceIdentity, name: "续写片段", start: 0, end: continuation.durationSeconds, volume: 1, fade: false, caption: "" }],
        }));
      }
    } catch (failure) { setError(failure); }
    finally { creating.current = false; setBusy(false); refreshAgain(version => version + 1); }
  };
  const active = render && clipJobActive(render);
  return <div className="create-tool-continuation">
    {!render?.outputPath && <button type="button" disabled={busy || active} onClick={() => void assemble()}>
      {busy ? "正在读取原片与续写片段…" : active ? CLIP_JOB_LABEL[render.status] : "拼接原片与续写片段"}
    </button>}
    {render?.outputPath && <><video src={toMediaSrc(render.outputPath)} controls playsInline aria-label="拼接后的续写成片" />
      <CreateToolResultActions src={toMediaSrc(render.outputPath)} path={render.outputPath} name="视频延长成片.mp4" label="下载拼接成片" /></>}
    {(error != null || render?.error) && <ErrorAlert error={error ?? render?.error} />}
  </div>;
}
