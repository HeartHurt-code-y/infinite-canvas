import { useCallback, useContext, useEffect, useId, useMemo, useRef, useState, type ReactNode } from "react";
import { createPortal } from "react-dom";
import { getCurrentWebview } from "@tauri-apps/api/webview";
import * as v from "valibot";
import { ErrorAlert } from "../../components/ErrorAlert";
import { Icon } from "../../components/Icon";
import { ImageLightbox } from "../../components/ImageLightbox";
import { useEscapeHandler } from "../../components/escapeArbiter";
import { useModalFocusTrap } from "../../components/useModalFocusTrap";
import {
  backendErrorMessage, generationClient, inferMediaKindFromName, loadProviderCatalog,
  pickLocalMediaFiles, subscribeProviderCatalogChanged, toMediaSrc,
  type GenerationOperation, type GenerationTaskProgress, type MediaLibraryKind, type ProviderCatalogEntry,
} from "../../lib/backend";
import { isDesktopRuntime, subscribeBackendEvent } from "../../lib/ipc";
import { sendCreateToolResultToCanvas } from "../../lib/createToolCanvasBridge";
import { TOPAZ_ADAPTER_ID } from "../../lib/providerAdapters";
import { queueReverseCanvas, reverseCanvasId, reverseCanvasSaved } from "./createReverseCanvas";
import { modelParameterCapabilities, parameterValueIssue } from "../../lib/modelCapabilities";
import { videoModelCapabilities } from "../../lib/canvasModelCapabilities";
import { veoRequiresEightSeconds } from "../../lib/canvasVideoMode";
import { isSeedreamProImageModel, SEEDREAM_PRO_RATIOS, SEEDREAM_PRO_RESOLUTIONS, seedreamProSize } from "../../lib/seedreamPro";
import { RETAKE_MAX_RANGE, retakeJobActive, videoRetakeClient, type VideoRetakeJob } from "../../lib/videoRetake";
import { isVideoPreparationActive, videoPreparationClient, type VideoPreparationJob } from "../../lib/videoPreparation";
import { prepareVideoEditSource } from "../../lib/videoLocalEdit";
import { CanvasLayerSeparation } from "../workspace/CanvasLayerSeparation";
import { CREATE_TOOLS, TOOL_GROUPS, isVideoResultTool, toolCover, type CreateTool, type ToolGroup } from "./createTools";
import { CreateVideoResultFields } from "./CreateVideoResultFields";
import { findSubmittedToolJob, startToolJob, toolModelKey, toolModels, toolOperation, toolOutputCapability, toolUsesMask, toolUsesMarks, toolUsesOutputType, toolVideoInputIssue, type ToolJob, type ToolModel, type ToolOptions } from "./createToolJobs";
import { CreateToolPanorama, loadToolImage, loadToolMask, toolMediaSrc, type ToolStroke } from "./CreateToolPreview";
import { CREATE_CANVAS_ID, isLiveStatus } from "./createModel";
import { CreateConversationCanvas } from "./createConversations";
import { referenceTargetOf, type CreateReference } from "./useCreateSession";
import { CreateToolSizes } from "./CreateToolSizes";
import { CreateSelect } from "./CreateSelect";
import { CreateExtendControls } from "./CreateParamControls";
import { CreateToolResultActions } from "./CreateToolResultActions";
import { CREATE_LIGHT_DEFAULTS, CreateToolAngles, CreateToolLights } from "./CreateToolCameraControls";
import { continuationSource, CreateToolContinuation } from "./CreateToolContinuation";
import { CreateToolBrush } from "./CreateToolBrush";
import { CreateToolOutpaint } from "./CreateToolOutpaint";
import { CreateToolAnnotations, describeToolAnnotations, rasterToolAnnotations, type ToolAnnotation } from "./CreateToolAnnotations";
import { DEFAULT_OUTPAINT_FRAME, toolSizeKey, translationOutputSize, upscaleOutputSize, type ToolImageSize } from "./createToolDimensions";
import { freezeToolTemplate, saveToolImageSize, saveToolMaskedResult, saveToolSelectedCutout } from "./createToolFiles";
import { createCutoutMask } from "./createCutoutMask";
import { saveCutoutCanvas } from "./createCutoutCanvas";
import { liveTemplateMode, loadLiveTemplates, templatesForTool, VIDEO_REMAKE_MODES, type ToolTemplate, type VideoRemakeMode } from "./createToolTemplateCatalog";
import "./CreateToolsPanel.css";

type PickReferences = (kinds: readonly MediaLibraryKind[], limit: number, onPick: (items: readonly CreateReference[]) => void) => void;
const RATIOS = ["1:1", "3:4", "4:3", "9:16", "16:9", "2:3", "3:2", "21:9"];
const VIDEO_FRAME_RATIOS = [
  ["1:1", "方形"], ["3:4", "竖版画幅"], ["4:3", "经典画幅"],
  ["16:9", "B站 · 横屏"], ["9:16", "抖音 · 快手 · 视频号"], ["21:9", "超宽屏"],
] as const;
const LANGUAGES = ["中文", "英文", "日语", "韩语", "西班牙语（墨西哥）", "德语", "法语", "葡萄牙语（巴西）", "泰语",
  "印尼语", "越南语", "马来语", "阿拉伯语", "西班牙语（西班牙）", "葡萄牙语（葡萄牙）"];
const AD_VIDEO_SLOTS = [["商品参考图", ["image"], 20], ["人物参考图（选填）", ["image"]], ["场景参考图（选填）", ["image"]]] as const satisfies CreateTool["slots"];
const PHOTO_VIDEO_SLOTS = [["商品图", ["image"]]] as const satisfies CreateTool["slots"];
const CREATE_RETAKE_MIN_RANGE = 4;
const RETAKE_REFERENCE = ["参考图片（选填）", ["image"], 6] as const satisfies CreateTool["slots"][number];
const REMAKE_SLOTS = {
  主体替换: [["参考视频", ["video"]], ["人物、物品或背景图片", ["image"], 30]],
  动作模仿: [["动作参考视频", ["video"]], ["要模仿动作的主体图片", ["image"], 30]],
  创意复刻: [["创意参考视频", ["video"]], ["商品、角色或物品图片", ["image"], 30]],
} as const satisfies Record<VideoRemakeMode, CreateTool["slots"]>;
const DEFAULT_OPTIONS: ToolOptions = {
  prompt: "", ratios: ["1:1"], language: "英语", outputType: "image", remakeMode: "主体替换",
  scale: 2, resolution: "2k", range: [0, 0], marks: [], rotation: 0, tilt: 0,
  ...CREATE_LIGHT_DEFAULTS,
};

function filesToReferences(paths: readonly string[], kinds: readonly MediaLibraryKind[]): CreateReference[] {
  return paths.flatMap(path => {
    const mediaType = inferMediaKindFromName(path);
    return mediaType && kinds.includes(mediaType)
      ? [{ kind: "local_file", path, name: path.split(/[\\/]/).at(-1) ?? path, mediaType }] : [];
  });
}

function resultSource(result: GenerationTaskProgress["results"][number]): string | undefined {
  if (result.finalPath) return toMediaSrc(result.finalPath);
  if (typeof result.source === "string" && result.source.startsWith("http")) return result.source;
  if (result.source && typeof result.source === "object") {
    const fields = result.source as Record<string, unknown>;
    return ["url", "image_url", "video_url", "uri"].map(key => fields[key])
      .find((value): value is string => typeof value === "string" && /^https?:/.test(value));
  }
  return undefined;
}

function toolJobStorage(tool: CreateTool, canvasId: string, resultId?: string): string {
  const key = `infinite-canvas:create-tools:${tool.id}`;
  if (resultId) return `${key}:${canvasId}:${resultId}`;
  return canvasId === CREATE_CANVAS_ID ? key : `${key}:${canvasId}`;
}

function readToolJobs(storageKey: string): ToolJob[] {
  try {
    const parsed: unknown = JSON.parse(localStorage.getItem(storageKey) ?? "[]");
    if (!Array.isArray(parsed)) return [];
    return parsed.filter((item): item is ToolJob => item != null && typeof item === "object" &&
      typeof item.id === "string" && typeof item.label === "string" && (item.kind === "generation" || item.kind === "retake" || item.kind === "preparation" ||
        (item.kind === "local" && typeof item.localPath === "string")));
  } catch { return []; }
}

export function readToolGenerationHistoryIds(tools: readonly CreateTool[], conversationId: string): readonly string[] {
  const canvases = new Set([conversationId, CREATE_CANVAS_ID]);
  return [...new Set(tools.flatMap(tool => [...canvases].flatMap(canvasId =>
    readToolJobs(toolJobStorage(tool, canvasId)).filter(job => job.kind === "generation").map(job => job.id))))];
}

function awaitingResultFiles(task: GenerationTaskProgress): boolean {
  return task.results.some(result => result.saveStatus === "pending" || result.saveStatus === "writing");
}

const savedToolResultEvent = v.object({ taskId: v.string() });
const MAX_TOOL_HISTORY = 48;

function LocalToolResult({ path, index, size, maskJobId, label }: {
  readonly path: string; readonly index: number; readonly size?: ToolImageSize | undefined;
  readonly maskJobId?: string | undefined; readonly label: string;
}) {
  const [result, setResult] = useState<{ path: string } | { error: unknown }>();
  useEffect(() => {
    let current = true;
    void (maskJobId ? saveToolMaskedResult(path, maskJobId, index) : size ? saveToolImageSize(path, index, size) : Promise.resolve(path)).then(
      saved => { if (current) setResult({ path: saved }); },
      error => { if (current) setResult({ error }); },
    );
    return () => { current = false; };
  }, [path, index, size, maskJobId]);
  if (!result) return <p role="status">{size ? `正在保存 ${toolSizeKey(size)} 图片…` : "正在合成选区…"}</p>;
  if ("error" in result) return <ErrorAlert error={result.error} />;
  const src = toMediaSrc(result.path);
  return <div><img src={src} alt={label} />{size && <p>{toolSizeKey(size)} 像素</p>}
    <CreateToolResultActions src={src} path={result.path} name={`${label}-${index + 1}.png`} /></div>;
}

const IMAGE_SOURCE_REPLACEMENTS = [{ value: "upload", label: "上传图片" }, { value: "library", label: "从资产库选择" }] as const;
const VIDEO_SOURCE_REPLACEMENTS = [{ value: "upload", label: "从本地上传" }, IMAGE_SOURCE_REPLACEMENTS[1]] as const;

function ToolVideoPreview({ reference, onClose }: {
  readonly reference: CreateReference; readonly onClose: () => void;
}) {
  const close = useRef<HTMLButtonElement>(null);
  const trap = useModalFocusTrap({ active: true, onEscape: onClose, initialFocusRef: close });
  const directSource = reference.kind === "local_file" ? toolMediaSrc(reference) : "";
  const [preparedSource, setPreparedSource] = useState<string>();
  const [error, setError] = useState<unknown>();
  useEffect(() => {
    if (directSource) return;
    let active = true;
    let release: (() => Promise<void>) | undefined;
    void prepareVideoEditSource(referenceTargetOf(reference), toolMediaSrc(reference)).then(prepared => {
      if (!active) { void prepared.release(); return; }
      release = prepared.release;
      setPreparedSource(prepared.src);
    }).catch(failure => { if (active) setError(failure); });
    return () => { active = false; void release?.(); };
  }, [directSource, reference]);
  const src = directSource || preparedSource;
  return createPortal(<div ref={trap.ref} {...trap.containerProps} className="history-lightbox" role="dialog" aria-modal="true" aria-label="视频预览">
    <button ref={close} className="history-lightbox__close" type="button" aria-label="关闭视频预览" onClick={onClose}>
      <Icon name="x" size="xl" />
    </button>
    <div className="history-lightbox__stage" onClick={event => { if (event.currentTarget === event.target) onClose(); }}>
      {src ? <video className="history-lightbox__media" src={src} aria-label={reference.name} controls autoPlay playsInline />
        : error != null ? <ErrorAlert error={error} /> : <p role="status">正在读取视频…</p>}
    </div>
  </div>, document.body);
}

function ToolSource({ reference, multiSize, videoSize, disabled, onRemove, onReplace }: {
  readonly reference: CreateReference;
  readonly multiSize: boolean;
  readonly videoSize?: { readonly width: number; readonly height: number; readonly durationSeconds: number } | undefined;
  readonly disabled: boolean;
  readonly onRemove: () => void;
  readonly onReplace: (source: string) => void;
}) {
  const src = toolMediaSrc(reference);
  const [size, setSize] = useState<ToolImageSize>();
  const [preview, setPreview] = useState(false);
  const isVideo = reference.mediaType === "video";
  useEffect(() => {
    if (isVideo) return;
    let current = true;
    void loadToolImage(reference).then(image => {
      if (current) setSize({ width: image.width, height: image.height });
      image.close();
    }).catch(() => {});
    return () => { current = false; };
  }, [isVideo, reference]);

  const replaceLabel = multiSize ? "替换" : "更换";
  return <div className="create-tool-media-source" role="region" aria-label={isVideo ? "视频" : multiSize ? "原图" : "图片"} data-create-tool-drop={0}>
    {(src || isVideo) && <button type="button" className="create-tool-source-thumb" aria-label={`预览 ${reference.name}`} onClick={() => setPreview(true)}>
      {isVideo ? (src ? <video src={src} preload="metadata" muted playsInline aria-hidden="true" /> : <Icon name="play" size="sm" />)
        : <img src={src} alt="" />}
    </button>}
    <div className="create-tool-source-info">
      <span title={reference.name}>{reference.name}</span>
      {videoSize ? <small>{videoSize.width} × {videoSize.height} · {videoSize.durationSeconds.toFixed(1)}s</small>
        : size && <small>{size.width} × {size.height}</small>}
    </div>
    <button type="button" disabled={disabled} onClick={onRemove}>删除</button>
    {disabled ? <button type="button" disabled>{replaceLabel}</button> :
      <CreateSelect ariaLabel={replaceLabel} value="replace" fallbackLabel={replaceLabel}
        options={isVideo ? VIDEO_SOURCE_REPLACEMENTS : IMAGE_SOURCE_REPLACEMENTS} onChange={onReplace} />}
    {preview && (isVideo ? <ToolVideoPreview reference={reference} onClose={() => setPreview(false)} />
      : src && <ImageLightbox items={[{ id: src, src, name: reference.name }]} onClose={() => setPreview(false)} />)}
  </div>;
}

function ToolResult({ job, onUsePrompt, onFinished, panorama, masked, extend }: {
  readonly job: ToolJob;
  readonly onUsePrompt: (prompt: string) => void;
  readonly onFinished: () => void;
  readonly panorama: boolean;
  readonly masked: boolean;
  readonly extend: boolean;
}) {
  const [state, setState] = useState<GenerationTaskProgress | VideoRetakeJob | VideoPreparationJob | null>(null);
  const [error, setError] = useState<unknown>(null);
  const [text, setText] = useState<string | null>(null);
  const [sendingToCanvas, setSendingToCanvas] = useState(false);
  useEffect(() => {
    if (job.kind === "local") return;
    let stopped = false;
    let revision = 0;
    let timer: ReturnType<typeof setTimeout>;
    const poll = async () => {
      clearTimeout(timer);
      const request = ++revision;
      try {
        const next = await (job.kind === "generation" ? generationClient.getProgress(job.id)
          : job.kind === "preparation" ? videoPreparationClient.get(job.id) : videoRetakeClient.get(job.id));
        if (stopped || request !== revision) return;
        if (!next) throw new Error("暂时找不到工具任务。");
        setState(next);
        setError(null);
        if ("summary" in next && next.textOutput) {
          const originalText = next.textOutput.optimizedPrompt;
          setText(current => current ?? originalText);
        }
        if ("summary" in next ? isLiveStatus(next.summary.status) || awaitingResultFiles(next)
          : "operation" in next ? isVideoPreparationActive(next) : retakeJobActive(next)) {
          timer = setTimeout(() => void poll(), 1800);
        } else onFinished();
      } catch (failure) {
        if (stopped || request !== revision) return;
        setError(failure);
        timer = setTimeout(() => void poll(), 5000);
      }
    };
    const unsubscribe = job.kind === "generation"
      ? subscribeBackendEvent("generation:result-saved", savedToolResultEvent, event => { if (event.taskId === job.id) void poll(); })
      : undefined;
    void poll();
    return () => { stopped = true; unsubscribe?.(); clearTimeout(timer); };
  }, [job, onFinished]);
  if (job.kind === "local" && job.localPath) {
    const src = toMediaSrc(job.localPath);
    return <article className="create-tool-result"><h3>{job.label}</h3>
      {job.localVideo ? <video src={src} controls playsInline /> : <img className="create-tool-transparent-result" src={src} alt={job.label} />}
      <CreateToolResultActions src={src} path={job.localPath} name={`${job.label}.${job.localVideo ? "mp4" : "png"}`} canvasId={job.canvasId} />
    </article>;
  }
  const live = !state || ("summary" in state ? isLiveStatus(state.summary.status)
    : "operation" in state ? isVideoPreparationActive(state) : retakeJobActive(state));
  const remoteError = state ? ("summary" in state ? state.finalError : state.error) : null;
  return <article className="create-tool-result">
    <h3>{job.label}</h3>
    {live && <div className="create-tool-inline"><span role="status">处理中…</span>
      {(job.kind === "preparation" || state && "summary" in state && state.summary.canCancelUpstream) && <button type="button" onClick={() => {
        void (job.kind === "generation" ? generationClient.cancel(job.id)
          : job.kind === "preparation" ? videoPreparationClient.cancel(job.id) : videoRetakeClient.cancel(job.id)).catch(setError);
      }}>取消任务</button>}
    </div>}
    {(error != null || remoteError != null) && <ErrorAlert error={error ?? remoteError} />}
    {state && "summary" in state && awaitingResultFiles(state) && <p role="status">正在保存产物…</p>}
    {text !== null && <><textarea aria-label="反推提示词" value={text} onChange={event => setText(event.target.value)} />
      <div className="create-tool-inline"><button type="button" disabled={!text.trim()} onClick={() => onUsePrompt(text)}>使用提示词</button>
        {isDesktopRuntime() && <button type="button" disabled={!text.trim() || sendingToCanvas} onClick={() => {
          setSendingToCanvas(true);
          setError(null);
          const target = job.reverseCanvas ? { kind: "open" as const, canvasId: reverseCanvasId(job.id) }
            : { kind: "text" as const, text };
          void sendCreateToolResultToCanvas(target).catch(setError).finally(() => setSendingToCanvas(false));
        }}>{job.reverseCanvas ? "打开画布" : "添加到画布"}</button>}
        <button type="button" disabled={!text.trim()} onClick={() => void navigator.clipboard.writeText(text).catch(setError)}>复制</button></div></>}
    {state && "summary" in state && state.results.map(result => {
      if ((job.imageSize || masked) && result.mediaType === "image") {
        if (result.finalPath) return <LocalToolResult key={result.finalPath} path={result.finalPath} index={result.resultIndex} size={job.imageSize}
          maskJobId={masked ? job.id : undefined} label={job.label} />;
        return result.error != null ? <ErrorAlert key={result.resultIndex} error={result.error} /> : null;
      }
      const src = resultSource(result);
      if (!src) return result.error != null ? <ErrorAlert key={result.resultIndex} error={result.error} /> : null;
      const original = extend && result.finalPath ? continuationSource(state.logicalRequest) : null;
      return <div key={result.resultIndex}>
        {result.mediaType === "video" ? <video src={src} controls playsInline />
          : result.mediaType === "audio" ? <audio src={src} controls preload="metadata" aria-label={job.label} />
          : panorama ? <CreateToolPanorama key={src} src={src} /> : <img src={src} alt={job.label} />}
        <CreateToolResultActions src={src} path={result.finalPath} name={`${job.label}-${result.resultIndex + 1}`} label={extend ? "下载续写片段" : "下载"} />
        {original && <CreateToolContinuation id={job.id} resultIndex={result.resultIndex} source={original} />}
      </div>;
    })}
    {state && "outputPath" in state && state.outputPath && <><video src={toMediaSrc(state.outputPath)} controls playsInline />
      <CreateToolResultActions src={toMediaSrc(state.outputPath)} path={state.outputPath} name={`${job.label}.mp4`} /></>}
    {state && "operation" in state && state.output && <><video src={toMediaSrc(state.output.path)} controls playsInline />
      <CreateToolResultActions src={toMediaSrc(state.output.path)} path={state.output.path} name={state.output.name} /></>}
  </article>;
}

export function VideoResultEditor({ tool, source, onClose, onOpenSettings, onRefresh, onUsePrompt }: {
  readonly tool: CreateTool;
  readonly source: CreateReference;
  readonly onClose: () => void;
  readonly onOpenSettings: () => void;
  readonly onRefresh: () => void;
  readonly onUsePrompt: (text: string) => void;
}) {
  const canvasId = useContext(CreateConversationCanvas);
  const title = useId();
  const close = useRef<HTMLButtonElement>(null);
  const [busy, setBusy] = useState(false);
  const [replacement, setReplacement] = useState<string>();
  const [pickError, setPickError] = useState<unknown>();
  const storageKey = toolJobStorage(tool, canvasId);
  const [jobs, setJobs] = useState(() => readToolJobs(storageKey));
  useEscapeHandler({ canHandle: () => !busy, handle: onClose });
  useEffect(() => { close.current?.focus(); }, []);
  const addJob = (job: ToolJob) => {
    const next = [job, ...jobs.filter(item => item.id !== job.id)].slice(0, MAX_TOOL_HISTORY);
    setJobs(next);
    try { localStorage.setItem(storageKey, JSON.stringify(next)); } catch {}
    onRefresh();
  };
  return <section className="create-tool-editor" aria-labelledby={title}>
    <button ref={close} className="create-tool-close" type="button" aria-label="关闭工具" disabled={busy} onClick={onClose}><Icon name="x" size="sm" /></button>
    <div className="create-tool-editor-scroll">
      <div className="create-tool-editor-grid" data-layout="form">
        <header><h1 id={title}>{tool.title}</h1><p>{tool.description}</p></header>
        <div className="create-tool-fields">
          <div className="create-tool-inline"><button type="button" disabled={busy} onClick={() => {
            void pickLocalMediaFiles(["video"], { multiple: false, title: "替换源视频" })
              .then(([path]) => { if (path) { setReplacement(path); setPickError(null); } }).catch(setPickError);
          }}>替换源视频</button>
            {replacement && <button type="button" disabled={busy} onClick={() => setReplacement(undefined)}>恢复原视频</button>}
          </div>
          {pickError != null && <ErrorAlert error={pickError} />}
          {source.path && <CreateVideoResultFields key={replacement ?? source.path} id={tool.id} path={replacement ?? source.path}
            name={replacement?.split(/[\\/]/).at(-1) ?? source.name} busy={busy}
            setBusy={setBusy} onJob={addJob} onOpenSettings={onOpenSettings} />}
          {jobs.length > 0 && <div className="create-tool-results">
            {jobs.map(job => <ToolResult key={job.id} job={job} onFinished={onRefresh} onUsePrompt={onUsePrompt}
              panorama={false} masked={false} extend={false} />)}
          </div>}
        </div>
      </div>
    </div>
  </section>;
}

export interface CreateToolResultSelection {
  readonly resultId: string;
  readonly modelDefinitionId: string;
  readonly providerConnectionId: string | null;
}

interface ToolWorkbench {
  readonly canvasId: string;
  readonly tools: readonly CreateTool[];
  readonly history: ReactNode;
  readonly extraTemplates?: readonly ToolTemplate[];
  readonly onSelectTool: (toolId: string) => void;
  readonly onOpenComposer: (kind: "image" | "video") => void;
}

export function ToolEditor({ tool, initialSource, resultSelection, onClose, pickReferences, onOpenSettings, onUsePrompt, onRefresh, drawerOpen, workbench }: {
  readonly tool: CreateTool;
  readonly initialSource: CreateReference | undefined;
  readonly resultSelection?: CreateToolResultSelection;
  readonly onClose: () => void;
  readonly pickReferences: PickReferences;
  readonly onOpenSettings: () => void;
  readonly onUsePrompt: (prompt: string) => void;
  readonly onRefresh: () => void;
  readonly drawerOpen: boolean;
  readonly workbench?: ToolWorkbench | undefined;
}) {
  const activeConversationId = useContext(CreateConversationCanvas);
  const conversationCanvasId = workbench?.canvasId ?? activeConversationId;
  const title = useId();
  const editor = useRef<HTMLDivElement>(null);
  const close = useRef<HTMLButtonElement>(null);
  const resultList = useRef<HTMLDivElement>(null);
  const video = useRef<HTMLVideoElement>(null);
  const inflight = useRef(false);
  const [inputs, setInputs] = useState<readonly (readonly CreateReference[])[]>(() =>
    (tool.id === "product_poster" ? AD_VIDEO_SLOTS : tool.id === "video_partial_reshoot" ? [...tool.slots, RETAKE_REFERENCE] : tool.slots)
      .map((slot, index) => index === 0 && initialSource && slot[1].includes(initialSource.mediaType) ? [initialSource] : []));
  const [options, setOptions] = useState<ToolOptions>(() => ({ ...DEFAULT_OPTIONS, ratios: tool.id === "video_multi_size" ? [] : ["1:1"],
    ...(tool.id === "video_recreate" ? { outputResolution: "720p" } : {}),
    ...(resultSelection && tool.id === "image.view-control" ? { rotation: 315, tilt: 30 } : {}),
  }));
  const [sizes, setSizes] = useState<readonly ToolImageSize[]>([]);
  const [languages, setLanguages] = useState<readonly string[]>([]);
  const [moreLanguages, setMoreLanguages] = useState(false);
  const [translationResolution, setTranslationResolution] = useState<"2k" | "4k">("2k");
  const [imageCount, setImageCount] = useState(4);
  const [extendCount, setExtendCount] = useState(1);
  const [selectedTemplate, setSelectedTemplate] = useState<ToolTemplate>();
  const [selectedVariant, setSelectedVariant] = useState("");
  const [templateBusy, setTemplateBusy] = useState(false);
  const templateWall = useRef<HTMLDivElement>(null);
  const [workbenchTab, setWorkbenchTab] = useState<"history" | "templates">("history");
  const historyPanel = useRef<HTMLDivElement>(null);
  const templateTab = useRef<HTMLButtonElement>(null);
  const [models, setModels] = useState<readonly ProviderCatalogEntry[]>([]);
  const [modelKeys, setModelKeys] = useState<Partial<Record<GenerationOperation | "default", string>>>({});
  const [loadingModels, setLoadingModels] = useState(true);
  const [busy, setBusy] = useState(false);
  const [catalogError, setCatalogError] = useState<unknown>(null);
  const [error, setError] = useState<unknown>(null);
  const storageKey = toolJobStorage(tool, conversationCanvasId, resultSelection?.resultId);
  const [jobs, setJobs] = useState<readonly ToolJob[]>(() => readToolJobs(storageKey));
  const [duration, setDuration] = useState(0);
  const [frameSourceInfo, setFrameSourceInfo] = useState<Awaited<ReturnType<typeof videoPreparationClient.probe>>>();
  const [retakeConfirmed, setRetakeConfirmed] = useState(false);
  const [strokes, setStrokes] = useState<readonly ToolStroke[]>([]);
  const [cutoutSelecting, setCutoutSelecting] = useState(false);
  const [outpaintFrame, setOutpaintFrame] = useState(DEFAULT_OUTPAINT_FRAME);
  const [markers, setMarkers] = useState<readonly ToolAnnotation[]>([]);
  const source = inputs[0]?.[0];
  const autoReverseSource = useRef<CreateReference | undefined>(undefined);
  const activeReverseJob = useRef<string | undefined>(undefined);
  const reverse = tool.id === "media_reverse";
  const translation = tool.id === "image_translation";
  const marketing = toolUsesOutputType(tool);
  const remake = tool.id === "video_recreate";
  const configuredTool = marketing || remake || tool.id === "product_replacement";
  const operation = toolOperation(tool, source, options.outputType);
  const selectionKey = configuredTool ? operation : "default";
  const modelKey = modelKeys[selectionKey];
  const setModelKey = (value: string) => setModelKeys(current => ({ ...current, [selectionKey]: value }));
  const modelChoices = toolModels(models, tool, source, options.outputType, !!resultSelection);
  const availableChoice = modelChoices.find(item => toolModelKey(item) === modelKey);
  const sourceModel = resultSelection && modelChoices.find(({ model, provider }) =>
    provider.id === resultSelection.providerConnectionId && model?.definitionId === resultSelection.modelDefinitionId);
  const sourceProvider = resultSelection && modelChoices.find(({ provider }) => provider.id === resultSelection.providerConnectionId);
  const chosen = (resultSelection || configuredTool) && modelKey ? availableChoice : availableChoice ?? sourceModel ?? sourceProvider ?? modelChoices[0];
  const mask = toolUsesMask(tool);
  const cutout = tool.id === "image.cutout";
  const marks = toolUsesMarks(tool);
  const outpaint = tool.id === "image_outpaint";
  const detailRepair = tool.id === "image_detail_repair";
  const retake = tool.id === "video_partial_reshoot";
  const layers = tool.id === "image.layer-decompose";
  const imageSizes = tool.id === "image_multi_size";
  const videoSizes = tool.id === "video_multi_size";
  const liveMode = isDesktopRuntime() ? liveTemplateMode(tool.id, options.outputType, options.remakeMode) : undefined;
  const [templateSync, setTemplateSync] = useState<{
    mode: string; status: "loading" | "online" | "offline"; items?: readonly ToolTemplate[];
  }>();
  const [refreshTemplates, setRefreshTemplates] = useState(0);
  useEffect(() => {
    if (!liveMode) return;
    let active = true;
    const sync = async () => {
      try {
        const items = await loadLiveTemplates(tool.id, liveMode);
        if (!active) return;
        setTemplateSync({ mode: liveMode, status: "online", items });
      } catch {
        if (active) setTemplateSync(current => ({ ...(current?.mode === liveMode ? current : { mode: liveMode }), status: "offline" }));
      }
    };
    void sync();
    const interval = window.setInterval(() => void sync(), 120_000);
    return () => { active = false; window.clearInterval(interval); };
  }, [liveMode, tool.id, refreshTemplates]);
  const matchingSync = liveMode && templateSync?.mode === liveMode ? templateSync : undefined;
  const onlineTemplates = matchingSync?.items;
  const syncState = matchingSync?.status ?? "loading";
  const templates = workbench?.extraTemplates ?? (onlineTemplates?.length ? onlineTemplates : templatesForTool(tool.id, options.outputType, options.remakeMode));
  const template = selectedTemplate ?? (marketing ? templates[0] : undefined);
  const variant = template?.variants?.includes(selectedVariant) ? selectedVariant : template?.variants?.[0];
  const configuredFormat = marketing || remake;
  const showImageFormat = configuredFormat || !!template?.ratio;
  const requestedRatio = options.outputRatio ?? template?.ratio ?? (remake ? "adaptive" : "4:3");
  const requestedResolution = options.outputResolution ?? template?.resolution?.toLowerCase() ?? "2k";
  const optionalAdReferences = tool.id === "product_poster" && options.outputType === "video";
  const retakeSlots = useMemo(() => [...tool.slots, RETAKE_REFERENCE], [tool.slots]);
  const marketingVideo = marketing && options.outputType === "video";
  const photoVideo = marketingVideo && tool.id === "product_photography";
  const slots = remake ? REMAKE_SLOTS[options.remakeMode] : optionalAdReferences ? AD_VIDEO_SLOTS : photoVideo ? PHOTO_VIDEO_SLOTS
    : retake && retakeConfirmed ? retakeSlots : tool.slots;
  const extend = tool.id === "video_extend";
  const panorama = tool.id === "image.panorama";
  const capabilities = chosen?.model ? modelParameterCapabilities(chosen.model.operationSchema, operation, chosen.model.remoteModelId) : [];
  const configuredVideo = marketingVideo || remake;
  const videoPolicy = configuredVideo && chosen?.model ? videoModelCapabilities(chosen.provider.adapterId, chosen.model.remoteModelId) : undefined;
  const media = inputs.slice(0, slots.length).flat();
  const videoInputIssue = configuredVideo && chosen && source ? toolVideoInputIssue(chosen, tool, media) : undefined;
  const customImageFormat = operation === "image_to_image" && chosen?.model?.remoteModelId.startsWith("openai/gpt-image-2.6-");
  const ratioCapability = toolOutputCapability(capabilities, "ratio");
  const sizeCapability = toolOutputCapability(capabilities, "size");
  const resolutionCapability = toolOutputCapability(capabilities, "resolution");
  const seedreamPro = configuredFormat && operation === "image_to_image" && sizeCapability && chosen?.model && isSeedreamProImageModel(chosen.model.remoteModelId);
  const ratioValues = ratioCapability?.options.length ? ratioCapability.options.map(option => ({ value: String(option.value), label: option.label }))
    : seedreamPro ? SEEDREAM_PRO_RATIOS.map(value => ({ value, label: value }))
      : customImageFormat || ratioCapability?.type === "string" ? RATIOS.map(value => ({ value, label: value })) : [];
  const sizeOptions = configuredFormat && !ratioValues.length && operation === "image_to_image" ? sizeCapability?.options ?? [] : [];
  const outputRatio = configuredFormat ? ratioValues.find(option => option.value === requestedRatio)?.value
    ?? ratioValues.find(option => option.value === String(ratioCapability?.defaultValue))?.value ?? ratioValues[0]?.value : requestedRatio;
  const resolutionValues = customImageFormat ? ["1k", ...(template?.resolution?.toLowerCase() === "1.5k" ? ["1.5k"] : []), "2k", "4k"]
    : seedreamPro ? SEEDREAM_PRO_RESOLUTIONS : resolutionCapability?.options.map(option => String(option.value)) ?? [];
  const outputResolution = configuredFormat ? resolutionValues.find(value => value.toLowerCase() === requestedResolution.toLowerCase())
    ?? resolutionValues.find(value => value === String(resolutionCapability?.defaultValue)) ?? resolutionValues[0] : requestedResolution;
  const seedreamRatio = seedreamPro && SEEDREAM_PRO_RATIOS.find(value => value === outputRatio);
  const seedreamResolution = seedreamPro && SEEDREAM_PRO_RESOLUTIONS.find(value => value === outputResolution);
  const outputSize = seedreamRatio && seedreamResolution ? seedreamProSize(seedreamResolution, seedreamRatio)
    : sizeOptions.find(option => String(option.value) === options.outputSize)?.value
      ?? sizeOptions.find(option => option.value === sizeCapability?.defaultValue)?.value ?? sizeOptions[0]?.value;
  const videoDuration = toolOutputCapability(capabilities, "duration");
  const modelDuration = typeof videoDuration?.defaultValue === "number" ? videoDuration.defaultValue : undefined;
  const needsEightSeconds = veoRequiresEightSeconds(videoPolicy, remake ? "reference" : "auto", media.map(item => ({ kind: item.mediaType })),
    { resolution: outputResolution });
  const enumDurations = (videoDuration?.options ?? []).map(option => Number(option.value))
    .filter(value => value > 0 || configuredVideo && value === -1).sort((left, right) => left - right);
  const durationMin = Math.max(configuredVideo ? 1 : 4, Math.ceil(videoDuration?.minimum ?? 4));
  const durationMax = Math.floor(videoDuration?.maximum ?? 30);
  const durationOptions = needsEightSeconds && videoDuration && !parameterValueIssue(videoDuration, 8) ? [8] : enumDurations.length ? enumDurations
    : (extend || videoSizes || configuredVideo) && videoDuration && !videoDuration.options.length
      ? Array.from({ length: Math.max(0, durationMax - durationMin + 1) }, (_, index) => durationMin + index) : [];
  const intendedDuration = options.outputDuration ?? (configuredVideo ? template?.duration : undefined)
    ?? (extend ? 5 : videoSizes ? Math.round(frameSourceInfo?.durationSeconds ?? 5) : remake ? modelDuration ?? 5 : optionalAdReferences ? 16 : 10);
  const selectedDuration = durationOptions.includes(intendedDuration) ? intendedDuration
    : durationOptions.reduce((best, value) => Math.abs(value - intendedDuration) < Math.abs(best - intendedDuration) ? value : best, durationOptions[0] ?? modelDuration ?? intendedDuration);
  const frameResolutions = ["480p", "720p", "1080p"].filter(resolution =>
    capabilities.some(item => item.key === "resolution" && item.options.some(option => option.value === resolution)));
  const frameResolution = options.outputResolution && frameResolutions.includes(options.outputResolution) ? options.outputResolution
    : frameResolutions.includes("720p") ? "720p" : frameResolutions[0];
  useEffect(() => {
    if (!videoSizes || !source) return;
    let active = true;
    void videoPreparationClient.probe(referenceTargetOf(source)).then(info => {
      if (active) setFrameSourceInfo(info);
    }).catch(failure => { if (active) setError(failure); });
    return () => { active = false; };
  }, [videoSizes, source]);
  const showPrompt = !["super_resolution", "media_reverse", "image.cutout", "image.lighting", "image.layer-decompose", "image_inpaint_remove", "image_multi_size", "video_multi_size"].includes(tool.id);
  const update = <K extends keyof ToolOptions,>(field: K, value: ToolOptions[K]) => setOptions(current => ({ ...current, [field]: value }));
  const selectCutoutSubject = async (signal: AbortSignal) => {
    if (!source) throw new Error("请先导入原图。");
    setCutoutSelecting(true);
    setError(null);
    try {
      return await createCutoutMask(source, signal);
    } finally {
      setCutoutSelecting(false);
    }
  };
  useEscapeHandler({ canHandle: () => !drawerOpen && !busy && !(workbench && templateBusy), handle: onClose });
  useEffect(() => { close.current?.focus({ preventScroll: true }); }, []);
  useEffect(() => {
    if (!reverse) return;
    const open = (event: Event) => {
      const id: unknown = (event as CustomEvent<unknown>).detail;
      if (typeof id !== "string" || id !== activeReverseJob.current) return;
      activeReverseJob.current = undefined;
      if (document.hasFocus())
        void sendCreateToolResultToCanvas({ kind: "open", canvasId: reverseCanvasId(id) }).catch(setError);
    };
    window.addEventListener(reverseCanvasSaved, open);
    return () => window.removeEventListener(reverseCanvasSaved, open);
  }, [reverse]);
  useEffect(() => {
    if (!retake || !source) return;
    let active = true;
    void videoPreparationClient.probe(referenceTargetOf(source)).then(probe => {
      if (!active) return;
      setDuration(probe.durationSeconds);
      setOptions(current => ({ ...current, range: [0, Math.min(CREATE_RETAKE_MIN_RANGE, probe.durationSeconds)] }));
    }).catch(failure => { if (active) setError(failure); });
    return () => { active = false; };
  }, [source, retake]);
  useEffect(() => {
    let active = true;
    let revision = 0;
    const read = async () => {
      const request = ++revision;
      try {
        const catalogue = await loadProviderCatalog();
        if (active && request === revision) { setModels(catalogue); setCatalogError(null); }
      } catch (failure) {
        if (active && request === revision) setCatalogError(failure);
      } finally {
        if (active && request === revision) setLoadingModels(false);
      }
    };
    void read();
    const unsubscribe = subscribeProviderCatalogChanged(() => void read());
    return () => { active = false; unsubscribe(); };
  }, []);

  const setSlot = useCallback((index: number, references: readonly CreateReference[]) => {
    const slot = slots[index];
    if (!slot || !references.length || inflight.current) return;
    const limit = slot[2] ?? 1;
    setInputs(previous => previous.map((values, at) => {
      if (at !== index) return values;
      const accepted = references.filter(item => slot[1].includes(item.mediaType));
      if (limit === 1) return accepted.length ? accepted.slice(0, 1) : values;
      const byIdentity = new Map([...values, ...accepted].map(item => [JSON.stringify([item.path, item.providerConnectionId, item.assetId]), item]));
      return [...byIdentity.values()].slice(0, limit);
    }));
    setError(null);
    if (index === 0 && limit === 1) {
      setStrokes([]); setMarkers([]); setDuration(0); setRetakeConfirmed(false); setOutpaintFrame(DEFAULT_OUTPAINT_FRAME);
      setFrameSourceInfo(undefined);
      if (!marketing) setSelectedTemplate(current => current?.reference ? undefined : current);
    }
  }, [slots, marketing]);

  useEffect(() => {
    if (!isDesktopRuntime()) return;
    let stopped = false;
    const subscription = getCurrentWebview().onDragDropEvent(({ payload }) => {
      if (payload.type !== "drop" || stopped || !editor.current || drawerOpen) return;
      const x = payload.position.x / window.devicePixelRatio;
      const y = payload.position.y / window.devicePixelRatio;
      const hit = document.elementFromPoint(x, y)?.closest<HTMLElement>("[data-create-tool-drop]");
      if (!hit || !editor.current.contains(hit)) return;
      const index = Number(hit.dataset["createToolDrop"]);
      const slot = slots[index];
      if (!slot) return;
      const references = filesToReferences(payload.paths, slot[1]);
      if (references.length) setSlot(index, references);
      else setError(new Error("拖入的文件类型与当前素材栏不匹配。"));
    });
    void subscription.catch(setError);
    return () => { stopped = true; void subscription.then(unlisten => unlisten(), () => undefined); };
  }, [drawerOpen, setSlot, slots]);

  const local = (index: number) => {
    const [label, kinds, limit = 1] = slots[index]!;
    void pickLocalMediaFiles(kinds, { title: label, multiple: limit > 1 }).then(paths => setSlot(index, filesToReferences(paths, kinds))).catch(setError);
  };

  const chooseTemplate = async (value: ToolTemplate) => {
    if (value === template || templateBusy || busy) return;
    setError(null);
    const apply = () => {
      setSelectedTemplate(value);
      setSelectedVariant("");
      if (value.ratio || value.resolution || value.duration) setOptions(({ outputRatio: _ratio, outputResolution: _resolution, outputDuration, ...current }) => ({
        ...current, ...(value.duration ? { outputDuration: value.duration } : outputDuration != null ? { outputDuration } : {}),
      }));
    };
    if (!value.reference) {
      if (!marketing && template?.reference) setInputs(current => current.map((slot, index) => index === 0 ? [] : slot));
      apply();
      return;
    }
    setTemplateBusy(true);
    try {
      const reference = await freezeToolTemplate(value.reference, value.name, remake);
      setSlot(0, [reference]);
      apply();
    } catch (failure) { setError(failure); }
    finally { setTemplateBusy(false); }
  };
  const needsPrompt = marks;
  const retakeLength = options.range[1] - options.range[0];
  const retakeMax = Math.min(RETAKE_MAX_RANGE, duration);
  const validRetake = duration >= CREATE_RETAKE_MIN_RANGE && retakeLength >= CREATE_RETAKE_MIN_RANGE - 1e-6 && retakeLength <= retakeMax + 1e-6;
  const canSubmit = (!!chosen || cutout) && !videoInputIssue && slots.every((_, index) => ((optionalAdReferences || retake) && index > 0) || !!inputs[index]?.length) && (!needsPrompt || options.prompt.trim() !== "") &&
    (!mask || outpaint || strokes.some(stroke => !stroke.erase)) && (!retake || (validRetake && retakeConfirmed)) &&
    (!videoSizes || options.ratios.length > 0 && !!frameSourceInfo) && (!imageSizes || sizes.length > 0) && (!translation || languages.length > 0) && !templateBusy && !cutoutSelecting;

  const submit = async (model: ToolModel | undefined = chosen, prompt = options.prompt) => {
    if (!canSubmit || inflight.current) return;
    inflight.current = true;
    setBusy(true);
    setError(null);
    try {
      let upscaleScale = options.scale;
      const selection: { ratio?: string; imageSize?: ToolImageSize; language?: string }[] = imageSizes ? sizes.map(imageSize => ({ imageSize }))
        : videoSizes ? options.ratios.map(ratio => ({ ratio }))
        : Array.from({ length: extend ? extendCount : marketing && options.outputType === "image" ? imageCount : 1 }, () => ({}));
      if (translation && source) {
        const image = await loadToolImage(source);
        try {
          const imageSize = translationOutputSize(image.width, image.height, translationResolution);
          selection.splice(0, selection.length, ...languages.map(language => ({ language, imageSize })));
        } finally {
          image.close();
        }
      }
      if (tool.id === "super_resolution" && source?.mediaType === "image") {
        const image = await loadToolImage(source);
        try {
          const imageSize = upscaleOutputSize(image.width, image.height, options.resolution);
          const factor = Math.max(imageSize.width / image.width, imageSize.height / image.height);
          upscaleScale = factor <= 2 ? 2 : factor > 4 && model?.provider.adapterId === TOPAZ_ADAPTER_ID ? 6 : 4;
          selection[0] = { imageSize };
        } finally {
          image.close();
        }
      }
      const { outputRatio: _ratio, outputResolution: _resolution, outputDuration: _duration, ...baseOptions } = options;
      const runOptions: ToolOptions = { ...baseOptions, scale: upscaleScale, prompt, ...(template ? { template } : {}),
        referenceLabels: slots.flatMap(([label], index) => (inputs[index] ?? []).map(() => label.replace("（选填）", ""))),
        ...(variant ? { productAngle: variant } : {}),
        ...(showImageFormat && outputRatio ? { outputRatio } : {}),
        ...(showImageFormat && outputResolution ? { outputResolution } : {}),
        ...(outputSize !== undefined ? { outputSize: String(outputSize) } : {}),
        ...(configuredVideo && videoDuration ? { outputDuration: selectedDuration } : {}),
        ...(!showImageFormat && options.outputResolution ? { outputResolution: options.outputResolution } : {}),
        ...(!configuredVideo && options.outputDuration !== undefined ? { outputDuration: options.outputDuration } : {}),
        ...(extend ? { outputDuration: selectedDuration, outputResolution: options.outputResolution ?? "720p" } : {}),
        ...(videoSizes ? { outputDuration: selectedDuration, ...(frameResolution ? { outputResolution: frameResolution } : {}) } : {}),
        marks: describeToolAnnotations(markers, retake ? options.range[0] : 0),
        ...(marks && source?.mediaType === "image" && markers.length && model?.model?.remoteModelId.startsWith("openai/gpt-image-2.6-")
          ? { markup: await rasterToolAnnotations(source, markers) } : {}),
        ...(mask && source ? { region: await loadToolMask(source, strokes, outpaint ? outpaintFrame : undefined) } : {}),
      };
      if (mask && !runOptions.region) throw new Error("请等待原图载入后再生成。");
      const results = await Promise.allSettled(selection.map(async ({ ratio, imageSize, language }): Promise<ToolJob> => {
        const id = crypto.randomUUID();
        if (cutout && source) {
          const selected = strokes.length ? strokes : [await createCutoutMask(source, AbortSignal.timeout(60_000))];
          const localPath = await saveToolSelectedCutout(source, selected, id);
          try {
            const canvasId = await saveCutoutCanvas(id, source, localPath);
            return { id, kind: "local", label: tool.title, localPath, canvasId };
          } catch (failure) {
            setError(failure);
            return { id, kind: "local", label: tool.title, localPath };
          }
        }
        if (!model) throw new Error("请选择可用模型。");
        try {
          return await startToolJob(conversationCanvasId, tool, model, inputs.slice(0, slots.length).flat(),
            language ? { ...runOptions, language, outputResolution: translationResolution } : runOptions, id, ratio, imageSize);
        } catch (failure) {
          const recorded = await findSubmittedToolJob(tool, id, ratio, imageSize, language);
          if (recorded) return recorded;
          throw failure;
        }
      }));
      const started = results.flatMap(result => result.status === "fulfilled" ? [result.value] : []);
      const failures = results.flatMap((result, index) => {
        if (result.status !== "rejected") return [];
        const option = selection[index];
        const label = option?.language ?? (option?.imageSize ? toolSizeKey(option.imageSize) : option?.ratio);
        return [`${label ? `${label} · ` : ""}${backendErrorMessage(result.reason)}`];
      });
      if (started.length) {
        const registeredJobs = started.map(job => {
          if (!reverse || !source || !isDesktopRuntime()) return job;
          try {
            activeReverseJob.current = job.id;
            queueReverseCanvas(job.id, source);
            return { ...job, reverseCanvas: true };
          } catch (failure) {
            setError(failure);
            return job;
          }
        });
        if (workbench) {
          setWorkbenchTab("history");
          requestAnimationFrame(() => {
            historyPanel.current?.scrollTo({ top: 0 });
            historyPanel.current?.focus({ preventScroll: true });
          });
        } else {
          const next = [...registeredJobs, ...jobs].slice(0, MAX_TOOL_HISTORY);
          setJobs(next);
          try { localStorage.setItem(storageKey, JSON.stringify(next)); } catch {}
          requestAnimationFrame(() => { resultList.current?.firstElementChild?.scrollIntoView({ block: "nearest" }); });
        }
        onRefresh();
        const cutoutCanvas = cutout && registeredJobs[0]?.canvasId;
        if (cutoutCanvas) await sendCreateToolResultToCanvas({ kind: "open", canvasId: cutoutCanvas });
      }
      if (failures.length) setError(new Error(failures.join("\n")));
    } catch (failure) {
      setError(failure);
    } finally {
      inflight.current = false;
      setBusy(false);
    }
  };

  useEffect(() => {
    if (!reverse || !source || !canSubmit || autoReverseSource.current === source || inflight.current) return;
    autoReverseSource.current = source;
    void submit();
  }, [reverse, source, canSubmit, submit]);

  const browseTemplates = () => {
    if (!workbench) { templateWall.current?.querySelector("button")?.focus(); return; }
    setWorkbenchTab("templates");
    requestAnimationFrame(() => {
      templateTab.current?.focus({ preventScroll: true });
      templateTab.current?.scrollIntoView({ block: "nearest" });
    });
  };

  const upload = (index: number) => {
    const [label, kinds, limit = 1] = slots[index]!;
    const entries = inputs[index] ?? [];
    if ((translation || imageSizes || videoSizes) && index === 0 && entries[0]) {
      const reference = entries[0];
      return <ToolSource key={reference.path ?? reference.assetId ?? reference.name} reference={reference} videoSize={frameSourceInfo}
        multiSize={imageSizes} disabled={busy} onRemove={() => { setInputs([[]]); setFrameSourceInfo(undefined); setError(null); }} onReplace={replacement => {
          if (replacement === "upload") local(index);
          if (replacement === "library") pickReferences(kinds, 1, picked => setSlot(index, picked));
        }} />;
    }
    const inputList = entries.length > 0 && <ul className="create-tool-inputs">
        {entries.map((item, itemIndex) => <li key={`${item.path ?? item.assetId}-${itemIndex}`}>
          {item.mediaType === "image" && toolMediaSrc(item) && <img src={toolMediaSrc(item)} alt="" />}
          {item.mediaType === "video" && tool.layout === "form" && toolMediaSrc(item) && <video controls playsInline preload="metadata" src={toolMediaSrc(item)} aria-label={`预览 ${item.name}`} />}
          {item.mediaType === "audio" && toolMediaSrc(item) && <audio controls preload="metadata" src={toolMediaSrc(item)} aria-label={`试听 ${item.name}`} />}
          <span title={item.name}>{item.name}</span>
          <button type="button" aria-label={`移除 ${item.name}`} disabled={busy} onClick={() => {
            setInputs(previous => previous.map((slot, at) => at === index ? slot.filter((_, i) => i !== itemIndex) : slot));
            if (index === 0 && itemIndex === 0) {
              setStrokes([]); setMarkers([]); setDuration(0); setRetakeConfirmed(false);
              if (!marketing) setSelectedTemplate(undefined);
            }
          }}><Icon name="x" size="xs" /></button>
        </li>)}
      </ul>;
    const inputDisabled = busy || templateBusy || (limit > 1 && entries.length >= limit);
    const chooseFromLibrary = () => pickReferences(kinds, limit === 1 ? 1 : limit - entries.length, picked => setSlot(index, picked));
    const fileLabel = limit === 1 && entries.length ? "替换文件" : "从本地上传";

    if (workbench) {
      const optional = label.endsWith("（选填）");
      const name = label.replace(/^添加/, "").replace(/（选填）$/, "");
      const browse = index === 0 && templates.length > 0 && !marketing;
      return <div className="marketing-workbench__attachment" key={label} data-create-tool-drop={index} data-compact={marketing || undefined}>
        {marketing && <div className="marketing-workbench__attachment-heading">
          <strong>{name}</strong> <span>{optional ? "选填" : "必填"} {entries.length}/{limit}</span>
        </div>}
        <div className="marketing-workbench__drop" data-filled={entries.length > 0 || undefined}>
          {!marketing && (remake || browse) && <div className="marketing-workbench__drop-tags">
            <span>{remake ? index === 0 ? "参考" : "你的素材" : "场景"}</span>
            {browse && <button type="button" data-browse-template aria-label="选择模板" onClick={browseTemplates}>模板</button>}
          </div>}
          {inputList}
          {(!marketing || entries.length > 0) ? <div className="marketing-workbench__drop-actions">
            <button type="button" disabled={inputDisabled} aria-label={fileLabel} data-tooltip={fileLabel} onClick={() => local(index)}>
              <Icon name={kinds.includes("video") ? "video-camera" : "image-square"} size="md" />
            </button>
            <button type="button" disabled={inputDisabled} aria-label="从资产库选择" data-tooltip="从资产库选择" onClick={chooseFromLibrary}>
              <Icon name="folder-simple-plus" size="md" />
            </button>
          </div> : <div className="marketing-workbench__attachment-action">
            <button type="button" disabled={inputDisabled} aria-label={fileLabel} data-tooltip={fileLabel} onClick={() => local(index)}>
              <Icon name="plus" size="md" />
            </button>
            <button type="button" disabled={inputDisabled} aria-label="从资产库选择" data-tooltip="从资产库选择" onClick={chooseFromLibrary}>{name}</button>
          </div>}
          {!entries.length && !marketing && <div className="marketing-workbench__drop-caption">
            <p>{remake && index === 0 ? "添加参考视频或选择模板" : `添加${name}`}</p>
            <small>{limit > 1 ? `添加 1–${limit} 张图片` : "也可将文件拖到这里"}</small>
          </div>}
        </div>
      </div>;
    }

    return <div className="create-tool-upload" key={label} data-create-tool-drop={index}>
      {(tool.layout === "form" || (retake && index === 1)) && <div className="create-tool-inline create-tool-slot-label"><strong>{label}</strong><span>{entries.length}/{limit}</span></div>}
      {inputList}
      {entries.length === 0 && <p>将文件拖至此处添加</p>}
      <div className="create-tool-inline">
        <button type="button" disabled={inputDisabled} onClick={() => local(index)}><Icon name="upload-simple" size="xs" /> {fileLabel}</button>
        <button type="button" disabled={inputDisabled} onClick={chooseFromLibrary}><Icon name="folder-open" size="xs" /> 从资产库选择</button>
        {index === 0 && templates.length > 0 && !marketing && <button type="button" onClick={browseTemplates}>或选择右侧模板</button>}
      </div>
    </div>;
  };
  const isEntry = !tool.layout && !source;

  const templateList = templates.length > 0 && <div ref={templateWall} className="create-tool-template-wall" role="group" aria-label="选择效果预设">
          <h2>{remake ? `${options.remakeMode}模板` : "效果预设"}</h2>
          {liveMode && <p aria-live="polite">
            {syncState === "loading" ? "正在刷新模板…" : syncState === "online" ? "模板已更新" : onlineTemplates ? "刷新暂不可用，正使用上次模板" : "刷新暂不可用，正使用内置模板"}{" "}
            <button type="button" disabled={syncState === "loading" || busy || templateBusy} onClick={() => {
              setTemplateSync(current => ({ ...current, mode: liveMode, status: "loading" }));
              setRefreshTemplates(value => value + 1);
            }}>刷新</button>
          </p>}
          <div>{templates.map((item, index) => <button type="button" key={item.id ?? `${index}:${item.name}`}
            aria-pressed={item.id && template?.id ? item.id === template.id : item.name === template?.name}
            disabled={templateBusy || busy} onClick={() => void chooseTemplate(item)}>
            {item.cover && <img loading="lazy" src={item.cover} alt="" />}
            <span>{item.name}</span>
          </button>)}</div>
          {!remake && !workbench && <p>样图仅供参考，实际效果将结合你的素材与创作要求生成。</p>}
        </div>;
  const variantControl = template?.variants && <label>{template.variantLabel ?? "效果样式"}<select value={variant} onChange={event => setSelectedVariant(event.target.value)}>
    {template.variants.map(angle => <option key={angle}>{angle}</option>)}</select></label>;
  const formatControls = showImageFormat && <div className="create-tool-inline create-tool-format">
    {!workbench && variantControl}
    {marketing && options.outputType === "image" && <label>生成数量<select value={imageCount} onChange={event => setImageCount(Number(event.target.value))}>
      {[1, 2, 3, 4].map(count => <option key={count} value={count}>{count} 张</option>)}</select></label>}
    {(!configuredFormat || ratioValues.length > 0) && <label>画面比例<select value={outputRatio}
      onChange={event => update("outputRatio", event.target.value)}>
      {(configuredFormat ? ratioValues : RATIOS.map(value => ({ value, label: value })))
        .map(({ value, label }) => <option key={value} value={value}>{label}</option>)}</select></label>}
    {sizeOptions.length > 0 && <label>尺寸<select value={String(outputSize)} onChange={event => update("outputSize", event.target.value)}>
      {sizeOptions.map(({ value, label }) => <option key={String(value)} value={String(value)}>{label}</option>)}</select></label>}
    {(configuredFormat || customImageFormat) && resolutionValues.length > 0 && <label>分辨率<select value={outputResolution}
      onChange={event => update("outputResolution", event.target.value)}>
      {resolutionValues.map(value => <option key={value} value={value}>{value.toUpperCase()}</option>)}</select></label>}
    {configuredVideo && durationOptions.length > 0 && <label>生成时长<select value={selectedDuration}
      onChange={event => update("outputDuration", Number(event.target.value))}>
      {durationOptions.map(value => <option key={value} value={value}>{value === -1 ? "智能时长" : `${value} 秒`}</option>)}</select></label>}
  </div>;

  const fields = <>
        {remake && <div className="create-tool-toggle" aria-label="复刻模式">{VIDEO_REMAKE_MODES.map(mode =>
          <button type="button" key={mode} disabled={busy || templateBusy} aria-pressed={options.remakeMode === mode} onClick={() => {
            if (options.remakeMode === mode) return;
            if (selectedTemplate) setInputs(current => current.map((slot, index) => index === 0 ? [] : slot));
            setSelectedTemplate(undefined);
            setError(null);
            update("remakeMode", mode);
          }}>{mode}</button>)}</div>}
        {marketing && <div className="create-tool-toggle" aria-label="产物类型">{(["image", "video"] as const).map(kind =>
          <button type="button" key={kind} aria-pressed={options.outputType === kind} disabled={busy} onClick={() => {
            if (kind === options.outputType) return;
            setSelectedTemplate(undefined);
            setSelectedVariant("");
            if (kind === "video" && tool.id === "product_photography") setInputs(current => [current[0]?.slice(0, 1) ?? []]);
            setOptions(current => ({ ...current, outputType: kind, outputRatio: "4:3",
              outputResolution: kind === "image" ? "2k" : "720p" }));
          }}>{kind === "image" ? "图片" : "视频"}</button>)}</div>}
        {workbench && marketing && <div className="marketing-workbench__preset-group">
          <span>效果预设 <small>（必填）</small></span>
          <button type="button" className="marketing-workbench__preset"
            aria-label="选择效果预设" aria-controls={`${title}-templates`} onClick={browseTemplates}>
            {template?.cover && <img src={template.cover} alt="" />}
            <strong>{template?.name ?? "选择模板"}</strong>
            <span aria-hidden="true" className="marketing-workbench__switch-mark">⇆</span>
          </button>
        </div>}
        {template && !workbench && <div className="create-tool-active-template">
          <span>效果预设 · {template.name}</span>
          {template.preview && <video key={template.preview} controls playsInline preload="none" poster={template.cover}
            src={template.preview} aria-label={`预览模板 ${template.name}`} />}
        </div>}
        {templateBusy && <p role="status">正在导入模板素材…</p>}
        {slots.map((_, index) => retake && index > 0 ? null : upload(index))}
        {workbench && variantControl}
        {layers && source && toolMediaSrc(source) && <CanvasLayerSeparation studio key={toolMediaSrc(source)} src={toolMediaSrc(source)}
          providers={models.filter(({ provider }) => !provider.paused)} pending={busy} error={null} onClose={onClose}
          onSubmit={(providerId, prompt) => void submit(modelChoices.find(({ provider }) => provider.id === providerId), prompt)} />}
        {source && <>
          {detailRepair && toolMediaSrc(source) && <div className="create-tool-preview">
            <img src={toolMediaSrc(source)} alt="修复前的原图" />
          </div>}
          {reverse && toolMediaSrc(source) && <div className="create-tool-preview">
            {source.mediaType === "video" ? <video key={toolMediaSrc(source)} src={toolMediaSrc(source)} controls playsInline preload="metadata" />
              : <img src={toolMediaSrc(source)} alt={source.name} />}
          </div>}
          {extend && toolMediaSrc(source) && <div className="create-tool-preview">
            <video key={toolMediaSrc(source)} src={toolMediaSrc(source)} controls playsInline preload="metadata" aria-label="预览 视频1" />
          </div>}
          {(cutout || mask && !outpaint) && toolMediaSrc(source) && <CreateToolBrush key={toolMediaSrc(source)}
            src={toolMediaSrc(source)} name={source.name} strokes={strokes} onChange={setStrokes}
            {...(cutout ? { selectSource: () => loadToolImage(source), onAutoSelect: selectCutoutSubject, onError: setError } : {})} />}
          {outpaint && toolMediaSrc(source) && <CreateToolOutpaint key={toolMediaSrc(source)} src={toolMediaSrc(source)} name={source.name}
            frame={outpaintFrame} disabled={busy} onChange={setOutpaintFrame} />}
          {retake && !retakeConfirmed && toolMediaSrc(source) && <div className="create-tool-preview">
            <video key={toolMediaSrc(source)} ref={video} controls playsInline src={toolMediaSrc(source)} />
          </div>}
          {(marks || retake && retakeConfirmed) && toolMediaSrc(source) && <CreateToolAnnotations key={toolMediaSrc(source)}
            src={toolMediaSrc(source)} name={source.name} player={source.mediaType === "video" ? video : undefined}
            range={retake ? options.range : undefined} items={markers} onChange={setMarkers} />}
          {retake && retakeConfirmed && upload(1)}
          {retake && duration > 0 && duration < CREATE_RETAKE_MIN_RANGE && <p role="status">视频至少需要 {CREATE_RETAKE_MIN_RANGE} 秒才能重拍。</p>}
          {retake && duration >= CREATE_RETAKE_MIN_RANGE && (retakeConfirmed
            ? <div className="create-tool-inline"><span>重拍片段：{options.range[0].toFixed(1)} – {options.range[1].toFixed(1)} 秒</span>
              <button type="button" onClick={() => { setMarkers([]); setRetakeConfirmed(false); }}>重新截取</button></div>
            : <fieldset className="create-tool-range create-tool-trim"><legend>片段截取</legend>
              <div className="create-tool-trim-track" style={{ background: `linear-gradient(to right, transparent ${options.range[0] / duration * 100}%, var(--color-create-tools-accent) ${options.range[0] / duration * 100}% ${options.range[1] / duration * 100}%, transparent ${options.range[1] / duration * 100}%)` }} />
              {(["开始", "结束"] as const).map((label, index) => <label key={label}>{label} · {options.range[index]!.toFixed(1)} 秒
                <input type="range" min={index === 0 ? Math.max(0, options.range[1] - retakeMax) : options.range[0] + CREATE_RETAKE_MIN_RANGE}
                  max={index === 0 ? Math.max(0, options.range[1] - CREATE_RETAKE_MIN_RANGE) : Math.min(duration, options.range[0] + retakeMax)} step={0.1} value={options.range[index]} onChange={event => {
                  const value = event.currentTarget.valueAsNumber;
                  const [start, end] = options.range;
                  const next = (index === 0 ? [Math.min(value, end), end] : [start, Math.max(value, start)]) as readonly [number, number];
                  update("range", next);
                  if (video.current) { video.current.pause(); video.current.currentTime = value; }
                }} />
              </label>)}
              <span>{retakeLength.toFixed(1)} 秒 · 剪裁时长在 {CREATE_RETAKE_MIN_RANGE}～{Number(retakeMax.toFixed(1))}s</span>
              <button type="button" onClick={() => {
                if (video.current) { video.current.pause(); video.current.currentTime = 0; }
                update("range", [0, Math.min(CREATE_RETAKE_MIN_RANGE, duration)]);
              }}>重置</button>
              <button type="button" disabled={!validRetake} onClick={() => {
                if (video.current) video.current.currentTime = options.range[0];
                setRetakeConfirmed(true);
              }}>下一步</button>
            </fieldset>)}
          {tool.id === "super_resolution" && <div className="create-tool-inline">
            <label>放大至<select value={options.resolution} onChange={event => update("resolution", event.currentTarget.value)}>
              {(source.mediaType === "video" ? ["2k", "4k"] : ["2k", "4k", "8k"]).map(value => <option key={value} value={value}>{value.toUpperCase()}</option>)}
            </select></label>
          </div>}
          {panorama && <label>分辨率<select value={options.outputResolution ?? "2k"} onChange={event => update("outputResolution", event.currentTarget.value)}>
            <option value="2k">2K</option><option value="4k">4K</option></select></label>}
          {tool.id === "image.view-control" && toolMediaSrc(source) && <CreateToolAngles src={toolMediaSrc(source)}
            options={options} disabled={busy} fromResult={!!resultSelection} onChange={setOptions} />}
          {tool.id === "image.lighting" && toolMediaSrc(source) && <CreateToolLights src={toolMediaSrc(source)} options={options} disabled={busy} onChange={setOptions} />}
        </>}
        {imageSizes && <CreateToolSizes sizes={sizes} onChange={setSizes} disabled={busy} />}
        {videoSizes && <fieldset className="create-tool-ratios"><legend>选择画面比例</legend>{VIDEO_FRAME_RATIOS.map(([ratio, usage]) =>
          <label className="create-tool-ratio-option" key={ratio}>
            <input type="checkbox" checked={options.ratios.includes(ratio)} disabled={busy} onChange={() => {
              update("ratios", options.ratios.includes(ratio) ? options.ratios.filter(value => value !== ratio) : [...options.ratios, ratio]);
            }} />
            <span>{ratio.replace(":", " : ")}</span><small>{usage}</small>
          </label>)}</fieldset>}
        {videoSizes && source && <div className="create-tool-inline">
          {frameResolution && (busy ? <span>分辨率 {frameResolution.toUpperCase()}</span> :
            <CreateSelect ariaLabel="分辨率" value={frameResolution}
              options={frameResolutions.map(value => ({ value, label: value.toUpperCase() }))}
              onChange={value => update("outputResolution", value)} showCheck />)}
          <span role="status">{frameSourceInfo ? `${selectedDuration} 秒` : error ? "无法读取原片" : "正在读取原片…"}</span>
        </div>}
        {!workbench && formatControls}
        {translation && <>
          <fieldset className="create-tool-ratios"><legend>选择目标语言</legend>
            {LANGUAGES.filter((language, index) => moreLanguages || index < 9 || languages.includes(language)).map(language =>
              <label className="create-tool-ratio-option" key={language}>
                <input type="checkbox" checked={languages.includes(language)} disabled={busy} onChange={() => {
                  setLanguages(current => current.includes(language) ? current.filter(value => value !== language) : [...current, language]);
                }} />{language}
              </label>)}
            <button type="button" aria-expanded={moreLanguages} onClick={() => setMoreLanguages(value => !value)}>{moreLanguages ? "收起" : "更多"}</button>
          </fieldset>
          <label>分辨率<select value={translationResolution} disabled={busy} onChange={event => setTranslationResolution(event.target.value === "4k" ? "4k" : "2k")}>
            <option value="2k">高清 2K</option><option value="4k">超清（4K）</option>
          </select></label>
          <p className="create-tool-active-template">画面比例与原图一致</p>
        </>}
        {extend && source && <CreateExtendControls seconds={selectedDuration} choices={durationOptions} count={extendCount}
          disabled={busy || !chosen} onSeconds={seconds => update("outputDuration", seconds)} onCount={setExtendCount} />}
        {!isEntry && showPrompt && (!retake || retakeConfirmed) && <label>{workbench || outpaint || panorama || extend ? "提示词" : needsPrompt ? "修改要求" : "补充要求"}<textarea placeholder={outpaint ? "描述想要扩图的内容，不填将基于原图生成" : panorama ? "描述你想生成的全景图" : translation ? "说明目标受众或语言风格" : extend ? "描述接下来发生的内容" : needsPrompt ? "描述需要修改的内容" : "描述希望调整的内容（选填）"} value={options.prompt}
          onChange={event => update("prompt", event.currentTarget.value)} /></label>}
  </>;
  const controls = !isEntry && !layers && (!retake || retakeConfirmed) && <div className="create-tool-controls">
          {!cutout && catalogError != null && <ErrorAlert error={catalogError} />}
          {modelChoices.length > 0 && (resultSelection || configuredTool ? <CreateSelect ariaLabel="供应商与模型"
            value={chosen ? toolModelKey(chosen) : null} onChange={setModelKey} showCheck
            fallbackLabel="请选择供应商与模型"
            options={modelChoices.map(entry => ({ value: toolModelKey(entry), label: entry.name }))} />
            : <label>模型<select value={chosen ? toolModelKey(chosen) : ""} onChange={event => setModelKey(event.currentTarget.value)}>
              {modelChoices.map(entry => <option key={toolModelKey(entry)} value={toolModelKey(entry)}>{entry.name}</option>)}
            </select></label>)}
          {!cutout && !loadingModels && !chosen && <div className="create-tool-inline">
            <span>{modelChoices.length ? "所选模型已不可用，请重新选择。" : "请先配置支持此工具的供应商与模型。"}</span>
            <button type="button" onClick={onOpenSettings}>供应商与模型设置</button>
          </div>}
          {workbench && formatControls}
          {videoInputIssue && <p role="status">{videoInputIssue}</p>}
          <button type="button" className="create-tool-submit" disabled={!canSubmit || busy} onClick={() => void submit()}>
            {busy ? reverse ? "正在分析素材…" : "提交中…" : reverse ? "重新反推" : mask || tool.id === "super_resolution" ? "应用" : cutout ? "保存抠图" : detailRepair ? "修复图片" : panorama ? "生成全景图" : retake ? "提交" : marketing && options.outputType === "image" ? `生成 ${imageCount} 张` : "生成"}
          </button>
        </div>;

  if (workbench) {
    const tabs = [{ id: "history", label: "生成历史" }, { id: "templates", label: "模板库" }] as const;
    return <section ref={editor} className="create-tool-editor marketing-workbench" aria-labelledby={title}>
      <header className="marketing-workbench__bar">
        <button ref={close} type="button" aria-label="返回营销工作室" className="marketing-workbench__back" disabled={busy || templateBusy} onClick={onClose}>
          <Icon name="caret-left" size="sm" />营销工作室
        </button>
      </header>
      <div className="marketing-workbench__body">
        <section className="marketing-workbench__form" aria-label={`${tool.title}设置`}>
          <nav className="marketing-workbench__modes" aria-label="营销创作类型">
            <button type="button" disabled={busy || templateBusy} aria-label="前往营销视频生成" onClick={() => workbench.onOpenComposer("video")}>视频</button>
            <button type="button" disabled={busy || templateBusy} aria-label="前往营销图片生成" onClick={() => workbench.onOpenComposer("image")}>图片</button>
            <span aria-current="page">AI 工具</span>
          </nav>
          <div className="create-tool-fields marketing-workbench__fields">
            <div className="marketing-workbench__tool">
              <img src={toolCover(tool.id)} alt="" />
              <div><h1 id={title}>{tool.title}</h1><p>{tool.id === "product_replacement" ? "焕新商品形象" : tool.id === "video_recreate" ? "创意复刻，广告出彩" : tool.subtitle}</p></div>
              <div className="marketing-workbench__tool-actions">
                {busy || templateBusy ? <button type="button" disabled aria-label="切换营销工具"><span aria-hidden="true">⇆</span></button> :
                  <CreateSelect className="marketing-workbench__switch" ariaLabel="切换营销工具" value={tool.id} showCheck onChange={workbench.onSelectTool}
                    icon={<span aria-hidden="true" className="marketing-workbench__switch-mark">⇆</span>}
                    options={workbench.tools.map(item => ({ value: item.id, label: item.title }))} />}
                <button type="button" aria-label="关闭工具" disabled={busy || templateBusy} onClick={onClose}><Icon name="x" size="sm" /></button>
              </div>
            </div>
            {fields}
          </div>
          <footer className="marketing-workbench__footer">
            {error != null && <ErrorAlert error={error} />}
            {controls}
          </footer>
        </section>
        <section className="marketing-workbench__browser" aria-label="生成历史与模板">
          <div className="marketing-workbench__tabs" role="tablist" aria-label="营销内容" onKeyDown={event => {
            if (!["ArrowLeft", "ArrowRight", "Home", "End"].includes(event.key)) return;
            event.preventDefault();
            const next = event.key === "Home" ? "history" : event.key === "End" ? "templates" : workbenchTab === "history" ? "templates" : "history";
            setWorkbenchTab(next);
            event.currentTarget.querySelector<HTMLButtonElement>(`[aria-controls="${title}-${next}"]`)?.focus();
          }}>
            {tabs.map(tab => <button type="button" role="tab" key={tab.id} id={`${title}-tab-${tab.id}`}
              ref={tab.id === "templates" ? templateTab : undefined} aria-controls={`${title}-${tab.id}`}
              aria-selected={workbenchTab === tab.id} tabIndex={workbenchTab === tab.id ? 0 : -1} onClick={() => setWorkbenchTab(tab.id)}>{tab.label}</button>)}
          </div>
          <div ref={historyPanel} className="marketing-workbench__pane" role="tabpanel" id={`${title}-history`}
            aria-labelledby={`${title}-tab-history`} hidden={workbenchTab !== "history"} tabIndex={0}>{workbench.history}</div>
          <div className="marketing-workbench__pane marketing-workbench__pane--templates" role="tabpanel" id={`${title}-templates`}
            aria-labelledby={`${title}-tab-templates`} hidden={workbenchTab !== "templates"} tabIndex={0}>
            {workbenchTab === "templates" && template?.preview && <div className="marketing-workbench__template-preview">
              <video key={template.preview} src={template.preview} poster={template.cover} controls playsInline preload="none" aria-label={`预览模板 ${template.name}`} />
              <strong>{template.name}</strong>
            </div>}
            {templateList || <p className="marketing-workbench__empty">添加场景原图和商品图即可开始替换。</p>}
          </div>
        </section>
      </div>
    </section>;
  }

  return <section ref={editor} className="create-tool-editor" aria-labelledby={title}
    data-entry={isEntry} data-result={!!resultSelection || undefined}>
    <button ref={close} className="create-tool-close" type="button" aria-label="关闭工具" disabled={busy} onClick={onClose}><Icon name="x" size="sm" /></button>
    <div className="create-tool-editor-scroll">
    <div className="create-tool-editor-grid" data-layout={tool.layout ?? "standard"}>
      <header>
        {!resultSelection && templates.length === 0 && <img src={toolCover(tool.id)} alt="" />}
        <h1 id={title}>{tool.title}</h1>
        <p>{tool.description}</p>
        {templateList}
      </header>
      <div className="create-tool-fields">
        {fields}
        {controls}
        {error != null && <ErrorAlert error={error} />}
        {jobs.length > 0 && <div ref={resultList} className="create-tool-results">
          {jobs.map(job => <ToolResult key={job.id} job={job} onFinished={onRefresh} onUsePrompt={onUsePrompt} panorama={tool.id === "image.panorama"} masked={mask} extend={tool.id === "video_extend"} />)}
        </div>}
      </div>
    </div>
    </div>
  </section>;
}

export function CreateToolsPanel({ launch, onReturn, openComposer, pickReferences, onOpenSettings, onUsePrompt, onRefresh, drawerOpen }: {
  readonly launch: { readonly tool: CreateTool; readonly source?: CreateReference } | null;
  readonly onReturn: () => void;
  readonly openComposer: (mode: "image" | "video") => void;
  readonly pickReferences: PickReferences;
  readonly onOpenSettings: () => void;
  readonly onUsePrompt: (prompt: string) => void;
  readonly onRefresh: () => void;
  readonly drawerOpen: boolean;
}) {
  const [selected, setSelected] = useState<CreateTool | null>(() => launch?.tool ?? null);
  const [category, setCategory] = useState<ToolGroup | "全部">("全部");
  const panelId = useId();
  const trigger = useRef<HTMLButtonElement | null>(null);
  const tabList = useRef<HTMLDivElement>(null);
  const categories = ["全部", ...TOOL_GROUPS] as const;
  const closeTool = useCallback(() => {
    if (launch) { onReturn(); return; }
    setSelected(null);
    requestAnimationFrame(() => trigger.current?.focus({ preventScroll: true }));
  }, [launch, onReturn]);

  return <div className="create-tools" data-tool-open={selected !== null}>
    <div className="create-tools-catalogue" inert={selected !== null}>
      <h1>创作所需 一应俱全</h1>
      <div ref={tabList} role="tablist" aria-label="分类" className="create-tools-tabs" onKeyDown={event => {
        const step = event.key === "ArrowRight" ? 1 : event.key === "ArrowLeft" ? -1 : 0;
        if (!step && event.key !== "Home" && event.key !== "End") return;
        event.preventDefault();
        const position = event.key === "Home" ? 0 : event.key === "End" ? categories.length - 1 :
          (categories.indexOf(category) + step + categories.length) % categories.length;
        const next = categories[position];
        if (next) { setCategory(next); tabList.current?.querySelectorAll("button")[position]?.focus(); }
      }}>
        {categories.map((value, index) => <button type="button" role="tab" key={value} aria-selected={value === category}
          aria-controls={panelId} id={`${panelId}-${index}`} tabIndex={value === category ? 0 : -1} onClick={() => setCategory(value)}>{value}</button>)}
      </div>
      <div id={panelId} role="tabpanel" aria-labelledby={`${panelId}-${categories.indexOf(category)}`}>
        {TOOL_GROUPS.filter(group => category === "全部" || group === category).map(group => <section key={group} className="create-tools-section">
          <h2>{group}</h2>
          <div className="create-tools-grid">{CREATE_TOOLS.filter(tool => tool.group === group).map(tool =>
            <button className="create-tool-card" type="button" key={tool.id} aria-label={tool.title} onClick={event => {
              if (tool.composer) { openComposer(tool.composer); return; }
              trigger.current = event.currentTarget;
              setSelected(tool);
            }}>
              <span className="create-tool-card-media">
                <img src={toolCover(tool.id)} alt="" loading={tool.group === "精选" ? "eager" : "lazy"} />
                <span className="create-tool-card-action">去使用</span>
              </span>
              <span className="create-tool-card-info"><strong>{tool.title}</strong><span title={tool.subtitle}>{tool.subtitle}</span></span>
            </button>)}</div>
        </section>)}
        <p className="create-tools-end">没有更多了</p>
      </div>
    </div>
    {selected && launch?.source && isVideoResultTool(selected) ? <VideoResultEditor key={`${selected.id}:${launch.source.path}`} tool={selected}
      source={launch.source} onClose={closeTool} onOpenSettings={onOpenSettings} onRefresh={onRefresh} onUsePrompt={onUsePrompt} />
      : selected && <ToolEditor key={selected.id} tool={selected} initialSource={launch?.source} onClose={closeTool} pickReferences={pickReferences}
        onOpenSettings={onOpenSettings} onUsePrompt={onUsePrompt} onRefresh={onRefresh} drawerOpen={drawerOpen} />}
  </div>;
}
