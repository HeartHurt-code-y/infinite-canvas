import { useEffect, useId, useRef, useState } from "react";
import { Icon } from "../../components/Icon";
import { dramaGenres } from "./shortDramaModel";
import { dramaTopicCover, dramaTopicItems, dramaTopicReference, type DramaTopicItem } from "./shortDramaTopics";

const audienceOptions = ["男频", "女频", "通用"];
const marketOptions = ["国内", "出海"];
const pageSize = 20;

function Cover({ item }: { item: DramaTopicItem }) {
  const cover = dramaTopicCover(item.cover);
  return <div className="drama-library__cover">{cover ? <img loading="lazy" src={cover} alt="" /> : <Icon name="file-text" />}</div>;
}

function FilterMenu({ label, options, values, onChange }: {
  label: string;
  options: string[];
  values: string[];
  onChange: (values: string[]) => void;
}) {
  return <details className="drama-library__filter"><summary>{label}{values.length ? ` · ${values.length}` : ""}</summary>
    <fieldset aria-label={label}>
      <button type="button" onClick={event => { onChange([]); event.currentTarget.closest("details")?.removeAttribute("open"); }}>全部</button>
      {options.map(value => <label key={value}><input type="checkbox" checked={values.includes(value)}
        onChange={event => onChange(event.currentTarget.checked ? [...values, value] : values.filter(item => item !== value))} />{value}</label>)}
    </fieldset>
  </details>;
}

export function ShortDramaTopicLibrary({ onClose, onReference, onUse }: {
  onClose: () => void;
  onReference: (topic: DramaTopicItem, content: string) => void;
  onUse: (topic: DramaTopicItem, content: string) => void;
}) {
  const dialog = useRef<HTMLDialogElement>(null);
  const detailBack = useRef<HTMLButtonElement>(null);
  const listRef = useRef<HTMLDivElement>(null);
  const listScroll = useRef(0);
  const anchor = useRef<string | null>(null);
  const titleId = useId();
  const [genre, setGenre] = useState<(typeof dramaGenres)[number] | "">("");
  const [audience, setAudience] = useState<string[]>([]);
  const [market, setMarket] = useState<string[]>([]);
  const [search, setSearch] = useState("");
  const [submittedSearch, setSubmittedSearch] = useState("");
  const [detail, setDetail] = useState<DramaTopicItem>();
  const [visibleCount, setVisibleCount] = useState(pageSize);

  useEffect(() => {
    dialog.current?.showModal();
  }, []);

  function view(item: DramaTopicItem) {
    anchor.current = item.id;
    listScroll.current = listRef.current?.scrollTop ?? 0;
    setDetail(item);
  }

  useEffect(() => {
    if (detail) {
      listRef.current?.scrollTo({ top: 0 }); detailBack.current?.focus();
    } else if (anchor.current) {
      listRef.current?.scrollTo({ top: listScroll.current });
      listRef.current?.querySelector<HTMLElement>(`[data-topic-id="${CSS.escape(anchor.current)}"]`)?.focus({ preventScroll: true });
      anchor.current = null;
    }
  }, [detail]);

  const matches = dramaTopicItems.filter(item =>
    (!genre || item.genres.includes(genre)) &&
    (!audience.length || item.audiences.some(value => audience.includes(value))) &&
    (!market.length || market.includes(item.market)) &&
    [item.title, item.originalTitle].some(title => title.toLowerCase().includes(submittedSearch)));

  function resetPage() {
    setVisibleCount(pageSize);
    listRef.current?.scrollTo({ top: 0 });
  }

  function close() { if (detail) setDetail(undefined); else onClose(); }

  return <dialog ref={dialog} className="drama-library" aria-labelledby={titleId}
    onCancel={event => { event.preventDefault(); close(); }}>
    <header>
      <div>{detail ? <button ref={detailBack} type="button" onClick={() => setDetail(undefined)}>‹ 返回</button> : null}
        <h2 id={titleId}>{detail ? "剧本详情" : "剧本选题库"}</h2>
        {!detail ? <p>挑选设定，开启创作</p> : null}</div>
      <button type="button" aria-label="关闭选题库" onClick={onClose}><Icon name="x" /></button>
    </header>
    {!detail ? <>
      <div className="drama-library__bar">
        <fieldset className="drama-library__genres" aria-label="题材">
          {(["", ...dramaGenres] as const).map(value => <label key={value}><input type="radio" name={titleId} checked={genre === value}
            onChange={() => { setGenre(value); resetPage(); }} />{value || "全部"}</label>)}
        </fieldset>
        <form role="search" className="drama-library__search" onSubmit={event => {
          event.preventDefault();
          setSubmittedSearch(search.trim().toLowerCase()); resetPage();
        }}><input type="search" aria-label="搜索剧名" placeholder="搜索剧名" value={search} maxLength={100}
          onChange={event => {
            setSearch(event.target.value);
            if (!event.target.value) { setSubmittedSearch(""); resetPage(); }
          }} /><button type="submit" aria-label="搜索"><Icon name="magnifying-glass" /></button></form>
        <FilterMenu label="受众" options={audienceOptions} values={audience}
          onChange={value => { setAudience(value); resetPage(); }} />
        <FilterMenu label="市场" options={marketOptions} values={market}
          onChange={value => { setMarket(value); resetPage(); }} />
      </div>
    </> : null}
    <div ref={listRef} className="drama-library__content">
      {detail ? <div className="drama-library__detail">
        <section aria-label="故事设定"><h3>故事设定</h3><dl>
          <dt>集数</dt><dd>{detail.episodes || "—"}</dd><dt>目标受众</dt><dd>{detail.audience || "—"}</dd>
          <dt>核心梗</dt><dd>{detail.tags.join(" · ") || "—"}</dd><dt>故事类型</dt><dd>{detail.type || "—"}</dd>
          <dt>一句话故事</dt><dd>{detail.logline || "—"}</dd>
        </dl>{detail.synopsis ? <section><h3>故事梗概</h3><p>{detail.synopsis}</p></section> : null}
          {detail.characters ? <section><h3>人物小传</h3><p>{detail.characters}</p></section> : null}</section>
        <aside><Cover item={detail} /><h3>{detail.originalTitle || detail.title}</h3><p>{detail.logline}</p>
          {detail.sellingPoints ? <section><h3>核心卖点</h3><p>{detail.sellingPoints}</p></section> : null}
          <footer><button type="button" onClick={() => onReference(detail, dramaTopicReference(detail))}>引用剧本</button>
            <button type="button" onClick={() => onUse(detail, dramaTopicReference(detail))}>直接使用</button></footer>
        </aside>
      </div> : <>
        <div className="drama-library__grid">{matches.slice(0, visibleCount).map(item => <button type="button" key={item.id} data-topic-id={item.id}
          onClick={() => view(item)}>
          <Cover item={item} /><div><strong>{item.originalTitle || item.title}</strong><p>{item.logline}</p>
          <span className="drama-library__tags">{item.tags.map((tag, index) => <small key={`${tag}-${index}`}>{tag}</small>)}</span></div>
        </button>)}</div>
        {!matches.length ? <p role="status">没有符合条件的选题。</p> : null}
        {visibleCount < matches.length ? <button className="drama-library__more" type="button"
          onClick={() => setVisibleCount(count => count + pageSize)}>查看更多</button> : null}
      </>}
    </div>
  </dialog>;
}
