import { useCallback, useEffect, useId, useMemo, useRef, useState, type KeyboardEvent, type ReactNode } from "react";
import { createPortal } from "react-dom";
import {
  Copy,
  Folder,
  FolderOpen,
  FolderPlus,
  Image as ImageIcon,
  Pencil,
  RotateCcw,
  Star,
  Trash2,
} from "lucide-react";
import { CanvasSelect } from "../../components/CanvasSelect";
import { ErrorAlert } from "../../components/ErrorAlert";
import { ImeInput } from "../../components/ImeTextField";
import { useModalFocusTrap } from "../../components/useModalFocusTrap";
import {
  backendErrorMessage,
  isDesktopRuntime,
  localBase64AssetClient,
  pickLocalMediaFiles,
  toMediaSrc,
} from "../../lib/backend";
import { subscribeBackendEvent } from "../../lib/ipc";
import { toast } from "../../lib/toast";
import {
  CANVAS_DOCUMENT_CHANGED_EVENT,
  canvasDocumentChangedEventSchema,
} from "../canvas/canvasDocumentEvents";
import { canvasDocumentRepository } from "../canvas/canvasDocumentRepository";
import { canvasProjectClient, type ProjectAction, type ProjectLibrary } from "../canvas/canvasProjects";
import type { CanvasDocumentV2 } from "../canvas/canvasStore";
import { CanvasToolDialog } from "../workspace/CanvasToolDialog";
import {
  AssetsNavIcon,
  ConsoleNavIcon,
  DesktopHomeImportFolderIcon,
  HeroCard1GlowA,
  HeroCard1GlowB,
  HeroCard2GlowA,
  HomeCloseIcon,
  HomeHeroPlusIcon,
  HomeMoreIcon,
  HomeSearchIcon,
  HomeShellFilledIcon,
  HomeShellIcon,
  HomeStarFilledIcon,
  HomeStarOutlineIcon,
  ProjectEmptyNodeIcon,
  ProjectsNavIcon,
} from "./DesktopHomeIcons";
import {
  COMPUTER_USE_SELECTOR,
  isDesktopPluginEnabled,
  readDesktopPluginPreferences,
  type HomeComposerSubmitPayload,
} from "./DesktopHomePluginCatalog";
import type { CustomAgentSkill } from "../create/createAgentModel";
import type { DirectorSkill } from "../workspace/directorSkills";
import { DesktopHomeRichComposer, type DesktopHomeRichComposerHandle } from "./DesktopHomeRichComposer";
import { DesktopHomeAssetsView, DesktopHomePluginsView } from "./DesktopHomeSections";
import { DotRippleField } from "./DotRippleField";
import {
  formatHomeProjectDate,
  readFavoriteProjectIds,
  readProjectCovers,
  removeFavoriteProjectId,
  toggleFavoriteProjectId,
  writeProjectCover,
} from "./homeStorage";
import "../workspace/CanvasProjectManager.css";
import "./DesktopHomePage.css";

export type DesktopHomeTab = "home" | "projects" | "assets" | "plugins";

export interface DesktopHomeProjectItem {
  readonly id: string;
  readonly title: string;
  readonly folderId: string | null;
  readonly trashedAt: number | null;
  readonly updatedAt: number;
}

type ProjectFolder = ProjectLibrary["folders"][number];

type HomeDialogEdit =
  | { readonly kind: "rename-folder"; readonly id: string; readonly name: string }
  | { readonly kind: "move"; readonly project: DesktopHomeProjectItem; readonly folderId: string | null }
  | { readonly kind: "remove-folder"; readonly folder: ProjectFolder }
  | { readonly kind: "purge"; readonly project: DesktopHomeProjectItem };

const HERO_LABEL_HOLE = { x: 0, y: 0 } as const;
const ROOT_FOLDER_VALUE = "desktop-home-root-folder";

function ProjectCardCover({
  projectId,
  revision,
  customSrc,
  title,
}: {
  readonly projectId: string;
  readonly revision: number;
  readonly customSrc: string | undefined;
  readonly title: string;
}) {
  const hostRef = useRef<HTMLDivElement>(null);
  const [derivedSrc, setDerivedSrc] = useState<string | null>(null);
  const [failedSrc, setFailedSrc] = useState<string | null>(null);

  useEffect(() => {
    if (customSrc || !hostRef.current) return;
    let alive = true;
    const observer = new IntersectionObserver((entries) => {
      if (!entries.some((entry) => entry.isIntersecting)) return;
      observer.disconnect();
      void canvasDocumentRepository
        .get(projectId)
        .then(({ document }) => {
          if (!alive || !document || typeof document !== "object") return;
          const doc = document as Partial<CanvasDocumentV2>;
          const outputs = Array.isArray(doc.outputNodes) ? doc.outputNodes : [];
          const latestOutput = [...outputs]
            .reverse()
            .find((item) => item?.mediaType === "image" && typeof item.finalPath === "string" && item.finalPath.length > 0);
          if (latestOutput?.finalPath) {
            setDerivedSrc(toMediaSrc(latestOutput.finalPath));
            return;
          }
          const assets = Array.isArray(doc.assetNodes) ? doc.assetNodes : [];
          const latestAsset = [...assets]
            .reverse()
            .find((item) => item?.asset?.kind === "image" && typeof item.asset.previewUrl === "string" && item.asset.previewUrl.length > 0);
          setDerivedSrc(latestAsset?.asset?.previewUrl ?? null);
        })
        .catch(() => {
          if (alive) setDerivedSrc(null);
        });
    });
    observer.observe(hostRef.current);
    return () => {
      alive = false;
      observer.disconnect();
    };
  }, [customSrc, projectId, revision]);

  const src = customSrc ?? derivedSrc;
  const showImage = Boolean(src && src !== failedSrc);

  return (
    <div ref={hostRef} className="desktop-home__project-cover-empty">
      {showImage && src ? (
        <img
          src={src}
          alt={title}
          loading="lazy"
          draggable={false}
          onError={() => setFailedSrc(src)}
        />
      ) : (
        <ProjectEmptyNodeIcon size={32} />
      )}
    </div>
  );
}

function HomeProjectCard({
  project,
  customCover,
  favorited,
  busy,
  canMove,
  onOpen,
  onToggleFavorite,
  onRename,
  onChangeCover,
  onDuplicate,
  onMove,
  onTrash,
}: {
  readonly project: DesktopHomeProjectItem;
  readonly customCover: string | undefined;
  readonly favorited: boolean;
  readonly busy: boolean;
  readonly canMove: boolean;
  readonly onOpen: () => void;
  readonly onToggleFavorite: () => void;
  readonly onRename: (name: string) => Promise<void>;
  readonly onChangeCover: () => void;
  readonly onDuplicate: () => void;
  readonly onMove?: () => void;
  readonly onTrash: () => void;
}) {
  const [renaming, setRenaming] = useState(false);
  const [draftName, setDraftName] = useState(project.title);
  const renameInputRef = useRef<HTMLInputElement>(null);
  const savingRenameRef = useRef(false);

  useEffect(() => {
    if (!renaming) setDraftName(project.title);
  }, [project.title, renaming]);

  useEffect(() => {
    if (!renaming) return;
    const raf = requestAnimationFrame(() => {
      renameInputRef.current?.focus();
      renameInputRef.current?.select();
    });
    return () => cancelAnimationFrame(raf);
  }, [renaming]);

  const commitRename = async () => {
    if (savingRenameRef.current) return;
    const trimmed = draftName.trim();
    if (!trimmed || trimmed === project.title) {
      setRenaming(false);
      setDraftName(project.title);
      return;
    }
    savingRenameRef.current = true;
    try {
      await onRename(trimmed);
      setRenaming(false);
    } finally {
      savingRenameRef.current = false;
    }
  };

  const handleRenameKeyDown = (event: KeyboardEvent<HTMLInputElement>) => {
    if (event.nativeEvent.isComposing || event.keyCode === 229) return;
    event.stopPropagation();
    if (event.key === "Enter") {
      event.preventDefault();
      void commitRename();
    } else if (event.key === "Escape") {
      event.preventDefault();
      setRenaming(false);
      setDraftName(project.title);
    }
  };

  const displayTitle = project.title.trim() || "未命名";
  const dateText = formatHomeProjectDate(project.updatedAt);

  const menuOptions = useMemo(() => {
    const items = [
      { value: "open", label: "打开", icon: <FolderOpen size={15} aria-hidden="true" /> },
      { value: "favorite", label: favorited ? "取消收藏" : "收藏", icon: <Star size={15} aria-hidden="true" /> },
      { value: "rename", label: "重命名", icon: <Pencil size={15} aria-hidden="true" /> },
      ...(isDesktopRuntime() ? [{ value: "cover", label: "修改封面", icon: <ImageIcon size={15} aria-hidden="true" /> }] : []),
      { value: "duplicate", label: "创建副本", icon: <Copy size={15} aria-hidden="true" /> },
      ...(canMove ? [{ value: "move", label: "移动至文件夹", icon: <Folder size={15} aria-hidden="true" /> }] : []),
      { value: "trash", label: "删除项目", icon: <Trash2 size={15} aria-hidden="true" /> },
    ];
    return items;
  }, [canMove, favorited]);

  return (
    <article className="desktop-home__project-card" data-project-card-id={project.id}>
      <div className="desktop-home__project-cover-wrap">
        <button
          type="button"
          className="desktop-home__project-cover-btn"
          data-has-cover={customCover ? "true" : undefined}
          aria-label={`打开项目 ${displayTitle}`}
          disabled={busy}
          onClick={onOpen}
        >
          <ProjectCardCover
            projectId={project.id}
            revision={project.updatedAt}
            customSrc={customCover}
            title={displayTitle}
          />
        </button>
        <button
          type="button"
          className="desktop-home__project-star"
          aria-label={favorited ? `取消收藏 ${displayTitle}` : `收藏 ${displayTitle}`}
          aria-pressed={favorited}
          data-tooltip={favorited ? "取消收藏" : "收藏到侧边栏"}
          disabled={busy}
          onClick={(event) => {
            event.stopPropagation();
            onToggleFavorite();
          }}
        >
          {favorited ? <HomeStarFilledIcon size={14} /> : <HomeStarOutlineIcon size={14} />}
        </button>
      </div>

      <div className="desktop-home__project-footer">
        <div className="desktop-home__project-meta">
          <div className="desktop-home__project-title-row">
            {renaming ? (
              <ImeInput
                ref={renameInputRef}
                className="desktop-home__project-rename-input"
                aria-label="重命名项目"
                maxLength={120}
                value={draftName}
                onValueChange={setDraftName}
                onBlur={() => void commitRename()}
                onKeyDown={handleRenameKeyDown}
              />
            ) : (
              <button
                type="button"
                className="desktop-home__project-title"
                title={displayTitle}
                disabled={busy}
                onClick={onOpen}
                onDoubleClick={(event) => {
                  event.stopPropagation();
                  setRenaming(true);
                }}
              >
                {displayTitle}
              </button>
            )}
          </div>
          <p className="desktop-home__project-date">{dateText}</p>
        </div>

        <div className="desktop-home__project-more-wrap">
          <CanvasSelect
            ariaLabel={`更多操作 ${displayTitle}`}
            value=""
            options={menuOptions}
            className="desktop-home__project-more"
            menuClassName="canvas-projects__menu"
            menuWidth={149}
            triggerValue={{ label: "", icon: <HomeMoreIcon size={16} /> }}
            chevronIcon={false}
            disabled={busy}
            onChange={(value) => {
              if (value === "open") onOpen();
              if (value === "favorite") onToggleFavorite();
              if (value === "rename") setRenaming(true);
              if (value === "cover") onChangeCover();
              if (value === "duplicate") onDuplicate();
              if (value === "move") onMove?.();
              if (value === "trash") onTrash();
            }}
          />
        </div>
      </div>
    </article>
  );
}

function HomeRecycleBinDialog({
  projects,
  covers,
  busy,
  loading,
  error,
  onClose,
  onRefresh,
  onRestore,
  onPurge,
}: {
  readonly projects: readonly DesktopHomeProjectItem[];
  readonly covers: Readonly<Record<string, string>>;
  readonly busy: boolean;
  readonly loading: boolean;
  readonly error: unknown;
  readonly onClose: () => void;
  readonly onRefresh: () => void;
  readonly onRestore: (ids: readonly string[]) => void;
  readonly onPurge: (project: DesktopHomeProjectItem) => void;
}) {
  const titleId = useId();
  const [selected, setSelected] = useState<ReadonlySet<string>>(() => new Set());
  const picked = projects.filter((project) => selected.has(project.id)).map((project) => project.id);
  const all = projects.length > 0 && picked.length === projects.length;
  const { ref, containerProps } = useModalFocusTrap({
    active: true,
    onEscape: () => {
      if (!busy) onClose();
    },
  });

  return createPortal(
    <div
      className="canvas-project-recycle__backdrop"
      onClick={(event) => {
        if (event.target === event.currentTarget && !busy) onClose();
      }}
    >
      <section
        ref={ref}
        {...containerProps}
        className="canvas-project-recycle"
        role="dialog"
        aria-modal="true"
        aria-labelledby={titleId}
        aria-busy={busy || loading || undefined}
      >
        <header>
          <div className="canvas-project-recycle__heading">
            <h2 id={titleId}>回收站</h2>
            <span>查看或恢复已删除的项目</span>
          </div>
          <button
            type="button"
            className="canvas-projects__icon"
            aria-label="关闭回收站"
            disabled={busy}
            onClick={onClose}
          >
            <HomeCloseIcon size={12} />
          </button>
        </header>
        <div className="canvas-project-recycle__body">
          {error != null ? (
            <div className="canvas-project-recycle__error">
              <ErrorAlert error={error} label="回收站操作失败" />
              <button type="button" disabled={busy} onClick={onRefresh}>
                重新读取
              </button>
            </div>
          ) : null}
          {loading ? (
            <p className="canvas-projects__status" role="status">
              正在读取回收站…
            </p>
          ) : projects.length === 0 ? (
            <p className="canvas-projects__status">回收站是空的</p>
          ) : (
            <ul className="canvas-project-recycle__grid">
              {projects.map((project) => (
                <li key={project.id} className="canvas-projects__card">
                  <button
                    type="button"
                    className="canvas-projects__tile"
                    aria-pressed={selected.has(project.id)}
                    aria-label={project.title}
                    disabled={busy}
                    onClick={() =>
                      setSelected((previous) => {
                        const next = new Set(previous);
                        if (!next.delete(project.id)) next.add(project.id);
                        return next;
                      })
                    }
                  >
                    <span className="canvas-projects__cover">
                      <ProjectCardCover
                        projectId={project.id}
                        revision={project.updatedAt}
                        customSrc={covers[project.id]}
                        title={project.title}
                      />
                    </span>
                    <span className="canvas-projects__caption">
                      <strong>{project.title}</strong>
                      <time>{formatHomeProjectDate(project.trashedAt ?? project.updatedAt)}</time>
                    </span>
                  </button>
                  <button
                    type="button"
                    className="canvas-projects__icon canvas-projects__more"
                    disabled={busy}
                    aria-label={`永久删除 ${project.title}`}
                    data-tooltip="永久删除"
                    onClick={() => onPurge(project)}
                  >
                    <Trash2 size={14} aria-hidden="true" />
                  </button>
                </li>
              ))}
            </ul>
          )}
        </div>
        <footer>
          <label>
            <input
              type="checkbox"
              aria-label="全选"
              checked={all}
              disabled={busy || projects.length === 0}
              onChange={() =>
                setSelected(all ? new Set() : new Set(projects.map((project) => project.id)))
              }
            />
            已选择 {picked.length} 项
          </label>
          <button
            type="button"
            data-primary
            disabled={!picked.length || busy}
            onClick={() => onRestore(picked)}
          >
            {busy ? "正在恢复…" : "恢复"}
          </button>
        </footer>
      </section>
    </div>,
    document.body,
  );
}

export interface DesktopHomePageProps {
  readonly activeTab: DesktopHomeTab;
  readonly onTabChange: (tab: DesktopHomeTab) => void;
  readonly covered: boolean;
  readonly catalogRevision: number;
  readonly onOpenProject: (id: string) => Promise<void>;
  readonly onCreateProject: (folderId?: string | null) => Promise<void>;
  readonly onCreateWithLocalFiles: () => Promise<void>;
  readonly onSubmitCreativePrompt: (payload: HomeComposerSubmitPayload) => Promise<void>;
  readonly onDuplicateProject: (project: {
    readonly id: string;
    readonly title: string;
    readonly folderId?: string | null;
  }) => Promise<void>;
  readonly onRenameProject: (id: string, name: string) => Promise<void>;
  readonly onTrashProject: (id: string) => void;
  readonly onRestoredProjects: () => Promise<void>;
  readonly onOpenAssetDrawer: () => void;
  readonly onOpenStudio: () => void;
  readonly onOpenThreeBox: () => void;
  readonly onOpenCanvasTools: () => void;
  readonly onOpenSettings: () => void;
}

export function DesktopHomePage({
  activeTab,
  onTabChange,
  covered,
  catalogRevision,
  onOpenProject,
  onCreateProject,
  onCreateWithLocalFiles,
  onSubmitCreativePrompt,
  onDuplicateProject,
  onRenameProject,
  onTrashProject,
  onRestoredProjects,
  onOpenAssetDrawer,
  onOpenStudio,
  onOpenThreeBox,
  onOpenCanvasTools,
  onOpenSettings,
}: DesktopHomePageProps) {
  const [library, setLibrary] = useState<ProjectLibrary | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<unknown>(null);
  const [busy, setBusy] = useState(false);
  const [creatingCanvas, setCreatingCanvas] = useState(false);
  const [importingLocal, setImportingLocal] = useState(false);

  const [submittingPrompt, setSubmittingPrompt] = useState(false);
  const composerRef = useRef<DesktopHomeRichComposerHandle>(null);
  const pendingPluginInsertRef = useRef<{ readonly selector: string; readonly prompt?: string } | null>(null);
  const pendingSkillInsertRef = useRef<DirectorSkill | null>(null);
  const pluginPrefs = readDesktopPluginPreferences();
  const computerUseReady = isDesktopPluginEnabled(COMPUTER_USE_SELECTOR, pluginPrefs);

  const [search, setSearch] = useState("");
  const [folderId, setFolderId] = useState<string | null>(null);
  const [trashOpen, setTrashOpen] = useState(false);
  const [edit, setEdit] = useState<HomeDialogEdit | null>(null);
  const [covers, setCovers] = useState(readProjectCovers);
  const [favoriteIds, setFavoriteIds] = useState<readonly string[]>(readFavoriteProjectIds);

  const requestIdRef = useRef(0);
  const operationRef = useRef(false);

  const reload = useCallback(async () => {
    const id = ++requestIdRef.current;
    setLoading(true);
    try {
      let next: ProjectLibrary;
      if (isDesktopRuntime()) {
        next = await canvasProjectClient.list();
      } else {
        const records = await canvasDocumentRepository.list();
        next = {
          folders: [],
          projects: records.map((record) => ({
            id: record.id,
            title: record.title,
            folderId: null,
            trashedAt: null,
            updatedAt: record.updatedAt,
          })),
        };
      }
      if (id === requestIdRef.current) {
        setLibrary(next);
        setError(null);
      }
    } catch (failure) {
      if (id === requestIdRef.current) setError(failure);
    } finally {
      if (id === requestIdRef.current) setLoading(false);
    }
  }, []);

  useEffect(() => {
    if (!covered) void reload();
    return () => {
      requestIdRef.current += 1;
    };
  }, [covered, catalogRevision, reload]);

  useEffect(() => {
    if (covered) return;
    return subscribeBackendEvent(
      CANVAS_DOCUMENT_CHANGED_EVENT,
      canvasDocumentChangedEventSchema,
      () => {
        void reload();
      },
    );
  }, [covered, reload]);

  const runAction = async (action: () => Promise<void>, refresh = true) => {
    if (operationRef.current) return;
    operationRef.current = true;
    setBusy(true);
    try {
      await action();
      setEdit(null);
    } catch (failure) {
      toast.error("操作失败", { description: backendErrorMessage(failure) });
    } finally {
      if (refresh) await reload();
      operationRef.current = false;
      setBusy(false);
    }
  };

  const folders = library?.folders ?? [];
  const activeProjects = useMemo(
    () =>
      [...(library?.projects ?? [])]
        .filter((project) => project.trashedAt === null)
        .sort((a, b) => b.updatedAt - a.updatedAt),
    [library?.projects],
  );
  const recycledProjects = useMemo(
    () =>
      [...(library?.projects ?? [])]
        .filter((project) => project.trashedAt !== null)
        .sort((a, b) => (b.trashedAt ?? b.updatedAt) - (a.trashedAt ?? a.updatedAt)),
    [library?.projects],
  );

  const favoriteProjects = useMemo(() => {
    const map = new Map(activeProjects.map((project) => [project.id, project]));
    return favoriteIds
      .map((id) => map.get(id))
      .filter((item): item is DesktopHomeProjectItem => item !== undefined);
  }, [activeProjects, favoriteIds]);

  const favoriteSet = useMemo(() => new Set(favoriteIds), [favoriteIds]);

  const query = search.trim().toLocaleLowerCase();
  const filteredRecent = useMemo(
    () =>
      query
        ? activeProjects.filter((project) =>
            (project.title.trim() || "未命名").toLocaleLowerCase().includes(query),
          )
        : activeProjects,
    [activeProjects, query],
  );

  const currentFolder = folders.find((item) => item.id === folderId) ?? null;
  const shownFolders = useMemo(
    () =>
      currentFolder
        ? []
        : folders.filter((item) => !query || item.name.toLocaleLowerCase().includes(query)),
    [currentFolder, folders, query],
  );
  const shownFolderProjects = useMemo(
    () =>
      activeProjects.filter((project) => {
        const matchesQuery = !query || (project.title.trim() || "未命名").toLocaleLowerCase().includes(query);
        if (!matchesQuery) return false;
        if (currentFolder) return project.folderId === currentFolder.id;
        return query ? true : project.folderId === null;
      }),
    [activeProjects, currentFolder, query],
  );

  const handleToggleFavorite = (project: DesktopHomeProjectItem) => {
    const result = toggleFavoriteProjectId(project.id);
    setFavoriteIds(result.ids);
    toast.success(result.favorited ? "已收藏到侧边栏" : "已取消收藏");
  };

  const handleCreateBlank = () => {
    if (busy || creatingCanvas) return;
    setCreatingCanvas(true);
    void onCreateProject(null)
      .catch((failure) => {
        toast.error("新建画布失败", { description: backendErrorMessage(failure) });
      })
      .finally(() => {
        setCreatingCanvas(false);
      });
  };

  const handleImportLocal = () => {
    if (busy || importingLocal) return;
    setImportingLocal(true);
    void onCreateWithLocalFiles()
      .catch((failure) => {
        toast.error("导入本地文件失败", { description: backendErrorMessage(failure) });
      })
      .finally(() => {
        setImportingLocal(false);
      });
  };

  useEffect(() => {
    if (activeTab !== "home" || (!pendingPluginInsertRef.current && !pendingSkillInsertRef.current)) return;
    const pendingPlugin = pendingPluginInsertRef.current;
    const pendingSkill = pendingSkillInsertRef.current;
    pendingPluginInsertRef.current = null;
    pendingSkillInsertRef.current = null;
    const frame = requestAnimationFrame(() => {
      if (pendingPlugin) composerRef.current?.insertPluginBySelector(pendingPlugin.selector, pendingPlugin.prompt);
      if (pendingSkill) composerRef.current?.insertSkill(pendingSkill);
    });
    return () => cancelAnimationFrame(frame);
  }, [activeTab]);

  const handleStartSkillAssistant = (prompt?: string, editSkill?: CustomAgentSkill) => {
    void handleSubmitPrompt({
      prompt: prompt ?? (editSkill ? `请帮我优化和修改技能「${editSkill.name}」。` : ""),
      attachments: [],
      localFilePaths: [],
      skill: editSkill ? { ...editSkill, source: "library" } : null,
      plugins: [],
      autoSend: false,
      computerUseWelcome: false,
      skillAssistant: true,
      ...(editSkill ? { editSkill } : {}),
    });
  };

  const handleSubmitPrompt = async (payload: HomeComposerSubmitPayload) => {
    if (busy || submittingPrompt) return;
    setSubmittingPrompt(true);
    try {
      await onSubmitCreativePrompt(payload);
    } catch (failure) {
      toast.error("发起创作失败", { description: backendErrorMessage(failure) });
      throw failure;
    } finally {
      setSubmittingPrompt(false);
    }
  };

  const handleChangeCover = (id: string) =>
    void runAction(async () => {
      const [path] = await pickLocalMediaFiles(["image"], { multiple: false, title: "选择项目封面" });
      if (!path) return;
      const record = await localBase64AssetClient.importAsset({ localPath: path });
      setCovers(writeProjectCover(id, record.previewUrl));
    }, false);

  const handleProjectAction = (action: ProjectAction) =>
    void runAction(() => canvasProjectClient.change(action));

  const handleCreateFolder = () => {
    const names = new Set(folders.map((item) => item.name));
    let name = "未命名文件夹";
    for (let index = 2; names.has(name); index += 1) name = `未命名文件夹 ${index}`;
    handleProjectAction({ kind: "create_folder", name });
  };

  const handleRestoreProjects = (ids: readonly string[]) =>
    void runAction(async () => {
      const results = await Promise.allSettled(
        ids.map((id) => canvasProjectClient.change({ kind: "restore", canvasId: id })),
      );
      if (results.some((result) => result.status === "fulfilled")) await onRestoredProjects();
      const failed = results.filter((result) => result.status === "rejected");
      if (failed.length) {
        throw new Error(
          `有 ${failed.length} 个项目恢复失败。${failed.map((item) => backendErrorMessage(item.reason)).join(" ")}`,
        );
      }
    });

  const navItems: readonly {
    readonly key: DesktopHomeTab;
    readonly label: string;
    readonly renderIcon: (active: boolean) => ReactNode;
  }[] = [
    {
      key: "home",
      label: "首页",
      renderIcon: (active) => (active ? <HomeShellFilledIcon size={20} /> : <HomeShellIcon size={20} />),
    },
    {
      key: "projects",
      label: "项目",
      renderIcon: (active) => <ProjectsNavIcon size={20} filled={active} />,
    },
    {
      key: "assets",
      label: "资产",
      renderIcon: (active) => <AssetsNavIcon size={20} filled={active} />,
    },
    {
      key: "plugins",
      label: "插件扩展",
      renderIcon: (active) => <ConsoleNavIcon size={20} filled={active} />,
    },
  ];

  const dialogTitle =
    edit?.kind === "rename-folder"
      ? "重命名文件夹"
      : edit?.kind === "move"
        ? "移动至文件夹"
        : edit?.kind === "remove-folder"
          ? "删除文件夹"
          : edit?.kind === "purge"
            ? "永久删除项目"
            : "";

  return (
    <div
      className="desktop-home"
      data-desktop-home-shell=""
      inert={covered || trashOpen || edit !== null}
    >
      <aside className="desktop-home__sidebar" aria-label="桌面端导航">
        <div className="desktop-home__sidebar-inner">
          <div className="desktop-home__sidebar-scroll">
            <nav className="desktop-home__nav" aria-label="主导航">
              {navItems.map((item) => {
                const active = activeTab === item.key;
                return (
                  <button
                    key={item.key}
                    type="button"
                    className="desktop-home__nav-item"
                    aria-current={active ? "page" : undefined}
                    onClick={() => {
                      onTabChange(item.key);
                      if (item.key === "projects") setFolderId(null);
                    }}
                  >
                    <span className="desktop-home__nav-icon">{item.renderIcon(active)}</span>
                    <span className="desktop-home__nav-label">{item.label}</span>
                  </button>
                );
              })}
            </nav>

            {favoriteProjects.length > 0 ? (
              <section className="desktop-home__favorites" aria-label="收藏项目">
                <div className="desktop-home__section-caption">收藏项目</div>
                <div className="desktop-home__favorites-list">
                  {favoriteProjects.map((project) => (
                    <button
                      key={project.id}
                      type="button"
                      className="desktop-home__favorite-row"
                      disabled={busy}
                      onClick={() => void runAction(() => onOpenProject(project.id), false)}
                    >
                      <HomeStarFilledIcon size={13} style={{ color: "#FFC65D", flexShrink: 0 }} />
                      <span>{project.title.trim() || "未命名"}</span>
                    </button>
                  ))}
                </div>
              </section>
            ) : null}
          </div>
        </div>
      </aside>

      <main className="desktop-home__main">
        <div className="desktop-home__container">
          <div className="desktop-home__content">
            {activeTab === "home" ? (
              <>
                <section className="desktop-home__hero" aria-label="快速开始创作">
                  <button
                    type="button"
                    className="desktop-home__hero-card desktop-home__hero-card--create"
                    data-desktop-entry-card="create_new"
                    aria-busy={creatingCanvas || undefined}
                    disabled={creatingCanvas || busy}
                    onClick={handleCreateBlank}
                  >
                    <HeroCard1GlowA
                      className="desktop-home__hero-glow"
                      style={{ left: -188, top: -28 }}
                    />
                    <HeroCard1GlowB
                      className="desktop-home__hero-glow"
                      style={{ right: -450, top: 10 }}
                    />
                    <DotRippleField labelHole={HERO_LABEL_HOLE} />
                    <span className="desktop-home__hero-stack">
                      <span className="desktop-home__plus-tile" aria-hidden="true">
                        {creatingCanvas ? (
                          <span className="desktop-home__spinner" />
                        ) : (
                          <HomeHeroPlusIcon width={19.17} height={19.17} />
                        )}
                      </span>
                      <span className="desktop-home__hero-label">新建画布创作</span>
                    </span>
                  </button>

                  <button
                    type="button"
                    className="desktop-home__hero-card desktop-home__hero-card--import"
                    data-desktop-entry-card="local_file_import"
                    aria-busy={importingLocal || undefined}
                    disabled={importingLocal || busy}
                    onClick={handleImportLocal}
                  >
                    <HeroCard2GlowA
                      className="desktop-home__hero-glow"
                      style={{ left: -177, top: 26 }}
                    />
                    <DotRippleField labelHole={HERO_LABEL_HOLE} />
                    <span className="desktop-home__hero-stack">
                      <span className="desktop-home__folder-tile" aria-hidden="true">
                        <DesktopHomeImportFolderIcon />
                      </span>
                      <span className="desktop-home__hero-label">导入本地文件创作</span>
                    </span>
                  </button>
                </section>

                <section
                  className="desktop-home__agent"
                  data-desktop-home-agent=""
                  aria-label="Agent 创作"
                >
                  <DesktopHomeRichComposer
                    ref={composerRef}
                    disabled={busy}
                    submitting={submittingPrompt}
                    computerUseReady={computerUseReady}
                    pluginPrefs={pluginPrefs}
                    onSubmit={handleSubmitPrompt}
                    onManagePlugins={() => onTabChange("plugins")}
                    onStartSkillAssistant={handleStartSkillAssistant}
                  />
                </section>

                <section className="desktop-home__recent" data-desktop-recent-projects="">
                  <div className="desktop-home__recent-header">
                    <h2 className="desktop-home__recent-title">最近项目</h2>
                    <div className="desktop-home__search">
                      <HomeSearchIcon size={14} />
                      <ImeInput
                        type="search"
                        data-desktop-recent-search=""
                        className="desktop-home__search-input"
                        placeholder="搜索项目"
                        aria-label="搜索项目"
                        value={search}
                        onValueChange={setSearch}
                      />
                      {search ? (
                        <button
                          type="button"
                          className="desktop-home__search-clear"
                          aria-label="清空搜索"
                          onClick={() => setSearch("")}
                        >
                          <HomeCloseIcon size={10} />
                        </button>
                      ) : null}
                    </div>
                  </div>

                  {error != null ? (
                    <div className="desktop-home__error" role="alert">
                      <span>项目列表加载失败</span>
                      <button type="button" onClick={() => void reload()}>
                        重试
                      </button>
                    </div>
                  ) : loading && !library ? (
                    <div className="desktop-home__grid" data-desktop-recent-grid="">
                      {Array.from({ length: 8 }, (_, index) => (
                        <div key={index} className="desktop-home__skeleton-card" aria-hidden="true">
                          <div className="desktop-home__skeleton-cover" />
                          <div className="desktop-home__skeleton-lines">
                            <div className="desktop-home__skeleton-line" style={{ width: 96, height: 16, marginBottom: 6 }} />
                            <div className="desktop-home__skeleton-line" style={{ width: 64, height: 12 }} />
                          </div>
                        </div>
                      ))}
                    </div>
                  ) : filteredRecent.length === 0 ? (
                    <div className="desktop-home__empty" role="status">
                      {query ? "未找到匹配结果" : "暂无项目，点击上方「新建画布创作」开始创作"}
                    </div>
                  ) : (
                    <div className="desktop-home__grid" data-desktop-recent-grid="">
                      {filteredRecent.map((project) => (
                        <HomeProjectCard
                          key={project.id}
                          project={project}
                          customCover={covers[project.id]}
                          favorited={favoriteSet.has(project.id)}
                          busy={busy}
                          canMove={isDesktopRuntime() && folders.length > 0}
                          onOpen={() => void runAction(() => onOpenProject(project.id), false)}
                          onToggleFavorite={() => handleToggleFavorite(project)}
                          onRename={(name) => runAction(() => onRenameProject(project.id, name))}
                          onChangeCover={() => handleChangeCover(project.id)}
                          onDuplicate={() => void runAction(() => onDuplicateProject(project))}
                          onMove={() => setEdit({ kind: "move", project, folderId: project.folderId })}
                          onTrash={() => onTrashProject(project.id)}
                        />
                      ))}
                    </div>
                  )}
                </section>
              </>
            ) : activeTab === "projects" ? (
              <section className="desktop-home__recent" aria-label="全部项目">
                <div className="desktop-home__subview-header">
                  <div className="desktop-home__subview-heading">
                    {currentFolder ? (
                      <>
                        <button
                          type="button"
                          className="desktop-home__action-btn"
                          disabled={busy}
                          onClick={() => {
                            setFolderId(null);
                            setSearch("");
                          }}
                        >
                          全部项目
                        </button>
                        <span aria-hidden="true" style={{ color: "var(--home-text-tertiary)" }}>/</span>
                        <h1>{currentFolder.name}</h1>
                      </>
                    ) : (
                      <h1>全部项目</h1>
                    )}
                  </div>

                  <div className="desktop-home__subview-actions">
                    <div className="desktop-home__search">
                      <HomeSearchIcon size={14} />
                      <ImeInput
                        type="search"
                        className="desktop-home__search-input"
                        placeholder="搜索项目"
                        aria-label="搜索项目"
                        value={search}
                        onValueChange={setSearch}
                      />
                      {search ? (
                        <button
                          type="button"
                          className="desktop-home__search-clear"
                          aria-label="清空搜索"
                          onClick={() => setSearch("")}
                        >
                          <HomeCloseIcon size={10} />
                        </button>
                      ) : null}
                    </div>

                    {isDesktopRuntime() ? (
                      <>
                        <button
                          type="button"
                          className="desktop-home__action-btn"
                          disabled={busy}
                          onClick={() => {
                            setTrashOpen(true);
                            void reload();
                          }}
                        >
                          <RotateCcw size={14} aria-hidden="true" />
                          回收站{recycledProjects.length > 0 ? ` (${recycledProjects.length})` : ""}
                        </button>
                        {!currentFolder && !query ? (
                          <button
                            type="button"
                            className="desktop-home__action-btn"
                            disabled={busy || loading}
                            onClick={handleCreateFolder}
                          >
                            <FolderPlus size={14} aria-hidden="true" />
                            新建文件夹
                          </button>
                        ) : null}
                      </>
                    ) : null}

                    {currentFolder ? (
                      <button
                        type="button"
                        className="desktop-home__action-btn desktop-home__action-btn--primary"
                        disabled={busy || creatingCanvas}
                        onClick={() => void runAction(() => onCreateProject(currentFolder.id), false)}
                      >
                        新建项目
                      </button>
                    ) : null}
                  </div>
                </div>

                {error != null ? (
                  <div className="desktop-home__error" role="alert">
                    <ErrorAlert error={error} label="项目列表读取失败" />
                    <button type="button" onClick={() => void reload()}>
                      重试
                    </button>
                  </div>
                ) : (
                  <div className="desktop-home__grid desktop-home__grid--projects">
                    {!query ? (
                      <article className="desktop-home__create-project">
                        <button
                          type="button"
                          className="desktop-home__create-project-cover"
                          disabled={busy || creatingCanvas}
                          onClick={() => void runAction(() => onCreateProject(currentFolder?.id ?? null), false)}
                        >
                          <HomeHeroPlusIcon width={20} height={20} aria-hidden="true" />
                          <span>开始创作</span>
                        </button>
                        <p className="desktop-home__create-project-caption">创建新的视频项目</p>
                      </article>
                    ) : null}
                    {shownFolders.map((folderItem) => {
                      const count = activeProjects.filter((project) => project.folderId === folderItem.id).length;
                      return (
                        <article key={folderItem.id} className="desktop-home__project-card">
                          <div className="desktop-home__project-cover-wrap">
                            <button
                              type="button"
                              className="desktop-home__project-cover-btn"
                              aria-label={`打开文件夹 ${folderItem.name}`}
                              disabled={busy}
                              onClick={() => {
                                setFolderId(folderItem.id);
                                setSearch("");
                              }}
                            >
                              {covers[folderItem.id] ? (
                                <img src={covers[folderItem.id]} alt={folderItem.name} draggable={false} />
                              ) : (
                                <div className="desktop-home__folder-cover">
                                  <Folder size={48} strokeWidth={1.35} aria-hidden="true" />
                                </div>
                              )}
                            </button>
                          </div>
                          <div className="desktop-home__project-footer">
                            <div className="desktop-home__project-meta">
                              <div className="desktop-home__project-title-row">
                                <button
                                  type="button"
                                  className="desktop-home__project-title"
                                  onClick={() => {
                                    setFolderId(folderItem.id);
                                    setSearch("");
                                  }}
                                >
                                  {folderItem.name}
                                </button>
                              </div>
                              <p className="desktop-home__project-date">{count} 个项目</p>
                            </div>
                            <div className="desktop-home__project-more-wrap">
                              <CanvasSelect
                                ariaLabel={`文件夹操作 ${folderItem.name}`}
                                value=""
                                className="desktop-home__project-more"
                                menuClassName="canvas-projects__menu"
                                menuWidth={149}
                                triggerValue={{ label: "", icon: <HomeMoreIcon size={16} /> }}
                                chevronIcon={false}
                                disabled={busy}
                                options={[
                                  { value: "open", label: "打开", icon: <FolderOpen size={15} aria-hidden="true" /> },
                                  { value: "rename", label: "重命名", icon: <Pencil size={15} aria-hidden="true" /> },
                                  { value: "cover", label: "更换封面", icon: <ImageIcon size={15} aria-hidden="true" /> },
                                  { value: "remove", label: "删除文件夹", icon: <Trash2 size={15} aria-hidden="true" /> },
                                ]}
                                onChange={(value) => {
                                  if (value === "open") {
                                    setFolderId(folderItem.id);
                                    setSearch("");
                                  }
                                  if (value === "rename") {
                                    setEdit({ kind: "rename-folder", id: folderItem.id, name: folderItem.name });
                                  }
                                  if (value === "cover") handleChangeCover(folderItem.id);
                                  if (value === "remove") {
                                    setEdit({ kind: "remove-folder", folder: folderItem });
                                  }
                                }}
                              />
                            </div>
                          </div>
                        </article>
                      );
                    })}

                    {shownFolderProjects.map((project) => (
                      <HomeProjectCard
                        key={project.id}
                        project={project}
                        customCover={covers[project.id]}
                        favorited={favoriteSet.has(project.id)}
                        busy={busy}
                        canMove={isDesktopRuntime() && folders.length > 0}
                        onOpen={() => void runAction(() => onOpenProject(project.id), false)}
                        onToggleFavorite={() => handleToggleFavorite(project)}
                        onRename={(name) => runAction(() => onRenameProject(project.id, name))}
                        onChangeCover={() => handleChangeCover(project.id)}
                        onDuplicate={() => void runAction(() => onDuplicateProject(project))}
                        onMove={() => setEdit({ kind: "move", project, folderId: project.folderId })}
                        onTrash={() => onTrashProject(project.id)}
                      />
                    ))}
                  </div>
                )}

                {!loading && shownFolders.length === 0 && shownFolderProjects.length === 0 ? (
                  <div className="desktop-home__empty" role="status">
                    {query ? "未找到匹配结果" : "暂无项目"}
                  </div>
                ) : null}
              </section>
            ) : activeTab === "assets" ? (
              <DesktopHomeAssetsView onOpenAssetDrawer={onOpenAssetDrawer} />
            ) : (
              <DesktopHomePluginsView
                onOpenStudio={onOpenStudio}
                onOpenThreeBox={onOpenThreeBox}
                onOpenCanvasTools={onOpenCanvasTools}
                onOpenSettings={onOpenSettings}
                onUsePluginInComposer={(selector, prompt) => {
                  pendingPluginInsertRef.current = prompt ? { selector, prompt } : { selector };
                  onTabChange("home");
                }}
                onUseSkillInComposer={(skill) => {
                  pendingSkillInsertRef.current = skill;
                  onTabChange("home");
                }}
                onStartSkillAssistant={handleStartSkillAssistant}
              />
            )}
          </div>
        </div>
      </main>

      {trashOpen ? (
        <HomeRecycleBinDialog
          projects={recycledProjects}
          covers={covers}
          busy={busy}
          loading={loading}
          error={edit ? null : error}
          onClose={() => setTrashOpen(false)}
          onRefresh={() => void reload()}
          onRestore={handleRestoreProjects}
          onPurge={(project) => setEdit({ kind: "purge", project })}
        />
      ) : null}

      {edit ? (
        <CanvasToolDialog title={dialogTitle} busy={busy} onClose={() => setEdit(null)}>
          {edit.kind === "rename-folder" ? (
            <form
              className="canvas-tool-stack"
              onSubmit={(event) => {
                event.preventDefault();
                const name = edit.name.trim();
                if (!name) return;
                handleProjectAction({ kind: "rename_folder", folderId: edit.id, name });
              }}
            >
              <ImeInput
                aria-label="文件夹名称"
                maxLength={80}
                value={edit.name}
                onValueChange={(name) => setEdit({ ...edit, name })}
                disabled={busy}
              />
              <div className="canvas-tool-actions">
                <button type="button" disabled={busy} onClick={() => setEdit(null)}>
                  取消
                </button>
                <button type="submit" data-primary disabled={busy || !edit.name.trim()}>
                  保存
                </button>
              </div>
            </form>
          ) : edit.kind === "move" ? (
            <form
              className="canvas-tool-stack"
              onSubmit={(event) => {
                event.preventDefault();
                handleProjectAction({
                  kind: "move",
                  canvasId: edit.project.id,
                  folderId: edit.folderId,
                });
              }}
            >
              <CanvasSelect
                ariaLabel="目标文件夹"
                value={edit.folderId ?? ROOT_FOLDER_VALUE}
                disabled={busy}
                options={[
                  { value: ROOT_FOLDER_VALUE, label: "全部项目" },
                  ...folders.map((item) => ({ value: item.id, label: item.name })),
                ]}
                onChange={(value) =>
                  setEdit({ ...edit, folderId: value === ROOT_FOLDER_VALUE ? null : value })
                }
              />
              <div className="canvas-tool-actions">
                <button type="button" disabled={busy} onClick={() => setEdit(null)}>
                  取消
                </button>
                <button
                  type="submit"
                  data-primary
                  disabled={busy || edit.folderId === edit.project.folderId}
                >
                  移动
                </button>
              </div>
            </form>
          ) : (
            <div className="canvas-tool-stack">
              <p>
                {edit.kind === "purge"
                  ? `永久删除「${edit.project.title}」？此操作无法撤销。`
                  : `删除「${edit.folder.name}」后，其中的项目将移至根目录。`}
              </p>
              <div className="canvas-tool-actions">
                <button type="button" disabled={busy} onClick={() => setEdit(null)}>
                  取消
                </button>
                <button
                  type="button"
                  data-danger
                  disabled={busy}
                  onClick={() => {
                    if (edit.kind === "purge") {
                      void runAction(async () => {
                        await canvasProjectClient.change({ kind: "purge", canvasId: edit.project.id });
                        setCovers(writeProjectCover(edit.project.id, null));
                        setFavoriteIds(removeFavoriteProjectId(edit.project.id));
                      });
                    } else {
                      void runAction(async () => {
                        await canvasProjectClient.change({
                          kind: "remove_folder",
                          folderId: edit.folder.id,
                        });
                        setCovers(writeProjectCover(edit.folder.id, null));
                        if (folderId === edit.folder.id) setFolderId(null);
                      });
                    }
                  }}
                >
                  删除
                </button>
              </div>
            </div>
          )}
        </CanvasToolDialog>
      ) : null}
    </div>
  );
}
