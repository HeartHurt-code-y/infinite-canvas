import { useEffect, useMemo, useRef, useState, type RefObject } from "react";
import { CanvasSelect } from "../../components/CanvasSelect";
import { ErrorAlert } from "../../components/ErrorAlert";
import { MarkdownView } from "../../components/MarkdownView";
import { toggleArchiveId, updateCreateArchive, useCreateArchive } from "../create/createArchive";
import { loadLibTvSkillCatalog, skillMarketAsset, type MarketSkill } from "../create/createSkillMarketData";
import { useFloatingLayerAnchor } from "../create/useFloatingLayerAnchor";
import { LibTVMediaIcon } from "./LibTVMediaIcon";
import { DirectorFavoriteButton } from "./TvDirectorComposerPickers";
import type { DirectorRole } from "./directorRoleCatalog";
import { readDirectorSkillRules, type DirectorSkill } from "./directorSkills";

const tabs = ["全部", "通用", "收藏", "我的"] as const;
const pageSize = 40;
const kindLabels = { text: "文本", image: "图片", video: "视频", audio: "音频" };
const kindOptions = [{ value: "all", label: "所有产物" }, ...Object.entries(kindLabels).map(([value, label]) => ({ value, label }))];

function SkillCover({ item }: { readonly item?: MarketSkill | undefined }) {
  return <span className="tv-director__skill-cover" aria-hidden="true">
    <LibTVMediaIcon name="prompt-optimize" size={18} />
    {item?.cover ? <img src={skillMarketAsset(item.id, item.cover)} alt="" loading="lazy" decoding="async"
      onError={event => { event.currentTarget.hidden = true; }} /> : null}
  </span>;
}

export function TvDirectorSkillPicker({ roles, anchorRef, onClose, onCreate, onImport, onSelect }: {
  readonly roles: readonly DirectorRole[];
  readonly anchorRef?: RefObject<HTMLButtonElement | null> | undefined;
  readonly onClose: () => void;
  readonly onCreate: () => void;
  readonly onImport: () => void;
  readonly onSelect: (skill: DirectorSkill) => void;
}) {
  const { archive, loaded: archiveLoaded, error: archiveError } = useCreateArchive();
  const [tab, setTab] = useState<typeof tabs[number]>("全部");
  const [kind, setKind] = useState("all");
  const [category, setCategory] = useState("all");
  const [query, setQuery] = useState("");
  const [limit, setLimit] = useState(pageSize);
  const [catalog, setCatalog] = useState<Awaited<ReturnType<typeof loadLibTvSkillCatalog>>>();
  const [catalogError, setCatalogError] = useState<unknown>();
  const [detail, setDetail] = useState<DirectorSkill>();
  const [rules, setRules] = useState<string>();
  const [detailError, setDetailError] = useState<unknown>();
  const [tools, setTools] = useState<"create" | "filters" | null>(null);
  const unusedAnchor = useRef(null);
  const { ref: panel } = useFloatingLayerAnchor<HTMLDivElement>({
    open: !!anchorRef, anchorRef: anchorRef ?? unusedAnchor, align: "center", minWidth: 450, maxHeight: 400,
  });
  const results = useRef<HTMLDivElement>(null);
  const previousScroll = useRef(0);

  const marketItems = useMemo(() => new Map(catalog?.skills.map(item => [item.id, item])), [catalog]);
  const categories = (catalog?.groups ?? []).filter(group =>
    group.id !== "all" && group.skillIds.length > 0 && group.skillIds.length < marketItems.size);
  const categoryItems = categories.find(group => group.id === category)?.skillIds;
  const favorites = new Set(archive.favoriteSkills);

  const skills = useMemo(() => {
    const rows = new Map<string, DirectorSkill>();
    for (const item of marketItems.values()) rows.set(item.id, { ...item, source: "catalog" });
    for (const item of archive.agentSkills) {
      if (item.enabled) rows.set(item.id, { ...item, source: "library" });
    }
    for (const role of roles) rows.set(role.id, { ...role, source: "role" });
    return rows;
  }, [archive.agentSkills, marketItems, roles]);
  const keyword = query.trim().replace(/^\//, "").toLocaleLowerCase();
  const candidates = categoryItems ? categoryItems.flatMap(id => {
    const skill = skills.get(id);
    return skill ? [skill] : [];
  }) : [...skills.values()];
  const visible = candidates.filter(skill => {
    const general = skill.source === "catalog" || skill.source === "role" && skill.preset === true;
    const item = marketItems.get(skill.id);
    return (tab === "全部" || (tab === "通用" && general) || (tab === "我的" && !general) ||
      (tab === "收藏" && favorites.has(skill.id))) &&
      (kind === "all" || item?.kind === kind) &&
      [skill.name, skill.description, item?.slug, item?.output]
        .some(value => value?.toLocaleLowerCase().includes(keyword));
  });
  const detailItem = detail && marketItems.get(detail.id);
  const facts = [
    ["适用场景", detailItem?.scenario], ["需要提供", detailItem?.input], ["产出内容", detailItem?.output],
  ].filter(([, value]) => value);

  useEffect(() => {
    const control = new AbortController();
    void loadLibTvSkillCatalog(control.signal).then(result => {
      if (!control.signal.aborted) setCatalog(result);
    }).catch(error => {
      if (!control.signal.aborted) setCatalogError(error);
    });
    return () => control.abort();
  }, []);

  useEffect(() => {
    if (!detail) {
      if (results.current) results.current.scrollTop = previousScroll.current;
      return;
    }
    const control = new AbortController();
    void readDirectorSkillRules(detail, control.signal).then(text => {
      if (!control.signal.aborted) setRules(text);
    }).catch(error => {
      if (!control.signal.aborted) setDetailError(error);
    });
    return () => control.abort();
  }, [detail]);

  useEffect(() => {
    const dismiss = (event: PointerEvent) => {
      if (event.target instanceof Element && !panel.current?.contains(event.target) &&
          !event.target.closest('[aria-label="Skill"], .canvas-select__menu')) onClose();
    };
    document.addEventListener("pointerdown", dismiss);
    return () => document.removeEventListener("pointerdown", dismiss);
  }, [onClose, panel]);

  function favorite(skill: DirectorSkill) {
    void updateCreateArchive(archive => ({ ...archive, favoriteSkills: toggleArchiveId(archive.favoriteSkills, skill.id) }))
      .catch(() => undefined);
  }

  function resetList() {
    previousScroll.current = 0;
    if (results.current) results.current.scrollTop = 0;
    setLimit(pageSize);
  }

  const scopes = <div className="tv-director__skill-actions" role="group" aria-label="Skill 分类">
    {tabs.map(scope => <button key={scope} type="button" aria-pressed={scope === tab}
      onClick={() => {
        setTab(scope);
        if (scope === "我的") { setCategory("all"); setKind("all"); }
        resetList();
      }}>{scope}</button>)}
  </div>;
  const search = <input autoFocus aria-label="搜索 Skill" placeholder={anchorRef ? "搜索 Skill" : "名称、简介或 / 命令"} value={query}
    onChange={event => { setQuery(event.target.value); resetList(); }}
    onKeyDown={event => { if (event.key === "Enter") event.preventDefault(); }} />;
  const kindSelect = <CanvasSelect ariaLabel="Skill 产物类型" value={kind} options={kindOptions} preferAbove
    onChange={value => { setKind(value); resetList(); }} />;

  return <div ref={panel} className="tv-director__skills" data-anchored={!!anchorRef || undefined} role="dialog" aria-label="Skill">
    <header><strong>{detail?.name ?? "Skill"}</strong>
      {detail ? <button type="button" onClick={() => setDetail(undefined)}>返回</button> : anchorRef ? <>
        <button type="button" aria-expanded={tools === "create"} onClick={() => setTools(tools === "create" ? null : "create")}>
          <LibTVMediaIcon name="agent-composer-add" size={12} />创建<LibTVMediaIcon name="icon-chevron-down-small" size={12} />
        </button>
        <button type="button" aria-label="Skill 筛选" aria-expanded={tools === "filters"} onClick={() => setTools(tools === "filters" ? null : "filters")}>
          {categories.find(group => group.id === category)?.label ?? (kind === "all" ? "全部" : kindOptions.find(option => option.value === kind)?.label)}
          <LibTVMediaIcon name="icon-chevron-down-small" size={12} />
        </button>
      </> : <>
        <button type="button" onClick={onCreate}>对话创建</button>
        <button type="button" onClick={onImport}>导入规则</button>
      </>}
      {!anchorRef || detail ? <button type="button" aria-label="关闭 Skill" onClick={onClose}>×</button> : null}
    </header>
    {tools === "create" && !detail ? <div className="tv-director__skill-create-menu">
      <button type="button" onClick={onCreate}>对话创建</button>
      <button type="button" onClick={onImport}>导入规则</button>
    </div> : null}
    {detail ? <>
      <div className="tv-director__skill-actions">
        <button type="button" aria-pressed={favorites.has(detail.id)} onClick={() => favorite(detail)}>
          {favorites.has(detail.id) ? "已收藏" : "收藏"}
        </button>
        <button type="button" disabled={!rules} onClick={() => onSelect(detail)}>添加 Skill</button>
      </div>
      <div className="tv-director__skill-results">
        {detailItem ? <div className="tv-director__skill-metadata">
          <SkillCover item={detailItem} />
          <div>{detailItem.kind ? <strong>{kindLabels[detailItem.kind]}</strong> : null}
            {detailItem.slug ? <small>/{detailItem.slug}</small> : null}</div>
        </div> : null}
        {detail.description ? <p>{detail.description}</p> : null}
        {facts.length ? <dl className="tv-director__skill-facts">
          {facts.map(([label, value]) => <div key={label}><dt>{label}</dt><dd>{value}</dd></div>)}
        </dl> : null}
        {detailError ? <ErrorAlert error={detailError} label="读取技能" /> : rules === undefined ?
          <p role="status">正在读取技能…</p> : <details className="tv-director__skill-rules"><summary>查看规则</summary>
            <MarkdownView content={rules} />
          </details>}
      </div>
    </> : <>
      {anchorRef ? <div className="tv-director__skill-toolbar">{scopes}{search}</div> : <>
        {scopes}
        <div className="tv-director__skill-filters">{search}{kindSelect}</div>
      </>}
      {tab === "我的" && !anchorRef ? <p className="tv-director__picker-hint">本机安装、导入和自建的 Skill</p> : null}
      {tools === "filters" && anchorRef ? <div className="tv-director__skill-actions">{kindSelect}</div> : null}
      {(!anchorRef || tools === "filters") && tab !== "我的" && categories.length ? <div className="tv-director__skill-genres" role="group" aria-label="Skill 业务分类">
        {[{ id: "all", label: "全部题材" }, ...categories].map(group => <button key={group.id} type="button"
          aria-pressed={group.id === category} onClick={() => { setCategory(group.id); resetList(); }}>{group.label}</button>)}
      </div> : null}
      <div className="tv-director__skill-results" ref={results}>
        {catalogError ? <ErrorAlert error={catalogError} label="读取离线技能目录" /> :
          !catalog ? <p role="status">正在读取技能目录…</p> : null}
        {!archiveLoaded && (tab === "我的" || tab === "收藏") ? <p role="status">正在读取本机 Skill…</p> : null}
        {visible.slice(0, limit).map(skill => {
          const item = marketItems.get(skill.id);
          return <div key={skill.id} className="tv-director__skill-row">
            <button type="button" className="tv-director__skill-use" aria-label={"添加 " + skill.name} onClick={() => onSelect(skill)}>
              <SkillCover item={item} />
              <span className="tv-director__skill-copy">
                <span className="tv-director__skill-name"><strong>{skill.name}</strong>
                  {anchorRef && item?.slug ? <small>/{item.slug}</small> : null}</span>
                <small>{!anchorRef && item?.kind ? `${kindLabels[item.kind]} · ` : ""}{skill.description}</small>
              </span>
            </button>
            <DirectorFavoriteButton label={skill.name} favorite={favorites.has(skill.id)} onToggle={() => favorite(skill)} />
            <button type="button" className="tv-director__skill-details" aria-label={skill.name + "详情"} onClick={() => {
              previousScroll.current = results.current?.scrollTop ?? 0;
              setRules(undefined);
              setDetailError(undefined);
              setDetail(skill);
            }}>详情</button>
          </div>;
        })}
        {visible.length > limit ? <button type="button" onClick={() => setLimit(limit + pageSize)}>
          加载更多 · 已显示 {limit}/{visible.length}
        </button> : null}
        {!visible.length && catalog && (archiveLoaded || (tab !== "我的" && tab !== "收藏")) ? <p>没有匹配的 Skill</p> : null}
      </div>
    </>}
    {archiveError ? <ErrorAlert error={archiveError} label="读取或保存本机 Skill" variant="inline" /> : null}
  </div>;
}
