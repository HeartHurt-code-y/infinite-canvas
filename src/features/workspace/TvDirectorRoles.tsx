import { useEffect, useId, useRef, useState } from "react";
import { AudioLines, Camera, Clapperboard, Film, ScanEye, ShoppingBag, Sparkles } from "lucide-react";
import { createPortal } from "react-dom";
import { useModalFocusTrap } from "../../components/useModalFocusTrap";
import { MarkdownView } from "../../components/MarkdownView";
import { backendErrorMessage, isDesktopRuntime } from "../../lib/backend";
import { LibTVMediaIcon } from "./LibTVMediaIcon";
import type { DirectorRole, DirectorRoleFile } from "./directorRoleCatalog";
import "./TvDirectorRoles.css";

const avatarIcons = [Sparkles, Camera, ScanEye, ShoppingBag, Clapperboard, Film, AudioLines];
const avatarColors = ["#7b60ce", "#ab6d43", "#415685", "#a4475c", "#376e72", "#647753", "#765591"];

function RoleAvatar({ role }: { readonly role: Pick<DirectorRole, "avatar" | "avatarImage"> }) {
  const Icon = avatarIcons[role.avatar] ?? Sparkles;
  return <span className="tv-role__avatar" style={{ backgroundColor: avatarColors[role.avatar] }} aria-hidden="true">
    {role.avatarImage ? <img src={role.avatarImage} alt="" /> : <Icon size="44%" strokeWidth={1.4} />}
  </span>;
}

export function TvDirectorRoles({ roles, role, storyboard, onSelect, onImport, onCreate, onEdit, onOptimize, onStoryboard }: {
  readonly roles: readonly DirectorRole[];
  readonly role: DirectorRole;
  readonly storyboard: boolean;
  readonly onSelect: (id: string) => void;
  readonly onImport: () => void;
  readonly onCreate: () => void;
  readonly onEdit: (role: DirectorRole) => void;
  readonly onOptimize: () => void;
  readonly onStoryboard: () => void;
}) {
  const [picking, setPicking] = useState(false);
  const [menu, setMenu] = useState(false);
  const [previewId, setPreviewId] = useState(role.id);
  const [query, setQuery] = useState("");
  const root = useRef<HTMLDivElement>(null);
  const search = useRef<HTMLInputElement>(null);
  const switchButton = useRef<HTMLButtonElement>(null);
  const confirmButton = useRef<HTMLButtonElement>(null);
  const menuId = useId();
  const index = Math.max(0, roles.findIndex(item => item.id === previewId));
  const preview = picking ? roles[index]! : role;
  const keyword = query.trim().toLocaleLowerCase();
  const matches = keyword ? roles.filter(item =>
    `${item.name}\n${item.description}`.toLocaleLowerCase().includes(keyword)) : [];
  const candidate = keyword && !matches.some(item => item.id === preview.id) ? matches[0] : preview;

  useEffect(() => {
    if (!picking) return;
    const dismiss = (event: PointerEvent) => {
      if (event.target instanceof Node && !root.current?.contains(event.target)) {
        setPicking(false);
        setMenu(false);
      }
    };
    document.addEventListener("pointerdown", dismiss);
    return () => document.removeEventListener("pointerdown", dismiss);
  }, [picking]);

  function move(offset: number) {
    const next = roles[index + offset];
    if (next) setPreviewId(next.id);
  }

  function closePicker(restoreFocus = true) {
    setMenu(false);
    setPicking(false);
    setQuery("");
    if (restoreFocus) requestAnimationFrame(() => switchButton.current?.focus());
  }

  return <div ref={root} className="tv-role" data-picking={picking || undefined} onKeyDown={event => {
    if (!picking || event.nativeEvent.isComposing || event.nativeEvent.keyCode === 229) return;
    if (event.key === "Escape") {
      event.preventDefault();
      event.stopPropagation();
      if (menu) setMenu(false);
      else closePicker();
    } else if (!keyword && !(event.target instanceof HTMLInputElement) && (event.key === "ArrowLeft" || event.key === "ArrowRight")) {
      event.preventDefault();
      move(event.key === "ArrowLeft" ? -1 : 1);
    }
  }}>
    {picking ? <>
      <div className="tv-role__picker-header">
        <span>选择导演角色或</span>
        <button type="button" aria-expanded={menu} aria-controls={menuId} onClick={() => setMenu(!menu)}>
          自定义角色 <LibTVMediaIcon name="icon-chevron-down-small" size={13} />
        </button>
        {menu ? <div id={menuId} className="tv-role__custom-menu">
          <button type="button" onClick={() => { closePicker(false); onCreate(); }}>
            创建新的导演角色<small>通过 TV Director 对话创建</small>
          </button>
          <button type="button" onClick={() => { closePicker(false); onImport(); }}>
            导入已有的导演角色<small>上传 .md 文件或文件夹</small>
          </button>
        </div> : null}
      </div>
      <input ref={search} className="tv-role__search" type="search" aria-label="搜索导演角色" placeholder="搜索角色或风格"
        value={query} onChange={event => setQuery(event.target.value)} />
      {keyword ? <div className="tv-role__matches" role="group" aria-label="角色搜索结果">
        {matches.length ? matches.map(item => <button type="button" key={item.id} aria-pressed={item.id === candidate?.id}
          onClick={() => { setPreviewId(item.id); confirmButton.current?.focus(); }}>
          <RoleAvatar role={item} /><span><strong>{item.name}</strong><small>{item.description}</small></span>
        </button>) : <p role="status">没有匹配的角色</p>}
      </div> : <div className="tv-role__carousel">
        <button type="button" aria-label="上一个角色" disabled={index === 0} onClick={() => move(-1)}>‹</button>
        <div className="tv-role__track" role="group" aria-label="导演角色">
          {roles.map((item, position) => {
            if (Math.abs(position - index) > 3) return null;
            return <button type="button" key={item.id} className="tv-role__candidate" title={item.name}
              aria-pressed={item.id === preview.id} aria-label={item.name}
              onClick={() => { setPreviewId(item.id); confirmButton.current?.focus(); }}><RoleAvatar role={item} /></button>;
          })}
        </div>
        <button type="button" aria-label="下一个角色" disabled={index === roles.length - 1} onClick={() => move(1)}>›</button>
      </div>}
    </> : <div className="tv-role__portrait">
      <RoleAvatar role={storyboard && role.id === "auto" ? { ...role, avatarImage: "/storyboard/director-auto.png" } : role} />
      <button ref={switchButton} type="button" aria-label="切换角色" data-tooltip="切换角色"
        onClick={() => {
          setPreviewId(role.id);
          setQuery("");
          setPicking(true);
          requestAnimationFrame(() => search.current?.focus());
        }}><LibTVMediaIcon name="icon-chevron-down-small" size={13} /></button>
    </div>}
    {candidate ? <div className="tv-role__description">
      <p>{picking ? "预览角色" : storyboard ? "导演角色" : "当前角色"} · {candidate.name}</p>
      {candidate.description && (!storyboard || picking || candidate.id !== "auto") ? <small>{candidate.description}</small> : null}
      {picking ? <button ref={confirmButton} type="button" onClick={() => { onSelect(candidate.id); closePicker(); }}>
        使用该角色
      </button> : !role.preset ? <button type="button" onClick={() => onEdit(role)}>编辑角色</button> : null}
    </div> : null}
    {!picking ? <div className="tv-role__suggestions">
      <button type="button" onClick={onOptimize}>
        {storyboard ? <img src="/storyboard/adaptation.svg" alt="" /> : <LibTVMediaIcon name="prompt-optimize" size={16} />}优化镜头语言
      </button>
      <button type="button" onClick={onStoryboard}>
        {storyboard ? <img src="/storyboard/storyboard.svg" alt="" /> : <LibTVMediaIcon name="icon-storyboard-gen" size={16} />}一句话生成分镜
      </button>
    </div> : null}
  </div>;
}

export function TvDirectorRoleDialog({ initial, importMode, onClose, onSave, onDelete }: {
  readonly initial: DirectorRole | null;
  readonly importMode: boolean;
  readonly onClose: () => void;
  readonly onSave: (role: DirectorRole) => void;
  readonly onDelete: ((id: string) => void) | undefined;
}) {
  const [name, setName] = useState(initial?.name ?? "");
  const [description, setDescription] = useState(initial?.description ?? "");
  const [files, setFiles] = useState<DirectorRoleFile[]>(() => initial?.files ??
    (initial?.rules ? [{ path: "SKILL.md", content: initial.rules }] : []));
  const [activePath, setActivePath] = useState(initial?.files?.[0]?.path ?? "SKILL.md");
  const [mode, setMode] = useState<"preview" | "code">(importMode ? "preview" : "code");
  const [fileMenu, setFileMenu] = useState(false);
  const [newPath, setNewPath] = useState("");
  const [avatar, setAvatar] = useState(initial?.avatar ?? 0);
  const [avatarImage, setAvatarImage] = useState(initial?.avatarImage);
  const [picking, setPicking] = useState(false);
  const [issue, setIssue] = useState("");
  const [deleting, setDeleting] = useState(false);
  const fileInput = useRef<HTMLInputElement>(null);
  const folderInput = useRef<HTMLInputElement>(null);
  const avatarInput = useRef<HTMLInputElement>(null);
  const closeButton = useRef<HTMLButtonElement>(null);
  const titleId = useId();
  const trap = useModalFocusTrap({ active: true, onEscape: onClose, initialFocusRef: closeButton });
  const activeFile = files.find(file => file.path === activePath) ?? files[0];

  function mergeFiles(parts: readonly DirectorRoleFile[], sourceName: string) {
    const merged = new Map(files.map(file => [file.path, file]));
    for (const part of parts) {
      if (part.path.length > 512) throw new Error("Markdown 文件路径最多 512 字。");
      if (merged.has(part.path)) throw new Error("已存在同名文件：" + part.path);
      merged.set(part.path, part);
    }
    const next = [...merged.values()].sort((left, right) =>
      Number(/^skill\.md$/i.test(right.path)) - Number(/^skill\.md$/i.test(left.path)) || left.path.localeCompare(right.path));
    if (next.length > 48 || next.reduce((length, file) => length + file.content.length + file.path.length + 6, 0) > 28000) {
      throw new Error("风格规则最多 48 个 Markdown 文件，合计 28000 字。");
    }
    setFiles(next);
    setActivePath(next[0]!.path);
    setFileMenu(false);
    if (!name.trim()) setName(sourceName.replace(/\.(md|markdown)$/i, "").slice(0, 48));
  }

  async function importFiles(selected: FileList | null) {
    if (!selected) return;
    const markdown = Array.from(selected).filter(file => /\.(md|markdown)$/i.test(file.name))
      .sort((left, right) => (left.webkitRelativePath || left.name).localeCompare(right.webkitRelativePath || right.name));
    setPicking(true);
    setIssue("");
    try {
      if (!markdown.length) throw new Error("所选文件或文件夹没有 .md 文件。");
      if (markdown.length > 48 || markdown.reduce((bytes, file) => bytes + file.size, 0) > 112000) {
        throw new Error("请选择不超过 48 个 Markdown 文件，风格规则合计最多 28000 字。");
      }
      const parts = await Promise.all(markdown.map(async file => ({
        path: file.webkitRelativePath ? file.webkitRelativePath.split("/").slice(1).join("/") : file.name,
        content: await file.text(),
      })));
      const sourceName = markdown[0]!.webkitRelativePath.split("/")[0] || markdown[0]!.name;
      mergeFiles(parts, sourceName);
    } catch (error) {
      setIssue(backendErrorMessage(error));
    } finally {
      setPicking(false);
    }
  }

  async function importFolder() {
    if (!isDesktopRuntime()) {
      folderInput.current?.click();
      return;
    }
    setPicking(true);
    setIssue("");
    try {
      const [{ open }, { readDir, readTextFile, stat }, { basename, join }] = await Promise.all([
        import("@tauri-apps/plugin-dialog"), import("@tauri-apps/plugin-fs"), import("@tauri-apps/api/path"),
      ]);
      const root = await open({ title: "选择导演角色文件夹", directory: true, recursive: true });
      if (typeof root !== "string") return;
      const directories = [{ root, relative: "" }];
      const imported: DirectorRoleFile[] = [];
      let bytes = 0;
      let visitedDirectories = 0;
      while (directories.length) {
        if (++visitedDirectories > 256) throw new Error("目录层级过多，请选择角色规则所在的文件夹。");
        const directory = directories.pop()!;
        for (const entry of await readDir(directory.root)) {
          if (entry.isSymlink) continue;
          const absolute = await join(directory.root, entry.name);
          const path = directory.relative + entry.name;
          if (entry.isDirectory) directories.push({ root: absolute, relative: path + "/" });
          else if (entry.isFile && /\.(md|markdown)$/i.test(entry.name)) {
            bytes += (await stat(absolute)).size;
            if (imported.length >= 48 || bytes > 112000) throw new Error("风格规则最多 48 个 Markdown 文件，合计 28000 字。");
            imported.push({ path, content: await readTextFile(absolute) });
          }
        }
      }
      if (!imported.length) throw new Error("所选文件夹没有 Markdown 文件。");
      mergeFiles(imported, await basename(root));
    } catch (error) {
      setIssue(backendErrorMessage(error));
    } finally {
      setPicking(false);
    }
  }

  async function importAvatar(file: File | undefined) {
    if (!file) return;
    setPicking(true);
    setIssue("");
    try {
      if (file.size > 12 * 1024 * 1024) throw new Error("头像图片最多 12 MB。");
      const decoded = await createImageBitmap(file);
      try {
        const size = Math.min(decoded.width, decoded.height);
        const canvas = document.createElement("canvas");
        canvas.width = canvas.height = 160;
        const context = canvas.getContext("2d");
        if (!context) throw new Error("无法读取头像图片。");
        context.drawImage(decoded, (decoded.width - size) / 2, (decoded.height - size) / 2, size, size, 0, 0, 160, 160);
        setAvatarImage(canvas.toDataURL("image/jpeg", .85));
      } finally {
        decoded.close();
      }
    } catch (error) {
      setIssue(backendErrorMessage(error));
    } finally {
      setPicking(false);
    }
  }

  function save(copy: boolean) {
    const populated = files.filter(file => file.content.trim());
    const rules = populated.length === 1 ? populated[0]!.content.trim() :
      populated.map(file => `# ${file.path}\n\n${file.content.trim()}`).join("\n\n");
    if (!name.trim() || !rules.trim()) {
      setIssue(name.trim() ? "请上传或填写风格规则。" : "请输入角色名称。");
      return;
    }
    if (rules.length > 28000) { setIssue("风格规则合计最多 28000 字。"); return; }
    try {
      onSave({
        id: copy ? crypto.randomUUID() : initial?.id ?? crypto.randomUUID(),
        name: copy ? name.trim().slice(0, 45) + " 副本" : name.trim(),
        description: description.trim(), rules, files: populated, avatar, avatarImage,
      });
    } catch (error) {
      setIssue(backendErrorMessage(error));
    }
  }

  function addFile() {
    const draft = newPath.trim().replaceAll("\\", "/");
    const path = /\.(md|markdown)$/i.test(draft) ? draft : draft + ".md";
    if (!draft || draft.split("/").some(part => !part || part === "." || part === "..") ||
        files.some(file => file.path === path) || files.length >= 48) {
      setIssue("请输入有效的 Markdown 路径，文件不能重名且最多 48 个。");
      return;
    }
    setFiles([...files, { path, content: "" }]);
    setNewPath("");
    setActivePath(path);
    setMode("code");
    setFileMenu(false);
    setIssue("");
  }

  return createPortal(<div className="tv-role-dialog__backdrop" onPointerDown={event => {
    if (event.target === event.currentTarget) onClose();
  }}>
    <section ref={trap.ref} {...trap.containerProps} className="tv-role-dialog" role="dialog" aria-modal="true" aria-labelledby={titleId}>
      <header><h2 id={titleId}>自定义导演角色</h2>
        <button ref={closeButton} type="button" aria-label="关闭角色编辑" onClick={onClose}><LibTVMediaIcon name="close" size={18} /></button>
      </header>
      <div className="tv-role-dialog__fields">
        <div className="tv-role-dialog__identity">
          <div className="tv-role-dialog__avatars">
            <button type="button" aria-label="上一个头像" onClick={() => { setAvatar((avatar + 6) % 7); setAvatarImage(undefined); }}>‹</button>
            <button type="button" aria-label="上传头像" data-tooltip="上传头像" disabled={picking}
              onClick={() => avatarInput.current?.click()}><RoleAvatar role={{ avatar, avatarImage }} /></button>
            <button type="button" aria-label="下一个头像" onClick={() => { setAvatar((avatar + 1) % 7); setAvatarImage(undefined); }}>›</button>
          </div>
          <div>
            <input aria-label="角色名称" placeholder="输入角色名称" value={name} maxLength={48} onChange={event => setName(event.target.value)} />
            <input aria-label="角色简介" placeholder="角色简介" value={description} maxLength={160} onChange={event => setDescription(event.target.value)} />
          </div>
        </div>
        <div className="tv-role-dialog__imports">
          <span>风格规则</span>
          <button type="button" aria-label="选择文件" aria-expanded={fileMenu} onClick={() => setFileMenu(!fileMenu)}>
            {activeFile?.path ?? "暂无文件"} <LibTVMediaIcon name="icon-chevron-down-small" size={12} />
          </button>
          <small>{files.length} 个文件</small>
          <button type="button" aria-pressed={mode === "preview"} onClick={() => setMode("preview")}>预览</button>
          <button type="button" aria-pressed={mode === "code"} onClick={() => setMode("code")}>代码</button>
        </div>
        {fileMenu ? <div className="tv-role-dialog__file-menu" aria-label="选择文件">
          <strong>目录</strong>
          {files.map(file => <button type="button" key={file.path} aria-pressed={file.path === activeFile?.path}
            onClick={() => { setActivePath(file.path); setFileMenu(false); }}>{file.path}</button>)}
          <div>
            <input aria-label="新建 Markdown 路径" placeholder="目录/文件.md" maxLength={500} value={newPath}
              onChange={event => setNewPath(event.target.value)} />
            <button type="button" onClick={addFile}>新建MD文件</button>
          </div>
        </div> : null}
        <input type="file" hidden accept=".md,.markdown,text/markdown" multiple ref={fileInput}
          onChange={event => { void importFiles(event.currentTarget.files); event.currentTarget.value = ""; }} />
        <input type="file" hidden multiple ref={element => {
          folderInput.current = element;
          element?.setAttribute("webkitdirectory", "");
        }} onChange={event => { void importFiles(event.currentTarget.files); event.currentTarget.value = ""; }} />
        <input type="file" hidden accept="image/png,image/jpeg,image/webp" ref={avatarInput}
          onChange={event => { void importAvatar(event.currentTarget.files?.[0]); event.currentTarget.value = ""; }} />
        {mode === "code" ? <textarea aria-label="风格规则" placeholder="写下这个导演角色的风格规则（Markdown）"
          value={activeFile?.content ?? ""} maxLength={28000} onChange={event => {
            const content = event.target.value;
            setFiles(current => activeFile ? current.map(file => file.path === activeFile.path ? { ...file, content } : file) :
              [{ path: "SKILL.md", content }]);
          }} /> : <div className="tv-role-dialog__preview">
          {activeFile?.content ? <MarkdownView content={activeFile.content} /> : <p>上传 .md 文件或文件夹作为风格规则</p>}
        </div>}
        <div className="tv-role-dialog__upload">
          <button type="button" disabled={picking} onClick={() => fileInput.current?.click()}>上传文件</button>
          <button type="button" disabled={picking} onClick={() => void importFolder()}>上传文件夹</button>
        </div>
        {issue ? <p role="alert">{issue}</p> : null}
      </div>
      <footer>
        {onDelete && initial ? deleting ? <>
          <button type="button" onClick={() => {
            try { onDelete(initial.id); } catch (error) { setIssue(backendErrorMessage(error)); }
          }}>确认删除</button>
          <button type="button" onClick={() => setDeleting(false)}>保留角色</button>
        </> : <>
          <button type="button" onClick={() => setDeleting(true)}>删除角色</button>
          <button type="button" disabled={picking} onClick={() => save(true)}>创建副本</button>
        </> : null}
        <button type="button" onClick={onClose}>取消</button>
        <button type="button" className="tv-role-dialog__save" disabled={picking || deleting} onClick={() => save(false)}>保存角色</button>
      </footer>
    </section>
  </div>, document.body);
}
