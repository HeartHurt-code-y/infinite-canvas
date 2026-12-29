import { useEffect, useRef, type CSSProperties } from "react";

interface DotRippleFieldProps {
  readonly className?: string;
  readonly labelHole?: { readonly x: number; readonly y: number };
}

export function DotRippleField({ className = "", labelHole }: DotRippleFieldProps) {
  const rootRef = useRef<HTMLDivElement>(null);
  const spotlightRef = useRef<HTMLSpanElement>(null);

  useEffect(() => {
    const root = rootRef.current;
    const spotlight = spotlightRef.current;
    const parent = root?.parentElement;
    if (!root || !spotlight || !parent) return;

    let rafId = 0;
    let mx = 0;
    let my = 0;
    let hovered = false;

    const flush = () => {
      rafId = 0;
      if (hovered) {
        spotlight.style.setProperty("--mx", `${mx}px`);
        spotlight.style.setProperty("--my", `${my}px`);
      }
    };

    const handleMove = (event: MouseEvent) => {
      const rect = root.getBoundingClientRect();
      mx = event.clientX - rect.left;
      my = event.clientY - rect.top;
      if (!hovered) {
        hovered = true;
        root.dataset["hover"] = "true";
      }
      if (!rafId) rafId = requestAnimationFrame(flush);
    };

    const handleLeave = () => {
      hovered = false;
      root.dataset["hover"] = "false";
      if (rafId) {
        cancelAnimationFrame(rafId);
        rafId = 0;
      }
    };

    parent.addEventListener("mousemove", handleMove);
    parent.addEventListener("mouseleave", handleLeave);
    return () => {
      parent.removeEventListener("mousemove", handleMove);
      parent.removeEventListener("mouseleave", handleLeave);
      if (rafId) cancelAnimationFrame(rafId);
    };
  }, []);

  const holeStyle = labelHole
    ? ({
        "--label-hole-x": `${labelHole.x}px`,
        "--label-hole-y": `${labelHole.y}px`,
      } as CSSProperties)
    : undefined;

  return (
    <div
      ref={rootRef}
      className={`desktop-home-dots ${className}`.trim()}
      aria-hidden="true"
      data-hover="false"
      style={holeStyle}
    >
      <span className="desktop-home-dots__base" />
      <span className="desktop-home-dots__ripple" />
      <span className="desktop-home-dots__ripple desktop-home-dots__ripple--delay" />
      <span ref={spotlightRef} className="desktop-home-dots__spotlight" />
    </div>
  );
}
