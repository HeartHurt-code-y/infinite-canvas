import { ListFilter, Pause, Play, Search, X } from "lucide-react";
import { useEffect, useRef, useState } from "react";
import { CanvasSelect } from "../../components/CanvasSelect";
import { ErrorAlert } from "../../components/ErrorAlert";
import { useEscapeHandler } from "../../components/escapeArbiter";
import type { AudioVoiceChoice } from "./audioStudio";
import { VOICE_AGES, VOICE_GENDERS } from "./characterStudioVoices";

export type CharacterVoice = AudioVoiceChoice & { readonly gender?: string; readonly language?: string; readonly accent?: string; readonly age?: string };

const PAGE_SIZE = 20;
const EMPTY_FILTER = { language: "", accent: "", gender: "", ages: [] as string[] };
const optionsFor = (values: readonly string[], label: string) => [{ value: "", label }, ...values.map(value => ({ value, label: value }))];

export function CharacterVoicePicker({ items, name, selected, disabled, onSelect }: {
  readonly items: readonly CharacterVoice[];
  readonly name: string;
  readonly selected?: string | undefined;
  readonly disabled: boolean;
  readonly onSelect: (item: CharacterVoice) => void;
}) {
  const [search, setSearch] = useState("");
  const [searchOpen, setSearchOpen] = useState(false);
  const [filters, setFilters] = useState(EMPTY_FILTER);
  const [draft, setDraft] = useState(EMPTY_FILTER);
  const [showFilters, setShowFilters] = useState(false);
  const [limit, setLimit] = useState(PAGE_SIZE);
  const [playing, setPlaying] = useState<string | null>(null);
  const [error, setError] = useState<unknown>(null);
  const player = useRef<HTMLAudioElement>(null);
  const scroller = useRef<HTMLDivElement>(null);
  const nextPage = useRef<HTMLButtonElement>(null);
  const filtersTrigger = useRef<HTMLButtonElement>(null);
  const languages = [...new Set(items.flatMap(item => item.language ? [item.language] : []))];
  const accents = [...new Set(items.flatMap(item => item.language === draft.language && item.accent ? [item.accent] : []))];
  const query = search.trim().toLocaleLowerCase();
  const visible = items.filter(item => (!filters.gender || item.gender === filters.gender) &&
    (!filters.language || item.language === filters.language) && (!filters.accent || item.accent === filters.accent) &&
    (!filters.ages.length || Boolean(item.age && filters.ages.includes(item.age))) &&
    `${item.name} ${item.description ?? ""}`.toLocaleLowerCase().includes(query));
  const hasMore = visible.length > limit;
  const filterApplied = Boolean(filters.language || filters.accent || filters.gender || filters.ages.length);
  const closeFilters = () => { setShowFilters(false); filtersTrigger.current?.focus(); };
  useEscapeHandler({ canHandle: () => true, handle: closeFilters }, showFilters);
  useEffect(() => {
    if (!hasMore || !nextPage.current || !scroller.current) return;
    const observer = new IntersectionObserver(entries => {
      if (entries.some(entry => entry.isIntersecting)) setLimit(previous => Math.max(previous, limit + PAGE_SIZE));
    }, { root: scroller.current });
    observer.observe(nextPage.current);
    return () => observer.disconnect();
  }, [hasMore, limit]);
  const resetPage = () => { setLimit(PAGE_SIZE); scroller.current?.scrollTo({ top: 0 }); };
  const toggleSample = async (item: CharacterVoice) => {
    if (!player.current || !item.previewUrl) return;
    const audio = player.current;
    setError(null);
    if (playing === item.id) { audio.pause(); setPlaying(null); return; }
    audio.src = item.previewUrl;
    setPlaying(item.id);
    try { await audio.play(); }
    catch (failure) {
      if (audio.getAttribute("src") !== item.previewUrl) return;
      setError(failure);
      setPlaying(null);
    }
  };
  return <>
    <div className="character-studio__voice-filters">
      {searchOpen ? <label><Search size={15} /><input autoFocus type="search" disabled={disabled} aria-label="搜索音色" value={search}
        onChange={event => { setSearch(event.currentTarget.value); resetPage(); }} placeholder="搜索音色" /></label> : null}
      <button type="button" aria-label={searchOpen ? "关闭搜索" : "搜索"} disabled={disabled} aria-expanded={searchOpen}
        onClick={() => { setSearchOpen(!searchOpen); if (searchOpen) { setSearch(""); resetPage(); } }}>
        {searchOpen ? <X size={14} /> : <Search size={15} />}
      </button>
      {languages.length ? <button ref={filtersTrigger} type="button" aria-label="筛选音色" aria-expanded={showFilters} data-active={filterApplied}
        data-tooltip="筛选音色" disabled={disabled} onClick={() => { setDraft(filters); setShowFilters(!showFilters); }}><ListFilter size={16} /></button> : null}
    </div>
    {showFilters ? <section className="character-studio__voice-filter-panel" aria-label="语音过滤器">
      <header><h3>语音过滤器</h3><button type="button" aria-label="关闭筛选" onClick={closeFilters}><X size={14} /></button></header>
      <label>语言<CanvasSelect ariaLabel="语言" value={draft.language} options={optionsFor(languages, "全部")}
        searchable onChange={language => setDraft(before => ({ ...before, language, accent: "" }))} /></label>
      <label>口音<CanvasSelect ariaLabel="口音" value={draft.accent} options={optionsFor(accents, "全部")}
        disabled={!accents.length} onChange={accent => setDraft(before => ({ ...before, accent }))} /></label>
      <label>性别<CanvasSelect ariaLabel="性别" value={draft.gender}
        options={[{ value: "", label: "全部" }, ...Object.entries(VOICE_GENDERS).map(([value, label]) => ({ value, label }))]}
        onChange={gender => setDraft(before => ({ ...before, gender }))} /></label>
      <div className="character-studio__catalog-tabs" role="group" aria-label="年龄">{Object.entries(VOICE_AGES).map(([value, label]) =>
        <button type="button" key={value} aria-pressed={draft.ages.includes(value)} onClick={() => setDraft(before => ({ ...before,
          ages: before.ages.includes(value) ? before.ages.filter(age => age !== value) : [...before.ages, value],
        }))}>{label}</button>)}</div>
      <footer>
        <button type="button" onClick={() => setDraft(EMPTY_FILTER)}>重置参数</button>
        <button type="button" className="character-studio__primary" onClick={() => { setFilters(draft); resetPage(); closeFilters(); }}>筛选</button>
      </footer>
    </section> : null}
    {error ? <ErrorAlert error={error} variant="inline" hint="此音色暂时无法试听。" /> : null}
    <div ref={scroller} className="character-studio__voice-scroll">
    <ul className="character-studio__voices" aria-label={name}>
      {visible.slice(0, limit).map(item => <li key={item.id} className="character-studio__voice-row">
        <button type="button" disabled={disabled} aria-pressed={item.id === selected} onClick={() => onSelect(item)}>
          <strong>{item.name}</strong>{item.description ? <small>{item.description}</small> : null}
        </button>
        {item.previewUrl ? <button className="character-studio__voice-play" type="button" disabled={disabled}
          aria-label={`${playing === item.id ? "暂停" : "播放"} ${item.name}`} onClick={() => { void toggleSample(item); }}>
          {playing === item.id ? <Pause size={15} /> : <Play size={15} />}
        </button> : null}
      </li>)}
    </ul>
    {hasMore ? <button ref={nextPage} type="button" className="character-studio__voice-more" onClick={() => setLimit(value => value + PAGE_SIZE)}>加载更多</button> : null}
    {!visible.length ? <p role="status">{query || filterApplied ? "未找到匹配的音色" : "暂无已保存音色"}</p> : null}
    </div>
    <audio ref={player} preload="none" hidden onEnded={() => setPlaying(null)} />
  </>;
}
