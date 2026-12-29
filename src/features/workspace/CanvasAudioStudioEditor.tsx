import { AudioLines, ChevronDown, Disc3, Globe2, Music2, ScanLine, Settings2, Sparkles, UserRound, Waves } from "lucide-react";
import { useCallback, useContext, useId, useLayoutEffect, useMemo, useRef, useState, useSyncExternalStore, type ReactNode } from "react";
import { createPortal } from "react-dom";
import { useQuery } from "@tanstack/react-query";
import { CanvasSelect, type CanvasSelectOption } from "../../components/CanvasSelect";
import { ErrorAlert } from "../../components/ErrorAlert";
import { placeFloatingLayer } from "../../components/floatingLayer";
import { DOUBAO_TTS_REQUEST_PROFILE, GATEWAY_TTS_REQUEST_PROFILE, speechRequestProfile } from "../../lib/providerAdapters";
import type { PromptContentEditorSession } from "../../lib/promptContent";
import { CanvasAudioLibrary, listAudioProviderVoices, savedAudioVoices, SEED_AUDIO_VOICE_STYLES } from "./CanvasAudioLibrary";
import type { CanvasAudioNodeProps } from "./CanvasAudioNode";
import { CanvasNodeEditorShell } from "./CanvasNodeEditor";
import { CanvasModelManagementContext } from "./canvasModelManagement";
import { CanvasReferenceTools } from "./CanvasReferenceTools";
import { LibTVMediaIcon } from "./LibTVMediaIcon";
import {
  AUDIO_EXPRESSIONS, AUDIO_MUSIC_STYLES, AUDIO_SFX_PRESETS, AUDIO_STUDIO_LANGUAGES, AUDIO_TOOLS,
  audioModelKey, audioModeSlot, audioStudioModels, audioStudioPlaceholder, audioStudioSelection,
  ATLAS_SEED_AUDIO_PROFILE, ELEVEN_MUSIC_PROFILE, ELEVEN_SPEECH_PROFILE, MOYU_SEED_SFX_PROFILE, MUREKA_SONG_PROFILE,
  type AudioExpression, type AudioMusicInput, type AudioStudioDraft, type AudioTool,
} from "./audioStudio";
import { PromptMentionInput } from "./PromptNodeViews";
import { CanvasPromptPresets } from "./CanvasPromptPresets";
import { generationTaskNeedsAttention, MediaNodeTaskStatus, nodeStatusTasks } from "./VideoGenerationNode";
import {
  AUDIO_NODE_FORMAT_DISABLED, AUDIO_NODE_FORMATS, AUDIO_NODE_PITCH_RANGE,
  AUDIO_NODE_SAMPLE_RATES, AUDIO_NODE_SPEED_RANGE, AUDIO_NODE_VOLUME_RANGE,
  type AudioNodeConfig, type AudioNodeFormat, type AudioNodeLanguage, type AudioNodeSampleRate,
} from "./workspaceModel";
import "./CanvasAudioStudio.css";

const MODE_ICONS = { speech: UserRound, music: Music2, soundEffect: Waves, voiceDesign: AudioLines };
const ATLAS_SEED_REFERENCE_KINDS = ["audio", "image"] as const;
const MUSIC_INPUTS = [{ value: "instrumental", label: "纯乐器" }, { value: "lyrics", label: "歌词创作" }] as const;
const MUSIC_STYLES = AUDIO_MUSIC_STYLES.map(([name, description]) => ({ id: name, name, description }));
const MUSIC_VOICES = [
  { id: "female vocals", name: "女声", description: "女声主唱" },
  { id: "male vocals", name: "男声", description: "男声主唱" },
  { id: "choir", name: "合唱", description: "多声部合唱" },
] as const;

function ChipIcon({ children }: { readonly children: ReactNode }) {
  return <span className="canvas-audio-studio__chip-icon" aria-hidden="true">{children}</span>;
}

function ChipButton({ title, value, icon, disabled, hint, onClick }: {
  readonly title: string;
  readonly value: string;
  readonly icon: ReactNode;
  readonly disabled?: boolean;
  readonly hint?: string;
  readonly onClick: () => void;
}) {
  return <button type="button" className="canvas-audio-studio__chip" aria-haspopup="dialog"
    aria-label={`${title} ${value}`} data-tooltip={hint} disabled={disabled} onClick={onClick}>
    <ChipIcon>{icon}</ChipIcon>
    <span className="canvas-audio-studio__chip-copy"><small>{title}</small><span>{value}</span></span>
  </button>;
}

function ChipSelect({ title, value, icon, options, onChange }: {
  readonly title: string;
  readonly value: string;
  readonly icon: ReactNode;
  readonly options: readonly CanvasSelectOption[];
  readonly onChange: (value: string) => void;
}) {
  const selected = options.find(option => option.value === value);
  return <CanvasSelect ariaLabel={`${title} ${selected?.label ?? ""}`} value={value} options={options}
    className="canvas-audio-studio__chip canvas-audio-studio__chip--select"
    menuClassName="canvas-audio-studio__select-menu" menuWidth={234} searchable
    triggerValue={{ label: selected?.label ?? "", icon: <><ChipIcon>{icon}</ChipIcon>
      <small className="canvas-audio-studio__chip-label">{title}</small></> }}
    chevronIcon={<span hidden />} onChange={onChange} />;
}

function FormatPicker({ config, update }: {
  readonly config: AudioNodeConfig;
  readonly update: (patch: Partial<AudioNodeConfig>) => void;
}) {
  const [open, setOpen] = useState(false);
  const trigger = useRef<HTMLButtonElement>(null);
  const panel = useRef<HTMLDivElement>(null);
  const id = useId();
  const label = AUDIO_STUDIO_LANGUAGES.find(item => item.value === config.language)?.label ?? "中文";
  const sample = AUDIO_NODE_SAMPLE_RATES.find(item => item.value === config.sampleRate)?.label ?? "24k";
  const close = (refocus: boolean) => {
    setOpen(false);
    if (refocus) trigger.current?.focus();
  };
  useLayoutEffect(() => {
    if (!open || !trigger.current || !panel.current) return;
    const anchor = trigger.current;
    const layer = panel.current;
    const measure = () => {
      const box = placeFloatingLayer(anchor, {
        align: "start", minWidth: 340, maxHeight: 350, preferAbove: true,
        measuredHeight: layer.getBoundingClientRect().height,
      });
      Object.assign(layer.style, { top: `${box.top}px`, left: `${box.left}px`, width: `${box.width}px`, visibility: "visible" });
    };
    measure();
    layer.querySelector<HTMLElement>("[aria-pressed='true']")?.focus({ preventScroll: true });
    const outside = (event: PointerEvent) => {
      if (!(event.target instanceof Node) || layer.contains(event.target) || anchor.contains(event.target)) return;
      setOpen(false);
    };
    const observer = new ResizeObserver(measure);
    observer.observe(anchor);
    observer.observe(layer);
    document.addEventListener("pointerdown", outside, true);
    window.addEventListener("resize", measure);
    window.addEventListener("scroll", measure, true);
    return () => {
      observer.disconnect();
      document.removeEventListener("pointerdown", outside, true);
      window.removeEventListener("resize", measure);
      window.removeEventListener("scroll", measure, true);
    };
  }, [open]);
  return <>
    <button type="button" ref={trigger} className="canvas-audio-studio__footer-button"
      aria-label={`格式 ${label} · ${sample} · ${config.format}`}
      aria-haspopup="dialog" aria-expanded={open} aria-controls={open ? id : undefined}
      onKeyDown={event => {
        if (!open || event.key !== "Escape" || event.nativeEvent.isComposing || event.keyCode === 229) return;
        event.preventDefault(); event.stopPropagation(); close(true);
      }} onClick={() => setOpen(value => !value)}>
      <span>{label} · {sample} · {config.format}</span><ChevronDown size={12} />
    </button>
    {open ? createPortal(<div id={id} role="dialog" aria-label="音频格式"
      ref={panel} className="canvas-audio-studio__format" onKeyDown={event => {
        if (event.key !== "Escape" || event.nativeEvent.isComposing || event.keyCode === 229 || event.defaultPrevented) return;
        event.preventDefault(); event.stopPropagation(); close(true);
      }}>
      <FormatOptions title="语种" value={config.language} options={AUDIO_STUDIO_LANGUAGES.slice(0, 2)}
        onSelect={value => update({ language: value as AudioNodeLanguage })} />
      <FormatOptions title="采样率" value={String(config.sampleRate)}
        options={AUDIO_NODE_SAMPLE_RATES.map(item => ({ ...item, value: String(item.value) }))}
        onSelect={value => update({ sampleRate: Number(value) as AudioNodeSampleRate })} />
      <FormatOptions title="输出格式" value={config.format} options={AUDIO_NODE_FORMATS}
        disabled={AUDIO_NODE_FORMAT_DISABLED} onSelect={value => update({ format: value as AudioNodeFormat })} />
    </div>, document.body) : null}
  </>;
}

function FormatOptions({ title, value, options, disabled, onSelect }: {
  readonly title: string; readonly value: string; readonly options: readonly CanvasSelectOption[];
  readonly disabled?: Readonly<Record<string, string>>;
  readonly onSelect: (value: string) => void;
}) {
  return <section className="canvas-audio-studio__format-section" aria-label={title}>
    <h4>{title}</h4><div>{options.map(item =>
      <button key={item.value} type="button" aria-pressed={value === item.value}
        disabled={Boolean(disabled?.[item.value])} data-tooltip={disabled?.[item.value]}
        onClick={() => onSelect(item.value)}>{item.label}</button>)}</div>
  </section>;
}

function AudioNumber({ label, value, range, onChange }: {
  readonly label: string;
  readonly value: number;
  readonly range: { readonly min: number; readonly max: number; readonly step: number };
  readonly onChange: (value: number) => void;
}) {
  return <div className="canvas-audio-studio__slider">
    <span>{label}</span>
    <input type="range" aria-label={label} {...range} value={value}
      onChange={event => onChange(event.currentTarget.valueAsNumber)} />
    <input type="number" aria-label={`${label}数值`} {...range} value={value}
      onChange={event => {
        const number = event.currentTarget.valueAsNumber;
        if (Number.isFinite(number)) onChange(Math.min(range.max, Math.max(range.min, number)));
      }} />
  </div>;
}

export function CanvasAudioStudioEditor({
  node, editorOpen, onCloseEditor, onAudioConfigChange, providerCatalog,
  promptContents, registerPromptInput, mentionCandidates, aliveCanvasNodeKeys, connectedInputs,
  onStartGeneration, onSelect, onTranslatePrompt, translating, starting, activeTask, latestTask, tasks,
  startError, onOpenTask,
}: CanvasAudioNodeProps) {
  const { config } = node;
  const draft = config.studio;
  const tool = draft?.tool ?? "speech";
  const musicInput = draft?.musicInput ?? "instrumental";
  const modeSlot = audioModeSlot(tool, musicInput);
  const models = useMemo(() => audioStudioModels(providerCatalog, tool, musicInput), [providerCatalog, tool, musicInput]);
  const current = audioStudioSelection(config, providerCatalog);
  const profile = speechRequestProfile(current?.model.operationSchema);
  const seedSpeech = tool === "speech" && (!current || profile === GATEWAY_TTS_REQUEST_PROFILE);
  const elevenSpeech = profile === ELEVEN_SPEECH_PROFILE;
  const doubaoSpeech = profile === DOUBAO_TTS_REQUEST_PROFILE;
  const providerSpeech = elevenSpeech || doubaoSpeech;
  const seedSoundEffect = profile === MOYU_SEED_SFX_PROFILE;
  const mureka = profile === MUREKA_SONG_PROFILE;
  const musicVoice = mureka ? draft?.murekaVocalId : draft?.musicVoice;
  const hasAdvanced = seedSpeech || tool === "soundEffect" || profile === ELEVEN_MUSIC_PROFILE || mureka;
  const atlasSeedSpeech = profile === ATLAS_SEED_AUDIO_PROFILE;
  const referenceAvailable = seedSpeech || atlasSeedSpeech;
  const showReferences = tool !== "voiceDesign" && !(tool === "music" && musicInput === "lyrics");
  const placeholder = audioStudioPlaceholder(tool, musicInput);
  const update = useCallback((patch: Partial<AudioNodeConfig>) => onAudioConfigChange(node.key, { ...config, ...patch }),
    [config, node.key, onAudioConfigChange]);
  const updateDraft = (patch: Partial<AudioStudioDraft>) => update({ studio: { ...draft, ...patch } });
  const [picker, setPicker] = useState<"speech" | "style" | "vocal" | null>(null);
  const [advanced, setAdvanced] = useState(config.advancedOpen);
  const [voiceNotice, setVoiceNotice] = useState(false);
  const prompt = useRef<PromptContentEditorSession | null>(null);
  const labelId = useId();
  const tabsId = useId();
  const openSettings = useContext(CanvasModelManagementContext);
  const statusTasks = nodeStatusTasks(tasks, latestTask);
  const busy = starting || activeTask != null;
  const voiceList = useQuery({
    queryKey: ["canvas-provider-voices", current?.selection.providerId, current?.selection.modelDefinitionId],
    queryFn: () => current ? listAudioProviderVoices(current.selection.providerId, current.selection.modelDefinitionId) : [],
    enabled: editorOpen === true && picker === "speech" && elevenSpeech,
    retry: false,
    staleTime: 60_000,
  });
  const promptCount = useSyncExternalStore(
    useCallback(listener => promptContents?.subscribe(node.key, listener) ?? (() => {}), [promptContents, node.key]),
    useCallback(() => promptContents?.read(node.key)?.characterCount ?? 0, [promptContents, node.key]),
  );
  const selectedVoices = draft?.speechVoices ?? [];
  const modelOptions = models.map(item => ({
    label: models.filter(model => model.label === item.label).length > 1 ? `${item.label} · ${item.provider.displayName}` : item.label,
    value: audioModelKey(item.selection),
    icon: <AudioLines size={16} />,
  }));
  const modelValue = current ? audioModelKey(current.selection) : "";
  const setupHint = tool === "voiceDesign" ? "在全局设置启用魔芋 MiniMax 音色设计或 Eleven Voice Design"
    : tool === "soundEffect" ? "在全局设置启用魔芋 Seed Audio 音效或 Eleven SFX"
    : tool === "music" && musicInput === "instrumental" ? "在全局设置启用 Atlas Cloud 的 MiniMax Music 或 Eleven Music"
    : "在全局设置启用当前模式的音频模型";
  const submitHint = !current ? setupHint : promptCount === 0 ? "请输入音频生成内容"
    : tool === "voiceDesign" && (promptCount < 20 || promptCount > 1000) ? "请填写 20～1000 字的音色描述" : undefined;

  const changeMode = (next: AudioTool) => {
    if (next === tool) return;
    setPicker(null);
    setAdvanced(false);
    update({ advancedOpen: false, studio: { ...draft, tool: next } });
  };
  const register = useCallback((key: string, session: PromptContentEditorSession | null) => {
    prompt.current = session;
    registerPromptInput(key, session);
  }, [registerPromptInput]);
  const closePicker = () => setPicker(null);
  const expression = draft?.expression ?? "natural";

  return <CanvasNodeEditorShell nodeKey={node.key} kindLabel="音频生成" name={node.name ?? "音频生成"}
    anchor={{ x: node.x, y: node.y, width: node.measured?.width ?? 320, height: node.measured?.height ?? 350 }}
    open={editorOpen === true} onClose={() => { closePicker(); onCloseEditor?.(); }} panelWidth={762} panelGap={16} screenGap>
    <div className="canvas-audio-studio" data-tool={tool} data-has-chips={tool === "speech" || tool === "music"} aria-busy={busy}>
      <div className="canvas-audio-studio__tabs" role="tablist" aria-label="音频模式" aria-orientation="vertical">
        {AUDIO_TOOLS.map(({ value, label }, index) => {
          const ModeIcon = MODE_ICONS[value];
          return <button type="button" role="tab" key={value} id={`${tabsId}-${value}`}
            aria-selected={tool === value} aria-controls={`${tabsId}-panel`} tabIndex={tool === value ? 0 : -1}
            onClick={() => changeMode(value)} onKeyDown={event => {
              const next = event.key === "ArrowDown" ? (index + 1) % AUDIO_TOOLS.length
                : event.key === "ArrowUp" ? (index + AUDIO_TOOLS.length - 1) % AUDIO_TOOLS.length
                : event.key === "Home" ? 0 : event.key === "End" ? AUDIO_TOOLS.length - 1 : null;
              if (next == null) return;
              event.preventDefault(); event.stopPropagation();
              const nextTool = AUDIO_TOOLS[next]!.value;
              changeMode(nextTool);
              document.getElementById(`${tabsId}-${nextTool}`)?.focus();
            }}><ModeIcon size={16} /><span>{label}</span></button>;
        })}
      </div>
      <div className="canvas-audio-studio__main" id={`${tabsId}-panel`} role="tabpanel" aria-labelledby={`${tabsId}-${tool}`}>
        {tool === "speech" ? <div className="canvas-audio-studio__chips">
          <ChipButton title="音色" value={selectedVoices.map(voice => voice.name).join("、") || "自动"}
            icon={<AudioLines size={18} />} onClick={() => { setVoiceNotice(false); setPicker("speech"); }} />
          <ChipSelect title="表现力" value={expression} options={AUDIO_EXPRESSIONS} icon={<Sparkles size={18} />}
            onChange={value => updateDraft({ expression: value as AudioExpression })} />
          <ChipSelect title="语言" value={config.language} options={AUDIO_STUDIO_LANGUAGES} icon={<Globe2 size={18} />}
            onChange={value => update({ language: value as AudioNodeLanguage })} />
        </div> : null}
        {tool === "music" ? <div className="canvas-audio-studio__chips">
          <ChipButton title="音乐风格" value={draft?.musicStyles?.join("、") || "自动"}
            icon={<Disc3 size={18} />} onClick={() => setPicker("style")} />
          <ChipSelect title="输入形态" value={musicInput} options={MUSIC_INPUTS} icon={<ScanLine size={18} />}
            onChange={value => updateDraft({ musicInput: value as AudioMusicInput })} />
          <ChipButton title="音色" value={musicInput === "instrumental" ? "纯乐器不可使用音色" :
            MUSIC_VOICES.find(item => item.id === musicVoice)?.name ?? (musicVoice || "自动")}
            icon={<AudioLines size={18} />} disabled={musicInput === "instrumental"} onClick={() => setPicker("vocal")} />
        </div> : null}
        <div className="canvas-gen-node__tool-chips canvas-audio-studio__tools" role="group" aria-label="创作工具">
          {showReferences && (referenceAvailable ? <CanvasReferenceTools node={node} active={editorOpen === true}
            {...(atlasSeedSpeech ? { kinds: ATLAS_SEED_REFERENCE_KINDS } : {})} /> :
            ["上传", "画布参考"].map(label => <button key={label} type="button" className="canvas-gen-node__tool-chip"
              disabled data-tooltip="此模型不支持上传参考音频">{label}</button>))}
          {showReferences && connectedInputs.length ? <span className="canvas-audio-studio__reference-count">已连接 {connectedInputs.length} 份素材</span> : null}
          <CanvasPromptPresets key={node.key} sessionRef={prompt} />
        </div>
        <div className="canvas-audio-studio__prompt">
          <span id={labelId} className="sr-only">{tool === "music" && musicInput === "lyrics" ? "歌词" : "音频提示词"}</span>
          <PromptMentionInput nodeKey={node.key} candidates={referenceAvailable ? mentionCandidates : []}
            aliveCanvasNodeKeys={aliveCanvasNodeKeys} registerInput={register} labelledBy={labelId}
            autoLink={referenceAvailable && config.autoLink !== false} placeholder={placeholder} />
        </div>
        {tool === "soundEffect" ? <div className="canvas-audio-studio__presets" aria-label="音效预设">
          {AUDIO_SFX_PRESETS.map(([label, text]) => <button key={label} type="button" onClick={() => {
            prompt.current?.focus();
            prompt.current?.pastePlainText(text);
          }}>{label}</button>)}
        </div> : null}
        {startError ? <ErrorAlert id={`audio-start-error-${node.key}`} error={startError} variant="inline"
          hint="检查模型和参考素材；回执不明确时请在生成历史中核对原任务。" /> : null}
        {voiceNotice ? <ErrorAlert error="当前配音模型只接受它自己的音色。请在音色库确认新的选择。"
          hint="保存的参考音频可在 Seed Audio 中使用。" variant="inline" /> : null}
        <div className="canvas-audio-studio__footer">
          {models.length ? <CanvasSelect ariaLabel="音频模型" value={modelValue} options={modelOptions} preferAbove menuWidth={368}
            menuClassName="canvas-audio-studio__model-menu" className="canvas-audio-studio__footer-button"
            triggerValue={current ? undefined : { label: "请选择模型", icon: <AudioLines size={16} /> }}
            onChange={value => {
              const next = models.find(item => audioModelKey(item.selection) === value);
              if (!next) return;
              const nextProfile = speechRequestProfile(next.model.operationSchema);
              setVoiceNotice(tool === "speech" && selectedVoices.some(voice => nextProfile === ELEVEN_SPEECH_PROFILE || nextProfile === DOUBAO_TTS_REQUEST_PROFILE
                ? voice.providerId !== next.provider.id || voice.assetId != null || voice.direction != null
                : voice.providerId != null && voice.providerId !== next.provider.id));
              update({ ...(tool === "speech" ? { modelSelection: next.selection } : {}),
                studio: { ...draft, models: { ...draft?.models, [modeSlot]: next.selection } } });
            }} /> : <button type="button" className="canvas-audio-studio__footer-button" onClick={event => openSettings?.("", event.currentTarget)}
              data-tooltip={setupHint}><AudioLines size={16} />配置模型<ChevronDown size={12} /></button>}
          {seedSpeech && editorOpen ? <FormatPicker config={config} update={update} /> : null}
          {tool === "voiceDesign" ? <CanvasSelect ariaLabel="音色生成方式" className="canvas-audio-studio__footer-button"
            value="text" options={[{ value: "text", label: "文本生成音色" }, { value: "clone", label: "克隆音色", disabled: true,
              description: "保存生成的试听音频后，可在 Seed Audio 中用作参考音色。" }]} onChange={() => {}} preferAbove /> : null}
          <span className="canvas-audio-studio__spacer" />
          {tool === "voiceDesign" && promptCount > 0 ? <span className="canvas-audio-studio__count">{promptCount}/1000</span> : null}
          {tool !== "music" || musicInput !== "lyrics" ? <button type="button" className="canvas-audio-studio__icon"
            aria-label="翻译提示词" data-tooltip="翻译提示词" disabled={!onTranslatePrompt || translating || promptCount === 0}
            onClick={() => onTranslatePrompt?.(node.key)}><LibTVMediaIcon name="translate" size={16} /></button> : null}
          {hasAdvanced ? <button type="button" className="canvas-audio-studio__icon" aria-label="高级设置" data-tooltip="高级设置"
            aria-expanded={advanced} onClick={() => { setAdvanced(!advanced); update({ advancedOpen: !advanced }); }}>
            <Settings2 size={16} /></button> : null}
          <button type="button" className="canvas-gen-node__start" data-canvas-generate="" aria-label="开始音频生成"
            aria-describedby={startError ? `audio-start-error-${node.key}` : undefined}
            data-tooltip={submitHint ?? "开始音频生成"} disabled={busy || Boolean(submitHint)}
            onClick={() => { onSelect(node.key); onStartGeneration(node.key); }}>
            {starting ? <LibTVMediaIcon name="icon-loading" className="spin-icon" size={14} /> : <LibTVMediaIcon name="up-arrow" size={14} />}
          </button>
        </div>
        {hasAdvanced && advanced ? <div className="canvas-audio-studio__advanced">
          <h4>高级设置</h4>
          {seedSpeech ? <>
            <AudioNumber label="语速" value={config.voiceSettingSpeed} range={AUDIO_NODE_SPEED_RANGE} onChange={value => update({ voiceSettingSpeed: value })} />
            <AudioNumber label="声调" value={config.voiceSettingPitch} range={AUDIO_NODE_PITCH_RANGE} onChange={value => update({ voiceSettingPitch: value })} />
            <AudioNumber label="音量" value={config.voiceSettingVolume} range={AUDIO_NODE_VOLUME_RANGE} onChange={value => update({ voiceSettingVolume: value })} />
          </> : null}
          {tool === "soundEffect" ? <>
            <label>时长（秒）<input type="number" min={0.5} step={0.5} max={30} placeholder="自动" value={draft?.soundDuration ?? ""}
              data-tooltip={seedSoundEffect ? "按提示词生成，时长以实际音频为准" : undefined}
              onChange={event => { const value = event.currentTarget.valueAsNumber; updateDraft({ soundDuration: Number.isFinite(value) ? value : 0 }); }} /></label>
            {!seedSoundEffect ? <label>无缝循环<input type="checkbox" checked={draft?.soundLoop ?? false}
              onChange={event => updateDraft({ soundLoop: event.currentTarget.checked })} /></label> : null}
            <ChipSelect title="表现力" value={expression} options={AUDIO_EXPRESSIONS} icon={<Sparkles size={16} />}
              onChange={value => updateDraft({ expression: value as AudioExpression })} />
          </> : null}
          {profile === ELEVEN_MUSIC_PROFILE ? <label>时长（秒）<input type="number" min={3} step={1}
            placeholder={musicInput === "lyrics" ? "30" : "自动"} value={draft?.musicDuration ?? ""}
            onChange={event => { const value = event.currentTarget.valueAsNumber; updateDraft({ musicDuration: Number.isFinite(value) ? value : 0 }); }} /></label> : null}
          {mureka ? <label>参考音乐 ID<input type="text" placeholder="可选" value={draft?.musicReference ?? ""}
            onChange={event => updateDraft({ musicReference: event.target.value })} /></label> : null}
        </div> : null}
        {busy || statusTasks.some(generationTaskNeedsAttention) ?
          <MediaNodeTaskStatus kind="audio" task={activeTask ?? latestTask ?? null} starting={starting} tasks={statusTasks} onOpenTask={onOpenTask} /> : null}
      </div>
    </div>
    {editorOpen && picker === "speech" ? <CanvasAudioLibrary key="speech" title="音色" max={providerSpeech ? 1 : 3}
      items={elevenSpeech ? voiceList.data?.filter(voice => voice.category === "premade") ?? [] : doubaoSpeech ? [] : SEED_AUDIO_VOICE_STYLES}
      mine={elevenSpeech ? voiceList.data?.filter(voice => voice.category !== "premade") ?? [] : doubaoSpeech ? [] : savedAudioVoices()}
      selected={selectedVoices.filter(voice => providerSpeech ? voice.providerId === current?.provider.id && !voice.assetId && !voice.direction
        : !voice.providerId || voice.providerId === current?.provider.id).slice(0, providerSpeech ? 1 : 3)}
      loading={elevenSpeech && voiceList.isLoading} error={voiceList.error}
      customLabel={elevenSpeech ? undefined : doubaoSpeech ? "豆包音色 ID" : "供应商音色名称"} customProviderId={current?.provider.id}
      onClose={closePicker} onConfirm={selection => { setVoiceNotice(false); updateDraft({ speechVoices: selection }); closePicker(); }} /> : null}
    {editorOpen && picker === "style" ? <CanvasAudioLibrary key="style" title="音乐风格" items={MUSIC_STYLES} max={5}
      selected={MUSIC_STYLES.filter(item => draft?.musicStyles?.includes(item.id))}
      onClose={closePicker} onConfirm={selection => { updateDraft({ musicStyles: selection.map(item => item.id) }); closePicker(); }} /> : null}
    {editorOpen && picker === "vocal" ? <CanvasAudioLibrary key="vocal" title="演唱音色" items={mureka ? [] : MUSIC_VOICES} max={1}
      selected={musicVoice ? [MUSIC_VOICES.find(item => item.id === musicVoice) ?? { id: musicVoice, name: musicVoice }] : []}
      customLabel={mureka ? "Mureka 音色 ID" : undefined} onClose={closePicker}
      onConfirm={selection => { updateDraft(mureka ? { murekaVocalId: selection[0]?.id ?? "" } : { musicVoice: selection[0]?.id ?? "" }); closePicker(); }} /> : null}
  </CanvasNodeEditorShell>;
}
