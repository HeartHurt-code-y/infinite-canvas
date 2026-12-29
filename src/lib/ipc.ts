import { invoke } from "@tauri-apps/api/core";
import { emit, listen } from "@tauri-apps/api/event";
import {
  debug as pluginLogDebug,
  error as pluginLogError,
  info as pluginLogInfo,
  warn as pluginLogWarn,
} from "@tauri-apps/plugin-log";
import * as v from "valibot";

/**
 * 桌面 IPC 的唯一收口：整个前端只有这个文件直接调用 Tauri 的 `invoke` / `listen`。
 *
 * 所有命令调用必须走 `invokeDesktop` / `invokeDesktopVoid`——它们统一做三件事：
 * 1. 桌面运行时守卫：浏览器预览里直接抛出人话错误，而不是底层 internals 报错；
 * 2. 契约校验：后端返回值用 valibot schema 验证，违约时抛 `BackendContractError`
 *    （原始 payload 有意不进错误对象，防止供应商响应里的密钥经日志外泄）；
 * 3. 事件订阅走 `subscribeBackendEvent`，同样是「解析 + 失败只记日志不炸业务」。
 *
 * 业务模块不要再 `import { invoke } from "@tauri-apps/api/core"`；绕过这里等于
 * 绕过运行时守卫与契约校验（review 记录里 commerceSources 等零校验直连即前车之鉴）。
 */

export function isDesktopRuntime(): boolean {
  return typeof window !== "undefined" && "__TAURI_INTERNALS__" in window;
}

class DesktopInvocationError extends Error {
  readonly kind = "desktop";
  readonly details: { readonly command: string; readonly runtime: "browser-preview" };

  constructor(command: string) {
    super("该连接操作只能在桌面应用中执行。");
    this.name = "DesktopInvocationError";
    this.details = { command, runtime: "browser-preview" };
  }
}

export interface BackendContractIssue {
  readonly path: string;
  readonly message: string;
}

/**
 * Raised when a successful Tauri invocation returns a payload that violates the
 * frontend/backend contract. The raw payload is deliberately omitted so secrets
 * and provider responses cannot leak into logs through error formatting.
 */
export class BackendContractError extends Error {
  readonly kind = "backend-contract";
  readonly details: {
    readonly command: string;
    readonly issues: readonly BackendContractIssue[];
  };

  constructor(command: string, issues: readonly BackendContractIssue[]) {
    const summary = issues
      .slice(0, 3)
      .map((issue) => `${issue.path || "<root>"}: ${issue.message}`)
      .join("; ");
    super(`桌面后端返回了不符合契约的数据（${command}）：${summary}`);
    this.name = "BackendContractError";
    this.details = { command, issues };
  }
}

export function parseBackendPayload<TSchema extends v.GenericSchema>(
  command: string,
  schema: TSchema,
  payload: unknown,
): v.InferOutput<TSchema> {
  const result = v.safeParse(schema, payload);
  if (result.success) return result.output;
  throw new BackendContractError(
    command,
    result.issues.map((issue) => ({
      path: v.getDotPath(issue) ?? "",
      message: issue.message,
    })),
  );
}

export async function invokeDesktop<TSchema extends v.GenericSchema>(
  command: string,
  schema: TSchema,
  args?: Record<string, unknown>,
): Promise<v.InferOutput<TSchema>> {
  if (!isDesktopRuntime()) {
    throw new DesktopInvocationError(command);
  }
  // 无参数命令保持 `invoke(command)` 的一元调用形态，不传 undefined 占位。
  try {
    const payload =
      args === undefined ? await invoke<unknown>(command) : await invoke<unknown>(command, args);
    return parseBackendPayload(command, schema, payload);
  } catch (error) {
    frontendLog("error", `桌面命令失败（${command}）：${formatCompactLogError(error)}`);
    throw error;
  }
}

export async function invokeDesktopVoid(
  command: string,
  args?: Record<string, unknown>,
): Promise<void> {
  await invokeDesktop(command, v.unknown(), args);
}

export async function notifyDesktop(eventName: string, payload: string): Promise<void> {
  if (!isDesktopRuntime()) return;
  try {
    await emit(eventName, payload);
  } catch (error) {
    frontendLog("warn", `桌面事件发送失败（${eventName}）：${formatCompactLogError(error)}`);
  }
}

/**
 * 订阅一个后端事件：payload 过 schema 校验后交给处理器；解析失败只记日志，
 * 不把异常抛进 Tauri 的事件回调（那里无人接住，只会变成未处理异常）。
 * 返回值是同步的退订函数，订阅本身失败时退化为空操作。
 */
export function subscribeBackendEvent<TSchema extends v.GenericSchema>(
  eventName: string,
  schema: TSchema,
  onPayload: (payload: v.InferOutput<TSchema>) => void,
): () => void {
  if (!isDesktopRuntime()) return () => undefined;
  const unlistenPromise = listen(eventName, (event) => {
    try {
      const payload = parseBackendPayload(`event:${eventName}`, schema, event.payload);
      onPayload(payload);
    } catch (error) {
      frontendLog(
        "error",
        `后端事件解析失败（event:${eventName.replaceAll("-", "_")}）：${formatCompactLogError(error)}`,
      );
    }
  });
  return () => {
    void unlistenPromise.then(
      (unlisten) => unlisten(),
      () => undefined,
    );
  };
}

export type FrontendLogLevel = "debug" | "info" | "warn" | "error";

let cachedWindowTag: string | null = null;

function currentWindowTag(): string {
  if (cachedWindowTag !== null) return cachedWindowTag;
  if (typeof window === "undefined") {
    cachedWindowTag = "[win:ssr]";
    return cachedWindowTag;
  }
  const path = window.location?.pathname ?? "";
  const search = window.location?.search ?? "";
  cachedWindowTag =
    path.endsWith("/create.html") || search.includes("view=create") ? "[win:create]" : "[win:main]";
  return cachedWindowTag;
}

function isDevConsoleMirrorEnabled(): boolean {
  if (typeof window === "undefined") return false;
  const host = window.location?.hostname ?? "";
  return host === "localhost" || host === "127.0.0.1";
}

function emitToConsole(level: FrontendLogLevel, message: string): void {
  /* eslint-disable no-console */
  if (level === "error") {
    console.error(message);
  } else if (level === "warn") {
    console.warn(message);
  } else if (level === "debug") {
    console.debug(message);
  } else {
    console.info(message);
  }
  /* eslint-enable no-console */
}

/**
 * 前端结构化日志：桌面运行时通过静态导入的 tauri-plugin-log 写入与后端一致的日志文件
 * （保持调用栈完整、附带窗口标签，开发态同步镜像到 DevTools 控制台）；
 * 浏览器/测试环境回退到 console。日志写入失败永远静默，不影响业务流程。
 */
export function frontendLog(level: FrontendLogLevel, message: string): void {
  const tagged = `${currentWindowTag()} ${message}`;
  if (isDesktopRuntime()) {
    if (isDevConsoleMirrorEnabled()) {
      emitToConsole(level, tagged);
    }
    const pending =
      level === "error"
        ? pluginLogError(tagged)
        : level === "warn"
          ? pluginLogWarn(tagged)
          : level === "debug"
            ? pluginLogDebug(tagged)
            : pluginLogInfo(tagged);
    void pending.catch(() => undefined);
    return;
  }
  // Tauri log 插件不可用（如纯浏览器调试）时的兜底输出，console 在此为有意降级。
  emitToConsole(level, tagged);
}

function formatCompactLogError(error: unknown): string {
  if (typeof error === "string") return error;
  if (error instanceof Error) {
    try {
      return JSON.stringify({
        ...error,
        name: error.name,
        message: error.message,
        stack: error.stack,
      });
    } catch {
      return `${error.name}: ${error.message}${error.stack ? `\n${error.stack}` : ""}`;
    }
  }
  try {
    return JSON.stringify(error);
  } catch {
    return String(error);
  }
}

export function formatRawBackendError(error: unknown): string {
  if (typeof error === "string") return error;
  if (error instanceof Error) {
    return JSON.stringify(
      { ...error, name: error.name, message: error.message, stack: error.stack },
      null,
      2,
    );
  }
  try {
    return JSON.stringify(error, null, 2);
  } catch {
    return String(error);
  }
}
