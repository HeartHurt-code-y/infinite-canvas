import {
  AudioLines, BookOpen, ChevronDown, ChevronLeft, ChevronRight, Image, Maximize, PackageOpen, Pause,
  Play, Search, SlidersHorizontal, Star, Text, Upload, Video, Volume2, VolumeX, X,
} from "lucide-react";
import { useEffect, useId, useLayoutEffect, useMemo, useRef, useState, type CSSProperties } from "react";
import * as v from "valibot";
import { ErrorAlert } from "../../components/ErrorAlert";
import { useEscapeHandler } from "../../components/escapeArbiter";
import { ImeInput } from "../../components/ImeTextField";
import { customAgentSkillSchema, isLibTvSkillId, type AgentSkill, type CustomAgentSkill } from "./createAgentModel";
import { toggleArchiveId, updateCreateArchive, useCreateArchive } from "./createArchive";
import { discardCreateSkillImport, importBundledCreateSkillPackage, importedSkillDraft } from "./createSkillPackages";
import {
  loadLibTvSkillCatalog, previousSkillCatalog, readSkillMarketMarkdown, readSkillMarketPackage, skillMarketAsset,
  type MarketSkill, type MarketSkillImport,
} from "./createSkillMarketData";
import "./CreateSkillMarket.css";

type Shelf = "browse" | "favorites" | "mine";
type CatalogSource = "libtv" | "previous";
type DisplaySkill = { readonly item: MarketSkill; readonly installed?: AgentSkill | undefined };

const shelves = [
  { id: "browse", name: "Skill" },
  { id: "favorites", name: "收藏" },
  { id: "mine", name: "我的" },
] as const;
const recommendedCategory = "4008";
const discoveryCategory = "4007";
const libTvCategories = [
  { id: recommendedCategory, label: "推荐" },
  { id: "4000", label: "专业影视" },
  { id: "4001", label: "商业广告" },
  { id: "4002", label: "短剧漫剧" },
  { id: "4003", label: "动漫游戏" },
  { id: "4004", label: "音乐MV" },
  { id: "4005", label: "自媒体创作" },
  { id: "4006", label: "通用技能" },
  { id: discoveryCategory, label: "发现" },
];
const kinds = {
  image: { label: "图片", icon: Image },
  video: { label: "视频", icon: Video },
  audio: { label: "音频", icon: AudioLines },
  text: { label: "文本", icon: Text },
};
const windowSize = 36;

function SkillCover({ item, eager = false }: { readonly item: MarketSkill; readonly eager?: boolean }) {
  const [failedCover, setFailedCover] = useState<string>();
  const Glyph = item.kind ? kinds[item.kind].icon : BookOpen;
  return item.cover && failedCover !== item.cover
    ? <img src={skillMarketAsset(item.id, item.cover)} alt="" draggable={false} decoding="async"
      loading={eager ? "eager" : "lazy"} onError={() => setFailedCover(item.cover ?? undefined)} />
    : <span className="create-skill-card__placeholder" data-kind={item.kind}><Glyph aria-hidden="true" size={29} /></span>;
}

function SkillAssetText({ id, path }: { readonly id: string; readonly path: string }) {
  const [text, setText] = useState<string>();
  const [error, setError] = useState<unknown>(null);
  useEffect(() => {
    const abort = new AbortController();
    void readSkillMarketMarkdown(id, path, abort.signal).then(value => {
      if (!abort.signal.aborted) setText(value);
    }).catch(reason => {
      if (!abort.signal.aborted) setError(reason);
    });
    return () => abort.abort();
  }, [id, path]);
  return error != null ? <ErrorAlert error={error} /> : text === undefined ? <p role="status">正在读取文件…</p> : <pre>{text}</pre>;
}

function formatPlaybackTime(seconds: number) {
  const total = Math.floor(seconds);
  return `${Math.floor(total / 60)}:${String(total % 60).padStart(2, "0")}`;
}

function SkillExampleVideo({ src, title }: { readonly src: string; readonly title: string }) {
  const frame = useRef<HTMLDivElement>(null);
  const video = useRef<HTMLVideoElement>(null);
  const [duration, setDuration] = useState(0);
  const [elapsed, setElapsed] = useState(0);
  const [playing, setPlaying] = useState(false);
  const [muted, setMuted] = useState(false);
  const [failed, setFailed] = useState(false);

  function togglePlayback() {
    const media = video.current;
    if (!media) return;
    if (media.paused) void media.play().catch(() => setFailed(true));
    else media.pause();
  }

  function toggleFullscreen() {
    const element = frame.current;
    if (document.fullscreenElement === element) void document.exitFullscreen().catch(() => undefined);
    else if (element) void element.requestFullscreen().catch(() => undefined);
  }

  return <div ref={frame} className="create-skill-video">
    <video ref={video} src={src} aria-label={title} playsInline preload="auto"
      onLoadedMetadata={event => {
        const seconds = event.currentTarget.duration;
        setDuration(Number.isFinite(seconds) ? seconds : 0);
      }}
      onTimeUpdate={event => setElapsed(event.currentTarget.currentTime)} onClick={togglePlayback}
      onPlay={() => { setPlaying(true); setFailed(false); }} onPause={() => setPlaying(false)}
      onVolumeChange={event => setMuted(event.currentTarget.muted)} onError={() => setFailed(true)} />
    {failed && <div className="create-skill-video__error"><ErrorAlert error="无法播放本地示例。" /></div>}
    <div className="create-skill-video__controls">
      <button type="button" aria-label={playing ? "暂停示例" : "播放示例"} onClick={togglePlayback}>
        {playing ? <Pause size={14} fill="currentColor" /> : <Play size={14} fill="currentColor" />}
      </button>
      <time>{formatPlaybackTime(elapsed)}</time>
      <input type="range" aria-label="示例播放进度" min={0} max={duration || 1} step={0.1} value={elapsed} disabled={!duration}
        style={{ "--playback-progress": `${duration ? elapsed / duration * 100 : 0}%` } as CSSProperties}
        onChange={event => { if (video.current) video.current.currentTime = event.currentTarget.valueAsNumber; }} />
      <time>{formatPlaybackTime(duration)}</time>
      <button type="button" aria-label={muted ? "取消静音" : "静音"} onClick={() => { if (video.current) video.current.muted = !muted; }}>
        {muted ? <VolumeX size={16} /> : <Volume2 size={16} />}
      </button>
      <button type="button" aria-label="切换示例全屏" onClick={toggleFullscreen}><Maximize size={16} /></button>
    </div>
  </div>;
}

function SkillExamples({ item }: { readonly item: MarketSkill }) {
  const [index, setIndex] = useState(0);
  const examples = item.examples ?? [];
  const example = examples[index];
  if (!example) return null;
  const src = skillMarketAsset(item.id, example.path);
  const title = `${item.name} · 示例 ${index + 1}`;
  return <section className="create-skill-detail__examples" aria-label="作品示例" data-multiple={examples.length > 1 || undefined}>
    <div className="create-skill-detail__example" data-kind={example.kind} key={example.path}>
      {example.kind === "video" ? <SkillExampleVideo src={src} title={title} />
        : example.kind === "image" ? <img src={src} alt={title} draggable={false} />
          : example.kind === "audio" ? <audio controls preload="metadata" src={src} aria-label={title} />
            : <SkillAssetText id={item.id} path={example.path} />}
    </div>
    {examples.length > 1 && <div className="create-skill-detail__example-nav">
      <button type="button" aria-label="上一个示例" disabled={index === 0} onClick={() => setIndex(index - 1)}><ChevronLeft size={13} /></button>
      <span aria-live="polite">{index + 1}/{examples.length}</span>
      <button type="button" aria-label="下一个示例" disabled={index === examples.length - 1} onClick={() => setIndex(index + 1)}><ChevronRight size={13} /></button>
    </div>}
  </section>;
}

function SkillDetail({ skill, category, favorite, favoriteDisabled, action, disabled, busy, error, onFavorite, onAction, onClose }: {
  readonly skill: DisplaySkill;
  readonly category: string | undefined;
  readonly favorite: boolean;
  readonly favoriteDisabled: boolean;
  readonly action: string;
  readonly disabled: boolean;
  readonly busy: boolean;
  readonly error: unknown;
  readonly onFavorite: () => void;
  readonly onAction: () => void;
  readonly onClose: () => void;
}) {
  const { item, installed } = skill;
  const dialog = useRef<HTMLDialogElement>(null);
  const scroll = useRef<HTMLDivElement>(null);
  const body = useRef<HTMLDivElement>(null);
  const titleId = useId();
  const [showFile, setShowFile] = useState(false);
  const [canScrollDown, setCanScrollDown] = useState(false);
  const primary = item.primary ?? (item.definition?.endsWith(".md") ? item.definition : undefined);
  const facts = [["介绍", item.description], ["使用场景", item.scenario], ["如何使用", item.input], ["产出内容", item.output]].filter(([, value]) => value);
  useLayoutEffect(() => {
    const element = dialog.current;
    if (element && !element.open) element.showModal();
    return () => element?.close();
  }, []);
  useEffect(() => {
    const viewport = scroll.current;
    const content = body.current;
    if (!viewport || !content) return;
    const update = () => setCanScrollDown(viewport.scrollTop + viewport.clientHeight < viewport.scrollHeight - 2);
    const observer = new ResizeObserver(update);
    observer.observe(viewport);
    observer.observe(content);
    viewport.addEventListener("scroll", update, { passive: true });
    update();
    return () => {
      viewport.removeEventListener("scroll", update);
      observer.disconnect();
    };
  }, []);
  useEscapeHandler({
    canHandle: () => dialog.current?.open === true && !document.fullscreenElement,
    handle: () => { if (!busy) onClose(); },
  }, true);

  return <dialog ref={dialog} className="create-skill-detail" aria-labelledby={titleId} onCancel={event => {
    event.preventDefault();
    if (!busy && !document.fullscreenElement) onClose();
  }} onClick={event => {
    if (busy || event.target !== event.currentTarget) return;
    const rect = event.currentTarget.getBoundingClientRect();
    if (event.clientX < rect.left || event.clientX > rect.right || event.clientY < rect.top || event.clientY > rect.bottom) onClose();
  }}>
    <button type="button" className="create-skill-detail__close" aria-label="关闭技能详情" disabled={busy} onClick={onClose}><X size={16} /></button>
    <header className="create-skill-detail__top">
      <div className="create-skill-detail__title">
        <h2 id={titleId}>{item.name}</h2>
        <div className="create-skill-detail__identity">{category ?? (item.kind ? kinds[item.kind].label : "")}</div>
      </div>
      <div className="create-skill-detail__actions">
        <button type="button" className="create-skill-detail__favorite" disabled={favoriteDisabled} aria-pressed={favorite}
          aria-label={favorite ? "取消收藏" : "收藏"} onClick={onFavorite}><Star size={17} fill={favorite ? "currentColor" : "none"} /></button>
        <button type="button" className="create-skill-detail__action" disabled={disabled} onClick={onAction}>
          {action === "使用" ? "添加 Skill" : action}
        </button>
      </div>
    </header>
    <div ref={scroll} className="create-skill-detail__scroll" tabIndex={0} role="region" aria-label="技能详情内容">
      <div ref={body} className="create-skill-detail__content">
        {error != null && <ErrorAlert error={error} />}
        {item.examples?.length ? <SkillExamples item={item} /> : item.cover && <div className="create-skill-detail__cover"><SkillCover item={item} eager /></div>}
        {facts.length > 0 && (
          <section className="create-skill-detail__summary" aria-label="简介">
            <h3>简介</h3>
            <dl className="create-skill-detail__facts">
              {facts.map(([label, value]) => <div key={label}><dt>{label}</dt><dd>{value}</dd></div>)}
            </dl>
          </section>
        )}
        {(primary || installed?.instructions) && <section className="create-skill-detail__file">
          <button type="button" aria-expanded={showFile} onClick={() => setShowFile(open => !open)}>
            <BookOpen size={17} /><span>技能内容</span><ChevronRight size={16} />
          </button>
          {showFile && (installed?.instructions ? <pre>{installed.instructions}</pre>
            : primary && <SkillAssetText id={item.id} path={primary} />)}
        </section>}
        {!installed && !item.definition && <p className="create-skill-detail__notice">此条目需要先导入原版技能文件。</p>}
      </div>
    </div>
    {canScrollDown && <button type="button" className="create-skill-detail__down" aria-label="向下查看详情" onClick={event => {
      const viewport = scroll.current;
      const motion = window.matchMedia("(prefers-reduced-motion: reduce)").matches ? "instant" : "smooth";
      if (event.detail === 0) viewport?.focus({ preventScroll: true });
      viewport?.scrollBy({ top: 200, behavior: motion });
    }}><ChevronDown size={14} /></button>}
  </dialog>;
}

function actionFor({ item, installed }: DisplaySkill) {
  if (installed?.enabled) return "使用";
  if (installed) return "启用";
  if (!item.definition) return "导入原包";
  return isLibTvSkillId(item.id) ? "使用" : "添加";
}

export function CreateSkillMarket({ skills, ready, onSave, onUse, onManage, onUpload, onImport }: {
  readonly skills: readonly AgentSkill[];
  readonly ready: boolean;
  readonly onSave: (skill: CustomAgentSkill) => Promise<void>;
  readonly onUse: (skill: AgentSkill) => void;
  readonly onManage: () => void;
  readonly onUpload: () => void;
  readonly onImport: (skill: MarketSkillImport) => void;
}) {
  const { archive } = useCreateArchive();
  const [catalog, setCatalog] = useState<Awaited<ReturnType<typeof loadLibTvSkillCatalog>>>();
  const [catalogError, setCatalogError] = useState("");
  const [loadAttempt, setLoadAttempt] = useState(0);
  const [shelf, setShelf] = useState<Shelf>("browse");
  const [source, setSource] = useState<CatalogSource>("libtv");
  const [category, setCategory] = useState(recommendedCategory);
  const [query, setQuery] = useState("");
  const [limit, setLimit] = useState(windowSize);
  const [detail, setDetail] = useState<MarketSkill>();
  const [saving, setSaving] = useState<string>();
  const [bookmarking, setBookmarking] = useState<string>();
  const [error, setError] = useState<unknown>(null);
  const useLock = useRef(false);
  const mounted = useRef(false);
  const loadMore = useRef<HTMLButtonElement>(null);
  const detailOpener = useRef<HTMLButtonElement>(null);
  const searchField = useRef<HTMLInputElement>(null);

  useEffect(() => {
    mounted.current = true;
    return () => { mounted.current = false; };
  }, []);
  useEffect(() => {
    const abort = new AbortController();
    void loadLibTvSkillCatalog(abort.signal).then(value => {
      if (!abort.signal.aborted) setCatalog(value);
    }).catch(() => {
      if (!abort.signal.aborted) setCatalogError("无法读取本地技能目录。");
    });
    return () => abort.abort();
  }, [loadAttempt]);

  const knownSkills = useMemo(() => new Map([...(catalog?.skills ?? []), ...previousSkillCatalog.skills].map(item => [item.id, item])), [catalog]);
  const installed = useMemo(() => new Map(skills.map(item => [item.id, item])), [skills]);
  const favorites = useMemo(() => new Set(archive.favoriteSkills), [archive.favoriteSkills]);
  const currentCatalog = source === "libtv" ? catalog : previousSkillCatalog;
  const categories = source === "libtv" ? libTvCategories : previousSkillCatalog.groups;
  const group = currentCatalog?.groups.find(item => item.id === category);
  const searchWords = useMemo(() => query.trim().toLowerCase().split(/\s+/).filter(Boolean), [query]);
  const localItems = useMemo(() => skills.filter(skill => !skill.official).map(skill => ({
    ...knownSkills.get(skill.id), id: skill.id, name: skill.name, description: skill.description,
    cover: knownSkills.get(skill.id)?.cover ?? null, definition: knownSkills.get(skill.id)?.definition ?? null,
    requiresPackage: Boolean(skill.packageId),
  })), [skills, knownSkills]);
  const matching = useMemo(() => {
    const candidates: readonly MarketSkill[] = shelf === "mine" ? localItems
      : shelf === "favorites" ? [...knownSkills.values(), ...localItems.filter(item => !knownSkills.has(item.id))].filter(item => favorites.has(item.id))
        : searchWords.length ? (source === "libtv" ? [...knownSkills.values()] : previousSkillCatalog.skills)
          : group?.skillIds.flatMap(id => knownSkills.get(id) ?? []) ?? [];
    return searchWords.length ? candidates.filter(item => {
      const text = [item.name, item.description, item.slug && `/${item.slug}`, item.scenario, item.input, item.output,
        item.kind && kinds[item.kind].label].filter(Boolean).join("\n").toLowerCase();
      return searchWords.every(word => text.includes(word));
    }) : candidates;
  }, [shelf, localItems, knownSkills, favorites, searchWords, currentCatalog, group]);
  const awaitingCatalog = !catalog && !catalogError && (shelf === "favorites" || (shelf === "browse" && source === "libtv"));
  const detailSkill = detail ? { item: detail, installed: installed.get(detail.id) } : null;
  const detailCategory = detail && catalog?.groups.find(group => group.id !== "all" && group.id !== recommendedCategory &&
    group.id !== discoveryCategory && group.skillIds.includes(detail.id))?.label;
  const hasMore = limit < matching.length;
  useEffect(() => {
    const button = loadMore.current;
    if (!hasMore || !button) return;
    const observer = new IntersectionObserver(entries => {
      if (entries.some(entry => entry.isIntersecting)) setLimit(count => count + windowSize);
    });
    observer.observe(button);
    return () => observer.disconnect();
  }, [hasMore, limit, matching]);

  function resetResults() {
    setLimit(windowSize);
  }

  function closeDetail() {
    setDetail(undefined);
    const opener = detailOpener.current;
    requestAnimationFrame(() => {
      if (opener?.isConnected) opener.focus({ preventScroll: true });
      else searchField.current?.focus({ preventScroll: true });
    });
  }

  function selectSource(next: CatalogSource) {
    setSource(next);
    setShelf("browse");
    setCategory(next === "libtv" ? recommendedCategory : "featured");
    setQuery("");
    resetResults();
  }

  async function toggleFavorite(item: MarketSkill) {
    if (!ready || bookmarking) return;
    setError(null);
    setBookmarking(item.id);
    try {
      await updateCreateArchive(previous => ({ ...previous, favoriteSkills: toggleArchiveId(previous.favoriteSkills, item.id) }));
    } catch (reason) {
      setError(reason);
    } finally { setBookmarking(undefined); }
  }

  async function useOrAdd({ item, installed: local }: DisplaySkill) {
    if (!ready || useLock.current) return;
    setError(null);
    if (local?.enabled) {
      setDetail(undefined);
      onUse(local);
      return;
    }
    const definition = item.definition;
    if (!local && !definition) {
      setDetail(undefined);
      onImport(item);
      return;
    }
    useLock.current = true;
    setSaving(item.id);
    let stagedPackage: string | undefined;
    try {
      let instructions = local?.instructions;
      if (definition && !local) {
        if (definition.endsWith(".zip")) {
          const pack = await importBundledCreateSkillPackage(await readSkillMarketPackage(item.id, definition));
          stagedPackage = pack.packageId;
          instructions = importedSkillDraft(pack).instructions;
        } else instructions = await readSkillMarketMarkdown(item.id, definition);
      }
      if (!mounted.current) return;
      const saved = v.parse(customAgentSkillSchema, { ...item, ...local, instructions,
        packageId: stagedPackage ?? local?.packageId, enabled: true });
      await onSave(saved);
      stagedPackage = undefined;
      if (!mounted.current) return;
      setDetail(undefined);
      if (isLibTvSkillId(item.id)) onUse({ ...saved, official: false, tags: [] });
    } catch (reason) { setError(reason); }
    finally {
      if (stagedPackage) void discardCreateSkillImport(stagedPackage).catch(() => undefined);
      useLock.current = false;
      setSaving(undefined);
    }
  }

  return <section className="create-skill-catalog" aria-label="技能库">
    <header className="create-skill-catalog__toolbar">
      <div className="create-skill-catalog__tab-row">
        <nav className="create-skill-catalog__tabs" aria-label="技能视图">{shelves.map(({ id, name }) => <button type="button" key={id}
          aria-pressed={shelf === id} onClick={() => {
            if (id === "browse" && source !== "libtv") selectSource("libtv");
            else { setShelf(id); setQuery(""); resetResults(); }
          }}>{name}</button>)}</nav>
        {shelf === "mine" && <div className="create-skill-catalog__controls">
          <button type="button" className="create-skill-catalog__button" onClick={() => selectSource("previous")}>原有目录</button>
          <button type="button" className="create-skill-catalog__button" onClick={onManage}><SlidersHorizontal size={16} />管理技能</button>
          <button type="button" className="create-skill-catalog__primary" onClick={onUpload}><Upload size={16} />导入技能</button>
        </div>}
        {shelf === "browse" && source === "previous" && <button type="button" className="create-skill-catalog__button"
          onClick={() => selectSource("libtv")}>返回 Skill</button>}
      </div>
      <div className="create-skill-catalog__filters">
        {shelf === "browse" && <nav className="create-skill-catalog__categories" aria-label="技能分类">{categories.map(entry => <button type="button" key={entry.id}
          aria-pressed={entry.id === category && searchWords.length === 0} onClick={() => { setCategory(entry.id); setQuery(""); resetResults(); }}>
          {entry.label}</button>)}</nav>}
        <label className="create-skill-catalog__search">
          <ImeInput ref={searchField} type="search" aria-label="搜索技能" placeholder="搜索 Skill" value={query}
            onValueChange={value => { setQuery(value); resetResults(); }} />
          <Search size={16} aria-hidden="true" />
        </label>
      </div>
    </header>
    <div className="create-skill-catalog__body">
        {!awaitingCatalog && <span className="sr-only" role="status">{matching.length.toLocaleString("zh-CN")} 项技能</span>}
        {!detail && error != null && <ErrorAlert error={error} />}
        {awaitingCatalog ? <p className="create-skill-catalog__empty" role="status">正在读取本地技能…</p>
          : catalogError && shelf === "browse" && source === "libtv" && !matching.length ? <div className="create-skill-catalog__empty">
            <ErrorAlert error={catalogError} />
            <button type="button" className="create-skill-catalog__button" onClick={() => { setCatalogError(""); setLoadAttempt(attempt => attempt + 1); }}>重试</button>
          </div> : matching.length === 0 ? <div className="create-skill-catalog__empty">
            <PackageOpen size={30} aria-hidden="true" />
            <p>{searchWords.length ? "没有匹配的技能，试试其他关键词。" : shelf === "favorites" ? "收藏的技能会显示在这里。"
              : shelf === "mine" ? "使用、导入或创建技能后，可在这里找到。" : "此分类还没有技能。"}</p>
            {shelf === "mine" && !searchWords.length && <button type="button" className="create-skill-catalog__button" onClick={onManage}>管理和创建技能</button>}
          </div> : <>
            <div className="create-skill-catalog__grid">
              {matching.slice(0, limit).map((item, index) => {
                const skill = { item, installed: installed.get(item.id) };
                const favorite = favorites.has(item.id);
                const action = saving === item.id ? "正在载入…" : actionFor(skill);
                return <article className="create-skill-card" key={item.id}>
                  <button type="button" className="create-skill-card__open" aria-label={`查看 ${item.name}`} onClick={event => {
                    detailOpener.current = event.currentTarget;
                    setError(null);
                    setDetail(item);
                  }}>
                    <span className="create-skill-card__cover"><SkillCover item={item} eager={index < 6} />
                      {item.kind && <span className="create-skill-card__kind">{kinds[item.kind].label}</span>}
                      {item.slug && <span className="create-skill-card__slug" title={`/${item.slug}`}>/{item.slug}</span>}
                    </span>
                    <span className="create-skill-card__content"><strong>{item.name}</strong><span>{item.description}</span></span>
                  </button>
                  <div className="create-skill-card__actions">
                    <button type="button" className="create-skill-card__favorite" aria-pressed={favorite}
                      aria-label={`${favorite ? "取消收藏" : "收藏"} ${item.name}`} disabled={!ready || bookmarking !== undefined}
                      onClick={() => void toggleFavorite(item)}><Star size={16} fill={favorite ? "currentColor" : "none"} /></button>
                    <button type="button" className="create-skill-card__action" disabled={!ready || saving !== undefined}
                      aria-label={`${action} ${item.name}`} onClick={() => void useOrAdd(skill)}>{action}</button>
                  </div>
                </article>;
              })}
            </div>
            {hasMore && <div className="create-skill-catalog__more">
              <button ref={loadMore} type="button" className="create-skill-catalog__button" onClick={() => setLimit(count => count + windowSize)}>显示更多</button>
            </div>}
          </>}
    </div>
    {detailSkill && <SkillDetail key={detailSkill.item.id} skill={detailSkill} category={detailCategory || undefined} favorite={favorites.has(detailSkill.item.id)}
      favoriteDisabled={!ready || bookmarking !== undefined} disabled={!ready || saving !== undefined} busy={saving !== undefined}
      action={saving === detailSkill.item.id ? "正在载入…" : actionFor(detailSkill)} error={error}
      onFavorite={() => void toggleFavorite(detailSkill.item)} onAction={() => void useOrAdd(detailSkill)} onClose={closeDetail} />}
  </section>;
}
