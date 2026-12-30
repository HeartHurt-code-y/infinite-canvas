import { AudioLines, Music2, Play, Plus, SlidersHorizontal, X } from "lucide-react";
import { useRef, useState, type RefObject } from "react";
import { createPortal } from "react-dom";
import { useQuery } from "@tanstack/react-query";
import { ImeTextarea } from "../../components/ImeTextField";
import { useModalFocusTrap } from "../../components/useModalFocusTrap";
import { backendErrorMessage, pickLocalMediaFiles, type MediaLibraryKind } from "../../lib/backend";
import { toast } from "../../lib/toast";
import { DOUBAO_TTS_REQUEST_PROFILE } from "../../lib/providerAdapters";
import { listAudioProviderVoices } from "../workspace/CanvasAudioLibrary";
import { CreateModeSelect } from "./CreateModeSelect";
import { CreatePopover } from "./CreateParamControls";
import { CreateReferenceImage } from "./CreateReferenceImage";
import { CreateSelect } from "./CreateSelect";
import { CreateVoicePicker } from "./CreateVoicePicker";
import { JimengIcon } from "./JimengIcon";
import type { AgentCreationModeId } from "./createAgentModel";
import { MUSIC_STYLES, supportsReferenceAudio, usesProviderVoices, type CreationVoice, type SpecialDraft, type SpecialMode, type SpecialModel } from "./createSpecialModes";
import { freezeToolTemplate } from "./createToolFiles";
import { toolMediaSrc } from "./CreateToolPreview";
import { referenceTargetOf, type CreateReference } from "./useCreateSession";
import "./CreateSpecialComposer.css";

const ACTION_TEMPLATES = [
  ["01", "lcx迷妹团", "00:08"], ["02", "想吃烧仙草", "00:06"],
  ["03", "kkgg", "00:02"], ["04", "青墨qm", "00:09"],
].map(([file, author, duration]) => ({
  name: `来自@${author}`,
  duration,
  cover: `/create-tools/action-copy-templates/${file}.jpg`,
  video: `/create-tools/action-copy-templates/${file}.mp4`,
}));
const AUDIO_MODES = [{ value: "dubbing", label: "全能配音" }, { value: "reading", label: "文本朗读" },
  { value: "soundEffect", label: "音效生成" }, { value: "voiceDesign", label: "音色设计" }] as const;
const GENDERS = [{ value: "", label: "人声" }, { value: "男声", label: "男声" }, { value: "女声", label: "女声" }];
const DURATION_TICKS = [0, 60, 120, 180, 240, 300, 360];
const MUSIC_EXAMPLE = "美式复古爵士，浪漫、松弛，以钢琴、贝斯和轻柔鼓刷编曲。";

type Panel = "references" | "mentions" | "voice" | "readingSource" | "drive" | "templates" | "duration" | "styles";

function ActionTemplatePreview({ template, onClose }: {
  readonly template: typeof ACTION_TEMPLATES[number];
  readonly onClose: () => void;
}) {
  const close = useRef<HTMLButtonElement>(null);
  const trap = useModalFocusTrap({ active: true, initialFocusRef: close, onEscape: onClose });
  return createPortal(<div className="create-action-preview__backdrop" onPointerDown={event => {
    if (event.target === event.currentTarget) onClose();
  }}>
    <section ref={trap.ref} {...trap.containerProps} className="create-action-preview" role="dialog" aria-modal="true"
      aria-label={`预览动作模板 ${template.name}`}>
      <header><span>{template.name}</span><button ref={close} type="button" aria-label="关闭预览" onClick={onClose}><X size={18} /></button></header>
      <video src={template.video} poster={template.cover} controls autoPlay playsInline />
    </section>
  </div>, document.body);
}

function ReferenceSlot({ label, reference, anchorRef, onClick, onRemove }: {
  readonly label: string;
  readonly reference: CreateReference | null;
  readonly anchorRef?: RefObject<HTMLButtonElement | null>;
  readonly onClick: () => void;
  readonly onRemove: () => void;
}) {
  const src = reference ? toolMediaSrc(reference) : "";
  return <div className="create-special-slot" data-filled={Boolean(reference)}>
    <button type="button" ref={anchorRef} className="create-special-slot__main" aria-label={label}
      data-tooltip={reference?.name} onClick={onClick}>
      {reference && reference.mediaType === "image" ? <CreateReferenceImage reference={reference} iconSize="sm" />
        : reference && src && reference.mediaType === "video" ? <video src={src} muted preload="metadata" />
          : <>{reference ? <AudioLines size={20} /> : <Plus size={17} />}<span>{reference?.name ?? label}</span></>}
    </button>
    {reference && <button type="button" className="create-special-slot__remove" aria-label={`移除${label}`}
      onClick={onRemove}><X size={12} /></button>}
  </div>;
}

export function CreateSpecialComposer({ mode, inline, draft, choices, model, speechChoices, speechModel, submitting, progress, disabledHint, submitErrorId,
  onChange, onModeChange, onPickAssets, onConfigure, onSubmit }: {
  readonly mode: SpecialMode;
  readonly inline: boolean;
  readonly draft: SpecialDraft;
  readonly choices: readonly SpecialModel[];
  readonly model: SpecialModel;
  readonly speechChoices: readonly SpecialModel[];
  readonly speechModel: SpecialModel | undefined;
  readonly submitting: boolean;
  readonly progress: string;
  readonly disabledHint: string | null;
  readonly submitErrorId: string;
  readonly onChange: (patch: Partial<SpecialDraft>) => void;
  readonly onModeChange: (mode: AgentCreationModeId) => void;
  readonly onPickAssets: (kinds: readonly MediaLibraryKind[], limit: number, onPick: (refs: readonly CreateReference[]) => void) => void;
  readonly onConfigure: () => void;
  readonly onSubmit: () => void;
}) {
  const [panel, setPanel] = useState<Panel | null>(null);
  const [duration, setDuration] = useState(120);
  const [templateBusy, setTemplateBusy] = useState(false);
  const [templatePreview, setTemplatePreview] = useState<typeof ACTION_TEMPLATES[number] | null>(null);
  const selecting = useRef(false);
  const roleRef = useRef<HTMLButtonElement>(null);
  const driveRef = useRef<HTMLButtonElement>(null);
  const referenceRef = useRef<HTMLButtonElement>(null);
  const mentionRef = useRef<HTMLButtonElement>(null);
  const readingSourceRef = useRef<HTMLButtonElement>(null);
  const durationRef = useRef<HTMLButtonElement>(null);
  const stylesRef = useRef<HTMLButtonElement>(null);
  const voiceRef = useRef<HTMLElement | null>(null);
  const primaryInput = useRef<HTMLTextAreaElement>(null);
  const music = mode === "music";
  const human = mode === "digitalHuman";
  const action = mode === "actionCopy";
  const reading = mode === "audio" && draft.audioMode === "reading";
  const dubbing = mode === "audio" && draft.audioMode === "dubbing";
  const voiceModel = human ? speechModel : reading || dubbing ? model : undefined;
  const supportsReference = Boolean(voiceModel && supportsReferenceAudio(voiceModel));
  const providerVoices = Boolean(voiceModel && usesProviderVoices(voiceModel));
  const doubao = voiceModel?.speechProfile === DOUBAO_TTS_REQUEST_PROFILE;
  const voiceOptions = useQuery({
    queryKey: ["canvas-provider-voices", voiceModel?.providerId, voiceModel?.modelDefinitionId],
    queryFn: () => listAudioProviderVoices(voiceModel!.providerId!, voiceModel!.modelDefinitionId!),
    enabled: panel === "voice" && providerVoices && !doubao && !!voiceModel?.providerId && !!voiceModel.modelDefinitionId,
    staleTime: 60_000, retry: false,
  });
  const instrumental = draft.instrumental || model.parameters?.["music_input"] === "instrumental";
  const set = (next: Partial<SpecialDraft>) => onChange(next);
  const toggle = (next: Panel) => setPanel(previous => previous === next ? null : next);
  const close = () => setPanel(null);
  const openVoice = (element: HTMLElement) => {
    voiceRef.current = element;
    toggle("voice");
  };
  const busy = submitting || templateBusy;
  const contentReady = action ? Boolean(draft.role && draft.drive)
    : human ? Boolean(draft.role && (draft.drive || draft.prompt.trim()))
      : music && model.lyricsOnly ? Boolean(draft.secondary.trim()) : Boolean(draft.prompt.trim());
  const issue = disabledHint ?? (dubbing && !supportsReference && draft.references.length
    ? "当前配音模型只接受文本。请移除参考音频，或选择支持音频参考的模型。"
    : null);
  const allowed = contentReady && !busy && !issue && Boolean(model.providerId);

  function addAudio(refs: readonly CreateReference[]) {
    const unique = new Map([...draft.references, ...refs].map(item => [JSON.stringify(referenceTargetOf(item)), item]));
    set({ references: [...unique.values()] });
  }

  async function pickLocal(kind: MediaLibraryKind, label: string, multiple: boolean, onPick: (refs: readonly CreateReference[]) => void) {
    if (selecting.current) return;
    selecting.current = true;
    close();
    try {
      const paths = await pickLocalMediaFiles([kind], { title: label, multiple });
      if (paths.length) onPick(paths.map(path => ({
        kind: "local_file", name: path.split(/[\\/]/u).at(-1) ?? label, path, mediaType: kind,
      })));
    } catch (error) {
      toast.error(`无法添加${label}`, { description: backendErrorMessage(error) });
    } finally {
      selecting.current = false;
    }
  }

  function useVoice(voice: CreationVoice) {
    if (!dubbing || !voice.reference) {
      set({ voice, ...(human ? { drive: null } : {}) });
      close();
      return;
    }
    const key = JSON.stringify(referenceTargetOf(voice.reference));
    const index = draft.references.findIndex(ref => JSON.stringify(referenceTargetOf(ref)) === key);
    const i = index < 0 ? draft.references.length : index;
    if (index < 0) addAudio([voice.reference]);
    insertReferenceText(`@音频${i + 1} `);
  }

  function insertReferenceText(fragment: string) {
    const field = primaryInput.current;
    const start = field?.selectionStart ?? draft.prompt.length;
    const end = field?.selectionEnd ?? start;
    const before = draft.prompt.slice(0, start).replace(/@$/u, "");
    set({ prompt: before + fragment + draft.prompt.slice(end) });
    close();
    requestAnimationFrame(() => { field?.focus(); field?.setSelectionRange(before.length + fragment.length, before.length + fragment.length); });
  }

  function removeAudio(index: number) {
    set({ references: draft.references.filter((_, i) => i !== index),
      prompt: draft.prompt.replace(/@(?:音频|audio)(\d+)/giu, (match, value: string) => {
        const position = Number(value);
        return position === index + 1 ? "" : position > index + 1 ? `@音频${position - 1}` : match;
      }) });
  }

  function setSeconds(value: number) {
    const next = Math.max(1, Math.min(360, Math.round(value)));
    setDuration(next);
    set({ duration: next });
  }

  const picker = (name: Panel, anchorRef: RefObject<HTMLButtonElement | null>, minWidth: number, content: React.ReactNode) =>
    <CreatePopover open={panel === name} anchorRef={anchorRef} onClose={close} minWidth={minWidth}
      preferAbove={!inline} className="create-popover create-special-popover">{content}</CreatePopover>;

  const mainPlaceholder = music && model.durationControl ? MUSIC_EXAMPLE : reading ? "请输入你想生成的说话内容"
    : human ? "请输入你希望角色说出的内容"
      : dubbing ? supportsReference ? "输入台词并描述声音，可上传参考音频，通过 @ 引用音色。" : "输入要配音的台词。"
        : mode === "audio" ? draft.audioMode === "soundEffect" ? "描述你想生成的音效。" : "描述音色、语速、年龄和表达方式。"
        : "描述你想要的音乐风格、氛围和乐器，例如：梦幻摇滚，浪漫迷离，以电吉他为主。";
  const showSecondary = music ? !model.durationControl && (!instrumental || model.lyricsOnly) : human && model.preset !== "basic";
  const showMusicExample = music && model.durationControl && !draft.prompt;
  return <div className="create-dock create-special-dock" data-mode={mode}>
    <form className="create-dock__surface" onSubmit={event => { event.preventDefault(); if (allowed) onSubmit(); }}>
      <div className="create-special-content">
        {(human || action) && <div className="create-special-references">
          <ReferenceSlot label="角色" reference={draft.role} anchorRef={roleRef}
            onClick={() => void pickLocal("image", "角色", false, refs => set({ role: refs[0] ?? null }))}
            onRemove={() => set({ role: null })} />
          {action ? <ReferenceSlot label="动作" reference={draft.drive} anchorRef={driveRef} onClick={() => toggle("drive")}
            onRemove={() => set({ drive: null })} />
            : <ReferenceSlot label={draft.voice?.name ?? "音色"} reference={draft.drive ?? draft.voice?.reference ?? null} anchorRef={driveRef}
              onClick={() => { if (driveRef.current) openVoice(driveRef.current); }} onRemove={() => set({ drive: null, voice: null })} />}
        </div>}
        {dubbing && (supportsReference || draft.references.length > 0) && <div className="create-special-references create-special-references--audio">
          {draft.references.map((item, index) => <ReferenceSlot key={JSON.stringify(referenceTargetOf(item))} label={`音频${index + 1}`}
            reference={item} onClick={() => insertReferenceText(`@音频${index + 1} `)} onRemove={() => removeAudio(index)} />)}
          {supportsReference && <ReferenceSlot label="上传参考" reference={null} anchorRef={referenceRef} onClick={() => toggle("references")} onRemove={() => undefined} />}
        </div>}
        <div className="create-special-fields">
          {action ? <div className="create-special-action-hint">上传一张角色图片和一段动作视频，让角色模仿视频中的动作。</div>
            : <>
              {!draft.drive && <div className="create-special-field">
                {reading ? <button type="button" ref={readingSourceRef} className="create-special-field__tag"
                  aria-expanded={panel === "readingSource"} onClick={() => toggle("readingSource")}>
                  <AudioLines size={13} />{draft.voice?.name ?? "选择音色"}
                </button> : (music && !model.durationControl || human) && <span className="create-special-field__tag">{music ? "音乐描述" : "说话内容"}</span>}
                <ImeTextarea ref={primaryInput} aria-label={music ? "音乐描述" : human ? "说话内容" : "提示词"} value={draft.prompt}
                  placeholder={mainPlaceholder} rows={music || human || reading ? 1 : 3} onValueChange={prompt => set({ prompt })}
                  onKeyDown={event => {
                    if (event.nativeEvent.isComposing || event.keyCode === 229) return;
                    if (showMusicExample && event.key === "Tab" && !event.shiftKey) {
                      event.preventDefault();
                      set({ prompt: MUSIC_EXAMPLE });
                      return;
                    }
                    if (!dubbing || !supportsReference || event.key !== "@") return;
                    setPanel("mentions");
                  }} />
                {showMusicExample && <kbd className="create-special-example" data-tooltip="按 Tab 使用示例">Tab</kbd>}
              </div>}
              {showSecondary && <label className="create-special-field">
                <span className="create-special-field__tag">{music ? "歌词内容" : "动作描述"}</span>
                <ImeTextarea aria-label={music ? "歌词内容" : "动作描述"} value={draft.secondary} rows={1}
                  placeholder={music ? "输入歌词，可用 [Verse]、[Chorus]等段落标签分段。（选填）"
                    : "(可选) 添加动作描述和镜头语言，如：镜头推进，他摘下眼镜，对着镜头笑着说"}
                  onValueChange={secondary => set({ secondary })} />
              </label>}
            </>}
        </div>
      </div>
      <div className="create-special-toolbar">
        <div className="create-special-toolbar__controls">
          <CreateModeSelect mode={mode} inline={inline} onModeChange={onModeChange} />
          <CreateSelect ariaLabel="模型" title={`选择模型：${model.label}`}
            value={model.value} options={choices.map(({ value, label, description }) => ({ value, label, ...(description ? { description } : {}) }))}
            onChange={value => set({ model: value, ...(mode === "audio" ? { voice: null } : {}) })} preferAbove={!inline} popoverWidth={320} wide />
          {mode === "audio" && <>
            <CreateSelect ariaLabel="音频模式" value={draft.audioMode} options={AUDIO_MODES} popoverWidth={140}
              preferAbove={!inline} onChange={value => {
                const next = AUDIO_MODES.find(item => item.value === value);
                if (next) set({ audioMode: next.value });
              }} />
            {(reading || dubbing) && <button className="create-param-button" type="button" onClick={event => openVoice(event.currentTarget)}>
              <AudioLines size={16} />{draft.voice?.name ?? "音色库"}
            </button>}
            {dubbing && supportsReference && <button type="button" ref={mentionRef} className="create-toolbar__tool" aria-label="引用音频" onClick={() => toggle("mentions")}>
              <JimengIcon name="subjectIcon" />
            </button>}
          </>}
          {human && !draft.drive && speechModel && <CreateSelect ariaLabel="数字人配音模型" value={speechModel.value}
            options={speechChoices.map(item => ({ value: item.value, label: item.label, ...(item.description ? { description: item.description } : {}) }))}
            onChange={value => set({ speechModel: value, voice: null })} preferAbove={!inline} popoverWidth={280} />}
          {human && <button className="create-param-button" type="button" onClick={() => draft.drive
            ? set({ drive: null }) : void pickLocal("audio", "上传音频", false, refs => set({ drive: refs[0] ?? null }))}>
            <AudioLines size={16} />{draft.drive ? "输入文本" : "上传音频"}
          </button>}
          {music && <>{model.durationControl
            ? <button ref={durationRef} className="create-param-button" type="button" aria-expanded={panel === "duration"}
              onClick={() => toggle("duration")}><JimengIcon name="durationIcon" />{draft.duration === null ? "智能时长" : `${draft.duration}s`}</button>
            : !model.lyricsOnly && model.parameters?.["music_input"] !== "instrumental" &&
              <button type="button" role="switch" aria-label="纯音乐" aria-checked={draft.instrumental} className="create-special-switch"
                onClick={() => set({ instrumental: !draft.instrumental })}><span aria-hidden="true" />纯音乐</button>}
            {!instrumental && !model.durationControl && <CreateSelect ariaLabel="选择人声性别" value={draft.gender}
              options={GENDERS} popoverWidth={112} preferAbove={!inline} onChange={gender => set({ gender })} />}
            {!model.durationControl && <button ref={stylesRef} className="create-param-button" type="button" onClick={() => toggle("styles")}
              aria-label="风格情绪" aria-expanded={panel === "styles"}><SlidersHorizontal size={15} />风格情绪</button>}</>}
        </div>
        <div className="create-special-toolbar__actions">
          {progress && <span className="create-special-progress" role="status">{progress}</span>}
          {!model.providerId && <button className="create-param-button" type="button" onClick={onConfigure}>配置模型</button>}
          <button className="create-toolbar__submit" type="submit" aria-label="生成" disabled={!allowed}
            aria-describedby={submitErrorId} data-tooltip={issue ?? undefined}>
            <JimengIcon name="submit" size="1.25rem" />
          </button>
        </div>
      </div>
    </form>
    {picker("references", referenceRef, 174, <>
      <button type="button" onClick={() => void pickLocal("audio", "上传参考音频", true, addAudio)}>上传参考音频</button>
      <button type="button" onClick={() => { close(); onPickAssets(["audio"], 3, addAudio); }}>从资产中选择</button>
    </>)}
    {picker("mentions", mentionRef, 206, <>
      {draft.references.map((item, i) => <button type="button" key={JSON.stringify(referenceTargetOf(item))}
        onClick={() => insertReferenceText(`@音频${i + 1} `)}>音频{i + 1} · {item.name}</button>)}
      {!draft.references.length && <span className="create-special-empty">上传音频后在此引用</span>}
    </>)}
    {picker("readingSource", readingSourceRef, 174, <>
      {supportsReference && <button type="button" onClick={() => void pickLocal("audio", "本地上传音频", false, refs => {
        const reference = refs[0];
        if (reference) set({ voice: { id: reference.path ?? reference.name, name: reference.name, description: "本地音色", reference } });
      })}>本地上传音频</button>}
      <button type="button" onClick={() => {
        if (readingSourceRef.current) openVoice(readingSourceRef.current);
      }}>从音色库选择</button>
    </>)}
    {picker("drive", driveRef, 178, <>
      <button type="button" onClick={() => setPanel("templates")}>选择模板</button>
      <button type="button" onClick={() => void pickLocal("video", "上传参考视频", false, refs => set({ drive: refs[0] ?? null }))}>上传参考视频</button>
    </>)}
    {picker("templates", driveRef, 408, <>
      <div className="create-popover__title">选择动作模板</div>
      <div className="create-special-templates">
        {ACTION_TEMPLATES.map(template => <div key={template.name} className="create-special-templates__item">
          <button className="create-special-templates__choose" type="button" disabled={templateBusy} aria-label={`选用动作模板 ${template.name}`}
            onClick={() => {
            setTemplateBusy(true);
            void freezeToolTemplate(template.video, template.name, true).then(drive => { set({ drive }); close(); })
              .catch(error => toast.error("无法加载动作模板", { description: backendErrorMessage(error) }))
              .finally(() => setTemplateBusy(false));
          }}>
            <img alt="" src={template.cover} />
            <span>{template.name}</span>
          </button>
          <span className="create-special-templates__duration">{template.duration}</span>
          <button className="create-special-templates__play" type="button" aria-label={`预览动作模板 ${template.name}`}
            onClick={() => setTemplatePreview(template)}><Play size={12} fill="currentColor" /></button>
        </div>)}
      </div>
    </>)}
    {picker("duration", durationRef, 336, <>
      <div className="create-popover__title">选择音乐生成时长</div>
      <button type="button" role="switch" aria-label="智能时长" aria-checked={draft.duration === null} className="create-special-switch"
        onClick={() => set({ duration: draft.duration === null ? duration : null })}><span />智能时长</button>
      <div className="create-special-duration">
        <input type="range" min={1} max={360} aria-label="时长" disabled={draft.duration === null} value={duration}
          onChange={event => setSeconds(Number(event.target.value))} />
        <div>{DURATION_TICKS.map(tick => <button key={tick} type="button" disabled={draft.duration === null}
          onClick={() => setSeconds(tick)}>{tick}</button>)}</div>
        <label><input aria-label="时长秒数" type="number" min={1} max={360} value={duration} disabled={draft.duration === null}
          onChange={event => setSeconds(Number(event.target.value))} /> s</label>
      </div>
    </>)}
    {picker("styles", stylesRef, 420, <div className="create-special-styles">
      {MUSIC_STYLES.filter(([category]) => !instrumental || category !== "人声风格").map(([category, styles]) => <div key={category}>
        <div className="create-popover__title">{category}</div>
        <div>{styles.map(style => <button key={style} type="button" aria-pressed={draft.styles.includes(style)} onClick={() =>
          set({ styles: draft.styles.includes(style) ? draft.styles.filter(item => item !== style) : [...draft.styles, style] })}>
          <Music2 size={12} />{style}</button>)}</div>
      </div>)}
    </div>)}
    {providerVoices ? <CreatePopover open={panel === "voice"} anchorRef={voiceRef} minWidth={280} preferAbove={!inline}
      ariaLabel="供应商音色" className="create-popover create-special-popover" onClose={close}>
      <button type="button" onClick={() => { set({ voice: null }); close(); }}>使用默认音色</button>
      {doubao ? <label>豆包音色 ID<input aria-label="豆包音色 ID" value={draft.voice?.id ?? ""} placeholder="Vivi 2.0"
        onChange={event => { const id = event.target.value; set({ voice: id && voiceModel?.providerId ?
          { id, name: id, description: "", providerId: voiceModel.providerId } : null }); }} /></label>
        : voiceOptions.isLoading ? <span className="create-special-empty">正在获取供应商音色…</span>
        : voiceOptions.isError ? <span role="alert">{backendErrorMessage(voiceOptions.error)}</span>
        : voiceOptions.data?.map(item => <button type="button" key={item.id} onClick={() => useVoice({
          id: item.id, name: item.name, description: item.description ?? "", providerId: item.providerId,
        })}>{item.name}</button>)}
    </CreatePopover> : <CreateVoicePicker anchorRef={voiceRef} open={panel === "voice"} inline={inline} voice={draft.voice} onSelect={useVoice} onClose={close} />}
    {templatePreview && <ActionTemplatePreview template={templatePreview} onClose={() => {
      setTemplatePreview(null);
      setPanel("templates");
    }} />}
  </div>;
}
