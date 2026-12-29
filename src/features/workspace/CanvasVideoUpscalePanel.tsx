import { useContext, useEffect, useId, useState } from "react";
import { CanvasSelect } from "../../components/CanvasSelect";
import { ErrorAlert } from "../../components/ErrorAlert";
import type { ProviderCatalogEntry } from "../../lib/backend";
import { prepareCanvasMediaSource } from "../../lib/videoLocalEdit";
import { videoPreparationClient, type VideoPreparationProbe } from "../../lib/videoPreparation";
import { VIDEO_UPSCALE_FPS, VIDEO_UPSCALE_RESOLUTIONS, videoUpscaleAdapter, type VideoUpscaleSettings } from "../../lib/videoUpscale";
import { CanvasVideoUpscaleActionContext } from "./canvasVideoUpscaleContext";
import { LibTVMediaIcon } from "./LibTVMediaIcon";
import type { VideoNodeConfig } from "./workspaceModel";
import "./CanvasVideoUpscalePanel.css";

export function CanvasVideoUpscaleButton({ nodeKey, showLabel = false }: { readonly nodeKey: string; readonly showLabel?: boolean }) {
  const open = useContext(CanvasVideoUpscaleActionContext);
  return open ? <button type="button" aria-label="高清" data-tooltip={showLabel ? undefined : "高清"} onClick={() => open(nodeKey)}>
    <LibTVMediaIcon name="hd" size={16} />{showLabel ? <span>高清</span> : null}</button> : null;
}

export function CanvasVideoUpscalePanel({ config, providers, busy, submitted, taskStatus, error, onChange, onGenerate, onOpenTask }: {
  readonly config: VideoNodeConfig;
  readonly providers: readonly ProviderCatalogEntry[];
  readonly busy: boolean;
  readonly submitted: boolean;
  readonly taskStatus?: string | undefined;
  readonly error: unknown;
  readonly onChange: (config: VideoNodeConfig) => void;
  readonly onGenerate: () => void;
  readonly onOpenTask: () => void;
}) {
  const id = useId(), draft = config.upscaleTask!;
  const settings = draft.settings;
  const [probe, setProbe] = useState<VideoPreparationProbe | null>(null);
  const [probeError, setProbeError] = useState<unknown>(null);
  const [probeAttempt, setProbeAttempt] = useState(0);
  useEffect(() => {
    let disposed = false;
    setProbe(null); setProbeError(null);
    void (async () => {
      const source = await prepareCanvasMediaSource(draft.target);
      try {
        const measured = await videoPreparationClient.probe({ kind: "local_file", path: source.path, mediaType: "video" });
        if (!disposed) setProbe(measured);
      } finally { await source.release(); }
    })().catch(failure => { if (!disposed) setProbeError(failure); });
    return () => { disposed = true; };
  }, [draft.target, probeAttempt]);
  const eligible = providers.filter(p => p.provider.enabled && !p.provider.paused && p.provider.adapterId === videoUpscaleAdapter(settings.model));
  const provider = eligible.find(p => p.provider.id === config.modelSelection.providerId) ?? eligible[0];
  const fps = settings.fps ?? (settings.model === "volcano" ? Math.max(15, Math.min(120, Math.round(probe?.fps || 30))) : 30);
  const longSide = probe ? Math.max(probe.width, probe.height) : 0;
  const resolution = VIDEO_UPSCALE_RESOLUTIONS.find(r => r.value === settings.resolution)!;
  const issue = !provider ? `请在全局设置中配置并启用${settings.model === "topaz" ? " Topaz Labs" : "火山 AI MediaKit"}连接。`
    : settings.model === "volcano" && probe && (longSide > 2560 || Math.min(probe.width, probe.height) > 1440) ? "视频分辨率超过 2K，暂不支持超分"
      : settings.model === "volcano" && fps < 15 ? "当前高清服务支持 15–120fps，请选择至少 15fps。"
        : longSide > resolution.longSide ? `当前视频不支持 ${resolution.label} 分辨率` : null;
  const locked = busy || (submitted && !["succeeded", "failed", "cancelled"].includes(taskStatus ?? ""));
  function change(patch: Partial<VideoUpscaleSettings>, providerId?: string) {
    const next = { ...settings, ...patch };
    const available = providers.filter(p => p.provider.enabled && !p.provider.paused && p.provider.adapterId === videoUpscaleAdapter(next.model));
    onChange({ ...config, modelSelection: { providerId: providerId ?? available.find(p => p.provider.id === config.modelSelection.providerId)?.provider.id ?? available[0]?.provider.id ?? "", modelDefinitionId: "" },
      upscaleTask: { ...draft, settings: next } });
  }
  const selectProps = { disabled: locked, menuClassName: "canvas-video-upscale-menu",
    chevronIcon: <LibTVMediaIcon name="icon-chevron-down-small" size={10} /> };
  return <section className="canvas-video-upscale-panel nodrag nopan nowheel" aria-labelledby={`${id}-title`} aria-busy={busy}>
    <h2 id={`${id}-title`}>视频高清</h2>
    <div className="canvas-video-upscale-panel__fields">
      <div className="canvas-video-upscale-panel__row"><label htmlFor={`${id}-model`}>模型选择</label>
        <CanvasSelect {...selectProps} id={`${id}-model`} ariaLabel="视频高清模型" value={settings.model}
          options={[{ value: "topaz", label: "Topazlabs", icon: <LibTVMediaIcon name="style-cube" size={16} /> },
            { value: "volcano", label: "HuoShan-画质增强", icon: <LibTVMediaIcon name="hd" size={16} /> }]}
          onChange={model => change({ model: model as VideoUpscaleSettings["model"], resolution: "1080p", fps: undefined })} />
      </div>
      {eligible.length > 1 ? <div className="canvas-video-upscale-panel__row"><label htmlFor={`${id}-provider`}>服务连接</label>
        <CanvasSelect {...selectProps} id={`${id}-provider`} ariaLabel="视频高清服务连接" value={provider?.provider.id ?? ""}
          options={eligible.map(p => ({ value: p.provider.id, label: p.provider.displayName }))} onChange={providerId => change({}, providerId)} />
      </div> : null}
      <div className="canvas-video-upscale-panel__row"><span id={`${id}-resolution`}>分辨率</span>
        {settings.model === "topaz" ? <div className="canvas-video-upscale-panel__resolutions" role="group" aria-labelledby={`${id}-resolution`}>
          {VIDEO_UPSCALE_RESOLUTIONS.filter(r => r.value !== "720p").map(r => <button key={r.value} type="button"
            disabled={locked || longSide > r.longSide} aria-pressed={settings.resolution === r.value}
            data-tooltip={longSide > r.longSide ? `当前视频不支持 ${r.label} 分辨率` : undefined}
            onClick={() => change({ resolution: r.value })}>{r.label}</button>)}
        </div> : <CanvasSelect {...selectProps} ariaLabel="视频高清分辨率" value={settings.resolution}
          options={VIDEO_UPSCALE_RESOLUTIONS.map(r => ({ value: r.value, label: r.label, disabled: longSide > r.longSide,
            ...(longSide > r.longSide ? { description: `当前视频不支持 ${r.label} 分辨率` } : {}) }))}
          onChange={value => change({ resolution: value as VideoUpscaleSettings["resolution"] })} />}
      </div>
      {settings.model === "topaz" ? <>
        <div className="canvas-video-upscale-panel__row"><label htmlFor={`${id}-interpolation`}>补帧模式</label>
          <CanvasSelect {...selectProps} id={`${id}-interpolation`} ariaLabel="补帧模式" value={settings.specifiedModel}
            options={[{ value: "apo-8", label: "高质量补帧" }, { value: "prob-4", label: "不补帧" }]}
            onChange={value => change({ specifiedModel: value as VideoUpscaleSettings["specifiedModel"], ...(value === "prob-4" ? { slowmo: 1 } : {}) })} />
        </div>
        {settings.specifiedModel === "apo-8" ? <div className="canvas-video-upscale-panel__row"><label htmlFor={`${id}-fps`}>帧率</label>
          <CanvasSelect {...selectProps} id={`${id}-fps`} ariaLabel="补帧帧率" value={String(fps)} options={VIDEO_UPSCALE_FPS} onChange={value => change({ fps: Number(value) })} />
        </div> : null}
        <div className="canvas-video-upscale-panel__row"><label htmlFor={`${id}-slowmo`}>慢放倍数 <span data-tooltip="控制慢动作倍数。1x 不减速；倍数越高，视频越慢、处理时长越长。慢放使用 Apollo 高质量补帧。" tabIndex={0} aria-label="慢放倍数说明"><LibTVMediaIcon name="help" size={12} /></span></label>
          <CanvasSelect {...selectProps} id={`${id}-slowmo`} ariaLabel="慢放倍数" value={String(settings.slowmo)}
            options={[1, 2, 3, 5].map(value => ({ value: String(value), label: `${value}x` }))}
            onChange={value => change({ slowmo: Number(value) as VideoUpscaleSettings["slowmo"], ...(value !== "1" ? { specifiedModel: "apo-8" } : {}) })} />
        </div>
      </> : <div className="canvas-video-upscale-panel__row"><label htmlFor={`${id}-fps`}>帧率 <span tabIndex={0} aria-label="帧率说明" data-tooltip="默认输出视频将保持与原始片源一致的帧率，建议不超过原片的 4 倍"><LibTVMediaIcon name="help" size={12} /></span></label>
        <div className="canvas-video-upscale-panel__fps"><input id={`${id}-fps`} type="range" min={1} max={120} step={1} value={fps} disabled={locked} aria-label="输出帧率"
          style={{ backgroundSize: `${(fps - 1) / 119 * 100}% 2px, 100% 2px` }}
          onKeyDown={e => {
            if (e.nativeEvent.isComposing) return;
            const next = e.key === "Home" ? 1 : e.key === "End" ? 120
              : ["ArrowRight", "ArrowUp"].includes(e.key) ? fps + 1
                : ["ArrowLeft", "ArrowDown"].includes(e.key) ? fps - 1 : null;
            if (next == null) return;
            e.preventDefault(); e.stopPropagation(); change({ fps: Math.max(1, Math.min(120, next)) });
          }} onChange={e => change({ fps: e.currentTarget.valueAsNumber })} /><output htmlFor={`${id}-fps`}>{fps}</output></div>
      </div>}
      {settings.model === "volcano" && probe && fps > probe.fps * 4 ? <p className="canvas-video-upscale-panel__notice" role="status">建议不超过原视频帧率的 4 倍，可能影响输出效果</p> : null}
      {issue ? <p id={`${id}-issue`} className="canvas-video-upscale-panel__notice" role="status">{issue}</p> : null}
      {!probe && !probeError ? <span className="sr-only" role="status">正在读取视频信息…</span> : null}
      {probeError ? <div><ErrorAlert error={probeError} /><button type="button" disabled={busy} onClick={() => setProbeAttempt(n => n + 1)}>重新读取视频</button></div> : null}
      {error ? <ErrorAlert error={error} /> : null}
      <div className="canvas-video-upscale-panel__footer">
        {submitted ? <button type="button" className="canvas-video-upscale-panel__task" onClick={onOpenTask}>查看任务</button> : null}
        <span className="canvas-video-upscale-panel__cost" data-tooltip="按供应商实际用量计费" aria-label="按供应商实际用量计费"><LibTVMediaIcon name="icon-lightning-filled" size={14} /><span>—</span></span>
        <button type="button" className="canvas-video-upscale-panel__submit" aria-label={submitted ? "再次生成高清视频" : "生成高清视频"} aria-describedby={issue ? `${id}-issue` : undefined}
          data-canvas-generate="" disabled={locked || !probe || !!probeError || !!issue} onClick={() => { if (provider) { change({}, provider.provider.id); onGenerate(); } }}>
          <LibTVMediaIcon name={busy ? "icon-loading" : "up-arrow"} size={14} className={busy ? "spin-icon" : ""} />
        </button>
      </div>
    </div>
  </section>;
}
