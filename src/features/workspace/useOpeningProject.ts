import { useCallback, useEffect, useRef, useState } from "react";
import { backendErrorMessage, generationClient, type StartGenerationCommand } from "../../lib/backend";
import { openingProjectPath, pollOpeningVersion, readOpeningProject, writeOpeningProject,
  type OpeningProject, type OpeningReference, type OpeningTab, type OpeningVersion } from "./openingProject";
import type { NodeModelSelection } from "./workspaceModel";

const startingTasks = new Set<string>();

export function useOpeningProject(canvasId: string, nodeKey: string, sourceIdentity: string,
  imageSelection: NodeModelSelection, videoSelection: NodeModelSelection) {
  const [project, setProject] = useState<OpeningProject | null>(null);
  const [error, setError] = useState<string | null>(null);
  const current = useRef<OpeningProject | null>(null);
  const path = useRef("");
  const alive = useRef(true);
  useEffect(() => {
    let disposed = false;
    alive.current = true;
    const fallback: OpeningProject = { schema: "creative-opening", version: 1, sourceIdentity,
      title: "", framePath: null, originSec: 0, designPreset: "default", motionPreset: "default",
      blend: false, blendStart: 0, imageSelection, videoSelection, versions: [], selectedVersionId: null, tab: "design" };
    void openingProjectPath(canvasId, nodeKey, sourceIdentity).then(async file => {
      const saved = await readOpeningProject(file, fallback);
      if (!disposed) { path.current = file; current.current = saved; setProject(saved); }
    }).catch(failure => { if (!disposed) setError(backendErrorMessage(failure)); });
    return () => { disposed = true; alive.current = false; };
  }, [canvasId, nodeKey, sourceIdentity]);

  const commit = useCallback(async (change: Partial<OpeningProject> | ((value: OpeningProject) => OpeningProject)) => {
    if (!current.current || !path.current) throw new Error("片头工程尚未读取完成。");
    const next = typeof change === "function" ? change(current.current) : { ...current.current, ...change };
    current.current = next;
    if (alive.current) setProject(next);
    try { await writeOpeningProject(path.current, next); }
    catch (failure) { if (alive.current) setError(backendErrorMessage(failure)); throw failure; }
    return next;
  }, []);

  const refresh = useCallback(async () => {
    const versions = current.current?.versions.filter(v => v.taskId && (v.status === "pending" || v.status === "unknown")) ?? [];
    const results = await Promise.allSettled(versions.map(pollOpeningVersion));
    if (!alive.current) return;
    const updates = new Map<string, OpeningVersion>();
    let failure: string | null = null;
    results.forEach((result, i) => {
      if (result.status === "rejected") {
        const submitting = startingTasks.has(versions[i]?.taskId ?? "");
        if (!submitting) failure = "任务状态暂未读取成功，可重新查询。" + backendErrorMessage(result.reason);
      }
      else if (result.value !== versions[i]) updates.set(result.value.id, result.value);
    });
    setError(failure);
    if (updates.size) await commit(value => ({ ...value, versions: value.versions.map(v =>
      versions.includes(v) ? updates.get(v.id) ?? v : v) }));
  }, [commit]);
  const hasPending = project?.versions.some(v => v.status === "pending" || v.status === "unknown") ?? false;
  useEffect(() => {
    if (!hasPending) return;
    let disposed = false;
    let timer: ReturnType<typeof setTimeout>;
    const tick = async () => {
      try { await refresh(); } catch { /* Persistence errors are reported by commit. */ }
      if (!disposed) timer = setTimeout(() => { void tick(); }, 2200);
    };
    void tick();
    return () => { disposed = true; clearTimeout(timer); };
  }, [hasPending, refresh]);

  const start = useCallback(async (command: StartGenerationCommand, tab: OpeningTab, title: string, reference: OpeningReference, presetId: string) => {
    const taskId = command.clientTaskId;
    if (!taskId) throw new Error("片头任务缺少稳定身份。");
    const version: OpeningVersion = { id: crypto.randomUUID(), tab, title,
      name: tab === "design" ? "片名设计" : "文字动效", createdAt: Date.now(), status: "pending", taskId, command,
      originSec: reference.originSec, reference, presetId };
    // Save intent before IPC. Reopening only queries this ID; it never replays start().
    startingTasks.add(taskId);
    try {
      await commit(value => ({ ...value, versions: [...value.versions, version], selectedVersionId: version.id,
        ...(tab === "design" ? { designVersionId: version.id, motionReference: null } : {}) }));
      await generationClient.start(command);
    }
    catch (failure) {
      let next: OpeningVersion;
      try { next = await pollOpeningVersion(version); }
      catch (lookupFailure) {
        const notFound = typeof lookupFailure === "object" && lookupFailure !== null && "kind" in lookupFailure && lookupFailure.kind === "not_found";
        next = { ...version, status: notFound ? "failed" : "unknown", error: backendErrorMessage(failure) };
      }
      await commit(value => ({ ...value, versions: value.versions.map(v => v.id === version.id ? next : v) }));
      if (next.status === "failed") throw failure;
    } finally { startingTasks.delete(taskId); }
    return version.id;
  }, [commit]);
  return { project, commit, error, start, refresh, hasPending };
}
