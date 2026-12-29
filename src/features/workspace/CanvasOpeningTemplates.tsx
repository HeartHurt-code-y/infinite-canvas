import { open } from "@tauri-apps/plugin-dialog";
import { useEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { backendErrorMessage, toMediaSrc } from "../../lib/backend";
import { useDismissOnOutside, useFloatingLayerAnchor } from "../create/useFloatingLayerAnchor";
import { LibTVMediaIcon } from "./LibTVMediaIcon";
import { readOpeningCanvas, saveOpeningCanvas, type OpeningPreset, type OpeningTab } from "./openingProject";

export type { OpeningTab } from "./openingProject";
export type OpeningTextStyle = { font: string; color: string; outline: string; italic: boolean; size: number;
  opacity?: number; strokeWidth?: number; rotation?: number; align?: CanvasTextAlign; weight?: number };
export const OPENING_DEFAULT_STYLE: OpeningTextStyle = { font: "sans-serif", color: "#ffffff", outline: "", italic: false, size: 11 };
const design = [
  ["简约高级", "简约高级的电影片名排版，克制的现代字体、精致留白与画面呼应。"],
  ["中式书法", "有力度的中式书法片名，笔锋与飞白自然，结合画面光影与意境。"],
  ["文艺手写", "文艺手写的片名字体，笔触自然、细腻温暖，融入原图氛围。"],
  ["热血动漫", "热血动漫标题，夸张有力的笔画、立体光效与动感构图。"],
  ["赛博科幻", "赛博科幻片名设计，未来感字形、金属材质与克制的科技光效。"],
  ["哥特玄幻", "哥特玄幻电影标题，古典装饰性字形、精致材质与神秘氛围。"],
] as const;
const motion = [
  ["模糊渐入", "片名从柔和虚焦中渐渐清晰，最终稳定停留，过渡自然。"],
  ["动态粒子", "细小光粒流动汇聚形成片名，最后保持完整清晰的文字。"],
  ["故障闪现", "片名以短促的数字故障和扫描闪现入场，最终稳定清晰。"],
  ["手写笔画", "片名按书写笔顺逐笔出现，笔触连贯自然，保持正确文字结构。"],
  ["动画拼合", "片名笔画分散移动后依次拼合，最终组成清晰的完整片名。"],
  ["震击入场", "片名随一次有力量的震击快速入场，轻微余震后稳定。"],
] as const;
export const OPENING_PRESETS: Record<OpeningTab, readonly OpeningPreset[]> = {
  design: [{ id: "default", name: "智能匹配", description: "根据原画面智能匹配电影片名字体、排版与效果。", covers: ["/opening-presets/design-0-0.webp"] },
    ...design.map(([name, description], i) => ({ id: "style-" + i, name, description,
      covers: Array.from({ length: 4 }, (_, j) => `/opening-presets/design-${i + 1}-${j}.webp`) }))],
  motion: [{ id: "default", name: "智能匹配", description: "根据片名设计智能匹配连贯自然的文字入场动效。", covers: ["/opening-presets/motion-default.png"] },
    ...motion.map(([name, description], i) => ({ id: "motion-" + i, name, description,
      covers: [0, 1].map(j => `/opening-presets/motion-${i}-${j}.webp`) }))],
};
const KEY = "canvas-opening-presets-v2";
export function readOpeningPresets(tab: OpeningTab): readonly OpeningPreset[] {
  try {
    const saved: unknown = JSON.parse(localStorage.getItem(KEY + tab) ?? "[]");
    const valid = Array.isArray(saved) ? saved.filter((p): p is OpeningPreset => p && typeof p.id === "string" &&
      typeof p.name === "string" && typeof p.description === "string" && p.custom === true &&
      Array.isArray(p.covers) && p.covers.every((v: unknown) => typeof v === "string") &&
      (p.referencePaths == null || Array.isArray(p.referencePaths) && p.referencePaths.every((v: unknown) => typeof v === "string"))) : [];
    return [...OPENING_PRESETS[tab], ...valid];
  } catch { return OPENING_PRESETS[tab]; }
}
function PresetCover({ preset }: { readonly preset: OpeningPreset }) {
  const [index, setIndex] = useState(0);
  useEffect(() => {
    if (preset.covers.length < 2) return;
    const timer = setInterval(() => setIndex(i => (i + 1) % preset.covers.length), 1800);
    return () => clearInterval(timer);
  }, [preset.covers]);
  return <span className="canvas-opening-templates__cover">
    {preset.covers.map((path, i) => <img key={path} src={path.startsWith("/") ? path : toMediaSrc(path)} alt="" loading="lazy"
      style={{ opacity: i === index ? 1 : 0 }} />)}
    {!preset.covers.length ? <LibTVMediaIcon name="text-tag" size={28} /> : null}
  </span>;
}
export function CanvasOpeningTemplates({ tab, selected, disabled, onSelect, onEditingChange }: {
  readonly tab: OpeningTab; readonly selected: string; readonly disabled: boolean;
  readonly onSelect: (preset: OpeningPreset) => void;
  readonly onEditingChange?: (editing: boolean) => void;
}) {
  const [options, setOptions] = useState(() => readOpeningPresets(tab));
  const [draft, setDraft] = useState<{ id: string | null; name: string; description: string; referencePaths: readonly string[] } | null>(null);
  const [error, setError] = useState<string | null>(null);
  const anchorRef = useRef<HTMLButtonElement | null>(null);
  const { ref: menuRef, layerId } = useFloatingLayerAnchor<HTMLFormElement>({ open: draft !== null, anchorRef,
    minWidth: 320, preferAbove: false, maxHeight: 500, gap: 8 });
  useDismissOnOutside(draft !== null, menuRef, anchorRef, () => setDraft(null), layerId);
  useEffect(() => { setOptions(readOpeningPresets(tab)); setDraft(null); }, [tab]);
  useEffect(() => { onEditingChange?.(draft !== null); return () => onEditingChange?.(false); }, [draft !== null, onEditingChange]);
  useEffect(() => { if (draft) menuRef.current?.querySelector("textarea")?.focus(); }, [draft?.id, menuRef]);
  const customLabel = tab === "design" ? "自定义风格" : "自定义动效";
  function saveOptions(next: readonly OpeningPreset[]) {
    localStorage.setItem(KEY + tab, JSON.stringify(next.filter(p => p.custom))); setOptions(next);
  }
  return <section className="canvas-opening-templates" aria-label={tab === "design" ? "风格灵感" : "动效风格"}>
    <h3>{tab === "design" ? "风格灵感" : "动效风格"}</h3>
    <div className="canvas-opening-templates__grid">
      {options.map(preset => <div className="canvas-opening-templates__item" key={preset.id}>
        <button type="button" className="canvas-opening-templates__card" disabled={disabled}
          aria-pressed={selected === preset.id} onClick={() => onSelect(preset)}><PresetCover preset={preset} /><span>{preset.name}</span></button>
        {preset.custom ? <div className="canvas-opening-templates__actions">
          <button type="button" disabled={disabled} aria-label={`编辑${preset.name}`} data-tooltip="编辑风格"
            onClick={event => { anchorRef.current = event.currentTarget; setDraft({ id: preset.id, name: preset.name,
              description: preset.description, referencePaths: preset.referencePaths ?? [] }); }}><LibTVMediaIcon name="pencil" size={14} /></button>
          <button type="button" disabled={disabled} aria-label={`删除${preset.name}`} data-tooltip="删除风格" onClick={() => {
            try { saveOptions(options.filter(p => p.id !== preset.id)); if (selected === preset.id) onSelect(OPENING_PRESETS[tab][0]!); }
            catch (failure) { setError(backendErrorMessage(failure)); }
          }}><LibTVMediaIcon name="trash-l" size={14} /></button>
        </div> : null}
      </div>)}
      <button type="button" className="canvas-opening-templates__card" disabled={disabled}
        onClick={event => { anchorRef.current = event.currentTarget; setError(null); setDraft({ id: null, name: "", description: "", referencePaths: [] }); }}>
        <span className="canvas-opening-templates__cover"><LibTVMediaIcon name="plus-l" size={26} /></span><span>{customLabel}</span>
      </button>
    </div>
    {error ? <p role="alert">{error}</p> : null}
    {draft ? createPortal(<form ref={menuRef} className="canvas-opening-templates__form canvas-opening-preset-popover"
      data-floating-layer={layerId} role="dialog" aria-label={customLabel} onSubmit={event => {
        event.preventDefault(); if (!draft.name.trim() || !draft.description.trim() || disabled) return;
        const preset: OpeningPreset = { id: draft.id ?? crypto.randomUUID(), name: draft.name.trim(),
          description: draft.description.trim(), custom: true, referencePaths: draft.referencePaths, covers: draft.referencePaths.slice(0, 1) };
        try { saveOptions(draft.id ? options.map(p => p.id === draft.id ? preset : p) : [...options, preset]); onSelect(preset); setDraft(null); }
        catch (failure) { setError(backendErrorMessage(failure)); }
      }} onKeyDown={event => { if (event.key === "Escape" && !event.nativeEvent.isComposing) { event.preventDefault(); event.stopPropagation(); setDraft(null); anchorRef.current?.focus(); } }}>
      <input aria-label={tab === "design" ? "风格名称" : "动效名称"} placeholder={tab === "design" ? "输入风格名称" : "输入动效名称"}
        maxLength={20} value={draft.name} onChange={e => setDraft({ ...draft, name: e.target.value })} />
      <textarea aria-label={tab === "design" ? "风格描述" : "动效描述"} maxLength={500} value={draft.description}
        placeholder={tab === "design" ? "描述你想要的片名字体和效果，创建你自己的风格" : "描述你想要的动效效果，创建你自己的动效"}
        onChange={e => setDraft({ ...draft, description: e.target.value })} />
      {tab === "design" ? <div className="canvas-opening-preset-references">
        {draft.referencePaths.map(path => <button key={path} type="button" aria-label="移除风格参考图" onClick={() =>
          setDraft(value => value ? { ...value, referencePaths: value.referencePaths.filter(p => p !== path) } : value)}><img src={toMediaSrc(path)} alt="风格参考图" />×</button>)}
        <button type="button" disabled={draft.referencePaths.length >= 4} onClick={() => {
          void open({ multiple: true, filters: [{ name: "图片", extensions: ["png", "jpg", "jpeg", "webp"] }] }).then(async paths => {
            if (!paths) return;
            const saved = await Promise.all((typeof paths === "string" ? [paths] : paths).slice(0, 4 - draft.referencePaths.length)
              .map(async p => saveOpeningCanvas(await readOpeningCanvas(p))));
            setDraft(value => value ? { ...value, referencePaths: [...value.referencePaths, ...saved].slice(0, 4) } : value);
          }).catch(failure => setError(backendErrorMessage(failure)));
        }}><LibTVMediaIcon name="plus-l" size={16} />从本地上传</button>
      </div> : null}
      <div><button type="button" onClick={() => setDraft(null)}>取消</button><button type="submit" disabled={!draft.name.trim() || !draft.description.trim()}>创建</button></div>
    </form>, document.body) : null}
  </section>;
}
