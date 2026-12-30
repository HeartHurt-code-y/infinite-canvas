import { useStore } from "@xyflow/react";
import { Cpu, Gauge, Layers, X } from "lucide-react";
import { memo, useEffect, useRef, useState, useSyncExternalStore } from "react";
import {
  CanvasGpuEngine,
  getCanvasGpuTelemetry,
  getRendererPreference,
  subscribeCanvasGpuTelemetry,
  subscribeRendererPreference,
  writeRendererPreference,
  type CanvasGpuBackend,
  type CanvasRendererPreference,
  type GpuEdgeSnapshot,
  type GpuNodeSnapshot,
} from "./canvasGpuEngine";
import "./CanvasGpuLayer.css";

interface CanvasGpuBackdropProps {
  readonly enabled: boolean;
  readonly edgesVisible: boolean;
  readonly onBackendChange?: (backend: CanvasGpuBackend) => void;
}

/**
 * 挂载在 <ReactFlow> 内部的 GPU 渲染层：
 * 直接订阅 React Flow 内部 transform/nodeLookup/edges store，在平移缩放帧与主画面零延迟同步。
 */
export const CanvasGpuBackdropLayer = memo(function CanvasGpuBackdropLayer({
  enabled,
  edgesVisible,
  onBackendChange,
}: CanvasGpuBackdropProps) {
  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const engineRef = useRef<CanvasGpuEngine | null>(null);
  const pref = useSyncExternalStore(subscribeRendererPreference, getRendererPreference, getRendererPreference);
  const effectivePref: CanvasRendererPreference = enabled ? pref : "react-flow";

  const transform = useStore((s) => s.transform);
  const nodeLookup = useStore((s) => s.nodeLookup);
  const edges = useStore((s) => s.edges);

  const viewportRef = useRef({ x: transform[0], y: transform[1], zoom: transform[2] });
  viewportRef.current = { x: transform[0], y: transform[1], zoom: transform[2] };

  const edgesVisibleRef = useRef(edgesVisible);
  edgesVisibleRef.current = edgesVisible;

  useEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas) return;
    const engine = new CanvasGpuEngine(canvas, onBackendChange);
    engineRef.current = engine;

    const ro = new ResizeObserver((entries) => {
      const entry = entries[0];
      if (!entry) return;
      engine.resize(entry.contentRect.width, entry.contentRect.height);
    });
    ro.observe(canvas);
    engine.resize(canvas.clientWidth || window.innerWidth, canvas.clientHeight || window.innerHeight);

    let rafId = 0;
    let alive = true;
    void engine.initialize(effectivePref).then((backend) => {
      if (!alive || backend === "react-flow") return;
      const tick = (now: number) => {
        if (!alive) return;
        const vp = viewportRef.current;
        // 远景（zoom < 0.45）或节点数较多时由 GPU 绘制完整节点卡与流动连线，近景保留清晰点阵+选区光晕
        engine.render(vp, now, true, edgesVisibleRef.current);
        rafId = requestAnimationFrame(tick);
      };
      rafId = requestAnimationFrame(tick);
    });

    return () => {
      alive = false;
      cancelAnimationFrame(rafId);
      ro.disconnect();
      engine.dispose();
      engineRef.current = null;
    };
  }, [effectivePref, onBackendChange]);

  // 同步节点与边几何到四叉树
  useEffect(() => {
    const engine = engineRef.current;
    if (!engine) return;
    const nodeList: GpuNodeSnapshot[] = [];
    const boundsById = new Map<string, { x: number; y: number; w: number; h: number }>();
    nodeLookup.forEach((internal) => {
      if (internal.hidden) return;
      const abs = internal.internals.positionAbsolute;
      const w = internal.measured?.width ?? (typeof internal.width === "number" ? internal.width : 280);
      const h = internal.measured?.height ?? (typeof internal.height === "number" ? internal.height : 200);
      boundsById.set(internal.id, { x: abs.x, y: abs.y, w, h });
      const data = internal.data as Record<string, unknown> | undefined;
      nodeList.push({
        id: internal.id,
        x: abs.x,
        y: abs.y,
        width: w,
        height: h,
        selected: internal.selected === true,
        highlighted: data?.["highlightTarget"] === true,
        isGroup: internal.type === "assetGroup",
        kind: internal.type ?? "node",
      });
    });

    const edgeList: GpuEdgeSnapshot[] = [];
    for (const edge of edges) {
      if (edge.hidden) continue;
      const s = boundsById.get(edge.source);
      const t = boundsById.get(edge.target);
      if (!s || !t) continue;
      edgeList.push({
        id: edge.id,
        sx: s.x + s.w,
        sy: s.y + s.h * 0.5,
        tx: t.x,
        ty: t.y + t.h * 0.5,
        selected: edge.selected === true,
        active: edge.animated === true || edge.selected === true,
      });
    }
    engine.setScene(nodeList, edgeList);
  }, [nodeLookup, edges]);

  return (
    <canvas
      ref={canvasRef}
      className="canvas-gpu-backdrop"
      aria-hidden="true"
      data-gpu-preference={effectivePref}
    />
  );
});

const BACKEND_LABELS: Record<CanvasGpuBackend, string> = {
  webgpu: "WebGPU 硬件加速",
  webgl2: "WebGL2 硬件加速",
  "react-flow": "React Flow (DOM)",
};

const PREFERENCE_OPTIONS: readonly { readonly id: CanvasRendererPreference; readonly label: string }[] = [
  { id: "auto", label: "自动（WebGPU 优先）" },
  { id: "webgpu", label: "强制 WebGPU" },
  { id: "webgl2", label: "强制 WebGL2" },
  { id: "react-flow", label: "经典 React Flow" },
];

/**
 * 对齐 LibTV 隐藏调试面板 `CanvasTestSwitchPanel`：
 * 支持快捷键 Alt+Shift+G 在画布内随时呼出，也可内嵌于设置中心「画布设置」页查看实时帧率与切换引擎。
 */
export function CanvasTestSwitchPanel({
  inline = false,
  onClose,
}: {
  readonly inline?: boolean;
  readonly onClose?: () => void;
}) {
  const telemetry = useSyncExternalStore(
    subscribeCanvasGpuTelemetry,
    getCanvasGpuTelemetry,
    getCanvasGpuTelemetry,
  );
  const preference = useSyncExternalStore(
    subscribeRendererPreference,
    getRendererPreference,
    getRendererPreference,
  );

  return (
    <section
      className={inline ? "canvas-gpu-switch canvas-gpu-switch--inline" : "canvas-gpu-switch"}
      role={inline ? undefined : "dialog"}
      aria-label="高性能画布渲染引擎控制面板"
    >
      <header className="canvas-gpu-switch__head">
        <span className="canvas-gpu-switch__title">
          <Cpu size={14} aria-hidden="true" />
          <strong>画布渲染引擎</strong>
          <span className={`canvas-gpu-switch__badge is-${telemetry.backend}`}>
            {BACKEND_LABELS[telemetry.backend]}
          </span>
        </span>
        {!inline && onClose ? (
          <button type="button" className="canvas-gpu-switch__close" aria-label="关闭调试面板" onClick={onClose}>
            <X size={14} />
          </button>
        ) : null}
      </header>

      <div className="canvas-gpu-switch__metrics">
        <div>
          <Gauge size={12} aria-hidden="true" />
          <span>{telemetry.fps} FPS</span>
          <small>{telemetry.frameTimeMs} ms</small>
        </div>
        <div>
          <Layers size={12} aria-hidden="true" />
          <span>
            节点 {telemetry.visibleNodes}/{telemetry.totalNodes}
          </span>
          <small>
            连线 {telemetry.visibleEdges}/{telemetry.totalEdges}
          </small>
        </div>
      </div>

      <p className="canvas-gpu-switch__adapter" title={telemetry.adapterLabel}>
        适配器：{telemetry.adapterLabel}
        {telemetry.startupMs !== null ? ` · 启动 ${telemetry.startupMs}ms` : ""}
      </p>

      {telemetry.fallbackReason ? (
        <p className="canvas-gpu-switch__fallback" role="status">
          降级说明：{telemetry.fallbackReason}
        </p>
      ) : null}

      <div className="canvas-gpu-switch__modes" role="radiogroup" aria-label="选择画布渲染策略">
        {PREFERENCE_OPTIONS.map((opt) => (
          <button
            key={opt.id}
            type="button"
            role="radio"
            aria-checked={preference === opt.id}
            className={preference === opt.id ? "is-active" : undefined}
            onClick={() => writeRendererPreference(opt.id)}
          >
            {opt.label}
          </button>
        ))}
      </div>
    </section>
  );
}

/** 监听 Alt+Shift+G 全局快捷键呼出隐藏的 CanvasTestSwitchPanel 调试浮层 */
export function CanvasTestSwitchShortcutHost() {
  const [open, setOpen] = useState(false);
  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.altKey && event.shiftKey && event.code === "KeyG") {
        event.preventDefault();
        setOpen((prev) => !prev);
      }
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, []);

  if (!open) return null;
  return <CanvasTestSwitchPanel onClose={() => setOpen(false)} />;
}
