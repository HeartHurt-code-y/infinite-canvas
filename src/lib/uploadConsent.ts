import * as v from "valibot";

import { invokeDesktop, isDesktopRuntime } from "./ipc";

const consentSchema = v.object({
  allowed: v.boolean(),
  scope: v.picklist(["none", "project", "global"]),
  projectCount: v.number(),
});

export type UploadConsentStatus = v.InferOutput<typeof consentSchema>;

export function getUploadConsent(projectId?: string): Promise<UploadConsentStatus> {
  return invokeDesktop("desktop_upload_consent_status", consentSchema, {
    projectId: projectId ?? null,
  });
}

/** `project` 档位必须携带 projectId；`granted=false` 撤销对应全局档位。 */
export function setUploadConsent(
  scope: "project" | "global",
  granted: boolean,
  projectId?: string,
): Promise<UploadConsentStatus> {
  return invokeDesktop("desktop_upload_consent_set", consentSchema, {
    scope,
    granted,
    projectId: projectId ?? null,
  });
}

export function clearProjectUploadConsents(): Promise<UploadConsentStatus> {
  return invokeDesktop("desktop_upload_consent_clear_projects", consentSchema);
}

export interface UploadConsentFile {
  readonly displayName: string;
  readonly localPath?: string;
}

export interface UploadConsentPromptRequest {
  readonly id: string;
  readonly files: readonly UploadConsentFile[];
  readonly projectId?: string;
}

export type UploadConsentDecision = "deny" | "once" | "project" | "global";

interface QueuedUploadConsentRequest extends UploadConsentPromptRequest {
  readonly resolve: (allowed: boolean) => void;
}

const ONCE_GRANT_TTL_MS = 10 * 60 * 1000;
const onceGrants = new Map<string, number>();
const queue: QueuedUploadConsentRequest[] = [];
const listeners = new Set<() => void>();
let activeRequest: QueuedUploadConsentRequest | null = null;

function notifyPromptListeners(): void {
  for (const listener of listeners) listener();
}

export function subscribeUploadConsentPrompt(listener: () => void): () => void {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

export function getActiveUploadConsentPrompt(): UploadConsentPromptRequest | null {
  return activeRequest;
}

function grantOnce(files: readonly UploadConsentFile[]): void {
  const expiresAt = Date.now() + ONCE_GRANT_TTL_MS;
  for (const file of files) {
    const path = file.localPath?.trim();
    if (path) onceGrants.set(path, expiresAt);
  }
}

function consumeOnceGrant(files: readonly UploadConsentFile[]): boolean {
  if (files.length === 0) return false;
  const now = Date.now();
  for (const [path, expiresAt] of onceGrants) {
    if (expiresAt <= now) onceGrants.delete(path);
  }
  const paths = files.map((file) => file.localPath?.trim());
  if (paths.some((path) => !path)) return false;
  const concrete = paths.filter((path): path is string => Boolean(path));
  if (concrete.length === 0 || !concrete.every((path) => onceGrants.has(path))) return false;
  for (const path of concrete) onceGrants.delete(path);
  return true;
}

function enqueuePrompt(input: { readonly files: readonly UploadConsentFile[]; readonly projectId?: string }): Promise<boolean> {
  return new Promise<boolean>((resolve) => {
    const request: QueuedUploadConsentRequest = {
      id: crypto.randomUUID(),
      files: input.files,
      ...(input.projectId ? { projectId: input.projectId } : {}),
      resolve,
    };
    if (!activeRequest) {
      activeRequest = request;
      notifyPromptListeners();
    } else {
      queue.push(request);
    }
  });
}

/**
 * 发送本地文件给模型服务前的统一授权检查：
 * 1. 后端已记录全局/项目授权时直接放行；
 * 2. 命中「仅本次允许」的同路径授权时放行并消费；
 * 3. 否则进入全局授权弹窗队列等待用户选择。
 */
export async function ensureUploadConsent(input: {
  readonly files: readonly UploadConsentFile[];
  readonly projectId?: string;
}): Promise<boolean> {
  if (!isDesktopRuntime() || input.files.length === 0) return true;
  const projectId = input.projectId?.trim() || undefined;
  try {
    const status = await getUploadConsent(projectId);
    if (status.allowed) return true;
  } catch {
    // 读取失败时仍走弹窗，用户可选择仅本次或全局授权后重试。
  }
  if (consumeOnceGrant(input.files)) return true;
  return enqueuePrompt({ files: input.files, ...(projectId ? { projectId } : {}) });
}

export async function resolveActiveUploadConsent(
  decision: UploadConsentDecision,
): Promise<{ readonly allowed: boolean; readonly error?: unknown }> {
  const current = activeRequest;
  if (!current) return { allowed: false };
  let allowed = false;
  let error: unknown;
  try {
    if (decision === "once") {
      grantOnce(current.files);
      allowed = true;
    } else if (decision === "project") {
      if (!current.projectId) throw new Error("缺少项目标识，无法记录本项目授权");
      const status = await setUploadConsent("project", true, current.projectId);
      allowed = status.allowed;
    } else if (decision === "global") {
      const status = await setUploadConsent("global", true);
      allowed = status.allowed;
    }
  } catch (failure) {
    error = failure;
    allowed = false;
  }
  current.resolve(allowed);
  if (allowed && (decision === "global" || decision === "project")) {
    for (let index = queue.length - 1; index >= 0; index -= 1) {
      const queued = queue[index]!;
      if (decision === "global" || queued.projectId === current.projectId) {
        queue.splice(index, 1);
        queued.resolve(true);
      }
    }
  }
  activeRequest = queue.shift() ?? null;
  notifyPromptListeners();
  return error === undefined ? { allowed } : { allowed, error };
}

