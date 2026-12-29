import { useInfiniteQuery, type InfiniteData } from "@tanstack/react-query";
import { useEffect, useId, useRef, useState, type RefObject } from "react";
import { ErrorAlert } from "../../components/ErrorAlert";
import { toMediaProxyUrl } from "../../lib/mediaProxy";
import { assetArchiveKey } from "../create/createArchive";
import { useFloatingLayerAnchor } from "../create/useFloatingLayerAnchor";
import type { DirectorInlineReference } from "./directorDraft";
import { LibTVMediaIcon, type LibTVMediaIconName } from "./LibTVMediaIcon";
import type { FeatureLibrarySource, ListFeatureAssets } from "./CanvasFeatureAssetPicker";
import type { DirectorMediaKind, DirectorMediaModelOption, DirectorModelOption } from "./tvDirector";
import type { AssetItem, NodeModelSelection } from "./workspaceModel";

export const directorModelKey = ({ providerId, modelDefinitionId }: NodeModelSelection) => JSON.stringify([providerId, modelDefinitionId]);

export const directorMediaModelKey = (model: DirectorMediaModelOption) =>
  JSON.stringify([model.kind, model.providerId, model.modelDefinitionId]);

export const directorReferenceGroups = ["工作流", "节点", "模型", "资源"] as const;
const pickerScopes = [["all", "全部"], ["favorites", "收藏"], ["mine", "我的"]] as const;
export type DirectorPickerScope = typeof pickerScopes[number][0];
export type DirectorReferenceGroup = typeof directorReferenceGroups[number];

export function directorScopeIncludes(scope: DirectorPickerScope, favorite: boolean, mine: boolean): boolean {
  return scope === "all" || (scope === "favorites" ? favorite : mine);
}

export interface DirectorReferenceChoice {
  readonly id: string;
  readonly label: string;
  readonly description: string;
  readonly icon: LibTVMediaIconName;
  readonly group: DirectorReferenceGroup;
  readonly thumbnail?: string | undefined;
  readonly videoPreview?: string | undefined;
  readonly favorite: boolean;
  readonly toggleFavorite: () => void;
  readonly inline: DirectorInlineReference;
  readonly select: () => void;
}

export interface DirectorReferenceSection {
  readonly group: DirectorReferenceGroup;
  readonly visible: readonly DirectorReferenceChoice[];
  readonly total: number;
  readonly hasMorePages: boolean;
  readonly loadingMore: boolean;
}

export function directorReferenceOptionId(listId: string, choiceId: string) {
  return `${listId}-${encodeURIComponent(choiceId)}`;
}

type DirectorLibraryPage = Awaited<ReturnType<ListFeatureAssets>>;

function useDirectorAssetPages(source: FeatureLibrarySource, enabled: boolean, owner: string, query: string, listAssets: ListFeatureAssets,
  favoriteIds: readonly string[] | undefined) {
  return useInfiniteQuery<DirectorLibraryPage, Error, InfiniteData<DirectorLibraryPage, number>, readonly unknown[], number>({
    queryKey: ["director-reference-assets", source, owner, query, favoriteIds ?? null],
    enabled,
    initialPageParam: 1,
    retry: false,
    refetchOnWindowFocus: false,
    getNextPageParam: (page, _pages, lastPage) => page.hasNext ? lastPage + 1 : undefined,
    queryFn: async ({ pageParam, signal }) => {
      if (!favoriteIds) return listAssets(source, "image", query, pageParam, false, { allKinds: true });
      const wanted = new Set(favoriteIds.filter(id => id.startsWith(source + ":")));
      const items: AssetItem[] = [];
      for (let page = 1; wanted.size; page += 1) {
        signal.throwIfAborted();
        const result = await listAssets(source, "image", query, page, false, { allKinds: true });
        items.push(...result.items.filter(asset => wanted.delete(assetArchiveKey(asset))));
        if (!result.hasNext) break;
      }
      return { items, hasNext: false };
    },
  });
}

export function useDirectorLibraryAssets(open: boolean, query: string, listAssets: ListFeatureAssets, canvasId: string,
  providerId: string | undefined, scope: DirectorPickerScope, favoriteAssetIds: readonly string[]) {
  const [search, setSearch] = useState(query);
  useEffect(() => {
    const timer = window.setTimeout(() => setSearch(query), query ? 180 : 0);
    return () => window.clearTimeout(timer);
  }, [query]);
  const favorites = scope === "favorites" ? favoriteAssetIds : undefined;
  const ready = open && search === query;
  const cloudEnabled = !!providerId && scope !== "mine";
  const local = useDirectorAssetPages("local", ready, canvasId, search, listAssets, favorites);
  const cloud = useDirectorAssetPages("cloud", ready && cloudEnabled, providerId ?? "", search, listAssets, favorites);
  const sources = cloudEnabled ? [local, cloud] : [local];
  const assets = ready ? [...new Map(sources.flatMap(result => result.data?.pages.flatMap(page => page.items) ?? [])
    .map(asset => [assetArchiveKey(asset), asset])).values()] : [];
  return {
    assets,
    loading: open && (!ready || sources.some(result => result.isLoading)),
    loadingMore: ready && sources.some(result => result.isFetchingNextPage),
    hasMore: ready && sources.some(result => result.hasNextPage),
    error: ready ? sources.find(result => result.error)?.error : null,
    loadMore: () => {
      for (const source of sources) if (source.hasNextPage && !source.isFetching) void source.fetchNextPage();
    },
  };
}

export function DirectorPickerScopes({ label, value, onChange, mineHint }: {
  readonly label: string;
  readonly value: DirectorPickerScope;
  readonly onChange: (value: DirectorPickerScope) => void;
  readonly mineHint?: string;
}) {
  return <>
    <div className="tv-director__picker-scopes" role="group" aria-label={label}>
      {pickerScopes.map(([scope, name]) => <button key={scope} type="button" aria-pressed={scope === value}
        onMouseDown={event => event.preventDefault()} onClick={() => onChange(scope)}>{name}</button>)}
    </div>
    {value === "mine" && mineHint ? <p className="tv-director__picker-hint">{mineHint}</p> : null}
  </>;
}

export function DirectorFavoriteButton({ label, favorite, onToggle, tabIndex }: {
  readonly label: string;
  readonly favorite: boolean;
  readonly onToggle: () => void;
  readonly tabIndex?: number;
}) {
  const action = (favorite ? "取消收藏 " : "收藏 ") + label;
  return <button type="button" className="tv-director__picker-favorite" aria-label={action} data-tooltip={action}
    aria-pressed={favorite} tabIndex={tabIndex} onMouseDown={event => event.preventDefault()} onClick={onToggle}>
    <LibTVMediaIcon name={favorite ? "start-f" : "start-l"} size={16} aria-hidden="true" />
  </button>;
}

export function TvDirectorReferenceList({ id, sections, activeId, loading, error, empty, keyboardFocus, onHover, onSelect, onMore }: {
  readonly id: string;
  readonly sections: readonly DirectorReferenceSection[];
  readonly activeId: string | undefined;
  readonly loading: boolean;
  readonly error: unknown;
  readonly empty: string;
  readonly keyboardFocus: boolean;
  readonly onHover: (id: string) => void;
  readonly onSelect: (choice: DirectorReferenceChoice) => void;
  readonly onMore: (section: DirectorReferenceSection) => void;
}) {
  useEffect(() => {
    if (keyboardFocus && activeId) document.getElementById(directorReferenceOptionId(id, activeId))?.scrollIntoView({ block: "nearest" });
  }, [activeId, id, keyboardFocus]);

  return <>
    <div id={id} className="tv-director__reference-list" role="listbox" aria-label="可引用项目">
      {sections.map(section => <div key={section.group} role="group" aria-label={section.group}>
        <div className="tv-director__picker-label" aria-hidden="true">{section.group}
          <span>{section.visible.length}/{section.total}{section.hasMorePages ? "+" : ""}</span>
        </div>
        {section.visible.map(choice => <div key={choice.id} className="tv-director__picker-row" role="presentation"
          onPointerMove={() => onHover(choice.id)}>
          <button type="button" role="option" tabIndex={-1} id={directorReferenceOptionId(id, choice.id)}
            aria-selected={activeId === choice.id} data-tooltip={`${choice.label} · ${choice.description}`}
            onMouseDown={event => event.preventDefault()} onClick={() => onSelect(choice)}>
            <span className="tv-director__reference-thumbnail" aria-hidden="true">
              <LibTVMediaIcon name={choice.icon} size={16} />
              {choice.thumbnail ? <img src={toMediaProxyUrl(choice.thumbnail) ?? choice.thumbnail} alt="" loading="lazy" decoding="async"
                onError={event => { event.currentTarget.hidden = true; }} /> : choice.videoPreview ?
                <video src={`${toMediaProxyUrl(choice.videoPreview) ?? choice.videoPreview}#t=0.1`} muted playsInline preload="metadata"
                  onError={event => { event.currentTarget.hidden = true; }} /> : null}
            </span>
            <span className="tv-director__reference-copy"><strong>{choice.label}</strong><small>{choice.description}</small></span>
          </button>
          <DirectorFavoriteButton label={`${choice.label} · ${choice.description}`} favorite={choice.favorite} onToggle={choice.toggleFavorite}
            tabIndex={activeId === choice.id ? 0 : -1} />
        </div>)}
        {section.visible.length < section.total || section.hasMorePages ? <button type="button"
          className="tv-director__reference-more" disabled={section.loadingMore} onMouseDown={event => event.preventDefault()}
          onClick={() => onMore(section)}>{section.loadingMore ? "正在读取资源…" : `查看更多${section.group}`}</button> : null}
      </div>)}
    </div>
    {error ? <ErrorAlert error={error} label="读取或保存引用" variant="inline" /> : null}
    {loading ? <small role="status">正在读取素材…</small> : !sections.length ? <small role="status">{empty}</small> : null}
  </>;
}

const modelKinds = [{ key: "text", label: "文本" }, { key: "image", label: "图片" }, { key: "video", label: "视频" }] as const;

export function TvDirectorModelPicker({ textModels, textModel, mediaModels, selected, favorites, mine, error,
  fallback, onFavorite, onText, onToggle, onClose, textOnly = false, compactScript = false, anchorRef }: {
  readonly textModels: readonly DirectorModelOption[];
  readonly textModel: DirectorModelOption | undefined;
  readonly mediaModels: readonly DirectorMediaModelOption[];
  readonly selected: readonly DirectorMediaModelOption[];
  readonly favorites: ReadonlySet<string>;
  readonly mine: ReadonlySet<string>;
  readonly error: unknown;
  readonly fallback?: string | undefined;
  readonly onFavorite: (key: string) => void;
  readonly onText: (key: string) => void;
  readonly onToggle: (model: DirectorMediaModelOption) => void;
  readonly onClose: () => void;
  readonly textOnly?: boolean;
  readonly compactScript?: boolean;
  readonly anchorRef?: RefObject<HTMLButtonElement | null> | undefined;
}) {
  const [selectedKind, setKind] = useState<DirectorMediaKind | "text">("text");
  const [scope, setScope] = useState<DirectorPickerScope>("all");
  const kind = textOnly ? "text" : selectedKind;
  const [query, setQuery] = useState("");
  const detailsId = useId();
  const unusedAnchor = useRef(null);
  const { ref } = useFloatingLayerAnchor<HTMLDivElement>({
    open: !!anchorRef, anchorRef: anchorRef ?? unusedAnchor, minWidth: textOnly ? 370 : 430, maxHeight: textOnly ? 276 : 400,
  });
  const keyword = query.trim().toLocaleLowerCase();
  const activeTextKey = textModel && directorModelKey(textModel);
  const options = kind === "text" ? textModels.map(model => {
    const key = directorModelKey(model);
    return { model, key, checked: activeTextKey === key, choose: () => onText(key) };
  }) : mediaModels.filter(model => model.kind === kind).map(model => {
    const key = directorMediaModelKey(model);
    return { model, key, checked: selected.some(item => directorMediaModelKey(item) === key), choose: () => onToggle(model) };
  });
  const visible = options.filter(({ model }) => {
    const id = directorModelKey(model);
    return directorScopeIncludes(scope, favorites.has(id), mine.has(id)) &&
      [model.label, model.providerName, model.remoteModelId, model.family, model.description, ...(model.capabilities ?? [])]
        .some(value => value?.toLocaleLowerCase().includes(keyword));
  });
  const selection = (key: DirectorMediaKind) => selected.filter(model => model.kind === key).map(model => model.label).join("、") || "随节点配置";
  const scopes = <DirectorPickerScopes label="模型筛选" value={scope} onChange={setScope} mineHint="曾在 TV Director 中选过的模型" />;
  const search = <input aria-label={textOnly ? "搜索剧本模型" : "搜索导演模型"}
    placeholder={textOnly ? "搜索剧本模型" : "搜索模型、供应商或能力"} value={query} autoFocus
    onChange={event => setQuery(event.target.value)} onKeyDown={event => { if (event.key === "Enter") event.preventDefault(); }} />;
  return <div ref={ref} className="tv-director__project-picker tv-director__model-picker"
    data-anchored={!!anchorRef || undefined} data-script={textOnly || undefined} data-compact-script={compactScript || undefined}
    role="dialog" aria-label={textOnly ? "选择剧本模型" : "选择导演模型"}>
    <div className="tv-director__picker-header">
      <strong>选择模型</strong>
      {!compactScript ? <button type="button" aria-label="关闭模型选择" onClick={onClose}>×</button> : null}
    </div>
    {fallback ? <p className="tv-director__model-fallback">{fallback}</p> : null}
    {compactScript ? (textModels.length > 6 ? search : null) : textOnly ?
      <div className="tv-director__script-model-toolbar">{scopes}{search}</div> : <>
      {scopes}
      <div role="group" aria-label="模型类型" className="tv-director__model-tabs">
        {modelKinds.map(item => <button key={item.key} type="button" aria-pressed={kind === item.key}
          onClick={() => { setKind(item.key); setQuery(""); }}><strong>{item.label}</strong>
          <small>{item.key === "text" ? textModel?.label ?? "未配置" : selection(item.key)}</small>
        </button>)}
      </div>
      {search}
    </>}
    <div className="tv-director__reference-list tv-director__model-results">
      {visible.map(({ model, key, checked, choose }) => {
        const id = directorModelKey(model);
        const label = [model.label, model.providerName].filter(Boolean).join(" · ");
        const descriptionId = `${detailsId}-${encodeURIComponent(key)}`;
        return <div key={key} className="tv-director__picker-row">
          <button type="button" aria-label={label} aria-describedby={descriptionId} aria-pressed={checked} onClick={choose}>
            <span className="tv-director__model-mark" data-family={model.family} aria-hidden="true">
              {model.family ? model.family.slice(0, 1) : <LibTVMediaIcon name={kind === "text" ? "text-file" :
                kind === "video" ? "menu-q4-video" : "icon-image-filled"} size={19} />}
            </span>
            <span className="tv-director__model-copy">
              <span className="tv-director__model-name"><strong>{model.label}</strong>
                {checked ? <small className="tv-director__model-selected">
                  {textOnly ? <LibTVMediaIcon name="check" size={14} /> : "已选"}</small> : null}</span>
              <span id={descriptionId} className="tv-director__model-copy">
                <small>{[model.providerName, ...(compactScript || model.label === model.remoteModelId ? [] : [model.remoteModelId])]
                  .filter(Boolean).join(" · ")}</small>
                {model.description ? <span className="tv-director__model-description">{model.description}</span> : null}
                {model.capabilities?.length ? <span className="tv-director__model-capabilities">
                  {model.capabilities.map(capability => <span key={capability}>{capability}</span>)}
                </span> : null}
              </span>
            </span>
          </button>
          {!compactScript ? <DirectorFavoriteButton label={label} favorite={favorites.has(id)} onToggle={() => onFavorite(id)} /> : null}
        </div>;
      })}
      {!visible.length ? <p role="status">{keyword ? "没有匹配的模型" : scope === "favorites" ? "暂无收藏的模型"
        : scope === "mine" ? "暂无已选模型" : "请在全局设置启用这一类模型。"}</p> : null}
    </div>
    {error ? <ErrorAlert error={error} label="读取或保存模型收藏" variant="inline" /> : null}
  </div>;
}
