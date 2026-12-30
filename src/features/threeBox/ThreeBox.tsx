import { useEffect, useRef, useState, type ReactNode } from "react";
import { ArrowDownRight, ArrowLeft, Box, CircleHelp, Clapperboard, Copy, Ellipsis, FolderOpen, LayoutGrid, Pencil, Plus, Sparkles, Trash2, X } from "lucide-react";
import { ErrorAlert } from "../../components/ErrorAlert";
import { isDesktopRuntime, type PromptReferenceInput } from "../../lib/backend";
import { BoxComposer, BoxPopover } from "./BoxComposer";
import { BoxEditor, Tool } from "./BoxEditor";
import { importBoxArchive, pickBoxFile } from "./boxArchive";
import { OFFICIAL_SCENE_PRESETS, deleteProject, duplicateProject, listProjects, loadBoxModels, makeObject, makeProject, readBoxTask, saveProject, startBoxTask,
  type BoxModel, type BoxProject, type Ratio, type Vec } from "./boxProject";
import "./ThreeBox.css";

const prompts = [
  ["预演一段城市街头的警匪追车戏", "夜晚的城市街道，两辆车沿街道驶过路口。先用低机位贴地跟随，切到高位展示两车与路线，最后从路口侧面拍两车驶离。设置可编辑的车辆、街道、建筑、灯光和每个镜头的轨迹。"],
  ["环绕香水瓶运镜，预演产品广告", "以深色圆台上的香水瓶为中心，机位从瓶身近景开始，沿顺时针弧线环绕并逐渐拉开。布置主光和轮廓光，保持瓶身在画面中心。"],
  ["用多个镜头预演古装庭院对峙戏", "用两名角色在古装庭院相对站位，开场全景交代庭院与对角线站位，再切角色甲过肩、角色乙反打，最后回到两人中景。建立庭院的台阶、柱子和屋顶，保留每个机位。"],
] as const;

function sampleProject(): BoxProject {
  const p = makeProject("16:9");
  const camera = p.objects[0]!;
  camera.name = "15 秒连续预演 · 唯一机位";
  camera.position = [-10, 4.3, 0]; camera.target = [2, 1, 0];
  camera.path = [[-10, 4.3, 0], [-4, 3, -2], [2, 3, -2], [6, 3.6, 1], [10, 5, 2]];
  p.shots[0]!.name = camera.name;
  const add = (title: string, kind: "box" | "pyramid" | "actor", position: Vec, scale: Vec, color: string) => {
    p.objects.push({ ...makeObject(kind, title), position, scale, color });
  };
  add("河道", "box", [0, -0.15, 0], [27, 0.25, 5.6], "#aab9bf");
  for (const z of [-6.1, 6.1]) {
    add("河岸", "box", [0, 0, z], [28, 0.4, 7], "#edecea");
    for (let i = 0; i < 8; i++) {
      const x = i * 3.45 - 12.1, height = 1.45 + i % 3 * 0.36;
      add(`沿街建筑 ${i + 1}`, "box", [x, height / 2, z], [2.4, height, 2.35], "#f0eee9");
      add(`瓦顶 ${i + 1}`, "pyramid", [x, height + 0.45, z], [2.05, 0.9, 2.05], "#d5d9dc");
    }
  }
  add("木桥", "box", [2, 0.7, 0], [2.6, 0.45, 7.4], "#e4d9ca");
  add("行人", "actor", [2, 0.95, 0], [0.65, 0.65, 0.65], "#9b9a92");
  p.objects.push(makeObject("sun", "日光"));
  return { ...p, name: "【示例】古代街景一镜到底" };
}

function SceneArt({ index }: { index: number }) {
  const palettes = [["#161526", "#87666c"], ["#0a1824", "#9a6f4b"], ["#261b16", "#ac8463"], ["#090e14", "#658078"], ["#414843", "#cfc5a9"]];
  const [night, tint] = palettes[index % palettes.length]!;
  return <svg viewBox="0 0 420 230" preserveAspectRatio="xMidYMid slice" aria-hidden="true">
    <rect width="420" height="230" fill={night}/><circle cx={index === 1 ? 312 : 215} cy="62" r="112" fill={tint} opacity=".17"/>
    {index === 1 || index === 4 ? <>
      <path d="M0 216 196 102h29l195 111v17H0Z" fill={tint} opacity=".58"/>
      {Array.from({ length: 8 }, (_, i) => <g key={i} transform={`translate(${i * 59 - 18} ${i % 2 * 16})`}>
        <path d="M0 105V55l21-19 32 32v46Z" fill={tint} opacity={index === 4 ? ".9" : ".26"}/>
        <path d="M0 57 21 32l35 35-4 6-31-27L0 67Z" fill={night}/>
        <path d="M8 76h8v12H8zm23 6h7v13h-7z" fill="#ffbf7a" opacity={index === 1 ? ".7" : ".25"}/>
      </g>)}
      {index === 1 ? <g transform="translate(112 139)"><path d="m0 34 40-9 31-18h85l28 21 34 6v29H0Z" fill="#804746"/>
        <path d="m58 24 24-14h67l21 14Z" fill="#18242a"/><circle cx="47" cy="60" r="17" fill="#101015"/><circle cx="174" cy="60" r="17" fill="#101015"/>
        <path d="M207 39h9v12h-19Z" fill="#ffe7ad"/><path d="m216 41 94-29v69l-94-33Z" fill="#f7cb83" opacity=".36"/></g>
        : <g fill={night} opacity=".75"><path d="M122 188q36-14 77-5l-21 12-35 3Z"/><path d="M240 146q21-9 44-3l-12 7-21 2Z"/></g>}
    </> : <>
      <path d="M34 0h13v230H34zm64 0h5v230h-5zm240 0h6v230h-6zm54 0h13v230h-13z" fill={tint} opacity=".34"/>
      <path d="M0 210q168-71 420-39v59H0Z" fill={tint} opacity=".29"/>
      {(index === 2 ? [146, 229] : [205]).map((x, i) => <g key={x} transform={`translate(${x} ${47 + i * 24}) rotate(${index === 3 ? -10 : i * 6})`}>
        <path d="M-43 143q5-64 22-72 17-10 41 0 31 14 41 72Z" fill={tint} opacity=".64"/>
        <ellipse cy="40" rx="24" ry="31" fill={tint}/><path d="M-26 44q-4-44 24-42 26 0 27 37L16 25l-39 7Z" fill={night}/>
        <path d="M-30 86 6 117l43-19 8 12-53 25-42-29Z" fill={tint}/>
      </g>)}
    </>}
    <path d="M0 0h420v8H0zm0 223h420v7H0z" fill="#090b0f" opacity=".6"/>
  </svg>;
}

function ProjectImage({ project, children }: { project?: BoxProject; children?: ReactNode }) {
  const [url, setUrl] = useState("");
  useEffect(() => {
    if (!project?.thumbnail) { setUrl(""); return; }
    const src = URL.createObjectURL(project.thumbnail); setUrl(src); return () => URL.revokeObjectURL(src);
  }, [project?.thumbnail]);
  return <div className={`box-card__image${children ? " box-card__image--sample" : ""}`}>
    {url ? <img src={url} alt=""/> : children ?? <div className="box-card__cube"><Box aria-hidden="true" size={54} strokeWidth={1}/></div>}
  </div>;
}

export default function ThreeBox({ onClose, onStudio, onSendToCanvas }: { onClose: () => void; onStudio: () => void; onSendToCanvas: (path: string) => Promise<boolean> }) {
  const [projects, setProjects] = useState<BoxProject[]>([]);
  const [loading, setLoading] = useState(true);
  const [active, setActive] = useState<string | null>(null);
  const [prompt, setPrompt] = useState("");
  const [ratio, setRatio] = useState<Ratio>("16:9");
  const [duration, setDuration] = useState<number | null>(null);
  const [models, setModels] = useState<BoxModel[]>([]);
  const [model, setModel] = useState("");
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState<{ error: unknown } | null>(null);
  const [deleting, setDeleting] = useState<BoxProject | null>(null);
  const [renaming, setRenaming] = useState<string | null>(null);
  const [renameError, setRenameError] = useState("");
  const [help, setHelp] = useState(false);
  const [mutating, setMutating] = useState(false);
  const mutation = useRef(false);
  const request = useRef(false);
  const records = useRef(new Map<string, BoxProject>());
  const titleRef = useRef<HTMLHeadingElement>(null);
  const homeProjects = useRef<HTMLElement>(null);
  const confirmDelete = useRef<HTMLDialogElement>(null);
  const renameDialog = useRef<HTMLDialogElement>(null);
  const importProject = useRef<HTMLInputElement>(null);
  const current = active ? records.current.get(active) ?? null : null;
  const sorted = [...projects].sort((a, b) => b.updatedAt - a.updatedAt);

  function report(error: unknown) { setError({ error }); }
  function update(p: BoxProject) {
    records.current.set(p.id, p); setProjects([...records.current.values()]);
    return saveProject(p);
  }
  async function loadModels() {
    const next = await loadBoxModels(); setModels(next);
    setModel(value => next.some(m => m.value === value) ? value : next.find(m => /deepseek/i.test(m.label))?.value ?? next[0]?.value ?? "");
  }
  useEffect(() => {
    let live = true;
    void listProjects().then(items => {
      if (!live) return;
      records.current = new Map(items.map(p => [p.id, p])); setProjects(items);
    }).catch(e => { if (live) report(e); }).finally(() => { if (live) setLoading(false); });
    void loadModels().catch(e => { if (live) report(e); });
    return () => { live = false; };
  }, []);
  const pending = projects.filter(p => p.task).map(p => p.id).sort().join(",");
  useEffect(() => {
    if (!pending) return;
    let disposed = false, timer = 0;
    async function refresh() {
      await Promise.all(pending.split(",").map(async id => {
        const p = records.current.get(id); if (!p?.task) return;
        let next: BoxProject | null;
        try { next = await readBoxTask(p); }
        catch (error) { if (!disposed) report(error); return; }
        if (next && !disposed && records.current.get(id)?.task?.id === p.task.id) await update(next).catch(report);
      }));
      if (!disposed) timer = window.setTimeout(() => void refresh(), 1_750);
    }
    timer = window.setTimeout(() => void refresh(), 750);
    return () => { disposed = true; window.clearTimeout(timer); };
  }, [pending]);
  useEffect(() => { if (deleting && !confirmDelete.current?.open) confirmDelete.current?.showModal(); }, [deleting]);
  useEffect(() => { if (renaming && !renameDialog.current?.open) renameDialog.current?.showModal(); }, [renaming]);

  async function create(example = false) {
    if (mutation.current || loading) return;
    mutation.current = true; setMutating(true);
    try {
      const p = example ? sampleProject() : makeProject(ratio, duration ?? 15);
      await update(p); setActive(p.id); setError(null);
    } catch (error) { report(error); }
    finally { mutation.current = false; setMutating(false); }
  }
  async function generate(p: BoxProject | null, description: string, refs: PromptReferenceInput[], selected: string | null) {
    if (request.current || p?.task || loading) return false;
    const choice = models.find(m => m.value === model);
    if (!choice) { report(new Error("请先在画布的全局设置中添加文本模型连接，再返回 3D-BOX。")); return false; }
    request.current = true; setSubmitting(true); setError(null);
    const target = p ?? makeProject(ratio, duration ?? 15);
    if (!p) target.name = description.trim().slice(0, 34) || "参考图预演";
    const instruction = description.trim() || "根据参考图搭建场景并设计运镜";
    try {
      if (!p) await update(target);
      const id = await startBoxTask(target, choice, instruction, p ? null : duration, refs, selected);
      await update({ ...target, error: undefined, task: { id, prompt: instruction, duration: p ? undefined : duration ?? undefined }, updatedAt: Date.now() });
      setActive(target.id);
      return true;
    } catch (error) { report(error); return false; }
    finally { request.current = false; setSubmitting(false); }
  }
  async function remove() {
    if (!deleting || deleting.task || mutation.current) return;
    mutation.current = true; setMutating(true);
    try {
      await deleteProject(deleting); records.current.delete(deleting.id); setProjects([...records.current.values()]);
      if (active === deleting.id) setActive(null); confirmDelete.current?.close(); setDeleting(null);
    } catch (error) { report(error); }
    finally { mutation.current = false; setMutating(false); }
  }
  async function restoreProject(file?: File) {
    if (mutation.current) return;
    mutation.current = true; setMutating(true);
    try {
      const selection = file ?? await pickBoxFile("3dbox", "导入 3D-BOX 项目");
      if (!selection) return;
      const p = await importBoxArchive(selection);
      records.current.set(p.id, p); setProjects([...records.current.values()]); setActive(p.id); setError(null);
    } catch (error) { report(error); }
    finally { mutation.current = false; setMutating(false); }
  }
  async function renameProject(title: string) {
    const original = renaming && records.current.get(renaming);
    if (!original || mutation.current) return;
    const name = title.trim();
    if (!name) { setRenameError("请输入项目名称"); return; }
    if (name === original.name) { renameDialog.current?.close(); return; }
    mutation.current = true;
    setMutating(true);
    try {
      const project = { ...original, name, updatedAt: Date.now() };
      await saveProject(project);
      records.current.set(project.id, project);
      setProjects([...records.current.values()]);
      renameDialog.current?.close();
    } catch { setRenameError("未能保存项目名称，请重试"); }
    finally { mutation.current = false; setMutating(false); }
  }
  const save = (p: BoxProject) => { void update(p).catch(report); };

  return <section className="three-box" aria-label="3D-BOX">
    {current ? <BoxEditor key={current.id} project={current} model={model} models={models} changeModel={setModel} onError={report}
      onChange={save} onHome={() => { setActive(null); setError(null); }} onCreate={() => void create()}
      onDelete={() => { if (!current.task) setDeleting(current); }} onGenerate={(p, refs, selected) => generate(current, p, refs, selected)}
      onSendToCanvas={onSendToCanvas} busy={submitting || !!current.task}/> : <>
      <aside className="box-home__rail" aria-label="创作导航">
        <button type="button" className="box-home__brand" onClick={onClose}><Clapperboard size={23}/>无限画布</button>
        <button type="button" onClick={onClose}><LayoutGrid size={17}/>无限画布</button>
        <button type="button" onClick={onStudio}><Sparkles size={17}/>创作台</button>
        <small>创作</small>
        <button type="button" aria-current="page" onClick={() => titleRef.current?.focus()}><Box size={17}/>3D-BOX</button>
        <button type="button" onClick={() => homeProjects.current?.scrollIntoView({ block: "start" })}><FolderOpen size={17}/>我的 3D-BOX</button>
        <button type="button" className="box-home__back" onClick={onClose}><ArrowLeft size={17}/>返回画布</button>
      </aside>
      <main className="box-home" aria-label="3D-BOX 首页">
        <div className="box-home__header"><button type="button" disabled={loading || mutating} onClick={() => {
          if (isDesktopRuntime()) void restoreProject(); else importProject.current?.click();
        }}><FolderOpen size={15}/>导入 3D-BOX</button>
          <button type="button" onClick={onClose}><ArrowLeft size={15}/>返回画布</button>
          <input type="file" accept=".3dbox" ref={importProject} hidden onChange={e => {
            const file = e.target.files?.[0]; e.currentTarget.value = "";
            if (file) void restoreProject(file);
          }}/></div>
        <section className="box-home__hero" aria-labelledby="box-title">
          <div className="box-home__reel" aria-hidden="true">{[0, 1, 2, 3, 4, 0].map((index, i) => <div key={i}>
            <img src={`/three-box/reel-${index}.webp`} alt="" draggable={false}/>
          </div>)}</div>
          <div className="box-home__grid" aria-hidden="true"/>
          <div className="box-home__heading"><h1 id="box-title" tabIndex={-1} ref={titleRef}>3D-BOX · 你的专业影视空间</h1>
            <p>Agent 轻松搭景，精准调度站位，手绘轨迹实现大片级运镜</p></div>
          <div className="box-home__input"><BoxComposer prompt={prompt} changePrompt={setPrompt} model={model} models={models}
            changeModel={setModel} ratio={ratio} changeRatio={setRatio} duration={duration} changeDuration={setDuration}
            busy={submitting || loading} onError={report} onSubmit={async refs => {
              const ok = await generate(null, prompt, refs, null); if (ok) setPrompt(""); return ok;
            }}/>
            <ul className="box-home__prompts">{prompts.map(([label, seed]) => <li key={label}><button type="button" onClick={() => setPrompt(seed)}><ArrowDownRight size={16}/>{label}</button></li>)}</ul>
            <div className="box-home__scene-presets" role="group" aria-label="官方场景预设">
              {OFFICIAL_SCENE_PRESETS.map(preset => (
                <button key={preset.title} type="button" className="box-home__scene-chip" onClick={() => setPrompt(preset.prompt)}>
                  {preset.title}
                </button>
              ))}
            </div>
          </div>
        </section>
        <section className="box-home__projects" ref={homeProjects} aria-label="我的 3D-BOX"><h2>我的 3D-BOX</h2>
          <div className="box-home__cards" aria-busy={loading}>
            <article className="box-card"><button type="button" disabled={loading || mutating} onClick={() => void create()}><ProjectImage/>
              <span><Plus size={16}/>新建空白 3D-BOX</span></button></article>
            <article className="box-card"><button type="button" disabled={loading || mutating} onClick={() => void create(true)}>
              <ProjectImage><SceneArt index={4}/></ProjectImage><span>【示例】古代街景一镜到底</span></button></article>
            {sorted.map(p => <article className="box-card" key={p.id}><button type="button" onClick={() => { setError(null); setActive(p.id); }}><ProjectImage project={p}/>
              <span>{p.name}</span></button><div className="box-card__meta"><time dateTime={new Date(p.updatedAt).toISOString()}>{new Date(p.updatedAt).toLocaleDateString("zh-CN")}</time>
              {p.task && <small>生成中</small>}{p.error && <small>生成失败</small>}
              <BoxPopover label={`更多操作：${p.name}`} trigger={<Ellipsis size={17}/>}>{close => <>
                <button type="button" disabled={mutating || !!p.task} onClick={() => {
                  close(); setRenameError(""); setRenaming(p.id);
                }}><Pencil size={14}/>重命名</button>
                <button type="button" disabled={mutating || !!p.task} onClick={() => { close(); if (mutation.current) return;
                  setMutating(true); mutation.current = true; void duplicateProject(p).then(next => {
                    records.current.set(next.id, next); setProjects([...records.current.values()]);
                  }).catch(report).finally(() => { mutation.current = false; setMutating(false); }); }}><Copy size={14}/>复制项目</button>
                <button type="button" disabled={mutating || !!p.task} onClick={() => { close(); setDeleting(p); }}><Trash2 size={14}/>删除项目</button>
              </>}</BoxPopover></div></article>)}
          </div>
        </section>
        <div className="box-home__help"><Tool label="帮助信息" action={() => setHelp(!help)}><CircleHelp size={22}/></Tool>
          {help && <div role="status">Alt / 右键拖动平移，滚轮缩放。编辑器快捷键：1 场景调度，3 成片预演，空格播放，Shift+A 添加场景元素。</div>}</div>
      </main>
    </>}
    <dialog ref={confirmDelete} className="box-dialog" aria-label="删除 3D-BOX" onClose={() => setDeleting(null)}>
      <header><strong>删除 3D-BOX</strong></header><p>永久删除「{deleting?.name}」及其项目文件？</p>
      <footer><button type="button" disabled={mutating} onClick={() => confirmDelete.current?.close()}>取消</button>
        <button type="button" className="box-danger" disabled={mutating} onClick={() => void remove()}>删除</button></footer>
    </dialog>
    <dialog ref={renameDialog} className="box-dialog" aria-label="重命名 3D-BOX" onClose={() => setRenaming(null)}
      onCancel={event => { if (mutation.current) event.preventDefault(); }}>
      {renaming && <form onSubmit={event => {
        event.preventDefault();
        const value = new FormData(event.currentTarget).get("title");
        if (typeof value === "string") void renameProject(value);
      }}>
        <header><strong>重命名</strong></header>
        <input className="box-dialog__field" type="text" name="title" aria-label="项目名称" autoFocus
          onFocus={event => event.currentTarget.select()} defaultValue={records.current.get(renaming)?.name} maxLength={100}/>
        {renameError && <p role="alert">{renameError}</p>}
        <footer><button type="button" disabled={mutating} onClick={() => renameDialog.current?.close()}>取消</button>
          <button type="submit" className="box-primary" disabled={mutating}>保存</button></footer>
      </form>}
    </dialog>
    {error && <div className="box-error"><ErrorAlert error={error.error} label="3D-BOX"/>
      <Tool label="关闭提示" action={() => setError(null)}><X size={16}/></Tool></div>}
  </section>;
}
