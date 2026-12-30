import { useSyncExternalStore } from "react";

/** 对齐 LibTV `product-tabs` 与首页卡片封面左上角的实时会话状态枚举。 */
export type ProjectSessionStatus = "running" | "waiting" | "completed";

export interface ProjectSessionMeta {
  readonly status: ProjectSessionStatus;
  readonly updatedAt: number;
}

const sessionMap = new Map<string, ProjectSessionMeta>();
let snapshot: ReadonlyMap<string, ProjectSessionStatus> = new Map();
const listeners = new Set<() => void>();

function rebuildSnapshot(): void {
  const next = new Map<string, ProjectSessionStatus>();
  for (const [id, meta] of sessionMap.entries()) {
    next.set(id, meta.status);
  }
  snapshot = next;
  listeners.forEach((listener) => listener());
}

export function setProjectSessionStatus(canvasId: string, status: ProjectSessionStatus | null): void {
  if (!canvasId) return;
  const current = sessionMap.get(canvasId);
  if (status === null) {
    if (!current) return;
    sessionMap.delete(canvasId);
    rebuildSnapshot();
    return;
  }
  if (current?.status === status) return;
  sessionMap.set(canvasId, { status, updatedAt: Date.now() });
  rebuildSnapshot();
}

export function clearCompletedProjectSession(canvasId: string): void {
  if (!canvasId) return;
  if (sessionMap.get(canvasId)?.status === "completed") {
    sessionMap.delete(canvasId);
    rebuildSnapshot();
  }
}

export function getProjectSessionStates(): ReadonlyMap<string, ProjectSessionStatus> {
  return snapshot;
}

function subscribe(listener: () => void): () => void {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

export function useProjectSessionStates(): ReadonlyMap<string, ProjectSessionStatus> {
  return useSyncExternalStore(subscribe, getProjectSessionStates, getProjectSessionStates);
}

export const PROJECT_SESSION_LABELS: Readonly<Record<ProjectSessionStatus, string>> = {
  running: "执行中",
  waiting: "待确认",
  completed: "已完成",
};
