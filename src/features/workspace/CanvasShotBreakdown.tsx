import { useContext, useEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { CanvasSelect } from "../../components/CanvasSelect";
import { ErrorAlert } from "../../components/ErrorAlert";
import { useEscapeHandler } from "../../components/escapeArbiter";
import { prepareCanvasMediaSource } from "../../lib/videoLocalEdit";
import { useCanvas, useCanvasCommands, useCanvasNodeEntry } from "../canvas/canvasStore";
import { useFloatingLayerAnchor } from "../create/useFloatingLayerAnchor";
import { CanvasNodeTitle } from "./VideoGenerationNode";
import { LibTVMediaIcon } from "./LibTVMediaIcon";
import { BREAKDOWN_DIMENSIONS, breakdownActive, type BreakdownDimension } from "./shotBreakdown";
import { CanvasShotBreakdownActionContext, CanvasShotBreakdownContext } from "./useShotBreakdown";
import "./CanvasShotBreakdown.css";

const DIMENSION_PATHS = {
  storyboard: "M6.85 8.74q0-.46-.13-.88h-.05a4 4 0 0 1-3.41-1.98 2.93 2.93 0 1 0 3.6 2.86m1 0q-.01 1.12-.56 2.02a2.93 2.93 0 1 0 0-4.05 4 4 0 0 1 .56 2.03m1.74-4.8A2.93 2.93 0 1 0 6 6.77 3.9 3.9 0 0 1 9.42 4.8h.05q.13-.4.13-.87m1 0q0 .51-.13 1a3.93 3.93 0 1 1-3.8 6.6A3.91 3.91 0 0 1 0 8.75a4 4 0 0 1 2.87-3.8A3.94 3.94 0 0 1 6.67 0a3.93 3.93 0 0 1 3.92 3.93",
  cameraMoves: "M11 2.5c0-.83-.67-1.5-1.5-1.5h-.17v1.75H11zM9.33 11h.17A1.5 1.5 0 0 0 11 9.56H9.33zm-5.66 0h4.66V6.5H3.67zm5.66-2.44H11V6.5H9.33zM1 8.25h1.67V6.5H1zM9.33 5.5H11V3.75H9.33zm-5.66 0h4.66V1H3.67zM1 5.5h1.67V3.75H1zm0 4c0 .83.67 1.5 1.5 1.5h.17V9.25H1zm0-6.75h1.67V1H2.5C1.67 1 1 1.67 1 2.5zM12 9.5A2.5 2.5 0 0 1 9.5 12h-7A2.5 2.5 0 0 1 0 9.5v-7A2.5 2.5 0 0 1 2.5 0h7A2.5 2.5 0 0 1 12 2.5z",
  musicRef: "M2.67 11.5V.5a.5.5 0 1 1 1 0v11a.5.5 0 0 1-1 0m5.66-1.33V1.83a.5.5 0 0 1 1 0v8.34a.5.5 0 0 1-1 0M5.5 8.83V3.17a.5.5 0 1 1 1 0v5.66a.5.5 0 1 1-1 0M0 7.5v-3a.5.5 0 0 1 1 0v3a.5.5 0 0 1-1 0m11 0v-3a.5.5 0 0 1 1 0v3a.5.5 0 0 1-1 0",
};
function DimensionIcon({ dimension }: { readonly dimension: BreakdownDimension }) {
  return <svg aria-hidden="true" width="16" height="16" viewBox="0 0 16 16"><path d={DIMENSION_PATHS[dimension]}
    fill="currentColor" transform={dimension === "storyboard" ? "translate(1.335 1.665)" : "translate(2 2)"} /></svg>;
}
export function CanvasShotBreakdownButton({ nodeKey, showLabel }: { readonly nodeKey: string; readonly showLabel?: boolean }) {
  const launch = useContext(CanvasShotBreakdownActionContext);
  return launch ? <button type="button" aria-label="逐帧拉片" data-tooltip="逐帧拉片" onClick={() => launch(nodeKey)}>
    <LibTVMediaIcon name="smart-breakdown" size={16} />
    {showLabel ? <span>逐帧拉片</span> : null}
  </button> : null;
}
const time = (seconds: number) => String(Math.floor(seconds / 60)).padStart(2, "0") + ":" + String(Math.floor(seconds % 60)).padStart(2, "0");

export function CanvasShotBreakdownNode({ nodeKey, selected }: { readonly nodeKey: string; readonly selected: boolean }) {
  const entry = useCanvasNodeEntry(nodeKey), actions = useContext(CanvasShotBreakdownContext);
  const commands = useCanvasCommands();
  const input = useCanvas(state => state.resolveInputs(nodeKey).media.find(i => i.kind === "video"));
  const trigger = useRef<HTMLButtonElement>(null), menu = useRef<HTMLDivElement>(null), player = useRef<HTMLVideoElement>(null);
  const [open, setOpen] = useState(false);
  const [media, setMedia] = useState({ width: 0, height: 0, duration: 0 });
  const [preview, setPreview] = useState<{ src: string; identity: string } | null>(null);
  const [error, setError] = useState<unknown>(null);
  const identity = input ? JSON.stringify(input.target) : "";
  const floating = useFloatingLayerAnchor<HTMLDivElement>({ open, anchorRef: trigger, minWidth: 220,
    maxWidth: 300, maxHeight: 360, gap: 8, preferAbove: false, followAnchor: true });
  useEffect(() => {
    if (!input) { setPreview(null); setMedia({ width: 0, height: 0, duration: 0 }); return; }
    let disposed = false, release: (() => Promise<void>) | undefined;
    setError(null);
    setMedia({ width: 0, height: 0, duration: 0 });
    void prepareCanvasMediaSource(input.target).then(source => {
      if (disposed) { void source.release(); return; }
      release = source.release; setPreview({ src: source.src, identity });
    }, failure => { if (!disposed) setError(failure); });
    return () => { disposed = true; void release?.(); };
  }, [identity]);
  useEffect(() => {
    if (!open) return;
    const outside = (event: PointerEvent) => {
      const target = event.target;
      if (target instanceof Node && !trigger.current?.contains(target) && !menu.current?.contains(target) &&
        !(target instanceof Element && target.closest(".canvas-select__menu"))) setOpen(false);
    };
    document.addEventListener("pointerdown", outside, true);
    menu.current?.querySelector<HTMLButtonElement>("button")?.focus();
    return () => document.removeEventListener("pointerdown", outside, true);
  }, [open]);
  useEscapeHandler({ canHandle: () => open, handle: () => { setOpen(false); trigger.current?.focus(); } }, open);
  if (entry?.type !== "shotBreakdown" || !actions) return null;
  const node = entry.data, busy = breakdownActive(node.run);
  const src = preview?.identity === identity ? preview.src : null;
  const model = node.modelSelection;
  const selectedModel = actions.options.find(o => o.providerId === model?.providerId && o.modelDefinitionId === model?.modelDefinitionId) ?? actions.options[0];
  const patch = (dimensions: readonly BreakdownDimension[]) => commands.patchNode("shotBreakdown", nodeKey, n => ({ ...n, dimensions }));
  return <div className="canvas-shot-breakdown" data-node-kind="shot_breakdown" data-connection-target={nodeKey} data-selected={selected}>
    <header className="canvas-shot-breakdown__title"><LibTVMediaIcon name="smart-breakdown" size={14} />
      <CanvasNodeTitle title={node.name} onRename={name => commands.patchNode("shotBreakdown", nodeKey, n => ({ ...n, name }))} />
    </header>
    <div className="canvas-shot-breakdown__surface" aria-busy={busy}>
      <div className="canvas-shot-breakdown__heading"><LibTVMediaIcon name="smart-breakdown" size={20} />
        <strong>逐帧拉片</strong><LibTVMediaIcon name="vip-model" size={14} className="canvas-shot-breakdown__vip" />
        <span className="canvas-shot-breakdown__badge" data-tooltip="拆解为 Seedance 2.5 可用的创作参考">
          <svg aria-hidden="true" width="13" height="13" viewBox="0 0 24 24"><path d="M18.07 3.69v12.6l-2.79.7V2.93zm-9 6.27v5.98l-2.78.75V9.26zm-4.4-5.57v11.2l-2.74.7V3.69zm8.99 10.45-2.79-.7V8.16l2.79-.7z" fill="currentColor" transform="scale(1.2)" /></svg>SD 2.5
        </span>
      </div>
      <div className="canvas-shot-breakdown__content">
        <div><div className="canvas-shot-breakdown__section"><span>视频素材</span>
          {input && media.duration > 0 ? <span>{time(media.duration)} · {media.width}×{media.height}</span> : null}
        </div><div className="canvas-shot-breakdown__preview-wrap">
          <div className="canvas-shot-breakdown__preview" style={{ aspectRatio: media.width && media.height ? `${media.width} / ${media.height}` : "294 / 165" }}
            onMouseEnter={() => { if (src) void player.current?.play().catch(() => {}); }}
            onMouseLeave={() => { if (player.current) { player.current.pause(); player.current.currentTime = 0; } }}>
            {input && src ? <video key={src} ref={player} src={src} muted loop playsInline preload="metadata" draggable={false}
              onLoadedMetadata={event => { const v = event.currentTarget; setMedia({ width: v.videoWidth, height: v.videoHeight, duration: v.duration }); }}
              onError={() => setError(new Error("视频预览无法读取，请替换素材。"))} /> : null}
            <button type="button" ref={trigger} disabled={busy} aria-label={input ? "替换素材" : "上传视频后开始"}
              aria-haspopup="menu" aria-expanded={open} className={(input ? "canvas-shot-breakdown__replace" : "canvas-shot-breakdown__empty") + " nodrag nopan"}
              onClick={() => setOpen(v => !v)}>
              <LibTVMediaIcon name={input ? "swap" : "icon-storyboard-gen"} size={input ? 13 : 24} />
              {!input ? <span>上传视频后开始</span> : null}
            </button>
          </div>
        </div></div>
        <div><div className="canvas-shot-breakdown__section"><span>拆解维度</span></div>
          <div className="canvas-shot-breakdown__dimensions" role="group" aria-label="拆解维度">
            {BREAKDOWN_DIMENSIONS.map(d => <button key={d.key} type="button" disabled={busy} className="nodrag nopan" aria-pressed={node.dimensions.includes(d.key)}
              onClick={() => patch(node.dimensions.includes(d.key) ? node.dimensions.filter(key => key !== d.key) : [...node.dimensions, d.key])}>
              <DimensionIcon dimension={d.key} /><span>{d.label}</span>
            </button>)}
          </div>
        </div>
      </div>
      <div className="canvas-shot-breakdown__footer">
        {error || node.run?.error ? <ErrorAlert error={error ?? node.run?.error} hint="确认视频和分析模型可用后重新开始。" /> : null}
        {busy ? <div className="canvas-shot-breakdown__running" role="status">
          {node.run?.progress != null ? <span className="canvas-shot-breakdown__progress" style={{ width: node.run.progress + "%" }} /> : null}
          <span>拉片中{node.run?.progress != null ? ` ${node.run.progress}%` : "…"}</span>
          <button type="button" className="nodrag nopan" onClick={() => { void actions.cancel(nodeKey); }}>取消</button>
        </div> : <button type="button" className="canvas-shot-breakdown__start nodrag nopan" disabled={!input || !node.dimensions.length}
          data-canvas-generate="" onClick={() => { void actions.start(nodeKey); }}>开始拉片</button>}
      </div>
    </div>
    {open ? createPortal(<div ref={element => { menu.current = element; floating.ref.current = element; }}
      className="canvas-shot-breakdown__menu nodrag nopan nowheel" role="menu" onClick={e => e.stopPropagation()}>
      <button type="button" role="menuitem" onClick={() => { setOpen(false); void actions.upload(nodeKey); }}><LibTVMediaIcon name="upload" size={20} />上传视频</button>
      <button type="button" role="menuitem" onClick={() => { setOpen(false); actions.pick(nodeKey); }}><LibTVMediaIcon name="square-cursor" size={20} />从画布选择</button>
      {actions.options.length > 1 ? <div className="canvas-shot-breakdown__model"><span>分析模型</span><CanvasSelect ariaLabel="拉片分析模型"
        value={selectedModel ? `${selectedModel.providerId}\n${selectedModel.modelDefinitionId}` : ""}
        options={actions.options.map(o => ({ value: `${o.providerId}\n${o.modelDefinitionId}`, label: o.label }))}
        onChange={value => { const [providerId, modelDefinitionId] = value.split("\n"); if (providerId && modelDefinitionId)
          commands.patchNode("shotBreakdown", nodeKey, n => ({ ...n, modelSelection: { providerId, modelDefinitionId } })); }} /></div> : null}
      {!actions.options.length ? <button type="button" role="menuitem" onClick={() => { setOpen(false); actions.onSettings(); }}>配置分析模型</button> : null}
    </div>, document.body) : null}
  </div>;
}

export function CanvasShotBreakdownPicking() {
  const actions = useContext(CanvasShotBreakdownContext);
  return actions?.picking ? createPortal(<div className="canvas-shot-pick-banner nodrag nopan" role="status">
    从画布选择一个视频素材<button type="button" onClick={() => actions.setPicking(null)}>取消</button>
  </div>, document.body) : null;
}
