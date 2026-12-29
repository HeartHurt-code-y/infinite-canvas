import { useRef, useState } from "react";
import { ArrowDownUp, LayoutGrid, Palette } from "lucide-react";
import { ErrorAlert } from "../../components/ErrorAlert";
import { Icon } from "../../components/Icon";
import { useEscapeHandler } from "../../components/escapeArbiter";
import { backendErrorMessage, type MediaLibraryKind } from "../../lib/backend";
import { isVideoGenerationModel } from "../workspace/workspaceModel";
import { CreateSelect } from "./CreateSelect";
import { toolMediaSrc } from "./CreateToolPreview";
import { ShortDramaOptions } from "./ShortDramaOptions";
import { formatStoryboardTime, ShortDramaVideoThumbnail, type StoryboardVideoTool } from "./ShortDramaShotPreview";
import { ShortDramaProduction } from "./ShortDramaProduction";
import { ShortDramaRemakeAssistant, type DramaAssistantRequest } from "./ShortDramaRemakeAssistant";
import { dramaMarkets, dramaRatios, shortDramaRestyleMode } from "./shortDramaModel";
import { pickRemakeFiles, readRemakeFiles, remakeEpisodes, remakeLimits, type DramaRemake } from "./shortDramaRemakeModel";
import { dramaModelKey, type DramaProject } from "./useShortDrama";
import { useShortDramaFileDrop } from "./useShortDramaFileDrop";
import { remakeRunPending, useShortDramaRemake } from "./useShortDramaRemake";
import type { CreateModelOption, CreateReference } from "./useCreateSession";
import "./ShortDramaRemake.css";

type Stage = "sources" | "assets" | "shots";
type LookMenu = "style" | "ratio" | "market";
const stages = [
  { id: "sources", label: "上传原片", icon: "file-text" },
  { id: "assets", label: "资产库", icon: "folder-open" },
  { id: "shots", label: "分集视频", icon: "video-camera" },
] as const;

function modelOptions(options: readonly CreateModelOption[]) {
  return options.map(model => ({ value: dramaModelKey(model), label: model.displayName, description: model.providerName }));
}

export function ShortDramaRemake({ project, remake, models, onUpdate, onBack, onOpenCanvas, onPickAssets, onOpenShotTool, assistantBusy, assistantIssue, onOpenSettings, onSubmitAssistant }: {
  project: DramaProject;
  remake: DramaRemake;
  models: readonly CreateModelOption[];
  onUpdate: (apply: (project: DramaProject) => DramaProject) => void;
  onBack: () => void;
  onOpenCanvas: () => void;
  onOpenShotTool: (action: StoryboardVideoTool, source: CreateReference) => void;
  assistantBusy: boolean;
  assistantIssue: string;
  onOpenSettings: () => void;
  onSubmitAssistant: (request: DramaAssistantRequest) => void;
  onPickAssets: (kinds: readonly MediaLibraryKind[], limit: number, apply: (items: readonly CreateReference[]) => void) => void;
}) {
  const [stage, setStage] = useState<Stage>(() => remake.localization?.output ? "assets" : "sources");
  const [dialog, setDialog] = useState(false);
  const [picking, setPicking] = useState(false);
  const [fileIssue, setFileIssue] = useState("");
  const [ordering, setOrdering] = useState(false);
  const [inspector, setInspector] = useState(true);
  const [assistantExpanded, setAssistantExpanded] = useState(false);
  const [preview, setPreview] = useState<{ src: string; name: string } | null>(null);
  const [lookMenu, setLookMenu] = useState<{ kind: LookMenu; anchor: HTMLButtonElement } | null>(null);
  const [timelineEpisode, setTimelineEpisode] = useState<number | null>(null);
  const [sourceDurations, setSourceDurations] = useState<Record<string, number>>({});
  const [boardToolbar, setBoardToolbar] = useState<HTMLDivElement | null>(null);
  const sourcesPanel = useRef<HTMLElement>(null);
  const settingsDialog = useRef<HTMLDialogElement>(null);
  const confirmDialog = useRef<HTMLDialogElement>(null);
  const previewDialog = useRef<HTMLDialogElement>(null);
  const draggedEpisode = useRef<string | null>(null);
  const textModels = models.filter(item => item.operations.includes("text_generation"));
  const selectedText = textModels.find(model => dramaModelKey(model) === remake.analysisModelKey) ?? textModels[0];
  const videoModels = models.filter(model => remake.generationMode === "ordinary" ? isVideoGenerationModel(model)
    : Boolean(shortDramaRestyleMode(model, Boolean(project.preferences.ratio))));
  const videoModelKey = project.productionModels?.video;
  const selectedVideo = videoModelKey ? videoModels.find(model => dramaModelKey(model) === videoModelKey) : videoModels[0];
  const workflow = useShortDramaRemake(project, remake, selectedText, onUpdate);
  const ready = remake.episodes.length > 0 && remake.episodes.every(item => item.analysis?.output);
  const pending = remake.episodes.some(item => remakeRunPending(item.analysis));
  const localizing = remakeRunPending(remake.localization);
  const editingSources = !remake.locked && !workflow.preparing && !picking;
  const activeDialog = () => [previewDialog, confirmDialog, settingsDialog].find(ref => ref.current?.open)?.current;
  useEscapeHandler({ canHandle: () => Boolean(activeDialog()), handle: () => activeDialog()?.close() });

  function changePreferences(patch: Partial<DramaProject["preferences"]>) {
    onUpdate(item => ({ ...item, preferences: { ...item.preferences, ...patch,
      market: item.remake?.locked ? item.preferences.market : patch.market ?? item.preferences.market } }));
  }

  function toggleLook(kind: LookMenu, anchor: HTMLButtonElement) {
    setLookMenu(current => current?.kind === kind && current.anchor === anchor ? null : { kind, anchor });
  }

  function changeStage(next: Stage) {
    if (next === stage) return;
    setLookMenu(null);
    setTimelineEpisode(null);
    setStage(next);
  }

  async function addFiles(replaceId?: string, dropped?: string[]) {
    if (!editingSources) return;
    setFileIssue("");
    setPicking(true);
    try {
      const videos = dropped ? await readRemakeFiles(dropped) : await pickRemakeFiles(!replaceId);
      if (!videos.length) return;
      if (!replaceId && remake.episodes.length + videos.length > remakeLimits.count) throw new Error(`单个项目最多 ${remakeLimits.count} 集原片。`);
      const entries = remakeEpisodes(videos);
      workflow.update(current => ({ ...current, episodes: replaceId ? current.episodes.map(item => item.id === replaceId ? entries[0]! : item)
        : [...current.episodes, ...entries] }));
    } catch (failure) { setFileIssue(backendErrorMessage(failure)); }
    finally { setPicking(false); }
  }
  useShortDramaFileDrop(sourcesPanel, paths => {
    if (!settingsDialog.current?.open && !previewDialog.current?.open) void addFiles(undefined, paths);
  }, stage === "sources" && editingSources && !dialog);

  function move(id: string, index: number) {
    workflow.update(current => {
      if (current.locked) return current;
      const items = [...current.episodes];
      const from = items.findIndex(item => item.id === id);
      if (index < 0 || index >= items.length || from < 0 || from === index) return current;
      const [item] = items.splice(from, 1);
      if (!item) return current;
      items.splice(index, 0, item);
      return { ...current, episodes: items };
    });
  }

  function inspectSource(src: string, name: string) {
    setPreview({ src, name });
    previewDialog.current?.showModal();
  }

  const showInspector = stage !== "sources" && inspector;
  function openAnalysis() {
    if (remake.locked) { void workflow.analyze(); return; }
    if (!project.preferences.style.trim() || !project.preferences.market) {
      settingsDialog.current?.showModal();
      return;
    }
    setDialog(true);
    confirmDialog.current?.showModal();
  }

  const boardPreferences = <div className="drama-board-preferences">
    <button type="button" data-preference="market" aria-haspopup="dialog" aria-label="目标地区"
      data-tooltip={remake.locked ? "解析后目标地区已锁定" : "目标地区"} aria-expanded={lookMenu?.kind === "market"}
      disabled={remake.locked} onClick={event => toggleLook("market", event.currentTarget)}>{project.preferences.market || "目标地区"}</button>
    <button type="button" className="short-drama-remake__style" aria-haspopup="dialog" aria-label="风格库" data-tooltip="风格库"
      aria-expanded={lookMenu?.kind === "style"} onClick={event => toggleLook("style", event.currentTarget)}>
      <Palette size={15} /><span>{project.preferences.style || "选择画风"}</span></button>
    <button type="button" aria-haspopup="dialog" aria-label="全局比例" data-tooltip="全局比例"
      aria-expanded={lookMenu?.kind === "ratio"} onClick={event => toggleLook("ratio", event.currentTarget)}>
      <Icon name="rectangle" /><span>{project.preferences.ratio || "跟随原片"}</span></button>
  </div>;

  return <main className="create-main short-drama-project short-drama-remake" aria-label="短剧重制转绘" data-stage={stage} data-inspector={showInspector} data-assistant-expanded={showInspector && assistantExpanded}>
    <aside className="short-drama-remake__rail">
      <button type="button" onClick={onBack} aria-label="短剧首页" data-tooltip="短剧首页"><Icon name="caret-left" /></button>
      <nav aria-label="重制转绘流程">
        {stages.map(item => <button type="button" key={item.id} aria-label={item.label} data-tooltip={item.label}
          aria-pressed={stage === item.id} disabled={item.id !== "sources" && !remake.localization?.output}
           onClick={() => changeStage(item.id)}><Icon name={item.icon} /></button>)}
      </nav>
    </aside>
    <header className="short-drama-remake__header">
      <input aria-label="项目名称" value={project.title} maxLength={60} onChange={event => onUpdate(item => ({ ...item, title: event.target.value }))} />
      {stage === "assets" && <div className="drama-remake-library__view" role="group" aria-label="资产库视图">
        <button type="button" aria-pressed="true"><LayoutGrid size={14} />列表</button>
        <button type="button" onClick={onOpenCanvas}><Icon name="rectangle" />画布</button>
      </div>}
      <div className="short-drama-remake__board-toolbar" ref={setBoardToolbar} />
      <div className="short-drama-remake__preferences">
        {boardPreferences}
        <button type="button" aria-label="解析与成片设置" data-tooltip="解析与成片设置" onClick={() => settingsDialog.current?.showModal()}><Icon name="gear-six" /></button>
        {stage !== "sources" && <button type="button" aria-label={showInspector ? "收起短剧助手" : "展开短剧助手"} data-tooltip="短剧助手"
          aria-pressed={showInspector} onClick={() => setInspector(value => !value)}><Icon name="book-open-text" /></button>}
      </div>
    </header>
    {stage === "sources" ? <section ref={sourcesPanel} className="short-drama-remake__sources" aria-label="上传原片">
      <div className="short-drama-remake__title">
        <div><h1>上传原片</h1><p>支持上传至多{remakeLimits.count}集原片，仅支持 <em>MP4、MOV</em> 格式，单集时长不超过 <em>300秒</em>。解析前可修改集名、顺序，并增删分集</p></div>
        <div><button type="button" aria-pressed={ordering} disabled={!editingSources || remake.episodes.length < 2}
          onClick={() => setOrdering(value => !value)}><ArrowDownUp size={15} />{ordering ? "完成排序" : "调整顺序"}</button>
          <button type="button" disabled={!editingSources || remake.episodes.length >= remakeLimits.count} onClick={() => void addFiles()}><Icon name="plus" />添加原片</button></div>
      </div>
      <ol className="short-drama-remake__episodes">{remake.episodes.map((episode, index) => {
        const media = episode.analysisPreview ?? episode.reference;
        const src = toolMediaSrc(media);
        const current = episode.analysis;
        const duration = episode.probe?.durationSeconds ?? sourceDurations[episode.id];
        const status = remake.localization?.output ? "本土化完成" : current?.output ? "解析完成" : current?.error ? "解析失败" : current ? "解析中" : "待解析";
        const name = episode.name && episode.name !== episode.reference.name.replace(/\.[^.]+$/, "") ? episode.name : episode.reference.name;
        return <li key={episode.id} draggable={ordering && editingSources}
          onDragStart={event => { if (ordering && editingSources) { draggedEpisode.current = episode.id; event.dataTransfer.effectAllowed = "move"; event.dataTransfer.setData("text/plain", episode.id); } }}
          onDragEnd={() => { draggedEpisode.current = null; }}
          onDragOver={event => { if (draggedEpisode.current) event.preventDefault(); }}
          onDrop={event => { if (!draggedEpisode.current) return; event.preventDefault(); move(draggedEpisode.current, index); draggedEpisode.current = null; }}>
          <button className="short-drama-remake__preview" type="button" disabled={!src} aria-label={`预览第 ${index + 1} 集原片`}
            onClick={() => { if (src) inspectSource(src, episode.name ?? episode.reference.name); }}>
            {src ? <ShortDramaVideoThumbnail src={src} path={media.path} onDuration={seconds => {
              if (!episode.probe) {
                setSourceDurations(previous => previous[episode.id] === seconds ? previous : { ...previous, [episode.id]: seconds });
              }
            }} /> : <Icon name="video-camera" />}
          </button>
          <div className="short-drama-remake__episode-body"><span className="short-drama-remake__episode-status" role="status"
            data-complete={Boolean(remake.localization?.output || current?.output)} data-error={Boolean(current?.error)}>{status}</span>
            <strong>第 {index + 1} 集</strong>
            <div className="short-drama-remake__episode-meta">
              {duration !== undefined && <><span>{formatStoryboardTime(duration)}</span><i aria-hidden="true" /></>}
              {remake.locked ? <span title={episode.reference.name}>{name}</span>
                : <input className="short-drama-remake__episode-name" aria-label={`第 ${index + 1} 集名称`} maxLength={80}
                  value={episode.name ?? episode.reference.name} disabled={!editingSources} onChange={event => {
                    const value = event.target.value;
                    workflow.update(draft => ({ ...draft, episodes: draft.episodes.map(item => item.id === episode.id ? { ...item, name: value } : item) }));
                  }} />}
            </div>
            {current?.error && <ErrorAlert error={current.error} />}
            <div className="short-drama-remake__episode-actions">
            {ordering && <><button type="button" aria-label={`上移第 ${index + 1} 集`} disabled={index === 0 || !editingSources} onClick={() => move(episode.id, index - 1)}><Icon name="arrow-up" /></button>
              <button type="button" aria-label={`下移第 ${index + 1} 集`} disabled={index >= remake.episodes.length - 1 || !editingSources} onClick={() => move(episode.id, index + 1)}><Icon name="arrow-down" /></button></>}
              <button type="button" disabled={!editingSources} aria-label={`移除第 ${index + 1} 集`} data-tooltip="移除原片"
                onClick={() => workflow.update(item => ({ ...item, episodes: item.episodes.filter(value => value.id !== episode.id) }))}><Icon name="trash" /></button>
              <button type="button" disabled={!editingSources} onClick={() => void addFiles(episode.id)}>重新上传</button>
            </div>
          </div>
        </li>;
      })}</ol>
      {(fileIssue || workflow.issue) && <ErrorAlert error={fileIssue || workflow.issue} />}
      {remake.localization?.error && <ErrorAlert error={remake.localization.error} />}
      <footer>
        <span>{remake.localization?.output ? "资产本土化完成，将前往资产库查看和编辑解析结果" : ready ? "原片解析完成，可以开始资产本土化" : "确认原片顺序后开始解析"}</span>
        {!ready ? <button type="button" disabled={!selectedText || !remake.episodes.length || pending || workflow.preparing || picking}
          onClick={openAnalysis}>{pending || workflow.preparing ? "正在解析原片" : remake.locked ? "重新解析未完成的剧集" : "确认顺序并解析"}</button>
          : <button type="button" disabled={!remake.localization?.output && (!selectedText || localizing)} onClick={remake.localization?.output ? () => changeStage("assets") : workflow.localize}>
            {localizing ? "正在本土化" : remake.localization?.output ? "下一步" : remake.localization?.error ? "重新本土化" : "资产本土化"}</button>}
      </footer>
    </section> : <section className="short-drama-remake__production">
      {stage === "shots" && remake.episodes.filter(episode => episode.script?.error).map(episode => <ErrorAlert key={episode.id} error={episode.script!.error!} />)}
      <ShortDramaProduction key={`${project.id}:${stage}`} project={project} document={stage} models={models}
        disabled={remake.episodes.some(item => remakeRunPending(item.script))} onPickAssets={onPickAssets} onUpdate={onUpdate}
        onOpenCanvas={onOpenCanvas} onOpenEpisodes={() => changeStage("shots")} onBackSources={() => changeStage("sources")}
        onOpenTimeline={episode => { setTimelineEpisode(episode); setStage("shots"); }} initialTimelineEpisode={timelineEpisode}
        boardToolbar={boardToolbar} boardPreferences={boardPreferences} onOpenShotTool={onOpenShotTool}
        onGeneratePlan={episode => { if (episode) void workflow.plan(episode.number); }} onGenerateAllPlans={() => void workflow.planAll()} />
    </section>}
    {showInspector && <ShortDramaRemakeAssistant project={project} models={textModels} busy={assistantBusy} issue={assistantIssue}
      expanded={assistantExpanded} onExpand={() => setAssistantExpanded(value => !value)} onOpenSettings={onOpenSettings}
      onPickAssets={onPickAssets} onSubmit={onSubmitAssistant}
      onModelChange={key => onUpdate(item => ({ ...item, assistantModelKey: key }))} />}
    {lookMenu && <ShortDramaOptions key={lookMenu.kind} menu={lookMenu.kind} anchor={lookMenu.anchor} mode="restyle"
      preferences={project.preferences} analysisModels={textModels} onChange={changePreferences} onClose={() => setLookMenu(null)} />}
    <dialog className="short-drama-modal short-drama-remake__dialog" ref={settingsDialog} aria-label="解析与成片设置">
      <header><h2>解析与成片设置</h2><button type="button" aria-label="关闭" onClick={() => settingsDialog.current?.close()}><Icon name="x" /></button></header>
      <div className="short-drama-remake__settings">
        <label>风格<input value={project.preferences.style} onChange={event => changePreferences({ style: event.target.value, styleDescription: event.target.value })} /></label>
        <div>目标地区{remake.locked ? <strong>{project.preferences.market}</strong> : <CreateSelect ariaLabel="目标地区" options={dramaMarkets.map(value => ({ value, label: value }))} value={project.preferences.market} fallbackLabel="选择目标地区"
          onChange={market => changePreferences({ market })} />}</div>
        <div>画面比例<CreateSelect ariaLabel="画面比例" options={[{ value: "", label: "跟随原片" }, ...dramaRatios.map(value => ({ value, label: value }))]} value={project.preferences.ratio}
          onChange={ratio => changePreferences({ ratio })} /></div>
        <div>解析模型<CreateSelect ariaLabel="解析模型" options={modelOptions(textModels)} value={selectedText ? dramaModelKey(selectedText) : null}
          onChange={analysisModelKey => workflow.update(item => ({ ...item, analysisModelKey }))} /></div>
        <div>解析材料<CreateSelect ariaLabel="解析材料" options={[{ value: "frames", label: "画面采样" }, { value: "video", label: "视频与对白" }]} value={remake.materialMode ?? "frames"}
          onChange={value => workflow.update(item => ({ ...item, materialMode: value === "video" ? "video" : "frames" }))} /></div>
        <div>成片模型<CreateSelect ariaLabel="成片模型" options={modelOptions(videoModels)}
          value={selectedVideo ? dramaModelKey(selectedVideo) : videoModelKey ?? null} fallbackLabel="所选成片模型不可用"
          onChange={video => onUpdate(item => ({ ...item, productionModels: { ...item.productionModels, video } }))} /></div>
        <div>复刻模式<CreateSelect ariaLabel="复刻模式" options={[{ value: "reference", label: "原片视频参考" }, { value: "ordinary", label: "普通复刻" }]}
          value={remake.generationMode ?? "reference"} onChange={value => workflow.update(item => ({ ...item, generationMode: value === "ordinary" ? "ordinary" : "reference" }))} /></div>
      </div>
      <footer>
        <button type="button" onClick={() => { settingsDialog.current?.close(); onOpenSettings(); }}>供应商与模型设置</button>
        <button type="button" onClick={() => settingsDialog.current?.close()}>完成</button>
      </footer>
    </dialog>
    <dialog ref={confirmDialog} className="short-drama-modal short-drama-remake__confirm" aria-label="确认解析" onClose={() => setDialog(false)}>
      <header><h2>确认解析</h2></header>
      <p>将按当前顺序解析 {remake.episodes.length} 集。提交后锁定顺序和目标地区。</p>
      <footer><button type="button" onClick={() => confirmDialog.current?.close()}>返回检查</button>
        <button type="button" disabled={picking} onClick={() => { confirmDialog.current?.close(); setOrdering(false); void workflow.analyze(); }}>开始解析</button></footer>
    </dialog>
    <dialog ref={previewDialog} className="short-drama-modal short-drama-remake__preview-dialog" aria-label="原片预览" onClose={() => setPreview(null)}>
      <header><h2>{preview?.name || "原片预览"}</h2><button type="button" aria-label="关闭" onClick={() => previewDialog.current?.close()}><Icon name="x" /></button></header>
      {preview && <video src={preview.src} controls autoPlay playsInline aria-label="原片预览" />}
    </dialog>
  </main>;
}
