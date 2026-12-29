import { useCallback, useId, useLayoutEffect, useRef, useState, type CSSProperties, type PointerEvent } from "react";
import { createPortal } from "react-dom";
import { useEscapeHandler } from "../../components/escapeArbiter";
import { useDismissOnOutside, useFloatingLayerAnchor } from "../create/useFloatingLayerAnchor";

interface Hsv {
  readonly hue: number;
  readonly saturation: number;
  readonly value: number;
}

function toHsv(hex: string): Hsv {
  const [r, g, b] = [1, 3, 5].map(index => parseInt(hex.slice(index, index + 2), 16) / 255) as [number, number, number];
  const value = Math.max(r, g, b);
  const difference = value - Math.min(r, g, b);
  const hue = !difference ? 0 : value === r ? (g - b) / difference : value === g ? 2 + (b - r) / difference : 4 + (r - g) / difference;
  return { hue: (hue * 60 + 360) % 360, saturation: value ? difference / value : 0, value };
}

function toHex({ hue, saturation, value }: Hsv) {
  const component = (channel: number) => {
    const phase = (channel + hue / 60) % 6;
    const amount = value - value * saturation * Math.max(0, Math.min(phase, 4 - phase, 1));
    return Math.round(amount * 255).toString(16).padStart(2, "0");
  };
  return "#" + component(5) + component(3) + component(1);
}

const unit = (value: number) => Math.max(0, Math.min(1, value));

export function CanvasRelightColor({ value, disabled, onChange }: {
  readonly value: string | undefined;
  readonly disabled: boolean;
  readonly onChange: (value: string) => void;
}) {
  const id = useId();
  const trigger = useRef<HTMLButtonElement>(null);
  const input = useRef<HTMLInputElement>(null);
  const [open, setOpen] = useState(false);
  const [hsv, setHsv] = useState(() => toHsv(value ?? "#ffffff"));
  const [hex, setHex] = useState(value ?? "#ffffff");
  const close = useCallback(() => setOpen(false), []);
  const layer = useFloatingLayerAnchor<HTMLDivElement>({
    open, anchorRef: trigger, minWidth: 210, maxWidth: 210, maxHeight: 210, gap: 5, preferAbove: false, followAnchor: true,
  });
  useDismissOnOutside(open, layer.ref, trigger, close, layer.layerId);
  useEscapeHandler({ canHandle: () => true, handle: () => { close(); trigger.current?.focus({ preventScroll: true }); } }, open);
  useLayoutEffect(() => { if (open) input.current?.focus({ preventScroll: true }); }, [open]);

  function choose(next: Hsv) {
    const color = toHex(next);
    setHsv(next);
    setHex(color);
    onChange(color);
  }

  function commitHex() {
    const raw = hex.trim().replace(/^#/, "").toLowerCase();
    const full = raw.length === 3 ? raw.replace(/./g, digit => digit + digit) : raw;
    if (/^[0-9a-f]{6}$/.test(full) && "#" + full !== toHex(hsv)) choose(toHsv("#" + full));
    else setHex(toHex(hsv));
  }

  function sample(event: PointerEvent<HTMLDivElement>) {
    const rect = event.currentTarget.getBoundingClientRect();
    choose({ hue: hsv.hue, saturation: unit((event.clientX - rect.left) / rect.width),
      value: unit(1 - (event.clientY - rect.top) / rect.height) });
  }

  return <>
    <button ref={trigger} type="button" className="canvas-relight-color-trigger" data-unset={!value}
      aria-label={value ? "打光颜色 " + value : "选择打光颜色"} aria-haspopup="dialog" aria-expanded={open}
      aria-controls={open ? id : undefined} disabled={disabled} style={{ backgroundColor: value ?? "#ffffff" }}
      onClick={() => {
        if (!open) {
          const current = value ?? "#ffffff";
          setHsv(toHsv(current));
          setHex(current);
        }
        setOpen(!open);
      }} />
    {open ? createPortal(
      <div ref={layer.ref} className="canvas-relight-color-popover" id={id} role="dialog" aria-label="打光颜色"
        onPointerDown={event => event.stopPropagation()} onClick={event => event.stopPropagation()}>
        <div role="slider" tabIndex={0} aria-label="饱和度与明度" aria-valuemin={0} aria-valuemax={100}
          aria-valuenow={Math.round(hsv.value * 100)}
          aria-valuetext={`${Math.round(hsv.saturation * 100)}% 饱和度，${Math.round(hsv.value * 100)}% 明度`}
          className="canvas-relight-color-field"
          style={{ "--relight-hue": `hsl(${hsv.hue} 100% 50%)` } as CSSProperties}
          onPointerDown={event => {
            if (event.button !== 0) return;
            event.preventDefault();
            event.currentTarget.focus({ preventScroll: true });
            event.currentTarget.setPointerCapture(event.pointerId);
            sample(event);
          }}
          onPointerMove={event => { if (event.currentTarget.hasPointerCapture(event.pointerId)) sample(event); }}
          onKeyDown={event => {
            if (event.nativeEvent.isComposing || event.keyCode === 229) return;
            const step = event.shiftKey ? .1 : .02;
            const horizontal = event.key === "ArrowLeft" ? -step : event.key === "ArrowRight" ? step : 0;
            const vertical = event.key === "ArrowDown" ? -step : event.key === "ArrowUp" ? step : 0;
            if (!horizontal && !vertical) return;
            event.preventDefault();
            choose({ hue: hsv.hue, saturation: unit(hsv.saturation + horizontal), value: unit(hsv.value + vertical) });
          }}>
          <i style={{ left: hsv.saturation * 100 + "%", top: (1 - hsv.value) * 100 + "%" }} />
        </div>
        <input className="canvas-relight-color-hue" type="range" aria-label="色相" min={0} max={360} value={hsv.hue}
          onChange={event => choose({ ...hsv, hue: event.currentTarget.valueAsNumber })} />
        <input ref={input} type="text" aria-label="十六进制颜色" value={hex} maxLength={7} spellCheck={false}
          onChange={event => setHex(event.currentTarget.value)} onBlur={commitHex} onKeyDown={event => {
            if (event.key === "Enter" && !event.nativeEvent.isComposing && event.keyCode !== 229) {
              event.preventDefault();
              commitHex();
            }
          }} />
      </div>, document.body,
    ) : null}
  </>;
}
