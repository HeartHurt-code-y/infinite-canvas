import { useLayoutEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { LibTVMediaIcon } from "./LibTVMediaIcon";
import "./CanvasManuscriptGuide.css";

const seenKey = "canvas-manuscript-guide:v1";
const manuscriptSteps = [
  { anchor: ".canvas-manuscript__surface", text: "创作爆款剧本？点击下一步打开TV Director会话。" },
  { anchor: ".tv-director__script-settings-trigger", text: "通过剧本设定器，开始你的想法。" },
  { anchor: '[data-director-preset="workplace_growth"]', text: "选择爆款预设剧本 或者 右侧手动设定后确认。" },
  { anchor: ".tv-director__composer textarea", text: "补充描述你的剧本想法，发送即可。" },
] as const;

const directorSteps = [
  { anchor: ".canvas-preview", text: "一键拆分镜、批量优化提示词，点击下一步打开TV Director。" },
  { anchor: ".tv-director__directing-entry", text: "点击「导演执导」，开始拆分镜或批量优化提示词。" },
  { anchor: ".tv-role__suggestions", text: "选择导演角色，优化镜头语言或用一句话生成分镜。" },
] as const;

export function hasSeenManuscriptGuide() {
  try { return localStorage.getItem(seenKey) === "1"; } catch { return false; }
}

export function markManuscriptGuideSeen() {
  try { localStorage.setItem(seenKey, "1"); } catch { /* The current guide can still close. */ }
}

export function CanvasManuscriptGuide({ nodeKey, step, onNext, onClose, director = false }: {
  readonly nodeKey: string | null;
  readonly step: number;
  readonly onNext: () => void;
  readonly onClose: () => void;
  readonly director?: boolean;
}) {
  const steps = director ? directorSteps : manuscriptSteps;
  const spec = steps[step];
  const [presetHost, setPresetHost] = useState<HTMLElement | null>(null);
  const [rect, setRect] = useState<DOMRect | null>(null);
  const bubble = useRef<HTMLDivElement>(null);
  const [placement, setPlacement] = useState<{ left: number; top: number; side: "right" | "left" | "below" | "above" }>();
  useLayoutEffect(() => {
    if (!spec) return;
    const update = () => {
      const card = nodeKey ? document.getElementById("node-preview-" + nodeKey) : null;
      const modal = !director && step === 2 ? document.querySelector<HTMLElement>(".director-preset") : null;
      setPresetHost(modal);
      const target = step === 0 ? (director ? card ?? document.querySelector(".canvas-agent-entry") :
        card?.querySelector(spec.anchor)) : document.querySelector(spec.anchor) ??
        (director ? document.querySelector(".tv-director__composer") :
          step === 2 ? document.querySelector(".director-preset__confirm") : null);
      const bounds = target?.getBoundingClientRect();
      const usable = bounds?.width && bounds.height ? bounds : null;
      setRect(current => current && usable && current.x === usable.x && current.y === usable.y &&
        current.width === usable.width && current.height === usable.height ? current : usable);
      const size = bubble.current?.getBoundingClientRect();
      if (!size?.width || !size.height || !usable) {
        setPlacement(current => current ? undefined : current);
        return;
      }
      const margin = 12;
      const gap = 10;
      const vw = document.documentElement.clientWidth;
      const vh = window.innerHeight;
      const side = usable.right + gap + size.width <= vw - margin ? "right" :
        usable.left - gap - size.width >= margin ? "left" :
          usable.bottom + gap + size.height <= vh - margin ? "below" : "above";
      const x = side === "right" ? usable.right + gap : side === "left" ? usable.left - size.width - gap :
        usable.left + (usable.width - size.width) / 2;
      const y = side === "above" ? usable.top - size.height - gap : side === "below" ? usable.bottom + gap :
        usable.top + (usable.height - size.height) / 2;
      const left = Math.max(margin, Math.min(x, vw - size.width - margin));
      const top = Math.max(58, Math.min(y, vh - size.height - margin));
      setPlacement(current => current?.left === left && current.top === top && current.side === side ?
        current : { left, top, side });
    };
    update();
    const timer = window.setInterval(update, 100);
    return () => window.clearInterval(timer);
  }, [director, nodeKey, spec, step]);
  if (!spec) return null;
  return createPortal(<div className="canvas-manuscript-guide" aria-label={director ? "导演执导体验引导" : "剧本创作体验引导"}>
    <div className="canvas-manuscript-guide__header">
      <LibTVMediaIcon name="text-file" size={16} />跟着做，快速上手
      <button type="button" onClick={onClose}>跳过</button>
    </div>
    {rect ? <div className="canvas-manuscript-guide__outline" aria-hidden="true"
      style={{ width: rect.width + 6, height: rect.height + 6, transform: `translate(${rect.left - 3}px, ${rect.top - 3}px)` }} /> : null}
    <div ref={bubble} className="canvas-manuscript-guide__bubble" role="group"
      aria-label={`第 ${step + 1} 步，共 ${steps.length} 步`} data-side={placement?.side}
      style={placement ? { transform: `translate(${placement.left}px, ${placement.top}px)` } : undefined}>
      <p role="status">{spec.text}</p>
      <div className="canvas-manuscript-guide__progress"><span>{step + 1}/{steps.length}</span>
        {step === 0 || step === steps.length - 1 ?
          <button type="button" onClick={onNext}>{step === steps.length - 1 ? "知道了" : "下一步"}</button> : null}
      </div>
    </div>
  </div>, step === 2 && presetHost ? presetHost : document.body);
}
