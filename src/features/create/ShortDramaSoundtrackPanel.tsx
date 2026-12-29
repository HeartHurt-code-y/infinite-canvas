import { useEffect, useLayoutEffect, useRef, useState, type CSSProperties, type FormEvent, type RefObject } from "react";
import { AudioLines, ArrowUp, ChevronDown, Maximize2, Minimize2, Plus, Sparkles, X } from "lucide-react";
import { backendErrorMessage, inferMediaKindFromName, pickLocalMediaFiles } from "../../lib/backend";
import { soundtrackSampleRates, type SoundtrackSampleRate } from "./shortDramaSoundtrack";
import type { ScoreModel } from "./shortDramaSeedAudio";
import type { CreateReference } from "./useCreateSession";

const sampleLabel = (rate: number) => `${rate / 1000}kHz`;
export type SoundtrackPanelMode = "生成配乐" | "生成音频";
export interface SoundtrackComposerDraft {
  description: string;
  sampleRate: SoundtrackSampleRate;
  references: readonly CreateReference[];
  model: ScoreModel;
  modelKey?: string | undefined;
}

export function ShortDramaSoundtrackPanel({ mode, anchor, draft, onDraftChange, busy, onGenerate, onClose, episodeResources, seedModels }: {
  mode: SoundtrackPanelMode | undefined;
  anchor: RefObject<HTMLButtonElement | null>;
  draft: SoundtrackComposerDraft;
  onDraftChange: (patch: Partial<SoundtrackComposerDraft>) => void;
  busy: boolean;
  onGenerate: (draft: SoundtrackComposerDraft) => void;
  onClose: () => void;
  episodeResources: readonly string[];
  seedModels: readonly { key: string; providerName: string }[];
}) {
  const { description: describe, sampleRate, references, model } = draft;
  const seed = model === "seedAudio";
  const seedModel = draft.modelKey ? seedModels.find(item => item.key === draft.modelKey) : seedModels[0];
  const seedProvider = seedModel?.providerName;
  const audioCount = references.filter(reference => reference.mediaType === "audio").length;
  const imageCount = references.filter(reference => reference.mediaType === "image").length;
  const signalIssue = seed && (audioCount > 3 || imageCount > 1 || (audioCount > 0 && imageCount > 0))
    ? "Seed Audio 1.0 支持最多 3 段参考音频，或 1 张参考图片。" : "";
  const canSend = !!describe.trim() && !busy && !signalIssue && (!seed || !!seedProvider);
  const [menu, setMenu] = useState<"model" | "sample" | "sources">();
  const [query, setQuery] = useState("");
  const [expanded, setExpanded] = useState(false);
  const [localError, setLocalError] = useState("");
  const [position, setPosition] = useState<{ left: number; bottom: number }>();
  const field = useRef<HTMLTextAreaElement>(null);
  const element = useRef<HTMLDivElement>(null);
  const expandedDialog = useRef<HTMLDialogElement>(null);
  const isOpen = !!mode;
  const candidates = [...new Set([...episodeResources, ...references.map(reference => reference.name)])]
    .filter(name => name.toLocaleLowerCase().includes(query.toLocaleLowerCase())).slice(0, 12);

  useLayoutEffect(() => {
    if (!isOpen || expanded) return;
    let stop: (() => void) | undefined;
    const start = requestAnimationFrame(() => {
      const button = anchor.current;
      const panel = element.current;
      const sequence = panel?.parentElement;
      if (!button || !panel || !sequence) return;
      const place = () => {
        const dock = sequence.getBoundingClientRect();
        const bounds = button.getBoundingClientRect();
        const width = panel.getBoundingClientRect().width;
        const left = Math.max(1, Math.min(bounds.left - dock.left - sequence.clientLeft, sequence.clientWidth - width - 2));
        const bottom = dock.bottom - sequence.clientTop - bounds.top + 4;
        setPosition(current => current?.left === left && current.bottom === bottom ? current : { left, bottom });
      };
      place();
      const observer = new ResizeObserver(place);
      observer.observe(sequence); observer.observe(button); observer.observe(panel);
      window.addEventListener("resize", place);
      stop = () => { observer.disconnect(); window.removeEventListener("resize", place); };
    });
    return () => { cancelAnimationFrame(start); stop?.(); };
  }, [anchor, expanded, isOpen]);

  useEffect(() => {
    if (!isOpen) return;
    if (expanded && !expandedDialog.current?.open) expandedDialog.current?.showModal();
    field.current?.focus({ preventScroll: true });
  }, [expanded, isOpen]);

  useEffect(() => {
    if (!isOpen || expanded) return;
    function outside(event: PointerEvent) {
      const target = event.target;
      if (!(target instanceof Element) || anchor.current?.contains(target)) return;
      if (!element.current?.contains(target)) { setMenu(undefined); onClose(); }
      else if (!target.closest(".drama-score-panel__control, .drama-score-panel__source-menu, textarea")) setMenu(undefined);
    }
    document.addEventListener("pointerdown", outside, true);
    return () => document.removeEventListener("pointerdown", outside, true);
  }, [anchor, expanded, isOpen, onClose]);

  async function addSources() {
    setLocalError("");
    try {
      const files = await pickLocalMediaFiles(seed ? ["audio", "image"] : ["audio", "image", "video"], { title: "上传参考素材" });
      const next = new Map(references.map(reference => [reference.path, reference]));
        for (const path of files) {
          const mediaType = inferMediaKindFromName(path);
          if (!mediaType || next.size >= 6) continue;
          next.set(path, { kind: "local_file", name: path.split(/[\\/]/).pop() ?? path, mediaType, path });
        }
      onDraftChange({ references: [...next.values()] });
    } catch (error) { setLocalError(backendErrorMessage(error)); }
  }

  function send(event?: FormEvent) {
    event?.preventDefault();
    if (!canSend) return;
    setMenu(undefined);
    onGenerate({ ...draft, description: describe.trim(), modelKey: seed ? seedModel?.key : undefined });
  }

  function close() {
    setMenu(undefined);
    setExpanded(false);
    onClose();
    anchor.current?.focus({ preventScroll: true });
  }

  if (!mode) return null;
  const composer = <div ref={element} role={expanded ? undefined : "dialog"} aria-label={expanded ? undefined : mode}
    className="drama-score-panel" data-expanded={expanded || undefined}
    style={position && !expanded ? { "--score-left": `${position.left}px`, "--score-bottom": `${position.bottom}px` } as CSSProperties : undefined}
    onKeyDown={event => {
      if (event.nativeEvent.isComposing || event.keyCode === 229) return;
      if (event.key === "Escape") {
        event.preventDefault(); event.stopPropagation();
        if (menu) setMenu(undefined);
        else if (expanded) setExpanded(false);
        else close();
      }
      if (event.key === "Enter" && (event.ctrlKey || event.metaKey)) { event.preventDefault(); send(); }
      if (menu && (event.key === "ArrowDown" || event.key === "ArrowUp")) {
        const choices = [...event.currentTarget.querySelectorAll<HTMLButtonElement>(".drama-score-panel__options button, .drama-score-panel__source-menu button")];
        if (!choices.length) return;
        event.preventDefault();
        const delta = event.key === "ArrowDown" ? 1 : -1;
        const selected = choices.indexOf(document.activeElement as HTMLButtonElement);
        choices[selected < 0 ? (delta > 0 ? 0 : choices.length - 1) : (selected + delta + choices.length) % choices.length]?.focus();
      }
    }}>
    <header>{!expanded ? <h2>{mode}</h2> : <span />}
      {expanded ? <button type="button" aria-label="退出全屏预览" onClick={() => { setMenu(undefined); setExpanded(false); }}><Minimize2 size={15} /></button>
        : <button type="button" aria-label="关闭" onClick={close}><X size={15} /></button>}
    </header>
    <form onSubmit={send}>
      <div className="drama-score-panel__description">
        {references.length ? <div className="drama-score-panel__references">{references.map(item => <button type="button" key={item.path}
          aria-label={`移除参考 ${item.name}`} disabled={!!busy} onClick={() => onDraftChange({ references: references.filter(reference => reference !== item) })}>{item.name}<X size={12} /></button>)}</div> : null}
        <textarea ref={field} aria-label="音乐风格、情绪、节奏" value={describe} maxLength={2000} disabled={!!busy}
          placeholder={mode === "生成配乐" ? "描述音乐风格、情绪、节奏，@引用素材..." : "输入音色描述，@引用素材..."}
          onChange={event => {
            onDraftChange({ description: event.target.value });
            const match = /[@＠]([^\s@＠]*)$/u.exec(event.target.value.slice(0, event.target.selectionStart));
            setQuery(match?.[1] ?? "");
            setMenu(match ? "sources" : undefined);
          }} />
        {!expanded ? <button type="button" aria-label="全屏预览" className="drama-score-panel__expand"
          onClick={() => { setMenu(undefined); setExpanded(true); }}><Maximize2 size={14} /></button> : null}
        {menu === "sources" && candidates.length ? <div className="drama-score-panel__source-menu" role="group" aria-label="引用素材">
          {candidates.map(name => <button type="button" key={name}
            onMouseDown={event => event.preventDefault()} onClick={() => {
              const caret = field.current?.selectionStart ?? describe.length;
              const prefix = describe.slice(0, caret).replace(/[@＠][^\s@＠]*$/u, `@${name} `);
              onDraftChange({ description: prefix + describe.slice(caret) }); setMenu(undefined);
              requestAnimationFrame(() => { field.current?.focus(); field.current?.setSelectionRange(prefix.length, prefix.length); });
            }}>{name}</button>)}
        </div> : null}
      </div>
      <div className="drama-score-panel__actions">
        <button type="button" aria-label="上传参考素材" disabled={!!busy} onClick={() => void addSources()}><Plus size={16} /></button>
        <div className="drama-score-panel__control">
          <button type="button" disabled={!!busy} aria-expanded={menu === "model"} onClick={() => setMenu(menu === "model" ? undefined : "model")}>
            <AudioLines size={14} />{seed ? "SeedAudio 1.0" : "标准生成"}<ChevronDown size={13} /></button>
          {menu === "model" ? <div className="drama-score-panel__options drama-score-panel__models" role="dialog" aria-label="模型选择">
            {seedModels.map(item => <button type="button" key={item.key} aria-pressed={seed && item.key === seedModel?.key}
              onClick={() => { onDraftChange({ model: "seedAudio", modelKey: item.key }); setMenu(undefined); field.current?.focus(); }}>
              <strong>SeedAudio 1.0</strong><small>{item.providerName}</small>
            </button>)}
            {seedModels.length === 0 && <button type="button" disabled>
              <strong>SeedAudio 1.0</strong><small>请先配置支持该模型的供应商</small>
            </button>}
            <button type="button" aria-pressed={!seed}
              onClick={() => { onDraftChange({ model: "standard", modelKey: undefined }); setMenu(undefined); field.current?.focus(); }}>
              <strong>标准生成</strong><small>使用本机生成贴合分镜节奏的配乐</small>
            </button>
          </div> : null}
        </div>
        <div className="drama-score-panel__control">
          <button type="button" aria-label="采样率" aria-expanded={menu === "sample"} disabled={!!busy}
            onClick={() => setMenu(menu === "sample" ? undefined : "sample")}>{sampleLabel(sampleRate)}<ChevronDown size={13} /></button>
          {menu === "sample" ? <div className="drama-score-panel__options" role="menu" aria-label="采样率">
            {soundtrackSampleRates.map(rate => <button key={rate} type="button" role="menuitemradio" aria-checked={sampleRate === rate}
              onClick={() => { onDraftChange({ sampleRate: rate }); setMenu(undefined); field.current?.focus(); }}>{sampleLabel(rate)}</button>)}
          </div> : null}
        </div>
        <span className="drama-score-panel__price" data-tooltip={seedProvider && seed ? "生成费用由当前供应商结算" : undefined}>
          <Sparkles size={13} />{seed ? seedProvider ?? "需配置供应商" : "本机"}</span>
        <button className="drama-score-panel__send" type="submit" aria-label="Enter 换行，Ctrl + Enter 发送"
          disabled={!canSend}><ArrowUp size={17} /></button>
      </div>
    </form>
    {localError || signalIssue ? <p role="alert">{localError || signalIssue}</p> : null}
  </div>;
  return expanded ? <dialog ref={expandedDialog} aria-label={mode} aria-modal="true" className="drama-score-fullscreen"
    onCancel={event => { event.preventDefault(); setExpanded(false); }}>{composer}</dialog> : composer;
}
