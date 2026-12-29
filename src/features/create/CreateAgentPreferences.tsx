import { useCallback, useEffect, useId, useMemo, useRef, useState, type KeyboardEvent } from "react";
import { createPortal } from "react-dom";
import { Icon } from "../../components/Icon";
import { useEscapeHandler } from "../../components/escapeArbiter";
import type { ModelParameterValue } from "../../lib/modelCapabilities";
import { CreateAgentMediaFields } from "./CreateAgentMediaFields";
import { JimengIcon } from "./JimengIcon";
import { agentMediaModels, agentMediaOperation, agentMediaParameterProfile, agentModelKey, agentVideoDurationParameter } from "./createAgentMedia";
import { AGENT_POPUP_WIDTH_TOKENS, readCreateSizeTokenPx, type AgentMediaPreferences, type AgentMediaType, type AgentPreferences } from "./createAgentModel";
import { groupModelsByPlatform } from "./createModelPlatform";
import { videoDurationValue } from "./createModel";
import { useCreateFloatingLayerAnchor, useDismissOnOutside } from "./useFloatingLayerAnchor";
import type { CreateModelOption } from "./useCreateSession";

const types = ["video", "image"] as const;
const labels = { video: "视频", image: "图片" } as const;
const smart = "auto";
const automatic = { aspectRatio: smart, resolution: smart };
const resolutionOrder = new Intl.Collator(undefined, { numeric: true });
const compareResolutions = (a: string, b: string) => Number(a.includes("K")) - Number(b.includes("K")) || resolutionOrder.compare(a, b);

function useAgentPanel(width: number, height: number, inline: boolean, align: "start" | "end" = "start") {
  const anchorRef = useRef<HTMLButtonElement>(null);
  const [open, setOpen] = useState(false);
  const close = useCallback((refocus = false) => {
    setOpen(false);
    if (refocus) anchorRef.current?.focus();
  }, []);
  const { ref, layerId } = useCreateFloatingLayerAnchor<HTMLDivElement>({
    open, anchorRef, minWidth: width, maxWidth: width, maxHeight: height, preferAbove: !inline,
    align, leftOffset: align === "end" ? 0 : -16, fitContent: true,
  });
  useDismissOnOutside(open, ref, anchorRef, close, layerId);
  useEscapeHandler({ canHandle: () => open, handle: () => close(true) }, open);
  return { anchorRef, ref, open, toggle: () => setOpen(value => !value), close };
}

function RatioShape({ ratio }: { readonly ratio: string }) {
  if (ratio === smart) return <Icon name="bounding-box" size="sm" aria-hidden="true" />;
  const [width = 1, height = 1] = ratio.split(":").map(Number);
  const long = Math.max(width, height);
  if (!Number.isFinite(long) || width <= 0 || height <= 0) return null;
  return <span className="create-agent-ratio-shape" aria-hidden="true"
    style={{ width: Math.max(6, 16 * width / long), height: Math.max(6, 16 * height / long) }} />;
}

export function CreateAgentPreferences({ preferences, models, loading, hasImageReference, inline, onChange, onConfigure }: {
  readonly preferences: AgentPreferences;
  readonly models: readonly CreateModelOption[];
  readonly loading: boolean;
  readonly hasImageReference: boolean;
  readonly inline: boolean;
  readonly onChange: (type: AgentMediaType, update: (previous: AgentMediaPreferences) => AgentMediaPreferences) => void;
  readonly onConfigure: () => void;
}) {
  const [type, setType] = useState<AgentMediaType>("video");
  const [providerId, setProviderId] = useState<string | null>(null);
  const [width, height] = useMemo(() => [
    readCreateSizeTokenPx(AGENT_POPUP_WIDTH_TOKENS.preferences, 672),
    readCreateSizeTokenPx("--size-create-agentic-settings-height", 400),
  ] as const, []);
  const panel = useAgentPanel(width, height, inline);
  const activeTab = useRef<HTMLButtonElement>(null);
  const modelList = useRef<HTMLDivElement>(null);
  const dialogId = useId();
  const tabsId = `${dialogId}-media`;
  const { open } = panel;
  useEffect(() => { if (open) activeTab.current?.focus({ preventScroll: true }); }, [open]);

  const operation = agentMediaOperation(type, hasImageReference);
  const settings = preferences[type];
  const choices = useMemo(() => open ? agentMediaModels(models, operation, null) : [], [models, open, operation]);
  const providers = useMemo(() => groupModelsByPlatform(choices), [choices]);
  const profiles = useMemo(() => new Map(choices.map(model => [model, agentMediaParameterProfile(model, operation)])), [choices, operation]);
  const chosenModel = open && settings.modelKey ? agentMediaModels(models, operation, settings.modelKey)[0] : undefined;
  const profile = chosenModel ? profiles.get(chosenModel) : undefined;
  const requestedProvider = providerId ?? chosenModel?.providerConnectionId ?? "";
  const activeProvider = providers.some(provider => provider.id === requestedProvider) ? requestedProvider : "";
  const visibleProviders = activeProvider ? providers.filter(provider => provider.id === activeProvider) : providers;
  const activeProfiles = profile ? [profile] : settings.modelKey === null ? [...profiles.values()] : [];
  const ratios = [...new Set(activeProfiles.flatMap(candidate => candidate.ratios))];
  const resolutions = [...new Set(activeProfiles.flatMap(candidate => candidate.resolutions))].sort(compareResolutions);
  const staleModel = !loading && settings.modelKey !== null && !chosenModel;
  const invalidPresets = !loading && activeProfiles.length > 0 && !activeProfiles.some(candidate => candidate.presetParameters(settings));
  const parameterValues = { ...settings.parameters[operation], ...profile?.presetParameters(settings) };

  useEffect(() => {
    const list = modelList.current;
    const selected = list?.querySelector("button[aria-pressed='true']");
    if (!list || !selected) return;
    const viewport = list.getBoundingClientRect();
    const row = selected.getBoundingClientRect();
    if (row.bottom > viewport.bottom) list.scrollTop += Math.ceil(row.bottom - viewport.bottom);
    else if (row.top < viewport.top) list.scrollTop += Math.floor(row.top - viewport.top);
  }, [activeProvider, chosenModel, open, type]);

  function selectModel(model: CreateModelOption | null) {
    const key = model ? agentModelKey(model) : null;
    setProviderId(model ? activeProvider : "");
    const nextProfile = model ? profiles.get(model) : undefined;
    const matchingProfiles = model ? [nextProfile] : [...profiles.values()];
    onChange(type, previous => {
      if (previous.modelKey === key) return previous;
      const supports = (pick: typeof automatic) => matchingProfiles.some(candidate => candidate?.presetParameters(pick) != null);
      const ratioOnly = { aspectRatio: previous.aspectRatio, resolution: smart };
      const resolutionOnly = { aspectRatio: smart, resolution: previous.resolution };
      const presets = supports(previous) ? { aspectRatio: previous.aspectRatio, resolution: previous.resolution }
        : supports(ratioOnly) && previous.aspectRatio !== smart ? ratioOnly
        : supports(resolutionOnly) ? resolutionOnly : automatic;
      const seconds = type === "video" ? videoDurationValue(previous.parameters[operation]) : undefined;
      const duration = nextProfile && seconds !== undefined ? agentVideoDurationParameter(nextProfile.capabilities, seconds) : null;
      const parameters = duration ? { [operation]: { [duration.key]: duration.value } } : {};
      return { ...presets, modelKey: key, parameters };
    });
  }

  function changePreset(key: "aspectRatio" | "resolution", value: string) {
    onChange(type, previous => {
      if (previous.modelKey !== settings.modelKey) return previous;
      const next = { ...previous, [key]: value };
      if (!activeProfiles.some(candidate => candidate.presetParameters(next))) {
        next[key === "aspectRatio" ? "resolution" : "aspectRatio"] = smart;
      }
      const overrides = { ...previous.parameters[operation] };
      const encoded = profile?.presetParameters(next);
      if (encoded) for (const field of Object.keys(encoded)) delete overrides[field];
      return { ...next, parameters: { ...previous.parameters, [operation]: overrides } };
    });
  }

  function changeParameter(key: string, value: ModelParameterValue | undefined) {
    onChange(type, previous => {
      if (previous.modelKey !== settings.modelKey || !profile) return previous;
      const overrides = { ...previous.parameters[operation] };
      if (value === undefined) delete overrides[key];
      else overrides[key] = value;
      const aspectRatio = profile.presetParameters({ ...previous, resolution: smart })?.[key] !== undefined
        ? smart : previous.aspectRatio;
      const resolution = profile.presetParameters({ ...previous, aspectRatio: smart })?.[key] !== undefined
        ? smart : previous.resolution;
      return { ...previous, aspectRatio, resolution, parameters: { ...previous.parameters, [operation]: overrides } };
    });
  }

  function changeTab(media: AgentMediaType) {
    if (type === media) return;
    setProviderId(null);
    setType(media);
  }

  function navigateTabs(event: KeyboardEvent<HTMLDivElement>) {
    if (event.nativeEvent.isComposing || event.nativeEvent.keyCode === 229) return;
    const next = event.key === "Home" ? "video" : event.key === "End" ? "image"
      : event.key === "ArrowLeft" || event.key === "ArrowRight" ? (type === "video" ? "image" : "video") : null;
    if (!next) return;
    event.preventDefault();
    changeTab(next);
    document.getElementById(`${tabsId}-${next}`)?.focus();
  }

  const shownRatios = [...new Set([smart, ...ratios, settings.aspectRatio])];
  const currentResolution = settings.resolution === smart ? smart : settings.resolution.toUpperCase();
  const shownResolutions = [...new Set([smart, ...resolutions, currentResolution])];

  return <>
    <button ref={panel.anchorRef} type="button" className="create-agent-preferences-trigger"
      aria-haspopup="dialog" aria-expanded={open} aria-controls={open ? dialogId : undefined} onClick={() => {
        if (!open) setProviderId(null);
        panel.toggle();
      }}>
      <JimengIcon name="auto" className="create-agent-preferences-trigger__icon" />创作设置
    </button>
    {open && createPortal(<div id={dialogId} ref={panel.ref} role="dialog" aria-label="创作设置" className="create-agent-preferences">
      <div className="create-agent-settings-header">
        <div className="create-agent-settings-tabs" role="tablist" aria-label="生成类型" onKeyDown={navigateTabs}>
          {types.map(media => <button key={media} id={`${tabsId}-${media}`} ref={type === media ? activeTab : undefined}
            type="button" role="tab" aria-selected={type === media} aria-controls={tabsId} tabIndex={type === media ? 0 : -1}
            onClick={() => changeTab(media)}>
            <Icon name={media === "video" ? "video-camera" : "image"} size="sm" aria-hidden="true" />{labels[media]}
          </button>)}
        </div>
      </div>
      <div className="create-agent-settings-columns" role="tabpanel" id={tabsId} aria-labelledby={`${tabsId}-${type}`} aria-busy={loading}>
        <section className="create-agent-settings-routes" aria-label={`${labels[type]}生成供应商与模型`}>
          {choices.length > 0 && <label className="create-agent-settings-field create-agent-settings-provider">
            <span>供应商</span>
            <select value={activeProvider} onChange={event => setProviderId(event.target.value)}>
              <option value="">全部供应商</option>
              {providers.map(provider => <option key={provider.id} value={provider.id}>{provider.name}</option>)}
            </select>
          </label>}
          {loading && choices.length === 0 && <p role="status">正在加载生成模型…</p>}
          {!loading && choices.length === 0 && <div className="create-agent-settings-empty">
            <p role="status">暂无可用的{labels[type]}生成模型</p>
            <button type="button" onClick={() => { panel.close(); onConfigure(); }}>配置供应商与模型</button>
          </div>}
          {(choices.length > 0 || staleModel) && <button type="button" className="create-agent-settings-model"
            aria-pressed={settings.modelKey === null} onClick={() => selectModel(null)}>
            <Icon name="sparkle" size="sm" aria-hidden="true" /><span>智能选择模型</span>
            {settings.modelKey === null && <Icon name="check" size="sm" aria-hidden="true" />}
          </button>}
          <div ref={modelList} className="create-agent-settings-models" key={`${type}:${activeProvider}`}>
            {visibleProviders.map(provider => <div key={provider.id} role="group" aria-label={provider.name}>
              {!activeProvider && <h3>{provider.name}</h3>}
              {provider.models.map(model => <button key={agentModelKey(model)} data-model-key={agentModelKey(model)}
                className="create-agent-settings-model" type="button" aria-pressed={chosenModel === model}
                title={`${model.displayName} · ${model.providerName} · ${model.remoteModelId}`}
                onClick={() => { if (chosenModel !== model) selectModel(model); }}>
                <Icon name={type === "video" ? "video-camera" : "image"} size="sm" aria-hidden="true" />
                <span>{model.displayName}</span>{chosenModel === model && <Icon name="check" size="sm" aria-hidden="true" />}
              </button>)}
            </div>)}
          </div>
        </section>
        <div className="create-agent-settings-fields">
          {chosenModel && <div className="create-agent-settings-current">
            <strong title={chosenModel.displayName}>{chosenModel.displayName}</strong>
            <small title={chosenModel.providerName}>{chosenModel.providerName}</small>
          </div>}
          {staleModel && <p role="status">所选模型对当前输入不可用。可选择其他模型，或切回智能选择。</p>}
          {invalidPresets && <p role="status">当前画幅和清晰度组合不可用，请重新选择。</p>}
          {shownRatios.length > 1 && <section>
            <h3>比例</h3>
            <div className="create-agent-ratios" role="group" aria-label={`${labels[type]}比例`}>
              {shownRatios.map(ratio => <button key={ratio} type="button" className="create-agent-ratio"
                aria-pressed={settings.aspectRatio === ratio} disabled={ratio !== smart && !ratios.includes(ratio)}
                onClick={() => changePreset("aspectRatio", ratio)}>
                <RatioShape ratio={ratio} /><span>{ratio === smart ? "智能" : ratio}</span>
              </button>)}
            </div>
          </section>}
          {shownResolutions.length > 1 && <section>
            <h3>清晰度</h3>
            <div className="create-agent-resolutions" role="group" aria-label={`${labels[type]}清晰度`}>
              {shownResolutions.map(resolution => <button key={resolution} type="button" aria-pressed={currentResolution === resolution}
                disabled={resolution !== smart && !resolutions.includes(resolution)}
                onClick={() => changePreset("resolution", resolution)}>{resolution === smart ? "智能" : resolution}</button>)}
            </div>
          </section>}
          {profile && chosenModel && <CreateAgentMediaFields key={`${agentModelKey(chosenModel)}:${operation}`}
            fields={profile.extraFields} values={parameterValues} onChange={changeParameter} />}
          {!loading && !staleModel && shownRatios.length === 1 && shownResolutions.length === 1 && !profile?.extraFields.length &&
            <p>{chosenModel ? "当前模型没有可调参数。" : "选择可用模型后即可设置生成参数。"}</p>}
        </div>
      </div>
    </div>, document.body)}
  </>;
}

const plannerOrder = new Intl.Collator("zh-CN", { numeric: true, sensitivity: "base" });

export function CreateAgentPlanner({ models, loading, selected, deep, inline, onSelect, onDeepChange, onConfigure }: {
  readonly models: readonly CreateModelOption[];
  readonly loading: boolean;
  readonly selected: CreateModelOption | undefined;
  readonly deep: boolean;
  readonly inline: boolean;
  readonly onSelect: (model: CreateModelOption) => void;
  readonly onDeepChange: (value: boolean) => void;
  readonly onConfigure: () => void;
}) {
  const panel = useAgentPanel(320, 384, inline, "end");
  const searchRef = useRef<HTMLInputElement>(null);
  const optionsRef = useRef<HTMLDivElement>(null);
  const [query, setQuery] = useState("");
  const [focusedKey, setFocusedKey] = useState<string>();
  const dialogId = useId();
  const optionsId = useId();
  const deepHintId = useId();
  const selectedKey = selected && agentModelKey(selected);
  const options = useMemo(() => {
    if (!panel.open) return [];
    const terms = query.trim().toLowerCase().split(/\s+/);
    return models.filter(model => {
      const haystack = `${model.displayName} ${model.providerName} ${model.remoteModelId}`.toLowerCase();
      return terms.every(term => haystack.includes(term));
    }).sort((a, b) => Number(b === selected) - Number(a === selected)
      || plannerOrder.compare(a.displayName, b.displayName) || plannerOrder.compare(a.providerName, b.providerName))
      .map(model => ({ model, key: agentModelKey(model) }));
  }, [models, panel.open, query, selected]);
  const tabStop = options.some(option => option.key === focusedKey) ? focusedKey : options[0]?.key;

  const { open, ref } = panel;
  useEffect(() => {
    if (open) (searchRef.current ?? ref.current)?.focus({ preventScroll: true });
  }, [open, ref]);

  function navigateOptions(event: KeyboardEvent<HTMLDivElement>) {
    const { key, target, nativeEvent } = event;
    if (nativeEvent.isComposing || nativeEvent.keyCode === 229 || (key !== "ArrowDown" && key !== "ArrowUp")) return;
    const buttons = Array.from(optionsRef.current?.querySelectorAll<HTMLButtonElement>("[data-model-key]") ?? []);
    const index = buttons.findIndex(button => button === target);
    if (index === -1 && target !== searchRef.current) return;
    const next = key === "ArrowDown" ? buttons[index + 1] : index === -1 ? buttons.at(-1) : buttons[index - 1];
    if (next || index >= 0) {
      event.preventDefault();
      (next ?? searchRef.current)?.focus();
    }
  }

  const currentLabel = loading ? "加载模型…" : selected?.displayName ?? "选择推理模型";
  const routeLabel = selected ? `${selected.displayName} · ${selected.providerName}` : undefined;
  return <>
    <button ref={panel.anchorRef} className="create-select create-agent-planner-trigger" type="button"
      aria-label={routeLabel ? `推理模型 · ${routeLabel}` : currentLabel}
      aria-haspopup="dialog" aria-expanded={open} aria-controls={open ? dialogId : undefined}
      data-tooltip={routeLabel} onClick={() => {
        if (!open) { setQuery(""); setFocusedKey(undefined); }
        panel.toggle();
      }}>
      <span className="create-select__label">{currentLabel}</span>
      <JimengIcon name="selectArrow" className="create-select__icon" />
    </button>
    {open && createPortal(<div className="create-agent-planner" id={dialogId} ref={ref} tabIndex={-1}
      role="dialog" aria-label="推理模型" onKeyDown={navigateOptions}>
      {models.length > 0 && <div className="create-agent-planner__search">
        <JimengIcon name="search" />
        <input ref={searchRef} type="search" aria-label="搜索模型或供应商" aria-controls={optionsId}
          placeholder="搜索模型或供应商" value={query} onChange={event => setQuery(event.target.value)} />
      </div>}
      <div className="create-agent-planner__options" id={optionsId} ref={optionsRef} role="group" aria-label="可用推理模型">
        {options.map(({ model, key }) => (
          <button className="create-agent-planner__option" key={key} data-model-key={key} type="button"
            tabIndex={tabStop === key ? 0 : -1} aria-pressed={selectedKey === key}
            onFocus={() => setFocusedKey(key)} onClick={() => { onSelect(model); panel.close(true); }}>
            <span className="create-agent-planner__route">
              <span>{model.displayName}</span>
              <small>{model.providerName}</small>
            </span>
            {selectedKey === key && <Icon name="check" size="sm" aria-hidden="true" />}
          </button>
        ))}
        {options.length === 0 && <div className="create-agent-planner__empty">
          <p role="status">{loading ? "正在加载推理模型…" : models.length > 0 ? "没有匹配的推理模型" : "暂无可用的推理模型"}</p>
          {!loading && models.length === 0 && <button className="create-agent-planner__option" type="button"
            onClick={() => { panel.close(); onConfigure(); }}>配置供应商与模型</button>}
        </div>}
      </div>
      <button className="create-agent-planner__deep" type="button" role="switch" aria-label="深度创作"
        aria-checked={deep} aria-describedby={deepHintId} onClick={() => onDeepChange(!deep)}>
        <span>深度创作<small id={deepHintId}>多方案优化，自动复查关键环节</small></span>
        <span className={`create-agent-switch${deep ? " is-on" : ""}`} aria-hidden="true">
          <span className="create-agent-switch__dot" />
        </span>
      </button>
    </div>, document.body)}
  </>;
}
