import { ChevronLeft, ChevronRight, Disc3, List, Pause, Play, Search, X } from "lucide-react";
import { useEffect, useId, useRef, useState } from "react";
import { createPortal } from "react-dom";
import * as v from "valibot";
import { ErrorAlert } from "../../components/ErrorAlert";
import { useModalFocusTrap } from "../../components/useModalFocusTrap";
import { invokeDesktop } from "../../lib/ipc";
import { localBase64AssetClient, type LocalBase64AssetRecord } from "../../lib/backend";
import { toMediaProxyUrl } from "../../lib/mediaProxy";
import type { AudioVoiceChoice } from "./audioStudio";

const SAVED_VOICES = "canvas-audio-local-voices-v1";
const PAGE_SIZE = 12;
const providerVoiceSchema = v.object({
  id: v.string(), name: v.string(), description: v.nullable(v.string()),
  previewUrl: v.nullable(v.string()), category: v.nullable(v.string()),
});
const localVoiceSchema = v.object({
  id: v.string(), name: v.string(), assetId: v.string(), previewUrl: v.string(),
});

export async function listAudioProviderVoices(providerConnectionId: string, modelDefinitionId: string) {
  const list = await invokeDesktop("list_canvas_provider_voices", v.array(providerVoiceSchema), {
    providerConnectionId, modelDefinitionId,
  });
  return list.map(item => ({
    id: item.id, name: item.name, providerId: providerConnectionId,
    description: item.description ?? undefined, previewUrl: item.previewUrl ?? undefined,
    category: item.category,
  }));
}

export function savedAudioVoices(): AudioVoiceChoice[] {
  try {
    return v.parse(v.array(localVoiceSchema), JSON.parse(localStorage.getItem(SAVED_VOICES) ?? "[]"));
  } catch {
    return [];
  }
}

export async function saveAudioVoice(localPath: string, name: string) {
  const record = await localBase64AssetClient.importAsset({ localPath, name });
  rememberSavedAudioVoice(record);
}

export function rememberSavedAudioVoice(record: LocalBase64AssetRecord) {
  if (record.mediaType !== "audio") throw new Error("请选择一段可试听的音频。");
  const voice = { id: record.id, assetId: record.id, name: record.name, previewUrl: record.previewUrl };
  const items = savedAudioVoices().filter(item => item.assetId !== record.id);
  localStorage.setItem(SAVED_VOICES, JSON.stringify([voice, ...items]));
}

export const SEED_AUDIO_VOICE_STYLES: readonly AudioVoiceChoice[] = [
  ["清澈少年", "清透干净、少气声的少年男声"],
  ["阳光运动系", "明亮有力量、胸腔共鸣的青年男声"],
  ["羞涩学弟", "柔和的中高音，带轻微气声"],
  ["倔强少年", "紧实清亮、略有颗粒感的少年男声"],
  ["清冷学长", "清冷利落、少气声的青年男声"],
  ["温润公子", "圆润温和、有书卷气的男声"],
  ["慵懒邻家", "松弛、略带气声的中低音男声"],
  ["痞帅青年", "明亮中低音，轻微沙感"],
  ["磁性低音", "浑厚、胸腔共鸣明显的低音"],
  ["沉稳精英", "清晰克制、有质感的成熟男声"],
  ["清亮少女", "明亮轻快、发音清晰的少女声"],
  ["温柔旁白", "温柔沉静、吐字清楚的成年女声"],
  ["干练女声", "音色利落、节奏清晰的成熟女声"],
  ["亲切姐姐", "自然亲切、温暖有笑意的女声"],
  ["醇厚长者", "从容、低沉、有岁月感的男声"],
  ["轻柔童话", "柔软通透、略带气声的讲述声"],
].map(([name, direction], index) => ({ id: `direction:${index}`, name: name!, description: direction, direction }));

export function CanvasAudioLibrary({
  title, items, mine, selected, max, loading, error, customLabel, customProviderId, onClose, onConfirm,
}: {
  readonly title: string;
  readonly items: readonly AudioVoiceChoice[];
  readonly mine?: readonly AudioVoiceChoice[] | undefined;
  readonly selected: readonly AudioVoiceChoice[];
  readonly max: number;
  readonly loading?: boolean | undefined;
  readonly error?: unknown;
  readonly customLabel?: string | undefined;
  readonly customProviderId?: string | undefined;
  readonly onClose: () => void;
  readonly onConfirm: (selection: readonly AudioVoiceChoice[]) => void;
}) {
  const titleId = useId();
  const closeRef = useRef<HTMLButtonElement>(null);
  const trap = useModalFocusTrap({ active: true, initialFocusRef: closeRef, onEscape: onClose });
  const [selection, setSelection] = useState(selected);
  const [source, setSource] = useState<"library" | "mine">("library");
  const [query, setQuery] = useState("");
  const [view, setView] = useState<"cards" | "records">("cards");
  const [page, setPage] = useState(0);
  const [custom, setCustom] = useState("");
  const [playing, setPlaying] = useState<string | null>(null);
  const [playError, setPlayError] = useState<unknown>(null);
  const player = useRef<HTMLAudioElement>(null);
  const scroll = useRef<HTMLDivElement>(null);
  const filter = query.trim().toLocaleLowerCase();
  const results = (source === "mine" ? mine ?? [] : items).filter(item =>
    !filter || [item.name, item.description ?? ""].some(value => value.toLocaleLowerCase().includes(filter)));
  const pages = Math.max(1, Math.ceil(results.length / PAGE_SIZE));
  const currentPage = Math.min(page, pages - 1);
  const noun = title === "音乐风格" ? "风格" : "音色";

  const stopPreview = () => {
    if (player.current) {
      player.current.pause();
      player.current.removeAttribute("src");
      player.current.load();
    }
    setPlaying(null);
  };
  useEffect(() => {
    const audio = player.current;
    return () => { audio?.pause(); };
  }, []);
  const browse = (nextPage: number) => {
    setPage(nextPage);
    scroll.current?.scrollTo({ top: 0 });
    stopPreview();
  };
  const toggle = (item: AudioVoiceChoice) => setSelection(previous => {
    if (previous.some(value => value.id === item.id)) return previous.filter(value => value.id !== item.id);
    if (max === 1) return [item];
    return previous.length < max ? [...previous, item] : previous;
  });
  const preview = async (item: AudioVoiceChoice) => {
    const audio = player.current;
    if (!audio || !item.previewUrl) return;
    setPlayError(null);
    if (playing === item.id) { stopPreview(); return; }
    const url = toMediaProxyUrl(item.previewUrl) ?? item.previewUrl;
    audio.src = url;
    setPlaying(item.id);
    try { await audio.play(); } catch (failure) {
      if (audio.getAttribute("src") !== url) return;
      setPlayError(failure);
      setPlaying(null);
    }
  };

  return createPortal(
    <div className="canvas-audio-library-backdrop" onPointerDown={event => {
      event.stopPropagation();
      if (event.target === event.currentTarget) onClose();
    }}>
      <section className="canvas-audio-library" ref={trap.ref} {...trap.containerProps}
        role="dialog" aria-modal="true" aria-labelledby={titleId}>
        <header>
          <h2 id={titleId}>{title}</h2>
          <button ref={closeRef} type="button" aria-label={`关闭${title}选择`} onClick={onClose}><X size={16} /></button>
        </header>
        <div className="canvas-audio-library__toolbar">
          {mine ? <div className="canvas-audio-library__sources" role="tablist" aria-label="音色来源">
            <button type="button" role="tab" aria-selected={source === "library"} onClick={() => { setSource("library"); browse(0); }}>音色库</button>
            <button type="button" role="tab" aria-selected={source === "mine"} onClick={() => { setSource("mine"); browse(0); }}>我的音色</button>
          </div> : null}
          <label className="canvas-audio-library__search"><Search size={14} /><input
            aria-label={`搜索${noun}`} placeholder="搜索" value={query} onChange={event => { setQuery(event.target.value); browse(0); }} /></label>
          <div className="canvas-audio-library__view" role="group" aria-label="展示形式">
            <button type="button" aria-label="唱片视图" aria-pressed={view === "records"} onClick={() => setView("records")}><Disc3 size={16} /></button>
            <button type="button" aria-label="卡片视图" aria-pressed={view === "cards"} onClick={() => setView("cards")}><List size={16} /></button>
          </div>
        </div>
        {error ? <ErrorAlert error={error} variant="inline" hint="检查当前供应商连接和音色库权限。" /> : null}
        {playError ? <ErrorAlert error={playError} variant="inline" hint="请尝试其他音色，或检查素材是否仍存在。" /> : null}
        <div ref={scroll} className="canvas-audio-library__results" data-view={view}>
          {loading ? <p role="status">加载中…</p> : results.length === 0 ?
            <p role="status">{source === "mine" && !query ? "暂无音色，可将音频产物保存至我的音色。" : "没有匹配的选项"}</p> : null}
          {results.slice(currentPage * PAGE_SIZE, (currentPage + 1) * PAGE_SIZE).map((item, index) => {
            const checked = selection.some(value => value.id === item.id);
            const unavailable = !checked && max > 1 && selection.length >= max;
            return <article key={item.id} className="canvas-audio-library__item" data-selected={checked} data-color={index % 5}>
              <button className="canvas-audio-library__choose" type="button" aria-label={`选择 ${item.name}`}
                aria-pressed={checked} disabled={unavailable} onClick={() => toggle(item)}>
                <span className="canvas-audio-library__cover"><Disc3 size={18} /></span>
                <span><strong>{item.name}</strong><small>{item.description ?? "参考音色"}</small></span>
              </button>
              {noun === "音色" ? <div className="canvas-audio-library__preview">
                <button type="button" disabled={!item.previewUrl} onClick={() => { void preview(item); }}
                  aria-label={`${playing === item.id ? "暂停" : "播放"} ${item.name}`}
                  data-tooltip={item.previewUrl ? undefined : "此项使用音色描述，暂无固定试听样本"}>
                  {playing === item.id ? <Pause size={12} /> : <Play size={12} />}
                </button>
                <span>{item.previewUrl ? "试听" : "音色描述"}</span>
              </div> : null}
            </article>;
          })}
        </div>
        {customLabel && source === "library" ? <form className="canvas-audio-library__custom" onSubmit={event => {
          event.preventDefault();
          const id = custom.trim();
          if (!id || selection.some(item => item.id === id) || (max > 1 && selection.length >= max)) return;
          toggle({ id, name: id, providerId: customProviderId, description: customLabel });
          setCustom("");
        }}>
          <input aria-label={customLabel} placeholder={customLabel} value={custom} onChange={event => setCustom(event.target.value)} />
          <button type="submit" disabled={!custom.trim() || (max > 1 && selection.length >= max)}>添加</button>
        </form> : null}
        {pages > 1 ? <nav className="canvas-audio-library__pages" aria-label={`${title}页码`}>
          <button type="button" aria-label="上一页" disabled={currentPage === 0} onClick={() => browse(currentPage - 1)}><ChevronLeft size={14} /></button>
          {Array.from({ length: pages }, (_, index) => <button type="button" key={index} aria-current={index === currentPage ? "page" : undefined}
            onClick={() => browse(index)}>{index + 1}</button>)}
          <button type="button" aria-label="下一页" disabled={currentPage === pages - 1} onClick={() => browse(currentPage + 1)}><ChevronRight size={14} /></button>
        </nav> : null}
        <footer>
          <span>最多可选择 {max} 个{noun}</span>
          <span>已选 {selection.length} 个</span>
          {selection.length ? <button type="button" onClick={() => setSelection([])}>清空</button> : null}
          <button className="canvas-audio-library__confirm" type="button" onClick={() => onConfirm(selection)}>确认</button>
        </footer>
        <audio ref={player} hidden onEnded={() => setPlaying(null)} />
      </section>
    </div>, document.body,
  );
}
