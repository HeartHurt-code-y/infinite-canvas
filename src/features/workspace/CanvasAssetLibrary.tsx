import { useEffect, useRef, useState } from "react";
import { useInfiniteQuery, useQuery, useQueryClient } from "@tanstack/react-query";
import { ChevronDown, ChevronLeft, Ellipsis, Folder, Minimize2, RefreshCw, Search, Upload, X } from "lucide-react";
import { CanvasSelect } from "../../components/CanvasSelect";
import { ErrorAlert } from "../../components/ErrorAlert";
import { ImeInput } from "../../components/ImeTextField";
import { useEscapeHandler } from "../../components/escapeArbiter";
import { isDeletableCloudAssetGroupId } from "../../lib/assetLibrarySupport";
import {
  assetLibraryClient, backendErrorMessage, isDesktopRuntime, listCanvasHistoryMedia, localBase64AssetClient,
  LOCAL_ASSET_UNGROUPED_GROUP_ID, removeCanvasHistoryMedia, subscribeGenerationEvents, toMediaSrc, tosStagingClient,
  type AssetLibraryAccount, type CanvasHistoryMediaItem, type LocalAssetKindTotals,
} from "../../lib/backend";
import { toast } from "../../lib/toast";
import { AssetUploadRow } from "./AssetLibraryViews";
import { artifactFileName } from "./artifactNames";
import { CanvasAssetCollection, LibraryMenuAction, LibraryPopover, libraryItemActions,
  type LibraryAction, type LibraryItem, type LibraryLayout } from "./CanvasAssetCollectionViews";
import { CanvasAssetLibraryDialog, type AssetLibraryView } from "./CanvasAssetLibraryDialog";
import { LibraryDeleteForm, LibraryItemPreview, LibraryMetadataForm, LibraryNameForm, type LibraryAssetMetadata } from "./CanvasAssetLibraryOverlays";
import type { ListFeatureAssets } from "./CanvasFeatureAssetPicker";
import { exportArtifactToDesktop, exportAssetFilesToDesktop, exportCanvasGroupArchive } from "./desktopActions";
import { LibTVMediaIcon } from "./LibTVMediaIcon";
import { ASSET_KIND_LABELS, DEFAULT_CANVAS_ASSET_TAGS, localAssetToItem, type AssetItem, type AssetUploadEntry } from "./workspaceModel";
import "./CanvasAssetLibrary.css";
import "./CanvasAssets.css";

const KINDS = ["all", "image", "video", "audio"] as const;
type Kind = (typeof KINDS)[number];
type Source = "local" | "cloud" | "objects";
const PAGE_SIZE = 30;
const DATA_KEY = "canvas-library-media";
const LOCAL_GROUPS_KEY = ["canvas-library-folders"] as const;
const CLOUD_GROUPS_KEY = "canvas-library-cloud-groups";
const CLOUD_COUNTS_KEY = "canvas-library-cloud-counts";
const TAGS_KEY = ["canvas-library-tags"] as const;
const ITEM_TAGS_KEY = ["canvas-library-item-tags"] as const;
const ORDER_OPTIONS = [{ value: "newest", label: "时间倒序" }, { value: "oldest", label: "时间正序" }];
const PANEL_OPTIONS = { menuClassName: "canvas-panel-menu", menuWidth: 168, menuGap: 4 } as const;

interface CollectionPage {
  readonly items: readonly LibraryItem[];
  readonly hasNext: boolean;
  readonly counts?: LocalAssetKindTotals;
}

function historyItem(history: CanvasHistoryMediaItem): LibraryItem {
  const key = `${history.taskId}#${history.resultIndex}`;
  const src = toMediaSrc(history.finalPath);
  const kind = history.mediaType;
  return { key, history, createdAt: history.createdAt, asset: {
    id: key, kind, meta: "", name: history.displayName || history.finalPath.split(/[\\/]/).pop() || ASSET_KIND_LABELS[kind],
    previewUrl: src, videoUrl: kind === "video" ? src : null, visual: kind === "audio" ? "ambience" : "portrait",
  } };
}

function assetItem(asset: AssetItem, createdAt?: number): LibraryItem {
  return { key: JSON.stringify([asset.source, asset.providerConnectionId, asset.id]), asset,
    ...(createdAt == null ? {} : { createdAt }) };
}

function kindName(kind: Kind) {
  return kind === "all" ? "全部" : ASSET_KIND_LABELS[kind];
}

function KindButtons({ kind, counts, compact = false, onChange }: {
  readonly kind: Kind;
  readonly counts?: LocalAssetKindTotals | undefined;
  readonly compact?: boolean;
  readonly onChange: (kind: Kind) => void;
}) {
  return <div className={compact ? "canvas-library-kind-bar" : "canvas-library-pills"} role="group" aria-label="文件类型">
    {KINDS.map(value => {
      const count = counts ? (value === "all" ? counts.image + counts.video + counts.audio : counts[value]) : null;
      return <button type="button" key={value} aria-pressed={kind === value} onClick={() => onChange(value)}>
        <span>{kindName(value)}</span>
        {count != null ? <small>{count}</small> : null}
      </button>;
    })}
  </div>;
}

function LibraryFilters({ view, expanded, canSort, oldest, onOrder, layout, onLayout, density, onDensity,
  tags, tag, onTag, onAddTag }: {
  readonly view: AssetLibraryView;
  readonly expanded: boolean;
  readonly canSort: boolean;
  readonly oldest: boolean;
  readonly onOrder: (oldest: boolean) => void;
  readonly layout: LibraryLayout;
  readonly onLayout: (layout: LibraryLayout) => void;
  readonly density: number;
  readonly onDensity: (density: number) => void;
  readonly tags: readonly string[];
  readonly tag: string | null;
  readonly onTag: (tag: string | null) => void;
  readonly onAddTag?: (() => void) | undefined;
}) {
  const label = expanded ? "视图管理" : view === "history" ? "排序与视图" : view === "uploads" ? "排序与视图" : "标签与视图";
  const hasActiveFilter = !expanded && view === "saved" && tag != null;
  return <LibraryPopover label={label} className="canvas-library-icon canvas-library-filter-trigger" active={hasActiveFilter}
    trigger={<LibTVMediaIcon name="panel-view-settings" size={14} />} role="dialog" wide={expanded}>
    {close => <div className="canvas-library-filters">
      {expanded ? <label>视图密度<input aria-label="视图密度" type="range" min={100} max={232} step={11}
        value={density} onChange={event => { onLayout("grid"); onDensity(event.currentTarget.valueAsNumber); }} /></label>
        : view === "saved" && (tags.length > 0 || onAddTag != null) ? <>
          <span>标签</span>
          <div className="canvas-library-filter-options">
            {tags.map(value => <button key={value} type="button" aria-pressed={tag === value}
              onClick={() => { onTag(tag === value ? null : value); close(); }}>{value}</button>)}
            {onAddTag ? <button type="button" onClick={() => { close(); onAddTag(); }}>新建标签</button> : null}
          </div>
        </> : null}
      {canSort ? <>
        <CanvasSelect {...PANEL_OPTIONS} ariaLabel="排序" className="canvas-library-filter-select" value={oldest ? "oldest" : "newest"}
          triggerValue={{ label: oldest ? "排序　时间正序" : "排序　时间倒序" }} options={ORDER_OPTIONS}
          onChange={value => { onOrder(value === "oldest"); }} />
      </> : null}
      <span>视图</span>
      <div className="canvas-library-filter-options">
        <button type="button" aria-pressed={layout === "grid"} onClick={() => { onLayout("grid"); close(); }}>宫格</button>
        <button type="button" aria-pressed={layout === "list"} onClick={() => { onLayout("list"); close(); }}>列表</button>
      </div>
    </div>}
  </LibraryPopover>;
}

export interface CanvasAssetLibraryProps {
  readonly active: boolean;
  readonly canvasId: string;
  readonly onClose: () => void;
  readonly listAssets: ListFeatureAssets;
  readonly cloudAccounts: readonly AssetLibraryAccount[];
  readonly cloudAccount: AssetLibraryAccount | null;
  readonly cloudAccountsLoading: boolean;
  readonly cloudAccountsError: unknown;
  readonly cloudAccountsRevision: number;
  readonly onCloudAccountsRetry: () => void;
  readonly onCloudProvider: (id: string) => void;
  readonly onCreateCloudGroup: () => void;
  readonly onDeleteCloudGroup: (id: string) => Promise<void>;
  readonly onOpenSharedAssets?: (() => void) | undefined;
  readonly onOpenRealPerson?: (() => void) | undefined;
  readonly onPullObjectStorage?: (() => void) | undefined;
  readonly pullingBucket?: boolean | undefined;
  readonly uploads: readonly AssetUploadEntry[];
  readonly onDismissUpload: (id: string) => void;
  readonly onUpload: (source: Source, groupId: string | null) => Promise<number>;
  readonly onDataChanged: () => void;
  readonly onPlaceAssets: (assets: readonly AssetItem[]) => void;
  readonly onDropAsset: (asset: AssetItem, x: number, y: number) => void;
  readonly onPlaceHistory: (items: readonly CanvasHistoryMediaItem[], drop?: { readonly x: number; readonly y: number }) => Promise<boolean>;
  readonly onEditHistory: (item: CanvasHistoryMediaItem) => void;
  readonly onSendToAgent: (items: readonly LibraryItem[]) => boolean;
  readonly localRevision: unknown;
  readonly cloudRevision: unknown;
  readonly cloudGroupsRevision: unknown;
}

export function CanvasAssetLibrary(props: CanvasAssetLibraryProps) {
  const { active, canvasId, cloudAccount, cloudAccounts } = props;
  const cloudAccountId = cloudAccount?.id ?? null;
  const queryClient = useQueryClient();
  const [view, setView] = useState<AssetLibraryView>("history");
  const [expanded, setExpanded] = useState(false);
  const [projectOnly, setProjectOnly] = useState(false);
  const [kind, setKind] = useState<Kind>("all");
  const [oldest, setOldest] = useState(false);
  const [layout, setLayout] = useState<LibraryLayout>("grid");
  const [density, setDensity] = useState(144);
  const [source, setSource] = useState<Source>("local");
  const [folderSelection, setFolderSelection] = useState<{ scope: string; id: string } | null>(null);
  const [tag, setTag] = useState<string | null>(null);
  const [searchOpen, setSearchOpen] = useState(false);
  const [search, setSearch] = useState("");
  const [query, setQuery] = useState("");
  const [selected, setSelected] = useState<ReadonlySet<string>>(() => new Set());
  const [previewKey, setPreviewKey] = useState<string | null>(null);
  const [edit, setEdit] = useState<{ item: LibraryItem; editing: boolean } | null>(null);
  const [create, setCreate] = useState<"folder" | "tag" | null>(null);
  const [deleteQueue, setDeleteQueue] = useState<readonly LibraryItem[] | null>(null);
  const [deleteFolder, setDeleteFolder] = useState<{ id: string; name: string } | null>(null);
  const [downloadBusy, setDownloadBusy] = useState(false);
  const scroll = useRef<HTMLDivElement>(null);
  const loadMore = useRef<HTMLButtonElement>(null);
  const searchInput = useRef<HTMLInputElement>(null);
  const api = isDesktopRuntime();
  const localEnabled = active && api && (view === "saved" || edit != null);
  const localGroups = useQuery({ queryKey: LOCAL_GROUPS_KEY, queryFn: localBase64AssetClient.listGroups, enabled: localEnabled });
  const personalTags = useQuery({ queryKey: TAGS_KEY, queryFn: () => localBase64AssetClient.listTags(), enabled: localEnabled });
  const objectStorage = useQuery({ queryKey: ["canvas-library-object-storage"], queryFn: tosStagingClient.getConfig,
    enabled: active && api && view === "saved" });
  const activeSource: Source = source === "objects" && (view !== "saved" || objectStorage.isSuccess && !objectStorage.data?.enabled)
    ? "local" : source;
  const cloudView = view !== "history" && activeSource === "cloud";
  const localUploads = view === "uploads" && !cloudView;
  const collectionView = cloudView ? "saved" : view;
  const sourceScope = cloudView ? cloudAccountId ?? "cloud" : activeSource;
  const folder = folderSelection?.scope === sourceScope ? folderSelection.id : null;
  const cloudGroupsQuery = useQuery({
    queryKey: [CLOUD_GROUPS_KEY, cloudAccountId],
    queryFn: () => assetLibraryClient.listAssetGroups(cloudAccountId!),
    enabled: active && api && cloudView && cloudAccountId != null,
    staleTime: 30_000,
    retry: false,
  });
  const cloudCountsQuery = useQuery({
    queryKey: [CLOUD_COUNTS_KEY, cloudAccountId, folder],
    queryFn: async () => assetLibraryClient.countAssetsByKind?.({ providerConnectionId: cloudAccountId!, groupId: folder }) ?? null,
    enabled: active && api && cloudView && cloudAccountId != null && assetLibraryClient.countAssetsByKind != null,
    staleTime: 60_000,
    retry: false,
  });
  const tags = [...new Set([...DEFAULT_CANVAS_ASSET_TAGS, ...(personalTags.data ?? [])])];
  const scope = projectOnly ? canvasId : null;
  const folderFilter = folder ?? (view === "saved" && activeSource === "local" && !query && tag == null ? LOCAL_ASSET_UNGROUPED_GROUP_ID : null);
  const data = useInfiniteQuery({
    queryKey: [DATA_KEY, collectionView, collectionView === "saved" ? [sourceScope, folderFilter, tag, query] : scope,
      kind, oldest],
    initialPageParam: 1,
    enabled: active && api && (!cloudView || cloudAccountId != null),
    retry: false,
    queryFn: async ({ pageParam }): Promise<CollectionPage> => {
      if (view === "history") {
        const page = await listCanvasHistoryMedia(kind === "all" ? null : kind, pageParam, PAGE_SIZE, {
          canvasId: scope, oldestFirst: oldest,
        });
        return { items: page.items.map(historyItem), counts: page.kindTotals, hasNext: pageParam * PAGE_SIZE < page.total };
      }
      if (activeSource === "local") {
        const page = await localBase64AssetClient.listAssets({
          mediaType: kind === "all" ? null : kind, oldestFirst: oldest, page: pageParam, pageSize: PAGE_SIZE,
          ...(localUploads ? { uploadedOnly: true, ...(scope ? { canvasId: scope } : {}) } :
            { groupId: folderFilter, tag, name: query || null }),
        });
        return { items: page.items.map(record => assetItem(localAssetToItem(record), record.createdAt)),
          counts: page.kindTotals, hasNext: pageParam * PAGE_SIZE < page.total };
      }
      const page = await props.listAssets(activeSource, kind === "all" ? "image" : kind, query, pageParam, oldest,
        { allKinds: kind === "all", ...(folder ? { groupId: folder } : {}), ...(cloudAccountId ? { cloudAccountId } : {}) });
      const providerDisplayName = cloudView && cloudAccount
        ? `${cloudAccount.providerDisplayName} · ${cloudAccount.label}` : null;
      return { items: page.items.map(asset => assetItem(providerDisplayName ? { ...asset, providerDisplayName } : asset)),
        hasNext: page.hasNext, ...(page.counts ? { counts: page.counts } : {}) };
    },
    getNextPageParam: (last, pages) => last.hasNext ? pages.length + 1 : undefined,
  });
  const { hasNextPage, fetchNextPage, isFetchingNextPage } = data;
  const items = [...new Map(data.data?.pages.flatMap(page => page.items.map(item => [item.key, item] as const))).values()];
  const counts = cloudView ? (cloudCountsQuery.data ?? undefined) : data.data?.pages[0]?.counts;
  const byKey = new Map(items.map(item => [item.key, item]));
  const picked = [...selected].flatMap(key => {
    const item = byKey.get(key);
    return item ? [item] : [];
  });
  const previewIndex = previewKey ? items.findIndex(item => item.key === previewKey) : -1;
  const preview = items[previewIndex];
  const visibleGroups = activeSource === "local"
    ? localGroups.data ?? []
    : cloudView
      ? (cloudGroupsQuery.data ?? [])
      : [];
  const currentFolder = visibleGroups.find(group => group.id === folder);

  useEffect(() => {
    if (!active) {
      setExpanded(false);
      setSelected(new Set());
      setPreviewKey(null);
      setEdit(null);
      setCreate(null);
      setDeleteQueue(null);
      setDeleteFolder(null);
    }
  }, [active]);
  useEffect(() => {
    if (!active || !api) return;
    return subscribeGenerationEvents(eventName => {
      if (eventName === "generation:result-saved") void queryClient.invalidateQueries({ queryKey: [DATA_KEY, "history"] });
    });
  }, [active, api, queryClient]);
  useEffect(() => {
    if (!active || !api) return;
    void queryClient.invalidateQueries({ queryKey: [DATA_KEY, "uploads"] });
    void queryClient.invalidateQueries({ queryKey: [DATA_KEY, "saved"] });
    void queryClient.invalidateQueries({ queryKey: LOCAL_GROUPS_KEY });
    void queryClient.invalidateQueries({ queryKey: [CLOUD_COUNTS_KEY] });
    void queryClient.invalidateQueries({ queryKey: [CLOUD_GROUPS_KEY] });
  }, [active, api, props.localRevision, props.cloudRevision, props.cloudGroupsRevision, props.cloudAccountsRevision, queryClient]);
  useEffect(() => {
    const timer = window.setTimeout(() => setQuery(search.trim()), 250);
    return () => window.clearTimeout(timer);
  }, [search]);
  useEffect(() => {
    if (scroll.current) scroll.current.scrollTop = 0;
  }, [view, scope, kind, oldest, sourceScope, folder, tag, query]);
  useEffect(() => {
    if (!loadMore.current || !hasNextPage || isFetchingNextPage) return;
    const observer = new IntersectionObserver(entries => {
      if (entries.some(entry => entry.isIntersecting)) void fetchNextPage();
    }, { root: scroll.current });
    observer.observe(loadMore.current);
    return () => observer.disconnect();
  }, [expanded, fetchNextPage, hasNextPage, isFetchingNextPage, view]);

  const clearSelection = () => setSelected(new Set());
  useEscapeHandler({ canHandle: () => true, handle: clearSelection }, active && picked.length > 0 && !preview && !edit && !deleteQueue && !create);
  const changeView = (next: AssetLibraryView) => {
    if (view === next) return;
    setView(next);
    setKind("all");
    setSearch("");
    setQuery("");
    setSearchOpen(false);
    clearSelection();
  };
  const changeSource = (next: Source, providerId?: string) => {
    setSource(next);
    setFolderSelection(null);
    setTag(null);
    setSearch("");
    setQuery("");
    clearSelection();
    if (!providerId || providerId === cloudAccount?.providerConnectionId) return;
    const account = cloudAccounts.find(candidate => candidate.providerConnectionId === providerId);
    if (account) props.onCloudProvider(account.id);
  };
  const changeCloudAccount = (id: string) => {
    setFolderSelection(null);
    setPreviewKey(null);
    setSearch("");
    setQuery("");
    clearSelection();
    props.onCloudProvider(id);
  };
  const changeSearch = () => {
    if (searchOpen) { setSearch(""); setQuery(""); }
    else requestAnimationFrame(() => searchInput.current?.focus({ preventScroll: true }));
    setSearchOpen(!searchOpen);
  };
  const refresh = async () => {
    await Promise.all([
      queryClient.invalidateQueries({ queryKey: [DATA_KEY] }),
      queryClient.invalidateQueries({ queryKey: LOCAL_GROUPS_KEY }),
      queryClient.invalidateQueries({ queryKey: [CLOUD_GROUPS_KEY] }),
      queryClient.invalidateQueries({ queryKey: [CLOUD_COUNTS_KEY] }),
    ]);
    props.onDataChanged();
  };
  const upload = (targetSource: Source = activeSource) => {
    const targetFolder = localUploads ? null : folder;
    void props.onUpload(targetSource, targetFolder).then(count => { if (count > 0) return refresh(); })
      .catch(error => toast.error(backendErrorMessage(error)));
  };
  const changeFolder = (next: string | null) => {
    setFolderSelection(next == null ? null : { scope: sourceScope, id: next });
    clearSelection();
  };
  const changeTag = (next: string | null) => { setTag(next); clearSelection(); };
  const changeKind = (next: Kind) => { setKind(next); clearSelection(); };
  const changeScope = (next: boolean) => { setProjectOnly(next); clearSelection(); };
  const closeLibrary = () => { setExpanded(false); props.onClose(); };
  const moveSelection = (entries: readonly LibraryItem[]) => {
    const keys = entries.map(item => item.key);
    setSelected(previous => {
      const next = new Set(previous);
      if (keys.every(key => previous.has(key))) keys.forEach(key => next.delete(key));
      else keys.forEach(key => next.add(key));
      return next;
    });
  };
  const closeItem = () => { setPreviewKey(null); setExpanded(false); clearSelection(); };
  const putOnCanvas = async (entries: readonly LibraryItem[]) => {
    const history = entries.flatMap(item => item.history ? [item.history] : []);
    if (history.length > 0) {
      if (!await props.onPlaceHistory(history)) return;
    } else props.onPlaceAssets(entries.map(item => item.asset));
    closeItem();
  };
  const download = async (entries: readonly LibraryItem[]) => {
    if (downloadBusy) return;
    setDownloadBusy(true);
    try {
      const generated = entries.flatMap(item => item.history ? [{
        path: item.history.finalPath, name: artifactFileName(item.asset.name, item.history.finalPath),
      }] : []);
      const only = generated[0];
      if (only && generated.length === 1) await exportArtifactToDesktop(only.path, only.name);
      else if (generated.length > 1) await exportCanvasGroupArchive("生成历史", generated);
      else {
        const result = await exportAssetFilesToDesktop(entries.map(item => item.asset));
        if (result?.failures.length) toast.error(`已下载 ${result.saved} 项，${result.failures.length} 项失败`, { description: result.failures.join("\n") });
        else if (result) toast.success(`已下载 ${result.saved} 项资产`);
      }
    } catch (error) { toast.error("下载资产失败", { description: backendErrorMessage(error) }); }
    finally { setDownloadBusy(false); }
  };
  const dispatch = (action: LibraryAction, item: LibraryItem) => {
    switch (action) {
      case "place": void putOnCanvas([item]).catch(error => toast.error(backendErrorMessage(error))); break;
      case "edit": if (item.history) { closeItem(); props.onEditHistory(item.history); } break;
      case "agent": if (props.onSendToAgent([item])) closeItem(); break;
      case "save": setEdit({ item, editing: false }); break;
      case "metadata": setEdit({ item, editing: true }); break;
      case "download": void download([item]); break;
      case "delete": setDeleteQueue([item]); break;
    }
  };
  const remove = async (entries: readonly LibraryItem[]) => {
    const failures: string[] = [];
    const deleted = new Set<string>();
    for (const item of entries) {
      try {
        if (item.history) await removeCanvasHistoryMedia(item.history.taskId, item.history.resultIndex);
        else if (localUploads) await localBase64AssetClient.removeUpload(item.asset.id, scope);
        else if (item.asset.id.startsWith("local-b64-")) await localBase64AssetClient.deleteAsset({ id: item.asset.id });
        else if (item.asset.providerConnectionId) await assetLibraryClient.deleteAsset({ providerConnectionId: item.asset.providerConnectionId, id: item.asset.id });
        else throw new Error("找不到资产来源。");
        deleted.add(item.key);
      } catch (error) { failures.push(`${item.asset.name}：${backendErrorMessage(error)}`); }
    }
    setDeleteQueue(previous => previous?.filter(item => !deleted.has(item.key)) ?? null);
    setSelected(previous => new Set([...previous].filter(key => !deleted.has(key))));
    if (previewKey && deleted.has(previewKey)) setPreviewKey(null);
    await refresh();
    if (failures.length) throw new Error(failures.join("\n"));
  };
  const saveMetadata = async (request: NonNullable<typeof edit>, metadata: LibraryAssetMetadata) => {
    const media = request.item.history;
    const { providerConnectionId, id } = request.item.asset;
    if (request.editing && providerConnectionId) {
      await assetLibraryClient.renameAsset({ providerConnectionId, id, name: metadata.name });
      await refresh();
      toast.success("已更新资产名称");
      return;
    }
    const assetId = media ? (await localBase64AssetClient.importAsset({
      localPath: media.finalPath, name: metadata.name, groupId: metadata.groupId,
    })).id : request.item.asset.id;
    await localBase64AssetClient.updateMetadata(assetId, metadata.name, metadata.groupId, metadata.tags);
    await queryClient.invalidateQueries({ queryKey: [...ITEM_TAGS_KEY, assetId] });
    await refresh();
    toast.success(request.editing ? "已更新资产信息" : "已保存到个人资产");
  };

  if (!active) return null;
  const filters = <LibraryFilters key={view} view={collectionView} expanded={expanded} canSort={!cloudView}
    oldest={oldest} onOrder={setOldest} layout={layout} onLayout={setLayout}
    density={density} onDensity={setDensity} tags={activeSource === "local" ? tags : []} tag={tag} onTag={changeTag}
    onAddTag={activeSource === "local" && api ? () => setCreate("tag") : undefined} />;
  const channels = new Map(cloudAccounts.map(account => [account.providerConnectionId, account.providerDisplayName] as const));
  const sourceOptions = [{ id: "local", label: "个人资产", source: "local" },
    ...[...channels].map(([id, label]) => ({ id, label, source: "cloud" as const })),
    ...(!channels.size ? [{ id: "cloud", label: "云端素材库", source: "cloud" as const }] : []),
    ...(view === "saved" && objectStorage.data?.enabled ? [{ id: "objects", label: "对象存储", source: "objects" as const }] : [])] as const;
  const sourceId = cloudView ? cloudAccount?.providerConnectionId ?? "cloud" : activeSource;
  const sourceLabel = sourceOptions.find(option => option.id === sourceId)?.label ?? "云端素材库";
  const canUpload = api && (!cloudView || cloudAccountId != null);
  const newAsset = <LibraryPopover label="新建与更多" className="canvas-library-icon"
    trigger={<LibTVMediaIcon name="panel-add" size={16} />}>
    {close => <>
      <button type="button" role="menuitem" disabled={!canUpload} onClick={() => { close(); upload(); }}>上传资产</button>
      {activeSource !== "objects" && <button type="button" role="menuitem" disabled={!canUpload} onClick={() => {
        close();
        if (activeSource === "local") setCreate("folder");
        else props.onCreateCloudGroup();
      }}>新建文件夹</button>}
      {activeSource === "objects" && props.onPullObjectStorage ? <button type="button" role="menuitem"
        disabled={props.pullingBucket} onClick={() => { close(); props.onPullObjectStorage?.(); }}>
        {props.pullingBucket ? "正在同步存储桶…" : "同步存储桶"}
      </button> : null}
      {props.onOpenSharedAssets ? <button type="button" role="menuitem" onClick={() => { close(); props.onOpenSharedAssets?.(); }}>共享资产</button> : null}
      {activeSource === "cloud" && props.onOpenRealPerson ? <button type="button" role="menuitem"
        onClick={() => { close(); props.onOpenRealPerson?.(); }}>真人素材</button> : null}
    </>}
  </LibraryPopover>;
  const projectScope = <div className="canvas-library-scope" role="group" aria-label="项目范围">
    <button type="button" aria-pressed={projectOnly} onClick={() => changeScope(true)}>本项目</button>
    <button type="button" aria-pressed={!projectOnly} onClick={() => changeScope(false)}>全部项目</button>
  </div>;
  const sourceButtons = <div className="canvas-library-scope canvas-library-channels" role="group" aria-label="资产来源">
    {expanded ? sourceOptions.map(option => <button type="button" key={option.id} aria-pressed={sourceId === option.id}
      onClick={() => changeSource(option.source, option.source === "cloud" ? option.id : undefined)}>{option.label}</button>) :
      <LibraryPopover label="切换资产来源" align="start" className="canvas-library-source" trigger={<><span>{sourceLabel}</span><ChevronDown size={12} /></>}>
        {close => sourceOptions.map(option => <button type="button" role="menuitem" key={option.id} aria-current={sourceId === option.id}
          onClick={() => { changeSource(option.source, option.source === "cloud" ? option.id : undefined); close(); }}>{option.label}</button>)}
      </LibraryPopover>}
  </div>;
  const header = <header className="canvas-library-bar">
    {view === "history" ? projectScope : sourceButtons}
    <div className="canvas-library-bar__actions">
      {expanded ? <>
        <button type="button" className="canvas-library-icon" aria-label="收起资产库" data-tooltip="收起资产库" onClick={() => setExpanded(false)}><Minimize2 size={16} /></button>
        <button type="button" className="canvas-library-icon" aria-label="关闭" data-tooltip="关闭资产库" onClick={closeLibrary}><X size={16} /></button>
      </> : <>
        {collectionView === "saved" ? <>
          <button type="button" className="canvas-library-icon" aria-label="上传素材" data-tooltip="上传素材" disabled={!canUpload}
            onClick={() => upload()}><Upload size={14} /></button>
          <button type="button" className="canvas-library-icon" aria-label="搜索资产" data-tooltip="搜索资产" aria-expanded={searchOpen}
            onClick={changeSearch}><Search size={14} /></button>
          {newAsset}
        </> : localUploads ? (
          <button type="button" className="canvas-library-upload" aria-label="上传素材" data-tooltip="上传本地素材" disabled={!api}
            onClick={() => upload("local")}><Upload size={13} /><span>上传</span></button>
        ) : null}
        {filters}
        <button type="button" className="canvas-library-expand" onClick={() => setExpanded(true)}>
          <LibTVMediaIcon name="icon-arrow-expand-24" size={14} />展开
        </button>
      </>}
    </div>
  </header>;
  const emptyMessage = !api ? "请在桌面应用中打开资产库" : cloudView && !cloudAccountId
    ? props.cloudAccountsLoading ? "正在读取素材库渠道…" : channels.size ? "请选择云端素材库和 Key" : "请在全局设置中配置云端素材库渠道"
    : data.isPending ? "加载中…" : query ? "未找到匹配的资产" :
    kind !== "all"
      ? (collectionView === "saved" ? `当前暂无${ASSET_KIND_LABELS[kind]}资产` : localUploads ? `暂无上传的${ASSET_KIND_LABELS[kind]}` : `暂无${ASSET_KIND_LABELS[kind]}生成历史`)
      : (collectionView === "saved" ? "当前暂无资产" : localUploads ? "暂无上传的资源" : "暂无生成历史");
  const refreshCloud = () => {
    void data.refetch();
    void cloudGroupsQuery.refetch();
    if (assetLibraryClient.countAssetsByKind) void cloudCountsQuery.refetch();
  };
  const body = <>
    {localUploads ? <div className="canvas-library-context">{projectScope}</div> : null}
    {cloudView && cloudAccount ? <div className="canvas-library-context canvas-library-scope" role="group" aria-label="素材库 Key">
      <LibraryPopover label="切换素材库 Key" align="start" className="canvas-library-source"
        trigger={<><span>Key · {cloudAccount.label}</span><ChevronDown size={12} /></>}>
        {close => cloudAccounts.filter(account => account.providerConnectionId === cloudAccount.providerConnectionId)
          .map(account => <button type="button" role="menuitem" key={account.id} aria-current={cloudAccountId === account.id}
            onClick={() => { changeCloudAccount(account.id); close(); }}>{account.label}</button>)}
      </LibraryPopover>
      <button type="button" className="canvas-library-icon" aria-label="重新拉取素材" data-tooltip="重新拉取素材"
        disabled={data.isFetching} onClick={refreshCloud}><RefreshCw size={14} /></button>
    </div> : null}
    {expanded ? <>
      <div className="canvas-library-wide-tools">
        <KindButtons kind={kind} counts={counts} onChange={changeKind} />
        <div className="canvas-library-bar__actions">
          {collectionView === "saved" ? <>
            <button type="button" aria-label="搜索" className="canvas-library-icon" data-tooltip="搜索资产"
              aria-expanded={searchOpen} onClick={changeSearch}><Search size={16} /></button>
            {filters}
            <button type="button" className="canvas-library-new" disabled={!canUpload} onClick={() => upload()}>
              <Upload size={14} />上传素材
            </button>
            {newAsset}
          </> : localUploads ? <>
            {filters}
            <button type="button" className="canvas-library-new" disabled={!api} onClick={() => upload("local")}>
              <Upload size={14} />上传素材
            </button>
          </> : filters}
        </div>
      </div>
      {view === "saved" && activeSource === "local" ? <div className="canvas-library-tag-bar">
        <div className="canvas-library-pills" role="group" aria-label="资产标签">
          <button type="button" aria-pressed={tag == null} onClick={() => changeTag(null)}>全部标签</button>
          {tags.map(value => <button type="button" key={value} aria-pressed={tag === value}
            onClick={() => changeTag(tag === value ? null : value)}>{value}</button>)}
          {api ? <button type="button" onClick={() => setCreate("tag")}><LibTVMediaIcon name="panel-add" size={14} />新建标签</button> : null}
        </div>
      </div> : null}
    </> : <>
      <KindButtons kind={kind} counts={counts} compact onChange={changeKind} />
      {view === "saved" && activeSource === "local" && tag != null ? <div className="canvas-library-active-tag">
        <span>标签：{tag}</span>
        <button type="button" aria-label="清除标签筛选" onClick={() => changeTag(null)}><X size={12} /></button>
      </div> : null}
    </>}
    {collectionView === "saved" && (searchOpen || expanded) ? <div className="canvas-library-search">
      <Search size={14} /><ImeInput ref={searchInput} type="search" placeholder="搜索资产" aria-label="搜索资产"
        value={search} onValueChange={value => { setSearch(value); clearSelection(); }}
        onKeyDown={event => {
          if (event.key === "Enter" && !event.nativeEvent.isComposing) setQuery(search.trim());
          if (event.key === "Escape" && !event.nativeEvent.isComposing) {
            event.preventDefault(); event.stopPropagation(); setSearch(""); setQuery(""); setSearchOpen(false);
          }
        }} />
      {search || searchOpen ? <button type="button" className="canvas-library-icon" aria-label="关闭搜索"
        onClick={() => { setSearch(""); setQuery(""); setSearchOpen(false); }}><X size={13} /></button> : null}
    </div> : null}
    {collectionView === "saved" && currentFolder ? <button type="button" className="canvas-library-folder-back" onClick={() => changeFolder(null)}>
      <ChevronLeft size={14} />{currentFolder.name}
    </button> : null}
    {(view === "saved" || view === "uploads") && props.uploads.length ? <ul className="asset-uploads canvas-library-uploads" aria-label="上传进度">
      {props.uploads.map(entry => <AssetUploadRow key={entry.jobId} entry={entry} onDismiss={() => props.onDismissUpload(entry.jobId)} />)}
    </ul> : null}
    <div ref={scroll} className="canvas-library-scroll" data-view={collectionView} aria-busy={data.isFetching || cloudView && props.cloudAccountsLoading}>
      {collectionView === "saved" && !folder && !query && !tag && visibleGroups.length > 0 ? <div className="canvas-library-folders">
        {visibleGroups.map(group => <div key={group.id}>
          <button type="button" className="canvas-library-folder" onClick={() => changeFolder(group.id)}>
            <Folder size={24} /><span>{group.name}</span>
          </button>
          {activeSource === "local" || isDeletableCloudAssetGroupId(group.id) ? (
            <LibraryPopover label={`${group.name}更多操作`} className="canvas-library-folder__menu" trigger={<Ellipsis size={16} />}>
              {close => <button type="button" role="menuitem" data-danger onClick={() => { close(); setDeleteFolder(group); }}>删除文件夹</button>}
            </LibraryPopover>
          ) : null}
        </div>)}
      </div> : null}
      {cloudView && !cloudAccount && props.cloudAccountsError != null ? <ErrorAlert label="读取素材库渠道失败" error={props.cloudAccountsError}
        action={<button type="button" onClick={props.onCloudAccountsRetry}>重试</button>} /> : null}
      {data.isError && <ErrorAlert label="读取资产失败" error={data.error}
        action={<button type="button" onClick={cloudView ? refreshCloud : () => { void data.refetch(); }}>重试</button>} />}
      {cloudView && data.isSuccess && cloudGroupsQuery.isError ? <ErrorAlert label="读取资产分组失败" error={cloudGroupsQuery.error}
        action={<button type="button" onClick={() => { void cloudGroupsQuery.refetch(); }}>重试</button>} /> : null}
      <CanvasAssetCollection items={items} view={collectionView} expanded={expanded} selected={selected} layout={layout} density={density}
        onPick={item => moveSelection([item])} onPickGroup={moveSelection} onPreview={item => setPreviewKey(item.key)} onAction={dispatch}
        onDrop={(item, x, y) => {
          if (item.history) void props.onPlaceHistory([item.history], { x, y }).catch(error => toast.error(backendErrorMessage(error)));
          else props.onDropAsset(item.asset, x, y);
        }} />
      {hasNextPage ? <button ref={loadMore} className="canvas-library-more" type="button" disabled={isFetchingNextPage}
        onClick={() => { void fetchNextPage(); }}>{isFetchingNextPage ? "加载中…" : "加载更多"}</button> : null}
      {!items.length && !data.isError && (collectionView !== "saved" || folder || !visibleGroups.length || tag || query) ? <div className="canvas-library-empty" role="status">
        <LibTVMediaIcon name="page-cross" size={32} />
        <p>{emptyMessage}</p>
        {data.isSuccess && !query && view !== "history" && canUpload ? <button type="button" onClick={() => upload()}>上传素材</button> : null}
      </div> : null}
    </div>
    {picked.length > 0 ? <div className="canvas-library-batch" role="region" aria-label="批量操作">
      <button type="button" className="canvas-library-icon" aria-label="清除选择" onClick={clearSelection}><X size={14} /></button>
      <label><input type="checkbox" aria-label={`已选 ${picked.length} 项`} checked={picked.length === items.length}
        ref={element => { if (element) element.indeterminate = picked.length < items.length; }}
        onChange={() => moveSelection(items)} />已选 {picked.length} 项</label>
      <LibraryPopover label="更多操作" className="canvas-library-icon" trigger={<Ellipsis size={16} />} above>
        {close => <>
          {view === "saved" && activeSource === "local" && <CanvasSelect {...PANEL_OPTIONS} ariaLabel="移动到" value=""
            options={[{ value: "root", label: "根文件夹" }, ...(localGroups.data ?? []).map(group => ({ value: group.id, label: group.name }))]}
            onChange={value => {
              close();
              void localBase64AssetClient.moveAssets({ assetIds: picked.map(item => item.asset.id), groupId: value === "root" ? null : value })
                .then(() => { clearSelection(); return refresh(); }).catch(error => toast.error(backendErrorMessage(error)));
            }} />}
          {picked.every(item => libraryItemActions(item, collectionView).includes("delete")) && <LibraryMenuAction action="delete"
            onClick={() => { close(); setDeleteQueue(picked); }} />}
        </>}
      </LibraryPopover>
      <button type="button" className="canvas-library-icon" aria-label="下载" data-tooltip="下载" disabled={downloadBusy}
        onClick={() => { void download(picked); }}><LibTVMediaIcon name="download" size={16} /></button>
      <LibraryPopover label="添加到" className="canvas-library-batch__add" trigger={<>添加到 <ChevronDown size={13} /></>} above>
        {close => <>
          <LibraryMenuAction action="place" onClick={() => { close(); void putOnCanvas(picked).catch(error => toast.error(backendErrorMessage(error))); }} />
          {picked.length === 1 && picked[0]?.history && <LibraryMenuAction action="edit" onClick={() => { close(); dispatch("edit", picked[0]!); }} />}
          <LibraryMenuAction action="agent" onClick={() => { close(); if (props.onSendToAgent(picked)) closeItem(); }} />
        </>}
      </LibraryPopover>
    </div> : null}
  </>;
  return <>
    <CanvasAssetLibraryDialog view={view} projectOnly={projectOnly} source={activeSource === "local" ? "local" : "cloud"}
      inline={!expanded} onViewChange={changeView} onClose={closeLibrary} onScopeChange={changeScope} onSourceChange={changeSource}
      header={header}>{body}</CanvasAssetLibraryDialog>
    {preview && <LibraryItemPreview key={preview.key} item={preview} previous={previewIndex > 0} next={previewIndex < items.length - 1}
      onStep={step => { const next = items[previewIndex + step]; if (next) setPreviewKey(next.key); }}
      onClose={() => setPreviewKey(null)} onAction={action => dispatch(action, preview)}
      showSave={collectionView !== "saved"} showMetadata={libraryItemActions(preview, collectionView).includes("metadata")}
      canDelete={libraryItemActions(preview, collectionView).includes("delete")} />}
    {edit && <LibraryMetadataForm key={edit.item.key} item={edit.item} editing={edit.editing}
      groups={localGroups.data ?? []} tags={tags} onClose={() => setEdit(null)} onSubmit={value => saveMetadata(edit, value)} />}
    {create && <LibraryNameForm folder={create === "folder"} onClose={() => setCreate(null)} onSubmit={async name => {
      if (create === "folder") {
        await localBase64AssetClient.createGroup({ name });
        await refresh();
      } else {
        await localBase64AssetClient.createTag(name);
        await queryClient.invalidateQueries({ queryKey: TAGS_KEY });
      }
    }} />}
    {deleteQueue && <LibraryDeleteForm title="删除资产" description={
      view === "history" ? `将从生成历史移除 ${deleteQueue.length} 项记录，画布引用的文件仍可使用。` :
        localUploads ? `将从上传记录移除 ${deleteQueue.length} 项资产。` :
          `确定从资产库删除这 ${deleteQueue.length} 项资产？`
    } onClose={() => setDeleteQueue(null)} onConfirm={() => remove(deleteQueue)} />}
    {deleteFolder && <LibraryDeleteForm title="删除文件夹" description={`确定删除文件夹「${deleteFolder.name}」？`}
      onClose={() => setDeleteFolder(null)} onConfirm={async () => {
        if (activeSource === "cloud") await props.onDeleteCloudGroup(deleteFolder.id);
        else await localBase64AssetClient.deleteGroup({ id: deleteFolder.id });
        if (folder === deleteFolder.id) changeFolder(null);
        await refresh();
      }} />}
  </>;
}
