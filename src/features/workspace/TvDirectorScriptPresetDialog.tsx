import { useId, useRef, useState, type MouseEvent } from "react";
import { CalendarRange, Clapperboard, Image, Landmark, Sparkles, UsersRound } from "lucide-react";
import { createPortal } from "react-dom";
import { ErrorAlert } from "../../components/ErrorAlert";
import { useModalFocusTrap } from "../../components/useModalFocusTrap";
import { pickPromptMultimodalFiles, type PickedPromptMaterial } from "../../lib/backend";
import { useFloatingLayerAnchor } from "../create/useFloatingLayerAnchor";
import { LibTVMediaIcon } from "./LibTVMediaIcon";
import { TvDirectorScriptGenre } from "./TvDirectorScriptGenre";
import {
  DIRECTOR_SCRIPT_CATALOG as catalog, type DirectorHotPreset, type DirectorScriptSettings,
} from "./tvDirector";
import "./TvDirectorScriptPresetDialog.css";

export interface DirectorPresetDraft {
  readonly presetKey: string | null;
  readonly genreKey: string;
  readonly fusionKey: string;
  readonly customGenre: string;
  readonly customFusion: string;
  readonly fields: Readonly<Record<string, readonly string[]>>;
  readonly episodes: string;
  readonly structure: string;
  readonly customStyle: string;
  readonly styleImage: PickedPromptMaterial | null;
}

const emptyPreset: DirectorPresetDraft = {
  presetKey: null, genreKey: catalog.genres[0]!.key, fusionKey: "", customGenre: "", customFusion: "",
  fields: {}, episodes: String(catalog.episodes.default), structure: "", customStyle: "", styleImage: null,
};

const fieldIcons: Readonly<Record<string, typeof UsersRound>> = {
  audience: UsersRound, characters: Clapperboard, era: Landmark, highlights: Sparkles, visualStyle: Image,
};

function fromHotPreset(preset: DirectorHotPreset): DirectorPresetDraft {
  return {
    ...emptyPreset, presetKey: preset.key, genreKey: preset.genreKey, fusionKey: preset.fusionGenreKey ?? "",
    fields: Object.fromEntries(catalog.fields.map(field => [
      field.fieldKey, (preset.fields[field.fieldKey] ?? []).slice(0, field.maxSelect),
    ])),
    episodes: preset.episodes == null ? "" : String(preset.episodes),
    structure: preset.structure ?? "",
  };
}

export function TvDirectorScriptPresetDialog({ initial, onClose, onConfirm }: {
  readonly initial: DirectorPresetDraft | null;
  readonly onClose: () => void;
  readonly onConfirm: (value: DirectorPresetDraft, settings: DirectorScriptSettings, prefill: string | undefined) => void;
}) {
  const titleId = useId();
  const optionsId = useId();
  const closeButton = useRef<HTMLButtonElement>(null);
  const fieldAnchor = useRef<HTMLButtonElement>(null);
  const [value, setValue] = useState(() => initial ?? emptyPreset);
  const [showHot, setShowHot] = useState(true);
  const [fieldOpen, setFieldOpen] = useState<string | null>(null);
  const [query, setQuery] = useState("");
  const [picking, setPicking] = useState(false);
  const [error, setError] = useState<unknown>(null);

  const genre = catalog.genres.find(option => option.key === value.genreKey);
  const fusion = catalog.genres.find(option => option.key === value.fusionKey);
  const field = catalog.fields.find(item => item.fieldKey === fieldOpen);
  const isStyleField = field?.variant === "image";
  const optionsWidth = isStyleField ? 412 : fieldOpen === "episodes" ? 372 : 344;
  const layer = useFloatingLayerAnchor<HTMLDivElement>({
    open: fieldOpen != null, anchorRef: fieldAnchor, align: "center", preferAbove: true, fitContent: true,
    minWidth: optionsWidth, maxWidth: optionsWidth, maxHeight: 400,
  });
  const trap = useModalFocusTrap({
    active: true, initialFocusRef: closeButton,
    onEscape: () => {
      if (!fieldOpen) return onClose();
      setFieldOpen(null);
      fieldAnchor.current?.focus({ preventScroll: true });
    },
  });
  const selectedStructure = catalog.structure.options.find(option => option.key === value.structure)?.name;
  const visibleOptions = field?.options.filter(option =>
    option.freeInput || option.name.toLocaleLowerCase().includes(query.trim().toLocaleLowerCase())) ?? [];

  function patch(next: Partial<DirectorPresetDraft>) {
    setValue(previous => ({ ...previous, ...next }));
    if (error) setError(null);
  }

  function choosePreset(preset: DirectorHotPreset) {
    setValue(fromHotPreset(preset));
    setFieldOpen(null);
    setError(null);
  }

  function toggleField(event: MouseEvent<HTMLButtonElement>, key: string) {
    fieldAnchor.current = event.currentTarget;
    const opening = fieldOpen !== key;
    setFieldOpen(opening ? key : null);
    setQuery("");
    if (opening && event.detail === 0) {
      requestAnimationFrame(() => layer.ref.current?.querySelector<HTMLElement>("input, button")?.focus({ preventScroll: true }));
    }
  }

  function fieldButton(key: string, label: string, summary: string, Icon: typeof UsersRound, filled: boolean) {
    return <button key={key} type="button" className="director-preset__field" data-filled={filled}
      aria-expanded={fieldOpen === key} aria-controls={fieldOpen === key ? optionsId : undefined}
      onClick={event => toggleField(event, key)}>
      <span className="director-preset__field-icon"><Icon size={24} strokeWidth={1.5} aria-hidden="true" /></span>
      <span className="director-preset__field-summary"><span>{label}</span><strong>{summary}</strong></span>
    </button>;
  }

  async function pickStyleImage() {
    if (picking) return;
    setPicking(true);
    setError(null);
    try {
      const [image] = await pickPromptMultimodalFiles({ kinds: ["image"], title: "上传风格参考图" });
      if (image) setValue(previous => ({ ...previous, styleImage: image, fields: { ...previous.fields, visualStyle: ["custom"] } }));
    } catch (failure) {
      setError(failure);
    } finally {
      setPicking(false);
    }
  }

  function confirm() {
    const genreName = genre?.freeInput ? value.customGenre.trim() : genre?.name;
    const fusionName = fusion?.freeInput ? value.customFusion.trim() : fusion?.name;
    if (!genreName || (fusion && !fusionName)) {
      setError(new Error("请输入自定义题材。"));
      return;
    }
    const episodes = value.episodes === "" ? null : Number(value.episodes);
    if (episodes != null && (!Number.isInteger(episodes) || episodes < catalog.episodes.min || episodes > catalog.episodes.max)) {
      setError(new Error("请选择 " + catalog.episodes.min + " 至 " + catalog.episodes.max + " 集。"));
      return;
    }
    const useStyleImage = value.fields["visualStyle"]?.includes("custom") ? value.styleImage : null;
    const fields = catalog.fields.flatMap(item => {
      const selected = item.options.filter(option => value.fields[item.fieldKey]?.includes(option.key))
        .map(option => option.freeInput ? value.customStyle.trim() || (useStyleImage ? "参考附件中的风格图" : "") : option.name)
        .filter(Boolean);
      return selected.length ? [{ name: item.name, value: selected.join("、") }] : [];
    });
    onConfirm({ ...value, styleImage: useStyleImage }, {
      genre: fusionName ? genreName + " + " + fusionName : genreName,
      fields, episodes, structure: selectedStructure ?? null,
    }, catalog.hotPresets.find(preset => preset.key === value.presetKey)?.prompt);
  }

  return createPortal(
    <div className="director-preset-backdrop" onPointerDown={event => { if (event.target === event.currentTarget) onClose(); }}>
      <div ref={trap.ref} {...trap.containerProps} role="dialog" aria-modal="true" aria-labelledby={titleId}
        className="director-preset" data-show-hot={showHot}
        onPointerDown={event => {
          if (fieldOpen && event.target instanceof Element &&
              !event.target.closest(".director-preset__options, .director-preset__field")) setFieldOpen(null);
        }}>
        {showHot ? <section className="director-preset__hot" aria-label="爆款预设 Top 8">
          <h3>爆款预设 Top {catalog.hotPresets.length}</h3>
          <div className="director-preset__ranking">
            {catalog.hotPresets.map((preset, index) => {
              const cover = index < 3 ? preset.coverUrl ?? catalog.genres.find(item => item.key === preset.genreKey)?.coverUrl : undefined;
              return <button key={preset.key} type="button" data-director-preset={preset.key} aria-pressed={preset.key === value.presetKey}
                onClick={() => choosePreset(preset)}>
                {cover ? <img src={cover} alt="" draggable={false} /> : null}
                <span className="director-preset__rank">{index + 1}</span><span>{preset.name}</span>
              </button>;
            })}
          </div>
        </section> : null}
        <section className="director-preset__settings" aria-label="剧本设定器">
          <header>
            <h2 id={titleId}>剧本设定器</h2>
            <button ref={closeButton} type="button" className="director-preset__close"
              aria-label="关闭剧本设定器" data-tooltip="关闭剧本设定器" onClick={onClose}>
              <LibTVMediaIcon name="close" size={16} />
            </button>
          </header>
          <div className="director-preset__body">
            <div className="director-preset__content">
              <TvDirectorScriptGenre genre={genre} fusion={fusion} customGenre={value.customGenre} customFusion={value.customFusion}
                onGenre={genreKey => patch({ genreKey })} onFusion={fusionKey => patch(fusionKey ? { fusionKey } : { fusionKey, customFusion: "" })}
                onCustomGenre={customGenre => patch({ customGenre })} onCustomFusion={customFusion => patch({ customFusion })} />
              <div className="director-preset__fields">
                {catalog.fields.map(item => {
                  const names = item.options.filter(option => value.fields[item.fieldKey]?.includes(option.key))
                    .map(option => option.freeInput ? value.customStyle.trim() || option.name : option.name);
                  return fieldButton(item.fieldKey, item.name, names.join("、") || "自动", fieldIcons[item.fieldKey] ?? Sparkles, names.length > 0);
                })}
                {fieldButton("episodes", catalog.structure.name,
                  [value.episodes ? value.episodes + " 集" : "", selectedStructure].filter(Boolean).join(" · ") || "自动",
                  CalendarRange, Boolean(value.episodes || selectedStructure))}
              </div>
            </div>
          </div>
          {error ? <div className="director-preset__error"><ErrorAlert error={error} variant="inline" /></div> : null}
          <footer>
            <button type="button" role="switch" className="director-preset__switch" aria-checked={showHot} onClick={() => setShowHot(!showHot)}>
              <span aria-hidden="true" />展示爆款预设
            </button>
            <div>
              <button type="button" className="director-preset__cancel" onClick={onClose}>取消</button>
              <button type="button" className="director-preset__confirm" disabled={picking} onClick={confirm}>确认</button>
            </div>
          </footer>
        </section>
        {fieldOpen ? <div id={optionsId} ref={layer.ref} className="director-preset__options"
          role="group" aria-label={field?.name ?? catalog.structure.name}>
          {field ? <>
            <div className="director-preset__option-heading">
              <strong>{field.name}</strong><small>{field.maxSelect === 1 ? "单选" : `至多 ${field.maxSelect} 项`}</small>
            </div>
            {isStyleField ? <input aria-label="搜索画风" placeholder="搜索画风…" value={query} onChange={event => setQuery(event.target.value)} /> : null}
            <div className={isStyleField ? "director-preset__style-options" : "director-preset__option-list"}>
              {visibleOptions.map(option => {
                const selected = value.fields[field.fieldKey] ?? [];
                const pressed = selected.includes(option.key);
                return <button key={option.key} type="button" aria-pressed={pressed}
                  disabled={!pressed && field.maxSelect > 1 && selected.length >= field.maxSelect}
                  onClick={() => patch({ fields: { ...value.fields, [field.fieldKey]:
                    pressed ? selected.filter(key => key !== option.key) : field.maxSelect === 1 ? [option.key] : [...selected, option.key],
                  } })}>
                  {isStyleField ? <span className="director-preset__style-cover">
                    {option.coverUrl ? <img src={option.coverUrl} alt="" draggable={false} /> : <Image size={20} aria-hidden="true" />}
                  </span> : null}
                  <span>{option.name}</span>
                </button>;
              })}
              {!visibleOptions.length ? <small>没有匹配的选项</small> : null}
            </div>
            {isStyleField && value.fields["visualStyle"]?.includes("custom") ? <div className="director-preset__custom">
              <div>
                <button type="button" disabled={picking} onClick={() => void pickStyleImage()}>
                  <LibTVMediaIcon name="upload" size={16} />{value.styleImage?.displayName ?? "上传风格参考图"}
                </button>
                {value.styleImage ? <button type="button" onClick={() => patch({ styleImage: null })}>移除参考图</button> : null}
              </div>
              <textarea aria-label="自定义画风" placeholder="请输入你的想法…" value={value.customStyle}
                onChange={event => patch({ customStyle: event.target.value })} />
            </div> : null}
          </> : <>
            <strong>{catalog.episodes.name}</strong>
            <div className="director-preset__episodes">
              <input type="range" aria-label={catalog.episodes.name} min={catalog.episodes.min} max={catalog.episodes.max}
                step={catalog.episodes.step} value={value.episodes || catalog.episodes.min}
                onChange={event => patch({ episodes: event.target.value })} />
              <output>{value.episodes || catalog.episodes.min} 集</output>
            </div>
            <strong>{catalog.structure.name}</strong>
            <div className="director-preset__option-list">
              {catalog.structure.options.map(option => <button key={option.key} type="button"
                aria-pressed={value.structure === option.key}
                onClick={() => patch({ structure: value.structure === option.key ? "" : option.key })}>{option.name}</button>)}
            </div>
          </>}
        </div> : null}
      </div>
    </div>,
    document.body,
  );
}
