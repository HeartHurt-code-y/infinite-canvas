import { useId, useLayoutEffect, useState, type ReactNode } from "react";
import { createPortal } from "react-dom";
import { SlidersHorizontal } from "lucide-react";
import { CanvasSelect } from "../../components/CanvasSelect";
import {
  canvasVideoModeOptions,
  canvasVideoModeValue,
  compileCanvasVideoMode, canvasVideoModeRestriction, veoRequiresEightSeconds, VEO_DURATION_RESTRICTION,
  type CanvasVideoMode,
} from "../../lib/canvasVideoMode";
import {
  resolvedParameterValue,
  modelParameterCapabilities,
  isFzyVideoSchema,
  isSeedanceFlashVideoModel,
  isSeedance25VideoModel,
  isSeedance20VideoModel,
  isWan30VideoModel,
  isHappyWanVideoModel,
  isMagi2VideoModel,
  happyWanVideoParameters,
  seedanceReferenceLimits,
  type ModelParameterCapability,
  type ModelParameterValue,
} from "../../lib/modelCapabilities";
import type { ProviderCatalogEntry } from "../../lib/backend";
import { isMoyuKling45DraftPromotion, isMoyuKling45Model, isMoyuKlingV4Model } from "../../lib/klingV4";
import { resolveSeedanceTask, seedanceTaskInputs, selectSeedanceTask } from "../../lib/seedanceTasks";
import { PIXVERSE_PROFILE, PIXVERSE_ACTIONS, pixverseIntent, pixverseFieldVisible, pixverseHint, pixverseRequestRestriction } from "../../lib/pixverse";
import { pixverseActionRestriction, videoModelCapabilities } from "../../lib/canvasModelCapabilities";
import {
  DEFAULT_LONG_VIDEO,
  resolveLongVideoSettings,
} from "../../lib/longVideo";
import { setCanvasAutoLink, useCanvasAutoLink } from "../../lib/canvasAutoLink";
import { canUseVideoSearch, supportsVideoMaterialVerification, videoSearchCapability, videoVerificationLibraries, videoVerificationProvider } from "../../lib/videoAdvancedSettings";
import type { VideoNodeConfig } from "./workspaceModel";
import { LibTVMediaIcon, videoModeIcon } from "./LibTVMediaIcon";
import { VideoNodeSettingsControls } from "./VideoNodeSettingsControls";
import "./CanvasVideoEditor.css";

const PRIMARY_KEYS = new Set([
  "ratio",
  "aspect_ratio",
  "resolution",
  "quality",
  "duration",
  "duration_seconds",
  "seconds",
  "generate_audio",
  "audio",
  "generate_audio_switch",
]);

const LONG_VIDEO_DURATION: ModelParameterCapability = {
  key: "duration", label: "视频时长", type: "integer", defaultValue: 300,
  options: [], minimum: 30, maximum: 300, step: 1,
  optional: false, requiresNoMedia: false, order: 2,
};

export function longVideoPreset(
  config: VideoNodeConfig,
  catalog: readonly ProviderCatalogEntry[],
  preset: boolean,
): VideoNodeConfig | undefined {
  const models = catalog.filter(({ provider }) => provider.enabled && !provider.paused)
    .flatMap(({ provider, models }) => models
      .filter(model => model.operations.includes("video_generation") &&
        isSeedance25VideoModel(model.remoteModelId) && !/flash/i.test(model.remoteModelId))
      .map(model => ({ provider, model })));
  const current = models.find(({ provider, model }) => provider.id === config.modelSelection.providerId &&
    model.definitionId === config.modelSelection.modelDefinitionId);
  const selection = current ?? models[0];
  if (!selection) return undefined;
  const { model, provider } = selection;
  const values: Record<string, ModelParameterValue> = { ...(current ? config.parameterValues : {}) };
  delete values["draft"];
  if (preset || !current || config.parameterValues["draft"] === true) {
    const parameters = modelParameterCapabilities(model.operationSchema, "video_generation", model.remoteModelId);
    for (const parameter of parameters) {
      const option = parameter.options.find(({ value }) =>
        /^(ratio|aspect_ratio)$/.test(parameter.key) ? /^(adaptive|auto)$/i.test(String(value))
          : /^(resolution|quality)$/.test(parameter.key) && /^720p$/i.test(String(value)));
      if (option) values[parameter.key] = option.value;
    }
  }
  return {
    ...config,
    modelSelection: { providerId: provider.id, modelDefinitionId: model.definitionId },
    videoMode: "longVideo2video",
    seedanceTaskMode: "auto",
    generationCount: 1,
    parameterValues: values,
    longVideo: {
      ...DEFAULT_LONG_VIDEO,
      ...config.longVideo,
      targetSeconds: preset ? 300 : config.longVideo?.targetSeconds ?? 30,
    },
  };
}

function ratioDimensions(value: ModelParameterValue) {
  const ratio = String(value).toUpperCase();
  const [width, height] = (ratio === "UHD" ? "16:9" : ratio === "DCI" ? "17:9" : String(value))
    .split(":")
    .map(Number);
  if (!width || !height) return { width: 16, height: 12 };
  const scale = Math.min(20 / width, 18 / height);
  return { width: width * scale, height: height * scale };
}

function optionLabel(capability: ModelParameterCapability, value: ModelParameterValue): string {
  const label = capability.options.find(option => option.value === value)?.label ?? String(value);
  if (/^(ratio|aspect_ratio)$/.test(capability.key) && /^(auto|adaptive)$/i.test(String(value))) return "Auto";
  return capability.key === "resolution" ? label.toUpperCase() : label;
}

function Parameter({
  capability,
  value,
  onChange,
  editOnBlur = false,
  preserveDurationInput = false,
}: {
  readonly capability: ModelParameterCapability;
  readonly value: ModelParameterValue;
  readonly onChange: (value: ModelParameterValue) => void;
  readonly editOnBlur?: boolean;
  readonly preserveDurationInput?: boolean;
}) {
  const [numberDraft, setNumberDraft] = useState<string | null>(null);
  const isRatio = /^(ratio|aspect_ratio)$/.test(capability.key);
  const label = isRatio
    ? "比例"
    : capability.key === "resolution"
      ? "清晰度"
      : /^(generate_audio|audio|generate_audio_switch)$/.test(capability.key)
        ? "生成音频"
      : /duration|seconds/.test(capability.key)
        ? "视频时长"
        : capability.label;
  const duration = /duration|seconds/.test(capability.key);
  const numericChoices = capability.options
    .map((option) => Number(option.value))
    .filter((item) => Number.isFinite(item) && item > 0);
  const sliderMin = capability.minimum != null && capability.minimum > 0 ? capability.minimum : numericChoices.length ? Math.min(...numericChoices) : 1;
  const sliderMax = Math.max(sliderMin, capability.maximum != null && capability.maximum > 0 ? capability.maximum : numericChoices.length ? Math.max(...numericChoices) : 300);
  const automaticDuration = duration ? capability.options.find(option => Number(option.value) === -1) : undefined;
  const changeNumber = (next: number, snap = false) => {
    const clamped = Math.max(sliderMin, Math.min(sliderMax, snap && capability.type === "integer" ? Math.round(next) : next));
    const option = duration && snap && numericChoices.length
      ? capability.options.filter(item => Number(item.value) > 0).reduce((closest, item) =>
          Math.abs(Number(item.value) - clamped) < Math.abs(Number(closest.value) - clamped) ? item : closest)
      : null;
    onChange(option?.value ?? (capability.type === "string" ? String(snap ? clamped : next) : snap ? clamped : next));
  };
  if (duration && (capability.type === "integer" || capability.type === "number" || numericChoices.length > 0)) {
    return <div className="canvas-video-parameter" data-parameter-key={capability.key} data-tooltip={capability.description}>
      <div className="canvas-video-duration-heading">
        <span>{label}</span>
        <label className="canvas-video-duration-value">
          <input aria-label={label} type="number" inputMode="decimal" min={sliderMin} max={sliderMax}
            value={numberDraft ?? (value === "" || Number(value) === -1 ? "" : Number(value))}
            placeholder={automaticDuration ? "自动" : undefined}
            step={capability.step ?? (capability.type === "integer" ? 1 : "any")}
            onChange={event => {
              const next = event.target.value;
              if (editOnBlur) setNumberDraft(next);
              else if (next === "") onChange("");
              else if (Number.isFinite(Number(next))) changeNumber(Number(next));
            }}
            onBlur={event => {
              if (event.target.value !== "") changeNumber(Number(event.target.value), !preserveDurationInput);
              setNumberDraft(null);
            }}
            onKeyDown={event => { if (editOnBlur && event.key === "Enter" && !event.nativeEvent.isComposing) event.currentTarget.blur(); }} />
          <span>s</span>
        </label>
        {automaticDuration ? <button type="button" aria-pressed={Number(value) === -1} onClick={() => onChange(automaticDuration.value)}>自动</button> : null}
      </div>
      <input className="canvas-video-duration-slider" aria-label={`${label}快捷调整`} type="range"
        min={sliderMin} max={sliderMax} step={capability.step ?? 1}
        value={Math.max(sliderMin, Math.min(sliderMax, Number(value) || sliderMin))}
        onChange={event => changeNumber(Number(event.target.value), true)} />
    </div>;
  }
  const displayOptions = [...capability.options].sort((left, right) => {
    if (isRatio) {
      const order = ["auto", "adaptive", "16:9", "4:3", "1:1", "3:4", "9:16", "21:9"];
      const rank = (value: ModelParameterValue) => { const index = order.indexOf(String(value).toLowerCase()); return index < 0 ? order.length : index; };
      return rank(left.value) - rank(right.value);
    }
    if (capability.key === "resolution") {
      const rank = (value: ModelParameterValue) => /k$/i.test(String(value)) ? Number.parseFloat(String(value)) * 1024 : Number.parseFloat(String(value));
      return rank(left.value) - rank(right.value);
    }
    return 0;
  });
  return (
    <div className="canvas-video-parameter" data-parameter-key={capability.key} data-tooltip={capability.description}>
      <span>{label}</span>
      {capability.type === "boolean" ? (
        <div className="canvas-video-options" role="group" aria-label={label}>
          {[true, false].map((item) => (
            <button
              key={String(item)}
              type="button"
              aria-pressed={value === item}
              onClick={() => onChange(item)}
            >
              {item ? "开启" : "关闭"}
            </button>
          ))}
        </div>
      ) : capability.options.length > 0 && !/duration|seconds/.test(capability.key) ? (
        <div className={`canvas-video-options${isRatio ? " canvas-video-options--ratio" : ""}`} role="group" aria-label={label}>
          {displayOptions.map((option) => (
            <button
              type="button"
              key={String(option.value)}
              aria-pressed={value === option.value}
              onClick={() => onChange(option.value)}
            >
              {isRatio ? <i className="canvas-video-ratio-shape" style={ratioDimensions(option.value)} aria-hidden="true" /> : null}
              <span>{optionLabel(capability, option.value)}</span>
            </button>
          ))}
          {!capability.options.some((option) => option.value === value) && value !== "" ? (
            <button type="button" aria-pressed="true" title="保留的自定义参数">
              {String(value)}
            </button>
          ) : null}
        </div>
      ) : capability.type === "integer" || capability.type === "number" || (duration && numericChoices.length > 0) ? (
        <label className="canvas-video-number">
          {duration ? (
            <input
              aria-label={`${label}快捷调整`}
              type="range"
              min={sliderMin}
              max={Math.max(sliderMin, sliderMax)}
              step={capability.step ?? 1}
              value={Math.max(sliderMin, Math.min(sliderMax, Number(value) || sliderMin))}
              onChange={(event) => changeNumber(Number(event.target.value), true)}
            />
          ) : null}
          <input
            aria-label={label}
            type="number"
            inputMode="decimal"
            min={duration ? sliderMin : capability.minimum}
            max={duration ? sliderMax : capability.maximum}
            value={value === "" || (duration && Number(value) === -1) ? "" : Number(value)}
            placeholder={automaticDuration ? "自动" : undefined}
            step={capability.step ?? (capability.type === "integer" ? 1 : "any")}
            onChange={(event) => {
              const raw = event.target.value;
              if (raw === "") onChange("");
              else if (Number.isFinite(Number(raw))) changeNumber(Number(raw));
            }}
            onBlur={(event) => { if (duration && event.target.value !== "") changeNumber(Number(event.target.value), true); }}
          />
          {/duration|seconds/.test(capability.key) ? <span>s</span> : null}
          {automaticDuration ? <button type="button" aria-pressed={Number(value) === -1} onClick={() => onChange(automaticDuration.value)}>自动</button> : null}
        </label>
      ) : (
        <input
          aria-label={label}
          value={String(value)}
          placeholder={capability.optional ? /(?:media_id|video_id|restyle_id|speaker_id)$/.test(capability.key) ? "填写一个平台资源 ID" : "可选" : undefined}
          onChange={(event) => onChange(event.target.value)}
        />
      )}
    </div>
  );
}

function AdvancedSwitch({ label, checked, disabled, help, onChange }: {
  readonly label: string;
  readonly checked: boolean;
  readonly disabled?: boolean | undefined;
  readonly help?: string | undefined;
  readonly onChange: (checked: boolean) => void;
}) {
  const id = useId();
  return (
    <div className="canvas-video-switch">
      <span>
        <label htmlFor={id}>{label}</label>
        {help ? <span className="canvas-video-switch__help" data-tooltip={help} aria-hidden="true"><LibTVMediaIcon name="help" size={14} /></span> : null}
      </span>
      <label className="canvas-video-switch__control" data-tooltip={help}>
        <input id={id} type="checkbox" role="switch" checked={checked} disabled={disabled} onChange={event => onChange(event.target.checked)} />
        <i aria-hidden="true" />
      </label>
    </div>
  );
}

export function CanvasVideoSettings({
  config,
  onChange,
  modelLabel,
  model,
  referenceSettings,
  capabilities,
  inputs,
  active,
  advancedHostId,
  providerCatalog,
}: {
  readonly config: VideoNodeConfig;
  readonly onChange: (config: VideoNodeConfig) => void;
  readonly modelLabel: string;
  readonly model: ReactNode;
  readonly referenceSettings: ReactNode;
  readonly capabilities: readonly ModelParameterCapability[];
  readonly inputs: readonly { key: string; kind: string }[];
  readonly active: boolean;
  readonly advancedHostId?: string | undefined;
  readonly providerCatalog: readonly ProviderCatalogEntry[];
}) {
  const autoLink = useCanvasAutoLink(config.autoLink);
  const [host, setHost] = useState<HTMLElement | null>(null);
  useLayoutEffect(() => {
    setHost(advancedHostId ? document.getElementById(advancedHostId) : null);
  }, [advancedHostId]);
  const setParameter = (key: string, value: ModelParameterValue) => {
    const next: Record<string, ModelParameterValue> = {
      ...config.parameterValues,
      [key]: value,
      ...(key === "resolution" && String(value).toLowerCase() !== "480p" && config.parameterValues["draft"] === true
        ? { draft: false } : {}),
    };
    if (pixverse && value !== "") {
      if (key === "source_video_id") delete next["video_media_id"];
      if (key === "video_media_id") delete next["source_video_id"];
      if (key === "audio_media_id") { delete next["lip_sync_tts_content"]; delete next["lip_sync_tts_speaker_id"]; }
      if (key === "lip_sync_tts_content" || key === "lip_sync_tts_speaker_id") delete next["audio_media_id"];
    }
    onChange({ ...config, parameterValues: next });
  };
  const mode = config.videoMode ?? config.seedanceTaskMode ?? "auto";
  const modeInputs = [...inputs, ...(config.perTaskUrlMedia ?? [])];
  const selectedProvider = providerCatalog.find(entry => entry.provider.id === config.modelSelection.providerId);
  const selectedModel = selectedProvider?.models.find(model => model.definitionId === config.modelSelection.modelDefinitionId);
  const videoPolicy = selectedModel && selectedProvider
    ? videoModelCapabilities(selectedProvider.provider.adapterId, selectedModel.remoteModelId) : undefined;
  const happyWan = Boolean(videoPolicy && selectedModel && isHappyWanVideoModel(selectedModel.remoteModelId));
  const magi2 = Boolean(videoPolicy && selectedModel && isMagi2VideoModel(selectedModel.remoteModelId));
  const kling45 = isMoyuKling45Model(selectedModel?.remoteModelId ?? "");
  const kling45Draft = isMoyuKling45DraftPromotion(selectedModel?.remoteModelId, config.parameterValues);
  const klingV4 = isMoyuKlingV4Model(selectedModel?.remoteModelId ?? "");
  const pixverse = (selectedModel?.operationSchema["video_generation"] as Record<string, unknown> | undefined)?.["requestProfileId"] === PIXVERSE_PROFILE;
  const pixverseV6 = selectedModel?.remoteModelId.toLowerCase() === "pixverse-v6";
  const pixverseState = pixverseIntent(selectedModel?.remoteModelId ?? "", config.parameterValues, modeInputs, Object.values(config.mediaRoles ?? {}).includes("last_frame"));
  const pixverseActionValue = config.parameterValues["action"] ? pixverseState.omni ? "fusion_omni" : String(config.parameterValues["action"]) : "";
  const setPixverseAction = (value: string) => {
    const action = value === "fusion_omni" ? "fusion" : value;
    const values = { ...config.parameterValues };
    if (action) values["action"] = action; else delete values["action"];
    if (value === "fusion_omni") { values["reference_mode"] = "omni"; values["aspect_ratio"] = "auto"; }
    else { delete values["reference_mode"]; if (values["aspect_ratio"] === "auto") values["aspect_ratio"] = "16:9"; }
    const videoMode = action === "transition" ? "first_last_frame" : action === "img" ? "first_frame" : action === "text" ? "text" : "reference";
    const intent = compileCanvasVideoMode(videoMode, inputs, config.mediaRoles);
    const nextIntent = pixverseIntent(selectedModel?.remoteModelId ?? "", values, modeInputs, action === "transition");
    for (const key of Object.keys(values)) {
      if (key !== "action" && key !== "reference_mode" && !pixverseFieldVisible(key, nextIntent)) delete values[key];
    }
    onChange({ ...config, parameterValues: values, videoMode: value ? videoMode : "auto", seedanceTaskMode: value ? intent.taskMode : "auto", mediaRoles: intent.mediaRoles });
  };
  const supportsVideoTasks = !!selectedModel && !isFzyVideoSchema(selectedModel.operationSchema) && (isSeedance25VideoModel(selectedModel.remoteModelId) || isSeedance20VideoModel(selectedModel.remoteModelId));
  const taskInputs = seedanceTaskInputs(modeInputs.map((input, index) => ({ key: "key" in input ? input.key : `url-${index}`, kind: input.kind })));
  const seedanceIntent = compileCanvasVideoMode(mode as CanvasVideoMode, taskInputs, config.mediaRoles, videoPolicy);
  const seedance = resolveSeedanceTask(selectedModel?.remoteModelId ?? "", capabilities,
    { ...config, seedanceTaskMode: seedanceIntent.taskMode, mediaRoles: seedanceIntent.mediaRoles },
    taskInputs, selectedModel?.operationSchema);
  const effectiveValues = seedance.enabled ? seedance.parameterValues
    : happyWan ? happyWanVideoParameters(mode, config.parameterValues) : config.parameterValues;
  const followingRatio = seedance.mode === "first_frame" || seedance.mode === "first_last_frame" ? "跟随首帧画幅"
    : seedance.mode === "edit" || seedance.mode === "extend" ? "跟随原片画幅" : "自适应画幅";
  const modeOptions = canvasVideoModeOptions(mode, modeInputs, supportsVideoTasks, klingV4, videoPolicy);
  const flashLimits = selectedModel && isSeedanceFlashVideoModel(selectedModel.remoteModelId)
    ? seedanceReferenceLimits(selectedModel.remoteModelId) : null;
  const flashReferenceHint = flashLimits
    ? `最多 ${flashLimits.maxImages} 张参考图、${flashLimits.maxVideos} 个参考视频和 ${flashLimits.maxAudios} 段参考音频。视频与音频各自合计最多 30 秒。`
    : undefined;
  const modeRestriction = pixverse && selectedModel
    ? pixverseRequestRestriction(selectedModel.remoteModelId, config.parameterValues, modeInputs, Object.values(config.mediaRoles ?? {}).includes("last_frame"))
    : canvasVideoModeRestriction(videoPolicy, mode, modeInputs);
  const veoEightSeconds = veoRequiresEightSeconds(videoPolicy, mode, modeInputs, config.parameterValues);
  const durationRestriction = veoEightSeconds && Number(config.parameterValues["duration"] ?? 8) !== 8
    ? VEO_DURATION_RESTRICTION : undefined;
  if (supportsVideoTasks && taskInputs.length > 0) {
    const description = canvasVideoModeRestriction(videoPolicy, "auto", modeInputs);
    modeOptions.unshift({ value: "auto", label: "全参考 · 自动判断", disabled: description !== undefined, description });
  }
  const isLong = mode === "longVideo2video";
  const longModeConfig = isLong ? undefined : longVideoPreset(config, providerCatalog, false);
  const longSettings = resolveLongVideoSettings(config.longVideo, providerCatalog);
  // 调度参数保留在任务配置中；节点面板只编辑创作参数。
  const setLong = (values: Partial<typeof longSettings>) =>
    onChange({ ...config, longVideo: { ...longSettings, ...values } });
  const planners = providerCatalog
    .filter((entry) => entry.provider.enabled)
    .flatMap((entry) =>
      entry.models
        .filter((model) => model.operations.includes("text_generation"))
        .map((model) => ({
          value: JSON.stringify([entry.provider.id, model.definitionId]),
          label: `${entry.provider.displayName} · ${model.displayName}`,
          providerId: entry.provider.id,
          modelId: model.definitionId,
        })),
    );
  const parameterOrder = (key: string) => /^(ratio|aspect_ratio)$/.test(key) ? 0 : /resolution|quality/.test(key) ? 1 : /duration|seconds/.test(key) ? 2 : 3;
  const primary = capabilities.filter((capability) => PRIMARY_KEYS.has(capability.key) &&
    (!kling45 || (capability.key !== "aspect_ratio" || !modeInputs.length) && !kling45Draft) &&
    (!pixverse || pixverseFieldVisible(capability.key, pixverseState)) &&
    (!isLong || !/duration|seconds/.test(capability.key))).map(capability => {
      if (veoEightSeconds && capability.key === "duration") {
        return { ...capability, options: capability.options.filter(option => Number(option.value) === 8) };
      }
      if (pixverse && pixverseState.omni && capability.key === "aspect_ratio") {
        return { ...capability, options: [{ value: "auto", label: "自动跟随" }, ...capability.options] };
      }
      return capability;
    });
  if (isLong) primary.push(LONG_VIDEO_DURATION);
  primary.sort((left, right) => parameterOrder(left.key) - parameterOrder(right.key));
  const audioCapability = primary.find(capability => /^(generate_audio|audio|generate_audio_switch)$/.test(capability.key));
  const audioValue = audioCapability ? resolvedParameterValue(audioCapability, config.parameterValues) : null;
  const audioEnabled = audioValue === true || /^(1|true|on|enabled)$/i.test(String(audioValue));
  const parameterLabel = [
    ...primary
      .filter(
        (capability) =>
          !/^(generate_audio|audio|generate_audio_switch|multi_shot)$/.test(capability.key) &&
          (!config.retake || !seedance.lockedParameters.includes(capability.key)),
      )
      .map((capability) => {
        const value = isLong && capability === LONG_VIDEO_DURATION
          ? longSettings.targetSeconds
           : resolvedParameterValue(capability, effectiveValues);
         if (config.continuation && /^(ratio|aspect_ratio)$/.test(capability.key)) return "Auto";
         if (seedance.lockedParameters.includes(capability.key)) return capability.key === "ratio" ? followingRatio : seedance.mode === "edit" ? "原片时长" : "智能时长";
        const label = optionLabel(capability, value);
        return /duration|seconds/.test(capability.key)
          ? `${value === -1 ? "自动" : value}${value === -1 ? "" : "s"}`
          : label;
      }),
    ...(pixverse && pixverseState.durationFromVideo ? ["匹配参考时长"] : []),
    `${isLong ? 1 : config.generationCount}个`,
  ].join(" · ");
  const searchCapability = videoSearchCapability(selectedProvider?.provider, selectedModel?.remoteModelId ?? "", capabilities);
  const searchUnavailable = !canUseVideoSearch(searchCapability, mode, modeInputs.length > 0 || Boolean(config.urlMedia?.length));
  const supportsVerification = supportsVideoMaterialVerification(selectedModel?.remoteModelId ?? "", supportsVideoTasks);
  const libraries = supportsVerification ? videoVerificationLibraries(providerCatalog, selectedProvider?.provider) : [];
  const verificationProvider = videoVerificationProvider(libraries, config.modelSelection.providerId, config.verificationProviderId);
  const expansion = isWan30VideoModel(selectedModel?.remoteModelId ?? "") ? capabilities.find(item => item.key === "prompt_extend") : undefined;
  const markModels = providerCatalog.filter(entry => entry.provider.enabled && !entry.provider.paused)
    .flatMap(entry => entry.models.filter(model => model.operations.includes("text_generation")).map(model => ({
      value: JSON.stringify([entry.provider.id, model.definitionId]),
      label: `${entry.provider.displayName} · ${model.displayName}`,
    })));
  const markModel = config.markModelSelection
    ? JSON.stringify([config.markModelSelection.providerId, config.markModelSelection.modelDefinitionId]) : "";
  const parameterFields = (
    <>
      {modeRestriction ? <small className="canvas-video-duration-note" role="status">{modeRestriction}</small> : null}
      {durationRestriction ? <small className="canvas-video-duration-note" role="status">{durationRestriction}</small> : null}
      {videoPolicy?.veo ? <small className="canvas-video-duration-note">首尾帧{videoPolicy.veo === "3.1" ? "和参考图" : ""}按 Google 字段提交，由当前渠道转发。</small> : null}
      {seedance.enabled && !isLong && !config.continuation ? <small className="canvas-video-duration-note" role="note">{seedance.hint}</small> : null}
      {pixverse ? <small className="canvas-video-duration-note">{pixverseHint(pixverseState)}</small> : null}
      {pixverseState.durationFromVideo && pixverse ? <div className="canvas-video-parameter"><span>视频时长</span><span>匹配最长参考视频</span></div> : null}
      {primary.map((capability) => config.continuation && /^(ratio|aspect_ratio)$/.test(capability.key) ? (
          <div key={capability.key} className="canvas-video-parameter"><span>比例</span>
            <div className="canvas-video-options canvas-video-options--ratio"><button type="button" aria-pressed="true"><i className="canvas-video-ratio-shape" style={ratioDimensions("auto")} aria-hidden="true" /><span>Auto</span></button></div>
          </div>
        ) : seedance.lockedParameters.includes(capability.key) && !isLong ? (
          <div key={capability.key} className="canvas-video-parameter" data-tooltip={seedance.hint}>
            <span>{capability.label}</span>
            <span>{capability.key === "ratio" ? followingRatio : seedance.mode === "edit" ? "跟随原视频" : "智能时长"}</span>
          </div>
        ) : (
          <Parameter
            key={capability.key}
            capability={capability}
            editOnBlur={isLong && capability === LONG_VIDEO_DURATION}
            preserveDurationInput={happyWan}
            value={isLong && capability === LONG_VIDEO_DURATION ? longSettings.targetSeconds : resolvedParameterValue(capability, effectiveValues)}
            onChange={(value) => {
              if (isLong && capability === LONG_VIDEO_DURATION) {
                if (value !== "" && Number.isFinite(Number(value))) setLong({ targetSeconds: Math.round(Number(value)) });
              } else setParameter(capability.key, value);
            }}
          />
        ))}
      {isLong ? <small className="canvas-video-duration-note">因剧情和画面设计，实际时长可能略有差异。</small> : null}
      {isLong ? <details className="canvas-video-extra-parameters">
        <summary>镜头规划</summary>
        <div className="canvas-video-parameter">
          <span>镜头规划模型</span>
          <CanvasSelect
            ariaLabel="镜头规划模型"
            value={JSON.stringify([longSettings.plannerProviderId, longSettings.plannerModelId])}
            options={planners.length ? planners : [{ value: "", label: "请先配置文本模型" }]}
            onChange={(value) => {
              const chosen = planners.find((item) => item.value === value);
              if (chosen) setLong({ plannerProviderId: chosen.providerId, plannerModelId: chosen.modelId });
            }}
          />
        </div>
      </details> : null}
      {!isLong ? (
        <div className="canvas-video-parameter">
          <span>生成数量</span>
          <div className="canvas-video-options canvas-video-options--count" role="group" aria-label="生成数量">
            {[1, 2, 4].map((count) => (
              <button
                key={count}
                type="button"
                aria-pressed={kling45Draft ? count === 1 : config.generationCount === count}
                disabled={(!!config.retake || kling45Draft) && count !== 1}
                onClick={() => onChange({ ...config, generationCount: count })}
              >
                {count}个
              </button>
            ))}
          </div>
        </div>
      ) : null}
      {kling45 ? <>
        {capabilities.filter(capability => capability.key === "draft_id" || (capability.key === "prompt_mode" && !kling45Draft)).map(capability => (
          <Parameter key={capability.key} capability={capability} value={resolvedParameterValue(capability, config.parameterValues)} onChange={value => setParameter(capability.key, value)} />
        ))}
        <small className="canvas-video-duration-note">precision 需白名单。转 1080P 正片时只填 480P 样片产物 ID，清空提示词并移除素材，每次单独计费。</small>
      </> : null}
      {klingV4 ? <>
        {capabilities.filter(capability => capability.key === "element_ids" || capability.key === "voice_ids").map(capability => (
          <Parameter key={capability.key} capability={capability}
            value={resolvedParameterValue(capability, config.parameterValues)}
            onChange={value => setParameter(capability.key, value)} />
        ))}
        <small className="canvas-video-duration-note">主体和音色使用可灵已创建的 ID；所有图片、视频、主体和音色合计最多 15 项。</small>
        <small className="canvas-video-duration-note">镜头安排请写在提示词中；当前模型不支持关闭多镜头。</small>
      </> : null}
      {pixverse ? <>
        {capabilities.filter(capability => capability.key === "generate_multi_clip_switch" && pixverseState.multiClip).map(capability => <Parameter key={capability.key} capability={capability} value={resolvedParameterValue(capability, config.parameterValues)} onChange={value => setParameter(capability.key, value)} />)}
        <details className="canvas-video-extra-parameters"><summary>更多参数</summary>
          {capabilities.filter(capability => !PRIMARY_KEYS.has(capability.key) && capability.key !== "generate_multi_clip_switch" && pixverseFieldVisible(capability.key, pixverseState)).map(capability => <Parameter key={capability.key} capability={capability} value={resolvedParameterValue(capability, config.parameterValues)} onChange={value => setParameter(capability.key, value)} />)}
          {pixverseState.videoInput && pixverseState.videos === 0 ? <small className="canvas-video-duration-note">视频任务 ID 与上传资源 ID 二选一；连接本地视频时无需填写。</small> : null}
        </details>
      </> : null}
      {(seedance.enabled || happyWan || magi2) && capabilities.some(capability => !PRIMARY_KEYS.has(capability.key) && !["omni_reference_task_type", "draft", "web_search"].includes(capability.key)) ?
        <details className="canvas-video-extra-parameters"><summary>更多参数</summary>
          {capabilities.filter(capability => !PRIMARY_KEYS.has(capability.key) && !["omni_reference_task_type", "draft", "web_search"].includes(capability.key)).map(capability => (
            <Parameter key={capability.key} capability={capability} value={resolvedParameterValue(capability, effectiveValues)} onChange={value => setParameter(capability.key, value)} />
          ))}
        </details> : null}
      {referenceSettings}
      {happyWan && mode === "edit" ? <small className="canvas-video-duration-note">请在提示词中描述要编辑的内容，画幅选自适应，时长选自动。</small> : null}
      {happyWan && mode === "extend" ? <small className="canvas-video-duration-note">请在提示词中写明延长方向，画幅选自适应，时长填写要增加的秒数。</small> : null}
      {supportsVerification && config.autoVerifyMaterials !== false && libraries.length > 1 ? (
        <div className="canvas-video-parameter">
          <span>校验素材库</span>
          <CanvasSelect ariaLabel="校验素材库" value={verificationProvider?.id ?? ""}
            options={libraries.map(provider => ({ value: provider.id, label: provider.displayName }))}
            onChange={verificationProviderId => onChange({ ...config, verificationProviderId })} />
        </div>
      ) : null}
      {supportsVideoTasks && !config.retake && (!supportsVerification || config.autoVerifyMaterials === false) ? (
        <AdvancedSwitch label="云素材使用原文件" checked={config.useOriginalCloudMedia === true}
          help="普通云素材使用原文件地址或本机导入原件。已授权真人等素材请保留云端审核身份。"
          onChange={useOriginalCloudMedia => onChange({ ...config, useOriginalCloudMedia })} />
      ) : null}
      {!config.continuation && !config.retake && !config.subjectEdit ? (
        <div className="canvas-video-parameter canvas-image-mark-model">
          <span>元素识别模型</span>
          <CanvasSelect ariaLabel="元素识别模型" value={markModel}
            options={[
              { value: "", label: "工作区默认文本模型" },
              ...(markModel && !markModels.some(model => model.value === markModel)
                ? [{ value: markModel, label: "原识别模型（不可用）", disabled: true }] : []),
              ...markModels,
            ]}
            onChange={value => {
              if (!value) {
                const next = { ...config };
                delete next.markModelSelection;
                onChange(next);
                return;
              }
              const [providerId, modelDefinitionId] = JSON.parse(value) as [string, string];
              onChange({ ...config, markModelSelection: { providerId, modelDefinitionId } });
            }}
          />
        </div>
      ) : null}
    </>
  );
  const switches = (
    <section className="canvas-video-advanced canvas-video-advanced--generation" aria-label="高级设置"
      hidden={!active || !config.advancedOpen}>
      <strong>高级设置</strong>
      {searchCapability ? <AdvancedSwitch label="联网搜索"
        checked={!searchUnavailable && (config.parameterValues["web_search"] ?? true) === true}
        disabled={searchUnavailable}
        help={searchUnavailable ? "联网搜索仅在纯文本生成视频时可用。" : undefined}
        onChange={enabled => setParameter("web_search", enabled)} /> : null}
      {supportsVerification ? <AdvancedSwitch label="自动校验素材"
        checked={config.autoVerifyMaterials !== false}
        help="开启后自动校验素材合规性。普通素材可以关闭以节省等待时间。"
        onChange={autoVerifyMaterials => onChange({ ...config, autoVerifyMaterials })} /> : null}
      {expansion ? <AdvancedSwitch label="智能扩写"
        checked={resolvedParameterValue(expansion, config.parameterValues) === true}
        onChange={enabled => setParameter(expansion.key, enabled)} /> : null}
      <AdvancedSwitch label="智能引用 AutoLink" checked={autoLink}
        help={selectedModel && isSeedance25VideoModel(selectedModel.remoteModelId)
          ? "匹配素材名称，并用工作区文本模型识别内容特征。点击建议或按 Tab 确认，Shift+Tab 确认全部。"
          : "自动匹配参考素材。点击建议或按 Tab 确认，Shift+Tab 确认全部。"}
        onChange={setCanvasAutoLink} />
    </section>
  );
  return (
    <>
      <VideoNodeSettingsControls
        active={active}
        modelLabel={config.retake ? "2.5" : modelLabel}
        modelProviderId={config.modelSelection.providerId}
        parameterLabel={parameterLabel || "视频参数"}
        parameterAccessory={audioCapability ? <span role="img" aria-label={audioEnabled ? "生成声音已开启" : "生成声音已关闭"}><LibTVMediaIcon name={audioEnabled ? "icon-volume-filled" : "icon-volume-off"} size={14} /></span> : null}
        model={model}
        parameters={parameterFields}
        modeControl={config.retake ? null : config.continuation ? <CanvasSelect className="canvas-video-mode" ariaLabel="视频生成模式"
          value="reference" options={[{ value: "reference", label: "全能参考", icon: <LibTVMediaIcon name="mode-mixed2video" size={16} /> }]}
          chevronIcon={<LibTVMediaIcon name="icon-chevron-down-small" size={12} />} selectedIcon={<LibTVMediaIcon name="check" size={12} />} onChange={() => {}} /> : pixverse && !isLong ?
          <CanvasSelect className="canvas-video-mode" ariaLabel="PixVerse 能力模式" value={pixverseActionValue}
            options={[
              { value: "", label: `自动 · ${PIXVERSE_ACTIONS.find(([value]) => value === pixverseState.action)?.[1] ?? pixverseState.action}${pixverseState.omni ? "（Omni）" : ""}` },
              ...PIXVERSE_ACTIONS.map(([value, label]) => {
                const description = pixverseActionRestriction(selectedModel?.remoteModelId ?? "", value);
                return { value, label, disabled: description !== undefined, description };
              }),
              ...(pixverseV6 ? [{ value: "fusion_omni", label: "全能参考（V6 Omni）" }] : []),
              ...(longModeConfig ? [{ value: "longVideo2video", label: "超长视频", icon: <LibTVMediaIcon name="mode-long-video2video" size={16} /> }] : []),
            ]}
            onChange={value => {
              if (value === "longVideo2video") {
                if (longModeConfig) onChange(longModeConfig);
              } else setPixverseAction(value);
            }} /> :
          <CanvasSelect
            className="canvas-video-mode"
            ariaLabel="视频生成模式"
            value={supportsVideoTasks && mode === "auto" && taskInputs.length > 0 ? "auto" : canvasVideoModeValue(mode, modeInputs, videoPolicy)}
            options={modeOptions.filter(option => option.value !== "longVideo2video" || isLong || longModeConfig)
              .map(option => ({
                ...option,
                description: option.description ?? (option.value === "reference" || option.value === "auto" ? flashReferenceHint : undefined),
                icon: <LibTVMediaIcon name={videoModeIcon(option.value)} size={16} />,
              }))}
            preferAbove
            menuTitle="视频生成模式"
            menuClassName="canvas-video-mode-menu"
            menuWidth={220}
            chevronIcon={<LibTVMediaIcon name="icon-chevron-down-small" size={12} />}
            selectedIcon={<LibTVMediaIcon name="check" size={12} />}
            onChange={(value) => {
              const videoMode = value as CanvasVideoMode;
              if (videoMode === "longVideo2video") {
                if (longModeConfig) onChange(longModeConfig);
                return;
              }
              const intent = compileCanvasVideoMode(videoMode, inputs, config.mediaRoles, videoPolicy);
              if (klingV4 && videoMode === "edit") {
                const source = inputs.find(input => input.kind === "video" && config.mediaRoles?.[input.key] === "base_video")
                  ?? inputs.find(input => input.kind === "video");
                if (source) intent.mediaRoles[source.key] = "base_video";
              }
              onChange({
                ...(supportsVideoTasks && selectedModel ? selectSeedanceTask(selectedModel.remoteModelId, capabilities,
                  config, taskInputs, intent.taskMode, selectedModel.operationSchema) : config),
                videoMode,
                seedanceTaskMode: intent.taskMode,
                mediaRoles: intent.mediaRoles,
              });
            }}
          />
        }
      />
      <div id={advancedHostId?.replace("video-advanced-", "video-tools-")} className="canvas-video-prompt-actions" />
      <button
        type="button"
        className="canvas-video-advanced-trigger"
        aria-label="高级设置"
        aria-expanded={config.advancedOpen === true}
        data-tooltip="高级设置"
        aria-controls={advancedHostId}
        onClick={() => onChange({ ...config, advancedOpen: !config.advancedOpen })}
      >
        <SlidersHorizontal size={16} aria-hidden="true" />
      </button>
      {host ? createPortal(switches, host) : switches}
    </>
  );
}
