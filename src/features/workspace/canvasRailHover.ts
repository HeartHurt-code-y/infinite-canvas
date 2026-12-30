/**
 * LibTV 侧栏入口与抽屉共享的纯前端交互算法：
 * 1. 32 点鼠标轨迹斜向悬停保护（避免斜向移入抽屉时误切相邻入口）
 * 2. 左侧栏 7 项图标悬停微动效（layers / shapes / folder / nodes / toolbox / orbit / clapperboard）
 * 3. 抽屉进出场弹簧过渡动画
 */

export interface SidebarPoint {
  readonly x: number;
  readonly y: number;
}

export type SidebarMotionKind =
  | "layers"
  | "shapes"
  | "folder"
  | "nodes"
  | "toolbox"
  | "orbit"
  | "clapperboard";

export const SIDEBAR_HOVER_TRAJECTORY_LIMIT = 32;
export const SIDEBAR_HOVER_Y_TOLERANCE = 64;
export const SIDEBAR_HOVER_SWITCH_DELAY_MS = 100;
export const SIDEBAR_HOVER_PROTECTED_ATTR = "data-sidebar-hover-protected";

const MOTION_DURATIONS_MS: Record<SidebarMotionKind, number> = {
  shapes: 560,
  folder: 580,
  nodes: 560,
  toolbox: 620,
  clapperboard: 680,
  orbit: 900,
  layers: 680,
};

interface PartSpec {
  readonly part: string;
  readonly delay: number;
  readonly dx: number;
  readonly dy: number;
  readonly rotate: number;
  readonly origin: string;
}

const SPRING_MOTION_PARTS: Partial<Record<SidebarMotionKind, readonly PartSpec[]>> = {
  shapes: [
    { part: "circle", delay: 0, dx: 0.95, dy: 2.1, rotate: 0, origin: "11.9366px 15.8953px" },
    { part: "triangle", delay: 45, dx: -1.5, dy: -0.7, rotate: -12, origin: "6px 10px" },
    { part: "square", delay: 80, dx: 1.1, dy: -1.2, rotate: 13, origin: "15px 7px" },
  ],
  folder: [{ part: "papers", delay: 0, dx: 0, dy: -2.3, rotate: 0, origin: "11px 17px" }],
  nodes: [
    { part: "cursor", delay: 0, dx: -1.6, dy: -1.4, rotate: -8, origin: "12.7px 12.7px" },
    { part: "network", delay: 145, dx: 0, dy: -0.35, rotate: 0, origin: "5.5px 5.5px" },
  ],
  toolbox: [
    { part: "pencil", delay: 0, dx: 0, dy: -2.6, rotate: -8, origin: "6.4px 10px" },
    { part: "ruler", delay: 70, dx: 0, dy: -1.8, rotate: 7, origin: "14.6px 10px" },
  ],
  clapperboard: [
    { part: "lid", delay: 0, dx: 0, dy: 0, rotate: -27, origin: "2.52083px 8.9375px" },
    { part: "body", delay: 280, dx: 0, dy: 0.65, rotate: 0, origin: "11px 18px" },
  ],
};

interface StoppableMotion {
  readonly finished: Promise<unknown>;
  cancel(): void;
}

export function createSidebarTrajectoryTracker() {
  const points: SidebarPoint[] = [];
  return {
    record(x: number, y: number) {
      const last = points[points.length - 1];
      if (last && last.x === x && last.y === y) return;
      points.push({ x, y });
      if (points.length > SIDEBAR_HOVER_TRAJECTORY_LIMIT) points.shift();
    },
    reset() {
      points.length = 0;
    },
    isProtected(x: number, y: number) {
      const last = points[points.length - 1];
      return (
        points.some((point) => Math.abs(y - point.y) <= SIDEBAR_HOVER_Y_TOLERANCE && x - point.x > 2) ||
        Boolean(last && x > last.x && x - last.x >= Math.abs(y - last.y))
      );
    },
    hasHistory() {
      return points.length > 0;
    },
    lastPoint(): SidebarPoint | undefined {
      return points[points.length - 1];
    },
  };
}

/** 欠衰减阻尼弹簧阶跃响应：1 - e^(-7.5t) * (cos(11t) + (7.5/11)*sin(11t)) */
function dampedSpringStep(t: number): number {
  return 1 - Math.exp(-7.5 * t) * (Math.cos(11 * t) + (7.5 / 11) * Math.sin(11 * t));
}

export function buildToolboxKeyframes(dx: number, dy: number, rotateDeg = 0): Keyframe[] {
  return Array.from({ length: 61 }, (_, index) => {
    const progress = index / 60;
    let scale =
      progress < 0.38
        ? 1 - Math.pow(1 - progress / 0.38, 3)
        : 1 - dampedSpringStep((progress - 0.38) / 0.62);
    scale *= 1.1;
    if (index === 60) scale = 0;
    return {
      offset: progress,
      transform: `translate(${dx * scale}px, ${dy * scale}px) rotate(${rotateDeg * scale}deg)`,
    };
  });
}

function canPlayHoverMotion(): boolean {
  return (
    typeof window !== "undefined" &&
    typeof window.matchMedia === "function" &&
    window.matchMedia("(hover: hover) and (pointer: fine)").matches &&
    !window.matchMedia("(prefers-reduced-motion: reduce)").matches
  );
}

const activeAnimations = new Map<HTMLElement, StoppableMotion[]>();
let reducedMotionQuery: MediaQueryList | null = null;

function cancelElementMotion(button: HTMLElement) {
  const running = activeAnimations.get(button);
  activeAnimations.delete(button);
  button.removeAttribute("data-playing");
  running?.forEach((animation) => animation.cancel());
}

function ensureReducedMotionWatcher() {
  if (reducedMotionQuery || typeof window === "undefined" || typeof window.matchMedia !== "function") return;
  reducedMotionQuery = window.matchMedia("(prefers-reduced-motion: reduce)");
  reducedMotionQuery.addEventListener("change", () => {
    if (reducedMotionQuery?.matches) {
      for (const button of Array.from(activeAnimations.keys())) cancelElementMotion(button);
    }
  });
}

function runOrbitMotion(button: HTMLElement): StoppableMotion | null {
  const arc = button.querySelector<SVGPathElement>("[data-orbit-arc]");
  const arrow = button.querySelector<SVGPathElement>("[data-orbit-arrow]");
  if (!arc || !arrow) return null;

  const baseAngle = (-148 * Math.PI) / 180;
  const tangent = (angle: number) => Math.atan2(2.7842 * Math.cos(angle), -8.0088 * Math.sin(angle));
  const baseTangent = tangent(baseAngle);
  const pointAt = (angle: number): readonly [number, number] => [
    10 + 8.0088 * Math.cos(angle),
    15.4658 + 2.7842 * Math.sin(angle),
  ];
  const basePoint = pointAt(baseAngle);

  const render = (progress: number) => {
    const head = baseAngle + progress * Math.PI * 2;
    const samples = Array.from({ length: 81 }, (_, idx) => pointAt(head - (idx / 80) * Math.PI * (4 / 3)));
    arc.setAttribute("d", samples.map(([x, y], idx) => `${idx ? "L" : "M"}${x} ${y}`).join(" "));
    const current = pointAt(head);
    const angleDeg = ((tangent(head) - baseTangent) * 180) / Math.PI;
    arrow.setAttribute(
      "transform",
      `translate(${current[0] - basePoint[0]} ${current[1] - basePoint[1]}) rotate(${angleDeg} ${basePoint[0]} ${basePoint[1]})`,
    );
  };

  let rafId = 0;
  let resolveDone: () => void = () => undefined;
  let rejectDone: (reason?: unknown) => void = () => undefined;
  const finished = new Promise<void>((resolve, reject) => {
    resolveDone = resolve;
    rejectDone = reject;
  });
  const startTime = performance.now();

  const tick = (now: number) => {
    const t = Math.min(1, (now - startTime) / MOTION_DURATIONS_MS.orbit);
    render(1 - Math.pow(1 - t, 3));
    if (t < 1) {
      rafId = requestAnimationFrame(tick);
    } else {
      resolveDone();
    }
  };

  render(0);
  rafId = requestAnimationFrame(tick);
  return {
    finished,
    cancel() {
      cancelAnimationFrame(rafId);
      rejectDone(new Error("cancelled"));
    },
  };
}

function runLayersMotion(button: HTMLElement): StoppableMotion | null {
  const outgoing = button.querySelector<SVGElement>('[data-layer="outgoing"]');
  const middle = button.querySelector<SVGElement>('[data-layer="middle"]');
  const incoming = button.querySelector<SVGElement>('[data-layer="incoming"]');
  const coverTopMiddle = button.querySelector<SVGElement>('[data-layer-cover="top-middle"]');
  const coverTopIncoming = button.querySelector<SVGElement>('[data-layer-cover="top-incoming"]');
  const coverMiddle = button.querySelector<SVGElement>('[data-layer-cover="middle"]');
  if (!outgoing || !middle || !incoming || !coverTopMiddle || !coverTopIncoming || !coverMiddle) return null;

  const clamp01 = (v: number) => Math.max(0, Math.min(1, v));
  const springNorm = (v: number) => (v === 1 ? 1 : dampedSpringStep(v) / dampedSpringStep(1));

  const render = (t: number) => {
    const outScale = Math.pow(1 - clamp01(t / 0.28), 2);
    const maxRise = Math.max(0, 1 - (9.521 * outScale + 0.22) / 5.2285);
    const midProgress = outScale > 0 ? Math.min(springNorm(t), maxRise) : springNorm(t);
    const inRaw = clamp01((t - 0.1) / 0.48);
    const inScale = inRaw === 0 ? 0 : 1 + 1.9 * Math.pow(inRaw - 1, 3) + 0.9 * Math.pow(inRaw - 1, 2);

    const outTransform = `translate(10 2.62537) scale(${outScale}) translate(-10 -2.62537)`;
    const midTransform = `translate(0 ${5.2285 * (1 - midProgress)})`;
    const inTransform = `translate(10 17.37456) scale(${inScale}) translate(-10 -17.37456) translate(0 5.2285)`;

    outgoing.setAttribute("transform", outTransform);
    coverTopMiddle.setAttribute("transform", outTransform);
    coverTopIncoming.setAttribute("transform", outTransform);
    middle.setAttribute("transform", midTransform);
    coverMiddle.setAttribute("transform", midTransform);
    incoming.setAttribute("transform", inTransform);
  };

  let rafId = 0;
  let resolveDone: () => void = () => undefined;
  let rejectDone: (reason?: unknown) => void = () => undefined;
  const finished = new Promise<void>((resolve, reject) => {
    resolveDone = resolve;
    rejectDone = reject;
  });
  const startTime = performance.now();

  const tick = (now: number) => {
    const t = Math.min(1, (now - startTime) / MOTION_DURATIONS_MS.layers);
    render(t);
    if (t < 1) {
      rafId = requestAnimationFrame(tick);
    } else {
      resolveDone();
    }
  };

  render(0);
  rafId = requestAnimationFrame(tick);
  return {
    finished,
    cancel() {
      cancelAnimationFrame(rafId);
      rejectDone(new Error("cancelled"));
    },
  };
}

export function playSidebarIconMotion(button: HTMLElement) {
  ensureReducedMotionWatcher();
  if (!canPlayHoverMotion() || activeAnimations.has(button)) return;
  if (button.hasAttribute(SIDEBAR_HOVER_PROTECTED_ATTR)) return;
  if (button.getAttribute("aria-pressed") === "true" && !button.hasAttribute("data-hover-opens")) return;

  const kind = button.dataset["icon"] as SidebarMotionKind | undefined;
  if (!kind || !(kind in MOTION_DURATIONS_MS)) return;
  if (!button.querySelector("[data-motion]")) return;

  button.setAttribute("data-playing", "");
  const motions: StoppableMotion[] = [];

  if (kind === "orbit") {
    const orbit = runOrbitMotion(button);
    if (orbit) motions.push(orbit);
  } else if (kind === "layers") {
    const layers = runLayersMotion(button);
    if (layers) motions.push(layers);
  } else {
    const specs = SPRING_MOTION_PARTS[kind];
    if (specs) {
      const totalDuration = MOTION_DURATIONS_MS[kind];
      for (const spec of specs) {
        const part = button.querySelector<SVGElement>(`[data-part="${spec.part}"]`);
        if (!part || typeof part.animate !== "function") continue;
        part.style.transformOrigin = spec.origin;
        motions.push(
          part.animate(buildToolboxKeyframes(spec.dx, spec.dy, spec.rotate), {
            duration: totalDuration - spec.delay,
            delay: spec.delay,
            easing: "linear",
            fill: "none",
          }),
        );
      }
    }
  }

  if (!motions.length) {
    button.removeAttribute("data-playing");
    return;
  }

  activeAnimations.set(button, motions);
  Promise.allSettled(motions.map((motion) => motion.finished)).then(() => {
    if (activeAnimations.get(button) === motions) {
      activeAnimations.delete(button);
      button.removeAttribute("data-playing");
    }
  });
}

export function stopSidebarIconMotion(button: HTMLElement) {
  cancelElementMotion(button);
}

export function playToolboxMotion(button: HTMLElement) {
  playSidebarIconMotion(button);
}

export function stopToolboxMotion(button: HTMLElement) {
  stopSidebarIconMotion(button);
}

/**
 * 抽屉进出场弹簧曲线采样（对齐 Framer Motion spring duration + bounce: 0.1）
 * 仅作用于 opacity 与 translateX(-4px) ↔ 0px。
 */
export function animateDrawerPresence(
  element: HTMLElement,
  opening: boolean,
  instant: boolean,
  onDone?: () => void,
): (() => void) | undefined {
  const reduced =
    typeof window !== "undefined" &&
    typeof window.matchMedia === "function" &&
    window.matchMedia("(prefers-reduced-motion: reduce)").matches;
  if (reduced || instant || typeof element.animate !== "function") {
    element.style.opacity = opening ? "1" : "0";
    element.style.transform = opening ? "none" : "translateX(-4px)";
    onDone?.();
    return undefined;
  }
  const computed = getComputedStyle(element);
  const startOpacity = Number.isFinite(Number(computed.opacity)) ? Number(computed.opacity) : opening ? 0 : 1;
  const startTransform = computed.transform && computed.transform !== "none"
    ? computed.transform
    : opening ? "translateX(-4px)" : "translateX(0px)";
  const targetOpacity = opening ? 1 : 0;
  const targetTransform = opening ? "translateX(0px)" : "translateX(-4px)";
  const duration = opening ? 300 : 200;
  // bounce = 0.1 轻度欠衰减弹簧近似曲线
  const animation = element.animate(
    [
      { opacity: startOpacity, transform: startTransform },
      { opacity: targetOpacity, transform: targetTransform },
    ],
    {
      duration,
      easing: opening ? "cubic-bezier(0.22, 1.1, 0.36, 1)" : "cubic-bezier(0.4, 0, 1, 1)",
      fill: "forwards",
    },
  );
  let stopped = false;
  animation.finished.then(
    () => {
      if (stopped) return;
      element.style.opacity = String(targetOpacity);
      element.style.transform = opening ? "none" : "translateX(-4px)";
      animation.cancel();
      onDone?.();
    },
    () => {
      // 被中断时保留当前计算态，交由下一轮动画无缝接管
    },
  );
  return () => {
    stopped = true;
    const live = getComputedStyle(element);
    element.style.opacity = live.opacity;
    element.style.transform = live.transform;
    animation.cancel();
  };
}
