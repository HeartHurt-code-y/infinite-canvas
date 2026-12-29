import { useEffect, useRef, useState } from "react";
import { ErrorAlert } from "../../components/ErrorAlert";
import { Icon } from "../../components/Icon";
import { MediaExportMenuLayer } from "../../components/MediaExportMenu";
import { inferMediaKindFromName, pickLocalMediaFiles, toMediaSrc, type MediaLibraryKind } from "../../lib/backend";
import { isDesktopRuntime } from "../../lib/ipc";
import { exportSuccessToastMessage, type MediaExportSelection } from "../../lib/mediaExport";
import { toast } from "../../lib/toast";
import { CreateSelect } from "./CreateSelect";
import { groupDayLabel } from "./createModel";
import { saveCreateResult } from "./CreateToolResultActions";
import { sendCreateToolResultToCanvas } from "../../lib/createToolCanvasBridge";
import {
  MOTION_RATIOS, MOTION_STYLES, type MotionQuality, type MotionRatio, type MotionRevision,
} from "./createMotionModel";
import { useCreateMotion } from "./useCreateMotion";
import type { CreateModelOption, CreateReference } from "./useCreateSession";
import geometryPreview from "./assets/motion/geometry-preview.mp4";
import "./CreateMotionStudio.css";

const ratios = MOTION_RATIOS.map(value => ({ value, label: value }));
const qualities = [{ value: "standard", label: "标准模式", description: "简洁图层和明确的节奏" },
  { value: "professional", label: "专业模式", description: "更细致的图层与场景编排" }];
const motionMedia = ["image", "video", "audio"] as const;
type MotionStyle = typeof MOTION_STYLES[number];

function MotionStyleCards({ styles, onPreview, onUse }: {
  readonly styles: readonly MotionStyle[];
  readonly onPreview: (style: MotionStyle) => void;
  readonly onUse: (style: MotionStyle) => void;
}) {
  return <div className="motion-studio__style-grid">{styles.map(item => <article className="motion-studio__style" key={item.id}>
    <div className="motion-studio__style-media">
      <button type="button" aria-label={item.name} onClick={() => onPreview(item)}>
        <img src={item.cover} alt="" loading="lazy" />
      </button>
      <button type="button" aria-label={`使用 · ${item.name}`} className="motion-studio__style-use" onClick={() => onUse(item)}>使用</button>
    </div>
    <span>{item.name}</span>
  </article>)}</div>;
}

function MotionStyleDialog({ preview, onPreview, onUse, onClose, onError }: {
  readonly preview: MotionStyle | null;
  readonly onPreview: (style: MotionStyle) => void;
  readonly onUse: (style: MotionStyle) => void;
  readonly onClose: () => void;
  readonly onError: (error: unknown) => void;
}) {
  const ref = useRef<HTMLDialogElement>(null);
  useEffect(() => { ref.current?.showModal(); }, []);
  const index = preview ? MOTION_STYLES.indexOf(preview) : -1;
  const previous = MOTION_STYLES[index - 1];
  const next = MOTION_STYLES[index + 1];
  return <dialog ref={ref} className="motion-style-dialog" aria-label={preview?.name ?? "参考风格"}
    data-preview={preview !== null} onCancel={event => { event.preventDefault(); onClose(); }}
    onClick={event => { if (event.target === event.currentTarget) {
      const r = event.currentTarget.getBoundingClientRect();
      if (event.clientX < r.left || event.clientX > r.right || event.clientY < r.top || event.clientY > r.bottom) onClose();
    } }}>
    {preview ? <div className="motion-style-dialog__preview">
      <div className="motion-style-dialog__media">
        {preview.id === "geometry" ? <video src={geometryPreview} poster={preview.cover} aria-label={`${preview.name} 样片`} controls playsInline preload="metadata" />
          : <img src={preview.cover} alt={preview.name} />}
        <div className="motion-style-dialog__pages">
          <button type="button" aria-label="上一个" disabled={!previous} onClick={() => previous && onPreview(previous)}><Icon name="caret-left" /></button>
          <button type="button" aria-label="下一个" disabled={!next} onClick={() => next && onPreview(next)}><Icon name="caret-right" /></button>
        </div>
      </div>
      <div className="motion-style-dialog__details">
        <header><h2>{preview.name}</h2><button type="button" aria-label="关闭" onClick={onClose}><Icon name="x" /></button></header>
        <div className="motion-style-dialog__text">
          <h3>使用说明</h3><p>{preview.hint}</p>
          <h3>提示词 <button type="button" aria-label="复制提示词" onClick={() => void navigator.clipboard.writeText(preview.hint).catch(onError)}><Icon name="copy" size="xs" /></button></h3>
          <p>{preview.hint}</p>
        </div>
        <footer><span>16:9</span><span>{preview.seconds}s</span><button type="button" onClick={() => onUse(preview)}>使用风格</button></footer>
      </div>
    </div> : <div className="motion-style-dialog__catalogue">
      <header><h2>参考风格</h2><button type="button" aria-label="关闭" onClick={onClose}><Icon name="x" /></button></header>
      <MotionStyleCards styles={MOTION_STYLES} onPreview={onPreview} onUse={onUse} />
    </div>}
  </dialog>;
}

export default function CreateMotionStudio({ models, initialProjectId, onPickAssets, onOpenSettings, onReference }: {
  readonly models: readonly CreateModelOption[];
  readonly initialProjectId?: string | null | undefined;
  readonly onPickAssets: (kinds: readonly MediaLibraryKind[], limit: number,
    onPick: (references: readonly CreateReference[]) => void) => void;
  readonly onOpenSettings: () => void;
  readonly onReference: (reference: CreateReference) => void;
}) {
  const motion = useCreateMotion();
  const [prompt, setPrompt] = useState("");
  const [style, setStyle] = useState("");
  const [ratio, setRatio] = useState<MotionRatio>("16:9");
  const [duration, setDuration] = useState("5");
  const [quality, setQuality] = useState<MotionQuality>("standard");
  const [references, setReferences] = useState<CreateReference[]>([]);
  const [selectedSoundtrack, setSoundtrack] = useState<CreateReference | null>(null);
  const [preferredModel, setPreferredModel] = useState<string | null>(null);
  const [selectedVersion, setSelectedVersion] = useState<string | null>(null);
  const [fileError, setFileError] = useState<unknown>();
  const [downloadMenuOpen, setDownloadMenuOpen] = useState(false);
  const [downloading, setDownloading] = useState(false);
  const downloadTrigger = useRef<HTMLButtonElement>(null);
  const [moreStyles, setMoreStyles] = useState(false);
  const [styleDialog, setStyleDialog] = useState<{ preview: MotionStyle | null }>();
  const hydrated = useRef(false);
  const top = useRef<HTMLElement>(null);
  const promptField = useRef<HTMLTextAreaElement>(null);
  const settings = useRef<HTMLDetailsElement>(null);
  const textModels = models.filter(model => model.operations.includes("text_generation"));
  const selected = textModels.find(model => model.modelDefinitionId === preferredModel) ?? textModels[0] ?? null;
  const revisions = motion.project?.revisions ?? [];
  const active = revisions.find(item => item.id === selectedVersion) ?? revisions.at(-1);
  const receipt = active && motion.receipts[active.id];
  const originalModel = active?.planningModel ? textModels.find(item => item.providerConnectionId === active.planningModel?.providerId
    && item.modelDefinitionId === active.planningModel.definitionId) : selected;
  const rendering = receipt?.status === "queued" || receipt?.status === "rendering";
  const busy = motion.run !== null || rendering;
  const chosenDuration = Number(duration);
  const validDuration = Number.isInteger(chosenDuration) && chosenDuration >= 5 && chosenDuration <= 360;
  const canRender = isDesktopRuntime() && motion.ready && !busy && validDuration;
  const canGenerate = canRender && (selected !== null || Boolean(style)) && Boolean(prompt.trim());
  const details = motion.run?.id === active?.id ? motion.run : null;
  const mediaPath = receipt?.outputPath;
  const progressVisible = details !== null || rendering;
  const selectedStyle = MOTION_STYLES.find(item => item.id === style);

  function applyVersion(previous?: MotionRevision) {
    setPrompt("");
    setStyle(previous?.style ?? "");
    setRatio(previous?.ratio ?? "16:9");
    setDuration(String(previous?.durationSeconds ?? 5));
    setQuality(previous?.quality ?? "standard");
    setReferences(previous?.references ?? []);
    setSoundtrack(previous?.soundtrack == null ? null : previous.references[previous.soundtrack] ?? null);
  }

  useEffect(() => {
    if (!motion.ready || hydrated.current) return;
    hydrated.current = true;
    const project = initialProjectId === undefined ? motion.project : motion.store.projects.find(item => item.id === initialProjectId);
    applyVersion(project?.revisions.at(-1));
    if (initialProjectId !== undefined) void motion.selectProject(initialProjectId);
  }, [initialProjectId, motion.project, motion.ready, motion.selectProject, motion.store.projects]);

  function openProject(id: string | null) {
    setSelectedVersion(null);
    applyVersion(motion.store.projects.find(item => item.id === id)?.revisions.at(-1));
    void motion.selectProject(id);
    top.current?.scrollIntoView({ block: "start" });
  }

  function loadStyle(template: MotionStyle) {
    setStyle(template.id);
    setPrompt(template.hint);
    setDuration(String(template.seconds));
    setStyleDialog(undefined);
    requestAnimationFrame(() => promptField.current?.focus({ preventScroll: true }));
    top.current?.scrollIntoView({ block: "start" });
  }

  function addReferences(next: readonly CreateReference[]) {
    setReferences(previous => {
      const items = [...previous];
      for (const item of next) {
        if (!items.some(existing => existing.kind === item.kind &&
          (item.path && item.path === existing.path || item.assetId && item.assetId === existing.assetId &&
            item.providerConnectionId === existing.providerConnectionId))) items.push(item);
      }
      return items;
    });
  }

  function upload() {
    setFileError(null);
    void pickLocalMediaFiles(motionMedia, { multiple: true, title: "添加动效参考素材" }).then(paths => {
      addReferences(paths.flatMap(path => {
        const mediaType = inferMediaKindFromName(path);
        return mediaType ? [{ kind: "local_file", path, name: path.split(/[\\/]/).at(-1) ?? path, mediaType }] : [];
      }));
    }).catch(setFileError);
  }

  function run(model: CreateModelOption | null, original?: MotionRevision) {
    if (!canRender) return;
    setSelectedVersion(null);
    if (settings.current) settings.current.open = false;
    const soundtrack = selectedSoundtrack === null ? -1 : references.indexOf(selectedSoundtrack);
    const instruction = prompt.trim();
    if (!original) setPrompt("");
    void motion.generate(original ?? {
      prompt: instruction, style, ratio, durationSeconds: chosenDuration, quality, references,
      soundtrack: soundtrack < 0 ? null : soundtrack,
    }, model, original ? null : model ? active?.scene ?? null : null);
  }

  return <section ref={top} className="motion-studio" data-project={active !== undefined} aria-label="动效工作室">
    <div className="motion-studio__project-controls">
      {motion.store.projects.length > 0 &&
        <CreateSelect ariaLabel="动效工程" fallbackLabel="选择工程" value={motion.project?.id ?? null}
          options={motion.store.projects.map(item => ({ value: item.id, label: item.title }))}
          onChange={openProject} />}
      {active && <button type="button" aria-label="新建工程" title="新建工程" disabled={busy} onClick={() => openProject(null)}><Icon name="plus" size="sm" /></button>}
      <button type="button" aria-label="供应商与模型设置" title="供应商与模型设置" onClick={onOpenSettings}><Icon name="gear-six" size="sm" /></button>
    </div>

    {!active && <header className="motion-studio__heading"><h1>用 <span>Motion Studio</span> 让创意动起来</h1></header>}

    {active && <section className="motion-studio__result" aria-label="动效结果">
      <div className="motion-studio__result-heading">
        <h2>{active.createdAt ? groupDayLabel(active.createdAt, Date.now()) : "动效结果"}</h2>
        <CreateSelect ariaLabel="动效版本" value={active.id} onChange={id => {
          setSelectedVersion(id);
          applyVersion(revisions.find(item => item.id === id));
        }}
          options={revisions.map((item, index) => ({ value: item.id, label: `版本 ${index + 1}`, description: item.prompt }))} />
      </div>
      <p className="motion-studio__request">{active.prompt}</p>
      {mediaPath && <p className="motion-studio__status"><Icon name="check-circle" size="xs" />已完成</p>}
      {mediaPath && <video key={mediaPath} aria-label="动效成片" src={toMediaSrc(mediaPath)} controls playsInline />}
      {progressVisible && <div className="motion-studio__progress" role="status">
        <span>{details?.message ?? (receipt?.status === "queued" ? "等待本地渲染" : "正在渲染")}</span>
        <progress aria-label="动效渲染进度" max={100} {...(rendering ? { value: receipt.progress } : {})} />
      </div>}
      {receipt?.status === "cancelled" && <p role="status">渲染已停止。</p>}
      {receipt?.error != null && <ErrorAlert label="动效渲染失败" error={receipt.error} />}
      {active.error && active.error !== motion.error && <ErrorAlert label="动效任务未完成" error={active.error} />}
      <div className="motion-studio__actions">
        {mediaPath && <>
          <button type="button" disabled={!canRender || (!!active.plannerId && !originalModel)}
            onClick={() => run(active.plannerId ? originalModel ?? null : null, active)}><Icon name="arrow-counter-clockwise" size="xs" />重新生成</button>
          <button type="button" onClick={() => void sendCreateToolResultToCanvas({ kind: "media", path: mediaPath }).catch(setFileError)}><Icon name="bounding-box" size="xs" />去画布编辑</button>
          <button type="button" aria-label="引用" title="引用" onClick={() => onReference({ kind: "local_file", name: "动效成片.mp4", mediaType: "video", path: mediaPath })}><Icon name="copy-simple" size="xs" /></button>
          <button ref={downloadTrigger} type="button" aria-label="下载视频或导出 GIF" title="下载视频 / 导出 GIF"
            aria-haspopup="menu" aria-expanded={downloadMenuOpen} disabled={downloading}
            onClick={() => setDownloadMenuOpen(open => !open)}><Icon name="download-simple" size="xs" /></button>
          <MediaExportMenuLayer
            open={downloadMenuOpen && !downloading}
            anchorRef={downloadTrigger}
            mediaKind="video"
            sourcePath={mediaPath}
            variant="create"
            align="end"
            preferAbove={false}
            followAnchor
            onSelect={(selection: MediaExportSelection) => {
              setDownloadMenuOpen(false);
              setDownloading(true);
              void saveCreateResult(mediaPath, motion.project?.title, {
                mediaKind: "video",
                format: selection.format,
                ...(selection.gifOptions !== undefined ? { gifOptions: selection.gifOptions } : {}),
              })
                .then(saved => { if (saved) toast.success(exportSuccessToastMessage(saved, "video")); })
                .catch(setFileError)
                .finally(() => setDownloading(false));
            }}
            onClose={() => setDownloadMenuOpen(false)}
          />
        </>}
        {progressVisible && <button type="button" onClick={() => void motion.stop(active.id)}>停止生成</button>}
        {!mediaPath && !progressVisible && <button type="button" disabled={busy} onClick={() => void motion.continueRender(active)}>
          {active.scene ? "重新渲染" : "核对任务并继续"}
        </button>}
      </div>
    </section>}

    {active && <div className="motion-studio__task-bar">
      <span><Icon name={progressVisible ? "clock" : "check-circle"} size="xs" />{progressVisible ? "任务进行中" : mediaPath ? "任务已完成" : "动效任务"}</span>
      <button type="button" disabled={busy} onClick={() => openProject(null)}>退出 <Icon name="x" size="xs" /></button>
    </div>}

    <form className="motion-studio__composer" aria-label="生成" onSubmit={event => {
      event.preventDefault();
      if (canGenerate) run(selected);
    }}>
      <div className="motion-studio__composer-body">
        <div className="motion-studio__style-control">
          <button type="button" aria-label={selectedStyle ? `参考风格: ${selectedStyle.name}` : "参考风格"}
            className="motion-studio__style-trigger" data-selected={selectedStyle !== undefined} onClick={() => setStyleDialog({ preview: null })}>
            {selectedStyle ? <img src={selectedStyle.cover} alt="" /> : <Icon name="sparkle" size="md" />}
            <span>{selectedStyle?.name ?? "参考风格"}</span>
          </button>
          {selectedStyle && <button type="button" className="motion-studio__remove-style" aria-label={`移除模板 · ${selectedStyle.name}`} onClick={() => setStyle("")}><Icon name="x" size="xs" /></button>}
        </div>
        <textarea ref={promptField} aria-label="动效提示词" value={prompt} onChange={event => setPrompt(event.currentTarget.value)}
          placeholder={active?.scene ? "描述修改需求，继续调整视频" : "想讲知识、秀商品、玩创意？选个风格，给点想法或素材，让视频有声有色～"} />
        {!active && <button type="submit" className="motion-studio__submit" disabled={!canGenerate}>生成</button>}
      </div>
      {references.length > 0 && <ul className="motion-studio__references" aria-label="动效素材">{references.map((item, index) => <li key={`${item.name}-${index}`}>
        <span title={item.name}>{item.name}</span>
        {item.mediaType === "audio" && <button type="button" aria-pressed={selectedSoundtrack === item}
          onClick={() => setSoundtrack(selectedSoundtrack === item ? null : item)}>{selectedSoundtrack === item ? "已选配乐" : "设为配乐"}</button>}
        <button type="button" aria-label={`移除 ${item.name}`} onClick={() => {
          setReferences(previous => previous.filter((_, position) => position !== index));
          if (selectedSoundtrack === item) setSoundtrack(null);
        }}><Icon name="x" size="xs" /></button>
      </li>)}</ul>}
      <div className="motion-studio__toolbar">
        <button type="button" onClick={upload}><Icon name="plus" size="xs" />上传素材</button>
        {!active && <>
          <CreateSelect ariaLabel="画面比例" icon={<Icon name="rectangle" size="xs" />} value={ratio}
            onChange={value => setRatio(value as MotionRatio)} options={ratios} />
          <label className="motion-studio__duration"><Icon name="clock" size="xs" />
            <input aria-label="动效时长" type="number" min={5} max={360} step={1}
              value={duration} onChange={event => setDuration(event.currentTarget.value)} />s
          </label>
        </>}
        <button type="button" aria-label="引用素材" title="引用素材" onClick={() => onPickAssets(motionMedia, 24, addReferences)}><Icon name="at" size="xs" /></button>
        <div className="motion-studio__generation-settings">
          {(active || style || prompt.trim()) && <CreateSelect ariaLabel="模式选择" value={quality} onChange={value => setQuality(value as MotionQuality)} options={qualities} />}
          <details ref={settings} className="motion-studio__settings">
            <summary aria-label="动效生成设置" title="动效生成设置"><Icon name="gear-six" size="xs" /></summary>
            <div>
              {selected ? <CreateSelect ariaLabel="文本规划模型" title="文本规划模型" value={selected.modelDefinitionId} onChange={setPreferredModel}
                options={textModels.map(item => ({ value: item.modelDefinitionId, label: item.displayName, description: item.providerName }))} />
                : <button type="button" onClick={onOpenSettings}>配置文本模型</button>}
              {style && <button type="button" disabled={!canRender} onClick={() => run(null)}>渲染模板</button>}
            </div>
          </details>
          {active && <button type="submit" className="motion-studio__send" aria-label="生成新版本" disabled={!canGenerate}><Icon name="arrow-up" size="sm" /></button>}
        </div>
      </div>
      {!validDuration && <p role="status">时长须为 5 至 360 秒的整数。</p>}
      {fileError != null && <ErrorAlert error={fileError} />}
      {motion.error != null && <ErrorAlert error={motion.error} />}
    </form>

    {!active && <section className="motion-studio__styles" aria-label="动效风格">
      <h2>选择风格快速开启</h2>
      <MotionStyleCards styles={moreStyles ? MOTION_STYLES : MOTION_STYLES.slice(0, 20)} onUse={loadStyle} onPreview={preview => setStyleDialog({ preview })} />
      {!moreStyles && <button type="button" className="motion-studio__load-styles" onClick={() => setMoreStyles(true)}>加载更多</button>}
    </section>}
    {styleDialog && <MotionStyleDialog preview={styleDialog.preview} onPreview={preview => setStyleDialog({ preview })}
      onUse={loadStyle} onClose={() => setStyleDialog(undefined)} onError={setFileError} />}
  </section>;
}
