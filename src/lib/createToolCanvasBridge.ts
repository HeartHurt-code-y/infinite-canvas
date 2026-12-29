import { emitTo, listen } from "@tauri-apps/api/event";
import { getCurrentWebviewWindow } from "@tauri-apps/api/webviewWindow";
import { invokeDesktopVoid } from "./ipc";

export type CreateToolCanvasResult =
  | { readonly kind: "text"; readonly text: string }
  | { readonly kind: "media"; readonly path: string };

type OpenCanvas = { readonly kind: "open"; readonly canvasId: string };
type CanvasAction = CreateToolCanvasResult | OpenCanvas;
type CanvasCapability = "open" | "insert";
type CanvasRequest = CanvasAction & {
  readonly requestId: string;
  readonly replyTo: string;
  readonly expiresAt: number;
};
type CanvasReply = { readonly requestId: string; readonly ok: boolean; readonly message?: string };
type CanvasHandler = (action: CanvasAction) => Promise<boolean>;

const requestEvent = "create-tools:canvas-result";
const replyEvent = "create-tools:canvas-result-ready";
const readinessQuery = "create-tools:canvas-readiness-query";
const readinessEvent = "create-tools:canvas-ready";
const requestTimeout = 18_000;
const handlers = new Map<CanvasCapability, CanvasHandler>();
const handlerSubscribers = new Set<(capability: CanvasCapability) => void>();
const handled = new Map<string, Promise<CanvasReply>>();

function capabilityOf(action: CanvasAction): CanvasCapability {
  return action.kind === "open" ? "open" : "insert";
}

export async function sendCreateToolResultToCanvas(action: CanvasAction): Promise<void> {
  const requestId = crypto.randomUUID();
  const replyTo = getCurrentWebviewWindow().label;
  const capability = capabilityOf(action);
  let markReady: () => void = () => {};
  let resolveReply: (value: CanvasReply) => void = () => {};
  let ready = false;
  const available = new Promise<void>(resolve => { markReady = resolve; });
  const reply = new Promise<CanvasReply>(resolve => { resolveReply = resolve; });
  const stopReady = await listen<CanvasCapability>(readinessEvent, ({ payload }) => {
    if (payload !== capability) return;
    ready = true;
    markReady();
  });
  let stopReply: (() => void) | undefined;
  let timeout: ReturnType<typeof setTimeout> | undefined;
  try {
    stopReply = await listen<CanvasReply>(replyEvent, ({ payload }) => {
      if (payload?.requestId === requestId) resolveReply(payload);
    });
    await invokeDesktopVoid("focus_main_window");
    const expiresAt = Date.now() + requestTimeout;
    const perform = async () => {
      // An existing receiver answers the query. A newly mounted receiver announces itself.
      if (!ready) await emitTo("main", readinessQuery, capability);
      await available;
      if (Date.now() >= expiresAt) throw new Error("画布窗口未就绪，请重试。");
      await emitTo("main", requestEvent, { ...action, requestId, replyTo, expiresAt });
      return reply;
    };
    const response = await Promise.race([perform(), new Promise<never>((_, reject) => {
      timeout = setTimeout(() => reject(new Error(ready ? "画布未确认接收请求，请重试。" : "画布窗口未就绪，请重试。")), requestTimeout);
    })]);
    if (!response.ok) throw new Error(response.message ?? "无法在画布中完成操作，请重试。");
  } finally {
    clearTimeout(timeout);
    stopReply?.();
    stopReady();
  }
}

function dispatch(request: CanvasRequest, handle: CanvasHandler) {
  let job = handled.get(request.requestId);
  if (!job) {
    job = Promise.resolve().then(() => handle(request)).then(
      ok => ({ requestId: request.requestId, ok }),
      (reason: unknown) => ({ requestId: request.requestId, ok: false,
        message: reason instanceof Error ? reason.message : "无法在画布中完成操作，请重试。" }),
    );
    handled.set(request.requestId, job);
    void job.then(() => { window.setTimeout(() => handled.delete(request.requestId), requestTimeout); });
  }
  void job.then(response => emitTo(request.replyTo, replyEvent, response)).catch(() => {});
}

function isRequest(payload: CanvasRequest): boolean {
  if (!payload || payload.replyTo !== "create" || typeof payload.requestId !== "string" ||
    !Number.isFinite(payload.expiresAt) || payload.expiresAt <= Date.now()) return false;
  const input = payload.kind === "open" ? payload.canvasId
    : payload.kind === "text" ? payload.text : payload.kind === "media" ? payload.path : undefined;
  return typeof input === "string" && input.trim() !== "";
}

/** One receiver per main window. Handlers follow the active, hydrated canvas. */
export function listenForCreateToolCanvasRequests(onError: (error: unknown) => void): () => void {
  let disposed = false;
  const stopped: (() => void)[] = [];
  const pending = new Map<string, CanvasRequest>();

  const announce = (capability: CanvasCapability) => {
    if (!disposed && handlers.has(capability)) {
      void emitTo("create", readinessEvent, capability).catch(() => {});
    }
  };
  const onHandlerReady = (capability: CanvasCapability) => {
    const handle = handlers.get(capability);
    if (!handle || disposed) return;
    for (const [id, request] of pending) {
      if (capabilityOf(request) !== capability) continue;
      pending.delete(id);
      if (request.expiresAt > Date.now()) dispatch(request, handle);
    }
    announce(capability);
  };
  const stop = () => {
    disposed = true;
    pending.clear();
    handlerSubscribers.delete(onHandlerReady);
    for (const unsubscribe of stopped) unsubscribe();
  };
  const keep = (unsubscribe: () => void) => {
    if (disposed) unsubscribe();
    else stopped.push(unsubscribe);
  };

  void Promise.all([
    listen<CanvasRequest>(requestEvent, ({ payload }) => {
      if (disposed || !isRequest(payload)) return;
      const handle = handlers.get(capabilityOf(payload));
      if (handle) {
        dispatch(payload, handle);
      } else {
        pending.set(payload.requestId, payload);
        window.setTimeout(() => pending.delete(payload.requestId), payload.expiresAt - Date.now());
      }
    }).then(keep),
    listen<CanvasCapability>(readinessQuery, ({ payload }) => announce(payload)).then(keep),
  ]).then(() => {
    if (disposed) return;
    handlerSubscribers.add(onHandlerReady);
    onHandlerReady("open");
    onHandlerReady("insert");
  }).catch(error => {
    if (disposed) return;
    stop();
    onError(error);
  });
  return stop;
}

function registerHandler(capability: CanvasCapability, handle: CanvasHandler): () => void {
  handlers.set(capability, handle);
  for (const subscribe of handlerSubscribers) subscribe(capability);
  return () => {
    if (handlers.get(capability) === handle) handlers.delete(capability);
  };
}

export function receiveCreateToolCanvasResults(insert: (result: CreateToolCanvasResult) => Promise<boolean>) {
  return registerHandler("insert", action => action.kind === "open" ? Promise.resolve(false) : insert(action));
}

export function receiveCreateToolCanvasOpen(open: (canvasId: string) => Promise<boolean>) {
  return registerHandler("open", action => action.kind === "open" ? open(action.canvasId) : Promise.resolve(false));
}
