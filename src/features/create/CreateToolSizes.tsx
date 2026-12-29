import { useId, useState } from "react";
import { TOOL_IMAGE_SIZES, toolSizeKey, type ToolImageSize } from "./createToolDimensions";

const DEFAULT_CUSTOM_SIZE = { width: 1024, height: 972 };
const CUSTOM_SIZE_LIMIT = 8;
const MAX_SIDE = 3024;
const MAX_PIXELS = 2048 ** 2;

function customSizeIssue({ width, height }: ToolImageSize): string | undefined {
  const pixels = width * height;
  const short = Math.min(width, height);
  const long = Math.max(width, height);
  const minimumSide = pixels > 1536 ** 2 ? 1296 : 972;
  const maximumSide = Math.min(MAX_SIDE, Math.floor(short * 21 / 9));
  if (!Number.isInteger(width) || !Number.isInteger(height)) return "请输入整数像素";
  if (long > MAX_SIDE) return `宽度或高度不得超过 ${MAX_SIDE} 像素`;
  if (short < minimumSide) return `宽度或高度不得少于 ${minimumSide} 像素`;
  if (pixels > MAX_PIXELS) return `图片总像素不得超过 ${MAX_PIXELS}`;
  if (long > maximumSide) return `宽度或高度不得超过 ${maximumSide} 像素`;
}

export function CreateToolSizes({ sizes, onChange, disabled }: {
  readonly sizes: readonly ToolImageSize[];
  readonly onChange: (sizes: readonly ToolImageSize[]) => void;
  readonly disabled: boolean;
}) {
  const [customOpen, setCustomOpen] = useState(false);
  const [custom, setCustom] = useState(DEFAULT_CUSTOM_SIZE);
  const [customSizes, setCustomSizes] = useState<readonly ToolImageSize[]>([]);
  const [lockedRatio, setLockedRatio] = useState<number | null>(null);
  const customId = useId();
  const issue = customSizeIssue(custom);
  const duplicate = [...TOOL_IMAGE_SIZES, ...customSizes].some(size => toolSizeKey(size) === toolSizeKey(custom));
  const capacityReached = sizes.length >= CUSTOM_SIZE_LIMIT;
  const selected = (size: ToolImageSize) => sizes.some(entry => toolSizeKey(entry) === toolSizeKey(size));
  const toggle = (size: ToolImageSize) => {
    if (selected(size)) onChange(sizes.filter(entry => toolSizeKey(entry) !== toolSizeKey(size)));
    else if (!capacityReached) onChange([...sizes, { width: size.width, height: size.height }]);
  };
  return <fieldset className="create-tool-ratios create-tool-sizes" disabled={disabled}>
    <legend>选择画面比例</legend>
    <p>用途仅供参考，具体规格以发布要求为准。 · 最多可选择 8 种输出尺寸。</p>
    <div className="create-tool-size-grid">
      {TOOL_IMAGE_SIZES.map(size => <label key={size.ratio} className="create-tool-size-card">
        <input type="checkbox" checked={selected(size)} disabled={capacityReached && !selected(size)}
          onChange={() => toggle(size)} />
        <strong>{size.ratio.replace(":", " : ")}</strong><span>{toolSizeKey(size)}</span>
        {size.use && <small>{size.use}</small>}
      </label>)}
      {customSizes.map(size => <div key={toolSizeKey(size)} className="create-tool-custom-card">
        <label className="create-tool-size-card">
          <input type="checkbox" checked={selected(size)} disabled={capacityReached && !selected(size)} onChange={() => toggle(size)} />
          <strong>{toolSizeKey(size)}</strong><span>自定义尺寸</span>
        </label>
        <button type="button" onClick={() => {
          setCustomSizes(current => current.filter(entry => entry !== size));
          if (selected(size)) toggle(size);
        }} aria-label={`删除 ${toolSizeKey(size)}`}>删除</button>
      </div>)}
      <button type="button" className="create-tool-size-card" aria-expanded={customOpen} aria-controls={customId}
        onClick={() => {
          if (!customOpen) { setCustom(DEFAULT_CUSTOM_SIZE); setLockedRatio(null); }
          setCustomOpen(!customOpen);
        }}><strong>自定义</strong><span>设置宽度和高度</span></button>
    </div>
    {customOpen && <div className="create-tool-inline" id={customId} role="group" aria-label="自定义尺寸">
      <label>W<input aria-label="宽度" type="number" min={972} max={MAX_SIDE} value={custom.width || ""}
        onChange={event => { const width = event.target.valueAsNumber || 0; setCustom(current => ({ width, height: lockedRatio ? Math.round(width / lockedRatio) : current.height })); }} /></label>
      <button type="button" aria-pressed={lockedRatio != null} disabled={!custom.width || !custom.height}
        onClick={() => setLockedRatio(lockedRatio != null ? null : custom.width / custom.height)}>约束比例</button>
      <label>H<input aria-label="高度" type="number" min={972} max={MAX_SIDE} value={custom.height || ""}
        onChange={event => { const height = event.target.valueAsNumber || 0; setCustom(current => ({ height, width: lockedRatio ? Math.round(height * lockedRatio) : current.width })); }} /></label>
      <span>PX</span>
      <button type="button" disabled={!!issue || duplicate} onClick={() => setCustomSizes(current => [...current, custom])}>添加</button>
      {issue && <span role="status">{issue}</span>}
    </div>}
    <span role="status">{sizes.length} 张图片</span>
  </fieldset>;
}
