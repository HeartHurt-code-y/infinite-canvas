import { useEffect, useRef, useState, type MouseEvent, type PointerEvent } from "react";

interface FloatingRect {
  readonly right: number;
  readonly bottom: number;
  readonly width: number;
  readonly height: number;
}

export const directorResizeEdges = ["n", "e", "s", "w", "ne", "se", "sw", "nw"] as const;
type ResizeEdge = typeof directorResizeEdges[number];
const storageKey = "tv-director:floating-window";
const defaultRect: FloatingRect = { right: 20, bottom: 20, width: 400, height: 640 };

function clamp(value: number, min: number, max: number) {
  return Math.min(max, Math.max(min, value));
}

function constrainRect(rect: FloatingRect, viewportWidth: number, viewportHeight: number): FloatingRect {
  const maxWidth = Math.max(0, viewportWidth - 32);
  const maxHeight = Math.max(0, viewportHeight - 32);
  const width = Math.round(clamp(rect.width, Math.min(320, maxWidth), maxWidth));
  const height = Math.round(clamp(rect.height, Math.min(400, maxHeight), maxHeight));
  return {
    right: Math.round(clamp(rect.right, 0, viewportWidth - width)),
    bottom: Math.round(clamp(rect.bottom, 0, viewportHeight - height)),
    width,
    height,
  };
}

function readRect(): FloatingRect {
  try {
    const stored: unknown = JSON.parse(localStorage.getItem(storageKey) ?? "null");
    if (stored && typeof stored === "object" && "right" in stored && "bottom" in stored &&
        "width" in stored && "height" in stored &&
        [stored.right, stored.bottom, stored.width, stored.height].every(Number.isFinite)) {
      if (stored.right === 12 && stored.bottom === 12 && stored.width === 400 && stored.height === 640) {
        // 旧版默认位置（右/下各 12）不是用户摆放；改为 LibTV 的 20。
        return defaultRect;
      }
      return stored as FloatingRect;
    }
  } catch { /* An unavailable layout preference falls back to the default. */ }
  return defaultRect;
}

function changeRect(start: FloatingRect, edge: ResizeEdge | null, dx: number, dy: number) {
  const viewportWidth = window.innerWidth;
  const viewportHeight = window.innerHeight;
  if (!edge) return constrainRect({ ...start, right: start.right - dx, bottom: start.bottom - dy }, viewportWidth, viewportHeight);

  const left = viewportWidth - start.right - start.width;
  const top = viewportHeight - start.bottom - start.height;
  const resizingLeft = edge.includes("w");
  const resizingTop = edge.includes("n");
  const maxWidth = Math.max(0, viewportWidth - 32);
  const maxHeight = Math.max(0, viewportHeight - 32);
  const width = resizingLeft || edge.includes("e") ? clamp(
    start.width + (resizingLeft ? -dx : dx), Math.min(320, maxWidth),
    Math.min(maxWidth, viewportWidth - (resizingLeft ? start.right : left)),
  ) : start.width;
  const height = resizingTop || edge.includes("s") ? clamp(
    start.height + (resizingTop ? -dy : dy), Math.min(400, maxHeight),
    Math.min(maxHeight, viewportHeight - (resizingTop ? start.bottom : top)),
  ) : start.height;
  return constrainRect({
    right: resizingLeft ? start.right : viewportWidth - left - width,
    bottom: resizingTop ? start.bottom : viewportHeight - top - height,
    width,
    height,
  }, viewportWidth, viewportHeight);
}

export function useDirectorFloatingWindow(enabled: boolean) {
  const [preferred, setPreferred] = useState(readRect);
  const [viewport, setViewport] = useState(() => ({ width: window.innerWidth, height: window.innerHeight }));
  const rect = constrainRect(preferred, viewport.width, viewport.height);
  const [dragging, setDragging] = useState(false);
  const stopGesture = useRef<(() => void) | null>(null);
  const suppressTitleClick = useRef(false);

  useEffect(() => {
    if (!enabled) return;
    const fitViewport = () => {
      stopGesture.current?.();
      setViewport({ width: window.innerWidth, height: window.innerHeight });
    };
    fitViewport();
    window.addEventListener("resize", fitViewport);
    return () => {
      stopGesture.current?.();
      window.removeEventListener("resize", fitViewport);
    };
  }, [enabled]);

  function start(event: PointerEvent<HTMLElement>, edge: ResizeEdge | null, title?: HTMLElement) {
    if (!enabled || event.button !== 0 || !event.isPrimary || stopGesture.current) return;
    const target = title ?? event.currentTarget;
    const { pointerId, clientX, clientY } = event;
    const listeners = new AbortController();
    const options = { signal: listeners.signal };
    let latest = preferred;
    let active = false;

    function capture() {
      target.setPointerCapture(pointerId);
      active = true;
      setDragging(true);
    }

    function finish() {
      listeners.abort();
      stopGesture.current = null;
      if (!active) return;
      if (target.hasPointerCapture(pointerId)) target.releasePointerCapture(pointerId);
      setDragging(false);
      if (latest !== preferred) {
        try { localStorage.setItem(storageKey, JSON.stringify(latest)); }
        catch { /* Keep the layout for the current session when storage is unavailable. */ }
      }
    }

    stopGesture.current = finish;
    if (!title) {
      event.preventDefault();
      capture();
    }
    window.addEventListener("pointermove", move => {
      if (move.pointerId !== pointerId) return;
      const dx = move.clientX - clientX;
      const dy = move.clientY - clientY;
      if (!active) {
        if (Math.hypot(dx, dy) < 4) return;
        capture();
        suppressTitleClick.current = true;
      }
      const next = changeRect(rect, edge, dx, dy);
      // Resize constraints are a projection of the saved layout onto the current viewport.
      // A drag or single-axis resize should retain the preferred size on untouched axes.
      latest = {
        width: edge && /[ew]/.test(edge) ? next.width : preferred.width,
        height: edge && /[ns]/.test(edge) ? next.height : preferred.height,
        right: next.right !== rect.right ? next.right : preferred.right,
        bottom: next.bottom !== rect.bottom ? next.bottom : preferred.bottom,
      };
      setPreferred(latest);
    }, options);
    const finishPointer = (end: globalThis.PointerEvent) => {
      if (end.pointerId === pointerId) finish();
    };
    window.addEventListener("pointerup", finishPointer, options);
    window.addEventListener("pointercancel", finishPointer, options);
    target.addEventListener("lostpointercapture", finishPointer, options);
    window.addEventListener("blur", finish, options);
  }

  return {
    rect,
    dragging,
    move(event: PointerEvent<HTMLElement>) {
      suppressTitleClick.current = false;
      const target = event.target;
      if (!(target instanceof Element)) return;
      const title = target.closest<HTMLElement>(".tv-director__thread-title");
      if (!title && target.closest("button, a, input, [contenteditable]")) return;
      start(event, null, title ?? undefined);
    },
    preventDraggedTitleClick(event: MouseEvent<HTMLElement>) {
      if (!suppressTitleClick.current || event.detail === 0) return;
      suppressTitleClick.current = false;
      event.preventDefault();
      event.stopPropagation();
    },
    resize(event: PointerEvent<HTMLElement>, edge: ResizeEdge) {
      start(event, edge);
    },
  };
}
