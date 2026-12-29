import { useCallback, useEffect, useId, useRef, useState, type CSSProperties } from "react";
import { ErrorAlert } from "../../components/ErrorAlert";
import { useEscapeHandler } from "../../components/escapeArbiter";
import {
  backendErrorMessage,
  generationClient,
  LOCAL_ASSET_UNGROUPED_GROUP_ID,
  toMediaSrc,
  type GenerationTaskCursor,
  type LocalAssetKindTotals,
} from "../../lib/backend";
import { toMediaProxyUrl } from "../../lib/mediaProxy";
import { useDismissOnOutside } from "../create/useFloatingLayerAnchor";
import { AssetCardVideoVisual, resetVideoPreview, startVideoPreview } from "./AssetLibraryViews";
import type { CanvasFeatureTarget } from "./canvasFeatureCatalog";
import { LibTVMediaIcon } from "./LibTVMediaIcon";
import { ASSET_KIND_LABELS, type AssetItem } from "./workspaceModel";

export type FeatureLibrarySource = "local" | "objects" | "cloud";
interface FeatureAssetScope {
  readonly allKinds?: boolean;
  readonly groupId?: string;
  readonly canvasId?: string;
  readonly cloudAccountId?: string;
}

export type ListFeatureAssets = (source: FeatureLibrarySource, kind: AssetItem["kind"], query: string, page: number,
  oldestFirst?: boolean, scope?: FeatureAssetScope) => Promise<{
    items: readonly AssetItem[];
    hasNext: boolean;
    total?: number;
    counts?: LocalAssetKindTotals | undefined;
  }>;

interface FeatureLibraryGroup {
  readonly id: string;
  readonly name: string;
}

export interface VideoPromptLibrary {
  readonly listGroups: (source: FeatureLibrarySource) => Promise<readonly FeatureLibraryGroup[]>;
  readonly importVideos: (signal: AbortSignal) => Promise<{ imported: number; error: string | null }>;
}

type Section = "history" | "saved" | "uploads" | "canvas";
const SECTIONS = [
  { id: "history", label: "生成历史", icon: "library-q4-history" },
  { id: "saved", label: "我保存的", icon: "library-q4-saved" },
  { id: "uploads", label: "我上传的", icon: "library-q4-upload" },
  { id: "canvas", label: "当前画布", icon: "library-q4-grid" },
] as const;

interface PickerItem {
  readonly key: string;
  readonly name: string;
  readonly src?: string | null | undefined;
  readonly poster?: string | null | undefined;
  readonly asset?: AssetItem;
  readonly createdAt?: number;
  readonly select: () => void;
}

interface PickerPage {
  readonly items: readonly PickerItem[];
  readonly hasNext: boolean;
  readonly total?: number;
  readonly cursor?: GenerationTaskCursor | null;
}

function assetTile(asset: AssetItem, select: () => void): PickerItem {
  return { key: String(asset.dbId ?? asset.id), name: asset.name, src: asset.videoUrl ?? asset.previewUrl,
    poster: asset.coverUrl, asset, select };
}

const historyDate = new Intl.DateTimeFormat("zh-CN", { dateStyle: "long" });

function groupHistoryByDate(items: readonly PickerItem[]) {
  const groups = new Map<string, PickerItem[]>();
  for (const item of items) {
    const label = item.createdAt == null ? "日期未知" : historyDate.format(item.createdAt);
    const group = groups.get(label);
    if (group) group.push(item);
    else groups.set(label, [item]);
  }
  return groups;
}

function PickerViewControls({ density, oldestFirst, disabled, imageAdjustment, onDensity, onSort }: {
  readonly density: number;
  readonly oldestFirst: boolean;
  readonly disabled: boolean;
  readonly imageAdjustment?: boolean;
  readonly onDensity: (value: number) => void;
  readonly onSort: (value: boolean) => void;
}) {
  const id = useId();
  const trigger = useRef<HTMLButtonElement>(null);
  const panel = useRef<HTMLDivElement>(null);
  const [open, setOpen] = useState(false);
  useDismissOnOutside(open, panel, trigger, () => setOpen(false));
  useEscapeHandler({ canHandle: () => true, handle: () => {
    setOpen(false);
    trigger.current?.focus({ preventScroll: true });
  } }, open);
  return <div className="canvas-feature-picker__view">
    <button ref={trigger} type="button" className="canvas-feature-picker__view-trigger" aria-label="视图管理"
      data-tooltip="视图管理" aria-expanded={open} aria-controls={open ? id : undefined}
      disabled={disabled} onClick={() => setOpen(!open)}>
      <LibTVMediaIcon name={imageAdjustment ? "icon-filter" : "icon-generate-settings1"} size={16} />
    </button>
    {open ? <div ref={panel} id={id} className="canvas-feature-picker__view-panel" role="group" aria-label="视图管理">
      <label>视图密度<input type="range" min={112} max={200} step={22} value={density}
        onChange={event => onDensity(event.currentTarget.valueAsNumber)} /></label>
      <label>排序<select value={oldestFirst ? "asc" : "desc"} onChange={event => onSort(event.currentTarget.value === "asc")}>
        <option value="asc">时间正序</option>
        <option value="desc">时间倒序</option>
      </select></label>
    </div> : null}
  </div>;
}

function MediaTile({ item, kind, disabled, selected, previewVideos = false, incompatible = false }: {
  readonly item: PickerItem;
  readonly kind: AssetItem["kind"];
  readonly disabled: boolean;
  readonly selected?: boolean | undefined;
  readonly previewVideos?: boolean;
  readonly incompatible?: boolean;
}) {
  const [failed, setFailed] = useState(false);
  const [previewing, setPreviewing] = useState(false);
  const videoRef = useRef<HTMLVideoElement | null>(null);
  const thumbnail = item.poster || (kind === "image" ? item.src : null);
  const media = kind === "video" ? item.src : null;
  const canPreview = previewVideos && kind === "video";
  const libraryVideo = canPreview && item.asset?.kind === "video" ? item.asset : null;
  return (
    <button type="button" className="canvas-feature-picker__tile" disabled={disabled || incompatible}
      data-tooltip={incompatible ? "请选择视频素材" : item.name} aria-pressed={selected} onClick={item.select}
      onMouseEnter={canPreview ? () => {
        if (libraryVideo) setPreviewing(true);
        else startVideoPreview(videoRef.current);
      } : undefined}
      onMouseLeave={canPreview ? () => {
        if (libraryVideo) setPreviewing(false);
        else resetVideoPreview(videoRef.current);
      } : undefined}>
      <span className="canvas-feature-picker__tile-media">
        {libraryVideo ? <AssetCardVideoVisual asset={libraryVideo} previewing={previewing} /> : thumbnail && !failed ? (
          <img src={toMediaProxyUrl(thumbnail) ?? thumbnail} alt="" loading="lazy" onError={() => setFailed(true)} />
        ) : media && !failed ? (
          <video ref={videoRef} src={toMediaProxyUrl(media) ?? media} muted playsInline loop={canPreview}
            preload="metadata" aria-hidden="true"
            onError={() => setFailed(true)} />
        ) : <LibTVMediaIcon name={kind === "audio" ? "library-q4-voice" : kind === "video" ? "icon-video-gen" : "library-q4-grid"} size={34} />}
        {kind === "video" && !failed && (thumbnail || media) ? (
          <span className="canvas-feature-picker__video-badge"><LibTVMediaIcon name="icon-video-gen" size={14} /></span>
        ) : null}
      </span>
      <span className="canvas-feature-picker__tile-name">{item.name}</span>
    </button>
  );
}

interface AssetPickerProps {
  readonly listAssets: ListFeatureAssets;
  readonly onChooseAsset: (asset: AssetItem) => void;
  readonly onBack: () => void;
  readonly hasCloud: boolean;
  readonly titleId: string;
}

interface FeaturePickerOptions {
  readonly videoPromptLibrary?: VideoPromptLibrary | undefined;
  readonly scopedImageLibrary?: boolean;
  readonly imageAdjustment?: boolean;
  readonly elementEditing?: boolean;
  readonly historyOnly?: boolean;
  readonly confirmSelection?: boolean;
  readonly historyCanvasId?: string | undefined;
  readonly onImportFile?: ((signal: AbortSignal) => Promise<AssetItem | null>) | undefined;
  readonly kind: AssetItem["kind"];
  readonly targets: readonly CanvasFeatureTarget[];
  readonly onChoose: (key: string) => void;
  readonly onChooseFile: (path: string | null, signal: AbortSignal) => Promise<void>;
}

interface ReferencePickerOptions {
  readonly referenceKinds: readonly [AssetItem["kind"], ...AssetItem["kind"][]];
  readonly selectionError: string | null;
}

export function CanvasFeatureAssetPicker(props: AssetPickerProps & FeaturePickerOptions) {
  return <CanvasAssetPicker {...props} />;
}

export function CanvasReferenceAssetPicker(props: AssetPickerProps & ReferencePickerOptions) {
  return <CanvasAssetPicker {...props} />;
}

function CanvasAssetPicker(props: AssetPickerProps & (FeaturePickerOptions | ReferencePickerOptions)) {
  const { listAssets, onChooseAsset, onBack, hasCloud, titleId } = props;
  const referenceMode = "referenceKinds" in props;
  const cropCanvasId = referenceMode ? undefined : props.historyCanvasId;
  const videoPromptLibrary = referenceMode ? undefined : props.videoPromptLibrary;
  const videoPromptReverse = videoPromptLibrary != null;
  const listGroups = videoPromptLibrary?.listGroups;
  const elementEditing = !referenceMode && props.elementEditing === true;
  const imageAdjustment = !referenceMode && props.imageAdjustment === true;
  const scopedImageLibrary = !referenceMode && (props.scopedImageLibrary === true || elementEditing);
  const scopedUploads = scopedImageLibrary || videoPromptReverse;
  const historyOnly = !referenceMode && props.historyOnly === true;
  const [choice, setChoice] = useState<PickerItem | null>(null);
  const onChooseFile = referenceMode ? undefined : props.onChooseFile;
  const onImportFile = referenceMode ? undefined : props.onImportFile;
  const stagedUploadPicker = onImportFile != null;
  const detailedPicker = stagedUploadPicker || scopedImageLibrary || historyOnly || videoPromptReverse;
  const [stagedUpload, setStagedUpload] = useState<PickerItem | null>(null);
  const [density, setDensity] = useState(156);
  const [oldestFirst, setOldestFirst] = useState(false);
  const [referenceKind, setReferenceKind] = useState<AssetItem["kind"]>("image");
  const kind = referenceMode
    ? (props.referenceKinds.find(item => item === referenceKind) ?? props.referenceKinds[0])
    : props.kind;
  const [section, setSection] = useState<Section>(referenceMode ? "saved" : "history");
  const [allProjects, setAllProjects] = useState(false);
  const projectUploads = scopedImageLibrary && section === "uploads" && !allProjects;
  const videoUploadCanvasId = videoPromptReverse && section === "uploads" && !allProjects ? cropCanvasId : undefined;
  const confirmSelection = videoPromptReverse ? section === "history"
    : !referenceMode && (props.confirmSelection === true ||
      (cropCanvasId !== undefined && (section === "history" || section === "saved")));
  const [library, setLibrary] = useState<FeatureLibrarySource>("local");
  const [libraryGroupId, setLibraryGroupId] = useState("");
  const [groupList, setGroupList] = useState<{ source: FeatureLibrarySource; groups: readonly FeatureLibraryGroup[]; error?: string } | null>(null);
  const libraryGroups = groupList?.source === library ? groupList : null;
  const browseSavedLibrary = videoPromptReverse && section === "saved";
  const [search, setSearch] = useState("");
  const [page, setPage] = useState(1);
  const [historyCursors, setHistoryCursors] = useState<readonly (GenerationTaskCursor | null)[]>([null]);
  const [result, setResult] = useState<(PickerPage & { page: number }) | null>(null);
  const [reloadVersion, setReloadVersion] = useState(0);
  const [error, setError] = useState<string | null>(null);
  const [pending, setPending] = useState(false);
  const pendingFile = useRef<AbortController | null>(null);
  const scrollRef = useRef<HTMLDivElement>(null);
  const loadMoreRef = useRef<HTMLButtonElement>(null);
  const latestActions = useRef({ onChooseAsset, onChooseFile, onImportFile });
  useEffect(() => {
    latestActions.current = { onChooseAsset, onChooseFile, onImportFile };
  }, [onChooseAsset, onChooseFile, onImportFile]);
  useEffect(() => () => pendingFile.current?.abort(), []);
  useEffect(() => {
    if (!browseSavedLibrary || !listGroups || library === "objects") return;
    let disposed = false;
    void listGroups(library).then(
      groups => { if (!disposed) setGroupList({ source: library, groups }); },
      failure => { if (!disposed) setGroupList({ source: library, groups: [], error: backendErrorMessage(failure) }); },
    );
    return () => { disposed = true; };
  }, [browseSavedLibrary, library, listGroups, reloadVersion]);

  async function chooseFile(path: string | null) {
    if (pendingFile.current || !latestActions.current.onChooseFile) return;
    const controller = new AbortController();
    pendingFile.current = controller;
    setPending(true);
    setError(null);
    try {
      if (path == null && videoPromptLibrary) {
        const { imported, error } = await videoPromptLibrary.importVideos(controller.signal);
        if (!controller.signal.aborted) {
          if (imported > 0) {
            resetPage();
            setReloadVersion(version => version + 1);
          }
          if (error) setError(error);
        }
      } else if (path == null && latestActions.current.onImportFile) {
        const importFile = latestActions.current.onImportFile;
        const asset = await importFile(controller.signal);
        if (asset && !controller.signal.aborted) {
          const item = assetTile(asset, () => latestActions.current.onChooseAsset(asset));
          setPage(1);
          setStagedUpload(item);
          setChoice(item);
        }
      } else {
        await latestActions.current.onChooseFile(path, controller.signal);
      }
    } catch (failure) {
      if (!controller.signal.aborted) setError(backendErrorMessage(failure));
    } finally {
      pendingFile.current = null;
      if (!controller.signal.aborted) setPending(false);
    }
  }

  const historyCursor = historyCursors[page - 1] ?? null;
  useEffect(() => {
    if (section === "canvas" || projectUploads) return;
    let disposed = false;
    const load = async (): Promise<PickerPage> => {
      if (section !== "history") {
        const source = section === "uploads" ? (detailedPicker ? "local" : "objects") : library;
        const scope = browseSavedLibrary
          ? { allKinds: true, ...(libraryGroupId ? { groupId: libraryGroupId } : {}) }
          : videoUploadCanvasId === undefined ? undefined : { canvasId: videoUploadCanvasId };
        const data = await listAssets(source, kind, search.trim(), page, detailedPicker && section === "uploads" && oldestFirst, scope);
        return { hasNext: data.hasNext, ...(data.total !== undefined ? { total: data.total } : {}),
          items: data.items.map(asset => assetTile(asset, () => latestActions.current.onChooseAsset(asset))) };
      }
      const data = await generationClient.list({ statuses: ["succeeded"], search: search.trim(), cursor: historyCursor, limit: 16,
        ...(detailedPicker ? { savedMediaType: kind, oldestFirst } : {}),
        ...(cropCanvasId !== undefined && !allProjects ? { canvasId: cropCanvasId } : {}),
      });
      if (disposed) return { items: [], hasNext: false };
      const matching = detailedPicker ? data.items : data.items.filter(task => kind === "video" ? task.operation === "video_generation"
        : kind === "audio" ? task.operation === "speech_generation"
          : task.operation === "text_to_image" || task.operation === "image_to_image");
      const details = await Promise.allSettled(matching.map(task => generationClient.getProgress(task.id)));
      if (matching.length && details.every(detail => detail.status === "rejected")) {
        throw new Error("读取生成历史失败，请重试。");
      }
      const items = details.flatMap(detail => detail.status === "fulfilled" ? detail.value.results.flatMap(output => {
        const path = output.finalPath;
        if (!path || output.mediaType !== kind || output.saveStatus !== "succeeded") return [];
        return [{
          key: output.taskId + "#" + output.resultIndex,
          name: detail.value.summary.outputName?.trim() || path.split(/[\\/]/).pop() || "生成结果",
          src: toMediaSrc(path),
          createdAt: detail.value.summary.createdAt,
          select: () => { void chooseFile(path); },
        }];
      }) : []);
      return { items, hasNext: data.nextCursor != null, cursor: data.nextCursor };
    };
    const timer = window.setTimeout(() => {
      void load().then(
        data => {
          if (disposed) return;
          setResult(previous => {
            if (!videoPromptReverse || page === 1 || !previous) return { ...data, page };
            const items = new Map([...previous.items, ...data.items].map(item => [item.key, item]));
            return { ...data, page, items: [...items.values()] };
          });
        },
        failure => { if (!disposed) setError(backendErrorMessage(failure)); },
      );
    }, 220);
    return () => { disposed = true; window.clearTimeout(timer); };
  }, [section, library, kind, search, page, historyCursor, listAssets, cropCanvasId, allProjects, projectUploads,
    detailedPicker, oldestFirst, stagedUpload, browseSavedLibrary, libraryGroupId, videoUploadCanvasId, videoPromptReverse, reloadVersion]);

  const loadNextPage = useCallback(() => {
    if (!result?.hasNext || result.page !== page) return;
    if (section === "history" && result.cursor) {
      setHistoryCursors(cursors => [...cursors.slice(0, page), result.cursor ?? null]);
    }
    setPage(page + 1);
  }, [page, result, section]);

  useEffect(() => {
    const sentinel = loadMoreRef.current;
    const root = scrollRef.current;
    if (!videoPromptReverse || !sentinel || !root || pending || error || result?.page !== page) return;
    const observer = new IntersectionObserver(entries => {
      if (entries.some(entry => entry.isIntersecting)) loadNextPage();
    }, { root, rootMargin: "0px 0px 120px 0px" });
    observer.observe(sentinel);
    return () => observer.disconnect();
  }, [videoPromptReverse, result, page, loadNextPage, pending, error]);

  const resetPage = () => {
    setChoice(null);
    setStagedUpload(null);
    setPage(1);
    setHistoryCursors([null]);
    setResult(null);
    setError(null);
    if (videoPromptReverse) scrollRef.current?.scrollTo({ top: 0 });
  };
  const canvasItems: PickerItem[] | null = !referenceMode && (section === "canvas" || projectUploads) ? props.targets
    .filter(target => (!projectUploads || target.isCanvasAsset) && target.label.toLocaleLowerCase().includes(search.trim().toLocaleLowerCase()))
    .map(target => ({ key: target.key, name: target.label, src: target.previewSrc, select: () => props.onChoose(target.key) })) : null;
  const listedItems = canvasItems ? projectUploads && !oldestFirst ? canvasItems.reverse() : canvasItems : result?.items;
  const items = stagedUpload && section === "uploads" && page === 1 && !listedItems?.some(item => item.key === stagedUpload.key)
    ? [stagedUpload, ...(listedItems ?? [])] : listedItems;
  const showMediaFilters = detailedPicker && (section === "history" || section === "uploads");
  const showUpload = section === "uploads" && (!videoPromptReverse || !allProjects);
  const showSelectionFooter = confirmSelection && (!stagedUploadPicker || section === "history" || Boolean(items?.length));
  const canvasCount = canvasItems && imageAdjustment ? items?.length : canvasItems?.length;
  const count = canvasCount ?? result?.total ?? (result && page === 1 && !result.hasNext ? items?.length : undefined);
  const currentSection = SECTIONS.find(item => item.id === section)!;
  const historyGroups = videoPromptReverse && section === "history" && items ? groupHistoryByDate(items) : null;
  const loadingMore = result != null && result.page !== page;
  const retryLoad = () => {
    setError(null);
    setReloadVersion(version => version + 1);
  };

  function renderGrid(entries: readonly PickerItem[]) {
    return <div className="canvas-feature-picker__grid" data-history={section === "history" || undefined}
      style={showMediaFilters ? { "--feature-tile-size": `${density}px` } as CSSProperties : undefined}>
      {entries.map(item => {
        const tileKind = browseSavedLibrary ? item.asset?.kind ?? kind : kind;
        return <MediaTile key={item.key + ":" + (item.src ?? "")} kind={tileKind} disabled={pending}
          previewVideos={videoPromptReverse} incompatible={browseSavedLibrary && tileKind !== kind}
          selected={confirmSelection ? choice?.key === item.key : undefined}
          item={confirmSelection ? { ...item, select: () => {
            setChoice(current => videoPromptReverse && current?.key === item.key ? null : item);
          } } : item} />;
      })}
    </div>;
  }

  return (
    <div className="canvas-feature-picker" data-detailed={detailedPicker || undefined}
      data-video-prompt-library={videoPromptReverse || undefined}
      data-element-images={elementEditing || historyOnly || imageAdjustment || undefined}>
      {!referenceMode ? <aside className="canvas-feature-picker__sidebar">
        <h2 id={titleId}>资产库</h2>
        <nav aria-label="素材来源">
          {SECTIONS.filter(item => historyOnly ? item.id === "history" : cropCanvasId === undefined || item.id !== "canvas").map(item => (
            <button key={item.id} type="button" aria-pressed={section === item.id} disabled={pending} onClick={() => {
              if (item.id === section) return;
              setSection(item.id);
              if (videoPromptReverse) {
                setAllProjects(false);
                setLibraryGroupId("");
              }
              if (stagedUploadPicker || videoPromptReverse) setSearch("");
              resetPage();
            }}>
              <span><LibTVMediaIcon name={item.icon} size={16} /></span>{item.label}
            </button>
          ))}
        </nav>
      </aside> : null}
      <div className="canvas-feature-picker__main">
        <header>
          {referenceMode ? <h3 id={titleId}>从素材库选择参考素材</h3>
            : cropCanvasId !== undefined && (section === "history" || scopedUploads && section === "uploads") ? <div className="canvas-feature-picker__history-scope" role="group" aria-label="项目范围">
              <button type="button" aria-pressed={!allProjects} disabled={pending} onClick={() => {
                if (allProjects) { setAllProjects(false); resetPage(); }
              }}>本项目</button>
              <button type="button" aria-pressed={allProjects} disabled={pending} onClick={() => {
                if (!allProjects) { setAllProjects(true); resetPage(); }
              }}>全部项目</button>
            </div>
            : <h3>{section === "saved" ? "个人资产" : currentSection.label}</h3>}
          {!showMediaFilters ? <div className="canvas-all-features__search">
            <LibTVMediaIcon name="feature-search" size={16} />
            <input aria-label={stagedUploadPicker ? "搜索资产" : "搜索素材"} placeholder={stagedUploadPicker ? "搜索资产" : "搜索素材"}
              value={search} disabled={pending} onChange={event => {
              if (search !== event.target.value) resetPage();
              setSearch(event.target.value);
            }} />
            {search ? <button type="button" aria-label="清空搜索" disabled={pending}
              onClick={() => { setSearch(""); resetPage(); }}><LibTVMediaIcon name="library-q4-close" size={14} /></button> : null}
          </div> : null}
          <button type="button" className="canvas-all-features__close"
            aria-label={referenceMode ? "关闭素材库" : "关闭资产库"} onClick={onBack}>
            <LibTVMediaIcon name="library-q4-close" size={16} />
          </button>
        </header>
        {showMediaFilters ? <div className="canvas-feature-picker__filters canvas-feature-picker__media-filters">
          <span className="canvas-feature-picker__media-filter">{ASSET_KIND_LABELS[kind]}{count !== undefined ? <small>{count}</small> : null}</span>
          <PickerViewControls key={section} density={density} oldestFirst={oldestFirst} disabled={pending} imageAdjustment={imageAdjustment} onDensity={setDensity}
            onSort={value => { if (value !== oldestFirst) { setOldestFirst(value); resetPage(); } }} />
          {showUpload ? <button type="button" disabled={pending} onClick={() => void chooseFile(null)}>
            <LibTVMediaIcon name="library-q4-upload" size={16} />上传
          </button> : null}
        </div> : cropCanvasId !== undefined && section === "history" ? <div className="canvas-feature-picker__filters">
          <span className="canvas-feature-picker__media-filter">{ASSET_KIND_LABELS[kind]}</span>
        </div> : null}
        {section === "saved" ? (
          <div className="canvas-feature-picker__filters" aria-label="素材库">
            {([
              { id: "local", label: "本地素材库" }, { id: "objects", label: "对象存储" },
              ...(hasCloud ? [{ id: "cloud", label: "云端素材库" } as const] : []),
            ] as const).map(item => (
              <button key={item.id} type="button" aria-pressed={library === item.id} disabled={pending} onClick={() => {
                if (item.id === library) return;
                setLibrary(item.id);
                setLibraryGroupId("");
                resetPage();
              }}>{item.label}</button>
            ))}
            {browseSavedLibrary && library !== "objects" ? <select className="canvas-feature-picker__groups"
              aria-label="素材分组" value={libraryGroupId} disabled={pending || libraryGroups == null}
              onChange={event => {
                setLibraryGroupId(event.currentTarget.value);
                resetPage();
              }}>
              <option value="">全部分组</option>
              {library === "local" ? <option value={LOCAL_ASSET_UNGROUPED_GROUP_ID}>未分组</option> : null}
              {libraryGroups?.groups.map(group => <option key={group.id} value={group.id}>{group.name}</option>)}
            </select> : null}
          </div>
        ) : null}
        {referenceMode && props.referenceKinds.length > 1 ? (
          <div className="canvas-feature-picker__filters" role="group" aria-label="媒体类型">
            {props.referenceKinds.map(item => (
              <button key={item} type="button" aria-pressed={kind === item} onClick={() => {
                if (kind === item) return;
                setReferenceKind(item);
                resetPage();
              }}>{ASSET_KIND_LABELS[item]}</button>
            ))}
          </div>
        ) : null}
        {section === "uploads" && !detailedPicker ? <div className="canvas-feature-picker__filters">
          <button type="button" disabled={pending} onClick={() => void chooseFile(null)}>
            <LibTVMediaIcon name="library-q4-upload" size={16} />{cropCanvasId !== undefined ? "上传" : "上传素材"}
          </button>
        </div> : null}
        <div ref={scrollRef} className="canvas-feature-picker__scroll" aria-busy={pending || (!error && (!items || loadingMore))}>
          {referenceMode && props.selectionError ? <p role="alert" className="canvas-feature-picker__empty">
            {props.selectionError}
          </p> : null}
          {error ? (detailedPicker ? <ErrorAlert error={error} hint={`请重新选择或上传可读取的${ASSET_KIND_LABELS[kind]}。`} />
            : <p role="alert" className="canvas-feature-picker__empty">{error}</p>) : null}
          {browseSavedLibrary && libraryGroups?.error ? <ErrorAlert variant="inline" error={libraryGroups.error} label="读取素材分组失败" /> : null}
          {items?.length ? (
            historyGroups ? Array.from(historyGroups, ([date, entries]) =>
              <div key={date} className="canvas-feature-picker__history-group">
                <h4>{date}</h4>
                {renderGrid(entries)}
              </div>) : renderGrid(items)
          ) : !error ? <div className="canvas-feature-picker__empty">
            {(elementEditing || historyOnly || imageAdjustment && section === "history") && items
              ? <LibTVMediaIcon name="element-library-empty" size={32} /> : null}
            <p role="status">{!items ? "正在读取素材…" : cropCanvasId !== undefined && section === "history" ? "暂无历史记录"
              : cropCanvasId !== undefined && section === "uploads" ? "暂无上传的资源" : "暂无素材"}</p>
            {items && detailedPicker && showUpload ? <button type="button" disabled={pending} onClick={() => void chooseFile(null)}>上传</button> : null}
          </div> : null}
          {videoPromptReverse && (result?.hasNext || (error && !items)) ? <button ref={loadMoreRef} type="button"
            className="canvas-feature-picker__load-more" disabled={pending}
            aria-disabled={loadingMore && !error || undefined}
            onClick={error && (loadingMore || !items) ? retryLoad : loadNextPage}>
            {error && (loadingMore || !items) ? "重新加载" : loadingMore ? "正在加载…" : "加载更多"}
          </button> : null}
        </div>
        {showSelectionFooter ? <footer className="canvas-feature-picker__selection-footer">
          <button type="button" disabled={pending} onClick={onBack}>取消</button>
          <button type="button" className="canvas-feature-picker__confirm" disabled={pending || !choice}
            onClick={() => choice?.select()}>{pending ? "读取中…" : "确认选择"}</button>
        </footer> : null}
        {!videoPromptReverse && section !== "canvas" && (page > 1 || result?.hasNext) ? (
          <footer>
            <button type="button" disabled={pending || page === 1 || !result} onClick={() => {
              setError(null);
              setResult(null);
              setChoice(null);
              setPage(page - 1);
            }}>上一页</button>
            <span>第 {page} 页</span>
            <button type="button" disabled={pending || !result?.hasNext} onClick={() => {
              if (section === "history" && result?.cursor) setHistoryCursors([...historyCursors.slice(0, page), result.cursor]);
              setError(null);
              setResult(null);
              setChoice(null);
              setPage(page + 1);
            }}>下一页</button>
          </footer>
        ) : null}
      </div>
    </div>
  );
}
