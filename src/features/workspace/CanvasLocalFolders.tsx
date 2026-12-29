import { ChevronLeft, ExternalLink, Folder, FolderPlus, Grid2x2, List, Plus, RefreshCw, Search, Trash2, FileText, Film, Image as ImageIcon, Music } from "lucide-react";
import { memo, useCallback, useEffect, useMemo, useState } from "react";
import { backendErrorMessage, isDesktopRuntime, toMediaSrc } from "../../lib/backend";
import {
  detachLocalFolder,
  listConnectedLocalFolders,
  pickAndAttachLocalFolder,
  type ConnectedLocalFolder,
} from "../../lib/localFolders";
import { toast } from "../../lib/toast";
import { revealDesktopItem } from "./desktopActions";
import "./CanvasLocalFolders.css";

export interface CanvasLocalFoldersProps {
  readonly active: boolean;
  readonly canvasId: string;
  readonly selectedFolderId: string | null;
  readonly foldersRevision: number;
  readonly onSelectFolderId: (id: string | null) => void;
  readonly onFoldersChanged: () => void;
  readonly onAddPathsToCanvas: (paths: readonly string[]) => Promise<void>;
}

type LocalFileKind = "folder" | "image" | "video" | "audio" | "other";
type MediaFilter = "all" | "image" | "video" | "audio";

interface LocalEntryItem {
  readonly name: string;
  readonly path: string;
  readonly kind: LocalFileKind;
}

const IMAGE_EXTS = new Set(["png", "jpg", "jpeg", "webp", "gif", "bmp", "avif", "tif", "tiff"]);
const VIDEO_EXTS = new Set(["mp4", "mov", "webm", "mkv", "avi", "m4v"]);
const AUDIO_EXTS = new Set(["mp3", "wav", "m4a", "aac", "ogg", "flac", "opus"]);

function classifyFileKind(name: string, isDirectory: boolean): LocalFileKind {
  if (isDirectory) return "folder";
  const dot = name.lastIndexOf(".");
  if (dot <= 0) return "other";
  const ext = name.slice(dot + 1).toLowerCase();
  if (IMAGE_EXTS.has(ext)) return "image";
  if (VIDEO_EXTS.has(ext)) return "video";
  if (AUDIO_EXTS.has(ext)) return "audio";
  return "other";
}

function isCanvasSupportedKind(kind: LocalFileKind): boolean {
  return kind === "image" || kind === "video" || kind === "audio";
}

export const CanvasLocalFolders = memo(function CanvasLocalFolders({
  active,
  canvasId,
  selectedFolderId,
  foldersRevision,
  onSelectFolderId,
  onFoldersChanged,
  onAddPathsToCanvas,
}: CanvasLocalFoldersProps) {
  const [folders, setFolders] = useState<readonly ConnectedLocalFolder[]>(() =>
    listConnectedLocalFolders(canvasId),
  );
  const [subPath, setSubPath] = useState<readonly string[]>([]);
  const [entries, setEntries] = useState<readonly LocalEntryItem[]>([]);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [search, setSearch] = useState("");
  const [filter, setFilter] = useState<MediaFilter>("all");
  const [gridView, setGridView] = useState(true);
  const [addingPath, setAddingPath] = useState<string | null>(null);

  useEffect(() => {
    const list = listConnectedLocalFolders(canvasId);
    setFolders(list);
    if (selectedFolderId && !list.some((item) => item.id === selectedFolderId)) {
      onSelectFolderId(list[0]?.id ?? null);
    } else if (!selectedFolderId && list[0]) {
      onSelectFolderId(list[0].id);
    }
  }, [canvasId, foldersRevision, onSelectFolderId, selectedFolderId]);

  const currentFolder = useMemo(
    () => folders.find((item) => item.id === selectedFolderId) ?? folders[0] ?? null,
    [folders, selectedFolderId],
  );

  useEffect(() => {
    setSubPath([]);
  }, [currentFolder?.id]);

  const loadDirectory = useCallback(async () => {
    if (!active || !currentFolder || !isDesktopRuntime()) {
      setEntries([]);
      setError(null);
      return;
    }
    setLoading(true);
    setError(null);
    try {
      const [{ readDir }, { join }] = await Promise.all([
        import("@tauri-apps/plugin-fs"),
        import("@tauri-apps/api/path"),
      ]);
      const targetDir =
        subPath.length > 0 ? await join(currentFolder.path, ...subPath) : currentFolder.path;
      const rawEntries = await readDir(targetDir);
      const resolved = await Promise.all(
        rawEntries
          .filter((entry) => entry.name && !entry.name.startsWith("."))
          .map(async (entry) => ({
            name: entry.name,
            path: await join(targetDir, entry.name),
            kind: classifyFileKind(entry.name, Boolean(entry.isDirectory)),
          })),
      );
      resolved.sort((a, b) => {
        if (a.kind === "folder" && b.kind !== "folder") return -1;
        if (a.kind !== "folder" && b.kind === "folder") return 1;
        return a.name.localeCompare(b.name, "zh-CN");
      });
      setEntries(resolved);
    } catch (failure) {
      setEntries([]);
      setError(`无法读取文件夹内容：${backendErrorMessage(failure)}`);
    } finally {
      setLoading(false);
    }
  }, [active, currentFolder, subPath]);

  useEffect(() => {
    void loadDirectory();
  }, [loadDirectory]);

  const visibleEntries = useMemo(() => {
    const query = search.trim().toLowerCase();
    return entries.filter((entry) => {
      if (filter !== "all" && entry.kind !== "folder" && entry.kind !== filter) return false;
      if (query && !entry.name.toLowerCase().includes(query)) return false;
      return true;
    });
  }, [entries, filter, search]);

  const handleAttachFolder = useCallback(async () => {
    if (!isDesktopRuntime()) {
      toast.info("连接本地文件夹需在桌面端运行");
      return;
    }
    try {
      const attached = await pickAndAttachLocalFolder(canvasId);
      if (!attached) return;
      const next = listConnectedLocalFolders(canvasId);
      setFolders(next);
      onSelectFolderId(attached.id);
      setSubPath([]);
      onFoldersChanged();
      toast.success(`已连接文件夹「${attached.displayName}」`);
    } catch (failure) {
      toast.error("连接文件夹失败", { description: backendErrorMessage(failure) });
    }
  }, [canvasId, onFoldersChanged, onSelectFolderId]);

  const handleDetachFolder = useCallback(
    (folder: ConnectedLocalFolder) => {
      const next = detachLocalFolder(canvasId, folder.id);
      setFolders(next);
      setSubPath([]);
      onSelectFolderId(next[0]?.id ?? null);
      onFoldersChanged();
      toast.success(`已解除连接「${folder.displayName}」`);
    },
    [canvasId, onFoldersChanged, onSelectFolderId],
  );

  const handleAddToCanvas = useCallback(
    async (entry: LocalEntryItem) => {
      if (!isCanvasSupportedKind(entry.kind)) {
        toast.info("暂仅支持将图片、视频或音频添加到画布");
        return;
      }
      setAddingPath(entry.path);
      try {
        await onAddPathsToCanvas([entry.path]);
      } finally {
        setAddingPath(null);
      }
    },
    [onAddPathsToCanvas],
  );

  if (!isDesktopRuntime()) {
    return (
      <div className="canvas-local-folders__empty">
        <Folder size={28} strokeWidth={1.5} aria-hidden="true" />
        <p>连接本地文件夹需在桌面端运行</p>
      </div>
    );
  }

  return (
    <div className="canvas-local-folders">
      <div className="canvas-local-folders__bar">
        <div className="canvas-local-folders__roots" role="tablist" aria-label="已连接文件夹">
          {folders.map((folder) => (
            <button
              key={folder.id}
              type="button"
              role="tab"
              aria-selected={currentFolder?.id === folder.id}
              className={`canvas-local-folders__root-chip${currentFolder?.id === folder.id ? " is-active" : ""}`}
              title={folder.path}
              onClick={() => onSelectFolderId(folder.id)}
            >
              <Folder size={14} aria-hidden="true" />
              <span>{folder.displayName}</span>
            </button>
          ))}
        </div>
        <button
          type="button"
          className="canvas-local-folders__icon-btn"
          aria-label="连接本地文件夹"
          data-tooltip="连接本地文件夹"
          onClick={() => {
            void handleAttachFolder();
          }}
        >
          <FolderPlus size={15} aria-hidden="true" />
        </button>
      </div>

      {!currentFolder ? (
        <div className="canvas-local-folders__empty">
          <FolderPlus size={28} strokeWidth={1.5} aria-hidden="true" />
          <p>尚未连接本地文件夹</p>
          <span>连接后可直接浏览本地图片、视频与音频并一键添加到画布</span>
          <button
            type="button"
            className="canvas-local-folders__primary-btn"
            onClick={() => {
              void handleAttachFolder();
            }}
          >
            连接本地文件夹
          </button>
        </div>
      ) : (
        <>
          <div className="canvas-local-folders__toolbar">
            <div className="canvas-local-folders__search">
              <Search size={14} aria-hidden="true" />
              <input
                type="search"
                value={search}
                aria-label="搜索本地文件"
                placeholder="搜索文件名…"
                onChange={(event) => setSearch(event.target.value)}
              />
            </div>
            <button
              type="button"
              className="canvas-local-folders__icon-btn"
              aria-label={gridView ? "切换为列表视图" : "切换为网格视图"}
              data-tooltip={gridView ? "列表视图" : "网格视图"}
              onClick={() => setGridView((current) => !current)}
            >
              {gridView ? <List size={14} aria-hidden="true" /> : <Grid2x2 size={14} aria-hidden="true" />}
            </button>
            <button
              type="button"
              className="canvas-local-folders__icon-btn"
              aria-label="刷新目录"
              data-tooltip="刷新"
              disabled={loading}
              onClick={() => {
                void loadDirectory();
              }}
            >
              <RefreshCw size={14} aria-hidden="true" />
            </button>
            <button
              type="button"
              className="canvas-local-folders__icon-btn"
              aria-label="在资源管理器中显示"
              data-tooltip="在资源管理器中显示"
              onClick={() => {
                void revealDesktopItem(currentFolder.path).catch((failure) =>
                  toast.error("打开文件夹失败", { description: backendErrorMessage(failure) }),
                );
              }}
            >
              <ExternalLink size={14} aria-hidden="true" />
            </button>
            <button
              type="button"
              className="canvas-local-folders__icon-btn"
              aria-label="解除连接"
              data-tooltip="解除连接"
              onClick={() => handleDetachFolder(currentFolder)}
            >
              <Trash2 size={14} aria-hidden="true" />
            </button>
          </div>

          <div className="canvas-local-folders__filters" role="group" aria-label="文件类型筛选">
            {(
              [
                { id: "all", label: "全部" },
                { id: "image", label: "图片" },
                { id: "video", label: "视频" },
                { id: "audio", label: "音频" },
              ] as const
            ).map((option) => (
              <button
                key={option.id}
                type="button"
                aria-pressed={filter === option.id}
                className={`canvas-local-folders__filter-chip${filter === option.id ? " is-active" : ""}`}
                onClick={() => setFilter(option.id)}
              >
                {option.label}
              </button>
            ))}
          </div>

          {subPath.length > 0 ? (
            <div className="canvas-local-folders__breadcrumb">
              <button
                type="button"
                className="canvas-local-folders__back-btn"
                onClick={() => setSubPath((current) => current.slice(0, -1))}
              >
                <ChevronLeft size={14} aria-hidden="true" />
                <span>返回上一级</span>
              </button>
              <span className="canvas-local-folders__crumb-path" title={subPath.join(" / ")}>
                {subPath.join(" / ")}
              </span>
            </div>
          ) : null}

          <div className="canvas-local-folders__content">
            {loading ? (
              <p className="canvas-local-folders__status">正在读取目录…</p>
            ) : error ? (
              <p className="canvas-local-folders__status is-error" role="alert">
                {error}
              </p>
            ) : visibleEntries.length === 0 ? (
              <p className="canvas-local-folders__status">
                {search.trim() || filter !== "all"
                  ? "没有符合筛选条件的文件"
                  : "当前文件夹为空"}
              </p>
            ) : (
              <div className={gridView ? "canvas-local-folders__grid" : "canvas-local-folders__list"}>
                {visibleEntries.map((entry) => {
                  const previewUrl =
                    entry.kind === "image" ? toMediaSrc(entry.path) : null;
                  const supported = isCanvasSupportedKind(entry.kind);
                  return (
                    <div
                      key={entry.path}
                      className={`canvas-local-folders__item${gridView ? " is-grid" : " is-list"}`}
                      onDoubleClick={() => {
                        if (entry.kind === "folder") {
                          setSubPath((current) => [...current, entry.name]);
                        } else if (supported) {
                          void handleAddToCanvas(entry);
                        }
                      }}
                    >
                      <button
                        type="button"
                        className="canvas-local-folders__item-main"
                        title={entry.path}
                        onClick={() => {
                          if (entry.kind === "folder") {
                            setSubPath((current) => [...current, entry.name]);
                          } else if (supported) {
                            void handleAddToCanvas(entry);
                          }
                        }}
                      >
                        <span className="canvas-local-folders__thumb">
                          {previewUrl ? (
                            <img src={previewUrl} alt="" loading="lazy" />
                          ) : entry.kind === "folder" ? (
                            <Folder size={20} strokeWidth={1.5} aria-hidden="true" />
                          ) : entry.kind === "video" ? (
                            <Film size={20} strokeWidth={1.5} aria-hidden="true" />
                          ) : entry.kind === "audio" ? (
                            <Music size={20} strokeWidth={1.5} aria-hidden="true" />
                          ) : entry.kind === "image" ? (
                            <ImageIcon size={20} strokeWidth={1.5} aria-hidden="true" />
                          ) : (
                            <FileText size={20} strokeWidth={1.5} aria-hidden="true" />
                          )}
                        </span>
                        <span className="canvas-local-folders__name">{entry.name}</span>
                      </button>
                      {supported ? (
                        <button
                          type="button"
                          className="canvas-local-folders__add-btn"
                          aria-label={`添加 ${entry.name} 到画布`}
                          data-tooltip="添加到画布"
                          disabled={addingPath === entry.path}
                          onClick={(event) => {
                            event.stopPropagation();
                            void handleAddToCanvas(entry);
                          }}
                        >
                          <Plus size={14} aria-hidden="true" />
                        </button>
                      ) : null}
                    </div>
                  );
                })}
              </div>
            )}
          </div>
        </>
      )}
    </div>
  );
});
