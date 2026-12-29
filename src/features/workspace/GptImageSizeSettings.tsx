import { useId, useState, type ReactNode } from "react";
import { GPT_IMAGE_25_SIZES, gptImage25SizeIssue } from "../../lib/gptImage25";
import { gptImageSizeRatio } from "../../lib/gptImageSize";
import { imageRatioOrder } from "./CanvasImageSettings";

const ratios = [...GPT_IMAGE_25_SIZES].sort((a, b) => imageRatioOrder(a.ratio) - imageRatioOrder(b.ratio));

export function GptImageSizeSettings({ size, issue, onChange, beforeResolution, beforeRatio, warnExperimentalSizes = false }: {
  readonly size: string;
  readonly issue: string | null;
  readonly onChange: (size: string) => void;
  readonly beforeResolution?: ReactNode;
  readonly beforeRatio?: ReactNode;
  readonly warnExperimentalSizes?: boolean;
}) {
  const id = useId();
  const row = GPT_IMAGE_25_SIZES.find(entry => entry.sizes.some(value => value === size));
  const [editingCustom, setEditingCustom] = useState(false);
  const custom = editingCustom || (size !== "auto" && !row);
  const [width = "", height = ""] = size.includes("x") ? size.split("x") : [];
  const pixels = Number(width) * Number(height);
  const ratio = gptImageSizeRatio(size);
  const sizeGuidance = issue ? null : gptImage25SizeIssue(size);
  const currentTier = row ? row.sizes.findIndex(value => value === size) : 0;
  return <section className="seedream-pro-size" aria-label="图片尺寸与比例">
    {beforeResolution}
    {row && !custom ? <div className="canvas-video-parameter" data-parameter-key="resolution"><span>尺寸</span>
      <div className="canvas-video-options" role="group" aria-label="尺寸">
        {row.sizes.map(value => <button type="button" key={value} aria-pressed={value === size} onClick={() => onChange(value)}>
          {value.replace("x", " × ")}
        </button>)}
      </div>
    </div> : null}
    {beforeRatio}
    <div className="canvas-video-parameter">
      <span>比例</span>
      <div className="canvas-video-options seedream-pro-ratios" role="group" aria-label="比例">
        <button type="button" aria-pressed={!custom && size === "auto"} onClick={() => { setEditingCustom(false); onChange("auto"); }}>自动</button>
        {ratios.map(entry => {
          const [w, h] = entry.ratio.split(":").map(Number);
          return <button type="button" key={entry.ratio} aria-pressed={!custom && row === entry} onClick={() => { setEditingCustom(false); onChange(entry.sizes[currentTier] ?? entry.sizes[0]); }}>
            <i className="canvas-video-ratio-shape" aria-hidden="true" style={{ width: 14 * Math.min(1, w! / h!), height: 14 * Math.min(1, h! / w!) }} />{entry.ratio}
          </button>;
        })}
        <button type="button" aria-pressed={custom} onClick={() => { setEditingCustom(true); if (size === "auto") onChange("1024x1024"); }}>自定义</button>
      </div>
    </div>
    {custom ? <div className="seedream-pro-dimensions">
      <label htmlFor={`${id}-width`}>宽度 <span>px</span><input id={`${id}-width`} aria-invalid={issue != null} aria-describedby={`${id}-hint${issue ? ` ${id}-error` : ""}`} type="number" min={16} max={3840} step={16} inputMode="numeric" value={width} onChange={event => onChange(`${event.target.value}x${height}`)} /></label>
      <span aria-hidden="true">×</span>
      <label htmlFor={`${id}-height`}>高度 <span>px</span><input id={`${id}-height`} aria-invalid={issue != null} aria-describedby={`${id}-hint${issue ? ` ${id}-error` : ""}`} type="number" min={16} max={3840} step={16} inputMode="numeric" value={height} onChange={event => onChange(`${width}x${event.target.value}`)} /></label>
    </div> : null}
    <p id={`${id}-hint`} className="seedream-pro-hint">
      {size === "auto" ? "自动尺寸由模型决定。选择比例或自定义可指定输出尺寸。"
        : ratio ? `${size.replace("x", " × ")} px · ${ratio}。宽高建议为 16 的倍数，单边 ≤ 3840 px。`
        : "填写宽度和高度以指定输出尺寸。"}
    </p>
    {warnExperimentalSizes && pixels > 3_686_400 ? <p className="seedream-pro-hint">超过 2560 × 1440 的总像素属于官方实验性大尺寸。</p> : null}
    {sizeGuidance ? <p className="seedream-pro-hint" role="status">{sizeGuidance} 供应商可能调整输出尺寸。</p> : null}
    {issue ? <p id={`${id}-error`} className="seedream-pro-error" role="alert">{issue}</p> : null}
  </section>;
}
