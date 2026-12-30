import type { ActorPoseMap, BoneId } from "./boxRigging";
import type { Vec } from "./boxProject";

/**
 * 3D 导演台多轨关键帧插值、贝塞尔速度曲线求解器与 6 种运动路径生成器
 */

export type EasingPreset = "linear" | "easeIn" | "easeOut" | "easeInOut" | "smooth" | "custom";
export type BezierCurveTuple = readonly [number, number, number, number];
export type MotionPathKind = "free" | "pencil" | "pen" | "circle" | "line" | "rect";

export interface BoxKeyframe {
  readonly id: string;
  readonly time: number;
  readonly position?: Vec;
  readonly rotation?: Vec;
  readonly scale?: Vec;
  readonly fov?: number;
  readonly target?: Vec;
  readonly pose?: ActorPoseMap;
  readonly easing: EasingPreset;
  readonly bezier?: BezierCurveTuple;
}

export const EASING_PRESETS: Record<Exclude<EasingPreset, "custom">, { readonly label: string; readonly bezier: BezierCurveTuple }> = {
  linear: { label: "线性", bezier: [0, 0, 1, 1] },
  easeIn: { label: "缓入", bezier: [0.42, 0, 1, 1] },
  easeOut: { label: "缓出", bezier: [0, 0, 0.58, 1] },
  easeInOut: { label: "缓入缓出", bezier: [0.42, 0, 0.58, 1] },
  smooth: { label: "平滑电影", bezier: [0.22, 1, 0.36, 1] },
};

export const MOTION_PATH_KINDS: readonly { readonly id: MotionPathKind; readonly label: string }[] = [
  { id: "free", label: "自由绘制" },
  { id: "pencil", label: "铅笔平滑" },
  { id: "pen", label: "钢笔折点" },
  { id: "circle", label: "圆环环绕" },
  { id: "line", label: "直线推轨" },
  { id: "rect", label: "矩形巡游" },
];

/** Newton-Raphson + 二分保底的三次贝塞尔速度曲线求解器 */
export function evaluateCubicBezier(x: number, x1: number, y1: number, x2: number, y2: number): number {
  const cx = Math.max(0, Math.min(1, x));
  if (cx <= 0) return 0;
  if (cx >= 1) return 1;
  if (x1 === y1 && x2 === y2) return cx;

  const sampleX = (t: number) => ((1 - 3 * x2 + 3 * x1) * t + (3 * x2 - 6 * x1)) * t * t + 3 * x1 * t;
  const sampleDerivX = (t: number) => (3 * (1 - 3 * x2 + 3 * x1) * t + 2 * (3 * x2 - 6 * x1)) * t + 3 * x1;
  const sampleY = (t: number) => ((1 - 3 * y2 + 3 * y1) * t + (3 * y2 - 6 * y1)) * t * t + 3 * y1 * t;

  let t = cx;
  for (let i = 0; i < 6; i++) {
    const err = sampleX(t) - cx;
    if (Math.abs(err) < 1e-5) break;
    const d = sampleDerivX(t);
    if (Math.abs(d) < 1e-5) break;
    t = Math.max(0, Math.min(1, t - err / d));
  }
  let lo = 0;
  let hi = 1;
  if (Math.abs(sampleX(t) - cx) > 1e-4) {
    t = cx;
    for (let i = 0; i < 12; i++) {
      const val = sampleX(t);
      if (val < cx) lo = t;
      else hi = t;
      t = (lo + hi) * 0.5;
    }
  }
  return sampleY(t);
}

export function resolveEasing(easing: EasingPreset, custom?: BezierCurveTuple): BezierCurveTuple {
  if (easing === "custom" && custom) return custom;
  if (easing !== "custom") return EASING_PRESETS[easing].bezier;
  return [0.42, 0, 0.58, 1];
}

function lerpVec(a: Vec, b: Vec, t: number): Vec {
  return [
    a[0] + (b[0] - a[0]) * t,
    a[1] + (b[1] - a[1]) * t,
    a[2] + (b[2] - a[2]) * t,
  ];
}

function lerpPose(a?: ActorPoseMap, b?: ActorPoseMap, t = 0): ActorPoseMap | undefined {
  if (!a && !b) return undefined;
  const out: ActorPoseMap = {};
  const keys = new Set<BoneId>([...(a ? (Object.keys(a) as BoneId[]) : []), ...(b ? (Object.keys(b) as BoneId[]) : [])]);
  for (const k of keys) {
    const va = a?.[k] ?? [0, 0, 0];
    const vb = b?.[k] ?? [0, 0, 0];
    out[k] = [
      va[0] + (vb[0] - va[0]) * t,
      va[1] + (vb[1] - va[1]) * t,
      va[2] + (vb[2] - va[2]) * t,
    ];
  }
  return out;
}

export interface EvaluatedTrackState {
  readonly position?: Vec;
  readonly rotation?: Vec;
  readonly scale?: Vec;
  readonly fov?: number;
  readonly target?: Vec;
  readonly pose?: ActorPoseMap;
}

export function evaluateKeyframes(keyframes: readonly BoxKeyframe[] | undefined, time: number): EvaluatedTrackState | null {
  if (!keyframes || keyframes.length === 0) return null;
  const sorted = [...keyframes].sort((a, b) => a.time - b.time);
  if (time <= sorted[0]!.time) return sorted[0]!;
  const last = sorted[sorted.length - 1]!;
  if (time >= last.time) return last;

  let prev = sorted[0]!;
  let next = last;
  for (let i = 0; i < sorted.length - 1; i++) {
    const a = sorted[i]!;
    const b = sorted[i + 1]!;
    if (time >= a.time && time <= b.time) {
      prev = a;
      next = b;
      break;
    }
  }
  const span = Math.max(1e-5, next.time - prev.time);
  const rawT = Math.max(0, Math.min(1, (time - prev.time) / span));
  const [x1, y1, x2, y2] = resolveEasing(next.easing, next.bezier);
  const eased = evaluateCubicBezier(rawT, x1, y1, x2, y2);

  const pose = prev.pose || next.pose ? lerpPose(prev.pose, next.pose, eased) : undefined;
  return {
    ...(prev.position && next.position ? { position: lerpVec(prev.position, next.position, eased) } : prev.position ? { position: prev.position } : {}),
    ...(prev.rotation && next.rotation ? { rotation: lerpVec(prev.rotation, next.rotation, eased) } : prev.rotation ? { rotation: prev.rotation } : {}),
    ...(prev.scale && next.scale ? { scale: lerpVec(prev.scale, next.scale, eased) } : prev.scale ? { scale: prev.scale } : {}),
    ...(prev.fov !== undefined && next.fov !== undefined ? { fov: prev.fov + (next.fov - prev.fov) * eased } : prev.fov !== undefined ? { fov: prev.fov } : {}),
    ...(prev.target && next.target ? { target: lerpVec(prev.target, next.target, eased) } : prev.target ? { target: prev.target } : {}),
    ...(pose ? { pose } : {}),
  };
}

/** 按选定路径模板围绕物体当前位置生成 6 种标准运动轨迹 */
export function generatePresetMotionPath(kind: MotionPathKind, origin: Vec, radius = 4): Vec[] {
  const [ox, oy, oz] = origin;
  if (kind === "line") {
    return [
      [ox, oy, oz],
      [Number((ox + radius * 1.5).toFixed(2)), oy, oz],
    ];
  }
  if (kind === "circle") {
    const pts: Vec[] = [];
    const steps = 24;
    for (let i = 0; i <= steps; i++) {
      const a = (i / steps) * Math.PI * 2;
      pts.push([Number((ox + Math.cos(a) * radius).toFixed(2)), oy, Number((oz + Math.sin(a) * radius).toFixed(2))]);
    }
    return pts;
  }
  if (kind === "rect") {
    const r = radius;
    return [
      [ox - r, oy, oz - r],
      [ox + r, oy, oz - r],
      [ox + r, oy, oz + r],
      [ox - r, oy, oz + r],
      [ox - r, oy, oz - r],
    ];
  }
  if (kind === "pen") {
    return [
      [ox, oy, oz],
      [ox + radius * 0.8, oy, oz - radius * 0.6],
      [ox + radius * 1.6, oy, oz + radius * 0.4],
      [ox + radius * 2.2, oy, oz - radius * 0.2],
    ];
  }
  return [
    [ox, oy, oz],
    [ox + radius * 0.5, oy, oz - radius * 0.4],
    [ox + radius * 1.2, oy, oz + radius * 0.3],
  ];
}

/** 对自由手绘/铅笔轨迹做拉普拉斯平滑重采样 */
export function smoothMotionPath(points: readonly Vec[], iterations = 2): Vec[] {
  if (points.length <= 2) return [...points];
  let curr = points.map((p) => [...p] as Vec);
  for (let it = 0; it < iterations; it++) {
    const next: Vec[] = [curr[0]!];
    for (let i = 1; i < curr.length - 1; i++) {
      const a = curr[i - 1]!;
      const b = curr[i]!;
      const c = curr[i + 1]!;
      next.push([
        Number((a[0] * 0.25 + b[0] * 0.5 + c[0] * 0.25).toFixed(3)),
        Number((a[1] * 0.25 + b[1] * 0.5 + c[1] * 0.25).toFixed(3)),
        Number((a[2] * 0.25 + b[2] * 0.5 + c[2] * 0.25).toFixed(3)),
      ]);
    }
    next.push(curr[curr.length - 1]!);
    curr = next;
  }
  return curr;
}
