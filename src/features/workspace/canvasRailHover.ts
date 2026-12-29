/**
 * LibTV 侧栏「全部功能」入口与抽屉共享的纯前端交互算法：
 * 1. 32 点鼠标轨迹斜向悬停保护（避免斜向移入抽屉时误切相邻入口）
 * 2. 工具箱图标 620ms 分段三次 ease-out + 欠衰减阻尼弹簧关键帧生成与 WAAPI 控制
 */

export interface SidebarPoint {
  readonly x: number;
  readonly y: number;
}

export const SIDEBAR_HOVER_TRAJECTORY_LIMIT = 32;
export const SIDEBAR_HOVER_Y_TOLERANCE = 64;
export const SIDEBAR_HOVER_SWITCH_DELAY_MS = 100;
export const SIDEBAR_HOVER_PROTECTED_ATTR = "data-sidebar-hover-protected";

const TOOLBOX_DURATION_MS = 620;
const TOOLBOX_PARTS: readonly {
  readonly part: "pencil" | "ruler";
  readonly delay: number;
  readonly dx: number;
  readonly dy: number;
  readonly rotate: number;
  readonly origin: string;
}[] = [
  { part: "pencil", delay: 0, dx: 0, dy: -2.6, rotate: -8, origin: "6.4px 10px" },
  { part: "ruler", delay: 70, dx: 0, dy: -1.8, rotate: 7, origin: "14.6px 10px" },
];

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

const activeAnimations = new Map<HTMLElement, Animation[]>();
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

export function playToolboxMotion(button: HTMLElement) {
  ensureReducedMotionWatcher();
  if (!canPlayHoverMotion() || activeAnimations.has(button)) return;
  if (button.hasAttribute(SIDEBAR_HOVER_PROTECTED_ATTR)) return;
  const motionGroup = button.querySelector<SVGGElement>("[data-motion]");
  if (!motionGroup) return;
  const animations: Animation[] = [];
  for (const spec of TOOLBOX_PARTS) {
    const part = motionGroup.querySelector<SVGElement>(`[data-part="${spec.part}"]`);
    if (!part || typeof part.animate !== "function") continue;
    part.style.transformOrigin = spec.origin;
    animations.push(
      part.animate(buildToolboxKeyframes(spec.dx, spec.dy, spec.rotate), {
        duration: TOOLBOX_DURATION_MS,
        delay: spec.delay,
        easing: "linear",
        fill: "both",
      }),
    );
  }
  if (!animations.length) return;
  button.setAttribute("data-playing", "");
  activeAnimations.set(button, animations);
  Promise.allSettled(animations.map((animation) => animation.finished)).then(() => {
    if (activeAnimations.get(button) === animations) {
      activeAnimations.delete(button);
      button.removeAttribute("data-playing");
    }
  });
}

export function stopToolboxMotion(button: HTMLElement) {
  cancelElementMotion(button);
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
