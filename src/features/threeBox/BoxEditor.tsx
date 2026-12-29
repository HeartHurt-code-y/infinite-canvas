import { useEffect, useLayoutEffect, useRef, useState, type FormEvent, type ReactNode } from "react";
import { ArrowLeft, Box, Camera, Check, ChevronDown, Circle, Clock3, Download, Expand, Film, Folder, Lightbulb, Maximize, MousePointer2, Move, PanelRight, Pause, Pencil, Play, Plus, Redo2, Rotate3D, Scan, Share2, Trash2, Triangle, Undo2, UserRound, X } from "lucide-react";
import { isDesktopRuntime, type PromptReferenceInput } from "../../lib/backend";
import { BoxComposer, BoxPopover, RatioMenu } from "./BoxComposer";
import { actorMotions, aspect, makeObject, objectLabels, saveModel, shotAt, totalSeconds, type AssetPart, type BoxModel, type BoxObject, type BoxProject, type Kind, type PartEdit, type Vec } from "./boxProject";
import { BoxViewport, videoTypes } from "./boxViewport";
import { pickBoxFile, saveBoxArchive } from "./boxArchive";
import { BoxAssetTree, BoxSeparator, type AssetAddress } from "./BoxAssetTree";

export function Tool({ label, children, action, pressed, disabled }: { label: string; children: ReactNode;
  action: () => void; pressed?: boolean; disabled?: boolean | undefined }) {
  return <button type="button" aria-label={label} data-tooltip={label} aria-pressed={pressed} disabled={disabled} onClick={action}>{children}</button>;
}

type ExportMode = "video" | "image" | "glb";
type EditorTool = "orbit" | "translate" | "rotate" | "scale" | "path";
const clock = (time: number) => `${Math.floor(time / 60).toString().padStart(2, "0")}:${Math.floor(time % 60).toString().padStart(2, "0")}`;
const icons: Record<Kind, typeof Box> = { sphere: Circle, box: Box, pyramid: Triangle, actor: UserRound,
  sun: Lightbulb, point: Lightbulb, spot: Lightbulb, camera: Camera, glb: Box };

export function BoxEditor({ project, model, models, changeModel, onChange, onHome, onCreate, onDelete, onError, onGenerate,
  onSendToCanvas, busy }: {
  project: BoxProject; model: string; models: BoxModel[]; changeModel: (value: string) => void;
  onChange: (p: BoxProject) => void; onHome: () => void; onCreate: () => void; onDelete: () => void; onError: (e: unknown) => void;
  onGenerate: (prompt: string, refs: PromptReferenceInput[], selected: string | null) => Promise<boolean>;
  onSendToCanvas: (path: string) => Promise<boolean>; busy: boolean;
}) {
  const [selected, select] = useState<string | null>(null);
  const [selectedPart, selectPart] = useState<string | undefined>();
  const [assetParts, setAssetParts] = useState<Record<string, AssetPart[]>>({});
  const [tool, setTool] = useState<EditorTool>("orbit");
  const [time, setTime] = useState(0);
  const [playing, play] = useState(false);
  const [preview, setPreview] = useState(false);
  const [timeline, setTimeline] = useState(true);
  const [sidebar, setSidebar] = useState(true);
  const [zoom, setZoom] = useState(1);
  const [speed, setSpeed] = useState(1);
  const [prompt, setPrompt] = useState("");
  const [past, setPast] = useState<BoxProject[]>([]);
  const [future, setFuture] = useState<BoxProject[]>([]);
  const [exportMode, setExportMode] = useState<ExportMode>("video");
  const [exportProgress, setExportProgress] = useState<number | null>(null);
  const [mime, setMime] = useState(() => videoTypes()[0] ?? "");
  const [sharing, setSharing] = useState(false);
  const [adding, setAdding] = useState(false);
  const [assetWidth, setAssetWidth] = useState(240);
  const [assetHeight, setAssetHeight] = useState(160);
  const host = useRef<HTMLDivElement>(null);
  const monitor = useRef<HTMLCanvasElement>(null);
  const scene = useRef<BoxViewport | null>(null);
  const glb = useRef<HTMLInputElement>(null);
  const exportDialog = useRef<HTMLDialogElement>(null);
  const shareDialog = useRef<HTMLDialogElement>(null);
  const exportAbort = useRef<AbortController>(null);
  const mounted = useRef(true);
  const lastChange = useRef(project);
  const live = useRef({ change: onChange, error: onError, select, update: (_id: string, _patch: Partial<BoxObject>) => {} });
  const duration = totalSeconds(project.shots);
  const tickSeconds = Math.max(1, Math.ceil(duration / 8));
  const ticks = Array.from({ length: Math.floor(duration / tickSeconds) + 1 }, (_, i) => i * tickSeconds);
  const current = shotAt(project.shots, time)?.shot;
  const object = project.objects.find(o => o.id === selected);
  const durationRatio = aspect(project.ratio);
  const blockEdits = busy || exportProgress !== null;
  const w = Math.round(Math.min(1920, 1920 * durationRatio) / 2) * 2;
  const h = Math.round(w / durationRatio / 2) * 2;

  function commit(update: (p: BoxProject) => BoxProject) {
    if (blockEdits) return;
    const before = lastChange.current;
    const after = { ...update(before), updatedAt: Date.now() };
    setPast(items => [...items.slice(-49), before]); setFuture([]);
    lastChange.current = after; onChange(after);
  }
  function updateObject(id: string, patch: Partial<BoxObject>) {
    commit(p => ({ ...p, objects: p.objects.map(item => item.id === id ? { ...item, ...patch } : item) }));
  }
  function selectAsset(address: AssetAddress) {
    select(address.objectId);
    selectPart(address.part);
    setTool(address.part ? "orbit" : "translate");
  }
  function updatePart(address: AssetAddress, patch: Partial<PartEdit>) {
    const { objectId, part: path } = address;
    if (!path) return;
    commit(p => ({ ...p, objects: p.objects.map(item => {
      if (item.id !== objectId) return item;
      const edits = item.parts ?? [];
      const existing = edits.find(edit => edit.path === path);
      return { ...item, parts: [...edits.filter(edit => edit.path !== path), { ...existing, ...patch, path }] };
    }) }));
  }
  function restore(previous: boolean) {
    const stack = previous ? past : future;
    const target = stack.at(-1); if (!target || blockEdits) return;
    const current = lastChange.current;
    if (previous) { setPast(stack.slice(0, -1)); setFuture([...future, current]); }
    else { setFuture(stack.slice(0, -1)); setPast([...past, current]); }
    const next = { ...current, name: target.name, ratio: target.ratio, objects: target.objects, shots: target.shots, updatedAt: Date.now() };
    lastChange.current = next; onChange(next);
  }
  useLayoutEffect(() => {
    if (lastChange.current.task && !project.task && !project.error && project.objects !== lastChange.current.objects) {
      const before = lastChange.current;
      setPast(items => [...items.slice(-49), before]); setFuture([]);
    }
    lastChange.current = project;
    live.current = { change: onChange, error: onError, select, update: updateObject };
  });
  useLayoutEffect(() => {
    if (!host.current || !monitor.current) return;
    mounted.current = true;
    try {
      scene.current = new BoxViewport(host.current, {
        select: id => { selectPart(undefined); live.current.select(id); }, transform: (id, patch) => live.current.update(id, patch),
        path: (id, points) => live.current.update(id, { path: points }), error: error => live.current.error(error),
        parts: (id, parts) => setAssetParts(current => ({ ...current, [id]: parts })),
      }, monitor.current);
    } catch (error) { live.current.error(error); }
    return () => { mounted.current = false; exportAbort.current?.abort(); scene.current?.dispose(); scene.current = null; };
  }, []);
  useLayoutEffect(() => {
    scene.current?.update({ project, time: Math.min(time, duration), selected, preview, tool: blockEdits ? "orbit" : tool });
  }, [project, time, duration, selected, preview, tool, blockEdits]);
  useEffect(() => {
    if (!playing || duration <= 0) return;
    const start = performance.now();
    let frame = 0;
    // Capture the position once, then follow wall time instead of accumulating frame drift.
    const startAt = time;
    const tick = (now: number) => {
      const value = Math.min(duration, startAt + (now - start) / 1000 * speed);
      setTime(value); if (value >= duration) play(false); else frame = requestAnimationFrame(tick);
    };
    frame = requestAnimationFrame(tick);
    return () => cancelAnimationFrame(frame);
  // `time` is updated by this RAF; including it would restart the clock on every frame.
  }, [playing, duration, speed]);

  function togglePlay() { if (time >= duration) setTime(0); play(!playing); }
  function add(kind: Kind, title?: string, blobKey?: string) {
    if (blockEdits) return;
    const entry = makeObject(kind, title ?? `${objectLabels[kind]} ${project.objects.filter(o => o.kind === kind).length + 1}`);
    if (blobKey) entry.blobKey = blobKey;
    commit(p => ({ ...p, objects: [...p.objects, entry] })); selectAsset({ objectId: entry.id });
  }
  async function importGlb(file?: File) {
    try {
      const selected = file ?? await pickBoxFile("glb", "导入 GLB 模型");
      if (!selected || !mounted.current) return;
      const key = await saveModel(project.id, selected);
      if (mounted.current) add("glb", selected.name, key);
    } catch (error) { onError(error); }
  }
  const addShot = () => {
    if (object?.kind !== "camera") return;
    commit(p => ({ ...p, shots: [...p.shots, { id: crypto.randomUUID(), cameraId: object.id, name: object.name, seconds: 5 }] }));
  };
  function remove(id: string) {
    commit(p => ({ ...p, objects: p.objects.filter(o => o.id !== id), shots: p.shots.filter(s => s.cameraId !== id) }));
    if (selected === id) select(null);
  }
  function actionKey(e: React.KeyboardEvent) {
    if (e.nativeEvent.isComposing || e.keyCode === 229 || e.defaultPrevented ||
      (e.target instanceof Element && e.target.closest("input,textarea,button,summary,select,[contenteditable],dialog"))) return;
    if (e.code === "Space") { e.preventDefault(); togglePlay(); }
    if (e.key === "1") setPreview(false);
    if (e.key === "3") setPreview(true);
    if (e.shiftKey && e.code === "KeyA") { e.preventDefault(); setSidebar(true); setAdding(true); }
    if ((e.ctrlKey || e.metaKey) && e.code === "KeyZ") { e.preventDefault(); restore(!e.shiftKey); }
    if (e.key === "Delete" && selected) {
      if (selectedPart) { updatePart({ objectId: selected, part: selectedPart }, { removed: true }); selectPart(undefined); }
      else remove(selected);
    }
    if (e.key === "Escape") { setTool("orbit"); select(null); setAdding(false); }
  }

  async function exportFile(mode: ExportMode, toCanvas = false, viewOnly = false) {
    const view = scene.current;
    if (!view || exportAbort.current) return;
    if (mode === "video" && (!mime || !duration)) { onError(new Error("请添加镜头，并选择当前设备支持的视频格式")); return; }
    const abort = new AbortController(); exportAbort.current = abort;
    setExportProgress(0); play(false);
    const ext = mode === "image" ? "png" : mode === "glb" ? "glb" : mime.startsWith("video/mp4") ? "mp4" : "webm";
    const name = `${project.name.replace(/[<>:"/\\|?*\u0000-\u001f]/g, "_").slice(0, 100)}.${ext}`;
    try {
      let path: string | null = null;
      if (isDesktopRuntime() && !toCanvas) {
        const { save } = await import("@tauri-apps/plugin-dialog");
        path = await save({ defaultPath: name, filters: [{ name: ext.toUpperCase(), extensions: [ext] }] });
        if (!path) return;
      }
      const blob = mode === "image" ? await view.image(!viewOnly) : mode === "glb" ? await view.glb()
        : await view.video(mime, duration, setExportProgress, abort.signal);
      abort.signal.throwIfAborted();
      if (toCanvas) {
        const [{ appCacheDir, join }, { mkdir, remove, writeFile }] = await Promise.all([import("@tauri-apps/api/path"), import("@tauri-apps/plugin-fs")]);
        const dir = await join(await appCacheDir(), "3d-box", crypto.randomUUID());
        await mkdir(dir, { recursive: true }); path = await join(dir, name);
        await writeFile(path, new Uint8Array(await blob.arrayBuffer()));
        if (await onSendToCanvas(path)) await remove(path).then(() => remove(dir)).catch(() => {});
      } else if (path) {
        const { writeFile } = await import("@tauri-apps/plugin-fs"); await writeFile(path, new Uint8Array(await blob.arrayBuffer()));
      } else {
        const url = URL.createObjectURL(blob); const anchor = document.createElement("a"); anchor.href = url; anchor.download = name;
        anchor.click(); window.setTimeout(() => URL.revokeObjectURL(url), 5_000);
      }
      exportDialog.current?.close();
    } catch (error) { if (!abort.signal.aborted) onError(error); }
    finally { exportAbort.current = null; if (mounted.current) setExportProgress(null); }
  }
  function rename(e: FormEvent<HTMLFormElement>) {
    e.preventDefault(); const value = new FormData(e.currentTarget).get("name");
    if (typeof value === "string" && value.trim() && value.trim() !== project.name) commit(p => ({ ...p, name: value.trim() }));
  }
  function returnHome() {
    const frame = monitor.current;
    if (!frame || busy) { onHome(); return; }
    frame.toBlob(thumbnail => {
      if (!mounted.current) return;
      if (thumbnail) onChange({ ...lastChange.current, thumbnail });
      onHome();
    }, "image/webp", 0.8);
  }
  function updateVector(field: "position" | "rotation" | "scale" | "target", index: number, value: string) {
    if (!object || !value.trim()) return;
    const data = Number(value);
    if (!Number.isFinite(data) || Math.abs(data) > 10000 || (field === "scale" && data < 0.01)) return;
    const vec: Vec = [...(object[field] ?? [0, 0.8, 0])]; vec[index] = data;
    if (vec.every((n, i) => n === object[field]?.[i])) return;
    updateObject(object.id, { [field]: vec });
  }

  return <main className="box-editor" aria-label="动画预演编辑器" tabIndex={-1} onKeyDown={actionKey}>
    <div className="box-editor__work" style={{ gridTemplateColumns: sidebar && !preview ? `minmax(0,1fr) ${assetWidth}px` : "minmax(0,1fr)" }}>
      <div className="box-editor__stage">
        <div className="box-editor__viewport" ref={host} data-tool={tool}/>
        <div className="box-editor__left">
          <BoxPopover label="项目菜单" trigger={<><Box size={16}/><ChevronDown size={12}/></>}>{close => <>
            <button type="button" onClick={returnHome}><ArrowLeft size={14}/>查看全部 3D-BOX</button>
            <button type="button" onClick={onCreate}><Plus size={14}/>创建新 3D-BOX</button>
            <button type="button" onClick={() => { onChange(lastChange.current); close(); }}><Check size={14}/>保存 3D-BOX</button>
            <button type="button" onClick={onDelete}><Trash2 size={14}/>删除当前 3D-BOX</button>
          </>}</BoxPopover>
          <form onSubmit={rename}><input key={project.name} name="name" aria-label="项目名称" defaultValue={project.name} maxLength={100} disabled={blockEdits}
            onBlur={e => e.currentTarget.form?.requestSubmit()}/></form>
          <Tool label={sidebar ? "收起项目资产" : "展开项目资产"} pressed={sidebar && !preview} action={() => { if (preview) { setPreview(false); setSidebar(true); } else setSidebar(!sidebar); }}><PanelRight size={15}/></Tool>
        </div>
        <div className="box-editor__ops">
          <Tool label={timeline ? "关闭时间轴" : "打开时间轴"} pressed={timeline} action={() => setTimeline(!timeline)}><Clock3 size={15}/></Tool>
          <Tool label="截取当前视窗" action={() => void exportFile("image", false, true)} disabled={blockEdits}><Camera size={15}/></Tool>
          <RatioMenu ratio={project.ratio} change={ratio => commit(p => ({ ...p, ratio }))}/>
          <Tool label="撤销" action={() => restore(true)} disabled={!past.length || blockEdits}><Undo2 size={15}/></Tool>
          <Tool label="重做" action={() => restore(false)} disabled={!future.length || blockEdits}><Redo2 size={15}/></Tool>
        </div>
        <div className="box-editor__mode" role="toolbar" aria-label="3D-BOX 工具栏">
          <button type="button" aria-pressed={!preview} onClick={() => setPreview(false)}><UserRound size={15}/>场景调度</button>
          <button type="button" aria-pressed={preview} onClick={() => setPreview(true)}><Film size={15}/>成片预演</button>
        </div>
        {(!sidebar || preview) && <div className="box-editor__floating-actions"><Tool label="分享 3D-BOX" action={() => shareDialog.current?.showModal()}><Share2 size={15}/></Tool>
          <button type="button" className="box-primary" onClick={() => exportDialog.current?.showModal()}><Download size={15}/>导出</button></div>}
        {selected && !selectedPart && !preview && <div className="box-editor__tools" aria-label="物体工具">
          <Tool label="选择 / 旋转视图" pressed={tool === "orbit"} action={() => setTool("orbit")}><MousePointer2 size={16}/></Tool>
          <Tool label="移动" pressed={tool === "translate"} action={() => setTool("translate")}><Move size={16}/></Tool>
          <Tool label="旋转" pressed={tool === "rotate"} action={() => setTool("rotate")}><Rotate3D size={16}/></Tool>
          <Tool label="缩放" pressed={tool === "scale"} action={() => setTool("scale")}><Scan size={16}/></Tool>
          <Tool label="手绘轨迹" pressed={tool === "path"} action={() => { play(false); setTool(tool === "path" ? "orbit" : "path"); }}><Pencil size={16}/></Tool>
        </div>}
        {tool === "path" && selected && !preview && <div className="box-editor__hint">在场景地面拖动，绘制「{object?.name}」的运动轨迹</div>}
        <div className="box-editor__monitor" hidden={preview}>
          <div><Camera size={13}/><span>{current?.name ?? "机位"}</span><Tool label="播放机位预览" action={togglePlay}>{playing ? <Pause size={13}/> : <Play size={13}/>}</Tool>
            <Tool label="在机位视角中打开预览" action={() => setPreview(true)}><Maximize size={13}/></Tool></div>
          <canvas ref={monitor} width={320} height={Math.round(320 / durationRatio)} aria-label="机位预览"/>
        </div>
        <div className="box-editor__composer">
          {project.history?.length ? <BoxPopover label="对话记录" trigger={<>对话记录 <ChevronDown size={12}/></>}>
            {() => <ol className="box-agent-history">{project.history?.map((item, i) => <li key={i}><strong>{item.prompt}</strong><span>{item.result}</span></li>)}</ol>}
          </BoxPopover> : null}
          {project.task && <div className="box-editor__status" role="status">Agent 正在搭建场景…</div>}
          {project.error && <div className="box-editor__status" role="alert">{project.error}</div>}
          <BoxComposer prompt={prompt} changePrompt={setPrompt} model={model} models={models} changeModel={changeModel} ratio={project.ratio}
            changeRatio={() => {}} duration={null} changeDuration={() => {}} compact busy={blockEdits} onError={onError}
            extra={<Tool label="标注：绘制选中元素的轨迹" pressed={tool === "path"} disabled={!selected || !!selectedPart || blockEdits} action={() => { setPreview(false); setTool(tool === "path" ? "orbit" : "path"); }}><Pencil size={15}/></Tool>}
            onSubmit={async refs => { const result = await onGenerate(prompt, refs, selected); if (result) setPrompt(""); return result; }}/>
        </div>
      </div>
      {sidebar && !preview && <aside className="box-editor__aside" aria-label="场景检查器">
        <BoxSeparator label="调整项目资产栏宽度" direction="vertical" value={assetWidth} min={200} max={420} onChange={setAssetWidth}/>
        <div className="box-editor__aside-top"><Tool label="收起项目资产" action={() => setSidebar(false)}><PanelRight size={16}/></Tool><span/>
          <Tool label="分享 3D-BOX" action={() => shareDialog.current?.showModal()}><Share2 size={15}/></Tool><button type="button" className="box-primary" onClick={() => exportDialog.current?.showModal()}><Download size={14}/>导出</button></div>
        <div className="box-editor__aside-title"><Folder size={15}/> 项目资产 <Tool label="添加到场景 · Shift+A" pressed={adding} action={() => setAdding(!adding)} disabled={blockEdits}><Plus size={16}/></Tool></div>
        {adding && <div className="box-add-menu">{Object.entries(objectLabels).map(([id, label]) => {
          const kind = id as Kind; const Icon = icons[kind];
          return <button key={id} type="button" onClick={() => {
            setAdding(false);
            if (kind !== "glb") add(kind);
            else if (isDesktopRuntime()) void importGlb();
            else glb.current?.click();
          }}><Icon size={15}/>{label}</button>;
        })}</div>}
        <input ref={glb} type="file" accept=".glb,model/gltf-binary" hidden onChange={e => {
          const file = e.target.files?.[0]; e.currentTarget.value = ""; if (!file) return;
          void importGlb(file);
        }}/>
        <BoxAssetTree objects={project.objects} parts={assetParts} height={assetHeight} disabled={blockEdits}
          selected={selected ? { objectId: selected, ...(selectedPart ? { part: selectedPart } : {}) } : null}
          onSelect={selectAsset} onFocus={address => { selectAsset(address); scene.current?.focus(address.objectId, address.part); }}
          onRename={(address, name) => { if (address.part) updatePart(address, { name }); else updateObject(address.objectId, { name }); }}
          onVisibility={(address, hidden) => { if (address.part) updatePart(address, { hidden }); else updateObject(address.objectId, { hidden }); }}
          onRemove={address => {
            if (address.part) {
              updatePart(address, { removed: true });
              if (selected === address.objectId && (selectedPart === address.part || selectedPart?.startsWith(`${address.part}/`))) {
                selectPart(undefined);
              }
            } else remove(address.objectId);
          }}/>
        <BoxSeparator label="调整项目资产列表高度" direction="horizontal" value={assetHeight} min={74} max={420} onChange={setAssetHeight}/>
        {object && !selectedPart && <div className="box-inspector" key={object.id}>
          <strong>{objectLabels[object.kind]}</strong>
          <label>名称<input key={object.name} defaultValue={object.name} maxLength={150} disabled={blockEdits} onBlur={e => {
            const value = e.target.value.trim(); if (value && value !== object.name) updateObject(object.id, { name: value });
          }}/></label>
          {(["position", "rotation", "scale", ...(object.kind === "camera" ? ["target"] : [])] as const).map(field => {
            const labels = { position: "位置", rotation: "旋转", scale: "缩放", target: "注视点" };
            const key = field as keyof typeof labels;
            return <fieldset key={key}><legend>{labels[key]}</legend>{["X", "Y", "Z"].map((axis, i) => {
              const n = (object[key] ?? [0, 0.8, 0])[i] ?? 0;
              return <label key={`${axis}-${n}`}>{axis}<input aria-label={`${labels[key]} ${axis}`} type="number" step={0.1} defaultValue={Math.round(n * 1000) / 1000}
                onBlur={e => updateVector(key, i, e.target.value)} onKeyDown={e => { if (e.key === "Enter") e.currentTarget.blur(); }} disabled={blockEdits}/></label>;
            })}</fieldset>;
          })}
          <label>颜色 <input type="color" value={object.color} disabled={blockEdits} onChange={e => updateObject(object.id, { color: e.target.value })}/></label>
          {object.kind === "actor" && <label>角色动作<select aria-label="角色动作" value={object.motion ?? (object.path?.length ? "walk" : "idle")}
            disabled={blockEdits} onChange={e => updateObject(object.id, { motion: e.target.value as keyof typeof actorMotions })}>
            {Object.entries(actorMotions).map(([value, label]) => <option value={value} key={value}>{label}</option>)}
          </select></label>}
          {object.kind === "camera" && <label>视野<input key={object.fov ?? 42} type="number" min={10} max={120} defaultValue={object.fov ?? 42} disabled={blockEdits}
            onBlur={e => { const value = Number(e.target.value); if (value >= 10 && value <= 120 && value !== (object.fov ?? 42)) updateObject(object.id, { fov: value }); }}/></label>}
          <label>隐藏<input type="checkbox" checked={!!object.hidden} disabled={blockEdits} onChange={e => updateObject(object.id, { hidden: e.target.checked })}/></label>
          {object.path?.length ? <button type="button" disabled={blockEdits} onClick={() => updateObject(object.id, { path: [] })}>清除轨迹</button> : null}
          {object.kind === "camera" && <button type="button" disabled={blockEdits} onClick={addShot}><Plus size={14}/>添加镜头</button>}
          <button type="button" disabled={blockEdits} onClick={() => remove(object.id)}><Trash2 size={14}/>删除元素</button>
        </div>}
      </aside>}
    </div>
    {timeline && <section className="box-timeline" aria-label="时间轴">
      <div className="box-timeline__bar"><Tool label={playing ? "暂停" : "播放"} pressed={playing} action={togglePlay} disabled={!duration}>{playing ? <Pause size={14}/> : <Play size={14}/>}</Tool>
        <BoxPopover label="播放速度" trigger={`${speed}x`}>{close => [0.25, 0.5, 1, 1.5, 2].map(rate => <button key={rate} type="button" onClick={() => { setSpeed(rate); close(); }}>{rate}x</button>)}</BoxPopover>
        <span>{clock(time)} / {clock(duration)}</span><input type="range" aria-label="时间轴缩放" min={1} max={4} step={0.25} value={zoom} onChange={e => setZoom(Number(e.target.value))}/></div>
      <div className="box-timeline__scroll"><div className="box-timeline__track" style={{ width: `${zoom * 100}%` }}>
        <div className="box-timeline__ruler" aria-hidden="true">{ticks.map(tick => <span key={tick} style={{ left: `${tick / Math.max(1, duration) * 100}%` }}>{tick}s</span>)}</div>
        <input type="range" aria-label="播放进度" min={0} max={duration || 1} step={0.01} value={Math.min(time, duration)}
          onChange={e => { play(false); setTime(Number(e.target.value)); }} disabled={!duration}/>
        {preview && <div className="box-timeline__shots">{project.shots.map((shot, i) => <div key={shot.id} style={{ flex: shot.seconds }}>
          <button type="button" aria-pressed={current?.id === shot.id} onClick={() => { play(false); setTime(totalSeconds(project.shots.slice(0, i))); select(shot.cameraId); }}><Film size={14}/>{shot.name}</button>
          <BoxPopover label={`编辑镜头：${shot.name}`} trigger={<ChevronDown size={13}/>}>{close => <>
            <label>时长（秒）<input type="number" min={0.5} max={60} step={0.5} defaultValue={shot.seconds} disabled={blockEdits} onBlur={e => {
              const seconds = Number(e.target.value); if (seconds >= 0.5 && seconds <= 60 && seconds !== shot.seconds) commit(p => ({ ...p, shots: p.shots.map(s => s.id === shot.id ? { ...s, seconds } : s) }));
            }}/></label>
            <button type="button" disabled={blockEdits || i === 0} onClick={() => { commit(p => {
              const shots = [...p.shots]; shots.splice(i - 1, 2, shot, shots[i - 1]!); return { ...p, shots };
            }); close(); }}>向前移动</button>
            <button type="button" disabled={blockEdits} onClick={() => { commit(p => ({ ...p, shots: p.shots.filter(s => s.id !== shot.id) })); close(); }}>删除镜头</button>
          </>}</BoxPopover>
        </div>)}</div>}
      </div></div>
    </section>}
    <dialog className="box-dialog" ref={exportDialog} aria-label="导出" onCancel={e => { if (exportAbort.current) e.preventDefault(); }}>
      <header><strong>{project.name}</strong><Tool label="关闭导出" action={() => exportDialog.current?.close()} disabled={exportProgress !== null}><X size={18}/></Tool></header>
      <div role="tablist" aria-label="导出类型">{([['video','视频'],['image','图片'],['glb','3D 资产']] as const).map(([value, label]) =>
        <button key={value} type="button" role="tab" aria-selected={exportMode === value} disabled={exportProgress !== null} onClick={() => setExportMode(value)}>{label}</button>)}</div>
      <dl><dt>格式</dt><dd>{exportMode === "glb" ? "GLB" : exportMode === "image" ? "PNG" : <select aria-label="格式" value={mime} onChange={e => setMime(e.target.value)}>
        {videoTypes().map(t => <option value={t} key={t}>{t.startsWith("video/mp4") ? "MP4" : "WebM"}</option>)}</select>}</dd>
        {exportMode !== "glb" && <><dt>导出画质</dt><dd>高清</dd><dt>分辨率</dt><dd>{w} × {h}</dd></>}</dl>
      {exportProgress !== null ? <footer><progress value={exportProgress} max={1}/><button type="button" onClick={() => exportAbort.current?.abort()}>取消</button></footer> :
        <footer><button type="button" onClick={() => void exportFile(exportMode)}><Download size={16}/>下载</button>
          {exportMode !== "glb" && isDesktopRuntime() && <button type="button" className="box-primary" onClick={() => void exportFile(exportMode, true)}>去画布生成</button>}</footer>}
    </dialog>
    <dialog ref={shareDialog} className="box-dialog" aria-label="分享 3D-BOX">
      <header><strong>分享 3D-BOX</strong><Tool label="关闭分享" action={() => shareDialog.current?.close()}><X size={18}/></Tool></header>
      <p>分享 .3dbox 文件，对方导入后可继续编辑场景、轨迹和镜头。</p><footer>
        <button type="button" onClick={() => { shareDialog.current?.close(); exportDialog.current?.showModal(); }}><Expand size={15}/>打开导出</button>
        <button type="button" className="box-primary" disabled={sharing} onClick={() => {
          setSharing(true); void saveBoxArchive(project).catch(onError).finally(() => setSharing(false));
        }}><Download size={15}/>保存项目文件</button></footer>
    </dialog>
  </main>;
}
