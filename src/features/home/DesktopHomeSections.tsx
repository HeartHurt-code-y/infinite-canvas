import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { createPortal } from "react-dom";
import * as v from "valibot";
import {
  ArrowRight,
  AudioLines,
  Cable,
  ChevronDown,
  ChevronLeft,
  ChevronRight,
  Code2,
  Download,
  Eye,
  FileText,
  FolderOpen,
  MessageSquare,
  MoreHorizontal,
  Pencil,
  Plus,
  ScrollText,
  Settings,
  SlidersHorizontal,
  SquareArrowOutUpRight,
  SquarePlus,
  Star,
  Trash2,
  Upload,
  X,
} from "lucide-react";
import { CanvasSelect } from "../../components/CanvasSelect";
import { ErrorAlert } from "../../components/ErrorAlert";
import { ImeInput } from "../../components/ImeTextField";
import { MarkdownView } from "../../components/MarkdownView";
import { useEscapeHandler } from "../../components/escapeArbiter";
import {
  assetLibraryClient,
  backendErrorMessage,
  generalSettingsClient,
  inferMediaKindFromName,
  isDesktopRuntime,
  listAssetLibraryAccounts,
  listCanvasHistoryMedia,
  pickLocalMediaFiles,
  removeCanvasHistoryMedia,
  tosStagingClient,
  toMediaSrc,
  type AssetGroupRecord,
  type AssetLibraryAccount,
  type CanvasHistoryMediaItem,
  type CloudAsset,
  type LocalAssetRecord,
  type MediaLibraryKind,
} from "../../lib/backend";
import { toast } from "../../lib/toast";
import { dedicatedAssetLibraryAccountId } from "../../lib/assetLibrarySupport";
import {
  detectDesktopPlugins,
  installDesktopCli,
  openExternalTarget,
} from "../workspace/desktopAgentEngine";
import {
  COMPUTER_USE_SELECTOR,
  DESKTOP_PLUGIN_CATALOG,
  DESKTOP_PLUGIN_DISPLAY_ORDER as PLUGIN_DISPLAY_ORDER,
  DESKTOP_PLUGIN_SUMMARIES as PLUGIN_SUMMARIES,
  installCommandForPlatform,
  isDesktopPluginEnabled,
  readConfiguredComfyUiBaseUrl,
  readDesktopPluginPreferences,
  writeComfyUiBaseUrl,
  writeDesktopPluginPreference,
  type DesktopPluginDetection,
} from "./DesktopHomePluginCatalog";
import { DesktopPluginIcon } from "./DesktopHomePluginIcons";
import { exportArtifactToDesktop, exportAssetFilesToDesktop } from "../workspace/desktopActions";
import { artifactFileName } from "../workspace/artifactNames";
import { cloudAssetToItem, localAssetToItem } from "../workspace/workspaceModel";
import { toggleArchiveId, useCreateArchive, updateCreateArchive } from "../create/createArchive";
import { customAgentSkillSchema, type CustomAgentSkill } from "../create/createAgentModel";
import { discardCreateSkillImport, importBundledCreateSkillPackage, importedSkillDraft } from "../create/createSkillPackages";
import { readSkillMarketPackage } from "../create/createSkillMarketData";
import type { DirectorSkill } from "../workspace/directorSkills";
import { HomeSkillEditorDialog, type HomeSkillEditorMode } from "./HomeSkillEditorDialog";
import {
  INITIAL_LIBTV_SKILL_TAGS,
  buildDirectorSkillForSummary,
  exportLocalSkillPackage,
  fetchLocalLibtvSkillDetail,
  fetchLocalLibtvSkillPage,
  fetchLocalLibtvSkillTags,
  hasLibtvSkillContent,
  libtvSkillBriefInstructions,
  readLibtvSkillExampleText,
  readLocalSkillPackageFile,
  resolveLocalSkillDetail,
  revealLocalSkillPackage,
  stripMarkdownFrontmatter,
  summaryFromSkillDetail,
  type LibtvSkillDetail,
  type LibtvSkillExample,
  type LibtvSkillSummary,
  type LibtvSkillTag,
} from "./libtvSkillMarket";

type AssetFilter = "all" | MediaLibraryKind;

const ASSET_KIND_OPTIONS: readonly { readonly value: AssetFilter; readonly label: string }[] = [
  { value: "all", label: "全部" },
  { value: "image", label: "图片" },
  { value: "video", label: "视频" },
  { value: "audio", label: "音频" },
];

interface HomeAssetEntry {
  readonly key: string;
  readonly name: string;
  readonly kind: MediaLibraryKind;
  readonly previewUrl: string;
  readonly createdAt: number;
  readonly history?: CanvasHistoryMediaItem;
  readonly object?: LocalAssetRecord;
  readonly cloud?: CloudAsset;
}

const CLOUD_ASSET_STATUS_LABEL: Readonly<Record<string, string>> = {
  processing: "审核中",
  ready: "合规",
  failed: "未通过",
  deleted: "已删除",
  unknown: "状态未知",
};

interface HomeAssetTotals {
  readonly image: number;
  readonly video: number;
  readonly audio: number;
}

type HomeAssetTab = "history" | "compliance" | "uploads";

const HOME_ASSET_TABS: readonly { readonly id: HomeAssetTab; readonly label: string }[] = [
  { id: "history", label: "生成历史" },
  { id: "compliance", label: "Seedance 合规素材库" },
  { id: "uploads", label: "我上传的" },
];

function assetDateKey(value: number) {
  if (value <= 0) return "云端素材";
  const date = new Date(value);
  const pad = (n: number) => String(n).padStart(2, "0");
  return date.getFullYear() + "-" + pad(date.getMonth() + 1) + "-" + pad(date.getDate());
}

function groupAssetEntries(entries: readonly HomeAssetEntry[]) {
  const groups = new Map<string, HomeAssetEntry[]>();
  for (const entry of entries) {
    const date = assetDateKey(entry.createdAt);
    const items = groups.get(date);
    if (items) items.push(entry);
    else groups.set(date, [entry]);
  }
  return [...groups].map(([date, items]) => ({ date, items }));
}

function HomeAssetCard({
  item,
  checked,
  onToggleChecked,
  onAdd,
  onExport,
  onDelete,
  onRename,
}: {
  readonly item: HomeAssetEntry;
  readonly checked: boolean;
  readonly onToggleChecked: () => void;
  readonly onAdd: () => void;
  readonly onExport: () => void;
  readonly onDelete: () => void;
  readonly onRename?: (() => void) | undefined;
}) {
  const [duration, setDuration] = useState<number | null>(null);
  const durationLabel = duration !== null && Number.isFinite(duration) && duration > 0
    ? duration.toFixed(1) + "s"
    : null;
  return (
    <article className="home-assets__card" aria-label={item.name}>
      <div className="home-assets__card-surface">
        <div className="home-assets__media">
          {!item.previewUrl ? (
            <span className="home-assets__preview-empty">{item.cloud ? "暂无预览" : "暂无素材预览"}</span>
          ) : item.kind === "image" ? (
            <img src={item.previewUrl} alt={item.name} loading="lazy" draggable={false} />
          ) : item.kind === "video" ? (
            <video src={item.previewUrl} muted playsInline preload="metadata" onLoadedMetadata={(event) => setDuration(event.currentTarget.duration)} />
          ) : (
            <>
              <AudioLines size={36} aria-hidden="true" />
              <audio src={item.previewUrl} preload="metadata" onLoadedMetadata={(event) => setDuration(event.currentTarget.duration)} />
            </>
          )}
        </div>
        <span className="home-assets__ai-badge">{item.history ? "AI生成" : item.cloud ? (CLOUD_ASSET_STATUS_LABEL[item.cloud.status] ?? "已审核") : "上传"}</span>
        {durationLabel ? <span className="home-assets__duration">{durationLabel}</span> : null}
        <div className="home-assets__hover">
          <button
            type="button"
            className="home-assets__check"
            role="checkbox"
            aria-checked={checked}
            aria-label={checked ? "取消选择 " + item.name : "选择 " + item.name}
            onClick={onToggleChecked}
          />
          <div className="home-assets__card-actions">
            <button type="button" aria-label="添加到画布" data-tooltip="添加到画布" onClick={onAdd}><SquarePlus size={16} aria-hidden="true" /></button>
            <button type="button" aria-label="导出" data-tooltip="导出" onClick={onExport}><Download size={16} aria-hidden="true" /></button>
            {onRename ? <button type="button" aria-label="重命名素材" data-tooltip="重命名" onClick={onRename}><Pencil size={16} aria-hidden="true" /></button> : null}
            <button type="button" aria-label="删除" data-tooltip="删除" onClick={onDelete}><Trash2 size={16} aria-hidden="true" /></button>
          </div>
        </div>
      </div>
    </article>
  );
}

export function DesktopHomeAssetsView({
  onOpenAssetDrawer,
}: {
  readonly onOpenAssetDrawer: () => void;
}) {
  const [tab, setTab] = useState<HomeAssetTab>("history");
  const [historyKind, setHistoryKind] = useState<AssetFilter>("all");
  const [complianceKind, setComplianceKind] = useState<AssetFilter>("all");
  const [uploadKind, setUploadKind] = useState<AssetFilter>("all");
  const [historyItems, setHistoryItems] = useState<readonly HomeAssetEntry[]>([]);
  const [uploadItems, setUploadItems] = useState<readonly HomeAssetEntry[]>([]);
  const [cloudItems, setCloudItems] = useState<readonly HomeAssetEntry[]>([]);
  const [historyTotals, setHistoryTotals] = useState<HomeAssetTotals>({ image: 0, video: 0, audio: 0 });
  const [uploadTotals, setUploadTotals] = useState<HomeAssetTotals>({ image: 0, video: 0, audio: 0 });
  const [loading, setLoading] = useState(true);
  const [complianceLoading, setComplianceLoading] = useState(true);
  const [error, setError] = useState<unknown>(null);
  const [complianceError, setComplianceError] = useState<unknown>(null);
  const [libraryAccounts, setLibraryAccounts] = useState<readonly AssetLibraryAccount[]>([]);
  const [libraryAccountsLoaded, setLibraryAccountsLoaded] = useState(false);
  const [libraryAccountId, setLibraryAccountId] = useState("");
  const [cloudGroups, setCloudGroups] = useState<readonly AssetGroupRecord[]>([]);
  const [cloudGroupId, setCloudGroupId] = useState<string | null>(null);
  const [cloudSearch, setCloudSearch] = useState("");
  const [cloudRevision, setCloudRevision] = useState(0);
  const [cloudGroupsLoading, setCloudGroupsLoading] = useState(false);
  const [cloudGroupsError, setCloudGroupsError] = useState<unknown>(null);
  const [cloudUploading, setCloudUploading] = useState(false);
  const [selected, setSelected] = useState<ReadonlySet<string>>(new Set());
  const [viewOpen, setViewOpen] = useState(false);
  const [sortAsc, setSortAsc] = useState(false);
  const [density, setDensity] = useState(160);

  const loadAssets = useCallback(async () => {
    setLoading(true);
    setError(null);
    setComplianceLoading(true);
    setComplianceError(null);
    if (!isDesktopRuntime()) {
      setHistoryItems([]);
      setUploadItems([]);
      setCloudItems([]);
      setLibraryAccounts([]);
      setLibraryAccountsLoaded(true);
      setLibraryAccountId("");
      setCloudGroups([]);
      setCloudGroupId(null);
      setHistoryTotals({ image: 0, video: 0, audio: 0 });
      setUploadTotals({ image: 0, video: 0, audio: 0 });
      setLoading(false);
      setComplianceLoading(false);
      return;
    }
    const loadHistoryAndUploads = async () => {
      try {
        const [historyPage, objectPage] = await Promise.all([
          listCanvasHistoryMedia(null, 1, 60),
          tosStagingClient.listLocalAssets({ page: 1, pageSize: 60 }),
        ]);
        setHistoryTotals(historyPage.kindTotals);
        setUploadTotals(objectPage.kindTotals);
        setHistoryItems(historyPage.items.map((item) => ({
          key: "history:" + item.taskId + ":" + item.resultIndex,
          name: item.displayName || item.finalPath.split(/[\\/]/).pop() || "生成产物",
          kind: item.mediaType,
          previewUrl: toMediaSrc(item.finalPath),
          createdAt: item.createdAt,
          history: item,
        })));
        setUploadItems(objectPage.items.map((item) => ({
          key: "object:" + item.id,
          name: item.name,
          kind: item.mediaType,
          previewUrl: item.previewUrl,
          createdAt: item.createdAt,
          object: item,
        })));
      } catch (failure) {
        setError(failure);
      } finally {
        setLoading(false);
      }
    };
    const loadLibraryAccounts = async () => {
      try {
        const accounts = (await listAssetLibraryAccounts()).filter((account) =>
          account.id === dedicatedAssetLibraryAccountId(account.providerConnectionId));
        setLibraryAccounts(accounts);
        setLibraryAccountsLoaded(true);
        setLibraryAccountId((current) => current && accounts.some((account) => account.id === current)
          ? current
          : accounts.find((account) => !account.providerPaused)?.id ?? accounts[0]?.id ?? "");
        setCloudRevision((value) => value + 1);
      } catch (failure) {
        setLibraryAccountsLoaded(true);
        setComplianceError(failure);
        setComplianceLoading(false);
      }
    };
    await Promise.all([loadHistoryAndUploads(), loadLibraryAccounts()]);
  }, []);

  useEffect(() => {
    void loadAssets();
  }, [loadAssets]);

  useEffect(() => {
    if (!isDesktopRuntime()) return;
    setCloudGroups([]);
    setCloudGroupsError(null);
    if (!libraryAccountId) {
      setCloudGroupsLoading(false);
      return;
    }
    let active = true;
    setCloudGroupsLoading(true);
    void assetLibraryClient.listAssetGroups(libraryAccountId).then((groups) => {
      if (!active) return;
      setCloudGroups(groups);
      setCloudGroupId((current) => current && groups.some((group) => group.id === current) ? current : null);
    }).catch((failure) => {
      if (active) setCloudGroupsError(failure);
    }).finally(() => {
      if (active) setCloudGroupsLoading(false);
    });
    return () => {
      active = false;
    };
  }, [libraryAccountId, cloudRevision]);

  useEffect(() => {
    if (!isDesktopRuntime()) return;
    if (!libraryAccountId) {
      setCloudItems([]);
      setComplianceLoading(false);
      setComplianceError(null);
      return;
    }
    let active = true;
    setCloudItems([]);
    setComplianceLoading(true);
    setComplianceError(null);
    const timer = window.setTimeout(() => {
      void assetLibraryClient.list({
        providerConnectionId: libraryAccountId,
        groupId: cloudGroupId,
        name: cloudSearch.trim() || null,
        pageNumber: 1,
        pageSize: 100,
      }).then((records) => {
        if (!active) return;
        setCloudItems(records.map((asset) => ({
          key: "cloud:" + asset.providerConnectionId + ":" + asset.id,
          name: asset.name || asset.id,
          kind: asset.kind,
          previewUrl: asset.previewUrl ?? asset.coverUrl ?? "",
          createdAt: 0,
          cloud: asset,
        })));
      }).catch((failure) => {
        if (active) setComplianceError(failure);
      }).finally(() => {
        if (active) setComplianceLoading(false);
      });
    }, cloudSearch.trim() ? 300 : 0);
    return () => {
      active = false;
      window.clearTimeout(timer);
    };
  }, [libraryAccountId, cloudGroupId, cloudSearch, cloudRevision]);

  useEffect(() => {
    if (!viewOpen) return;
    const close = (event: PointerEvent) => {
      if (!(event.target instanceof Element) || !event.target.closest(".home-assets__views")) setViewOpen(false);
    };
    document.addEventListener("pointerdown", close);
    return () => document.removeEventListener("pointerdown", close);
  }, [viewOpen]);

  const visibleHistory = useMemo(() => [...historyItems]
    .filter((item) => historyKind === "all" || item.kind === historyKind)
    .sort((a, b) => sortAsc ? a.createdAt - b.createdAt : b.createdAt - a.createdAt), [historyItems, historyKind, sortAsc]);
  const visibleUploads = useMemo(() => [...uploadItems]
    .filter((item) => uploadKind === "all" || item.kind === uploadKind)
    .sort((a, b) => sortAsc ? a.createdAt - b.createdAt : b.createdAt - a.createdAt), [uploadItems, uploadKind, sortAsc]);
  const historyGroups = useMemo(() => groupAssetEntries(visibleHistory), [visibleHistory]);
  const uploadGroups = useMemo(() => groupAssetEntries(visibleUploads), [visibleUploads]);
  const complianceItems = cloudItems;
  const complianceTotals = useMemo<HomeAssetTotals>(() => {
    const totals = { image: 0, video: 0, audio: 0 };
    for (const item of complianceItems) totals[item.kind] += 1;
    return totals;
  }, [complianceItems]);

  const visibleCompliance = useMemo(() => [...complianceItems]
    .filter((item) => complianceKind === "all" || item.kind === complianceKind)
    .sort((a, b) => sortAsc ? a.createdAt - b.createdAt : b.createdAt - a.createdAt),
  [complianceItems, complianceKind, sortAsc]);
  const complianceGroups = useMemo(() => groupAssetEntries(visibleCompliance), [visibleCompliance]);

  const selectedLibraryAccount = libraryAccounts.find((account) => account.id === libraryAccountId) ?? null;
  const libraryProviders = [...new Map(libraryAccounts.map((account) => [account.providerConnectionId, account.providerDisplayName])).entries()];
  const providerTokenAccounts = selectedLibraryAccount
    ? libraryAccounts.filter((account) => account.providerConnectionId === selectedLibraryAccount.providerConnectionId)
    : [];
  const selectedCloudGroup = cloudGroupId ? cloudGroups.find((group) => group.id === cloudGroupId) ?? null : null;
  const isNumericHistoryGroup = selectedCloudGroup != null && /^-?\d+$/.test(selectedCloudGroup.id) && Number(selectedCloudGroup.id) <= 0;
  const canUploadToCloudGroup = selectedCloudGroup != null && !isNumericHistoryGroup;

  const handleCreateCloudGroup = async () => {
    if (!libraryAccountId) {
      toast.info("请先选择供应商与素材库令牌。");
      return;
    }
    const name = window.prompt("新建素材库分组名称")?.trim();
    if (!name) return;
    try {
      const created = await assetLibraryClient.createAssetGroup({ providerConnectionId: libraryAccountId, name });
      let createdId = created.id;
      // 魔芋创建接口只回 group_name，后端会先给临时负数 id；按文档回查分组列表换真实 id。
      if (createdId.startsWith("-")) {
        for (let attempt = 0; attempt < 5 && createdId.startsWith("-"); attempt += 1) {
          await new Promise<void>((resolve) => window.setTimeout(resolve, 400));
          try {
            const latest = await assetLibraryClient.listAssetGroups(libraryAccountId);
            const matched = latest.find((group) => group.groupName === created.groupName)
              ?? latest.find((group) => group.name === name);
            if (matched) createdId = matched.id;
          } catch {
            break;
          }
        }
      }
      setCloudGroupId(createdId);
      toast.success("已创建素材库分组");
      setCloudRevision((value) => value + 1);
    } catch (failure) {
      toast.error("创建素材分组失败", { description: backendErrorMessage(failure) });
    }
  };

  const handleUploadCloudAssets = async () => {
    if (!libraryAccountId) {
      toast.info("请先选择供应商与素材库令牌。");
      return;
    }
    if (!canUploadToCloudGroup) {
      toast.info(selectedCloudGroup ? "历史分组不能上传素材，请选择或新建一个素材库分组。" : "请先选择或新建一个素材库分组。");
      return;
    }
    try {
      const files = await pickLocalMediaFiles(["image", "video", "audio"], {
        multiple: true,
        title: "上传到 Seedance 合规素材库",
      });
      if (files.length === 0) return;
      setCloudUploading(true);
      let accepted = 0;
      for (const localPath of files) {
        const name = localPath.split(/[\\/]/).pop() ?? localPath;
        const kind = inferMediaKindFromName(name);
        if (!kind) continue;
        await tosStagingClient.startUpload({
          localPath,
          purpose: "asset_import",
          mediaType: kind,
          import: {
            providerConnectionId: libraryAccountId,
            name,
            groupId: cloudGroupId,
          },
        });
        accepted += 1;
      }
      if (accepted > 0) {
        toast.success("已提交 " + accepted + " 个素材，正在上传并审核");
        setCloudRevision((value) => value + 1);
        window.setTimeout(() => setCloudRevision((value) => value + 1), 3000);
      }
    } catch (failure) {
      toast.error("上传素材失败", { description: backendErrorMessage(failure) });
    } finally {
      setCloudUploading(false);
    }
  };

  const handleRenameCloudAsset = async (item: HomeAssetEntry) => {
    if (!item.cloud) return;
    const name = window.prompt("修改素材名称（最多 64 个字符）", item.cloud.name)?.trim();
    if (!name || name === item.cloud.name) return;
    if (name.length > 64) {
      toast.info("素材名称最多 64 个字符。");
      return;
    }
    try {
      await assetLibraryClient.renameAsset({
        providerConnectionId: item.cloud.providerConnectionId,
        id: item.cloud.id,
        name,
      });
      toast.success("已重命名素材");
      setCloudRevision((value) => value + 1);
    } catch (failure) {
      toast.error("重命名素材失败", { description: backendErrorMessage(failure) });
    }
  };


  const countFor = (totals: HomeAssetTotals, filter: AssetFilter) =>
    filter === "all" ? totals.image + totals.video + totals.audio : totals[filter];

  const toggleChecked = (key: string) => {
    setSelected((current) => {
      const next = new Set(current);
      if (next.has(key)) next.delete(key);
      else next.add(key);
      return next;
    });
  };

  const handleExport = async (item: HomeAssetEntry) => {
    try {
      if (item.history) {
        await exportArtifactToDesktop(item.history.finalPath, artifactFileName(item.name, item.history.finalPath));
        toast.success("已导出资产");
      } else if (item.object) {
        const result = await exportAssetFilesToDesktop([localAssetToItem(item.object)]);
        if (result?.failures.length) toast.error("部分资产导出失败", { description: result.failures.join("\n") });
        else if (result) toast.success("已导出 " + result.saved + " 项资产");
      } else if (item.cloud) {
        const result = await exportAssetFilesToDesktop([cloudAssetToItem(item.cloud)]);
        if (result?.failures.length) toast.error("部分资产导出失败", { description: result.failures.join("\n") });
        else if (result) toast.success("已导出 " + result.saved + " 项资产");
      }
    } catch (failure) {
      toast.error("导出资产失败", { description: backendErrorMessage(failure) });
    }
  };

  const handleDelete = async (item: HomeAssetEntry) => {
    if (!window.confirm("确定删除“" + item.name + "”？")) return;
    try {
      if (item.history) await removeCanvasHistoryMedia(item.history.taskId, item.history.resultIndex);
      else if (item.cloud) await assetLibraryClient.deleteAsset({ providerConnectionId: item.cloud.providerConnectionId, id: item.cloud.id });
      else if (item.object) { toast.info("对象存储上传的素材请在画布「资产库」中管理。"); return; }
      toast.success("已删除资产");
      if (item.cloud) setCloudRevision((value) => value + 1);
      else await loadAssets();
    } catch (failure) {
      toast.error("删除资产失败", { description: backendErrorMessage(failure) });
    }
  };

  const renderExplorer = (
    kind: AssetFilter,
    setKind: (value: AssetFilter) => void,
    totals: HomeAssetTotals,
    groups: ReturnType<typeof groupAssetEntries>,
    sourceLoading: boolean = loading,
    sourceError: unknown = error,
  ) => (
    <>
      <div className="home-assets__toolbar">
        <div className="home-assets__filters" role="group" aria-label="筛选资产类型">
          {ASSET_KIND_OPTIONS.map((option) => (
            <button
              key={option.value}
              type="button"
              className="home-assets__pill"
              aria-pressed={kind === option.value}
              onClick={() => setKind(option.value)}
            >
              <span>{option.label}</span>
              <small>{countFor(totals, option.value)}</small>
            </button>
          ))}
        </div>
        <div className="home-assets__views">
          <button
            type="button"
            className="home-assets__icon-btn"
            aria-label="视图管理"
            aria-expanded={viewOpen}
            onClick={() => setViewOpen((current) => !current)}
          >
            <SlidersHorizontal size={16} aria-hidden="true" />
          </button>
          {viewOpen ? (
            <div className="home-assets__views-panel">
              <label className="home-assets__density">
                <span>视图密度</span>
                <input
                  type="range"
                  min={120}
                  max={220}
                  step={20}
                  value={density}
                  aria-label="视图密度"
                  onChange={(event) => setDensity(Number(event.currentTarget.value))}
                />
              </label>
              <button type="button" className="home-assets__view-row" onClick={() => setSortAsc((current) => !current)}>
                <span>排序</span><span>{sortAsc ? "时间正序" : "时间倒序"} ›</span>
              </button>
              <div className="home-assets__view-row home-assets__view-row--static">
                <span>评级</span><span>所有评级 ›</span>
              </div>
            </div>
          ) : null}
        </div>
      </div>
      {sourceError != null ? (
        <div className="desktop-home__error" role="alert">
          <ErrorAlert error={sourceError} label="读取资产列表失败" />
          <button type="button" onClick={() => void loadAssets()}>重试</button>
        </div>
      ) : sourceLoading ? (
        <div className="home-assets__empty" role="status">正在读取资产…</div>
      ) : groups.length === 0 ? (
        <div className="home-assets__empty">暂无资产</div>
      ) : (
        <div className="home-assets__groups">
          {groups.map((group) => (
            <div className="home-assets__date-group" key={group.date}>
              <h4>{group.date}</h4>
              <div
                className="home-assets__grid"
                style={{ gridTemplateColumns: "repeat(auto-fill, " + density + "px)" }}
              >
                {group.items.map((item) => (
                  <HomeAssetCard
                    key={item.key}
                    item={item}
                    checked={selected.has(item.key)}
                    onToggleChecked={() => toggleChecked(item.key)}
                    onAdd={onOpenAssetDrawer}
                    onExport={() => void handleExport(item)}
                    onDelete={() => void handleDelete(item)}
                    onRename={item.cloud ? () => void handleRenameCloudAsset(item) : undefined}
                  />
                ))}
              </div>
            </div>
          ))}
        </div>
      )}
    </>
  );

  return (
    <section className="home-assets" aria-label="资产管理">
      <nav className="home-assets__tabs" role="tablist" aria-label="资产分类">
        {HOME_ASSET_TABS.map((entry) => (
          <button
            key={entry.id}
            type="button"
            role="tab"
            aria-selected={tab === entry.id}
            tabIndex={tab === entry.id ? 0 : -1}
            onClick={() => {
              setTab(entry.id);
              setViewOpen(false);
            }}
          >
            {entry.label}
          </button>
        ))}
      </nav>
      <div className="home-assets__panel" role="tabpanel">
        {tab === "history" ? renderExplorer(historyKind, setHistoryKind, historyTotals, historyGroups) : null}
        {tab === "uploads" ? renderExplorer(uploadKind, setUploadKind, uploadTotals, uploadGroups) : null}
        {tab === "compliance" ? (
          <>
            <div className="home-assets__cloud-bar">
              <label className="home-assets__cloud-field">
                <span>供应商</span>
                <select
                  aria-label="供应商"
                  value={selectedLibraryAccount?.providerConnectionId ?? ""}
                  disabled={libraryAccounts.length === 0 || cloudUploading}
                  onChange={(event) => {
                    const providerId = event.currentTarget.value;
                    const nextAccount = libraryAccounts.find((account) =>
                      account.providerConnectionId === providerId && !account.providerPaused)
                      ?? libraryAccounts.find((account) => account.providerConnectionId === providerId);
                    if (!nextAccount) return;
                    setLibraryAccountId(nextAccount.id);
                    setCloudGroupId(null);
                    setCloudSearch("");
                  }}
                >
                  {libraryAccounts.length === 0 ? <option value="">未配置</option> : null}
                  {libraryProviders.map(([providerId, providerName]) => (
                    <option key={providerId} value={providerId}>{providerName}</option>
                  ))}
                </select>
              </label>
              <label className="home-assets__cloud-field">
                <span>素材库令牌</span>
                <select
                  aria-label="素材库令牌"
                  value={libraryAccountId}
                  disabled={libraryAccounts.length === 0 || cloudUploading}
                  onChange={(event) => {
                    setLibraryAccountId(event.currentTarget.value);
                    setCloudGroupId(null);
                    setCloudSearch("");
                  }}
                >
                  {libraryAccounts.length === 0 ? <option value="">未配置</option> : null}
                  {providerTokenAccounts.map((account) => (
                    <option key={account.id} value={account.id} disabled={account.providerPaused}>
                      {account.label}{account.providerPaused ? "（已暂停）" : ""}
                    </option>
                  ))}
                </select>
              </label>
              <label className="home-assets__cloud-field">
                <span>素材库分组</span>
                <select
                  aria-label="素材库分组"
                  value={cloudGroupId ?? ""}
                  disabled={!selectedLibraryAccount || cloudGroupsLoading}
                  onChange={(event) => setCloudGroupId(event.currentTarget.value || null)}
                >
                  <option value="">{cloudGroupsLoading ? "读取分组…" : "全部素材"}</option>
                  {cloudGroups.map((group) => (
                    <option key={group.id} value={group.id}>{group.name}（{group.assetCount}）</option>
                  ))}
                </select>
              </label>
              <input
                className="home-assets__cloud-search"
                type="search"
                value={cloudSearch}
                disabled={!selectedLibraryAccount}
                placeholder="搜索素材"
                aria-label="搜索素材名称"
                onChange={(event) => setCloudSearch(event.currentTarget.value)}
              />
              <button type="button" className="home-assets__cloud-btn" disabled={!selectedLibraryAccount || cloudUploading} onClick={() => void handleCreateCloudGroup()}>新建分组</button>
              <button type="button" className="home-assets__cloud-btn home-assets__cloud-btn--primary" disabled={!selectedLibraryAccount || cloudUploading || !canUploadToCloudGroup} title={!canUploadToCloudGroup ? "请先选择或新建素材库分组（历史分组不能上传）" : undefined} onClick={() => void handleUploadCloudAssets()}>{cloudUploading ? "上传中…" : "上传素材"}</button>
              <button type="button" className="home-assets__cloud-btn" aria-label="刷新素材" disabled={!selectedLibraryAccount} onClick={() => setCloudRevision((value) => value + 1)}>刷新</button>
            </div>
            {cloudGroupsError != null ? <div className="home-assets__cloud-note" role="status">素材分组读取失败，仍可拉取全部素材。</div> : null}
            {!libraryAccountsLoaded ? (
              <div className="home-assets__empty" role="status">正在读取素材库令牌…</div>
            ) : libraryAccounts.length === 0 ? (
              <div className="home-assets__empty home-assets__empty--cloud">还没有可用的素材库令牌。请在「全局设置 → 模型管理 → 素材库令牌」中配置后重试。</div>
            ) : (
              renderExplorer(complianceKind, setComplianceKind, complianceTotals, complianceGroups, complianceLoading, complianceError)
            )}
          </>
        ) : null}
      </div>
    </section>
  );
}

const PLUGIN_SKILL_TABS = [
  { id: "skill", label: "技能" },
  { id: "favorite", label: "收藏" },
  { id: "mine", label: "我的" },
] as const;
type PluginSkillTab = (typeof PLUGIN_SKILL_TABS)[number]["id"];
const SKILL_PAGE_SIZE = 18;
const SKILL_RESULT_TYPE_LABELS: Readonly<Record<number, string>> = {
  1: "文本",
  2: "图片",
  3: "视频",
  4: "音频",
};

function skillSlashCommand(skillKey: string): string | null {
  // 公开接口的 skillKey 末尾带 UUID（偶见附加 8 位短哈希），去掉后得到展示命令 slug。
  const slug = skillKey.trim().replace(/-[0-9a-f]{32}(?:-[0-9a-f]{8})?$/i, "").trim();
  return slug ? "/" + slug : null;
}

function homeSkillId(templateUuid: string) {
  return "libtv:" + templateUuid.toLowerCase();
}

function SkillExampleText({ templateUuid, path }: { readonly templateUuid: string; readonly path: string }) {
  const [text, setText] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  useEffect(() => {
    const controller = new AbortController();
    setText(null);
    setError(null);
    void readLibtvSkillExampleText(templateUuid, path, controller.signal)
      .then((value) => {
        if (!controller.signal.aborted) setText(value);
      })
      .catch((reason: unknown) => {
        if (!controller.signal.aborted) {
          setError(reason instanceof Error ? reason.message : "无法读取文本案例");
        }
      });
    return () => controller.abort();
  }, [templateUuid, path]);
  if (error) return <p className="home-skill-detail__unavailable" role="alert">{error}</p>;
  if (text === null) return <p className="home-skill-detail__example-loading" role="status">正在读取案例…</p>;
  return <pre className="home-skill-detail__source home-skill-detail__example-text"><code>{text}</code></pre>;
}

function SkillDetailExampleCarousel({
  templateUuid,
  examples,
  posterUrl,
}: {
  readonly templateUuid: string;
  readonly examples: readonly LibtvSkillExample[];
  readonly posterUrl?: string | undefined;
}) {
  const [index, setIndex] = useState(0);
  useEffect(() => {
    setIndex(0);
  }, [templateUuid]);
  const safeIndex = Math.min(index, Math.max(0, examples.length - 1));
  const current = examples[safeIndex];
  if (!current) return null;
  return (
    <section className="home-skill-detail__examples" aria-label="作品案例">
      {current.kind === "video" ? (
        <video className="home-skill-detail__media" src={current.url} poster={posterUrl} controls playsInline preload="metadata" />
      ) : current.kind === "image" ? (
        <img className="home-skill-detail__media" src={current.url} alt={`作品案例 ${safeIndex + 1}`} />
      ) : current.kind === "audio" ? (
        <div className="home-skill-detail__audio">
          <audio src={current.url} controls preload="metadata" aria-label={`音频案例 ${safeIndex + 1}`} />
        </div>
      ) : (
        <SkillExampleText templateUuid={templateUuid} path={current.path} />
      )}
      {examples.length > 1 ? (
        <div className="home-skill-detail__example-nav">
          <button
            type="button"
            aria-label="上一个案例"
            disabled={safeIndex === 0}
            onClick={() => setIndex((value) => Math.max(0, value - 1))}
          >
            <ChevronLeft size={14} aria-hidden="true" />
          </button>
          <span aria-live="polite">{safeIndex + 1} / {examples.length}</span>
          <button
            type="button"
            aria-label="下一个案例"
            disabled={safeIndex >= examples.length - 1}
            onClick={() => setIndex((value) => Math.min(examples.length - 1, value + 1))}
          >
            <ChevronRight size={14} aria-hidden="true" />
          </button>
        </div>
      ) : null}
    </section>
  );
}

function sanitizeSkillExportName(name: string) {
  const cleaned = name.trim().replace(/[\\/:*?"<>|]+/g, "-").replace(/^\.+|\.+$/g, "").slice(0, 48);
  return cleaned || "skill";
}

export function DesktopHomePluginsView({
  onOpenSettings,
  onUsePluginInComposer,
  onUseSkillInComposer,
  onStartSkillAssistant,
}: {
  readonly onOpenStudio: () => void;
  readonly onOpenThreeBox: () => void;
  readonly onOpenCanvasTools: () => void;
  readonly onOpenSettings: () => void;
  readonly onUsePluginInComposer?: (selector: string, prompt?: string) => void;
  readonly onUseSkillInComposer?: (skill: DirectorSkill) => void;
  readonly onStartSkillAssistant?: (prompt?: string, editSkill?: CustomAgentSkill) => void;
}) {
  const { archive } = useCreateArchive();
  const [prefs, setPrefs] = useState(readDesktopPluginPreferences);
  const [detections, setDetections] = useState<Readonly<Record<string, DesktopPluginDetection>>>({});
  const [managing, setManaging] = useState(false);
  const [configuredComfyUrl, setConfiguredComfyUrl] = useState<string | null>(readConfiguredComfyUiBaseUrl);
  const [comfyUrlDraft, setComfyUrlDraft] = useState(() => readConfiguredComfyUiBaseUrl() ?? "");
  const [comfyEditorOpen, setComfyEditorOpen] = useState(false);
  const [checkingComfy, setCheckingComfy] = useState(false);
  const [recheckingPlugins, setRecheckingPlugins] = useState(false);
  const [installingSelector, setInstallingSelector] = useState<string | null>(null);
  const [confirmInstallSelector, setConfirmInstallSelector] = useState<string | null>(null);
  const [installError, setInstallError] = useState<{ readonly selector: string; readonly message: string } | null>(null);
  const [skillTab, setSkillTab] = useState<PluginSkillTab>("skill");
  const [skillTags, setSkillTags] = useState<readonly LibtvSkillTag[]>(INITIAL_LIBTV_SKILL_TAGS);
  const [skillCategory, setSkillCategory] = useState<number>(4008);
  const [skillSearch, setSkillSearch] = useState("");
  const [mineSearch, setMineSearch] = useState("");
  const [skillItems, setSkillItems] = useState<readonly LibtvSkillSummary[]>([]);
  const [skillPage, setSkillPage] = useState(1);
  const [skillHasMore, setSkillHasMore] = useState(false);
  const [skillTotal, setSkillTotal] = useState(0);
  const [skillsLoading, setSkillsLoading] = useState(false);
  const [skillsLoadingMore, setSkillsLoadingMore] = useState(false);
  const [skillsError, setSkillsError] = useState<string | null>(null);
  const [skillRetry, setSkillRetry] = useState(0);
  const [savingSkillId, setSavingSkillId] = useState<string | null>(null);
  const skillRequestRef = useRef(0);
  const detailOpenerRef = useRef<HTMLElement | null>(null);
  const [skillDetail, setSkillDetail] = useState<LibtvSkillDetail | null>(null);
  const [skillDetailIsLocal, setSkillDetailIsLocal] = useState(false);
  const [skillDetailLocalRecord, setSkillDetailLocalRecord] = useState<CustomAgentSkill | null>(null);
  const [skillDetailLoading, setSkillDetailLoading] = useState(false);
  const [skillDetailError, setSkillDetailError] = useState<string | null>(null);
  const [skillDetailFilePath, setSkillDetailFilePath] = useState("");
  const [skillDetailViewMode, setSkillDetailViewMode] = useState<"preview" | "source">("preview");
  const [localFileContents, setLocalFileContents] = useState<Readonly<Record<string, string>>>({});
  const [localFileLoading, setLocalFileLoading] = useState(false);
  const [localFileError, setLocalFileError] = useState<string | null>(null);
  const [skillEditorMode, setSkillEditorMode] = useState<HomeSkillEditorMode | null>(null);
  const [createMenuOpen, setCreateMenuOpen] = useState(false);
  const [localMenuSkillId, setLocalMenuSkillId] = useState<string | null>(null);
  const [confirmDeleteSkill, setConfirmDeleteSkill] = useState<CustomAgentSkill | null>(null);
  const [deletingSkill, setDeletingSkill] = useState(false);
  const [appDetailSelector, setAppDetailSelector] = useState<string | null>(null);
  const [favoriteItems, setFavoriteItems] = useState<readonly LibtvSkillSummary[]>([]);
  const [favoritesLoading, setFavoritesLoading] = useState(false);
  const detailRequestRef = useRef(0);
  const installedSkillMap = useMemo(
    () => new Map(archive.agentSkills.map((skill) => [skill.id, skill])),
    [archive.agentSkills],
  );
  const installedSkillIds = useMemo(
    () => new Set(archive.agentSkills.map((skill) => skill.id)),
    [archive.agentSkills],
  );
  const favoriteSkillIds = useMemo(
    () => new Set(archive.favoriteSkills),
    [archive.favoriteSkills],
  );
  const favoriteLocalSkills = useMemo(
    () => archive.agentSkills.filter((skill) => !skill.id.startsWith("libtv:") && favoriteSkillIds.has(skill.id)),
    [archive.agentSkills, favoriteSkillIds],
  );
  const filteredLocalSkills = useMemo(() => {
    const words = mineSearch.trim().toLowerCase().split(/\s+/).filter(Boolean);
    if (words.length === 0) return archive.agentSkills;
    return archive.agentSkills.filter((skill) => {
      const corpus = `${skill.name}\n${skill.description}`.toLowerCase();
      return words.every((word) => corpus.includes(word));
    });
  }, [archive.agentSkills, mineSearch]);

  const refreshDetections = useCallback(async (comfyuiUrl?: string) => {
    if (!isDesktopRuntime()) return null;
    const list = await detectDesktopPlugins(comfyuiUrl);
    const next: Record<string, DesktopPluginDetection> = {};
    for (const item of list) next[item.selector] = item;
    setDetections(next);
    return next;
  }, []);

  useEffect(() => {
    void refreshDetections().catch(() => {
      // Detection is informational only.
    });
  }, [refreshDetections]);

  const saveComfyUiUrl = async (raw: string) => {
    const trimmed = raw.trim();
    try {
      if (!trimmed) {
        writeComfyUiBaseUrl("");
        setConfiguredComfyUrl(null);
        setComfyUrlDraft("");
      } else {
        const saved = writeComfyUiBaseUrl(trimmed);
        setConfiguredComfyUrl(saved);
        setComfyUrlDraft(saved);
      }
    } catch (reason) {
      toast.error("ComfyUI 地址无效", { description: reason instanceof Error ? reason.message : "请检查地址格式" });
      return;
    }
    if (!isDesktopRuntime()) {
      toast.success(trimmed ? "已保存 ComfyUI 地址" : "已恢复自动探测", {
        description: trimmed ? normalizePreviewLabel(trimmed) : "桌面端将自动探测 8188 / 8000 / 8189",
      });
      return;
    }
    setCheckingComfy(true);
    try {
      const next = await refreshDetections(trimmed ? trimmed : "");
      const comfy = next?.["comfyui@public"];
      if (comfy?.available) {
        setComfyEditorOpen(false);
        toast.success("ComfyUI 已连接", { description: comfy.detail });
      } else {
        toast.info(trimmed ? "已保存 ComfyUI 地址" : "已恢复自动探测", { description: comfy?.detail ?? "未检测到运行中的服务" });
      }
    } catch (reason) {
      toast.error("检测 ComfyUI 失败", { description: backendErrorMessage(reason) });
    } finally {
      setCheckingComfy(false);
    }
  };

  const recheckComfyUi = async () => {
    if (!isDesktopRuntime()) {
      toast.info("仅桌面端支持本机状态检测");
      return;
    }
    setCheckingComfy(true);
    try {
      const next = await refreshDetections(configuredComfyUrl ?? "");
      const comfy = next?.["comfyui@public"];
      if (comfy?.available) {
        setComfyEditorOpen(false);
        toast.success("ComfyUI 已连接", { description: comfy.detail });
      } else {
        toast.info("仍未检测到 ComfyUI", { description: comfy?.detail ?? "请确认服务已启动或填写自定义地址" });
      }
    } catch (reason) {
      toast.error("检测 ComfyUI 失败", { description: backendErrorMessage(reason) });
    } finally {
      setCheckingComfy(false);
    }
  };

  const normalizePreviewLabel = (raw: string) => raw.replace(/\/+$/, "");

  useEffect(() => {
    const controller = new AbortController();
    void fetchLocalLibtvSkillTags(controller.signal)
      .then((tags) => {
        if (controller.signal.aborted || tags.length === 0) return;
        setSkillTags(tags);
        setSkillCategory((current) => tags.some((tag) => tag.id === current) ? current : (tags[0]?.id ?? 0));
      })
      .catch(() => {
        // Keep initial local categories if catalog read fails here; page effect surfaces the error.
      });
    return () => controller.abort();
  }, [skillRetry]);

  useEffect(() => {
    if (skillTab !== "skill") return;
    const controller = new AbortController();
    const requestId = ++skillRequestRef.current;
    setSkillsLoading(true);
    setSkillsError(null);
    void fetchLocalLibtvSkillPage({
      page: 1,
      pageSize: SKILL_PAGE_SIZE,
      categoryId: skillSearch.trim() ? null : skillCategory,
      query: skillSearch,
    }, controller.signal)
      .then((page) => {
        if (controller.signal.aborted || requestId !== skillRequestRef.current) return;
        setSkillItems(page.items);
        setSkillHasMore(page.hasMore);
        setSkillTotal(page.total);
        setSkillPage(1);
      })
      .catch((reason: unknown) => {
        if (controller.signal.aborted || requestId !== skillRequestRef.current) return;
        setSkillsError(reason instanceof Error ? reason.message : "内置技能库读取失败");
      })
      .finally(() => {
        if (!controller.signal.aborted && requestId === skillRequestRef.current) setSkillsLoading(false);
      });
    return () => controller.abort();
  }, [skillTab, skillCategory, skillSearch, skillRetry]);

  useEffect(() => {
    if (skillTab !== "favorite") return;
    const controller = new AbortController();
    const ids = archive.favoriteSkills
      .filter((id) => id.startsWith("libtv:"))
      .map((id) => id.slice("libtv:".length));
    if (ids.length === 0) {
      setFavoriteItems([]);
      setFavoritesLoading(false);
      return;
    }
    setFavoritesLoading(true);
    void Promise.all(ids.map(async (id) => {
      try {
        return summaryFromSkillDetail(await fetchLocalLibtvSkillDetail(id, controller.signal));
      } catch {
        return null;
      }
    })).then((items) => {
      if (controller.signal.aborted) return;
      setFavoriteItems(items.filter((item): item is LibtvSkillSummary => item !== null));
      setFavoritesLoading(false);
    });
    return () => controller.abort();
  }, [skillTab, archive.favoriteSkills]);

  useEffect(() => {
    if (!createMenuOpen && !localMenuSkillId) return;
    const handlePointerDown = (event: PointerEvent) => {
      if (!(event.target instanceof Element)) return;
      if (!event.target.closest(".home-plugins__skill-create-wrap, .home-plugins__skill-more-wrap")) {
        setCreateMenuOpen(false);
        setLocalMenuSkillId(null);
      }
    };
    document.addEventListener("pointerdown", handlePointerDown);
    return () => document.removeEventListener("pointerdown", handlePointerDown);
  }, [createMenuOpen, localMenuSkillId]);

  useEffect(() => {
    if (!skillDetailIsLocal || !skillDetail?.localPackageId || !skillDetailFilePath) {
      setLocalFileLoading(false);
      setLocalFileError(null);
      return;
    }
    const targetFile = skillDetail.skillFiles.find((file) => file.path === skillDetailFilePath);
    if (!targetFile || !targetFile.unloaded || Object.hasOwn(localFileContents, targetFile.path)) {
      setLocalFileLoading(false);
      setLocalFileError(null);
      return;
    }
    let alive = true;
    const pkgId = skillDetail.localPackageId;
    setLocalFileLoading(true);
    setLocalFileError(null);
    void readLocalSkillPackageFile(pkgId, targetFile.path)
      .then((content) => {
        if (!alive) return;
        setLocalFileContents((previous) => ({ ...previous, [targetFile.path]: content }));
      })
      .catch((reason: unknown) => {
        if (!alive) return;
        setLocalFileError(backendErrorMessage(reason));
      })
      .finally(() => {
        if (alive) setLocalFileLoading(false);
      });
    return () => { alive = false; };
  }, [skillDetailIsLocal, skillDetail, skillDetailFilePath, localFileContents]);

  const closeSkillDetail = () => {
    detailRequestRef.current += 1;
    setSkillDetail(null);
    setSkillDetailIsLocal(false);
    setSkillDetailLocalRecord(null);
    setSkillDetailLoading(false);
    setSkillDetailError(null);
    setSkillDetailFilePath("");
    setSkillDetailViewMode("preview");
    setLocalFileContents({});
    setLocalFileLoading(false);
    setLocalFileError(null);
    const opener = detailOpenerRef.current;
    detailOpenerRef.current = null;
    if (opener?.isConnected) requestAnimationFrame(() => opener.focus({ preventScroll: true }));
  };

  const openSkillDetail = (skill: LibtvSkillSummary, opener?: HTMLElement | null) => {
    if (opener) detailOpenerRef.current = opener;
    setAppDetailSelector(null);
    const requestId = ++detailRequestRef.current;
    setSkillDetail(null);
    setSkillDetailIsLocal(false);
    setSkillDetailLocalRecord(null);
    setSkillDetailError(null);
    setSkillDetailLoading(true);
    setSkillDetailFilePath("");
    setSkillDetailViewMode("preview");
    setLocalFileContents({});
    setLocalFileLoading(false);
    setLocalFileError(null);
    void fetchLocalLibtvSkillDetail(skill.templateUuid)
      .then((detail) => {
        if (requestId !== detailRequestRef.current) return;
        const primary = detail.primarySkillFilePath && detail.skillFiles.some((file) => file.path === detail.primarySkillFilePath)
          ? detail.primarySkillFilePath
          : detail.skillFiles[0]?.path ?? "";
        setSkillDetailFilePath(primary);
        setSkillDetail(detail);
      })
      .catch((reason: unknown) => {
        if (requestId !== detailRequestRef.current) return;
        setSkillDetailError(reason instanceof Error ? reason.message : "技能详情暂时不可用");
      })
      .finally(() => {
        if (requestId === detailRequestRef.current) setSkillDetailLoading(false);
      });
  };

  const openLocalSkillDetail = (skill: CustomAgentSkill, opener?: HTMLElement | null) => {
    if (opener) detailOpenerRef.current = opener;
    setAppDetailSelector(null);
    const requestId = ++detailRequestRef.current;
    setSkillDetail(null);
    setSkillDetailLoading(true);
    setSkillDetailError(null);
    setSkillDetailIsLocal(true);
    setSkillDetailLocalRecord(skill);
    setSkillDetailFilePath("SKILL.md");
    setSkillDetailViewMode("preview");
    setLocalFileContents({});
    setLocalFileLoading(false);
    setLocalFileError(null);
    void resolveLocalSkillDetail(skill)
      .then((detail) => {
        if (requestId !== detailRequestRef.current) return;
        const primary = detail.primarySkillFilePath ?? detail.skillFiles[0]?.path ?? "SKILL.md";
        setSkillDetailFilePath(primary);
        setSkillDetail(detail);
      })
      .catch((reason: unknown) => {
        if (requestId !== detailRequestRef.current) return;
        setSkillDetailError(backendErrorMessage(reason));
      })
      .finally(() => {
        if (requestId === detailRequestRef.current) setSkillDetailLoading(false);
      });
  };

  const openAppDetail = (selector: string) => {
    closeSkillDetail();
    setAppDetailSelector(selector);
  };

  const closeAppDetail = () => {
    setAppDetailSelector(null);
    setComfyEditorOpen(false);
    setConfirmInstallSelector(null);
    setInstallError(null);
  };

  const recheckPluginDetection = async (selector: string, label: string) => {
    if (!isDesktopRuntime()) {
      toast.info("仅桌面端支持本机状态检测");
      return;
    }
    setRecheckingPlugins(true);
    try {
      const next = await refreshDetections(configuredComfyUrl ?? "");
      const target = next?.[selector];
      if (target?.available) {
        setInstallError((current) => (current?.selector === selector ? null : current));
        toast.success("已检测到「" + label + "」", { description: target.detail });
      } else {
        toast.info("仍未检测到「" + label + "」", { description: target?.detail ?? "请确认安装完成并检查环境变量" });
      }
    } catch (reason) {
      toast.error("检测失败", { description: backendErrorMessage(reason) });
    } finally {
      setRecheckingPlugins(false);
    }
  };

  const openPluginExternalUrl = (url: string) => {
    if (isDesktopRuntime()) {
      void openExternalTarget(url).catch((reason) => {
        toast.error("无法打开链接", { description: backendErrorMessage(reason) });
      });
    } else {
      window.open(url, "_blank", "noopener,noreferrer");
    }
  };

  const copyInstallCommand = (command: string) => {
    if (!navigator.clipboard?.writeText) {
      toast.error("当前环境不支持自动复制", { description: command });
      return;
    }
    void navigator.clipboard
      .writeText(command)
      .then(() => toast.success("已复制安装命令"))
      .catch(() => toast.error("复制失败", { description: command }));
  };

  const runCliInstall = async (selector: string, label: string) => {
    if (!isDesktopRuntime()) {
      toast.info("一键安装仅支持桌面端，请复制命令到终端执行");
      return;
    }
    setConfirmInstallSelector(null);
    setInstallError(null);
    setInstallingSelector(selector);
    try {
      const res = await installDesktopCli(selector);
      if (!res.ok) {
        const tail = (res.stderr.trim() || res.stdout.trim() || ("退出码 " + res.exitCode)).slice(-400);
        setInstallError({ selector, message: tail });
        toast.error("安装「" + label + "」失败", { description: tail });
        return;
      }
      const next = await refreshDetections(configuredComfyUrl ?? "");
      const target = next?.[selector];
      if (target?.available) {
        toast.success("已安装并检测到「" + label + "」", { description: target.version ?? target.detail });
      } else {
        const msg = "安装命令已完成，暂未检测到可执行文件；可点击「重新检测」或重启应用";
        setInstallError({ selector, message: msg });
        toast.info("「" + label + "」安装命令已执行", { description: msg });
      }
    } catch (reason) {
      const msg = backendErrorMessage(reason);
      setInstallError({ selector, message: msg });
      toast.error("无法安装「" + label + "」", { description: msg });
    } finally {
      setInstallingSelector(null);
    }
  };

  const activeAppDetail = useMemo(
    () => (appDetailSelector ? DESKTOP_PLUGIN_CATALOG.find((entry) => entry.selector === appDetailSelector) ?? null : null),
    [appDetailSelector],
  );
  const detailOpen = skillDetail !== null || skillDetailLoading || skillDetailError !== null;
  const anyDetailOpen = detailOpen || activeAppDetail !== null;
  const detailFiles = useMemo(() => {
    if (!skillDetail || skillDetail.showMarkdown === false) return [];
    if (skillDetail.skillFiles.length > 0) return skillDetail.skillFiles;
    const trimmed = skillDetail.markdownContent.trim();
    if (!trimmed) return [];
    return [{ path: skillDetail.primarySkillFilePath || "SKILL.md", content: trimmed }];
  }, [skillDetail]);
  const activeDetailFile = useMemo(
    () => detailFiles.find((file) => file.path === skillDetailFilePath) ?? detailFiles[0] ?? null,
    [detailFiles, skillDetailFilePath],
  );
  const detailHasFullContent = skillDetail !== null && hasLibtvSkillContent(skillDetail);
  const detailCanInstall = detailHasFullContent || (skillDetail !== null && Boolean(libtvSkillBriefInstructions(skillDetail)));
  const detailUsesBrief = detailCanInstall && !detailHasFullContent;
  const detailFileOptions = useMemo(
    () => detailFiles.map((file) => ({
      value: file.path,
      label: file.label ?? file.path,
      icon: <FileText size={14} aria-hidden="true" />,
    })),
    [detailFiles],
  );
  const activeDetailFileContent = activeDetailFile
    ? activeDetailFile.unloaded
      ? (localFileContents[activeDetailFile.path] ?? "")
      : activeDetailFile.content
    : "";

  useEscapeHandler(
    {
      canHandle: () => confirmDeleteSkill !== null || anyDetailOpen || createMenuOpen || localMenuSkillId !== null,
      handle: () => {
        if (confirmDeleteSkill) {
          if (!deletingSkill) setConfirmDeleteSkill(null);
        } else if (createMenuOpen || localMenuSkillId) {
          setCreateMenuOpen(false);
          setLocalMenuSkillId(null);
        } else if (activeAppDetail) {
          closeAppDetail();
        } else {
          closeSkillDetail();
        }
      },
    },
    confirmDeleteSkill !== null || anyDetailOpen || createMenuOpen || localMenuSkillId !== null,
  );

  const toggleFavoriteSkill = (rawId: string) => {
    const id = rawId.startsWith("libtv:") || archive.agentSkills.some((skill) => skill.id === rawId)
      ? rawId
      : homeSkillId(rawId);
    const wasFavorite = favoriteSkillIds.has(id);
    void updateCreateArchive((previous) => ({
      ...previous,
      favoriteSkills: toggleArchiveId(previous.favoriteSkills, id),
    })).then(() => {
      toast.success(wasFavorite ? "已取消收藏技能" : "已收藏到本地");
    }).catch(() => {
      toast.error("保存收藏失败");
    });
  };

  const useSkillSummary = async (item: LibtvSkillSummary) => {
    if (!onUseSkillInComposer) return;
    try {
      const installed = installedSkillMap.get(homeSkillId(item.templateUuid));
      const skill = await buildDirectorSkillForSummary(item, installed);
      closeSkillDetail();
      onUseSkillInComposer(skill);
    } catch (reason) {
      toast.error("加载技能失败", { description: backendErrorMessage(reason) });
    }
  };

  const useLocalSkill = (skill: CustomAgentSkill) => {
    if (!skill.enabled) {
      toast.info("请先启用该技能再使用");
      return;
    }
    closeSkillDetail();
    onUseSkillInComposer?.({ ...skill, source: "library" });
  };

  const saveLocalSkill = async (saved: CustomAgentSkill, options?: { readonly useAfterSave?: boolean }) => {
    await updateCreateArchive((previous) => ({
      ...previous,
      agentSkills: [...previous.agentSkills.filter((skill) => skill.id !== saved.id), saved],
    }));
    if (skillDetailIsLocal && skillDetailLocalRecord?.id === saved.id) {
      setSkillDetailLocalRecord(saved);
      const refreshed = await resolveLocalSkillDetail(saved);
      setSkillDetail(refreshed);
    }
    toast.success("已保存到「我的技能」");
    if (options?.useAfterSave && saved.enabled) {
      useLocalSkill(saved);
    }
  };

  const toggleLocalSkillEnabled = async (skill: CustomAgentSkill) => {
    setLocalMenuSkillId(null);
    const next: CustomAgentSkill = { ...skill, enabled: !skill.enabled };
    try {
      await updateCreateArchive((previous) => ({
        ...previous,
        agentSkills: previous.agentSkills.map((item) => (item.id === next.id ? next : item)),
      }));
      if (skillDetailLocalRecord?.id === next.id) setSkillDetailLocalRecord(next);
      toast.success(next.enabled ? `已启用「${next.name}」` : `已停用「${next.name}」`);
    } catch (reason) {
      toast.error("更新技能状态失败", { description: backendErrorMessage(reason) });
    }
  };

  const exportLocalSkill = async (skill: CustomAgentSkill) => {
    setLocalMenuSkillId(null);
    if (!isDesktopRuntime()) {
      toast.info("导出 ZIP 技能包仅支持桌面端");
      return;
    }
    try {
      const { save } = await import("@tauri-apps/plugin-dialog");
      const targetPath = await save({
        title: "导出技能包",
        defaultPath: `${sanitizeSkillExportName(skill.name)}.zip`,
        filters: [{ name: "ZIP 技能包", extensions: ["zip"] }],
      });
      if (!targetPath) return;
      await exportLocalSkillPackage({
        ...(skill.packageId ? { packageId: skill.packageId } : {}),
        name: skill.name,
        description: skill.description,
        instructions: skill.instructions,
        targetPath,
      });
      toast.success("技能包已导出");
    } catch (reason) {
      toast.error("导出技能包失败", { description: backendErrorMessage(reason) });
    }
  };

  const revealLocalSkill = (skill: CustomAgentSkill) => {
    setLocalMenuSkillId(null);
    if (!skill.packageId) {
      toast.info("纯 Markdown 技能无独立文件夹，可点「导出 .zip」保存");
      return;
    }
    if (!isDesktopRuntime()) {
      toast.info("打开本地目录仅支持桌面端");
      return;
    }
    void revealLocalSkillPackage(skill.packageId).catch((reason) => {
      toast.error("打开技能目录失败", { description: backendErrorMessage(reason) });
    });
  };

  const executeDeleteLocalSkill = async (skill: CustomAgentSkill) => {
    if (deletingSkill) return;
    setDeletingSkill(true);
    try {
      await updateCreateArchive((previous) => ({
        ...previous,
        agentSkills: previous.agentSkills.filter((item) => item.id !== skill.id),
        favoriteSkills: previous.favoriteSkills.filter((id) => id !== skill.id),
      }));
      if (skill.packageId) {
        await discardCreateSkillImport(skill.packageId).catch(() => undefined);
      }
      if (skillDetailLocalRecord?.id === skill.id) closeSkillDetail();
      setConfirmDeleteSkill(null);
      toast.success(`已删除「${skill.name}」`);
    } catch (reason) {
      toast.error("删除技能失败", { description: backendErrorMessage(reason) });
    } finally {
      setDeletingSkill(false);
    }
  };

  const loadMoreSkills = async () => {
    if (skillsLoading || skillsLoadingMore || !skillHasMore) return;
    const requestId = skillRequestRef.current;
    setSkillsLoadingMore(true);
    try {
      const next = await fetchLocalLibtvSkillPage({
        page: skillPage + 1,
        pageSize: SKILL_PAGE_SIZE,
        categoryId: skillSearch.trim() ? null : skillCategory,
        query: skillSearch,
      });
      if (requestId !== skillRequestRef.current) return;
      setSkillItems((current) => [...current, ...next.items]);
      setSkillPage((current) => current + 1);
      setSkillHasMore(next.hasMore);
      setSkillTotal(next.total);
    } catch (reason) {
      toast.error("加载更多技能失败", { description: reason instanceof Error ? reason.message : "技能广场暂时不可用" });
    } finally {
      setSkillsLoadingMore(false);
    }
  };

  const installSkill = async (item: LibtvSkillSummary) => {
    const skillId = homeSkillId(item.templateUuid);
    if (savingSkillId !== null || installedSkillIds.has(skillId)) return;
    setSavingSkillId(item.templateUuid);
    let stagedPackageId: string | undefined;
    try {
      const detail = await fetchLocalLibtvSkillDetail(item.templateUuid);
      const hasFullContent = hasLibtvSkillContent(detail);
      let instructions = "";
      let packageId: string | undefined;
      if (!hasFullContent) {
        instructions = libtvSkillBriefInstructions(detail);
      } else if (detail.localPackagePath) {
        // 内置 .zip 包直接原字节导入，避免解包再重打包损坏内容。
        const staged = await importBundledCreateSkillPackage(await readSkillMarketPackage(skillId, detail.localPackagePath));
        stagedPackageId = staged.packageId;
        instructions = importedSkillDraft(staged).instructions;
        packageId = staged.packageId;
      } else {
        instructions = detail.markdownContent.trim();
      }
      if (!instructions) throw new Error("技能没有可用的说明内容");
      const name = (detail.name || item.name).trim().slice(0, 30) || "技能";
      const description = (detail.description || item.description || "来自技能广场").trim().slice(0, 500) || "来自技能广场";
      const saved = v.parse(customAgentSkillSchema, {
        id: skillId,
        name,
        description,
        instructions,
        enabled: true,
        ...(packageId ? { packageId } : {}),
      });
      await updateCreateArchive((previous) => ({
        ...previous,
        agentSkills: [...previous.agentSkills.filter((skill) => skill.id !== saved.id), saved],
      }));
      stagedPackageId = undefined;
      toast.success("已添加到我的技能库", { description: hasFullContent ? "可点击「去使用」或在「我的」中管理" : "已按公开简介生成简化技能，可在「我的」中管理" });
    } catch (reason) {
      toast.error("添加技能失败", { description: backendErrorMessage(reason) });
    } finally {
      if (stagedPackageId) void discardCreateSkillImport(stagedPackageId).catch(() => undefined);
      setSavingSkillId(null);
    }
  };

  const togglePlugin = (selector: string, label: string) => {
    const nextEnabled = !isDesktopPluginEnabled(selector, prefs);
    setPrefs(writeDesktopPluginPreference(selector, nextEnabled));
    toast.success(nextEnabled ? "已添加「" + label + "」" : "已停用「" + label + "」");
    if (isDesktopRuntime() && selector === COMPUTER_USE_SELECTOR) {
      void generalSettingsClient.save({ computerUseEnabled: nextEnabled }).catch(() => undefined);
    }
  };

  const orderedPlugins = PLUGIN_DISPLAY_ORDER.flatMap((selector) => {
    const plugin = DESKTOP_PLUGIN_CATALOG.find((entry) => entry.selector === selector);
    return plugin ? [plugin] : [];
  });

  const renderLocalSkillCards = (skills: readonly CustomAgentSkill[]) => (
    <div className="home-plugins__skill-grid">
      {skills.map((skill) => {
        const favorited = favoriteSkillIds.has(skill.id);
        const menuOpen = localMenuSkillId === skill.id;
        return (
          <article className="home-plugins__skill-card home-plugins__skill-card--local" key={skill.id}>
            <div className="home-plugins__skill-body">
              <button
                type="button"
                className="home-plugins__skill-local-btn"
                aria-label={"查看本地技能详情 " + skill.name}
                onClick={(event) => openLocalSkillDetail(skill, event.currentTarget)}
              >
                <div className="home-plugins__skill-local-head">
                  <h3 title={skill.name}>{skill.name}</h3>
                  {!skill.enabled ? <span className="home-plugins__skill-badge home-plugins__skill-badge--muted">已停用</span> : null}
                </div>
                <p title={skill.description}>{skill.description}</p>
              </button>
              <div className="home-plugins__skill-foot">
                <span className="home-plugins__skill-category">
                  {skill.packageId ? "完整技能包" : "Markdown 技能"}
                </span>
                <div className="home-plugins__skill-card-actions">
                  <button
                    type="button"
                    className="home-plugins__skill-fav"
                    aria-label={(favorited ? "取消收藏技能 " : "收藏技能 ") + skill.name}
                    aria-pressed={favorited}
                    onClick={() => toggleFavoriteSkill(skill.id)}
                  >
                    <Star size={14} aria-hidden="true" fill={favorited ? "currentColor" : "none"} />
                  </button>
                  <div className="home-plugins__skill-more-wrap">
                    <button
                      type="button"
                      className="home-plugins__skill-fav"
                      aria-label={"更多操作 " + skill.name}
                      aria-expanded={menuOpen}
                      aria-haspopup="menu"
                      onClick={() => setLocalMenuSkillId(menuOpen ? null : skill.id)}
                    >
                      <MoreHorizontal size={15} aria-hidden="true" />
                    </button>
                    {menuOpen ? (
                      <div className="home-plugins__skill-menu" role="menu" aria-label={skill.name + " 操作"}>
                        <button type="button" role="menuitem" onClick={() => { setLocalMenuSkillId(null); openLocalSkillDetail(skill); }}>
                          <Eye size={13} aria-hidden="true" />查看详情
                        </button>
                        {onStartSkillAssistant ? (
                          <button type="button" role="menuitem" onClick={() => { setLocalMenuSkillId(null); onStartSkillAssistant(undefined, skill); }}>
                            <MessageSquare size={13} aria-hidden="true" />在对话中编辑
                          </button>
                        ) : null}
                        <button type="button" role="menuitem" onClick={() => { setLocalMenuSkillId(null); setSkillEditorMode({ kind: "edit", skill }); }}>
                          <Pencil size={13} aria-hidden="true" />编辑
                        </button>
                        <button type="button" role="menuitem" onClick={() => void toggleLocalSkillEnabled(skill)}>
                          <SlidersHorizontal size={13} aria-hidden="true" />{skill.enabled ? "停用" : "启用"}
                        </button>
                        {skill.packageId ? (
                          <button type="button" role="menuitem" onClick={() => revealLocalSkill(skill)}>
                            <FolderOpen size={13} aria-hidden="true" />打开所在目录
                          </button>
                        ) : null}
                        <button type="button" role="menuitem" onClick={() => void exportLocalSkill(skill)}>
                          <Download size={13} aria-hidden="true" />导出 .zip
                        </button>
                        <button
                          type="button"
                          role="menuitem"
                          className="is-danger"
                          onClick={() => { setLocalMenuSkillId(null); setConfirmDeleteSkill(skill); }}
                        >
                          <Trash2 size={13} aria-hidden="true" />删除
                        </button>
                      </div>
                    ) : null}
                  </div>
                  <button
                    type="button"
                    className="home-plugins__skill-add"
                    disabled={!skill.enabled || !onUseSkillInComposer}
                    title={!skill.enabled ? "请先启用该技能" : undefined}
                    onClick={() => useLocalSkill(skill)}
                  >
                    去使用
                  </button>
                </div>
              </div>
            </div>
          </article>
        );
      })}
    </div>
  );

  const renderSkillCards = (items: readonly LibtvSkillSummary[]) => (
    <div className="home-plugins__skill-grid">
      {items.map((skill) => {
        const installed = installedSkillIds.has(homeSkillId(skill.templateUuid));
        const saving = savingSkillId === skill.templateUuid;
        const favorited = favoriteSkillIds.has(homeSkillId(skill.templateUuid));
        const briefOnly = skill.showMarkdown === false;
        const typeLabel = SKILL_RESULT_TYPE_LABELS[skill.resultType];
        const slashCommand = skillSlashCommand(skill.skillKey);
        return (
          <article className="home-plugins__skill-card" key={skill.templateUuid}>
            <button
              type="button"
              className="home-plugins__skill-cover-btn"
              aria-label={"查看技能详情 " + skill.name}
              onClick={(event) => openSkillDetail(skill, event.currentTarget)}
            >
              {skill.coverUrl ? (
                <img className="home-plugins__skill-cover" src={skill.coverUrl} alt="" loading="lazy" draggable={false} />
              ) : (
                <span className="home-plugins__skill-cover home-plugins__skill-cover--empty" aria-hidden="true">Skill</span>
              )}
              {typeLabel ? <span className="home-plugins__skill-cover-type" aria-hidden="true">{typeLabel}</span> : null}
              {slashCommand ? <span className="home-plugins__skill-cover-cmd" aria-hidden="true">{slashCommand}</span> : null}
            </button>
            <div className="home-plugins__skill-body">
              <button
                type="button"
                className="home-plugins__skill-copy-btn"
                aria-label={"查看技能详情 " + skill.name}
                onClick={(event) => openSkillDetail(skill, event.currentTarget)}
              >
                <h3 title={skill.name}>{skill.name}</h3>
                <p title={skill.description}>{skill.description}</p>
              </button>
              <div className="home-plugins__skill-foot">
                {skill.categoryLabel ? <span className="home-plugins__skill-category">{skill.categoryLabel}</span> : null}
                <div className="home-plugins__skill-card-actions">
                  <button
                    type="button"
                    className="home-plugins__skill-fav"
                    aria-label={(favorited ? "取消收藏技能 " : "收藏技能 ") + skill.name}
                    aria-pressed={favorited}
                    onClick={() => toggleFavoriteSkill(skill.templateUuid)}
                  >
                    <Star size={14} aria-hidden="true" fill={favorited ? "currentColor" : "none"} />
                  </button>
                  <button
                    type="button"
                    className={installed ? "home-plugins__skill-add home-plugins__skill-add--use" : "home-plugins__skill-add"}
                    aria-label={(installed ? "去使用技能 " : briefOnly ? "按公开简介添加技能 " : "添加技能 ") + skill.name}
                    title={briefOnly && !installed ? "作者未公开完整正文，将按公开简介生成简化技能" : undefined}
                    disabled={saving || (installed && !onUseSkillInComposer)}
                    onClick={() => {
                      if (installed) void useSkillSummary(skill);
                      else void installSkill(skill);
                    }}
                  >
                    {installed ? "去使用" : saving ? "添加中…" : "添加"}
                  </button>
                </div>
              </div>
            </div>
          </article>
        );
      })}
    </div>
  );

  const skillSkeleton = (
    <div className="home-plugins__skill-grid" aria-hidden="true">
      {Array.from({ length: 6 }, (_, index) => (
        <div className="home-plugins__skill-card home-plugins__skill-card--skeleton" key={index}>
          <div className="home-plugins__skill-cover home-plugins__skill-cover--skeleton" />
          <div className="home-plugins__skill-body">
            <span className="home-plugins__skill-skeleton-line home-plugins__skill-skeleton-line--title" />
            <span className="home-plugins__skill-skeleton-line" />
            <span className="home-plugins__skill-skeleton-line home-plugins__skill-skeleton-line--short" />
          </div>
        </div>
      ))}
    </div>
  );

  return (
    <>
    <section className="home-plugins" aria-label="插件扩展">
      <section className="home-plugins__banner" aria-label="外部模型配置">
        <div className="home-plugins__banner-copy">
          <span className="home-plugins__banner-icon" aria-hidden="true"><Settings size={24} /></span>
          <div>
            <h2>外部模型配置</h2>
            <p>支持接入第三方模型 API</p>
          </div>
        </div>
        <button type="button" className="home-plugins__banner-btn" onClick={onOpenSettings}>
          前往设置 <span aria-hidden="true">↗</span>
        </button>
      </section>

      <section className="home-plugins__apps" aria-label="Agent 应用">
        <div className="home-plugins__section-heading">
          <h2>Agent 应用</h2>
          <button type="button" className="home-plugins__manage" onClick={() => setManaging((value) => !value)}>
            {managing ? "完成" : "管理"}
          </button>
        </div>
        <div className="home-plugins__app-grid">
          {orderedPlugins.map((plugin) => {
            const enabled = isDesktopPluginEnabled(plugin.selector, prefs);
            const detected = detections[plugin.selector];
            const detail = detected?.detail || plugin.runtimeLabel;
            const action = managing ? (enabled ? "停用" : "添加") : enabled ? "使用" : "添加";
            const onAction = () => {
              if (managing) {
                togglePlugin(plugin.selector, plugin.label);
                return;
              }
              if (enabled) {
                onUsePluginInComposer?.(plugin.selector);
                return;
              }
              togglePlugin(plugin.selector, plugin.label);
            };
            return (
              <article className="home-plugins__app-card" key={plugin.selector}>
                <button
                  type="button"
                  className="home-plugins__app-main"
                  aria-label={"查看 " + plugin.label + " 详情"}
                  onClick={() => openAppDetail(plugin.selector)}
                >
                  <span className="home-plugins__app-icon" data-tooltip={detail}>
                    <DesktopPluginIcon
                      brandIcon={plugin.brandIcon}
                      size={44}
                      monogram={plugin.monogram}
                      tileColor={plugin.tileColor}
                      tileTextColor={plugin.tileTextColor}
                    />
                  </span>
                  <div className="home-plugins__app-copy">
                    <h3>{plugin.label}</h3>
                    <p>{PLUGIN_SUMMARIES[plugin.selector] ?? plugin.description}</p>
                  </div>
                </button>
                <button
                  type="button"
                  className="home-plugins__app-action"
                  aria-label={action + " " + plugin.label}
                  data-enabled={enabled ? "true" : "false"}
                  data-tooltip={detail}
                  onClick={onAction}
                >
                  {action}
                </button>
              </article>
            );
          })}
        </div>
        {managing ? (
          <div className="home-plugins__comfy-config" aria-label="ComfyUI 服务地址配置">
            <label htmlFor="home-plugins-comfy-url">ComfyUI 服务地址</label>
            <ImeInput
              id="home-plugins-comfy-url"
              type="url"
              value={comfyUrlDraft}
              onValueChange={setComfyUrlDraft}
              placeholder="留空自动探测 8188 / 8000 / 8189"
              aria-label="ComfyUI 服务地址"
              onKeyDown={(event) => {
                if (event.key === "Enter" && !event.nativeEvent.isComposing && event.keyCode !== 229) {
                  event.preventDefault();
                  void saveComfyUiUrl(comfyUrlDraft);
                }
              }}
            />
            <button
              type="button"
              className="home-plugins__comfy-btn home-plugins__comfy-btn--primary"
              disabled={checkingComfy}
              onClick={() => void saveComfyUiUrl(comfyUrlDraft)}
            >
              {checkingComfy ? "检测中…" : "保存并检测"}
            </button>
            <button
              type="button"
              className="home-plugins__comfy-btn"
              disabled={checkingComfy}
              onClick={() => void saveComfyUiUrl("")}
            >
              恢复自动
            </button>
          </div>
        ) : null}
      </section>

      <section className="home-plugins__skills" aria-label="技能广场">
        <h2>技能广场</h2>
        <div className="home-plugins__skill-tabs" role="tablist" aria-label="技能范围">
          {PLUGIN_SKILL_TABS.map((entry) => (
            <button
              type="button"
              key={entry.id}
              role="tab"
              aria-selected={skillTab === entry.id}
              onClick={() => setSkillTab(entry.id)}
            >
              {entry.label}
            </button>
          ))}
        </div>

        {skillTab === "skill" ? (
          <>
            <div className="home-plugins__skill-toolbar">
              <div className="home-plugins__skill-categories">
                {skillTags.map((tag) => (
                  <button
                    type="button"
                    key={tag.id}
                    aria-pressed={!skillSearch.trim() && skillCategory === tag.id}
                    onClick={() => setSkillCategory(tag.id)}
                  >
                    {tag.label}
                  </button>
                ))}
              </div>
              <label className="home-plugins__skill-search">
                <span className="sr-only">搜索技能</span>
                <input
                  value={skillSearch}
                  onChange={(event) => setSkillSearch(event.currentTarget.value)}
                  placeholder="搜索技能"
                  aria-label="搜索技能"
                />
                <span aria-hidden="true">⌕</span>
              </label>
            </div>

            {skillsError ? (
              <div className="home-plugins__skill-state" role="alert">
                <p>技能广场读取失败：{skillsError}</p>
                <button type="button" onClick={() => setSkillRetry((attempt) => attempt + 1)}>重试</button>
              </div>
            ) : skillsLoading && skillItems.length === 0 ? skillSkeleton : skillItems.length === 0 ? (
              <div className="home-plugins__skill-state" role="status">
                {skillSearch.trim() ? "未找到匹配的技能" : "这个分类暂时没有技能"}
              </div>
            ) : (
              <>
                <div aria-busy={skillsLoading}>{renderSkillCards(skillItems)}</div>
                {skillHasMore ? (
                  <button type="button" className="home-plugins__skill-more" disabled={skillsLoadingMore} onClick={() => void loadMoreSkills()}>
                    {skillsLoadingMore ? "正在加载…" : "加载更多技能"}
                  </button>
                ) : null}
                <span className="sr-only" role="status">{skillTotal.toLocaleString("zh-CN")} 项技能</span>
              </>
            )}
          </>
        ) : skillTab === "favorite" ? (
          favoritesLoading ? skillSkeleton : (favoriteItems.length === 0 && favoriteLocalSkills.length === 0) ? (
            <div className="home-plugins__skill-state" role="status">还没有收藏的技能。点击技能卡上的星标即可本地收藏。</div>
          ) : (
            <>
              {favoriteLocalSkills.length > 0 ? renderLocalSkillCards(favoriteLocalSkills) : null}
              {favoriteItems.length > 0 ? renderSkillCards(favoriteItems) : null}
            </>
          )
        ) : skillTab === "mine" ? (
          <>
            <div className="home-plugins__skill-toolbar">
              <div className="home-plugins__skill-mine-actions">
                <div className="home-plugins__skill-create-wrap">
                  <button
                    type="button"
                    className="home-plugins__skill-add home-plugins__skill-add--primary"
                    aria-expanded={createMenuOpen}
                    aria-haspopup="menu"
                    onClick={() => setCreateMenuOpen((open) => !open)}
                  >
                    <Plus size={14} aria-hidden="true" />
                    <span>新建技能</span>
                    <ChevronDown size={13} aria-hidden="true" />
                  </button>
                  {createMenuOpen ? (
                    <div className="home-plugins__skill-menu home-plugins__skill-menu--left" role="menu" aria-label="新建技能方式">
                      {onStartSkillAssistant ? (
                        <button type="button" role="menuitem" onClick={() => { setCreateMenuOpen(false); onStartSkillAssistant(); }}>
                          <MessageSquare size={14} aria-hidden="true" />
                          <span>与 Agent 对话创建</span>
                        </button>
                      ) : null}
                      <button type="button" role="menuitem" onClick={() => { setCreateMenuOpen(false); setSkillEditorMode({ kind: "create" }); }}>
                        <Pencil size={14} aria-hidden="true" />
                        <span>手动创建技能</span>
                      </button>
                      <button type="button" role="menuitem" onClick={() => { setCreateMenuOpen(false); setSkillEditorMode({ kind: "import" }); }}>
                        <Upload size={14} aria-hidden="true" />
                        <span>导入已有技能</span>
                      </button>
                    </div>
                  ) : null}
                </div>
                <button
                  type="button"
                  className="home-plugins__skill-toolbar-btn"
                  onClick={() => setSkillEditorMode({ kind: "import" })}
                >
                  <Upload size={13} aria-hidden="true" />
                  <span>导入</span>
                </button>
              </div>
              <label className="home-plugins__skill-search">
                <span className="sr-only">搜索我的技能</span>
                <input
                  value={mineSearch}
                  onChange={(event) => setMineSearch(event.currentTarget.value)}
                  placeholder="搜索我的技能"
                  aria-label="搜索我的技能"
                />
                <span aria-hidden="true">⌕</span>
              </label>
            </div>
            {filteredLocalSkills.length === 0 ? (
              <div className="home-plugins__skill-state" role="status">
                <p>{mineSearch.trim() ? "没有匹配的本地技能" : "还没有本地技能。你可以从「技能」添加，或新建 / 导入自己的技能。"}</p>
                {!mineSearch.trim() ? (
                  <button type="button" onClick={() => setSkillEditorMode({ kind: "create" })}>创建第一个技能</button>
                ) : null}
              </div>
            ) : renderLocalSkillCards(filteredLocalSkills)}
          </>
        ) : null}
      </section>
    </section>
    {detailOpen && typeof document !== "undefined" ? createPortal(
      <div className="home-skill-detail-layer">
        <button type="button" className="home-skill-detail-backdrop" aria-label="关闭技能详情" onClick={closeSkillDetail} />
        <section className="home-skill-detail" role="dialog" aria-modal="true" aria-label={skillDetail?.name ?? "技能详情"}>
          <button type="button" className="home-skill-detail__close" aria-label="关闭技能详情" onClick={closeSkillDetail} autoFocus>
            <X size={20} aria-hidden="true" />
          </button>
          {skillDetailLoading && !skillDetail ? (
            <div className="home-skill-detail__state" role="status">正在读取技能详情…</div>
          ) : skillDetailError ? (
            <div className="home-skill-detail__state" role="alert">
              <p>技能详情读取失败：{skillDetailError}</p>
              <button type="button" onClick={closeSkillDetail}>关闭</button>
            </div>
          ) : skillDetail ? (
            <>
              <header className="home-skill-detail__header">
                <div className="home-skill-detail__heading">
                  <h2>{skillDetail.name}</h2>
                  {skillDetail.categoryLabel ? (
                    <span className="home-skill-detail__category">{skillDetail.categoryLabel}</span>
                  ) : null}
                </div>
                {skillDetailIsLocal && skillDetailLocalRecord ? (
                  <div className="home-skill-detail__actions">
                    <button
                      type="button"
                      className="home-skill-detail__icon"
                      aria-label={favoriteSkillIds.has(skillDetailLocalRecord.id) ? "取消收藏技能 " + skillDetailLocalRecord.name : "收藏技能 " + skillDetailLocalRecord.name}
                      aria-pressed={favoriteSkillIds.has(skillDetailLocalRecord.id)}
                      onClick={() => toggleFavoriteSkill(skillDetailLocalRecord.id)}
                    >
                      <Star size={18} aria-hidden="true" fill={favoriteSkillIds.has(skillDetailLocalRecord.id) ? "currentColor" : "none"} />
                    </button>
                    {onStartSkillAssistant ? (
                      <button
                        type="button"
                        className="home-skill-detail__ghost"
                        onClick={() => {
                          const target = skillDetailLocalRecord;
                          closeSkillDetail();
                          onStartSkillAssistant(undefined, target);
                        }}
                      >
                        对话编辑
                      </button>
                    ) : null}
                    <button
                      type="button"
                      className="home-skill-detail__ghost"
                      onClick={() => {
                        const target = skillDetailLocalRecord;
                        setSkillEditorMode({ kind: "edit", skill: target });
                      }}
                    >
                      编辑
                    </button>
                    {skillDetailLocalRecord.packageId ? (
                      <button
                        type="button"
                        className="home-skill-detail__icon"
                        aria-label="打开所在目录"
                        data-tooltip="打开所在目录"
                        onClick={() => revealLocalSkill(skillDetailLocalRecord)}
                      >
                        <FolderOpen size={17} aria-hidden="true" />
                      </button>
                    ) : null}
                    <button
                      type="button"
                      className="home-skill-detail__icon"
                      aria-label="导出 ZIP 技能包"
                      data-tooltip="导出 .zip"
                      onClick={() => void exportLocalSkill(skillDetailLocalRecord)}
                    >
                      <Download size={17} aria-hidden="true" />
                    </button>
                    <button
                      type="button"
                      className="home-skill-detail__icon home-skill-detail__icon--danger"
                      aria-label="删除技能"
                      data-tooltip="删除"
                      onClick={() => setConfirmDeleteSkill(skillDetailLocalRecord)}
                    >
                      <Trash2 size={17} aria-hidden="true" />
                    </button>
                    <button
                      type="button"
                      className="home-skill-detail__add"
                      disabled={!skillDetailLocalRecord.enabled || !onUseSkillInComposer}
                      title={!skillDetailLocalRecord.enabled ? "请先启用该技能" : undefined}
                      onClick={() => useLocalSkill(skillDetailLocalRecord)}
                    >
                      去使用
                    </button>
                  </div>
                ) : (
                  <div className="home-skill-detail__actions">
                    <button
                      type="button"
                      className="home-skill-detail__icon"
                      aria-label={favoriteSkillIds.has(homeSkillId(skillDetail.templateUuid)) ? "取消收藏技能 " + skillDetail.name : "收藏技能 " + skillDetail.name}
                      aria-pressed={favoriteSkillIds.has(homeSkillId(skillDetail.templateUuid))}
                      onClick={() => toggleFavoriteSkill(skillDetail.templateUuid)}
                    >
                      <Star size={18} aria-hidden="true" fill={favoriteSkillIds.has(homeSkillId(skillDetail.templateUuid)) ? "currentColor" : "none"} />
                    </button>
                    {installedSkillIds.has(homeSkillId(skillDetail.templateUuid)) ? (
                      <button
                        type="button"
                        className="home-skill-detail__add"
                        disabled={!onUseSkillInComposer}
                        onClick={() => void useSkillSummary(summaryFromSkillDetail(skillDetail))}
                      >
                        去使用
                      </button>
                    ) : (
                      <button
                        type="button"
                        className="home-skill-detail__add"
                        disabled={!detailCanInstall || savingSkillId === skillDetail.templateUuid}
                        title={!detailCanInstall ? "没有可用的技能说明，无法添加" : detailUsesBrief ? "作者未公开完整正文，将按公开简介生成简化技能" : undefined}
                        onClick={() => void installSkill(summaryFromSkillDetail(skillDetail))}
                      >
                        {!detailCanInstall ? "不可用" : savingSkillId === skillDetail.templateUuid ? "添加中…" : detailUsesBrief ? "按简介添加" : "添加技能"}
                      </button>
                    )}
                  </div>
                )}
              </header>
              {skillDetail.examples && skillDetail.examples.length > 0 ? (
                <SkillDetailExampleCarousel
                  templateUuid={skillDetail.templateUuid}
                  examples={skillDetail.examples}
                  posterUrl={skillDetail.coverUrl}
                />
              ) : skillDetail.showcaseUrl && skillDetail.showcaseKind === "video" ? (
                <video className="home-skill-detail__media" src={skillDetail.showcaseUrl} poster={skillDetail.coverUrl} controls playsInline preload="metadata" />
              ) : (skillDetail.showcaseUrl ?? skillDetail.coverUrl) ? (
                <img className="home-skill-detail__media" src={skillDetail.showcaseUrl ?? skillDetail.coverUrl} alt="" />
              ) : null}
              <div className="home-skill-detail__content">
                <h3>简介</h3>
                <dl>
                  {skillDetail.description ? <div><dt>介绍</dt><dd>{skillDetail.description}</dd></div> : null}
                  {skillDetail.useScenario ? <div><dt>使用场景</dt><dd>{skillDetail.useScenario}</dd></div> : null}
                  {skillDetail.inputType ? <div><dt>如何使用</dt><dd>{skillDetail.inputType}</dd></div> : null}
                  {skillDetail.outputContent ? <div><dt>输出内容</dt><dd>{skillDetail.outputContent}</dd></div> : null}
                </dl>
                {detailUsesBrief ? (
                  <p className="home-skill-detail__unavailable" role="note">
                    作者未公开完整技能正文。添加后，将按上面的公开介绍、使用场景、如何使用和输出内容生成简化技能。
                  </p>
                ) : !detailCanInstall ? (
                  <p className="home-skill-detail__unavailable" role="note">
                    这项技能没有公开可用的说明，无法添加到本地技能库。
                  </p>
                ) : null}
              </div>
              {activeDetailFile ? (
                <section className="home-skill-detail__skill" aria-label="技能文件内容">
                  <div className="home-skill-detail__skill-bar">
                    <h3>技能</h3>
                    <div className="home-skill-detail__skill-picker">
                      <span className="home-skill-detail__file-count">{detailFiles.length} 个文件</span>
                      {detailFiles.length > 1 ? (
                        <CanvasSelect
                          ariaLabel="选择技能文件"
                          className="home-skill-detail__file-select"
                          menuClassName="home-skill-detail__file-menu"
                          menuAlign="end"
                          value={activeDetailFile.path}
                          options={detailFileOptions}
                          chevronIcon={<ChevronDown size={14} aria-hidden="true" />}
                          onChange={setSkillDetailFilePath}
                        />
                      ) : (
                        <span className="home-skill-detail__file-static">
                          <FileText size={14} aria-hidden="true" />
                          <span>{activeDetailFile.label ?? activeDetailFile.path}</span>
                        </span>
                      )}
                    </div>
                  </div>
                  <div className="home-skill-detail__viewer">
                    <div className="home-skill-detail__mode-switch" role="group" aria-label="内容视图">
                      <button
                        type="button"
                        aria-label="预览 Markdown"
                        aria-pressed={skillDetailViewMode === "preview"}
                        onClick={() => setSkillDetailViewMode("preview")}
                      >
                        <Eye size={14} aria-hidden="true" />
                      </button>
                      <button
                        type="button"
                        aria-label="查看源码"
                        aria-pressed={skillDetailViewMode === "source"}
                        onClick={() => setSkillDetailViewMode("source")}
                      >
                        <Code2 size={14} aria-hidden="true" />
                      </button>
                    </div>
                    {localFileLoading ? (
                      <p className="home-skill-detail__example-loading" role="status">正在读取文件内容…</p>
                    ) : localFileError ? (
                      <p className="home-skill-detail__unavailable" role="alert">{localFileError}</p>
                    ) : skillDetailViewMode === "source" ? (
                      <pre className="home-skill-detail__source"><code>{activeDetailFileContent}</code></pre>
                    ) : (
                      <div className="home-skill-detail__markdown">
                        <MarkdownView content={stripMarkdownFrontmatter(activeDetailFileContent)} />
                      </div>
                    )}
                  </div>
                </section>
              ) : null}
            </>
          ) : null}
        </section>
      </div>,
      document.body
    ) : null}
    {skillEditorMode ? (
      <HomeSkillEditorDialog
        mode={skillEditorMode}
        existingIds={installedSkillIds}
        onSave={saveLocalSkill}
        onClose={() => setSkillEditorMode(null)}
        onEditInChat={onStartSkillAssistant ? (skill) => onStartSkillAssistant(undefined, skill) : undefined}
      />
    ) : null}
    {confirmDeleteSkill && typeof document !== "undefined" ? createPortal(
      <div className="home-skill-detail-layer home-skill-confirm-layer">
        <button
          type="button"
          className="home-skill-detail-backdrop"
          aria-label="取消删除"
          disabled={deletingSkill}
          onClick={() => setConfirmDeleteSkill(null)}
        />
        <section className="home-skill-confirm" role="alertdialog" aria-modal="true" aria-label="删除技能">
          <h3>删除技能</h3>
          <p>确定删除「{confirmDeleteSkill.name}」吗？删除后不可恢复。</p>
          <div className="home-skill-confirm__actions">
            <button type="button" className="home-skill-editor__btn" disabled={deletingSkill} onClick={() => setConfirmDeleteSkill(null)}>
              取消
            </button>
            <button
              type="button"
              className="home-skill-confirm__danger"
              disabled={deletingSkill}
              onClick={() => void executeDeleteLocalSkill(confirmDeleteSkill)}
            >
              {deletingSkill ? "正在删除…" : "确认删除"}
            </button>
          </div>
        </section>
      </div>,
      document.body,
    ) : null}
    {activeAppDetail && typeof document !== "undefined" ? createPortal((() => {
      const enabled = isDesktopPluginEnabled(activeAppDetail.selector, prefs);
      const detected = detections[activeAppDetail.selector];
      const detailMeta = activeAppDetail.detail;
      const samplePrompts = detailMeta?.samplePrompts ?? [activeAppDetail.samplePrompt];
      const showcaseGradient = detailMeta?.showcaseGradient ?? "linear-gradient(125deg, #215780 0%, #2478ad 50%, #1e6f9f 100%)";
      const promptTagColor = detailMeta?.promptTagColor ?? "#4fb4ff";
      const usePrompt = (prompt?: string) => {
        if (!enabled) {
          setPrefs(writeDesktopPluginPreference(activeAppDetail.selector, true));
          toast.success("已添加「" + activeAppDetail.label + "」");
        }
        closeAppDetail();
        onUsePluginInComposer?.(activeAppDetail.selector, prompt);
      };
      return (
        <div className="home-app-detail-layer">
          <button type="button" className="home-app-detail-backdrop" aria-label="关闭应用详情" onClick={closeAppDetail} />
          <section className="home-app-detail" role="dialog" aria-modal="true" aria-label={activeAppDetail.label + " 详情"}>
            <button type="button" className="home-app-detail__close" aria-label="关闭应用详情" onClick={closeAppDetail} autoFocus>
              <X size={20} aria-hidden="true" />
            </button>
            <div className="home-app-detail__icon">
              <DesktopPluginIcon
                brandIcon={activeAppDetail.brandIcon}
                size={48}
                monogram={activeAppDetail.monogram}
                tileColor={activeAppDetail.tileColor}
                tileTextColor={activeAppDetail.tileTextColor}
              />
            </div>
            <header className="home-app-detail__header">
              <div className="home-app-detail__heading">
                <h2>{activeAppDetail.label}</h2>
                <p>{detailMeta?.subtitle ?? (PLUGIN_SUMMARIES[activeAppDetail.selector] ?? activeAppDetail.description)}</p>
              </div>
              <button
                type="button"
                className="home-app-detail__cta"
                onClick={() => {
                  if (enabled) usePrompt();
                  else togglePlugin(activeAppDetail.selector, activeAppDetail.label);
                }}
              >
                {enabled ? <SquareArrowOutUpRight size={15} aria-hidden="true" /> : <Plus size={16} aria-hidden="true" />}
                <span>{enabled ? "立即使用" : "添加"}</span>
              </button>
            </header>
            <div className="home-app-detail__showcase" style={{ background: showcaseGradient }}>
              {samplePrompts.map((prompt) => (
                <button
                  type="button"
                  key={prompt}
                  className="home-app-detail__prompt"
                  onClick={() => usePrompt(prompt)}
                >
                  <DesktopPluginIcon
                    brandIcon={activeAppDetail.brandIcon}
                    size={18}
                    monogram={activeAppDetail.monogram}
                    tileColor={activeAppDetail.tileColor}
                    tileTextColor={activeAppDetail.tileTextColor}
                  />
                  <span className="home-app-detail__prompt-tag" style={{ color: promptTagColor }}>
                    {activeAppDetail.label}
                  </span>
                  <span className="home-app-detail__prompt-text">{prompt}</span>
                  <ArrowRight size={14} className="home-app-detail__prompt-arrow" aria-hidden="true" />
                </button>
              ))}
            </div>
            <p className="home-app-detail__desc">{detailMeta?.description ?? activeAppDetail.description}</p>
            {detailMeta?.mcpServer ? (
              <section className="home-app-detail__section" aria-label="MCP 服务器">
                <h3>MCP 服务器</h3>
                <div className="home-app-detail__row">
                  <span className="home-app-detail__row-icon home-app-detail__row-icon--mcp" aria-hidden="true">
                    <Cable size={18} />
                  </span>
                  <div className="home-app-detail__row-copy">
                    <strong>{detailMeta.mcpServer.name}</strong>
                    <p>{detailMeta.mcpServer.transport}</p>
                  </div>
                </div>
              </section>
            ) : null}
            {detailMeta?.skill ? (
              <section className="home-app-detail__section" aria-label="技能">
                <h3>技能</h3>
                <div className="home-app-detail__row">
                  <span className="home-app-detail__row-icon home-app-detail__row-icon--skill" aria-hidden="true">
                    <ScrollText size={18} />
                  </span>
                  <div className="home-app-detail__row-copy">
                    <strong>{detailMeta.skill.name}</strong>
                    <p>{detailMeta.skill.description}</p>
                  </div>
                </div>
              </section>
            ) : null}
            <section className="home-app-detail__section" aria-label="信息">
              <h3>信息</h3>
              <dl className="home-app-detail__info">
                {detailMeta?.capabilities.length ? (
                  <div>
                    <dt>能力类型</dt>
                    <dd>{detailMeta.capabilities.join("、")}</dd>
                  </div>
                ) : null}
                <div>
                  <dt>插件标识</dt>
                  <dd>{activeAppDetail.selector}</dd>
                </div>
                <div>
                  <dt>运行环境</dt>
                  <dd>{activeAppDetail.runtimeLabel}</dd>
                </div>
                {activeAppDetail.selector === "comfyui@public" ? (
                  <div>
                    <dt>服务地址</dt>
                    <dd>
                      {detected?.available && detected.executablePath
                        ? `${detected.executablePath}${configuredComfyUrl ? "" : "（自动发现）"}`
                        : (configuredComfyUrl ?? "自动探测（8188 / 8000 / 8189）")}
                    </dd>
                  </div>
                ) : null}
                <div>
                  <dt>本机状态</dt>
                  <dd>
                    {detected?.detail ?? "仅桌面端支持本机状态检测"}
                    {detected?.available && detailMeta?.install?.postInstallHint ? (
                      <p className="home-app-detail__hint">{detailMeta.install.postInstallHint}</p>
                    ) : null}
                  </dd>
                </div>
                {activeAppDetail.selector !== "comfyui@public" && detailMeta?.install && (!detected || !detected.available) ? (() => {
                  const install = detailMeta.install;
                  const installCmd = installCommandForPlatform(install);
                  const isInstalling = installingSelector === activeAppDetail.selector;
                  const isConfirming = confirmInstallSelector === activeAppDetail.selector;
                  const errMsg = installError?.selector === activeAppDetail.selector ? installError.message : null;
                  return (
                    <div className="home-app-detail__dep-row">
                      <dt>依赖操作</dt>
                      <dd className="home-app-detail__comfy-controls">
                        <div className="home-app-detail__comfy-btns">
                          {install.canAutoInstall && installCmd ? (
                            <button
                              type="button"
                              className="home-plugins__comfy-btn home-plugins__comfy-btn--primary"
                              disabled={isInstalling || installingSelector !== null}
                              onClick={() => setConfirmInstallSelector(activeAppDetail.selector)}
                            >
                              {isInstalling ? "安装中…" : "一键安装"}
                            </button>
                          ) : null}
                          {installCmd ? (
                            <button
                              type="button"
                              className="home-plugins__comfy-btn"
                              disabled={isInstalling}
                              onClick={() => copyInstallCommand(installCmd)}
                            >
                              复制命令
                            </button>
                          ) : null}
                          <button
                            type="button"
                            className="home-plugins__comfy-btn"
                            onClick={() => openPluginExternalUrl(install.docsUrl)}
                          >
                            {install.docsLabel}
                          </button>
                          {install.clientUrl ? (
                            <button
                              type="button"
                              className="home-plugins__comfy-btn"
                              onClick={() => openPluginExternalUrl(install.clientUrl!)}
                            >
                              {install.clientLabel ?? "官方下载"}
                            </button>
                          ) : null}
                          <button
                            type="button"
                            className="home-plugins__comfy-btn"
                            disabled={recheckingPlugins || isInstalling}
                            onClick={() => void recheckPluginDetection(activeAppDetail.selector, activeAppDetail.label)}
                          >
                            {recheckingPlugins ? "检测中…" : "重新检测"}
                          </button>
                        </div>
                        {isConfirming && installCmd ? (
                          <div className="home-app-detail__install-confirm" role="region" aria-label="确认安装命令">
                            <span>将执行：<code>{installCmd}</code></span>
                            <div className="home-app-detail__comfy-btns">
                              <button
                                type="button"
                                className="home-plugins__comfy-btn home-plugins__comfy-btn--primary"
                                onClick={() => void runCliInstall(activeAppDetail.selector, activeAppDetail.label)}
                              >
                                确认安装
                              </button>
                              <button
                                type="button"
                                className="home-plugins__comfy-btn"
                                onClick={() => setConfirmInstallSelector(null)}
                              >
                                取消
                              </button>
                            </div>
                          </div>
                        ) : null}
                        {errMsg ? <p className="home-app-detail__install-err" role="alert">{errMsg}</p> : null}
                      </dd>
                    </div>
                  );
                })() : null}
                {activeAppDetail.selector === "comfyui@public" ? (() => {
                  const showEditor = !detected?.available || comfyEditorOpen;
                  return (
                    <div className="home-app-detail__comfy-row">
                      <dt>连接操作</dt>
                      <dd className="home-app-detail__comfy-controls">
                        <div className="home-app-detail__comfy-btns">
                          <button
                            type="button"
                            className="home-plugins__comfy-btn"
                            disabled={checkingComfy}
                            onClick={() => void recheckComfyUi()}
                          >
                            {checkingComfy ? "检测中…" : "重新检测"}
                          </button>
                          {!showEditor ? (
                            <button
                              type="button"
                              className="home-plugins__comfy-btn"
                              disabled={checkingComfy}
                              onClick={() => setComfyEditorOpen(true)}
                            >
                              自定义地址
                            </button>
                          ) : null}
                          {configuredComfyUrl ? (
                            <button
                              type="button"
                              className="home-plugins__comfy-btn"
                              disabled={checkingComfy}
                              onClick={() => void saveComfyUiUrl("")}
                            >
                              恢复自动
                            </button>
                          ) : null}
                        </div>
                        {showEditor ? (
                          <div className="home-app-detail__comfy-input-row">
                            <ImeInput
                              type="url"
                              value={comfyUrlDraft}
                              onValueChange={setComfyUrlDraft}
                              placeholder="留空自动探测（如 http://127.0.0.1:8188）"
                              aria-label="自定义 ComfyUI 服务地址"
                              onKeyDown={(event) => {
                                if (event.key === "Enter" && !event.nativeEvent.isComposing && event.keyCode !== 229) {
                                  event.preventDefault();
                                  void saveComfyUiUrl(comfyUrlDraft);
                                }
                              }}
                            />
                            <button
                              type="button"
                              className="home-plugins__comfy-btn home-plugins__comfy-btn--primary"
                              disabled={checkingComfy}
                              onClick={() => void saveComfyUiUrl(comfyUrlDraft)}
                            >
                              {checkingComfy ? "检测中…" : "保存并检测"}
                            </button>
                          </div>
                        ) : null}
                      </dd>
                    </div>
                  );
                })() : null}
                {detected?.version ? (
                  <div>
                    <dt>版本</dt>
                    <dd>{detected.version}</dd>
                  </div>
                ) : null}
                {detected?.executablePath ? (
                  <div>
                    <dt>检测路径</dt>
                    <dd>{detected.executablePath}</dd>
                  </div>
                ) : null}
              </dl>
            </section>
          </section>
        </div>
      );
    })(), document.body) : null}
    </>
  );
}
