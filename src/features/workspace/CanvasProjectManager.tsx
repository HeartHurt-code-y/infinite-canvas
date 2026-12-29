import { useCallback, useEffect, useId, useRef, useState, type ReactNode } from "react";
import { createPortal } from "react-dom";
import {
  BookOpen, Box, Copy, Ellipsis, Folder, FolderOpen,
  Image, Pencil, Sparkles, TerminalSquare, Trash2,
} from "lucide-react";
import { CanvasSelect } from "../../components/CanvasSelect";
import { ErrorAlert } from "../../components/ErrorAlert";
import { ImeInput } from "../../components/ImeTextField";
import { useModalFocusTrap } from "../../components/useModalFocusTrap";
import { backendErrorMessage, localBase64AssetClient, pickLocalMediaFiles, toMediaSrc } from "../../lib/backend";
import { canvasDocumentRepository } from "../canvas/canvasDocumentRepository";
import { canvasProjectClient, type ProjectAction, type ProjectLibrary } from "../canvas/canvasProjects";
import type { CanvasDocumentV2 } from "../canvas/canvasStore";
import { CanvasToolDialog } from "./CanvasToolDialog";
import { CanvasProjectExamples } from "./CanvasProjectExamples";
import { LibTVMediaIcon } from "./LibTVMediaIcon";
import type { CanvasProjectExample } from "./canvasProjectExampleData";
import "./CanvasProjectManager.css";

export type CanvasProjectSection = "projects" | "examples";
type Project = ProjectLibrary["projects"][number];
type ProjectFolder = ProjectLibrary["folders"][number];
type ProjectEdit =
  | { kind: "rename-project" | "rename-folder"; id: string; name: string }
  | { kind: "move"; project: Project; folderId: string | null }
  | { kind: "remove-folder"; folder: ProjectFolder }
  | { kind: "purge"; project: Project };

const dateFormat = new Intl.DateTimeFormat("sv-SE", { year: "numeric", month: "2-digit", day: "2-digit" });
const COVER_STORAGE_KEY = "infinite-canvas:project-covers:v1";
const NO_FOLDER = "canvas-project-root";

function readCovers(): Readonly<Record<string, string>> {
  try {
    const stored: unknown = JSON.parse(localStorage.getItem(COVER_STORAGE_KEY) ?? "{}");
    if (stored && typeof stored === "object" && !Array.isArray(stored)) {
      return Object.fromEntries(Object.entries(stored).filter((entry): entry is [string, string] =>
        typeof entry[1] === "string",
      ));
    }
  } catch {
    // A damaged UI preference should not prevent the project catalog from opening.
  }
  return {};
}

function writeCover(id: string, src: string | null) {
  const next = { ...readCovers() };
  if (src === null) delete next[id];
  else next[id] = src;
  localStorage.setItem(COVER_STORAGE_KEY, JSON.stringify(next));
  return next;
}

function ProjectCover({ folder, projectId, revision, customSrc }: {
  readonly folder?: boolean;
  readonly projectId?: string;
  readonly revision?: number;
  readonly customSrc: string | undefined;
}) {
  const coverRef = useRef<HTMLSpanElement>(null);
  const [generatedSrc, setGeneratedSrc] = useState<string | null>(null);
  const [failedSrc, setFailedSrc] = useState<string | null>(null);
  useEffect(() => {
    if (!projectId || customSrc || !coverRef.current) return;
    let current = true;
    const observer = new IntersectionObserver(entries => {
      if (!entries.some(entry => entry.isIntersecting)) return;
      observer.disconnect();
      void canvasDocumentRepository.get(projectId).then(({ document }) => {
        if (!current || !document || typeof document !== "object") return;
        const output = (document as Partial<CanvasDocumentV2>).outputNodes;
        const image = Array.isArray(output)
          ? [...output].reverse().find(item => item?.mediaType === "image" && typeof item.finalPath === "string" && item.finalPath.length > 0)
          : undefined;
        setGeneratedSrc(image?.finalPath ? toMediaSrc(image.finalPath) : null);
      }).catch(() => { if (current) setGeneratedSrc(null); });
    });
    observer.observe(coverRef.current);
    return () => { current = false; observer.disconnect(); };
  }, [customSrc, projectId, revision]);
  const src = customSrc ?? generatedSrc;
  return <span ref={coverRef} className="canvas-projects__cover" data-folder={folder || undefined}>
    {src && src !== failedSrc ? <img src={src} alt="" loading="lazy" draggable={false}
      onError={() => setFailedSrc(src)} /> : folder ? <Folder size={56} strokeWidth={1.4} aria-hidden />
      : <Image size={48} strokeWidth={1.8} aria-hidden />}
  </span>;
}

function ProjectRecycleBin({ projects, covers, busy, error, loading, onClose, onRefresh, onRestore, onPurge }: {
  readonly projects: readonly Project[];
  readonly covers: Readonly<Record<string, string>>;
  readonly busy: boolean;
  readonly error: unknown;
  readonly loading: boolean;
  readonly onClose: () => void;
  readonly onRefresh: () => void;
  readonly onRestore: (ids: readonly string[]) => void;
  readonly onPurge: (project: Project) => void;
}) {
  const titleId = useId();
  const [selected, setSelected] = useState<ReadonlySet<string>>(() => new Set());
  const picked = projects.filter(project => selected.has(project.id)).map(project => project.id);
  const all = projects.length > 0 && picked.length === projects.length;
  const { ref, containerProps } = useModalFocusTrap({ active: true, onEscape: () => { if (!busy) onClose(); } });
  return createPortal(<div className="canvas-project-recycle__backdrop" onClick={event => {
    if (event.target === event.currentTarget && !busy) onClose();
  }}>
    <section ref={ref} {...containerProps} className="canvas-project-recycle" role="dialog" aria-modal="true"
      aria-labelledby={titleId} aria-busy={busy || loading || undefined}>
      <header>
        <div className="canvas-project-recycle__heading">
          <h2 id={titleId}>回收站</h2>
          <span>查看或恢复已删除的项目</span>
        </div>
        <button type="button" className="canvas-projects__icon" aria-label="关闭回收站" disabled={busy} onClick={onClose}>
          <LibTVMediaIcon name="library-q4-close" />
        </button>
      </header>
      <div className="canvas-project-recycle__body">
        {error != null ? <div className="canvas-project-recycle__error">
          <ErrorAlert error={error} label="回收站操作失败" />
          <button type="button" disabled={busy} onClick={onRefresh}>重新读取</button>
        </div> : null}
        {loading ? <p className="canvas-projects__status" role="status">正在读取回收站…</p> : !projects.length
          ? <p className="canvas-projects__status">回收站是空的</p>
          : <ul className="canvas-project-recycle__grid">
            {projects.map(project => <li key={project.id} className="canvas-projects__card">
              <button type="button" className="canvas-projects__tile" aria-pressed={selected.has(project.id)}
                aria-label={project.title} disabled={busy} onClick={() => setSelected(previous => {
                  const next = new Set(previous);
                  if (!next.delete(project.id)) next.add(project.id);
                  return next;
                })}>
                <ProjectCover projectId={project.id} revision={project.updatedAt} customSrc={covers[project.id]} />
                <span className="canvas-projects__caption"><strong>{project.title}</strong>
                  <time>{dateFormat.format(project.trashedAt ?? project.updatedAt)}</time></span>
              </button>
              <button type="button" className="canvas-projects__icon canvas-projects__more" disabled={busy}
                aria-label={"永久删除 " + project.title} data-tooltip="永久删除" onClick={() => onPurge(project)}>
                <Trash2 size={14} aria-hidden />
              </button>
            </li>)}
          </ul>}
      </div>
      <footer>
        <label><input type="checkbox" aria-label="全选" checked={all} disabled={busy || projects.length === 0}
          onChange={() => setSelected(all ? new Set() : new Set(projects.map(project => project.id)))} />
          已选择 {picked.length} 项</label>
        <button type="button" data-primary disabled={!picked.length || busy}
          onClick={() => onRestore(picked)}>{busy ? "正在恢复…" : "恢复"}</button>
      </footer>
    </section>
  </div>, document.body);
}

export function CanvasProjectManager({
  initialSection, covered, onClose, onOpen, onCreate, onCopyExample, onDuplicate, onRename, onTrash, onRestored,
  onOpenAssets, onOpenStudio, onOpenThreeBox, onOpenTools,
}: {
  readonly initialSection: CanvasProjectSection;
  readonly covered: boolean;
  readonly onCopyExample: (example: CanvasProjectExample) => Promise<void>;
  readonly onClose: () => void;
  readonly onOpen: (id: string) => Promise<void>;
  readonly onCreate: (folderId: string | null) => Promise<void>;
  readonly onDuplicate: (project: Project) => Promise<void>;
  readonly onRename: (id: string, name: string) => Promise<void>;
  readonly onTrash: (id: string) => void;
  readonly onRestored: () => Promise<void>;
  readonly onOpenAssets: () => void;
  readonly onOpenStudio: () => void;
  readonly onOpenThreeBox: () => void;
  readonly onOpenTools: () => void;
}) {
  const [library, setLibrary] = useState<ProjectLibrary | null>(null);
  const [folderId, setFolderId] = useState<string | null>(null);
  const [section, setSection] = useState(initialSection);
  const [trash, setTrash] = useState(false);
  const [search, setSearch] = useState("");
  const [edit, setEdit] = useState<ProjectEdit | null>(null);
  const [covers, setCovers] = useState(readCovers);
  const [busy, setBusy] = useState(false);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<unknown>(null);
  const operation = useRef(false);
  const request = useRef(0);
  const titleId = useId();
  const { ref, containerProps } = useModalFocusTrap({
    active: true, onEscape: () => { if (!operation.current && !trash && !edit && !covered) onClose(); },
  });

  const reload = useCallback(async () => {
    const id = ++request.current;
    setLoading(true);
    try {
      const result = await canvasProjectClient.list();
      if (id === request.current) setLibrary(result);
    } catch (failure) {
      if (id === request.current) setError(failure);
    } finally {
      if (id === request.current) setLoading(false);
    }
  }, []);

  useEffect(() => {
    if (!covered) void reload();
    return () => { request.current += 1; };
  }, [covered, reload]);

  async function run(action: () => Promise<void>, refresh = true) {
    if (operation.current) return;
    operation.current = true;
    setBusy(true);
    setError(null);
    try {
      await action();
      setEdit(null);
    } catch (failure) {
      setError(failure);
    } finally {
      if (refresh) await reload();
      operation.current = false;
      setBusy(false);
    }
  }

  const folders = library?.folders ?? [];
  const folder = folders.find(item => item.id === folderId);
  const activeProjects = library?.projects.filter(project => project.trashedAt === null) ?? [];
  const recycled = library?.projects.filter(project => project.trashedAt !== null) ?? [];
  const query = search.trim().toLocaleLowerCase();
  const contains = (name: string) => name.toLocaleLowerCase().includes(query);
  const shownFolders = folder ? [] : folders.filter(item => contains(item.name));
  const shownProjects = activeProjects.filter(project =>
    (project.folderId === (folder?.id ?? null) || (!folder && query)) && contains(project.title),
  );
  const openFolder = (id: string | null) => { setFolderId(id); setSearch(""); };
  const goBack = () => {
    if (section === "examples") setSection("projects");
    else if (folder) openFolder(null);
    else onClose();
  };
  const openProjectList = () => { setSection("projects"); openFolder(null); };
  const createProject = () => void run(() => onCreate(folder?.id ?? null));
  const change = (action: ProjectAction) => void run(() => canvasProjectClient.change(action));
  const createFolder = () => {
    const names = new Set(folders.map(item => item.name));
    let name = "未命名文件夹";
    for (let number = 2; names.has(name); number += 1) name = "未命名文件夹 " + number;
    change({ kind: "create_folder", name });
  };
  const changeCover = (id: string) => void run(async () => {
    const [path] = await pickLocalMediaFiles(["image"], { multiple: false, title: "选择项目封面" });
    if (!path) return;
    const record = await localBase64AssetClient.importAsset({ localPath: path });
    setCovers(writeCover(id, record.previewUrl));
  }, false);
  const restore = (ids: readonly string[]) => void run(async () => {
    const results = await Promise.allSettled(ids.map(id => canvasProjectClient.change({ kind: "restore", canvasId: id })));
    if (results.some(result => result.status === "fulfilled")) await onRestored();
    const failed = results.filter(result => result.status === "rejected");
    if (failed.length) throw new Error(`有 ${failed.length} 个项目恢复失败。 ${failed.map(item => backendErrorMessage(item.reason)).join(" ")}`);
  });

  function projectActions(project: Project) {
    const actions = [
      { value: "open", label: "打开", icon: <FolderOpen size={15} aria-hidden /> },
      { value: "rename", label: "重命名", icon: <Pencil size={15} aria-hidden /> },
      { value: "cover", label: "修改封面", icon: <Image size={15} aria-hidden /> },
      { value: "duplicate", label: "创建副本", icon: <Copy size={15} aria-hidden /> },
      { value: "move", label: "移动至文件夹", icon: <Folder size={15} aria-hidden /> },
      { value: "trash", label: "删除项目", icon: <Trash2 size={15} aria-hidden /> },
    ];
    return <CanvasSelect ariaLabel={"项目操作 " + project.title} value="" options={actions}
      className="canvas-projects__more" menuClassName="canvas-projects__menu" menuWidth={164}
      triggerValue={{ label: "", icon: <Ellipsis size={17} aria-hidden /> }} chevronIcon={false} disabled={busy}
      onChange={value => {
        if (value === "open") void run(() => onOpen(project.id), false);
        if (value === "rename") setEdit({ kind: "rename-project", id: project.id, name: project.title });
        if (value === "cover") changeCover(project.id);
        if (value === "duplicate") void run(() => onDuplicate(project));
        if (value === "move") setEdit({ kind: "move", project, folderId: project.folderId });
        if (value === "trash") onTrash(project.id);
      }} />;
  }

  let form: ReactNode;
  let formTitle = "";
  if (edit?.kind === "rename-folder" || edit?.kind === "rename-project") {
    const folderEdit = edit.kind === "rename-folder";
    formTitle = folderEdit ? "重命名文件夹" : "重命名项目";
    form = <form className="canvas-tool-stack" onSubmit={event => {
      event.preventDefault();
      const name = edit.name.trim();
      if (!name) return;
      if (folderEdit) change({ kind: "rename_folder", folderId: edit.id, name });
      else void run(() => onRename(edit.id, name));
    }}>
      <ImeInput aria-label={folderEdit ? "文件夹名称" : "项目名称"} maxLength={folderEdit ? 80 : 120}
        value={edit.name} onValueChange={name => setEdit({ ...edit, name })} disabled={busy} />
      <div className="canvas-tool-actions">
        <button type="button" disabled={busy} onClick={() => setEdit(null)}>取消</button>
        <button type="submit" data-primary disabled={busy || !edit.name.trim()}>保存</button>
      </div>
    </form>;
  } else if (edit?.kind === "move") {
    formTitle = "移动至文件夹";
    form = <form className="canvas-tool-stack" onSubmit={event => {
      event.preventDefault();
      change({ kind: "move", canvasId: edit.project.id, folderId: edit.folderId });
    }}>
      <CanvasSelect ariaLabel="目标文件夹" value={edit.folderId ?? NO_FOLDER} disabled={busy}
        options={[{ value: NO_FOLDER, label: "全部项目" }, ...folders.map(item => ({ value: item.id, label: item.name }))]}
        onChange={value => setEdit({ ...edit, folderId: value === NO_FOLDER ? null : value })} />
      <div className="canvas-tool-actions">
        <button type="button" disabled={busy} onClick={() => setEdit(null)}>取消</button>
        <button type="submit" data-primary disabled={busy || edit.folderId === edit.project.folderId}>移动</button>
      </div>
    </form>;
  } else if (edit?.kind === "remove-folder" || edit?.kind === "purge") {
    const purge = edit.kind === "purge";
    formTitle = purge ? "永久删除项目" : "删除文件夹";
    form = <div className="canvas-tool-stack">
      <p>{purge ? `永久删除「${edit.project.title}」？此操作无法撤销。`
        : `删除「${edit.folder.name}」后，其中的项目将移至根目录。`}</p>
      <div className="canvas-tool-actions">
        <button type="button" disabled={busy} onClick={() => setEdit(null)}>取消</button>
        <button type="button" data-danger disabled={busy} onClick={() => {
          if (purge) void run(async () => {
            await canvasProjectClient.change({ kind: "purge", canvasId: edit.project.id });
            setCovers(writeCover(edit.project.id, null));
          });
          else void run(async () => {
            await canvasProjectClient.change({ kind: "remove_folder", folderId: edit.folder.id });
            setCovers(writeCover(edit.folder.id, null));
            if (folderId === edit.folder.id) openFolder(null);
          });
        }}>删除</button>
      </div>
    </div>;
  }

  return createPortal(<>
    <section ref={ref} {...containerProps} className="canvas-projects" role="dialog" aria-modal="true"
      aria-labelledby={titleId} inert={covered || trash || edit !== null} aria-busy={busy || undefined}>
      <aside className="canvas-projects__sidebar" aria-label="项目工作区">
        <button type="button" className="canvas-projects__brand" aria-label="首页" onClick={onClose} disabled={busy}>
          <LibTVMediaIcon name="panel-wordmark" className="canvas-projects__wordmark" />
        </button>
        <nav aria-label="主导航">
          <button type="button" disabled={busy} onClick={onClose}><LibTVMediaIcon name="panel-home" size={18} />首页</button>
          <button type="button" aria-current={section === "projects" ? "page" : undefined} disabled={busy}
            onClick={openProjectList}><LibTVMediaIcon name="panel-project" size={18} />项目</button>
          <button type="button" disabled={busy} onClick={onOpenAssets}><LibTVMediaIcon name="panel-sidebar-assets" size={18} />资产</button>
          <button type="button" disabled={busy} onClick={onOpenTools}><TerminalSquare size={16} aria-hidden />插件
            <LibTVMediaIcon name="icon-chevron-right-small" size={16} className="canvas-projects__nav-tail" />
          </button>
        </nav>
        <div className="canvas-projects__nav-group">
          <p>创作</p>
          <nav aria-label="创作">
            <button type="button" disabled={busy} onClick={onClose}><LibTVMediaIcon name="panel-canvas" size={18} />LibTV 画布</button>
            <button type="button" disabled={busy} onClick={onOpenStudio}><Sparkles size={16} aria-hidden />LibTV Agent</button>
            <button type="button" disabled={busy} onClick={onOpenThreeBox}><Box size={16} aria-hidden />LibTV 3D-BOX</button>
          </nav>
        </div>
        <div className="canvas-projects__nav-group">
          <p>示例</p>
          <nav aria-label="示例">
            <button type="button" aria-current={section === "examples" ? "page" : undefined} disabled={busy}
              onClick={() => setSection("examples")}><BookOpen size={16} aria-hidden />内置示例</button>
          </nav>
        </div>
      </aside>
      <main className="canvas-projects__main">
        <header className="canvas-projects__toolbar">
          <div className="canvas-projects__heading">
            <button type="button" data-quiet disabled={busy} onClick={goBack}>
              <LibTVMediaIcon name="panel-project-back" size={18} />{folder && section === "projects" ? "返回首页" : "返回"}
            </button>
            {folder && section === "projects" && <div className="canvas-projects__breadcrumb">
              <button type="button" disabled={busy} onClick={openProjectList}>全部项目</button><span aria-hidden="true">/</span>
            </div>}
            <h2 id={titleId}>{section === "examples" ? "内置示例" : folder?.name ?? "全部项目"}</h2>
          </div>
          {section === "projects" ? <div className="canvas-projects__tools">
            <label className="canvas-projects__search">
              <LibTVMediaIcon name="icon-search" size={14} />
              <ImeInput type="search" aria-label="搜索项目" placeholder="搜索项目" value={search} onValueChange={setSearch} />
              {search && <button type="button" aria-label="清空搜索" onClick={() => setSearch("")}>
                <LibTVMediaIcon name="icon-close-medium" size={14} />
              </button>}
            </label>
            <button type="button" disabled={busy} onClick={() => { setError(null); setTrash(true); void reload(); }}>
              <LibTVMediaIcon name="panel-project-recycle" size={15} />回收站
            </button>
            {!query && !folder ? <button type="button" disabled={busy || loading} onClick={createFolder}>
              <LibTVMediaIcon name="panel-project-create-folder" size={15} />新建文件夹
            </button> : !query && folder ? <button type="button" disabled={busy || loading} onClick={createProject}>新建项目</button> : null}
          </div> : null}
        </header>
        {error != null && !trash && !edit ? <div className="canvas-project-recycle__error">
          <ErrorAlert error={error} label="项目操作失败" />
          {!library ? <button type="button" onClick={() => { setError(null); void reload(); }}>重新读取</button> : null}
        </div> : null}
        {section === "examples" ? <CanvasProjectExamples busy={busy} onCopy={onCopyExample} /> : <>
          {!library && loading ? <p className="canvas-projects__status" role="status">正在读取项目…</p> : null}
          <ul className="canvas-projects__grid">
            {!query && <li className="canvas-projects__card">
              <button type="button" className="canvas-projects__tile" disabled={busy}
                onClick={createProject}>
                <span className="canvas-projects__cover canvas-projects__create"><LibTVMediaIcon name="panel-add" size={24} />开始创作</span>
                <span className="canvas-projects__caption canvas-projects__caption--create">创建新的视频项目</span>
              </button>
            </li>}
            {shownFolders.map(item => <li key={item.id} className="canvas-projects__card" data-folder>
              <button type="button" className="canvas-projects__tile" disabled={busy} onClick={() => openFolder(item.id)}>
                <ProjectCover folder customSrc={covers[item.id]} />
                <span className="canvas-projects__caption"><strong>{item.name}</strong>
                  <small>{activeProjects.filter(project => project.folderId === item.id).length} 个项目</small></span>
              </button>
              <CanvasSelect ariaLabel={"文件夹操作 " + item.name} value="" className="canvas-projects__more"
                menuClassName="canvas-projects__menu" menuWidth={164} disabled={busy}
                triggerValue={{ label: "", icon: <Ellipsis size={17} aria-hidden /> }} chevronIcon={false}
                options={[
                  { value: "open", label: "打开", icon: <FolderOpen size={15} aria-hidden /> },
                  { value: "rename", label: "重命名", icon: <Pencil size={15} aria-hidden /> },
                  { value: "cover", label: "更换封面", icon: <Image size={15} aria-hidden /> },
                  { value: "remove", label: "删除文件夹", icon: <Trash2 size={15} aria-hidden /> },
                ]}
                onChange={value => {
                  if (value === "open") openFolder(item.id);
                  if (value === "rename") setEdit({ kind: "rename-folder", id: item.id, name: item.name });
                  if (value === "cover") changeCover(item.id);
                  if (value === "remove") setEdit({ kind: "remove-folder", folder: item });
                }} />
            </li>)}
            {shownProjects.map(project => <li key={project.id} className="canvas-projects__card">
              <button type="button" className="canvas-projects__tile" disabled={busy}
                onClick={() => void run(() => onOpen(project.id), false)}>
                <ProjectCover projectId={project.id} revision={project.updatedAt} customSrc={covers[project.id]} />
                <span className="canvas-projects__caption"><strong>{project.title}</strong>
                  <time>{dateFormat.format(project.updatedAt)}</time></span>
              </button>
              {projectActions(project)}
            </li>)}
          </ul>
          {!shownFolders.length && !shownProjects.length && !loading
            ? <p role="status" className={query ? "sr-only" : "canvas-projects__status"} data-empty>
                {query ? "未找到匹配结果" : "暂无项目"}
              </p> : null}
        </>}
      </main>
      {section === "projects" && <button type="button" className="canvas-projects__help" aria-label="帮助与示例"
        disabled={busy} onClick={() => setSection("examples")}>?</button>}
    </section>
    {trash ? <ProjectRecycleBin projects={recycled} covers={covers} busy={busy} error={edit ? null : error}
      loading={loading} onClose={() => { setTrash(false); setError(null); }}
      onRefresh={() => { setError(null); void reload(); }} onRestore={restore}
      onPurge={project => setEdit({ kind: "purge", project })} /> : null}
    {edit ? <CanvasToolDialog title={formTitle} busy={busy} onClose={() => { setEdit(null); setError(null); }}>
      {error != null ? <ErrorAlert error={error} label="项目操作失败" /> : null}
      {form}
    </CanvasToolDialog> : null}
  </>, document.body);
}
