import * as v from "valibot";
import { isDesktopRuntime } from "../../lib/backend";
import { invokeDesktop as invokeDesktopWithSchema } from "../../lib/ipc";

function invokeDesktop<T>(command: string, args?: Record<string, unknown>): Promise<T> {
  return invokeDesktopWithSchema(command, v.unknown(), args) as Promise<T>;
}

// ============================================================================
// 统一 AG-UI 流式事件协议（对齐 LibTV 394213 & local_acp_events）
// ============================================================================

export type AguiEventType =
  | "RUN_STARTED"
  | "RUN_FINISHED"
  | "RUN_ERROR"
  | "STEP_STARTED"
  | "STEP_FINISHED"
  | "THINKING_START"
  | "THINKING_END"
  | "THINKING_TEXT_MESSAGE_START"
  | "THINKING_TEXT_MESSAGE_CONTENT"
  | "THINKING_TEXT_MESSAGE_END"
  | "REASONING_MESSAGE_START"
  | "REASONING_MESSAGE_CONTENT"
  | "REASONING_MESSAGE_CHUNK"
  | "REASONING_MESSAGE_END"
  | "TEXT_MESSAGE_START"
  | "TEXT_MESSAGE_CONTENT"
  | "TEXT_MESSAGE_CHUNK"
  | "TEXT_MESSAGE_END"
  | "TOOL_CALL_START"
  | "TOOL_CALL_ARGS"
  | "TOOL_CALL_CHUNK"
  | "TOOL_CALL_END"
  | "TOOL_CALL_RESULT"
  | "STATE_SNAPSHOT"
  | "STATE_DELTA"
  | "MESSAGES_SNAPSHOT"
  | "ACTIVITY_SNAPSHOT"
  | "ACTIVITY_DELTA";

export interface AguiEventEnvelope {
  readonly id: string;
  readonly sessionId: string;
  readonly runId: string;
  readonly type: AguiEventType;
  readonly timestamp: number;
  readonly payload: Readonly<Record<string, unknown>>;
}

export type AgentRunStatus =
  | "idle"
  | "pending"
  | "dispatching"
  | "running"
  | "awaiting_user"
  | "resuming"
  | "cancelling"
  | "completed"
  | "failed"
  | "cancelled"
  | "interrupted";

export interface AgentSessionRecord {
  readonly sessionId: string;
  readonly canvasId: string;
  readonly name: string;
  readonly executionMode: "local" | "cloud";
  readonly approvalMode: "ask_for_approval" | "auto";
  readonly dryRunIntent: boolean;
  readonly latestSeq: number;
  readonly latestLocalSeq: number;
  readonly currentRunId?: string | null;
  readonly runStatus: AgentRunStatus;
  readonly createdAt: number;
  readonly updatedAt: number;
}

export interface AgentQueuedCommandRecord {
  readonly commandId: string;
  readonly sessionId: string;
  readonly sourceId: string;
  readonly messageId: string;
  readonly runId?: string | null;
  readonly text: string;
  readonly displayContent: string;
  readonly modelText?: string | null;
  readonly delivery: "stream" | "rendered";
  readonly origin: "steer" | "busy_turn_fallback";
  readonly state:
    | "pending"
    | "dispatching"
    | "accepted"
    | "consumed"
    | "recoverable"
    | "outcome_unknown"
    | "cancelled";
  readonly createdAt: number;
  readonly updatedAt: number;
  readonly requestJson: string;
}

export interface AgentProjectPermissionRecord {
  readonly canvasId: string;
  readonly policy: "ask" | "full_access";
  readonly allowFiles: boolean;
  readonly allowTerminal: boolean;
  readonly allowInternet: boolean;
  readonly budgetThreshold: number;
  readonly budgetSpent: number;
  readonly updatedAt: number;
}

export interface AgentCompactionResult {
  readonly sessionId: string;
  readonly compactedCount: number;
  readonly remainingCount: number;
  readonly summaryMessageId: string;
  readonly compactedAt: number;
}

export interface ApplyPatchResult {
  readonly path: string;
  readonly bytesWritten: number;
  readonly appliedHunks: number;
  readonly sha256: string;
}

export interface DetectedSceneCut {
  readonly index: number;
  readonly timestampSec: number;
  readonly framePath: string;
}

export interface DetectScenesResult {
  readonly videoPath: string;
  readonly outputDir: string;
  readonly threshold: number;
  readonly scenes: readonly DetectedSceneCut[];
}

export interface AddSubtitleResult {
  readonly outputPath: string;
  readonly srtPath: string;
  readonly cueCount: number;
}

export interface AgentClarificationQuestion {
  readonly id: string;
  readonly title: string;
  readonly description?: string;
  readonly required?: boolean;
  readonly multiSelect?: boolean;
  readonly options: readonly string[];
  readonly allowCustom?: boolean;
}

export const DESKTOP_AGENT_HOT_PRESETS = [
  {
    id: "preset-local-script",
    title: "读本地剧本生成分镜",
    prompt: "读取我本地文件夹的剧本，理解剧情后给我生成分镜视频",
    tag: "本地目录",
  },
  {
    id: "preset-inspiration",
    title: "浏览器找灵感图",
    prompt: "我正在做一个悬疑风格短片，请在热门的灵感图网站中，帮我找10张参考图",
    tag: "灵感采集",
  },
  {
    id: "preset-feishu-storyboard",
    title: "打开飞书分镜表生视频",
    prompt: "我提供一个飞书分镜表，请你帮我生成视频（如果未安装飞书 CLI，请你帮我安装并连接）",
    tag: "飞书 CLI",
  },
  {
    id: "preset-batch-ffmpeg",
    title: "批量剪辑处理视频",
    prompt: "我提供一批视频素材，帮我做剪辑、截取、合并或者压缩视频（使用FFmpeg视频处理工具）",
    tag: "FFmpeg",
  },
  {
    id: "preset-blender-previz",
    title: "用 Blender 做预演",
    prompt: "请结合本地 Blender 环境，帮我搭建一段三维镜头预演并导出参考画面",
    tag: "Blender",
  },
] as const;

const PERMISSION_STORAGE_PREFIX = "libtv:agentProjectPermission:v1:";
const QUEUE_STORAGE_PREFIX = "libtv:agentCommandQueue:v1:";

function defaultPermission(canvasId: string): AgentProjectPermissionRecord {
  return {
    canvasId,
    policy: "ask",
    allowFiles: true,
    allowTerminal: false,
    allowInternet: true,
    budgetThreshold: 0,
    budgetSpent: 0,
    updatedAt: 0,
  };
}

function readLocalStorageJson<T>(key: string, fallback: T): T {
  try {
    const raw = localStorage.getItem(key);
    return raw ? (JSON.parse(raw) as T) : fallback;
  } catch {
    return fallback;
  }
}

function writeLocalStorageJson(key: string, value: unknown) {
  try {
    localStorage.setItem(key, JSON.stringify(value));
  } catch {
    // 忽略浏览器配额异常
  }
}

export async function listAgentSessions(canvasId: string): Promise<readonly AgentSessionRecord[]> {
  if (!isDesktopRuntime()) return [];
  return invokeDesktop<AgentSessionRecord[]>("desktop_agent_session_list", { canvasId });
}

export async function upsertAgentSession(input: {
  readonly sessionId?: string;
  readonly canvasId: string;
  readonly name?: string;
  readonly executionMode?: "local" | "cloud";
  readonly approvalMode?: "ask_for_approval" | "auto";
  readonly dryRunIntent?: boolean;
  readonly runStatus?: AgentRunStatus;
  readonly currentRunId?: string | null;
}): Promise<AgentSessionRecord | null> {
  if (!isDesktopRuntime()) return null;
  return invokeDesktop<AgentSessionRecord>("desktop_agent_session_upsert", { input });
}

export async function deleteAgentSession(sessionId: string): Promise<boolean> {
  if (!isDesktopRuntime()) return false;
  return invokeDesktop<boolean>("desktop_agent_session_delete", { sessionId });
}

export async function appendAgentMessage(input: {
  readonly sessionId: string;
  readonly canvasId?: string;
  readonly recordKind: "complete_message" | "agui_event";
  readonly messageId?: string;
  readonly runId: string;
  readonly role?: "user" | "assistant" | "tool" | "activity";
  readonly contentJson: string;
  readonly toolCallsJson?: string;
  readonly toolCallId?: string;
  readonly eventType?: AguiEventType;
  readonly projectToContext?: boolean;
}): Promise<void> {
  if (!isDesktopRuntime()) return;
  await invokeDesktop("desktop_agent_message_append", { input }).catch(() => undefined);
}

export async function recordAgentAcpEvent(input: {
  readonly sessionId: string;
  readonly canvasId?: string;
  readonly runId: string;
  readonly connectionId: string;
  readonly streamKey: string;
  readonly eventType: AguiEventType;
  readonly envelopeJson: string;
}): Promise<void> {
  if (!isDesktopRuntime()) return;
  await invokeDesktop("desktop_agent_acp_append", { input }).catch(() => undefined);
}

export async function listQueuedCommands(sessionId: string): Promise<readonly AgentQueuedCommandRecord[]> {
  if (!isDesktopRuntime()) {
    return readLocalStorageJson<AgentQueuedCommandRecord[]>(QUEUE_STORAGE_PREFIX + sessionId, []).filter(
      (item) => item.state === "pending" || item.state === "recoverable",
    );
  }
  return invokeDesktop<AgentQueuedCommandRecord[]>("desktop_agent_queue_list", { sessionId });
}

export async function stageQueuedCommand(input: {
  readonly sessionId: string;
  readonly canvasId?: string;
  readonly text: string;
  readonly displayContent?: string;
  readonly modelText?: string;
  readonly delivery?: "stream" | "rendered";
  readonly origin?: "steer" | "busy_turn_fallback";
  readonly requestJson?: string;
}): Promise<AgentQueuedCommandRecord> {
  if (!isDesktopRuntime()) {
    const now = Date.now();
    const record: AgentQueuedCommandRecord = {
      commandId: `cmd_${now}_${Math.random().toString(36).slice(2, 8)}`,
      sessionId: input.sessionId,
      sourceId: `src_${now}`,
      messageId: `qmsg_${now}`,
      runId: null,
      text: input.text.trim(),
      displayContent: (input.displayContent ?? input.text).trim(),
      modelText: input.modelText ?? null,
      delivery: input.delivery ?? "rendered",
      origin: input.origin ?? "busy_turn_fallback",
      state: "pending",
      createdAt: now,
      updatedAt: now,
      requestJson: input.requestJson ?? "{}",
    };
    const existing = readLocalStorageJson<AgentQueuedCommandRecord[]>(QUEUE_STORAGE_PREFIX + input.sessionId, []);
    writeLocalStorageJson(QUEUE_STORAGE_PREFIX + input.sessionId, [...existing, record]);
    return record;
  }
  return invokeDesktop<AgentQueuedCommandRecord>("desktop_agent_queue_stage", { input });
}

export async function operateQueuedCommand(
  sessionId: string,
  input: {
    readonly commandId: string;
    readonly action: "consume" | "cancel" | "steer" | "recover" | "edit";
    readonly runId?: string;
    readonly text?: string;
  },
): Promise<boolean> {
  if (!isDesktopRuntime()) {
    const existing = readLocalStorageJson<AgentQueuedCommandRecord[]>(QUEUE_STORAGE_PREFIX + sessionId, []);
    const next = existing.map((item) => {
      if (item.commandId !== input.commandId) return item;
      if (input.action === "consume") return { ...item, state: "consumed" as const, runId: input.runId ?? `run_${Date.now()}` };
      if (input.action === "cancel") return { ...item, state: "cancelled" as const };
      if (input.action === "steer") return { ...item, origin: "steer" as const };
      if (input.action === "recover") return { ...item, state: "pending" as const };
      if (input.action === "edit" && input.text?.trim()) {
        return { ...item, text: input.text.trim(), displayContent: input.text.trim() };
      }
      return item;
    });
    writeLocalStorageJson(QUEUE_STORAGE_PREFIX + sessionId, next);
    return true;
  }
  return invokeDesktop<boolean>("desktop_agent_queue_operate", { input });
}

export async function compactAgentSession(input: {
  readonly sessionId: string;
  readonly canvasId?: string;
  readonly summaryText: string;
  readonly keepRecent?: number;
}): Promise<AgentCompactionResult> {
  if (!isDesktopRuntime()) {
    return {
      sessionId: input.sessionId,
      compactedCount: 0,
      remainingCount: input.keepRecent ?? 6,
      summaryMessageId: `compact_${Date.now()}`,
      compactedAt: Date.now(),
    };
  }
  return invokeDesktop<AgentCompactionResult>("desktop_agent_session_compact", input);
}

export async function getAgentProjectPermission(canvasId: string): Promise<AgentProjectPermissionRecord> {
  if (!isDesktopRuntime()) {
    return readLocalStorageJson(PERMISSION_STORAGE_PREFIX + canvasId, defaultPermission(canvasId));
  }
  return invokeDesktop<AgentProjectPermissionRecord>("desktop_agent_permission_get", { canvasId });
}

export async function setAgentProjectPermission(input: {
  readonly canvasId: string;
  readonly policy?: "ask" | "full_access";
  readonly allowFiles?: boolean;
  readonly allowTerminal?: boolean;
  readonly allowInternet?: boolean;
  readonly budgetThreshold?: number;
  readonly budgetSpentDelta?: number;
}): Promise<AgentProjectPermissionRecord> {
  if (!isDesktopRuntime()) {
    const prev = await getAgentProjectPermission(input.canvasId);
    const next: AgentProjectPermissionRecord = {
      ...prev,
      policy: input.policy ?? prev.policy,
      allowFiles: input.allowFiles ?? prev.allowFiles,
      allowTerminal: input.allowTerminal ?? prev.allowTerminal,
      allowInternet: input.allowInternet ?? prev.allowInternet,
      budgetThreshold: input.budgetThreshold ?? prev.budgetThreshold,
      budgetSpent: Math.max(0, prev.budgetSpent + (input.budgetSpentDelta ?? 0)),
      updatedAt: Date.now(),
    };
    writeLocalStorageJson(PERMISSION_STORAGE_PREFIX + input.canvasId, next);
    return next;
  }
  return invokeDesktop<AgentProjectPermissionRecord>("desktop_agent_permission_set", { input });
}

export async function applyLocalPatch(request: {
  readonly path: string;
  readonly mode?: "patch" | "create" | "overwrite";
  readonly content?: string;
  readonly hunks?: readonly { readonly target: string; readonly replacement: string; readonly replaceAll?: boolean }[];
}): Promise<ApplyPatchResult> {
  return invokeDesktop<ApplyPatchResult>("desktop_agent_apply_patch", { request });
}

export async function detectVideoScenes(params: {
  readonly videoPath: string;
  readonly threshold?: number;
  readonly maxFrames?: number;
}): Promise<DetectScenesResult> {
  return invokeDesktop<DetectScenesResult>("desktop_agent_detect_scenes", params);
}

export async function addVideoSubtitle(params: {
  readonly videoPath: string;
  readonly cues: readonly { readonly startSec: number; readonly endSec: number; readonly text: string }[];
  readonly srtPath?: string;
}): Promise<AddSubtitleResult> {
  return invokeDesktop<AddSubtitleResult>("desktop_agent_add_subtitle", params);
}

/** 拆分模型流式或终态文本中的 `<think>` / `<thinking>` 推理段与正文 */
export function splitReasoningAndContent(raw: string): { readonly reasoning: string; readonly answer: string } {
  const source = raw.trim();
  if (!source) return { reasoning: "", answer: "" };
  const blocks: string[] = [];
  const answer = source
    .replace(/<(?:think|thinking|reasoning)>([\s\S]*?)<\/(?:think|thinking|reasoning)>/gi, (_, inner: string) => {
      const cleaned = inner.trim();
      if (cleaned) blocks.push(cleaned);
      return "";
    })
    .trim();
  // 处理流式未闭合的 `<think>` 块
  const unclosedMatch = answer.match(/<(?:think|thinking|reasoning)>([\s\S]*)$/i);
  if (unclosedMatch) {
    const partial = (unclosedMatch[1] ?? "").trim();
    if (partial) blocks.push(partial);
    return {
      reasoning: blocks.join("\n\n"),
      answer: answer.slice(0, unclosedMatch.index).trim(),
    };
  }
  return { reasoning: blocks.join("\n\n"), answer };
}

/** 将会话历史导出为标准 Markdown 以便分享/复制 */
export function formatThreadAsShareMarkdown(
  title: string,
  turns: readonly { readonly input: string; readonly reply?: string; readonly createdAt?: number }[],
): string {
  const lines = [`# ${title}`, ""];
  turns.forEach((turn, idx) => {
    lines.push(`## 第 ${idx + 1} 轮`);
    lines.push(`**用户**：${turn.input.trim()}`);
    if (turn.reply?.trim()) {
      lines.push("");
      lines.push(`**创作 Agent**：\n${turn.reply.trim()}`);
    }
    lines.push("");
  });
  return lines.join("\n").trim();
}
