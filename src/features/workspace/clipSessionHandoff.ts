import type { ClipEdit, ClipTimelineSettings } from "../../lib/videoClipEditing";
import type { VideoClipParams } from "./videoClipModes";
import { clipTimelineLayout } from "./clipTimelineLayout";

/**
 * 剪辑器自动保存断点恢复（`resumable-session`）与外部时间线交接（`timeline-handoff`）
 */

export interface ClipResumableSession {
  readonly version: 1;
  readonly sessionKey: string;
  readonly name: string;
  readonly updatedAt: number;
  readonly clips: readonly ClipEdit[];
  readonly settings: ClipTimelineSettings;
  readonly params: VideoClipParams;
}

export interface ClipTimelineHandoffPayload {
  readonly protocol: "libtv-timeline-handoff/v1";
  readonly exportedAt: string;
  readonly projectName: string;
  readonly params: VideoClipParams;
  readonly totalDurationSeconds: number;
  readonly clips: readonly ClipEdit[];
  readonly settings: ClipTimelineSettings;
  readonly edl: string;
}

const RESUME_PREFIX = "libtv:clip-resumable-session:v1:";

function storageKey(sessionKey: string): string {
  return `${RESUME_PREFIX}${sessionKey}`;
}

export function saveResumableClipSession(session: ClipResumableSession): void {
  try {
    localStorage.setItem(storageKey(session.sessionKey), JSON.stringify(session));
  } catch {
    // ignore quota failures
  }
}

export function readResumableClipSession(sessionKey: string): ClipResumableSession | null {
  try {
    const raw = localStorage.getItem(storageKey(sessionKey));
    if (!raw) return null;
    const parsed = JSON.parse(raw) as Partial<ClipResumableSession>;
    if (parsed.version !== 1 || !Array.isArray(parsed.clips) || !parsed.settings || !parsed.params) {
      return null;
    }
    return parsed as ClipResumableSession;
  } catch {
    return null;
  }
}

export function clearResumableClipSession(sessionKey: string): void {
  try {
    localStorage.removeItem(storageKey(sessionKey));
  } catch {
    // ignore
  }
}

function toSmpteTimecode(seconds: number, fps = 30): string {
  const safe = Math.max(0, seconds);
  const totalFrames = Math.round(safe * fps);
  const frames = totalFrames % fps;
  const totalSec = Math.floor(totalFrames / fps);
  const sec = totalSec % 60;
  const min = Math.floor(totalSec / 60) % 60;
  const hr = Math.floor(totalSec / 3600);
  const pad = (n: number) => String(n).padStart(2, "0");
  return `${pad(hr)}:${pad(min)}:${pad(sec)}:${pad(frames)}`;
}

/** 生成标准 CMX 3600 EDL，供 DaVinci Resolve / Premiere / 外部剪辑器直接导入交接 */
export function buildTimelineEdl(name: string, clips: readonly ClipEdit[], fps = 30): string {
  const layout = clipTimelineLayout(clips);
  const lines = [`TITLE: ${name || "INFINITE_CANVAS_TIMELINE"}`, "FCM: NON-DROP FRAME", ""];
  layout.forEach((item, index) => {
    const editNo = String(index + 1).padStart(3, "0");
    const reel = `C${String(index + 1).padStart(3, "0")}`;
    const trans = item.clip.transition ? `D    ${String(Math.round(item.clip.transition.seconds * fps)).padStart(3, "0")}` : "C        ";
    const srcIn = toSmpteTimecode(item.clip.start, fps);
    const srcOut = toSmpteTimecode(item.clip.end, fps);
    const recIn = toSmpteTimecode(item.start, fps);
    const recOut = toSmpteTimecode(item.end, fps);
    lines.push(`${editNo}  ${reel}     V     ${trans} ${srcIn} ${srcOut} ${recIn} ${recOut}`);
    lines.push(`* FROM CLIP NAME: ${item.clip.name}`);
    if (item.clip.transition) {
      lines.push(`* TRANSITION KIND: ${item.clip.transition.kind} (${item.clip.transition.seconds}s)`);
    }
    if (item.clip.caption.trim()) {
      lines.push(`* COMMENT: ${item.clip.caption.replace(/\r?\n/g, " ")}`);
    }
    lines.push("");
  });
  return lines.join("\n");
}

export function buildTimelineHandoffPayload(
  projectName: string,
  params: VideoClipParams,
  clips: readonly ClipEdit[],
  settings: ClipTimelineSettings,
): ClipTimelineHandoffPayload {
  const layout = clipTimelineLayout(clips);
  const totalDurationSeconds = layout.at(-1)?.end ?? 0;
  return {
    protocol: "libtv-timeline-handoff/v1",
    exportedAt: new Date().toISOString(),
    projectName,
    params,
    totalDurationSeconds,
    clips,
    settings,
    edl: buildTimelineEdl(projectName, clips),
  };
}

export function dispatchTimelineHandoffEvent(payload: ClipTimelineHandoffPayload): void {
  window.dispatchEvent(new CustomEvent<ClipTimelineHandoffPayload>("libtv:timeline-handoff", { detail: payload }));
}
