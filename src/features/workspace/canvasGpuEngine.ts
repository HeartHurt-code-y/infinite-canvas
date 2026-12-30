/**
 * WebGPU + WebGL2 双后端高性能画布渲染引擎（E1）
 * - Pass 1: 视口同步程序化抗锯齿点阵背景（支持极端缩放 LOD 渐变）
 * - Pass 2: 硬件实例化圆角 SDF 节点卡片/选区框/分组底框
 * - Pass 3: 硬件实例化三次贝塞尔连线与品牌青流动粒子脉冲
 * - 启动预算超时保护（切后台暂停计时）与设备丢失自动熔断回落（WebGPU -> WebGL2 -> React Flow）
 */

export type CanvasGpuBackend = "webgpu" | "webgl2" | "react-flow";
export type CanvasRendererPreference = "auto" | "webgpu" | "webgl2" | "react-flow";

export interface GpuViewport {
  readonly x: number;
  readonly y: number;
  readonly zoom: number;
}

export interface GpuNodeSnapshot {
  readonly id: string;
  readonly x: number;
  readonly y: number;
  readonly width: number;
  readonly height: number;
  readonly selected: boolean;
  readonly highlighted: boolean;
  readonly isGroup: boolean;
  readonly kind: string;
}

export interface GpuEdgeSnapshot {
  readonly id: string;
  readonly sx: number;
  readonly sy: number;
  readonly tx: number;
  readonly ty: number;
  readonly selected: boolean;
  readonly active: boolean;
}

export interface CanvasGpuTelemetry {
  readonly backend: CanvasGpuBackend;
  readonly preference: CanvasRendererPreference;
  readonly adapterLabel: string;
  readonly fps: number;
  readonly frameTimeMs: number;
  readonly visibleNodes: number;
  readonly totalNodes: number;
  readonly visibleEdges: number;
  readonly totalEdges: number;
  readonly fallbackReason: string | null;
  readonly startupMs: number | null;
}

const PREF_STORAGE_KEY = "libtv_canvas_renderer_switch";
const GPU_DISABLED_KEY = "libtv_canvas_gpu_disabled";
const STARTUP_BUDGET_MS = 3500;
const EDGE_SEGMENTS = 28;
const MAX_NODE_INSTANCES = 4096;
const MAX_EDGE_INSTANCES = 4096;

// --- Minimal WebGPU structural types (avoids requiring @webgpu/types) ---
interface GpuAdapterLike {
  readonly info?: { readonly vendor?: string; readonly architecture?: string; readonly description?: string };
  requestDevice(): Promise<GpuDeviceLike>;
}
interface GpuBufferLike {
  destroy(): void;
}
interface GpuTextureLike {
  createView(): unknown;
}
interface GpuQueueLike {
  writeBuffer(buffer: GpuBufferLike, offset: number, data: ArrayBufferView): void;
  submit(commands: readonly unknown[]): void;
}
interface GpuRenderPassLike {
  setPipeline(pipeline: unknown): void;
  setBindGroup(index: number, group: unknown): void;
  setVertexBuffer(slot: number, buffer: GpuBufferLike): void;
  draw(vertexCount: number, instanceCount?: number, firstVertex?: number, firstInstance?: number): void;
  end(): void;
}
interface GpuCommandEncoderLike {
  beginRenderPass(descriptor: unknown): GpuRenderPassLike;
  finish(): unknown;
}
interface GpuDeviceLike {
  readonly queue: GpuQueueLike;
  readonly lost: Promise<{ readonly message?: string; readonly reason?: string }>;
  createShaderModule(desc: { code: string }): unknown;
  createRenderPipeline(desc: unknown): unknown;
  createBuffer(desc: { size: number; usage: number }): GpuBufferLike;
  createBindGroup(desc: unknown): unknown;
  createCommandEncoder(): GpuCommandEncoderLike;
  destroy(): void;
}
interface GpuCanvasContextLike {
  configure(desc: { device: GpuDeviceLike; format: string; alphaMode?: string }): void;
  getCurrentTexture(): GpuTextureLike;
}
interface NavigatorGpuLike {
  requestAdapter(options?: { powerPreference?: string }): Promise<GpuAdapterLike | null>;
  getPreferredCanvasFormat(): string;
}

const GPUBufferUsage = {
  VERTEX: 0x0020,
  UNIFORM: 0x0040,
  COPY_DST: 0x0008,
} as const;

// --- Global telemetry & preference external store ---

let currentPreference: CanvasRendererPreference = readRendererPreference();
let currentTelemetry: CanvasGpuTelemetry = {
  backend: "react-flow",
  preference: currentPreference,
  adapterLabel: "未初始化",
  fps: 0,
  frameTimeMs: 0,
  visibleNodes: 0,
  totalNodes: 0,
  visibleEdges: 0,
  totalEdges: 0,
  fallbackReason: null,
  startupMs: null,
};
const telemetryListeners = new Set<() => void>();
const preferenceListeners = new Set<() => void>();

export function readRendererPreference(): CanvasRendererPreference {
  try {
    if (localStorage.getItem(GPU_DISABLED_KEY) === "1") return "react-flow";
    const raw = localStorage.getItem(PREF_STORAGE_KEY);
    if (raw === "webgpu" || raw === "webgl2" || raw === "react-flow" || raw === "auto") {
      return raw;
    }
  } catch {
    // ignore storage failures
  }
  return "auto";
}

export function writeRendererPreference(pref: CanvasRendererPreference): void {
  currentPreference = pref;
  try {
    localStorage.setItem(PREF_STORAGE_KEY, pref);
    if (pref === "react-flow") localStorage.setItem(GPU_DISABLED_KEY, "1");
    else localStorage.removeItem(GPU_DISABLED_KEY);
  } catch {
    // ignore
  }
  publishTelemetry({ preference: pref });
  for (const listener of preferenceListeners) listener();
}

export function getRendererPreference(): CanvasRendererPreference {
  return currentPreference;
}

export function subscribeRendererPreference(listener: () => void): () => void {
  preferenceListeners.add(listener);
  return () => preferenceListeners.delete(listener);
}

export function getCanvasGpuTelemetry(): CanvasGpuTelemetry {
  return currentTelemetry;
}

export function subscribeCanvasGpuTelemetry(listener: () => void): () => void {
  telemetryListeners.add(listener);
  return () => telemetryListeners.delete(listener);
}

function publishTelemetry(patch: Partial<CanvasGpuTelemetry>): void {
  currentTelemetry = { ...currentTelemetry, ...patch };
  for (const listener of telemetryListeners) listener();
}

// --- Quadtree spatial index for fast O(log N + k) viewport culling ---

interface Bounds {
  readonly minX: number;
  readonly minY: number;
  readonly maxX: number;
  readonly maxY: number;
}

function intersects(a: Bounds, b: Bounds): boolean {
  return a.minX <= b.maxX && a.maxX >= b.minX && a.minY <= b.maxY && a.maxY >= b.minY;
}

interface QuadNode {
  readonly bounds: Bounds;
  readonly items: GpuNodeSnapshot[];
  children: readonly [QuadNode, QuadNode, QuadNode, QuadNode] | null;
}

const QUAD_CAPACITY = 16;
const QUAD_MAX_DEPTH = 7;

export class SpatialQuadtree {
  private root: QuadNode | null = null;

  rebuild(nodes: readonly GpuNodeSnapshot[]): void {
    if (nodes.length === 0) {
      this.root = null;
      return;
    }
    let minX = Infinity;
    let minY = Infinity;
    let maxX = -Infinity;
    let maxY = -Infinity;
    for (const node of nodes) {
      if (node.x < minX) minX = node.x;
      if (node.y < minY) minY = node.y;
      if (node.x + node.width > maxX) maxX = node.x + node.width;
      if (node.y + node.height > maxY) maxY = node.y + node.height;
    }
    const pad = 64;
    this.root = {
      bounds: { minX: minX - pad, minY: minY - pad, maxX: maxX + pad, maxY: maxY + pad },
      items: [],
      children: null,
    };
    for (const node of nodes) {
      this.insert(this.root, node, 0);
    }
  }

  private insert(cell: QuadNode, item: GpuNodeSnapshot, depth: number): void {
    const itemBounds: Bounds = {
      minX: item.x,
      minY: item.y,
      maxX: item.x + item.width,
      maxY: item.y + item.height,
    };
    if (!intersects(cell.bounds, itemBounds)) return;
    if (cell.children === null) {
      if (cell.items.length < QUAD_CAPACITY || depth >= QUAD_MAX_DEPTH) {
        cell.items.push(item);
        return;
      }
      this.subdivide(cell);
    }
    if (cell.children) {
      let fitCount = 0;
      let fitChild: QuadNode | null = null;
      for (const child of cell.children) {
        if (intersects(child.bounds, itemBounds)) {
          fitCount++;
          fitChild = child;
        }
      }
      if (fitCount === 1 && fitChild) {
        this.insert(fitChild, item, depth + 1);
      } else {
        cell.items.push(item);
      }
    }
  }

  private subdivide(cell: QuadNode): void {
    const { minX, minY, maxX, maxY } = cell.bounds;
    const midX = (minX + maxX) * 0.5;
    const midY = (minY + maxY) * 0.5;
    cell.children = [
      { bounds: { minX, minY, maxX: midX, maxY: midY }, items: [], children: null },
      { bounds: { minX: midX, minY, maxX, maxY: midY }, items: [], children: null },
      { bounds: { minX, minY: midY, maxX: midX, maxY }, items: [], children: null },
      { bounds: { minX: midX, minY: midY, maxX, maxY }, items: [], children: null },
    ];
    const existing = cell.items.splice(0, cell.items.length);
    for (const item of existing) {
      this.insert(cell, item, 1);
    }
  }

  query(view: Bounds, out: GpuNodeSnapshot[] = []): GpuNodeSnapshot[] {
    if (!this.root) return out;
    this.queryNode(this.root, view, out);
    return out;
  }

  private queryNode(cell: QuadNode, view: Bounds, out: GpuNodeSnapshot[]): void {
    if (!intersects(cell.bounds, view)) return;
    for (const item of cell.items) {
      if (
        item.x <= view.maxX &&
        item.x + item.width >= view.minX &&
        item.y <= view.maxY &&
        item.y + item.height >= view.minY
      ) {
        out.push(item);
      }
    }
    if (cell.children) {
      for (const child of cell.children) {
        this.queryNode(child, view, out);
      }
    }
  }
}

// --- Startup budget helper (pauses countdown when document is hidden) ---

function withVisibleTimeout<T>(promise: Promise<T>, budgetMs: number): Promise<T> {
  return new Promise<T>((resolve, reject) => {
    let settled = false;
    let remaining = budgetMs;
    let startedAt = performance.now();
    let timer: ReturnType<typeof setTimeout> | null = null;

    const cleanup = () => {
      if (timer !== null) clearTimeout(timer);
      document.removeEventListener("visibilitychange", handleVisibility);
    };
    const arm = () => {
      if (settled || document.hidden) return;
      startedAt = performance.now();
      timer = setTimeout(() => {
        if (settled) return;
        settled = true;
        cleanup();
        reject(new Error(`GPU 引擎启动超过 ${budgetMs}ms 预算，已自动熔断回落`));
      }, Math.max(50, remaining));
    };
    const handleVisibility = () => {
      if (document.hidden) {
        if (timer !== null) {
          clearTimeout(timer);
          timer = null;
        }
        remaining = Math.max(0, remaining - (performance.now() - startedAt));
      } else {
        arm();
      }
    };

    document.addEventListener("visibilitychange", handleVisibility);
    arm();
    promise.then(
      (value) => {
        if (settled) return;
        settled = true;
        cleanup();
        resolve(value);
      },
      (err: unknown) => {
        if (settled) return;
        settled = true;
        cleanup();
        reject(err);
      },
    );
  });
}

// --- WGSL Shaders (WebGPU) ---

const WGSL_GRID = /* wgsl */ `
struct Globals {
  resolution: vec2<f32>,
  pan: vec2<f32>,
  zoom: f32,
  time: f32,
  dpr: f32,
  pad: f32,
};
@group(0) @binding(0) var<uniform> u: Globals;

@vertex
fn vs(@builtin(vertex_index) vid: u32) -> @builtin(position) vec4<f32> {
  var pos = array<vec2<f32>, 3>(
    vec2<f32>(-1.0, -1.0),
    vec2<f32>(3.0, -1.0),
    vec2<f32>(-1.0, 3.0)
  );
  return vec4<f32>(pos[vid], 0.0, 1.0);
}

@fragment
fn fs(@builtin(position) fragPos: vec4<f32>) -> @location(0) vec4<f32> {
  let cssPos = fragPos.xy / max(u.dpr, 0.5);
  let world = (cssPos - u.pan) / max(u.zoom, 0.02);
  let baseStep = select(16.0, 64.0, u.zoom < 0.35);
  let cell = abs(fract(world / baseStep + 0.5) - 0.5) * baseStep * u.zoom;
  let dist = length(cell);
  let radius = clamp(1.0 * min(u.zoom, 1.25), 0.55, 1.45);
  let alpha = (1.0 - smoothstep(radius - 0.45, radius + 0.45, dist)) * clamp(u.zoom * 1.15, 0.16, 0.55);
  return vec4<f32>(0.278, 0.278, 0.278, alpha);
}
`;

const WGSL_NODES = /* wgsl */ `
struct Globals {
  resolution: vec2<f32>,
  pan: vec2<f32>,
  zoom: f32,
  time: f32,
  dpr: f32,
  pad: f32,
};
@group(0) @binding(0) var<uniform> u: Globals;

struct VsOut {
  @builtin(position) pos: vec4<f32>,
  @location(0) localPx: vec2<f32>,
  @location(1) sizePx: vec2<f32>,
  @location(2) fillColor: vec4<f32>,
  @location(3) borderColor: vec4<f32>,
  @location(4) radiusAndStroke: vec2<f32>,
};

@vertex
fn vs(
  @builtin(vertex_index) vid: u32,
  @location(0) rect: vec4<f32>,
  @location(1) fillColor: vec4<f32>,
  @location(2) borderColor: vec4<f32>,
  @location(3) meta: vec4<f32>,
) -> VsOut {
  var corners = array<vec2<f32>, 6>(
    vec2<f32>(0.0, 0.0), vec2<f32>(1.0, 0.0), vec2<f32>(0.0, 1.0),
    vec2<f32>(1.0, 0.0), vec2<f32>(1.0, 1.0), vec2<f32>(0.0, 1.0)
  );
  let c = corners[vid];
  let screenOrigin = rect.xy * u.zoom + u.pan;
  let screenSize = rect.zw * u.zoom;
  let pad = 6.0;
  let p = screenOrigin - vec2<f32>(pad, pad) + c * (screenSize + vec2<f32>(pad * 2.0, pad * 2.0));
  let ndc = vec2<f32>(
    (p.x / max(u.resolution.x, 1.0)) * 2.0 - 1.0,
    1.0 - (p.y / max(u.resolution.y, 1.0)) * 2.0
  );
  var out: VsOut;
  out.pos = vec4<f32>(ndc, 0.0, 1.0);
  out.localPx = c * (screenSize + vec2<f32>(pad * 2.0, pad * 2.0)) - vec2<f32>(pad, pad) - screenSize * 0.5;
  out.sizePx = screenSize * 0.5;
  out.fillColor = fillColor;
  out.borderColor = borderColor;
  out.radiusAndStroke = vec2<f32>(meta.x * u.zoom, max(1.0, meta.y));
  return out;
}

@fragment
fn fs(in: VsOut) -> @location(0) vec4<f32> {
  let r = min(in.radiusAndStroke.x, min(in.sizePx.x, in.sizePx.y));
  let q = abs(in.localPx) - (in.sizePx - vec2<f32>(r, r));
  let sdf = length(max(q, vec2<f32>(0.0))) + min(max(q.x, q.y), 0.0) - r;
  let fillMask = 1.0 - smoothstep(-0.75, 0.75, sdf);
  let strokeW = in.radiusAndStroke.y;
  let borderMask = (1.0 - smoothstep(-0.75, 0.75, abs(sdf) - strokeW * 0.5));
  let glowMask = exp(-max(sdf, 0.0) * 0.35) * in.borderColor.a * 0.22;
  let rgb = mix(in.fillColor.rgb, in.borderColor.rgb, clamp(borderMask, 0.0, 1.0));
  let a = max(in.fillColor.a * fillMask, max(in.borderColor.a * borderMask, glowMask));
  if (a < 0.004) { discard; }
  return vec4<f32>(rgb, a);
}
`;

const WGSL_EDGES = /* wgsl */ `
struct Globals {
  resolution: vec2<f32>,
  pan: vec2<f32>,
  zoom: f32,
  time: f32,
  dpr: f32,
  pad: f32,
};
@group(0) @binding(0) var<uniform> u: Globals;

struct VsOut {
  @builtin(position) pos: vec4<f32>,
  @location(0) edgeT: f32,
  @location(1) side: f32,
  @location(2) color: vec4<f32>,
  @location(3) activeFlag: f32,
};

fn bezierPos(p0: vec2<f32>, p1: vec2<f32>, p2: vec2<f32>, p3: vec2<f32>, t: f32) -> vec2<f32> {
  let mt = 1.0 - t;
  return mt * mt * mt * p0 + 3.0 * mt * mt * t * p1 + 3.0 * mt * t * t * p2 + t * t * t * p3;
}

fn bezierTan(p0: vec2<f32>, p1: vec2<f32>, p2: vec2<f32>, p3: vec2<f32>, t: f32) -> vec2<f32> {
  let mt = 1.0 - t;
  return 3.0 * mt * mt * (p1 - p0) + 6.0 * mt * t * (p2 - p1) + 3.0 * t * t * (p3 - p2);
}

@vertex
fn vs(
  @builtin(vertex_index) vid: u32,
  @location(0) endpoints: vec4<f32>,
  @location(1) color: vec4<f32>,
  @location(2) meta: vec4<f32>,
) -> VsOut {
  let seg = f32(vid / 2u);
  let sgn = select(-1.0, 1.0, (vid % 2u) == 1u);
  let t = seg / ${EDGE_SEGMENTS.toFixed(1)};
  let p0 = endpoints.xy * u.zoom + u.pan;
  let p3 = endpoints.zw * u.zoom + u.pan;
  let dx = max(abs(p3.x - p0.x) * 0.45, 48.0 * u.zoom);
  let p1 = p0 + vec2<f32>(dx, 0.0);
  let p2 = p3 - vec2<f32>(dx, 0.0);
  let center = bezierPos(p0, p1, p2, p3, t);
  let tangent = normalize(bezierTan(p0, p1, p2, p3, t) + vec2<f32>(0.0001, 0.0));
  let normal = vec2<f32>(-tangent.y, tangent.x);
  let halfW = max(1.3, meta.x * clamp(u.zoom, 0.6, 1.4));
  let p = center + normal * (sgn * halfW);
  let ndc = vec2<f32>(
    (p.x / max(u.resolution.x, 1.0)) * 2.0 - 1.0,
    1.0 - (p.y / max(u.resolution.y, 1.0)) * 2.0
  );
  var out: VsOut;
  out.pos = vec4<f32>(ndc, 0.0, 1.0);
  out.edgeT = t;
  out.side = sgn;
  out.color = color;
  out.activeFlag = meta.y;
  return out;
}

@fragment
fn fs(in: VsOut) -> @location(0) vec4<f32> {
  let aa = 1.0 - smoothstep(0.55, 1.0, abs(in.side));
  var rgb = in.color.rgb;
  var alpha = in.color.a * aa;
  if (in.activeFlag > 0.5) {
    let phase = fract(in.edgeT - u.time * 0.55);
    let pulse = exp(-pow((phase - 0.5) * 9.0, 2.0));
    rgb = mix(rgb, vec3<f32>(0.247, 0.855, 0.992), pulse * 0.9);
    alpha = max(alpha, pulse * aa * 0.95);
  }
  if (alpha < 0.005) { discard; }
  return vec4<f32>(rgb, alpha);
}
`;

// --- WebGL2 Shaders (GLSL ES 3.00 fallback with identical visual passes) ---

const GLSL_GRID_VS = `#version 300 es
void main() {
  vec2 pos[3] = vec2[3](vec2(-1.0, -1.0), vec2(3.0, -1.0), vec2(-1.0, 3.0));
  gl_Position = vec4(pos[gl_VertexID], 0.0, 1.0);
}`;

const GLSL_GRID_FS = `#version 300 es
precision highp float;
uniform vec2 u_res;
uniform vec2 u_pan;
uniform float u_zoom;
uniform float u_dpr;
out vec4 fragColor;
void main() {
  vec2 cssPos = vec2(gl_FragCoord.x, u_res.y * u_dpr - gl_FragCoord.y) / max(u_dpr, 0.5);
  vec2 world = (cssPos - u_pan) / max(u_zoom, 0.02);
  float baseStep = u_zoom < 0.35 ? 64.0 : 16.0;
  vec2 cell = abs(fract(world / baseStep + 0.5) - 0.5) * baseStep * u_zoom;
  float dist = length(cell);
  float radius = clamp(1.0 * min(u_zoom, 1.25), 0.55, 1.45);
  float alpha = (1.0 - smoothstep(radius - 0.45, radius + 0.45, dist)) * clamp(u_zoom * 1.15, 0.16, 0.55);
  fragColor = vec4(0.278, 0.278, 0.278, alpha);
}`;

const GLSL_NODE_VS = `#version 300 es
layout(location = 0) in vec4 a_rect;
layout(location = 1) in vec4 a_fill;
layout(location = 2) in vec4 a_border;
layout(location = 3) in vec4 a_meta;
uniform vec2 u_res;
uniform vec2 u_pan;
uniform float u_zoom;
out vec2 v_localPx;
out vec2 v_sizePx;
out vec4 v_fill;
out vec4 v_border;
out vec2 v_rs;
void main() {
  vec2 corners[6] = vec2[6](
    vec2(0.0, 0.0), vec2(1.0, 0.0), vec2(0.0, 1.0),
    vec2(1.0, 0.0), vec2(1.0, 1.0), vec2(0.0, 1.0)
  );
  vec2 c = corners[gl_VertexID];
  vec2 screenOrigin = a_rect.xy * u_zoom + u_pan;
  vec2 screenSize = a_rect.zw * u_zoom;
  float pad = 6.0;
  vec2 p = screenOrigin - vec2(pad) + c * (screenSize + vec2(pad * 2.0));
  vec2 ndc = vec2((p.x / max(u_res.x, 1.0)) * 2.0 - 1.0, 1.0 - (p.y / max(u_res.y, 1.0)) * 2.0);
  gl_Position = vec4(ndc, 0.0, 1.0);
  v_localPx = c * (screenSize + vec2(pad * 2.0)) - vec2(pad) - screenSize * 0.5;
  v_sizePx = screenSize * 0.5;
  v_fill = a_fill;
  v_border = a_border;
  v_rs = vec2(a_meta.x * u_zoom, max(1.0, a_meta.y));
}`;

const GLSL_NODE_FS = `#version 300 es
precision highp float;
in vec2 v_localPx;
in vec2 v_sizePx;
in vec4 v_fill;
in vec4 v_border;
in vec2 v_rs;
out vec4 fragColor;
void main() {
  float r = min(v_rs.x, min(v_sizePx.x, v_sizePx.y));
  vec2 q = abs(v_localPx) - (v_sizePx - vec2(r));
  float sdf = length(max(q, vec2(0.0))) + min(max(q.x, q.y), 0.0) - r;
  float fillMask = 1.0 - smoothstep(-0.75, 0.75, sdf);
  float borderMask = 1.0 - smoothstep(-0.75, 0.75, abs(sdf) - v_rs.y * 0.5);
  float glowMask = exp(-max(sdf, 0.0) * 0.35) * v_border.a * 0.22;
  vec3 rgb = mix(v_fill.rgb, v_border.rgb, clamp(borderMask, 0.0, 1.0));
  float a = max(v_fill.a * fillMask, max(v_border.a * borderMask, glowMask));
  if (a < 0.004) discard;
  fragColor = vec4(rgb, a);
}`;

const GLSL_EDGE_VS = `#version 300 es
layout(location = 0) in vec4 a_endpoints;
layout(location = 1) in vec4 a_color;
layout(location = 2) in vec4 a_meta;
uniform vec2 u_res;
uniform vec2 u_pan;
uniform float u_zoom;
out float v_edgeT;
out float v_side;
out vec4 v_color;
out float v_active;
vec2 bezierPos(vec2 p0, vec2 p1, vec2 p2, vec2 p3, float t) {
  float mt = 1.0 - t;
  return mt*mt*mt*p0 + 3.0*mt*mt*t*p1 + 3.0*mt*t*t*p2 + t*t*t*p3;
}
vec2 bezierTan(vec2 p0, vec2 p1, vec2 p2, vec2 p3, float t) {
  float mt = 1.0 - t;
  return 3.0*mt*mt*(p1 - p0) + 6.0*mt*t*(p2 - p1) + 3.0*t*t*(p3 - p2);
}
void main() {
  float seg = float(gl_VertexID / 2);
  float sgn = (gl_VertexID % 2 == 1) ? 1.0 : -1.0;
  float t = seg / ${EDGE_SEGMENTS.toFixed(1)};
  vec2 p0 = a_endpoints.xy * u_zoom + u_pan;
  vec2 p3 = a_endpoints.zw * u_zoom + u_pan;
  float dx = max(abs(p3.x - p0.x) * 0.45, 48.0 * u_zoom);
  vec2 p1 = p0 + vec2(dx, 0.0);
  vec2 p2 = p3 - vec2(dx, 0.0);
  vec2 center = bezierPos(p0, p1, p2, p3, t);
  vec2 tangent = normalize(bezierTan(p0, p1, p2, p3, t) + vec2(0.0001, 0.0));
  vec2 normal = vec2(-tangent.y, tangent.x);
  float halfW = max(1.3, a_meta.x * clamp(u_zoom, 0.6, 1.4));
  vec2 p = center + normal * (sgn * halfW);
  vec2 ndc = vec2((p.x / max(u_res.x, 1.0)) * 2.0 - 1.0, 1.0 - (p.y / max(u_res.y, 1.0)) * 2.0);
  gl_Position = vec4(ndc, 0.0, 1.0);
  v_edgeT = t;
  v_side = sgn;
  v_color = a_color;
  v_active = a_meta.y;
}`;

const GLSL_EDGE_FS = `#version 300 es
precision highp float;
uniform float u_time;
in float v_edgeT;
in float v_side;
in vec4 v_color;
in float v_active;
out vec4 fragColor;
void main() {
  float aa = 1.0 - smoothstep(0.55, 1.0, abs(v_side));
  vec3 rgb = v_color.rgb;
  float alpha = v_color.a * aa;
  if (v_active > 0.5) {
    float phase = fract(v_edgeT - u_time * 0.55);
    float pulse = exp(-pow((phase - 0.5) * 9.0, 2.0));
    rgb = mix(rgb, vec3(0.247, 0.855, 0.992), pulse * 0.9);
    alpha = max(alpha, pulse * aa * 0.95);
  }
  if (alpha < 0.005) discard;
  fragColor = vec4(rgb, alpha);
}`;

// --- Engine implementation ---

interface WebGpuState {
  readonly device: GpuDeviceLike;
  readonly context: GpuCanvasContextLike;
  readonly uniformBuffer: GpuBufferLike;
  readonly nodeBuffer: GpuBufferLike;
  readonly edgeBuffer: GpuBufferLike;
  readonly gridPipeline: unknown;
  readonly nodePipeline: unknown;
  readonly edgePipeline: unknown;
  readonly gridBindGroup: unknown;
  readonly nodeBindGroup: unknown;
  readonly edgeBindGroup: unknown;
}

interface WebGl2State {
  readonly gl: WebGL2RenderingContext;
  readonly gridProg: WebGLProgram;
  readonly nodeProg: WebGLProgram;
  readonly edgeProg: WebGLProgram;
  readonly nodeVao: WebGLVertexArrayObject;
  readonly nodeVbo: WebGLBuffer;
  readonly edgeVao: WebGLVertexArrayObject;
  readonly edgeVbo: WebGLBuffer;
  readonly emptyVao: WebGLVertexArrayObject;
}

function compileGlProgram(gl: WebGL2RenderingContext, vsSrc: string, fsSrc: string): WebGLProgram {
  const vs = gl.createShader(gl.VERTEX_SHADER);
  const fs = gl.createShader(gl.FRAGMENT_SHADER);
  const prog = gl.createProgram();
  if (!vs || !fs || !prog) throw new Error("无法分配 WebGL2 着色器对象");
  gl.shaderSource(vs, vsSrc);
  gl.compileShader(vs);
  if (!gl.getShaderParameter(vs, gl.COMPILE_STATUS)) {
    const log = gl.getShaderInfoLog(vs) ?? "unknown";
    gl.deleteShader(vs);
    gl.deleteShader(fs);
    gl.deleteProgram(prog);
    throw new Error(`WebGL2 顶点着色器编译失败: ${log}`);
  }
  gl.shaderSource(fs, fsSrc);
  gl.compileShader(fs);
  if (!gl.getShaderParameter(fs, gl.COMPILE_STATUS)) {
    const log = gl.getShaderInfoLog(fs) ?? "unknown";
    gl.deleteShader(vs);
    gl.deleteShader(fs);
    gl.deleteProgram(prog);
    throw new Error(`WebGL2 片元着色器编译失败: ${log}`);
  }
  gl.attachShader(prog, vs);
  gl.attachShader(prog, fs);
  gl.linkProgram(prog);
  gl.deleteShader(vs);
  gl.deleteShader(fs);
  if (!gl.getProgramParameter(prog, gl.LINK_STATUS)) {
    const log = gl.getProgramInfoLog(prog) ?? "unknown";
    gl.deleteProgram(prog);
    throw new Error(`WebGL2 管线链接失败: ${log}`);
  }
  return prog;
}

export class CanvasGpuEngine {
  private readonly canvas: HTMLCanvasElement;
  private backend: CanvasGpuBackend = "react-flow";
  private gpuState: WebGpuState | null = null;
  private glState: WebGl2State | null = null;
  private destroyed = false;
  private quadtree = new SpatialQuadtree();
  private allNodes: readonly GpuNodeSnapshot[] = [];
  private allEdges: readonly GpuEdgeSnapshot[] = [];
  private readonly nodeInstanceData = new Float32Array(MAX_NODE_INSTANCES * 16);
  private readonly edgeInstanceData = new Float32Array(MAX_EDGE_INSTANCES * 12);
  private readonly uniformData = new Float32Array(8);
  private readonly visibleScratch: GpuNodeSnapshot[] = [];
  private widthCss = 1;
  private heightCss = 1;
  private dpr = 1;
  private frameCounter = 0;
  private lastTelemetryAt = 0;
  private frameAccumMs = 0;
  private onBackendChange?: ((backend: CanvasGpuBackend) => void) | undefined;

  constructor(canvas: HTMLCanvasElement, onBackendChange?: (backend: CanvasGpuBackend) => void) {
    this.canvas = canvas;
    this.onBackendChange = onBackendChange;
  }

  get activeBackend(): CanvasGpuBackend {
    return this.backend;
  }

  async initialize(preference: CanvasRendererPreference): Promise<CanvasGpuBackend> {
    const t0 = performance.now();
    if (preference === "react-flow") {
      this.setBackend("react-flow", "React Flow (经典模式)", null, performance.now() - t0);
      return "react-flow";
    }

    let fallbackReason: string | null = null;
    if (preference === "auto" || preference === "webgpu") {
      try {
        const label = await withVisibleTimeout(this.initWebGpu(), STARTUP_BUDGET_MS);
        if (this.destroyed) {
          this.disposeGpu();
          return "react-flow";
        }
        this.setBackend("webgpu", label, null, performance.now() - t0);
        return "webgpu";
      } catch (err: unknown) {
        fallbackReason = err instanceof Error ? err.message : String(err);
        this.disposeGpu();
        if (preference === "webgpu") {
          this.setBackend("react-flow", "React Flow (WebGPU 不可用)", fallbackReason, performance.now() - t0);
          return "react-flow";
        }
      }
    }

    if (preference === "auto" || preference === "webgl2") {
      try {
        const label = this.initWebGl2();
        this.setBackend("webgl2", label, fallbackReason, performance.now() - t0);
        return "webgl2";
      } catch (err: unknown) {
        const glReason = err instanceof Error ? err.message : String(err);
        this.setBackend("react-flow", "React Flow (已降级)", fallbackReason ? `${fallbackReason}；${glReason}` : glReason, performance.now() - t0);
        return "react-flow";
      }
    }

    this.setBackend("react-flow", "React Flow", fallbackReason, performance.now() - t0);
    return "react-flow";
  }

  private setBackend(
    backend: CanvasGpuBackend,
    adapterLabel: string,
    fallbackReason: string | null,
    startupMs: number,
  ): void {
    this.backend = backend;
    publishTelemetry({
      backend,
      preference: currentPreference,
      adapterLabel,
      fallbackReason,
      startupMs: Math.round(startupMs),
    });
    this.onBackendChange?.(backend);
  }

  private async initWebGpu(): Promise<string> {
    const gpu = (navigator as unknown as { gpu?: NavigatorGpuLike }).gpu;
    if (!gpu) throw new Error("当前 WebView 不支持 WebGPU");
    const adapter = await gpu.requestAdapter({ powerPreference: "high-performance" });
    if (!adapter) throw new Error("未检测到可用的 WebGPU 适配器");
    const device = await adapter.requestDevice();
    const context = this.canvas.getContext("webgpu") as unknown as GpuCanvasContextLike | null;
    if (!context) {
      device.destroy();
      throw new Error("无法创建 WebGPU 画布上下文");
    }
    const format = gpu.getPreferredCanvasFormat();
    context.configure({ device, format, alphaMode: "premultiplied" });

    const uniformBuffer = device.createBuffer({
      size: 32,
      usage: GPUBufferUsage.UNIFORM | GPUBufferUsage.COPY_DST,
    });
    const nodeBuffer = device.createBuffer({
      size: this.nodeInstanceData.byteLength,
      usage: GPUBufferUsage.VERTEX | GPUBufferUsage.COPY_DST,
    });
    const edgeBuffer = device.createBuffer({
      size: this.edgeInstanceData.byteLength,
      usage: GPUBufferUsage.VERTEX | GPUBufferUsage.COPY_DST,
    });

    const blend = {
      color: { srcFactor: "src-alpha", dstFactor: "one-minus-src-alpha", operation: "add" },
      alpha: { srcFactor: "one", dstFactor: "one-minus-src-alpha", operation: "add" },
    };

    const gridMod = device.createShaderModule({ code: WGSL_GRID });
    const gridPipeline = device.createRenderPipeline({
      layout: "auto",
      vertex: { module: gridMod, entryPoint: "vs" },
      fragment: { module: gridMod, entryPoint: "fs", targets: [{ format, blend }] },
      primitive: { topology: "triangle-list" },
    }) as { getBindGroupLayout(index: number): unknown };

    const nodeMod = device.createShaderModule({ code: WGSL_NODES });
    const nodePipeline = device.createRenderPipeline({
      layout: "auto",
      vertex: {
        module: nodeMod,
        entryPoint: "vs",
        buffers: [{
          arrayStride: 64,
          stepMode: "instance",
          attributes: [
            { shaderLocation: 0, offset: 0, format: "float32x4" },
            { shaderLocation: 1, offset: 16, format: "float32x4" },
            { shaderLocation: 2, offset: 32, format: "float32x4" },
            { shaderLocation: 3, offset: 48, format: "float32x4" },
          ],
        }],
      },
      fragment: { module: nodeMod, entryPoint: "fs", targets: [{ format, blend }] },
      primitive: { topology: "triangle-list" },
    }) as { getBindGroupLayout(index: number): unknown };

    const edgeMod = device.createShaderModule({ code: WGSL_EDGES });
    const edgePipeline = device.createRenderPipeline({
      layout: "auto",
      vertex: {
        module: edgeMod,
        entryPoint: "vs",
        buffers: [{
          arrayStride: 48,
          stepMode: "instance",
          attributes: [
            { shaderLocation: 0, offset: 0, format: "float32x4" },
            { shaderLocation: 1, offset: 16, format: "float32x4" },
            { shaderLocation: 2, offset: 32, format: "float32x4" },
          ],
        }],
      },
      fragment: { module: edgeMod, entryPoint: "fs", targets: [{ format, blend }] },
      primitive: { topology: "triangle-strip" },
    }) as { getBindGroupLayout(index: number): unknown };

    const gridBindGroup = device.createBindGroup({
      layout: gridPipeline.getBindGroupLayout(0),
      entries: [{ binding: 0, resource: { buffer: uniformBuffer } }],
    });
    const nodeBindGroup = device.createBindGroup({
      layout: nodePipeline.getBindGroupLayout(0),
      entries: [{ binding: 0, resource: { buffer: uniformBuffer } }],
    });
    const edgeBindGroup = device.createBindGroup({
      layout: edgePipeline.getBindGroupLayout(0),
      entries: [{ binding: 0, resource: { buffer: uniformBuffer } }],
    });

    this.gpuState = {
      device,
      context,
      uniformBuffer,
      nodeBuffer,
      edgeBuffer,
      gridPipeline,
      nodePipeline,
      edgePipeline,
      gridBindGroup,
      nodeBindGroup,
      edgeBindGroup,
    };

    void device.lost.then((info) => {
      if (this.destroyed) return;
      this.disposeGpu();
      this.setBackend("react-flow", "React Flow (WebGPU 设备丢失)", info?.message ?? "GPU 设备已重置", 0);
    });

    const info = adapter.info;
    return [info?.description, info?.vendor, info?.architecture].filter(Boolean).join(" · ") || "WebGPU Hardware";
  }

  private initWebGl2(): string {
    const gl = this.canvas.getContext("webgl2", {
      alpha: true,
      antialias: true,
      powerPreference: "high-performance",
      premultipliedAlpha: true,
    });
    if (!gl) throw new Error("当前环境不支持 WebGL2");
    const gridProg = compileGlProgram(gl, GLSL_GRID_VS, GLSL_GRID_FS);
    const nodeProg = compileGlProgram(gl, GLSL_NODE_VS, GLSL_NODE_FS);
    const edgeProg = compileGlProgram(gl, GLSL_EDGE_VS, GLSL_EDGE_FS);

    const emptyVao = gl.createVertexArray();
    const nodeVao = gl.createVertexArray();
    const nodeVbo = gl.createBuffer();
    const edgeVao = gl.createVertexArray();
    const edgeVbo = gl.createBuffer();
    if (!emptyVao || !nodeVao || !nodeVbo || !edgeVao || !edgeVbo) {
      throw new Error("WebGL2 VAO/VBO 初始化失败");
    }

    gl.bindVertexArray(nodeVao);
    gl.bindBuffer(gl.ARRAY_BUFFER, nodeVbo);
    gl.bufferData(gl.ARRAY_BUFFER, this.nodeInstanceData.byteLength, gl.DYNAMIC_DRAW);
    for (let loc = 0; loc < 4; loc++) {
      gl.enableVertexAttribArray(loc);
      gl.vertexAttribPointer(loc, 4, gl.FLOAT, false, 64, loc * 16);
      gl.vertexAttribDivisor(loc, 1);
    }

    gl.bindVertexArray(edgeVao);
    gl.bindBuffer(gl.ARRAY_BUFFER, edgeVbo);
    gl.bufferData(gl.ARRAY_BUFFER, this.edgeInstanceData.byteLength, gl.DYNAMIC_DRAW);
    for (let loc = 0; loc < 3; loc++) {
      gl.enableVertexAttribArray(loc);
      gl.vertexAttribPointer(loc, 4, gl.FLOAT, false, 48, loc * 16);
      gl.vertexAttribDivisor(loc, 1);
    }
    gl.bindVertexArray(null);

    this.canvas.addEventListener(
      "webglcontextlost",
      (ev) => {
        ev.preventDefault();
        if (this.destroyed) return;
        this.setBackend("react-flow", "React Flow (WebGL2 上下文丢失)", "WebGL2 上下文丢失已熔断", 0);
      },
      { once: true },
    );

    this.glState = { gl, gridProg, nodeProg, edgeProg, nodeVao, nodeVbo, edgeVao, edgeVbo, emptyVao };
    const debugExt = gl.getExtension("WEBGL_debug_renderer_info");
    const renderer = debugExt ? String(gl.getParameter(debugExt.UNMASKED_RENDERER_WEBGL) ?? "") : "";
    return renderer || "WebGL2 Hardware";
  }

  resize(widthCss: number, heightCss: number): void {
    this.widthCss = Math.max(1, widthCss);
    this.heightCss = Math.max(1, heightCss);
    this.dpr = Math.min(window.devicePixelRatio || 1, 2);
    const targetW = Math.max(1, Math.round(this.widthCss * this.dpr));
    const targetH = Math.max(1, Math.round(this.heightCss * this.dpr));
    if (this.canvas.width !== targetW || this.canvas.height !== targetH) {
      this.canvas.width = targetW;
      this.canvas.height = targetH;
    }
  }

  setScene(nodes: readonly GpuNodeSnapshot[], edges: readonly GpuEdgeSnapshot[]): void {
    this.allNodes = nodes;
    this.allEdges = edges;
    this.quadtree.rebuild(nodes);
  }

  render(viewport: GpuViewport, nowMs: number, renderNodes: boolean, renderEdges: boolean): void {
    if (this.destroyed || this.backend === "react-flow") return;
    const frameStart = performance.now();
    const zoom = Math.max(0.02, viewport.zoom);
    const worldBounds: Bounds = {
      minX: -viewport.x / zoom - 160,
      minY: -viewport.y / zoom - 160,
      maxX: (this.widthCss - viewport.x) / zoom + 160,
      maxY: (this.heightCss - viewport.y) / zoom + 160,
    };

    // Pack visible nodes via quadtree
    this.visibleScratch.length = 0;
    this.quadtree.query(worldBounds, this.visibleScratch);
    const nodeCount = renderNodes ? Math.min(this.visibleScratch.length, MAX_NODE_INSTANCES) : 0;
    for (let i = 0; i < nodeCount; i++) {
      const n = this.visibleScratch[i]!;
      const o = i * 16;
      this.nodeInstanceData[o] = n.x;
      this.nodeInstanceData[o + 1] = n.y;
      this.nodeInstanceData[o + 2] = n.width;
      this.nodeInstanceData[o + 3] = n.height;
      // Fill RGBA
      if (n.isGroup) {
        this.nodeInstanceData[o + 4] = 0.14;
        this.nodeInstanceData[o + 5] = 0.16;
        this.nodeInstanceData[o + 6] = 0.2;
        this.nodeInstanceData[o + 7] = 0.26;
      } else {
        this.nodeInstanceData[o + 4] = 0.098;
        this.nodeInstanceData[o + 5] = 0.118;
        this.nodeInstanceData[o + 6] = 0.149;
        this.nodeInstanceData[o + 7] = zoom < 0.45 ? 0.92 : 0.18;
      }
      // Border RGBA
      if (n.highlighted) {
        this.nodeInstanceData[o + 8] = 0.247;
        this.nodeInstanceData[o + 9] = 0.855;
        this.nodeInstanceData[o + 10] = 0.992;
        this.nodeInstanceData[o + 11] = 0.95;
      } else if (n.selected) {
        this.nodeInstanceData[o + 8] = 0.659;
        this.nodeInstanceData[o + 9] = 0.659;
        this.nodeInstanceData[o + 10] = 0.659;
        this.nodeInstanceData[o + 11] = 0.95;
      } else {
        this.nodeInstanceData[o + 8] = 0.212;
        this.nodeInstanceData[o + 9] = 0.212;
        this.nodeInstanceData[o + 10] = 0.212;
        this.nodeInstanceData[o + 11] = zoom < 0.45 ? 0.8 : 0.35;
      }
      // Meta: cornerRadius, strokeWidth
      this.nodeInstanceData[o + 12] = n.isGroup ? 16 : 12;
      this.nodeInstanceData[o + 13] = n.selected || n.highlighted ? 2.2 : 1.1;
      this.nodeInstanceData[o + 14] = 0;
      this.nodeInstanceData[o + 15] = 0;
    }

    // Pack visible edges
    let edgeCount = 0;
    if (renderEdges) {
      for (const e of this.allEdges) {
        if (edgeCount >= MAX_EDGE_INSTANCES) break;
        const minEx = Math.min(e.sx, e.tx);
        const maxEx = Math.max(e.sx, e.tx);
        const minEy = Math.min(e.sy, e.ty);
        const maxEy = Math.max(e.sy, e.ty);
        if (maxEx < worldBounds.minX || minEx > worldBounds.maxX || maxEy < worldBounds.minY || minEy > worldBounds.maxY) {
          continue;
        }
        const o = edgeCount * 12;
        this.edgeInstanceData[o] = e.sx;
        this.edgeInstanceData[o + 1] = e.sy;
        this.edgeInstanceData[o + 2] = e.tx;
        this.edgeInstanceData[o + 3] = e.ty;
        if (e.selected) {
          this.edgeInstanceData[o + 4] = 0.247;
          this.edgeInstanceData[o + 5] = 0.855;
          this.edgeInstanceData[o + 6] = 0.992;
          this.edgeInstanceData[o + 7] = 0.95;
        } else {
          this.edgeInstanceData[o + 4] = 0.525;
          this.edgeInstanceData[o + 5] = 0.565;
          this.edgeInstanceData[o + 6] = 0.612;
          this.edgeInstanceData[o + 7] = 0.55;
        }
        this.edgeInstanceData[o + 8] = e.selected ? 2.4 : 1.6;
        this.edgeInstanceData[o + 9] = e.selected || e.active ? 1.0 : 0.0;
        this.edgeInstanceData[o + 10] = 0;
        this.edgeInstanceData[o + 11] = 0;
        edgeCount++;
      }
    }

    const timeSec = nowMs * 0.001;
    if (this.backend === "webgpu" && this.gpuState) {
      this.renderWebGpu(this.gpuState, viewport, timeSec, nodeCount, edgeCount);
    } else if (this.backend === "webgl2" && this.glState) {
      this.renderWebGl2(this.glState, viewport, timeSec, nodeCount, edgeCount);
    }

    const dt = performance.now() - frameStart;
    this.frameCounter++;
    this.frameAccumMs += dt;
    if (nowMs - this.lastTelemetryAt >= 650) {
      const elapsedSec = Math.max(0.05, (nowMs - this.lastTelemetryAt) / 1000);
      const fps = this.lastTelemetryAt === 0 ? 60 : Math.min(240, Math.round(this.frameCounter / elapsedSec));
      const avgMs = Math.round((this.frameAccumMs / Math.max(1, this.frameCounter)) * 100) / 100;
      this.frameCounter = 0;
      this.frameAccumMs = 0;
      this.lastTelemetryAt = nowMs;
      publishTelemetry({
        fps,
        frameTimeMs: avgMs,
        visibleNodes: this.visibleScratch.length,
        totalNodes: this.allNodes.length,
        visibleEdges: edgeCount,
        totalEdges: this.allEdges.length,
      });
    }
  }

  private renderWebGpu(
    s: WebGpuState,
    viewport: GpuViewport,
    timeSec: number,
    nodeCount: number,
    edgeCount: number,
  ): void {
    this.uniformData[0] = this.widthCss;
    this.uniformData[1] = this.heightCss;
    this.uniformData[2] = viewport.x;
    this.uniformData[3] = viewport.y;
    this.uniformData[4] = viewport.zoom;
    this.uniformData[5] = timeSec;
    this.uniformData[6] = this.dpr;
    this.uniformData[7] = 0;
    s.device.queue.writeBuffer(s.uniformBuffer, 0, this.uniformData);
    if (nodeCount > 0) {
      s.device.queue.writeBuffer(s.nodeBuffer, 0, this.nodeInstanceData.subarray(0, nodeCount * 16));
    }
    if (edgeCount > 0) {
      s.device.queue.writeBuffer(s.edgeBuffer, 0, this.edgeInstanceData.subarray(0, edgeCount * 12));
    }

    const encoder = s.device.createCommandEncoder();
    const pass = encoder.beginRenderPass({
      colorAttachments: [{
        view: s.context.getCurrentTexture().createView(),
        clearValue: { r: 0, g: 0, b: 0, a: 0 },
        loadOp: "clear",
        storeOp: "store",
      }],
    });

    pass.setPipeline(s.gridPipeline);
    pass.setBindGroup(0, s.gridBindGroup);
    pass.draw(3, 1, 0, 0);

    if (edgeCount > 0) {
      pass.setPipeline(s.edgePipeline);
      pass.setBindGroup(0, s.edgeBindGroup);
      pass.setVertexBuffer(0, s.edgeBuffer);
      pass.draw((EDGE_SEGMENTS + 1) * 2, edgeCount, 0, 0);
    }

    if (nodeCount > 0) {
      pass.setPipeline(s.nodePipeline);
      pass.setBindGroup(0, s.nodeBindGroup);
      pass.setVertexBuffer(0, s.nodeBuffer);
      pass.draw(6, nodeCount, 0, 0);
    }

    pass.end();
    s.device.queue.submit([encoder.finish()]);
  }

  private renderWebGl2(
    s: WebGl2State,
    viewport: GpuViewport,
    timeSec: number,
    nodeCount: number,
    edgeCount: number,
  ): void {
    const { gl } = s;
    gl.viewport(0, 0, this.canvas.width, this.canvas.height);
    gl.clearColor(0, 0, 0, 0);
    gl.clear(gl.COLOR_BUFFER_BIT);
    gl.enable(gl.BLEND);
    gl.blendFunc(gl.SRC_ALPHA, gl.ONE_MINUS_SRC_ALPHA);

    // Pass 1: Dot grid
    gl.useProgram(s.gridProg);
    gl.bindVertexArray(s.emptyVao);
    gl.uniform2f(gl.getUniformLocation(s.gridProg, "u_res"), this.widthCss, this.heightCss);
    gl.uniform2f(gl.getUniformLocation(s.gridProg, "u_pan"), viewport.x, viewport.y);
    gl.uniform1f(gl.getUniformLocation(s.gridProg, "u_zoom"), viewport.zoom);
    gl.uniform1f(gl.getUniformLocation(s.gridProg, "u_dpr"), this.dpr);
    gl.drawArrays(gl.TRIANGLES, 0, 3);

    // Pass 2: Edges
    if (edgeCount > 0) {
      gl.useProgram(s.edgeProg);
      gl.bindVertexArray(s.edgeVao);
      gl.bindBuffer(gl.ARRAY_BUFFER, s.edgeVbo);
      gl.bufferSubData(gl.ARRAY_BUFFER, 0, this.edgeInstanceData.subarray(0, edgeCount * 12));
      gl.uniform2f(gl.getUniformLocation(s.edgeProg, "u_res"), this.widthCss, this.heightCss);
      gl.uniform2f(gl.getUniformLocation(s.edgeProg, "u_pan"), viewport.x, viewport.y);
      gl.uniform1f(gl.getUniformLocation(s.edgeProg, "u_zoom"), viewport.zoom);
      gl.uniform1f(gl.getUniformLocation(s.edgeProg, "u_time"), timeSec);
      gl.drawArraysInstanced(gl.TRIANGLE_STRIP, 0, (EDGE_SEGMENTS + 1) * 2, edgeCount);
    }

    // Pass 3: Nodes
    if (nodeCount > 0) {
      gl.useProgram(s.nodeProg);
      gl.bindVertexArray(s.nodeVao);
      gl.bindBuffer(gl.ARRAY_BUFFER, s.nodeVbo);
      gl.bufferSubData(gl.ARRAY_BUFFER, 0, this.nodeInstanceData.subarray(0, nodeCount * 16));
      gl.uniform2f(gl.getUniformLocation(s.nodeProg, "u_res"), this.widthCss, this.heightCss);
      gl.uniform2f(gl.getUniformLocation(s.nodeProg, "u_pan"), viewport.x, viewport.y);
      gl.uniform1f(gl.getUniformLocation(s.nodeProg, "u_zoom"), viewport.zoom);
      gl.drawArraysInstanced(gl.TRIANGLES, 0, 6, nodeCount);
    }

    gl.bindVertexArray(null);
  }

  private disposeGpu(): void {
    if (this.gpuState) {
      this.gpuState.uniformBuffer.destroy();
      this.gpuState.nodeBuffer.destroy();
      this.gpuState.edgeBuffer.destroy();
      this.gpuState.device.destroy();
      this.gpuState = null;
    }
    if (this.glState) {
      const { gl } = this.glState;
      gl.deleteProgram(this.glState.gridProg);
      gl.deleteProgram(this.glState.nodeProg);
      gl.deleteProgram(this.glState.edgeProg);
      gl.deleteBuffer(this.glState.nodeVbo);
      gl.deleteBuffer(this.glState.edgeVbo);
      gl.deleteVertexArray(this.glState.nodeVao);
      gl.deleteVertexArray(this.glState.edgeVao);
      gl.deleteVertexArray(this.glState.emptyVao);
      this.glState = null;
    }
  }

  dispose(): void {
    this.destroyed = true;
    this.disposeGpu();
  }
}
