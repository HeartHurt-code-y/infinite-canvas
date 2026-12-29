import { setCanvasAutoLink, useCanvasAutoLink } from "../../lib/canvasAutoLink";
import { useId, useLayoutEffect, useState, type ReactNode } from "react";
import { createPortal } from "react-dom";
import { CanvasSelect } from "../../components/CanvasSelect";
import type { ProviderCatalogEntry } from "../../lib/backend";
import { moyuKlingLongSkill, resolvedParameterValue, type ModelParameterCapability, type ModelParameterValue } from "../../lib/modelCapabilities";
import { seedreamProSummary } from "../../lib/seedreamPro";
import { gptImageSizeRatio } from "../../lib/gptImageSize";
import type { ImageNodeConfig } from "./workspaceModel";
import { LibTVMediaIcon } from "./LibTVMediaIcon";
import { VideoNodeSettingsControls } from "./VideoNodeSettingsControls";
import "./CanvasImageEditor.css";
import "./CanvasVideoEditor.css";

const SUMMARY_KEYS = ["aspect_ratio", "ratio", "quality", "resolution", "long_resolution", "length", "size", "image_size"];
const RATIO_ORDER = ["1:1", "1:2", "2:1", "9:16", "16:9", "3:4", "4:3", "3:2", "2:3", "5:4", "4:5", "21:9", "9:21"];
export function imageRatioOrder(value: string): number {
  const index = RATIO_ORDER.indexOf(value);
  return index < 0 ? /^(\d+:\d+)$/.test(value) ? RATIO_ORDER.length : -1 : index;
}
export const IMAGE_PARAMETER_ORDER = ["result_type", "quality", "resolution", "long_resolution", "size", "image_size", "background", "aspect_ratio", "ratio", "series_amount", "length"];
const imageOptionLabels: Record<string, Record<string, string>> = {
  quality: { low: "低画质", medium: "标准画质", standard: "标准画质", high: "高画质", hd: "高画质", xhigh: "超高画质", max: "极致画质" },
  background: { auto: "自动", opaque: "保留背景", transparent: "透明背景" },
};

export function imageParameterLabel(capability: ModelParameterCapability, value: ModelParameterValue) {
  return imageOptionLabels[capability.key]?.[String(value)] ??
    capability.options.find(option => option.value === value)?.label ?? String(value);
}

/** 只把模型真正声明的枚举显示为选项；保存过的自定义值继续可见。 */
export function CanvasImageParameterOptions({ capability, value, onChange, ratioOptions = false }: {
  readonly capability: ModelParameterCapability;
  readonly value: string | number | boolean;
  readonly onChange: (value: string | number | boolean) => void;
  readonly ratioOptions?: boolean;
}) {
  const label = capability.key === "quality" ? "画质" : capability.key === "resolution" || capability.key === "long_resolution" ? "清晰度" :
    ratioOptions ? "比例" : capability.label;
  const options = ratioOptions ? [...capability.options].sort((a, b) =>
    imageRatioOrder(String(a.value)) - imageRatioOrder(String(b.value))) : capability.options;
  return <div className="canvas-video-parameter" data-parameter-key={capability.key}><span>{label}</span><div className={`canvas-video-options${ratioOptions ? " canvas-image-ratio-options" : ""}`} role="group" aria-label={label}>
    {capability.optional ? <button type="button" aria-pressed={value === ""} onClick={() => onChange("")}>默认</button> : null}
    {options.map(option => {
      const ratio = ratioOptions && typeof option.value === "string" && /^\d+:\d+$/.test(option.value) ? option.value.split(":").map(Number) : null;
      return <button type="button" key={`${typeof option.value}:${String(option.value)}`} aria-pressed={value === option.value} onClick={() => onChange(option.value)}>
        {ratio ? <i className="canvas-video-ratio-shape" aria-hidden="true" style={{width:14*Math.min(1,ratio[0]!/ratio[1]!),height:14*Math.min(1,ratio[1]!/ratio[0]!)}} /> : null}{imageParameterLabel(capability, option.value)}
      </button>;
    })}
    {!capability.options.some(option => option.value === value) && !(capability.optional && value === "") ? <button type="button" aria-pressed="true" onClick={() => onChange(value)}>{String(value) || "默认"}</button> : null}
  </div></div>;
}

export function canvasImageHasOptionButtons(capability: ModelParameterCapability): boolean {
  return capability.options.length > 0;
}

export function CanvasImageSettings({ config, active, advancedHostId, triggerHostId, modelLabel, capabilities, parameterValues, model, parameters, providerCatalog, seedreamPro = false, gptImageSize, onChange }: {
  readonly config: ImageNodeConfig;
  readonly active: boolean;
  readonly advancedHostId: string;
  readonly triggerHostId: string;
  readonly modelLabel: string;
  readonly capabilities: readonly ModelParameterCapability[];
  readonly parameterValues: Readonly<Record<string, ModelParameterValue>>;
  readonly seedreamPro?: boolean;
  readonly gptImageSize?: string | undefined;
  readonly providerCatalog: readonly ProviderCatalogEntry[];
  readonly model: ReactNode;
  readonly parameters: ReactNode;
  readonly onChange: (config: ImageNodeConfig) => void;
}) {
  const id = useId();
  const upscale = config.imageMode === "upscale";
  const upscaleProviders = providerCatalog.filter(entry => entry.provider.enabled && entry.provider.adapterId === "atlascloud_v1");
  const markModels = providerCatalog.filter(entry => entry.provider.enabled).flatMap(entry => entry.models
    .filter(model => model.operations.includes("text_generation"))
    .map(model => ({ value: JSON.stringify([entry.provider.id, model.definitionId]), label: `${entry.provider.displayName} · ${model.displayName}` })));
  const autoLink = useCanvasAutoLink(config.autoLink);
  const [host, setHost] = useState<HTMLElement | null>(null);
  const [triggerHost, setTriggerHost] = useState<HTMLElement | null>(null);
  useLayoutEffect(() => { setHost(document.getElementById(advancedHostId)); }, [advancedHostId]);
  useLayoutEffect(() => { setTriggerHost(document.getElementById(triggerHostId)); }, [triggerHostId]);
  const summary = seedreamPro ? [seedreamProSummary(parameterValues)] : SUMMARY_KEYS.flatMap(key => {
    const capability = capabilities.find(field => field.key === key);
    if (!capability) return [];
    const value = resolvedParameterValue(capability, parameterValues);
    if (value === "" || value == null) return [];
    return [imageParameterLabel(capability, value)];
  });
  if (gptImageSize !== undefined) {
    const ratio = gptImageSizeRatio(gptImageSize);
    if (ratio && !summary.includes(ratio)) summary.unshift(ratio);
    summary.push(gptImageSize === "auto" ? "自动尺寸" : ratio ? gptImageSize.replace("x", " × ") : "填写尺寸");
  }
  const seriesCount = capabilities.find(field => field.key === "series_amount");
  const longSkill = capabilities.some(field => field.key === "long_resolution") ? moyuKlingLongSkill(parameterValues) : null;
  if (longSkill) summary.unshift(longSkill === "webpage" ? "网页长图" : "电商详情页");
  const count = longSkill ? 1 : seriesCount ? resolvedParameterValue(seriesCount, parameterValues) : config.generationCount;
  summary.push(count === "auto" ? "组图自动张数" : `${count}张`);
  const controls = <section className="canvas-video-advanced canvas-image-advanced" hidden={!active || upscale || !config.advancedOpen} aria-label="高级设置">
    <strong>高级设置</strong>
    <label className="canvas-video-switch" data-tooltip="自动匹配参考素材。点击建议或按 Tab 确认，Shift+Tab 确认全部。">
      <span>智能引用 AutoLink <LibTVMediaIcon name="help" size={12} /></span>
      <input id={`${id}-autolink`} type="checkbox" role="switch" checked={autoLink} onChange={event => setCanvasAutoLink(event.target.checked)} />
      <i aria-hidden="true" />
    </label>
    <div className="canvas-video-parameter canvas-image-mark-model" data-tooltip="选择支持图片理解的文本模型。点击图片标记时调用，费用按供应商实际计费。">
      <span>元素识别模型</span>
      <CanvasSelect ariaLabel="元素识别模型" value={config.markModelSelection ? JSON.stringify([config.markModelSelection.providerId, config.markModelSelection.modelDefinitionId]) : ""}
        options={[{ value: "", label: "工作区默认文本模型" }, ...markModels]} onChange={value => {
          if (!value) { const next = { ...config }; delete next.markModelSelection; onChange(next); return; }
          const [providerId, modelDefinitionId] = JSON.parse(value) as [string, string];
          onChange({ ...config, markModelSelection: { providerId, modelDefinitionId } });
        }} />
    </div>
  </section>;
  const trigger = <button type="button" className="canvas-video-advanced-trigger" aria-label="高级设置" aria-expanded={config.advancedOpen === true} aria-controls={`${id}-advanced`} data-tooltip="高级设置" onClick={() => onChange({ ...config, advancedOpen: !config.advancedOpen })}><LibTVMediaIcon name="icon-generate-settings1" size={16} /></button>;
  return <>
    <VideoNodeSettingsControls
      kind="image"
      modelProviderId={upscale ? config.upscaleProviderId ?? "" : config.modelSelection.providerId}
      active={active}
      modelLabel={upscale ? "图片高清" : modelLabel}
      parameterLabel={upscale ? `${config.upscaleScale ?? 2}× · PNG` : summary.join(" · ")}
      model={upscale ? <div className="canvas-image-parameters">
        <label>高清服务</label>
        <CanvasSelect ariaLabel="高清服务供应商" value={config.upscaleProviderId ?? upscaleProviders[0]?.provider.id ?? ""}
          options={upscaleProviders.map(entry => ({value:entry.provider.id,label:entry.provider.displayName}))}
          onChange={upscaleProviderId => onChange({...config,upscaleProviderId})} />
        <small>Atlas Cloud · Image Upscaler</small>
        {upscaleProviders.length === 0 ? <p>请在全局设置中配置 Atlas Cloud 连接。</p> : null}
      </div> : model}
      parameters={<div className="canvas-image-parameters">{upscale ? <div className="canvas-video-parameter">
        <span>放大倍数</span>
        <div className="canvas-video-options" role="group" aria-label="放大倍数">
          {([2,4] as const).map(scale => <button key={scale} type="button" aria-pressed={(config.upscaleScale ?? 2) === scale}
            onClick={() => onChange({...config,upscaleScale:scale})}>{scale}×</button>)}
        </div>
      </div> : parameters}</div>}
      modeControl={false}
    />
    {triggerHost && !upscale ? createPortal(trigger, triggerHost) : null}
    {host ? createPortal(<div id={`${id}-advanced`}>{controls}</div>, host) : null}
  </>;
}
