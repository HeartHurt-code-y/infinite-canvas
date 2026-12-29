import { useRef, type PointerEvent } from "react";
import { multiAngleRotation, multiAngleTilt, type MultiAngleSettings } from "../../lib/multiAngle";
import { LibTVMediaIcon } from "./LibTVMediaIcon";

export type MultiAngleOrientation = Pick<MultiAngleSettings, "rotation" | "tilt">;

const DIRECTIONS = [
  ["up", "向上调整机位"],
  ["down", "向下调整机位"],
  ["left", "向左环绕45度"],
  ["right", "向右环绕45度"],
] as const;
const MERIDIANS = Array.from({ length: 12 }, (_, index) => index * 15);
const PARALLELS = ([[19.5, 144.75], [37.5, 129.75], [53.25, 105.75], [65.25, 75]] as const)
  .flatMap(([offset, width]) => [{ offset: -offset, width }, { offset, width }]);

export function CanvasMultiAngleScene({ src, settings, preview, disabled, onPreview, onChange }: {
  readonly src: string;
  readonly settings: MultiAngleSettings;
  readonly preview: MultiAngleOrientation | null;
  readonly disabled: boolean;
  readonly onPreview: (orientation: MultiAngleOrientation | null) => void;
  readonly onChange: (orientation: MultiAngleOrientation) => void;
}) {
  const drag = useRef<{ id: number; x: number; y: number; start: MultiAngleOrientation } | null>(null);
  const { rotation, tilt } = preview ?? settings;
  const { scale, isWideAngle } = settings;
  const orient = `rotateX(${tilt}deg) rotateY(${rotation}deg)`;
  const inFront = (rotation <= 90 || rotation >= 270) && Math.abs(tilt) <= 45;

  function step(direction: typeof DIRECTIONS[number][0]) {
    if (disabled) return;
    if (direction === "left" || direction === "right") {
      onChange({ rotation: multiAngleRotation(rotation + (direction === "right" ? 45 : -45)), tilt });
    } else {
      const current = multiAngleTilt(tilt);
      onChange({ rotation, tilt: direction === "up" ? Math.min(60, current + 30) : Math.max(-30, current - 30) });
    }
  }

  function orientationAt(event: PointerEvent<HTMLDivElement>) {
    const start = drag.current;
    if (start?.id !== event.pointerId || disabled) return null;
    return {
      rotation: multiAngleRotation(start.start.rotation + (event.clientX - start.x) * .8),
      tilt: Math.max(-90, Math.min(90, start.start.tilt - (event.clientY - start.y) * .8)),
    };
  }

  function finish(event: PointerEvent<HTMLDivElement>, commit: boolean) {
    if (drag.current?.id !== event.pointerId) return;
    const next = commit ? orientationAt(event) : null;
    drag.current = null;
    onPreview(null);
    if (next) onChange({ ...next, tilt: multiAngleTilt(next.tilt) });
  }

  return <div className={`canvas-angle-scene${preview ? " is-dragging" : ""}`} role="group" tabIndex={disabled ? -1 : 0}
    aria-label="多角度三维预览，拖动或按方向键调整机位" aria-disabled={disabled}
    style={{ perspective: isWideAngle ? 600 : 1200 }}
    onKeyDown={event => {
      if (event.target !== event.currentTarget || event.nativeEvent.isComposing || event.keyCode === 229) return;
      const direction = DIRECTIONS.find(([key]) => event.key.toLowerCase() === `arrow${key}`)?.[0];
      if (direction) { event.preventDefault(); step(direction); }
    }}
    onPointerDown={event => {
      if (disabled || drag.current || event.button !== 0 || (event.target as Element).closest("button")) return;
      event.preventDefault();
      event.currentTarget.focus({ preventScroll: true });
      event.currentTarget.setPointerCapture(event.pointerId);
      drag.current = { id: event.pointerId, x: event.clientX, y: event.clientY, start: { rotation, tilt } };
      onPreview({ rotation, tilt });
    }}
    onPointerMove={event => {
      const next = orientationAt(event);
      if (next) onPreview(next);
    }}
    onPointerUp={event => finish(event, true)}
    onPointerCancel={event => finish(event, false)}
    onLostPointerCapture={event => finish(event, false)}>
    <div className="canvas-angle-globe" aria-hidden="true">
      <div className="canvas-angle-grid" style={{ transform: orient }}>
        {MERIDIANS.map(angle => <i key={angle} className="canvas-angle-grid__meridian" style={{ transform: `rotateY(${angle}deg)` }} />)}
        <i className="canvas-angle-grid__meridian" style={{ transform: "rotateX(90deg)" }} />
        {PARALLELS.map(({ offset, width }) => <i key={offset} className="canvas-angle-grid__parallel"
          style={{ width, height: width, transform: `translate(-50%, -50%) translateY(${offset}px) rotateX(90deg)` }} />)}
      </div>
      <i className="canvas-angle-grid__axis" />
      {Math.abs(tilt) < 1 ? [{ offset: 0, width: 150 }, ...PARALLELS].map(({ offset, width }) => (
        <i key={offset} className="canvas-angle-grid__level" style={{ top: `calc(50% + ${offset}px)`, width }} />
      )) : null}
    </div>
    <div className="canvas-angle-reference" aria-hidden="true" style={{ opacity: inFront ? 1 : .8 }}>
      <div className="canvas-angle-reference__cube" style={{ transform: `scale(${1 + scale / 200})` }}>
        <div className="canvas-angle-reference__front"><img src={src} alt="" draggable={false} /></div>
        <div className="canvas-angle-reference__back" />
        <div className="canvas-angle-reference__left" />
        <div className="canvas-angle-reference__right" />
        <div className="canvas-angle-reference__top" />
        <div className="canvas-angle-reference__bottom" />
      </div>
    </div>
    <div className="canvas-angle-camera-orbit" aria-hidden="true" style={{ transform: orient, zIndex: inFront ? 3 : 1 }}>
      <div className="canvas-angle-camera">
        <div className="canvas-angle-camera__front"><i /><b /></div>
        <div className="canvas-angle-camera__back">
          <div className="canvas-angle-camera__screen" style={{ transform: `rotateX(${-tilt}deg) rotateY(${-rotation}deg)` }}>
            <img src={src} alt="" draggable={false} style={{ scale: 1 + scale / 100 }} />
          </div>
        </div>
        <div className="canvas-angle-camera__top"><i /></div>
        <div className="canvas-angle-camera__bottom" />
        <div className="canvas-angle-camera__left" />
        <div className="canvas-angle-camera__right" />
        <div className="canvas-angle-camera__mount"><i /></div>
        <i className="canvas-angle-camera__ray" />
        {isWideAngle ? <><i className="canvas-angle-camera__guide is-left" /><i className="canvas-angle-camera__guide is-right" /></> : null}
      </div>
    </div>
    {DIRECTIONS.map(([direction, label]) => <button key={direction} type="button" disabled={disabled}
      className={`canvas-angle-direction is-${direction}`} aria-label={label} onClick={() => step(direction)}>
      <LibTVMediaIcon name="icon-chevron-down-small" size={18} />
    </button>)}
  </div>;
}
