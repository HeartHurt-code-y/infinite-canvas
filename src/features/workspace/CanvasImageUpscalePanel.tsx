import { useEffect, useId, useState } from "react";
import { CanvasSelect } from "../../components/CanvasSelect";
import type { ProviderCatalogEntry } from "../../lib/backend";
import { IMAGE_UPSCALE_MAX_PIXELS, IMAGE_UPSCALE_MAX_SIDE, IMAGE_UPSCALE_MODELS, IMAGE_UPSCALE_SCALES, imageUpscaleProviders } from "../../lib/canvasImage";
import { toMediaProxyUrl } from "../../lib/mediaProxy";
import { ATLASCLOUD_ADAPTER_ID, TOPAZ_ADAPTER_ID } from "../../lib/providerAdapters";
import type { ConnectedAssetInput, ImageNodeConfig, InheritedAssetInput } from "./workspaceModel";
import { LibTVMediaIcon } from "./LibTVMediaIcon";
import { CanvasChromeIcon } from "./CanvasChromeIcons";
import "./CanvasImageUpscalePanel.css";

/** Dedicated HD form. Every enabled choice maps to the selected service's real contract. */
export function CanvasImageUpscalePanel({ config, providers, inputs, busy, onChange, onGenerate, onAddReference }: {
  readonly config: ImageNodeConfig;
  readonly providers: readonly ProviderCatalogEntry[];
  readonly inputs: readonly (ConnectedAssetInput | InheritedAssetInput)[];
  readonly busy: boolean;
  readonly onChange: (config: ImageNodeConfig) => void;
  readonly onGenerate: () => void;
  readonly onAddReference: () => void;
}) {
  const id = useId();
  const available = imageUpscaleProviders(providers);
  const providerId = config.upscaleProviderId ?? available[0]?.provider.id ?? "";
  const selected = available.find(entry => entry.provider.id === providerId);
  const atlas = selected?.provider.adapterId === ATLASCLOUD_ADAPTER_ID;
  const source = inputs.length === 1 && inputs[0]?.kind === "image" ? inputs[0] : null;
  const src = toMediaProxyUrl(source?.previewUrl);
  const [measured, setMeasured] = useState<{ src: string; width: number; height: number } | null>(null);
  useEffect(() => {
    if (!src) return;
    const image = new Image();
    image.referrerPolicy = "no-referrer";
    image.onload = () => setMeasured({ src, width: image.naturalWidth, height: image.naturalHeight });
    image.src = src;
    return () => { image.onload = null; };
  }, [src]);
  const size = measured?.src === src ? measured : null;
  const model = config.upscaleModel ?? "general";
  const scale = config.upscaleScale ?? 2;
  const scales = IMAGE_UPSCALE_SCALES.map(value => {
    const pixels = size ? size.width * size.height * value ** 2 : 0;
    const longSide = size ? Math.max(size.width, size.height) * value : 0;
    const reason = atlas && value === 6 ? "Atlas Cloud 最高支持 4 倍。"
      : pixels > IMAGE_UPSCALE_MAX_PIXELS ? `${value} 倍输出约 ${(pixels / 1e6).toFixed(1)} MP，超过 96 MP 上限。`
        : longSide > IMAGE_UPSCALE_MAX_SIDE ? `${value} 倍输出长边超过 32000 像素。` : undefined;
    return { value, reason };
  });
  const selectedScale = scales.find(option => option.value === scale);
  const fallbackScale = scales.find(option => option.reason == null)?.value;
  const scaleInvalid = selectedScale == null || selectedScale.reason != null;
  useEffect(() => {
    if (busy || !scaleInvalid || fallbackScale == null) return;
    onChange({ ...config, upscaleScale: fallbackScale });
  }, [busy, config, fallbackScale, onChange, scaleInvalid]);
  const issue = !source ? "请上传或连接一张需要放大的图片。"
    : !selected ? "请在全局设置启用 Topaz Labs 或 Atlas Cloud，再选择高清服务。"
      : fallbackScale == null ? "原图尺寸过大，请换一张图片后重试。"
        : scaleInvalid ? selectedScale?.reason ?? "请选择可用的放大倍数。"
          : atlas && model !== "general" ? "Atlas Cloud 支持通用模型，请切换模型。" : null;
  const providerOptions = available.map(({ provider }) => ({
    value: provider.id,
    label: available.filter(entry => entry.provider.adapterId === provider.adapterId).length > 1
      ? provider.displayName : provider.adapterId === TOPAZ_ADAPTER_ID ? "Topazlabs" : "Atlas Cloud",
    icon: <LibTVMediaIcon name="style-cube" size={16} />,
  }));
  return <section className="canvas-image-upscale-panel nodrag nopan nowheel" aria-labelledby={`${id}-title`} aria-busy={busy}>
    <h2 id={`${id}-title`}>高清放大</h2>
    <div className="canvas-image-upscale-panel__fields">
      <div className="canvas-image-upscale-panel__row">
        <label htmlFor={`${id}-provider`}>模型选择</label>
        <CanvasSelect id={`${id}-provider`} className="canvas-image-upscale-panel__provider"
          ariaLabel="高清服务供应商" value={providerId} disabled={busy}
          options={available.some(entry => entry.provider.adapterId === TOPAZ_ADAPTER_ID) ? providerOptions : [
            { value: "", label: "Topazlabs", icon: <LibTVMediaIcon name="style-cube" size={16} />, disabled: true,
              description: "在全局设置中添加 Topaz Labs 连接。" },
            ...providerOptions,
          ]}
          triggerValue={!selected && config.upscaleProviderId ? { label: "选择高清服务" } : undefined}
          onChange={upscaleProviderId => onChange({ ...config, upscaleProviderId, upscaleModel: "general", upscaleScale: fallbackScale ?? 2 })}
          chevronIcon={<LibTVMediaIcon name="icon-chevron-down-small" size={10} />}
          menuClassName="canvas-image-upscale-menu" selectedIcon={<></>} />
      </div>
      <div className="canvas-image-upscale-panel__row">
        <label htmlFor={`${id}-model`}>模型</label>
        <CanvasSelect id={`${id}-model`} ariaLabel="高清模型" value={model} disabled={busy}
          options={IMAGE_UPSCALE_MODELS.map(option => ({ ...option, disabled: atlas && option.value !== "general",
            description: atlas && option.value !== "general" ? "需要 Topaz Labs 连接。" : undefined }))}
          onChange={value => {
            const option = IMAGE_UPSCALE_MODELS.find(candidate => candidate.value === value);
            if (option) onChange({ ...config, upscaleModel: option.value });
          }}
          chevronIcon={<LibTVMediaIcon name="icon-chevron-down-small" size={10} />}
          menuClassName="canvas-image-upscale-menu" selectedIcon={<></>} />
      </div>
      <div className="canvas-image-upscale-panel__row">
        <span id={`${id}-scale`}>放大倍数</span>
        <div className="canvas-image-upscale-panel__scales" role="group" aria-labelledby={`${id}-scale`}>
          {scales.map(({ value, reason }) => <button key={value} type="button" aria-label={`${value}倍放大`}
            aria-pressed={scale === value} disabled={busy || reason != null} data-tooltip={reason}
            onClick={() => onChange({ ...config, upscaleScale: value })}>{value}</button>)}
        </div>
      </div>
      {issue ? <div className="canvas-image-upscale-panel__notice" id={`${id}-issue`} role="status">
        <span>{issue}</span>{inputs.length === 0 ? <button type="button" disabled={busy} onClick={onAddReference}>上传图片</button> : null}
      </div> : null}
      <div className="canvas-image-upscale-panel__footer">
        {!issue ? <span className="canvas-image-upscale-panel__cost" data-tooltip="按所选供应商实际计费" aria-label="按所选供应商实际计费">
          <LibTVMediaIcon name="icon-lightning-filled" size={12} /><span>—</span>
        </span> : null}
        <button type="button" className="canvas-image-upscale-panel__submit" aria-label="开始图片高清"
          aria-describedby={issue ? `${id}-issue` : undefined} disabled={busy || issue != null}
          data-canvas-generate="" onClick={onGenerate}>
          {busy ? <LibTVMediaIcon name="icon-loading" size={18} className="spin-icon" /> : <CanvasChromeIcon name="arrow-up" size={18} />}
        </button>
      </div>
    </div>
  </section>;
}
