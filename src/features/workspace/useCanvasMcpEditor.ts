import { useEffect, useEffectEvent, useLayoutEffect } from "react";
import * as v from "valibot";
import { backendErrorMessage, frontendLog, isDesktopRuntime } from "../../lib/backend";
import { localBase64AssetRecordSchema } from "../../lib/backendSchemas";
import type { CanvasSessionHandle } from "../canvas/useCanvasDocumentPersistence";
import { inspectControls, interact, resetControls } from "./canvasMcpControls";

const id = v.pipe(v.string(), v.minLength(1), v.maxLength(1024));
const ids = v.pipe(v.array(id), v.maxLength(256));
const coordinate = v.optional(v.pipe(v.number(), v.finite(), v.minValue(-1e6), v.maxValue(1e6)));
const flag = v.optional(v.boolean());
const request = v.strictObject({
  tool: v.picklist(["canvas_open", "canvas_inspect", "canvas_edit", "canvas_interact"]),
  reply: v.pipe(v.string(), v.regex(/^canvas-mcp-reply-[a-f0-9]{32}$/)),
  sentAt: v.number(),
  args: v.strictObject({
    canvasId: v.optional(id), expectedRevision: v.optional(v.pipe(v.number(), v.safeInteger(), v.minValue(0))),
    action: v.optional(id), kind: v.optional(id), ref: v.optional(id),
    nodeKey: v.optional(id), nodeKeys: v.optional(ids), groupId: v.optional(id),
    edgeId: v.optional(id), fromKey: v.optional(id), toKey: v.optional(id), paths: v.optional(ids),
    localAssets: v.optional(v.pipe(v.array(localBase64AssetRecordSchema), v.minLength(1), v.maxLength(15))),
    layout: v.optional(v.picklist(["grid", "horizontal", "vertical"])), targetPath: v.optional(id),
    x: coordinate, y: coordinate, toX: coordinate, toY: coordinate, zoom: coordinate,
    text: v.optional(v.pipe(v.string(), v.maxLength(200000))),
    query: v.optional(v.string()), offset: v.optional(v.pipe(v.number(), v.safeInteger(), v.minValue(0))),
    limit: v.optional(v.pipe(v.number(), v.integer(), v.minValue(1), v.maxValue(200))),
    confirmed: flag, confirmCost: flag, ctrl: flag, shift: flag, alt: flag,
  }),
});

export type EditorArgs = v.InferOutput<typeof request>["args"];

interface Editor {
  describe(): object;
  execute(args: EditorArgs): Promise<unknown>;
}

// 同时打开的多个标签各有自己的 store。仅发布已提交的当前编辑器。
const editors = new Map<string, Editor>();

export function useActiveCanvasEditor(canvasId: string, active: boolean, editor: Editor) {
  useLayoutEffect(() => {
    if (!active) return;
    editors.set(canvasId, editor);
    return () => { editors.delete(canvasId); };
  });
}

interface Workspace {
  currentId: string | null;
  busy: boolean;
  session(id: string): CanvasSessionHandle | undefined;
  open(id: string): Promise<void>;
  rename(id: string, title: string): Promise<void>;
  duplicate(id: string): Promise<void>;
}

export function useCanvasMcpEditor(workspace: Workspace) {
  const latest = useEffectEvent(() => workspace);
  const handle = useEffectEvent(async (payload: unknown) => {
    const { args, tool, sentAt } = v.parse(request, payload);
    const { currentId } = workspace;
    if (Date.now() - sentAt > 10000) throw new Error("命令已过期，请重新查看画布。");
    if (tool === "canvas_open" && args.canvasId) {
      if (workspace.busy) throw new Error("请等待画布加载或保存完成。");
      resetControls();
      await workspace.open(args.canvasId);
      return { canvasId: args.canvasId, opening: true };
    }
    if (args.canvasId && args.canvasId !== currentId) throw new Error("当前画布已变化，请用 canvas_open 打开目标画布。");
    const session = currentId ? workspace.session(currentId) : undefined;
    const editor = currentId ? editors.get(currentId) : undefined;
    if (!currentId || !session?.isReady() || !editor || workspace.busy) {
      if (tool === "canvas_inspect") return { canvasId: currentId, ready: false };
      throw new Error("当前画布尚未就绪，请先 canvas_open，再 canvas_inspect。");
    }
    if (document.getElementById("global-settings-dialog")) throw new Error("请先关闭全局设置，插件无法访问凭据。");
    if (tool === "canvas_inspect") {
      // 节点测量和视口变化会延迟保存。等已有自动保存完成，读取本身不发起写入。
      const deadline = performance.now() + 1400;
      while (session.hasPendingSave() && performance.now() < deadline && session.isReady()) {
        await new Promise<void>(resolve => window.setTimeout(resolve, 50));
      }
      const current = editors.get(currentId);
      if (!current || latest().currentId !== currentId || latest().busy || !session.isReady() ||
          document.getElementById("global-settings-dialog")) {
        resetControls();
        return { ready: false, canvasId: latest().currentId };
      }
      const revision = session.revision();
      return {
        canvasId: currentId, ready: true, revision, savePending: session.hasPendingSave(),
        ...current.describe(), ...inspectControls(args, currentId, revision),
      };
    }
    if (!args.action || args.canvasId !== currentId) throw new Error("请指定当前 canvasId 和 action。");
    await session.flushPending();
    const live = editors.get(currentId);
    if (!live || latest().busy || latest().currentId !== currentId || !session.isReady() ||
        document.getElementById("global-settings-dialog")) {
      throw new Error("画布状态变化，请重新查看。");
    }
    if (args.expectedRevision !== session.revision()) {
      throw new Error(`版本冲突：expectedRevision=${args.expectedRevision}，当前 revision=${session.revision()}，请重新查看。`);
    }
    if (Date.now() - sentAt > 10000) throw new Error("保存耗时过长，命令已取消。");
    let result: unknown;
    if (tool === "canvas_interact") {
      result = await interact(args, currentId);
    } else {
      resetControls();
      if (args.action === "renameCanvas") {
        if (!args.text?.trim()) throw new Error("请提供画布名称 text。");
        await workspace.rename(currentId, args.text);
      } else if (args.action === "duplicateCanvas") {
        await workspace.duplicate(currentId);
        return { opening: true, sourceCanvasId: currentId };
      } else if (args.action === "save") {
        await session.flush();
      } else {
        result = await live.execute(args);
      }
    }
    // 给 React 提交编辑结果，持久化仍由画布原有的保存队列负责。
    await new Promise<void>(resolve => window.setTimeout(resolve, 40));
    await session.flushPending();
    return { canvasId: currentId, revision: session.revision(), action: args.action, result };
  });

  useEffect(() => {
    if (!isDesktopRuntime()) return;
    let disposed = false;
    let busy = false;
    const listener = import("@tauri-apps/api/event").then(async ({ listen, emit }) => {
      const stop = await listen<{ reply: string }>("canvas-mcp-editor", async ({ payload }) => {
        if (disposed || !/^canvas-mcp-reply-[a-f0-9]{32}$/.test(payload?.reply)) return;
        if (busy) return emit(payload.reply, { error: "上一条编辑命令仍在运行。" });
        busy = true;
        let response;
        try {
          response = { value: await handle(payload) };
        } catch (failure) {
          response = { error: backendErrorMessage(failure) };
        } finally {
          busy = false;
        }
        await emit(payload.reply, response);
      }, { target: "main" });
      if (disposed) return stop;
      void emit("canvas-mcp-ready", true).catch(() => frontendLog("error", "画布编辑器就绪通知失败"));
      return () => {
        stop();
        void emit("canvas-mcp-ready", false).catch(() => undefined);
      };
    });
    void listener.catch(() => frontendLog("error", "画布编辑器 MCP 监听失败"));
    return () => {
      disposed = true;
      resetControls();
      void listener.then(stop => stop(), () => undefined);
    };
  }, []);
}
