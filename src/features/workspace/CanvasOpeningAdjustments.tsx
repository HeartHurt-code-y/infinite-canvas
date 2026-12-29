import { useState } from "react";
import { LibTVMediaIcon } from "./LibTVMediaIcon";

export interface OpeningAdjustments {
  readonly brightness: number; readonly exposure: number; readonly contrast: number;
  readonly highlights: number; readonly shadows: number; readonly whites: number; readonly blacks: number;
  readonly temperature: number; readonly tint: number; readonly saturation: number; readonly vibrance: number;
  readonly sharpness: number; readonly clarity: number; readonly vignette: number; readonly grain: number;
  readonly mask: number;
}
export const DEFAULT_OPENING_ADJUSTMENTS: OpeningAdjustments = { brightness: 0, exposure: 0, contrast: 0,
  highlights: 0, shadows: 0, whites: 0, blacks: 0, temperature: 0, tint: 0, saturation: 0, vibrance: 0,
  sharpness: 0, clarity: 0, vignette: 0, grain: 0, mask: 0 };
const groups = [
  { name: "光效", fields: [["brightness", "亮度"], ["exposure", "曝光"], ["contrast", "对比度"], ["highlights", "高光"], ["shadows", "阴影"], ["whites", "白色"], ["blacks", "黑色"]] },
  { name: "色彩", fields: [["temperature", "色温"], ["tint", "色调"], ["saturation", "饱和度"], ["vibrance", "自然饱和度"]] },
  { name: "细节", fields: [["sharpness", "锐化"], ["clarity", "清晰度"]] },
  { name: "效果", fields: [["vignette", "暗角"], ["grain", "颗粒"], ["mask", "蒙版"]] },
] as const;
const presets: readonly { name: string; value: Partial<OpeningAdjustments> }[] = [
  { name: "原图", value: {} }, { name: "黑白", value: { saturation: -100, contrast: 12 } },
  { name: "暖调", value: { temperature: 24, exposure: 7 } }, { name: "冷调", value: { temperature: -24, contrast: 5 } },
  { name: "复古", value: { temperature: 16, saturation: -22, blacks: 15, grain: 12 } },
  { name: "鲜艳", value: { saturation: 22, vibrance: 25, contrast: 8 } },
  { name: "电影", value: { contrast: 18, shadows: -8, temperature: -10, saturation: -12, vignette: 24 } },
];

/** Both the preview and the exported version use this exact pixel pipeline. */
export function paintOpeningAdjustments(out: HTMLCanvasElement, input: HTMLCanvasElement, value: OpeningAdjustments) {
  out.width = input.width; out.height = input.height;
  const context = out.getContext("2d", { willReadFrequently: true });
  if (!context) throw new Error("无法创建调色画面。");
  context.filter = `brightness(${Math.pow(2, value.exposure / 50) * (1 + value.brightness / 100)}) contrast(${1 + value.contrast / 100}) saturate(${1 + value.saturation / 100})`;
  context.drawImage(input, 0, 0); context.filter = "none";
  if (value.highlights || value.shadows || value.whites || value.blacks || value.temperature || value.tint || value.vibrance || value.vignette || value.grain || value.sharpness || value.clarity) {
    const image = context.getImageData(0, 0, out.width, out.height), data = image.data;
    const original = value.sharpness || value.clarity ? new Uint8ClampedArray(data) : null;
    for (let p = 0; p < data.length; p += 4) {
      const r = data[p]!, g = data[p + 1]!, b = data[p + 2]!;
      const light = (.2126 * r + .7152 * g + .0722 * b) / 255;
      const delta = value.highlights * light * light * .7 + value.shadows * (1 - light) ** 2 * .7 +
        value.whites * light ** 4 + value.blacks * (1 - light) ** 4;
      const saturation = 1 + value.vibrance / 100 * (1 - (Math.max(r, g, b) - Math.min(r, g, b)) / 255);
      const pixel = p / 4, x = pixel % out.width, y = Math.floor(pixel / out.width);
      const vignette = 1 - value.vignette / 100 * Math.min(1, ((x / out.width - .5) ** 2 + (y / out.height - .5) ** 2) * 2);
      const grain = ((((pixel * 1664525 + 1013904223) >>> 0) % 1000) / 1000 - .5) * value.grain * .5;
      for (let c = 0; c < 3; c++) {
        let channel = data[p + c]!;
        if (original && x > 0 && x < out.width - 1 && y > 0 && y < out.height - 1) {
          const average = (original[p - 4 + c]! + original[p + 4 + c]! + original[p - out.width * 4 + c]! + original[p + out.width * 4 + c]!) / 4;
          channel += (channel - average) * (value.sharpness + value.clarity * .5) / 100;
        }
        channel = light * 255 + (channel - light * 255) * saturation + delta;
        channel += c === 0 ? value.temperature * .45 + value.tint * .2 : c === 1 ? -value.tint * .3 : -value.temperature * .45 + value.tint * .2;
        data[p + c] = channel * vignette + grain;
      }
    }
    context.putImageData(image, 0, 0);
  }
  if (value.mask) { context.fillStyle = `rgba(0,0,0,${value.mask / 100})`; context.fillRect(0, 0, out.width, out.height); }
}

export function CanvasOpeningAdjustments({ value, onChange, onApply, onClose }: {
  readonly value: OpeningAdjustments; readonly onChange: (value: OpeningAdjustments) => void;
  readonly onApply: () => void; readonly onClose: () => void;
}) {
  const [tab, setTab] = useState(0);
  return <div className="canvas-opening-adjustments">
    <header><button type="button" aria-label="返回片头设计" onClick={onClose}><LibTVMediaIcon name="back" size={18} /></button><h3>调色</h3>
      <button type="button" onClick={() => onChange(DEFAULT_OPENING_ADJUSTMENTS)}>重置</button></header>
    <div className="canvas-opening-adjustments__presets">{presets.map(preset => <button type="button" key={preset.name}
      onClick={() => onChange({ ...DEFAULT_OPENING_ADJUSTMENTS, ...preset.value })}>{preset.name}</button>)}</div>
    <div role="tablist" aria-label="调色类型">{groups.map((group, i) => <button type="button" role="tab" aria-selected={tab === i} key={group.name} onClick={() => setTab(i)}>{group.name}</button>)}</div>
    <div className="canvas-opening-adjustments__fields">{groups[tab]!.fields.map(([key, label]) => <label key={key}>{label}<output>{value[key]}</output>
      <input type="range" aria-label={label} min={["grain", "vignette", "mask", "sharpness"].includes(key) ? 0 : -100} max={100}
        value={value[key]} onChange={e => onChange({ ...value, [key]: e.target.valueAsNumber })} /></label>)}</div>
    <button type="button" className="canvas-opening-templates__primary" onClick={onApply}>应用</button>
  </div>;
}
