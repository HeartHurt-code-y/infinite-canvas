//! 素材面板（#asset-panel）的分区子组件：从 WorkspaceApp 拆出，按 UI 区块划分。
//!
//! 状态与请求逻辑仍全部留在 WorkspaceApp，这里只做展示与事件转发；
//! DOM 结构与 aria 属性保持与拆分前一致（App.test.tsx 依赖这些语义）。

import { Icon } from "../../components/Icon";
import { useEffect, useId, useLayoutEffect, useRef, useState, type MouseEvent } from "react";
import { createPortal } from "react-dom";
import { Download, FolderInput, SlidersHorizontal, SquarePlus, Trash2, X } from "lucide-react";
import { CanvasSelect } from "../../components/CanvasSelect";
import { ImeInput } from "../../components/ImeTextField";
import { useEscapeHandler } from "../../components/escapeArbiter";
import { FloatingLayerParentContext } from "../create/floatingLayerFamily";
import { useDismissOnOutside, useFloatingLayerAnchor } from "../create/useFloatingLayerAnchor";
import {
  isDesktopRuntime,
  LOCAL_ASSET_UNGROUPED_GROUP_ID,
  type AssetGroupRecord,
  type LocalBase64AssetGroupRecord,
  type ProviderConnection,
} from "../../lib/backend";
import { isDeletableCloudAssetGroupId } from "../../lib/assetLibrarySupport";
import { AssetFlow, AssetPanelError, AssetUploadRow } from "./AssetLibraryViews";
import type { AssetItem, AssetKind, AssetLibrarySource, AssetUploadEntry } from "./workspaceModel";
import { ASSET_KIND_LABELS, DEFAULT_CANVAS_ASSET_TAGS } from "./workspaceModel";
import { CanvasAssetLibraryDialog, type AssetLibraryView } from "./CanvasAssetLibraryDialog";
import { CanvasAssetHistory } from "./CanvasAssetHistory";
import { LibTVMediaIcon } from "./LibTVMediaIcon";
import "./CanvasAssetLibrary.css";

export type AssetPanelKind = AssetKind | "all";
const MEDIA_KINDS = ["image", "video", "audio"] as const;
const ASSET_PANEL_KINDS = ["all", ...MEDIA_KINDS] as const;
const NO_ASSET_DESTINATION = "asset-no-destination";

const EMPTY_ASSET_PICK_ORDERS = new Map<string, number>();
const EMPTY_LOCAL_ASSET_GROUPS: readonly LocalBase64AssetGroupRecord[] = [];
function noopAssetPanelAction() {}
// 零参函数可安全赋给带参回调类型；避免为未用参数引入下划线约定。
function noopLocalGroupChange(): void {}
function noopLocalGroupChangeWithId(): void {}

/** 云端素材库的断网提示条。 */
export function AssetOfflineBanner({ source }: { readonly source: AssetLibrarySource }) {
  return (
    <div className="asset-panel__offline" role="status">
      <Icon name="warning-circle" aria-hidden="true" size="sm" />
      <span>
        {source === "local"
          ? "本地素材可继续浏览与上传。"
          : "网络连接已断开，云端拉取与上传暂时不可用；恢复后会自动刷新素材列表。"}
      </span>
    </div>
  );
}

/** 来源切换行：选择素材目录、同步存储桶并显示列表加载状态。 */
export function AssetOriginSwitcher({
  source,
  cloudCollection = "library",
  pullingBucket = false,
  onPullBucket,
  assetsLoading,
  onSourceChange,
}: {
  readonly source: AssetLibrarySource;
  readonly cloudCollection?: "library" | "object_storage";
  readonly pullingBucket?: boolean;
  readonly onPullBucket?: () => void;
  readonly assetsLoading: boolean;
  readonly onSourceChange: (next: AssetLibrarySource) => void;
}) {
  return (
    <div className="asset-origin">
      <label className="sr-only" htmlFor="asset-library-source">
        素材库来源
      </label>
      <select
        id="asset-library-source"
        aria-label="素材库来源"
        value={source}
        onChange={(event) => {
          onSourceChange(event.target.value as AssetLibrarySource);
        }}
      >
        <option value="cloud">云端素材</option>
        <option value="local">本地素材</option>
      </select>
      {source === "cloud" &&
      cloudCollection === "object_storage" &&
      isDesktopRuntime() &&
      onPullBucket ? (
        <button
          type="button"
          className="asset-origin__pull"
          aria-label="同步存储桶素材"
          data-tooltip="同步存储桶中尚未建立索引的素材"
          disabled={pullingBucket}
          onClick={onPullBucket}
        >
          <Icon
            name={pullingBucket ? "circle-notch" : "arrows-clockwise"}
            aria-hidden="true"
            data-spin={pullingBucket ? "true" : undefined}
            size="xs"
          />
          同步存储桶
        </button>
      ) : null}
      {assetsLoading ? (
        <Icon name="circle-notch" aria-hidden="true" data-spin="true" size="sm" />
      ) : null}
    </div>
  );
}

/** 云端来源下的两个独立目录；对象存储条目不会被当作平台素材库资产。 */
export function AssetCloudCollectionSwitcher({
  collection,
  onChange,
}: {
  readonly collection: "library" | "object_storage";
  readonly onChange: (next: "library" | "object_storage") => void;
}) {
  return (
    <div
      className="asset-tabs"
      role="tablist"
      aria-label="云端素材分类"
      style={{ gridTemplateColumns: "repeat(2, minmax(0, 1fr))", marginBlock: "var(--space-xs)" }}
    >
      <button
        type="button"
        role="tab"
        aria-selected={collection === "library"}
        onClick={() => onChange("library")}
      >
        云端素材库
      </button>
      <button
        type="button"
        role="tab"
        aria-selected={collection === "object_storage"}
        onClick={() => onChange("object_storage")}
      >
        对象存储
      </button>
    </div>
  );
}

/** 云端来源专属区：供应商切换下拉 + 明星真人素材 H5 入口。 */
export function AssetCloudControls({
  providerId,
  availableProviders,
  isOffline,
  onProviderChange,
  onOpenRealPersonDialog,
}: {
  readonly providerId: string | null;
  readonly availableProviders: readonly Pick<ProviderConnection, "id" | "displayName">[];
  readonly isOffline: boolean;
  readonly onProviderChange: (providerConnectionId: string) => void;
  readonly onOpenRealPersonDialog: () => void;
}) {
  return (
    <>
      <div className="asset-provider-switcher">
        <label htmlFor="asset-library-provider">供应商</label>
        <select
          id="asset-library-provider"
          aria-label="素材库供应商"
          value={providerId ?? ""}
          disabled={availableProviders.length === 0}
          onChange={(event) => {
            onProviderChange(event.target.value);
          }}
        >
          {availableProviders.length > 0 ? (
            availableProviders.map((provider) => (
              <option key={provider.id} value={provider.id}>
                {provider.displayName}
              </option>
            ))
          ) : (
            <option value="">未配置启用的供应商</option>
          )}
        </select>
      </div>
      <button
        type="button"
        className="real-person-entry"
        disabled={!isDesktopRuntime() || providerId == null || isOffline}
        aria-label="打开明星真人素材 H5 认证与上传"
        onClick={onOpenRealPersonDialog}
      >
        <span className="real-person-entry__icon" aria-hidden="true">
          <Icon name="user-focus" size="xl" />
        </span>
        <span className="real-person-entry__copy">
          <strong>明星真人素材</strong>
          <small>
            {providerId == null
              ? "先配置供应商与素材库令牌"
              : isOffline
                ? "网络恢复后可进行 H5 认证"
                : "H5 人脸认证 · 同人素材上传"}
          </small>
        </span>
        <Icon name="caret-right" aria-hidden="true" size="md" />
      </button>
    </>
  );
}

/** 云端素材分组：新建/删除分组、分组下拉、加载失败重试。 */
export function AssetGroupsPicker({
  groups,
  selectedGroupId,
  loading,
  error,
  providerConnectionId,
  onGroupChange,
  onCreateGroup,
  onDeleteGroup,
  onRetry,
}: {
  readonly groups: readonly AssetGroupRecord[];
  readonly selectedGroupId: string | null;
  readonly loading: boolean;
  readonly error: string | null;
  readonly onGroupChange: (groupId: string | null, providerConnectionId: string) => void;
  readonly onCreateGroup: () => void;
  /** 删除云端素材库分组（连带组内全部素材，不可逆）；选中「全部素材」时不触发。 */
  readonly onDeleteGroup: (groupId: string) => void;
  /** 分组重试需要供应商 ID（分组区仅在已连接供应商时渲染）。 */
  readonly onRetry: (providerConnectionId: string) => void;
  readonly providerConnectionId: string;
}) {
  // 删除采用两段式确认：第一次点击进入「确认删除?」危险态，4 秒内再点才真正删除，
  // 避免误触；组件卸载或切换分组时取消计时，不残留到下次。
  const [confirmingDelete, setConfirmingDelete] = useState(false);
  const deleteArmTimerRef = useRef<number | null>(null);

  const selectedGroup = groups.find((group) => group.id === selectedGroupId) ?? null;

  useEffect(() => {
    return () => {
      if (deleteArmTimerRef.current != null) window.clearTimeout(deleteArmTimerRef.current);
    };
  }, []);

  const armDelete = () => {
    if (confirmingDelete || selectedGroupId == null) return;
    setConfirmingDelete(true);
    if (deleteArmTimerRef.current != null) window.clearTimeout(deleteArmTimerRef.current);
    deleteArmTimerRef.current = window.setTimeout(() => setConfirmingDelete(false), 4_000);
  };
  const confirmDelete = () => {
    if (!confirmingDelete || selectedGroupId == null) return;
    if (deleteArmTimerRef.current != null) window.clearTimeout(deleteArmTimerRef.current);
    setConfirmingDelete(false);
    onDeleteGroup(selectedGroupId);
  };

  return (
    <div className="asset-groups">
      <div className="asset-groups__heading">
        <span className="asset-groups__title">分组</span>
      </div>
      <div className="asset-groups__select-row">
        <label className="sr-only" htmlFor="asset-group-select">
          素材库分组
        </label>
        <select
          id="asset-group-select"
          aria-label="素材库分组"
          value={selectedGroupId ?? ""}
          disabled={loading && groups.length === 0}
          onChange={(event) => {
            const value = event.target.value;
            setConfirmingDelete(false);
            if (deleteArmTimerRef.current != null) window.clearTimeout(deleteArmTimerRef.current);
            onGroupChange(value ? value : null, providerConnectionId);
          }}
        >
          <option value="">全部素材</option>
          {groups.map((group) => (
            <option key={group.id} value={group.id}>
              {group.name}
              {group.isDefault ? " · 默认" : ""}
            </option>
          ))}
        </select>
        {loading ? (
          <Icon name="circle-notch" data-spin="true" aria-hidden="true" size="sm" />
        ) : null}
        <div className="asset-groups__actions">
          <button
            type="button"
            className="asset-groups__create"
            aria-label="新建素材分组"
            onClick={onCreateGroup}
          >
            <Icon name="plus" aria-hidden="true" size="xs" />
            新建分组
          </button>
          {isDeletableCloudAssetGroupId(selectedGroupId) ? (
            <button
              type="button"
              className={`asset-groups__delete${confirmingDelete ? " is-armed" : ""}`}
              aria-label={
                confirmingDelete
                  ? `确认删除分组：${selectedGroup?.name ?? ""}`
                  : `删除分组：${selectedGroup?.name ?? ""}`
              }
              onClick={confirmingDelete ? confirmDelete : armDelete}
            >
              <Icon name="trash" aria-hidden="true" size="xs" />
              {confirmingDelete ? "确认删除？" : "删除分组"}
            </button>
          ) : null}
        </div>
      </div>
      {selectedGroup != null && !confirmingDelete ? (
        <span className="asset-groups__upload-hint" role="status">
          上传的素材会归入「{selectedGroup.name}」，不会落到其他分组。
        </span>
      ) : null}
      {confirmingDelete ? (
        <span className="asset-groups__delete-hint" role="status">
          <Icon name="warning-circle" aria-hidden="true" size="sm" />
          分组及组内全部素材将从云端永久删除，此操作不可撤销。
        </span>
      ) : null}
      {error ? (
        <span className="asset-groups__error" role="status">
          <Icon name="warning-circle" aria-hidden="true" size="sm" />
          分组加载失败，仍显示全部素材
          <button type="button" onClick={() => onRetry(providerConnectionId)}>
            重试
          </button>
        </span>
      ) : null}
    </div>
  );
}

/** 本地素材分组：下拉（全部/未分组/各分组）+ 新建/删除，交互对齐云端分组选择器。 */
export function LocalAssetGroupsPicker({
  groups,
  selectedGroupId,
  loading,
  error,
  onGroupChange,
  onCreateGroup,
  onDeleteGroup,
  onRetry,
}: {
  readonly groups: readonly LocalBase64AssetGroupRecord[];
  readonly selectedGroupId: string | null;
  readonly loading: boolean;
  readonly error: string | null;
  /** 切换分组：null = 全部素材；哨兵值 = 未分组；其余为分组 ID。 */
  readonly onGroupChange: (groupId: string | null) => void;
  readonly onCreateGroup: () => void;
  /** 删除本地分组：组内素材保留并回到未分组；选中「全部/未分组」时不触发。 */
  readonly onDeleteGroup: (groupId: string) => void;
  readonly onRetry: () => void;
}) {
  // 与云端分组一致的两段式确认：4 秒内再点才真正删除，切分组/卸载时取消。
  const [confirmingDelete, setConfirmingDelete] = useState(false);
  const deleteArmTimerRef = useRef<number | null>(null);

  const selectedGroup = groups.find((group) => group.id === selectedGroupId) ?? null;

  useEffect(() => {
    return () => {
      if (deleteArmTimerRef.current != null) window.clearTimeout(deleteArmTimerRef.current);
    };
  }, []);

  const armDelete = () => {
    if (confirmingDelete || selectedGroup == null) return;
    setConfirmingDelete(true);
    if (deleteArmTimerRef.current != null) window.clearTimeout(deleteArmTimerRef.current);
    deleteArmTimerRef.current = window.setTimeout(() => setConfirmingDelete(false), 4_000);
  };
  const confirmDelete = () => {
    if (!confirmingDelete || selectedGroupId == null) return;
    if (deleteArmTimerRef.current != null) window.clearTimeout(deleteArmTimerRef.current);
    setConfirmingDelete(false);
    onDeleteGroup(selectedGroupId);
  };

  return (
    <div className="asset-groups">
      <div className="asset-groups__heading">
        <span className="asset-groups__title">分组</span>
      </div>
      <div className="asset-groups__select-row">
        <label className="sr-only" htmlFor="local-asset-group-select">
          本地素材分组
        </label>
        <select
          id="local-asset-group-select"
          aria-label="本地素材分组"
          value={selectedGroupId ?? ""}
          disabled={loading && groups.length === 0}
          onChange={(event) => {
            const value = event.target.value;
            setConfirmingDelete(false);
            if (deleteArmTimerRef.current != null) window.clearTimeout(deleteArmTimerRef.current);
            onGroupChange(value ? value : null);
          }}
        >
          <option value="">全部素材</option>
          <option value={LOCAL_ASSET_UNGROUPED_GROUP_ID}>未分组</option>
          {groups.map((group) => (
            <option key={group.id} value={group.id}>
              {group.name}
              {group.assetCount > 0 ? `（${group.assetCount}）` : ""}
            </option>
          ))}
        </select>
        {loading ? (
          <Icon name="circle-notch" data-spin="true" aria-hidden="true" size="sm" />
        ) : null}
        <div className="asset-groups__actions">
          <button
            type="button"
            className="asset-groups__create"
            aria-label="新建本地素材分组"
            onClick={onCreateGroup}
          >
            <Icon name="plus" aria-hidden="true" size="xs" />
            新建分组
          </button>
          {selectedGroup != null ? (
            <button
              type="button"
              className={`asset-groups__delete${confirmingDelete ? " is-armed" : ""}`}
              aria-label={
                confirmingDelete
                  ? `确认删除分组：${selectedGroup.name}`
                  : `删除分组：${selectedGroup.name}`
              }
              onClick={confirmingDelete ? confirmDelete : armDelete}
            >
              <Icon name="trash" aria-hidden="true" size="xs" />
              {confirmingDelete ? "确认删除？" : "删除分组"}
            </button>
          ) : null}
        </div>
      </div>
      {selectedGroup != null && !confirmingDelete ? (
        <span className="asset-groups__upload-hint" role="status">
          上传的素材会归入「{selectedGroup.name}」，不会落到其他分组。
        </span>
      ) : null}
      {confirmingDelete ? (
        <span className="asset-groups__delete-hint" role="status">
          <Icon name="warning-circle" aria-hidden="true" size="sm" />
          只删除分组本身；组内素材会保留并回到「未分组」。
        </span>
      ) : null}
      {error ? (
        <span className="asset-groups__error" role="status">
          <Icon name="warning-circle" aria-hidden="true" size="sm" />
          本地分组读取失败，仍显示全部素材
          <button type="button" onClick={onRetry}>
            重试
          </button>
        </span>
      ) : null}
    </div>
  );
}

/** 素材类型 Tab：图片/视频/音频，角标计数由调用方按来源解析（null = 尚无计数，不显示）。 */ export function AssetKindTabs({
  kind,
  getKindCount,
  onKindChange,
}: {
  readonly kind: AssetPanelKind;
  readonly getKindCount: (kind: AssetKind) => number | null;
  readonly onKindChange: (kind: AssetPanelKind) => void;
}) {
  const counts = MEDIA_KINDS.map(getKindCount);
  const total = counts.some(value => value == null) ? null : counts.reduce<number>((sum, value) => sum + (value ?? 0), 0);
  return (
    <div className="canvas-asset-library__types" role="group" aria-label="素材类型">
      {ASSET_PANEL_KINDS.map(tabKind => {
        const kindCount = tabKind === "all" ? total : getKindCount(tabKind);
        const label = tabKind === "all" ? "全部" : ASSET_KIND_LABELS[tabKind];
        return (
          <button
            key={tabKind}
            type="button"
            aria-label={kindCount == null ? label : `${label} ${kindCount}`}
            aria-pressed={kind === tabKind}
            onClick={() => {
              onKindChange(tabKind);
            }}
          >
            <span>{label}</span>
            {kindCount != null ? <small>{kindCount}</small> : null}
          </button>
        );
      })}
    </div>
  );
}

/** 素材搜索行：关键词输入、云端刷新签名、清除按钮与屏幕阅读器计数。 */
export function AssetSearchBar({
  kind,
  source,
  cloudCollection = "library",
  providerId,
  search,
  searchPending,
  resultSummary,
  onSearchChange,
  onRefreshCloud,
  inputRef,
  onClose,
}: {
  readonly kind: AssetPanelKind;
  readonly source: AssetLibrarySource;
  readonly cloudCollection?: "library" | "object_storage";
  readonly providerId: string | null;
  readonly search: string;
  readonly searchPending: boolean;
  /** 屏幕阅读器计数文案（浏览器=全库数，本地=总数，云端=本页数）。 */
  readonly resultSummary: string;
  readonly onSearchChange: (value: string) => void;
  readonly onRefreshCloud: () => void;
  readonly inputRef: React.Ref<HTMLInputElement>;
  readonly onClose: () => void;
}) {
  const label = kind === "all" ? "搜索资产" : `搜索${ASSET_KIND_LABELS[kind]}素材`;
  return (
    <div className="asset-search-group">
      <label className="asset-search-label" htmlFor="asset-search-input">
        筛选当前素材
      </label>
      <div className="asset-search">
        <Icon name="magnifying-glass" aria-hidden="true" size="md" />
        <ImeInput
          ref={inputRef}
          id="asset-search-input"
          type="search"
          aria-label={label}
          aria-describedby="asset-search-status"
          aria-controls="asset-grid"
          placeholder={label}
          value={search}
          onValueChange={onSearchChange}
          onKeyDown={event => {
            if (event.key !== "Escape" || event.nativeEvent.isComposing || event.keyCode === 229) return;
            event.preventDefault();
            event.stopPropagation();
            onClose();
          }}
        />
        {source === "cloud" && (cloudCollection === "object_storage" || providerId != null) ? (
          <button
            type="button"
            className="asset-search__refresh"
            aria-label={
              cloudCollection === "object_storage"
                ? "刷新对象存储素材列表"
                : "刷新素材列表（重新获取视频签名 URL）"
            }
            data-tooltip="刷新素材列表"
            onClick={onRefreshCloud}
          >
            <Icon name="arrow-clockwise" aria-hidden="true" size="md" />
          </button>
        ) : null}
        {search ? (
          <button
            type="button"
            className="asset-search__clear"
            aria-label="清除素材搜索"
            onClick={() => {
              onSearchChange("");
            }}
          >
            <Icon name="x" aria-hidden="true" size="sm" />
          </button>
        ) : null}
      </div>
      <span
        id="asset-search-status"
        className="sr-only"
        role="status"
        aria-atomic="true"
        aria-busy={searchPending}
      >
        {resultSummary}
      </span>
    </div>
  );
}

/** 素材库读取状态与空态操作。 */
function AssetEmptyState({ loading, libraryError, search, showUpload, uploadGroupName, view,
  cloudWithoutProvider, defaultsBusy, onCreateDefaults, onClearSearch, onImport }: {
  readonly loading: boolean;
  readonly libraryError: boolean;
  readonly search: string;
  readonly showUpload: boolean;
  readonly uploadGroupName: string | null;
  readonly view?: AssetLibraryView | undefined;
  readonly cloudWithoutProvider: boolean;
  readonly defaultsBusy: boolean;
  readonly onCreateDefaults?: (() => void) | undefined;
  readonly onClearSearch: () => void;
  readonly onImport: () => void;
}) {
  if (loading) return <div className="asset-empty" role="status">
    <Icon name="circle-notch" aria-hidden="true" data-spin="true" size="lg" />
    <strong>正在读取素材…</strong>
  </div>;
  if (libraryError) return null;
  return <div className="asset-empty">
    <LibTVMediaIcon name={view ? "page-cross" : "panel-folder-empty"} size={view ? 32 : 28} />
    <strong>{search ? "没有找到匹配的资产" : view === "uploads" ? "暂无上传的资源" : view === "saved" ? "当前暂无资产" : "暂无资产"}</strong>
    {cloudWithoutProvider ? <span>请配置供应商连接，或切换到本地素材。</span> : null}
    {uploadGroupName && !search ? <span>上传至「{uploadGroupName}」</span> : null}
    <div className="canvas-asset-empty__actions">
      {search ? <button type="button" onClick={onClearSearch}>清除搜索</button> : <>
        {onCreateDefaults && <button type="button" data-primary disabled={defaultsBusy} onClick={onCreateDefaults}>
          {defaultsBusy ? "正在创建…" : "创建默认资产分类"}
        </button>}
        {showUpload && <button type="button" onClick={onImport}>{view === "uploads" ? "上传" : "上传资产"}</button>}
      </>}
    </div>
  </div>;
}

/** 分页控件：有总数时显示「第 x/y 页 · 共 N 个」；云端搜索无过滤总数时只显示当前页。 */
export function AssetPagination({
  source,
  localPage,
  localTotalPages,
  localTotal,
  cloudPage,
  cloudTotalPages,
  cloudTotal,
  cloudHasMore,
  onLocalPageChange,
  onCloudPageChange,
}: {
  readonly source: AssetLibrarySource;
  readonly localPage: number;
  readonly localTotalPages: number;
  readonly localTotal: number;
  readonly cloudPage: number;
  /** 云端当前类型的总页数；搜索过滤或计数未就绪时为 null。 */
  readonly cloudTotalPages: number | null;
  readonly cloudTotal: number | null;
  readonly cloudHasMore: boolean;
  readonly onLocalPageChange: (page: number) => void;
  readonly onCloudPageChange: (page: number) => void;
}) {
  const currentPage = source === "local" ? localPage : cloudPage;
  // 云端搜索时上游无过滤总数，无法钳制上限；超出范围的页码会返回空页，用上一页/跳转自然纠正。
  const maxPage = source === "local" ? localTotalPages : cloudTotalPages;
  const [pageDraft, setPageDraft] = useState("");

  const submitPageJump = () => {
    const parsed = Number.parseInt(pageDraft, 10);
    if (Number.isNaN(parsed)) return;
    let target = Math.max(1, parsed);
    if (maxPage != null) target = Math.min(maxPage, target);
    setPageDraft("");
    if (target === currentPage) return;
    if (source === "local") onLocalPageChange(target);
    else onCloudPageChange(target);
  };

  return (
    <div className="asset-pagination">
      <span>
        {source === "local"
          ? `第 ${localPage} / ${localTotalPages} 页 · 共 ${localTotal} 个`
          : cloudTotalPages != null && cloudTotal != null
            ? `第 ${cloudPage} / ${cloudTotalPages} 页 · 共 ${cloudTotal} 个`
            : `第 ${cloudPage} 页`}
      </span>
      <span className="asset-pagination__controls">
        <button
          type="button"
          disabled={source === "local" ? localPage <= 1 : cloudPage <= 1}
          aria-label="上一页素材"
          onClick={() => {
            if (source === "local") onLocalPageChange(localPage - 1);
            else onCloudPageChange(cloudPage - 1);
          }}
        >
          上一页
        </button>
        <button
          type="button"
          disabled={
            source === "local"
              ? localPage >= localTotalPages
              : cloudTotalPages != null
                ? cloudPage >= cloudTotalPages && !cloudHasMore
                : !cloudHasMore
          }
          aria-label="下一页素材"
          onClick={() => {
            if (source === "local") onLocalPageChange(localPage + 1);
            else onCloudPageChange(cloudPage + 1);
          }}
        >
          下一页
        </button>
        <span className="asset-pagination__jump">
          <label className="sr-only" htmlFor="asset-page-jump-input">
            跳转到指定页码
          </label>
          <span aria-hidden="true">跳至</span>
          <input
            id="asset-page-jump-input"
            type="number"
            inputMode="numeric"
            min={1}
            max={maxPage ?? undefined}
            placeholder={String(currentPage)}
            value={pageDraft}
            aria-label="跳转到指定页码"
            onChange={(event) => {
              setPageDraft(event.target.value);
            }}
            onKeyDown={(event) => {
              if (event.key === "Enter") submitPageJump();
            }}
          />
          <span aria-hidden="true">页</span>
          <button type="button" aria-label="跳转到输入的页码" onClick={submitPageJump}>
            跳转
          </button>
        </span>
      </span>
    </div>
  );
}

/**
 * 素材面板整卡：组合以上分区子组件。
 * 事件回调在 WorkspaceApp 侧组装（含刷新/翻页等副作用），这里只做展示与转发。
 */
export function AssetPanel({
  active,
  onCloseDrawer,
  canvasId,
  projectOnly,
  onScopeChange,
  onOpenHistory,
  onOpenSharedAssets,
  onCreateDefaults,
  defaultsBusy,
  uploadActionLabel,
  onImportLocalAssets,
  isOffline,
  source,
  cloudCollection,
  pullingBucket,
  onPullBucket,
  onSourceChange,
  onCloudCollectionChange,
  providerId,
  availableProviders,
  onProviderChange,
  onOpenRealPersonDialog,
  assetsLoading,
  libraryError,
  assetsError,
  onRetryLocal,
  onRetryCloud,
  onRetryObjectStorage,
  uploads,
  onDismissUpload,
  groups,
  groupsLoading,
  groupsError,
  selectedGroupId,
  onGroupChange,
  onRefreshGroups,
  onCreateGroup,
  onDeleteGroup,
  localGroups = EMPTY_LOCAL_ASSET_GROUPS,
  localGroupsLoading = false,
  localGroupsError = null,
  selectedLocalGroupId = null,
  onLocalGroupChange = noopLocalGroupChange,
  onRefreshLocalGroups = noopAssetPanelAction,
  onCreateLocalGroup = noopAssetPanelAction,
  onDeleteLocalGroup = noopLocalGroupChangeWithId,
  onMovePickedLocalAssets,
  onDeletePickedLocalAssets,
  deletingPickedLocalAssets = false,
  kind,
  getKindCount,
  onKindChange,
  search,
  onSearchChange,
  searchPending,
  resultSummary,
  uploadGroupName,
  visibleAssets,
  onPreviewAsset,
  onDropAssetToCanvas,
  onPreviewUnavailable,
  localPage,
  localTotalPages,
  localTotal,
  cloudPage,
  cloudTotalPages,
  cloudTotal,
  cloudHasMore,
  onLocalPageChange,
  onCloudPageChange,
  multiSelect = false,
  pickedCount = 0,
  pickOrderByKey = EMPTY_ASSET_PICK_ORDERS,
  onToggleMultiSelect = noopAssetPanelAction,
  onTogglePickedAsset = noopAssetPanelAction,
  canReferenceAsset,
  onPlacePickedAssets = noopAssetPanelAction,
  onClearPickedAssets = noopAssetPanelAction,
  allVisiblePicked,
  onToggleVisibleAssets,
  onDownloadPickedAssets,
  downloadBusy,
}: {
  readonly active: boolean;
  readonly onCloseDrawer?: (() => void) | undefined;
  readonly canvasId: string;
  readonly projectOnly: boolean;
  readonly onScopeChange: (projectOnly: boolean) => void;
  readonly onOpenHistory: (id: string) => void;
  readonly onOpenSharedAssets?: (() => void) | undefined;
  readonly onCreateDefaults?: (() => void) | undefined;
  readonly defaultsBusy: boolean;
  /** 上传按钮的 aria/tooltip 文案（按来源区分）。 */
  readonly uploadActionLabel: string;
  readonly onImportLocalAssets: () => void;
  /** 全局断网标记（仅桌面端展示提示条）。 */
  readonly isOffline: boolean;
  readonly source: AssetLibrarySource;
  readonly cloudCollection: "library" | "object_storage";
  readonly pullingBucket: boolean;
  readonly onPullBucket: () => void;
  readonly onSourceChange: (next: AssetLibrarySource) => void;
  readonly onCloudCollectionChange: (next: "library" | "object_storage") => void;
  readonly providerId: string | null;
  readonly availableProviders: readonly Pick<ProviderConnection, "id" | "displayName">[];
  readonly onProviderChange: (providerConnectionId: string) => void;
  readonly onOpenRealPersonDialog: () => void;
  /** 当前来源的加载/库错误/上传错误状态。 */
  readonly assetsLoading: boolean;
  readonly libraryError: boolean;
  readonly assetsError: string | null;
  readonly onRetryLocal: () => void;
  readonly onRetryCloud: () => void;
  readonly onRetryObjectStorage: () => void;
  readonly uploads: readonly AssetUploadEntry[];
  readonly onDismissUpload: (jobId: string) => void;
  readonly groups: readonly AssetGroupRecord[];
  readonly groupsLoading: boolean;
  readonly groupsError: string | null;
  readonly selectedGroupId: string | null;
  readonly onGroupChange: (groupId: string | null, providerConnectionId: string) => void;
  readonly onRefreshGroups: (providerConnectionId: string) => void;
  readonly onCreateGroup: () => void;
  /** 删除云端素材库分组（连带组内全部素材，不可逆）。 */
  readonly onDeleteGroup: (groupId: string) => void;
  /** 本地素材分组（source === "local" 时渲染本地分组选择器）。 */
  readonly localGroups?: readonly LocalBase64AssetGroupRecord[];
  readonly localGroupsLoading?: boolean;
  readonly localGroupsError?: string | null;
  readonly selectedLocalGroupId?: string | null;
  readonly onLocalGroupChange?: (groupId: string | null) => void;
  readonly onRefreshLocalGroups?: () => void;
  readonly onCreateLocalGroup?: () => void;
  /** 删除本地分组（组内素材保留并回到未分组）。 */
  readonly onDeleteLocalGroup?: (groupId: string) => void;
  /** 多选模式下批量整理本地素材：移动到分组（null = 移出分组）。提供时渲染批量操作行。 */
  readonly onMovePickedLocalAssets?: (groupId: string | null) => void;
  readonly onDeletePickedLocalAssets?: () => void;
  readonly deletingPickedLocalAssets?: boolean;
  readonly kind: AssetPanelKind;
  /**
   * Tab 角标计数：浏览器=演示数据计数，本地=分页响应全库计数，
   * 云端=面板打开时扫一次全库的类型计数（null = 尚无计数，不显示角标）。
   */
  readonly getKindCount: (kind: AssetKind) => number | null;
  readonly onKindChange: (kind: AssetPanelKind) => void;
  readonly search: string;
  readonly onSearchChange: (value: string) => void;
  readonly searchPending: boolean;
  readonly resultSummary: string;
  /** 当前选中的云端分组名：空态里据此说明上传去向。 */
  readonly uploadGroupName: string | null;
  readonly visibleAssets: readonly AssetItem[];
  readonly onPreviewAsset: (asset: AssetItem) => void;
  readonly onDropAssetToCanvas: (asset: AssetItem, clientX: number, clientY: number) => void;
  /** 云端素材预览确认失败时替换：删除旧记录并重新上传本机原件。 */
  readonly onPreviewUnavailable?: (asset: AssetItem) => void;
  readonly localPage: number;
  readonly localTotalPages: number;
  readonly localTotal: number;
  readonly cloudPage: number;
  readonly cloudTotalPages: number | null;
  readonly cloudTotal: number | null;
  readonly cloudHasMore: boolean;
  readonly onLocalPageChange: (page: number) => void;
  readonly onCloudPageChange: (page: number) => void;
  readonly multiSelect?: boolean;
  readonly pickedCount?: number;
  readonly pickOrderByKey?: ReadonlyMap<string, number>;
  readonly onToggleMultiSelect?: () => void;
  readonly onTogglePickedAsset?: (asset: AssetItem) => void;
  readonly canReferenceAsset?: ((asset: AssetItem) => boolean) | undefined;
  readonly onPlacePickedAssets?: () => void;
  readonly onClearPickedAssets?: () => void;
  readonly allVisiblePicked: boolean;
  readonly onToggleVisibleAssets: () => void;
  readonly onDownloadPickedAssets?: (() => void) | undefined;
  readonly downloadBusy: boolean;
}) {
  const [requestedLibraryView, setLibraryView] = useState<AssetLibraryView | null>(null);
  const referenceMode = canReferenceAsset != null;
  const inlineLibrary = !!onCloseDrawer && !referenceMode && isDesktopRuntime();
  const libraryView = active && inlineLibrary ? requestedLibraryView ?? "history" : requestedLibraryView;
  const [searchOpen, setSearchOpen] = useState(false);
  const [popover, setPopover] = useState<"filter" | "views" | null>(null);
  const [draftGroup, setDraftGroup] = useState<string | null>(null);
  const [confirmingBatchDelete, setConfirmingBatchDelete] = useState(false);
  const batchDeleteArmTimerRef = useRef<number | null>(null);
  const searchInput = useRef<HTMLInputElement>(null);
  const searchButton = useRef<HTMLButtonElement>(null);
  const anchor = useRef<HTMLElement | null>(null);
  const createButtonId = useId();
  const popupId = useId();
  const layer = useFloatingLayerAnchor<HTMLDivElement>({
    open: active && popover != null, anchorRef: anchor, minWidth: 300, maxWidth: 300,
    maxHeight: 380, gap: 10, preferAbove: false, fitContent: true,
    align: popover === "views" && libraryView ? "end" : "start",
  });
  const desktop = isDesktopRuntime();
  const canGroup = desktop && (source === "local" || (cloudCollection === "library" && providerId != null));
  const canUpload = desktop && (source === "local" || cloudCollection === "object_storage" || providerId != null);
  const onRetry = source === "local" ? onRetryLocal
    : cloudCollection === "object_storage" ? onRetryObjectStorage : onRetryCloud;
  const createGroup = source === "local" ? onCreateLocalGroup : onCreateGroup;
  const selectedGroup = source === "local" ? selectedLocalGroupId : selectedGroupId;
  useDismissOnOutside(popover != null, layer.ref, anchor, () => setPopover(null), layer.layerId);
  useEscapeHandler({ canHandle: () => !anchor.current?.closest("[inert]"), handle: () => {
    setPopover(null);
    anchor.current?.focus({ preventScroll: true });
  }, priority: 2 }, active && popover != null);

  useLayoutEffect(() => {
    if (popover) layer.ref.current?.focus({ preventScroll: true });
  }, [popover, layer.ref]);

  useEffect(() => () => {
    if (batchDeleteArmTimerRef.current != null) window.clearTimeout(batchDeleteArmTimerRef.current);
  }, []);

  useEffect(() => {
    if (active) return;
    setPopover(null);
    if (requestedLibraryView == null) return;
    setLibraryView(null);
    onScopeChange(true);
  }, [active, requestedLibraryView, onScopeChange]);

  function changeSearch(open: boolean) {
    setSearchOpen(open);
    if (!open) onSearchChange("");
    window.requestAnimationFrame(() => (open ? searchInput : searchButton).current?.focus({ preventScroll: true }));
  }

  function selectLibraryView(next: AssetLibraryView) {
    setPopover(null);
    setSearchOpen(false);
    if (search) onSearchChange("");
    setLibraryView(next);
    onScopeChange(next !== "saved");
    onClearPickedAssets();
  }

  function closeLibrary() {
    setPopover(null);
    setLibraryView(null);
    onScopeChange(true);
    if (inlineLibrary) onCloseDrawer?.();
  }

  function deleteSelection() {
    if (batchDeleteArmTimerRef.current != null) window.clearTimeout(batchDeleteArmTimerRef.current);
    if (confirmingBatchDelete) {
      setConfirmingBatchDelete(false);
      onDeletePickedLocalAssets?.();
      return;
    }
    setConfirmingBatchDelete(true);
    batchDeleteArmTimerRef.current = window.setTimeout(() => setConfirmingBatchDelete(false), 4_000);
  }

  function selectGroup(id: string | null) {
    if (source === "local") onLocalGroupChange(id);
    else if (providerId != null) onGroupChange(id, providerId);
  }

  const groupOptions = source === "local" ? localGroups : groups;
  const groupNames = new Set(groupOptions.map(group => group.name));
  const tags: readonly { readonly id: string | null; readonly name: string }[] = source === "local"
    ? [...DEFAULT_CANVAS_ASSET_TAGS.map(name => ({ id: localGroups.find(group => group.name === name)?.id ?? null, name })),
      ...localGroups.filter(group => !DEFAULT_CANVAS_ASSET_TAGS.some(name => name === group.name))]
    : groupOptions;
  const startPopover = (element: HTMLElement, next: "filter" | "views") => {
    if (popover === next && anchor.current === element) {
      setPopover(null);
      return;
    }
    anchor.current = element;
    setDraftGroup(selectedGroup);
    setPopover(next);
  };
  const closePopover = () => {
    setPopover(null);
    anchor.current?.focus({ preventScroll: true });
  };
  const changeBatch = () => {
    setConfirmingBatchDelete(false);
    onToggleMultiSelect();
  };
  const makeOptions = [
    ...(canGroup ? [{ value: "folder", label: "新建文件夹", icon: <LibTVMediaIcon name="panel-create-folder" size={20} /> }] : []),
    { value: "upload", label: "上传资产", icon: <LibTVMediaIcon name="panel-create-upload" size={20} />, disabled: !canUpload },
  ];
  const toggleViews = (event: MouseEvent<HTMLButtonElement>) => startPopover(event.currentTarget, "views");
  const toolbar = (wide: boolean) => <div className="canvas-asset-actions" data-wide={wide || undefined}>
    {wide && libraryView === "uploads" ? <>
      <button type="button" aria-label="视图管理" data-tooltip="视图管理" aria-expanded={popover === "views"}
        aria-controls={popover === "views" ? popupId : undefined} onClick={toggleViews}>
        <LibTVMediaIcon name="panel-view-settings" />
      </button>
      <button type="button" className="canvas-asset-actions__primary" disabled={!canUpload} onClick={onImportLocalAssets}>
        <LibTVMediaIcon name="library-q4-upload" />上传
      </button>
    </> : <>
    <button type="button" ref={(!libraryView || wide) ? searchButton : undefined} aria-label="搜索"
      data-tooltip="搜索资产" aria-expanded={searchOpen} onClick={() => changeSearch(!searchOpen)}>
      <LibTVMediaIcon name="icon-search" />
    </button>
    {!wide && !referenceMode ? <button type="button" aria-pressed={multiSelect} aria-label="批量操作"
      data-tooltip="批量操作" onClick={changeBatch}>
      <LibTVMediaIcon name="panel-batch" />
    </button> : null}
    {!wide ? <button type="button" aria-label="筛选" data-tooltip="筛选" aria-expanded={!libraryView && popover != null}
      aria-controls={!libraryView && popover != null ? popupId : undefined}
      onClick={event => startPopover(event.currentTarget, referenceMode ? "views" : "filter")}>
      <LibTVMediaIcon name="list-filter" />
    </button> : null}
    <span className="canvas-asset-actions__space" />
    <CanvasSelect id={wide ? createButtonId : undefined} ariaLabel="创建" title={uploadActionLabel} value=""
      options={wide ? [...makeOptions, { value: "views", label: "视图管理", icon: <SlidersHorizontal size={15} aria-hidden /> },
        ...(onOpenSharedAssets ? [{ value: "shared", label: "共享资产" }] : [])] : makeOptions}
      menuClassName="canvas-panel-menu" menuWidth={140} menuAlign="end" menuGap={8} highlightOnPointerOpen={false}
      disabled={!canGroup && !canUpload} className="canvas-asset-actions__create"
      triggerValue={{ label: wide ? "新建" : "", icon: <LibTVMediaIcon name="panel-add" /> }} chevronIcon={false}
      onChange={value => {
        if (value === "folder") createGroup();
        if (value === "upload") onImportLocalAssets();
        if (value === "shared") onOpenSharedAssets?.();
        if (value === "views") {
          const element = document.getElementById(createButtonId);
          if (element) startPopover(element, "views");
        }
      }} />
    {!wide && !referenceMode && desktop ? <button type="button" aria-label="管理资产"
      data-tooltip="打开完整资产库" onClick={() => { setSearchOpen(false); selectLibraryView("saved"); }}>
      <LibTVMediaIcon name="character-asset-import" size={20} />管理
    </button> : null}
    </>}
  </div>;

  const viewOptions = <div className="canvas-asset-library__filters">
    <AssetOriginSwitcher source={source} cloudCollection={cloudCollection} pullingBucket={pullingBucket}
      onPullBucket={onPullBucket} assetsLoading={assetsLoading} onSourceChange={onSourceChange} />
    {source === "cloud" && desktop ? <AssetCloudCollectionSwitcher collection={cloudCollection} onChange={onCloudCollectionChange} /> : null}
    {source === "cloud" && cloudCollection === "library" ? <AssetCloudControls providerId={providerId}
      availableProviders={availableProviders} isOffline={isOffline} onProviderChange={onProviderChange}
      onOpenRealPersonDialog={onOpenRealPersonDialog} /> : null}
    {source === "cloud" && cloudCollection === "library" && desktop && providerId != null ? (
      <AssetGroupsPicker groups={groups} selectedGroupId={selectedGroupId} loading={groupsLoading} error={groupsError}
        providerConnectionId={providerId} onGroupChange={onGroupChange} onCreateGroup={onCreateGroup}
        onDeleteGroup={onDeleteGroup} onRetry={onRefreshGroups} />
    ) : null}
    {source === "local" && desktop ? (
      <LocalAssetGroupsPicker groups={localGroups} selectedGroupId={selectedLocalGroupId} loading={localGroupsLoading}
        error={localGroupsError} onGroupChange={onLocalGroupChange} onCreateGroup={onCreateLocalGroup}
        onDeleteGroup={onDeleteLocalGroup} onRetry={onRefreshLocalGroups} />
    ) : null}
    {libraryView !== "uploads" && <AssetKindTabs kind={kind} getKindCount={getKindCount} onKindChange={onKindChange} />}
    {libraryView && <div className="canvas-asset-library__view-actions">
      <button type="button" onClick={() => { setPopover(null); changeSearch(true); }}>搜索资产</button>
      {!referenceMode && <button type="button" aria-pressed={multiSelect} onClick={() => { closePopover(); changeBatch(); }}>批量操作</button>}
      {onOpenSharedAssets && <button type="button" onClick={() => { setPopover(null); onOpenSharedAssets(); }}>共享资产</button>}
    </div>}
  </div>;

  const popoverLabel = popover === "filter" ? "筛选" : "视图管理";
  const popup = popover != null && anchor.current ? createPortal(
    <FloatingLayerParentContext.Provider value={layer.layerId}>
      <div ref={layer.ref} id={popupId} className="canvas-asset-filter-popover" role="dialog"
        aria-label={popoverLabel} tabIndex={-1}>
        <header>
          <strong>{popoverLabel}</strong>
          {popover === "filter" && <button type="button" data-reset disabled={draftGroup == null}
            onClick={() => setDraftGroup(null)}><LibTVMediaIcon name="panel-refresh" />重置</button>}
        </header>
        {popover === "filter" ? <>
          <div className="canvas-asset-filter-popover__tags">
            <span>标签</span>
            <div role="group" aria-label="标签">
              {canGroup && <button type="button" className="canvas-asset-filter-popover__add-tag"
                onClick={() => { closePopover(); createGroup(); }}>
                <LibTVMediaIcon name="panel-add" />新建标签
              </button>}
              {tags.map(tag => <button type="button" key={tag.name} disabled={tag.id == null}
                aria-pressed={tag.id != null && draftGroup === tag.id}
                onClick={() => setDraftGroup(draftGroup === tag.id ? null : tag.id)}>{tag.name}</button>)}
            </div>
          </div>
          <footer>
            <button type="button" onClick={closePopover}>取消</button>
            <button type="button" data-primary onClick={() => { selectGroup(draftGroup); closePopover(); }}>应用</button>
          </footer>
        </> : viewOptions}
      </div>
    </FloatingLayerParentContext.Provider>,
    anchor.current.closest(".canvas-asset-library") ?? document.body,
  ) : null;

  const content = (view?: AssetLibraryView) => <>
    {searchOpen && (libraryView == null || view != null) && <AssetSearchBar kind={kind} source={source} cloudCollection={cloudCollection}
      providerId={providerId} search={search} searchPending={searchPending} resultSummary={resultSummary}
      onSearchChange={onSearchChange} onRefreshCloud={onRetry} inputRef={searchInput} onClose={() => changeSearch(false)} />}
    {desktop && isOffline && source === "cloud" ? <AssetOfflineBanner source={source} /> : null}
    {assetsError ? <AssetPanelError
      title={libraryError ? "读取素材库失败" : "素材操作失败"} error={assetsError}
      actionLabel={libraryError ? "重新读取" : undefined}
      onAction={libraryError && (source === "local" || cloudCollection === "object_storage" || providerId != null) ? onRetry : undefined}
    /> : null}
    {uploads.length > 0 && <ul className="asset-uploads" aria-label="上传进度">
      {uploads.map(entry => <AssetUploadRow key={entry.jobId} entry={entry} onDismiss={() => onDismissUpload(entry.jobId)} />)}
    </ul>}
    <div id={view ? undefined : "asset-grid"} className="asset-grid" aria-busy={assetsLoading || searchPending}>
      {visibleAssets.length ? <AssetFlow assets={visibleAssets} multiSelect={multiSelect || referenceMode}
        canReferenceAsset={canReferenceAsset} pickOrderByKey={pickOrderByKey} onTogglePick={onTogglePickedAsset}
        onPreview={onPreviewAsset} onDropToCanvas={onDropAssetToCanvas}
        onPreviewUnavailable={referenceMode ? undefined : onPreviewUnavailable} />
        : <AssetEmptyState loading={assetsLoading || searchPending} libraryError={libraryError} search={search} view={view}
          showUpload={canUpload} uploadGroupName={uploadGroupName}
          cloudWithoutProvider={desktop && source === "cloud" && cloudCollection === "library" && providerId == null}
          defaultsBusy={defaultsBusy}
          onCreateDefaults={!view && source === "local" && !DEFAULT_CANVAS_ASSET_TAGS.every(tag => groupNames.has(tag)) && !localGroupsLoading && !localGroupsError
            ? onCreateDefaults : undefined}
          onClearSearch={() => onSearchChange("")} onImport={onImportLocalAssets} />}
    </div>
    {desktop && !assetsLoading && !libraryError &&
      (source === "local" ? localTotal > 0 || localPage > 1 : visibleAssets.length > 0 || cloudPage > 1) ? (
      <AssetPagination source={source} localPage={localPage} localTotalPages={localTotalPages} localTotal={localTotal}
        cloudPage={cloudPage} cloudTotalPages={cloudTotalPages} cloudTotal={cloudTotal} cloudHasMore={cloudHasMore}
        onLocalPageChange={onLocalPageChange} onCloudPageChange={onCloudPageChange} />
    ) : null}
    {multiSelect && !referenceMode && (libraryView == null || view != null) ? (
      <div className="canvas-asset-batch" role="region" aria-label="批量操作">
        <button type="button" aria-label="退出批量操作" data-plain onClick={changeBatch}><X size={14} aria-hidden /></button>
        <label className="canvas-asset-batch__heading">
          <input type="checkbox" aria-label="全选" checked={allVisiblePicked}
            disabled={!visibleAssets.length || assetsLoading} onChange={onToggleVisibleAssets} />
          <span>已选择 {pickedCount} 项</span>
        </label>
        <CanvasSelect ariaLabel="添加到" value="" className="canvas-asset-batch__place"
          options={[{ value: "canvas", label: "添加到画布", icon: <SquarePlus size={14} aria-hidden /> }]}
          menuClassName="canvas-panel-menu" menuWidth={140} menuGap={8} preferAbove highlightOnPointerOpen={false}
          triggerValue={{ label: "", icon: <SquarePlus size={14} aria-hidden /> }}
          chevronIcon={<LibTVMediaIcon name="panel-caret" size={12} />} disabled={!pickedCount}
          onChange={() => {
            onPlacePickedAssets();
            if (view) closeLibrary();
          }} />
        {source === "local" && onMovePickedLocalAssets ? <CanvasSelect ariaLabel="移动到" value={NO_ASSET_DESTINATION}
          options={[...localGroups.map(group => ({ value: group.id, label: group.name })),
            { value: LOCAL_ASSET_UNGROUPED_GROUP_ID, label: "未分组" }]}
          menuClassName="canvas-panel-menu" menuWidth={180} menuGap={4}
          triggerValue={{ label: "", icon: <FolderInput size={14} aria-hidden /> }} chevronIcon={false}
          disabled={!pickedCount || deletingPickedLocalAssets} onChange={value => {
            setConfirmingBatchDelete(false);
            onMovePickedLocalAssets(value === LOCAL_ASSET_UNGROUPED_GROUP_ID ? null : value);
          }} /> : null}
        {onDownloadPickedAssets ? <button type="button" aria-label={downloadBusy ? "下载中" : "下载"} data-tooltip="下载"
          disabled={!pickedCount || downloadBusy || deletingPickedLocalAssets} onClick={onDownloadPickedAssets}>
          <Download size={14} aria-hidden />
        </button> : null}
        {onDeletePickedLocalAssets && source === "local" ? <button type="button" data-danger
          aria-label={confirmingBatchDelete ? "确认删除" : "删除"} data-tooltip={confirmingBatchDelete ? "再次点击确认删除" : "删除"}
          disabled={!pickedCount || deletingPickedLocalAssets || downloadBusy} onClick={deleteSelection}>
          {confirmingBatchDelete ? "确认" : <Trash2 size={14} aria-hidden />}
        </button> : null}
      </div>
    ) : null}
    {referenceMode ? <p className="asset-panel__hint">点击素材添加到当前节点，再次点击可取消引用。</p> : null}
  </>;

  if (!active) return null;
  return <>
    {!inlineLibrary ? <section id="asset-panel" className="asset-panel canvas-asset-panel" aria-label="项目素材">
      {toolbar(false)}
      {content()}
    </section> : null}
    {libraryView ? <CanvasAssetLibraryDialog view={libraryView} projectOnly={projectOnly} source={source} inline={inlineLibrary}
      onViewChange={selectLibraryView} onScopeChange={onScopeChange} onClose={closeLibrary}
      onSourceChange={next => { setPopover(null); onSourceChange(next); }}>
      {libraryView === "history" ? <CanvasAssetHistory canvasId={projectOnly ? canvasId : null} onOpen={id => {
        closeLibrary();
        onOpenHistory(id);
      }} /> : <section className="asset-panel canvas-asset-panel" data-library={libraryView} aria-label="素材库">
        <div className="canvas-asset-library__toolbar">
          {libraryView === "uploads" ? <AssetKindTabs kind={kind} getKindCount={getKindCount} onKindChange={onKindChange} />
            : <div className="canvas-asset-library__tags" role="group" aria-label="资产分类">
              <button type="button" aria-pressed={selectedGroup == null} onClick={() => selectGroup(null)}>全部</button>
              {canGroup && tags.map(tag => <button type="button" key={tag.name} disabled={tag.id == null}
                aria-pressed={tag.id != null && selectedGroup === tag.id} onClick={() => selectGroup(tag.id)}>{tag.name}</button>)}
              {canGroup && <button type="button" className="canvas-asset-library__tag-add" onClick={createGroup}>
                <LibTVMediaIcon name="panel-add" />新建标签
              </button>}
            </div>}
          {toolbar(true)}
        </div>
        {content(libraryView)}
      </section>}
    </CanvasAssetLibraryDialog> : null}
    {popup}
  </>;
}
