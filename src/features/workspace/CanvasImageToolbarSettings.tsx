import { useEffect, useId, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { CanvasSelect } from "../../components/CanvasSelect";
import type { FeatureCard } from "./canvasFeatureCatalog";
import { LibTVMediaIcon } from "./LibTVMediaIcon";

export const DEFAULT_IMAGE_TOOLS = ["高清", "多角度", "宫格切分", "图层分离", "720度全景图"];
const preferenceKey = "canvas.image-toolbar.v1";
type ToolbarCard = Pick<FeatureCard, "label" | "icon" | "recentLabels">;

export function readToolbarTools(cards: readonly ToolbarCard[], defaults: readonly string[], storageKey: string): string[] {
  try {
    const value: unknown = JSON.parse(localStorage.getItem(storageKey) ?? "null");
    if (Array.isArray(value)) {
      const labels = value.flatMap((label: unknown) => {
        if (typeof label !== "string") return [];
        const card = cards.find(item => item.label === label || item.recentLabels?.includes(label));
        return card ? [card.label] : [];
      });
      return [...new Set(labels)].slice(0, defaults.length);
    }
  } catch { /* Use the original default when preferences are unavailable. */ }
  return [...defaults];
}

export function readImageToolbarTools(cards: readonly ToolbarCard[]): string[] {
  return readToolbarTools(cards, DEFAULT_IMAGE_TOOLS, preferenceKey);
}

export function CanvasImageToolbarSettings({ cards, value, onSave, onClose, defaults = DEFAULT_IMAGE_TOOLS, storageKey = preferenceKey }: {
  readonly cards: readonly ToolbarCard[];
  readonly value: readonly string[];
  readonly onSave: (value: string[]) => void;
  readonly onClose: () => void;
  readonly defaults?: readonly string[];
  readonly storageKey?: string;
}) {
  const dialog = useRef<HTMLDialogElement>(null);
  const titleId = useId();
  const [slots, setSlots] = useState(() => Array.from({ length: defaults.length }, (_, index) => value[index] ?? ""));
  const [dragging, setDragging] = useState<number | null>(null);
  const move = (from: number, to: number) => setSlots(current => {
    const next = [...current]; const [label] = next.splice(from, 1); next.splice(to, 0, label ?? ""); return next;
  });
  useEffect(() => {
    const element = dialog.current;
    element?.showModal();
    return () => element?.close();
  }, []);
  return createPortal(<dialog ref={dialog} className="canvas-image-toolbar-settings" aria-labelledby={titleId}
    onCancel={event => { event.preventDefault(); onClose(); }}
    onKeyDown={event => { if (event.key === "Escape" && (event.nativeEvent.isComposing || event.keyCode === 229)) event.preventDefault(); }}>
    <header><div><h2 id={titleId}>自定义工具栏</h2><p>选择你希望展示在工具栏上的工具，拖动调整顺序</p></div>
      <button type="button" aria-label="关闭" onClick={onClose}><LibTVMediaIcon name="close-n" size={14} /></button></header>
    <div className="canvas-image-toolbar-settings__slots">
      {slots.map((label, index) => <div key={index} data-toolbar-slot={index} className={`canvas-image-toolbar-settings__slot${dragging === index ? " is-dragging" : ""}`}>
        <button type="button" className="canvas-image-toolbar-settings__drag" aria-label={`拖动调整第${index + 1}个工具的位置`}
          data-tooltip="拖动排序，也可用上下方向键调整"
          onKeyDown={event => { if (event.nativeEvent.isComposing || event.keyCode === 229) return;
            const next = index + (event.key === "ArrowUp" ? -1 : event.key === "ArrowDown" ? 1 : 0);
            if (next !== index && next >= 0 && next < slots.length) { event.preventDefault(); move(index, next); } }}
          onPointerDown={event => { if (event.button !== 0) return; event.currentTarget.setPointerCapture(event.pointerId); setDragging(index); }}
          onPointerUp={event => {
            if (dragging == null) return;
            const hit = document.elementFromPoint(event.clientX, event.clientY)?.closest<HTMLElement>("[data-toolbar-slot]");
            const target = Number(hit?.dataset["toolbarSlot"]);
            if (hit && Number.isInteger(target) && target !== index) move(index, target);
            setDragging(null);
          }} onPointerCancel={() => setDragging(null)}><LibTVMediaIcon name="more-s" size={18} /></button>
        <CanvasSelect ariaLabel={`第${index + 1}个槽位`} value={label}
          options={[{ value: "", label: "选择工具" }, ...cards.map(card => ({ value: card.label, label: card.label,
            icon: <LibTVMediaIcon name={card.icon} size={16} />, disabled: slots.some((slot, i) => i !== index && slot === card.label) }))]}
          onChange={next => setSlots(current => current.map((slot, i) => i === index ? next : slot))} />
        <button type="button" disabled={!label} aria-label={`移除${label || `第${index + 1}个工具`}`} onClick={() => setSlots(current => current.map((slot, i) => i === index ? "" : slot))}>
          <LibTVMediaIcon name="close-n" size={12} /></button>
      </div>)}
    </div>
    <footer><button type="button" onClick={() => setSlots([...defaults])}>恢复默认</button><span />
      <button type="button" onClick={onClose}>取消</button><button type="button" className="is-primary" onClick={() => {
        const next = slots.filter(Boolean);
        try { localStorage.setItem(storageKey, JSON.stringify(next)); } catch { /* Keep the current session usable. */ }
        onSave(next); onClose();
      }}>保存</button></footer>
  </dialog>, document.body);
}
