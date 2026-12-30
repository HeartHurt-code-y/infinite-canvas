import { Fragment, useCallback, useEffect, useId, useMemo, useRef, useState } from "react";
import type { PointerEvent as ReactPointerEvent } from "react";
import { createPortal } from "react-dom";
import { ErrorAlert } from "../../components/ErrorAlert";
import { CanvasSelect } from "../../components/CanvasSelect";
import { ArrowLeft, AudioLines, ChevronDown, Eye, EyeOff, GalleryHorizontalEnd, Grid3X3, List, Maximize2, Minimize2, PanelRight, Redo2, Scissors, Settings2, SkipBack, SkipForward, Subtitles, Trash2, Type, Undo2, Volume2, VolumeX, X, ZoomIn, ZoomOut } from "lucide-react";
import { backendErrorMessage, isDesktopRuntime, type MediaReferenceTarget } from "../../lib/backend";
import { avSeparationActive, avSeparationClient, type AvSeparationMode } from "../../lib/avSeparation";
import { ClipTimelinePlayer } from "./ClipTimelinePlayer";
import {
  buildTimelineHandoffPayload,
  clearResumableClipSession,
  dispatchTimelineHandoffEvent,
  readResumableClipSession,
  saveResumableClipSession,
  type ClipResumableSession,
} from "./clipSessionHandoff";
import { ClipTimelineAudioWave } from "./ClipTimelineAudioWave";
import { useLocalVideoPoster } from "./localVideoPoster";
import { ClipTextControls } from "./ClipTextControls";
import { estimateClipWords, clipTypographyIssue, DEFAULT_TEXT_ANIMATION } from "../../lib/clipTypography";
import { clipOverlap, clipTimelineLayout, clipTimeLanes } from "./clipTimelineLayout";
import { recognizeClipSubtitles, type SubtitleRecognizer } from "./clipSubtitleRecognition";
import { ClipSpeechPanel } from "./ClipSpeechPanel";
import { GeneratedAudioCard, GeneratedAudioInspector, type GeneratedAudioAsset, type TimelineAddon } from "./ClipGeneratedAudio";
import { toMediaSrc } from "../../lib/backend";
import { videoPreparationClient } from "../../lib/videoPreparation";
import { CLIP_JOB_LABEL, clipAudioDuration, clipJobActive, clipRenderClient, importClipProject, readClipProject, DEFAULT_CLIP_SETTINGS, type ClipTimelineSettings, type ClipAudio, type ClipOverlay, type ClipEdit, type ClipRenderJob, type ClipAgentModels, type ClipAgentModelOption, type ClipAgentModelChoice } from "../../lib/videoClipEditing";
import { VIDEO_CLIP_ASPECT_RATIOS, VIDEO_CLIP_RESOLUTIONS, type VideoClipParams } from "./videoClipModes";
import { exportArtifactToDesktop, revealDesktopItem } from "./desktopActions";
import type { VideoClipInput } from "./workspaceModel";
import "./VideoClipTimeline.css";

export interface VideoClipTimelineProps {
  readonly name: string;
  readonly inputs: readonly VideoClipInput[];
  readonly saved: readonly ClipEdit[] | undefined;
  readonly savedSettings: ClipTimelineSettings | undefined;
  readonly params: VideoClipParams;
  readonly jobs: readonly ClipRenderJob[];
  readonly autoStart: boolean;
  readonly onSave: (clips: readonly ClipEdit[], settings: ClipTimelineSettings) => void;
  readonly onRender: (clips: readonly ClipEdit[], intelligent: boolean, settings: ClipTimelineSettings, instructions: string, exportParams?: VideoClipParams) => Promise<string | undefined>;
  readonly onCancelJob: (id: string) => Promise<void>;
  readonly onResumeJob: (id: string) => Promise<void>;
  readonly onClose: () => void;
  readonly locateMix?: ((outputId: string) => void) | undefined;
  readonly readError?: unknown;
  readonly onRefresh: () => void;
  readonly onImportParams: (params: VideoClipParams) => void;
  readonly onCanvasExport?: (path: string) => Promise<void>;
  readonly onUseCompleted?: (job: ClipRenderJob) => void;
  readonly models: ClipAgentModels;
  readonly modelOptions: Readonly<Record<keyof ClipAgentModels, readonly ClipAgentModelOption[]>>;
  readonly onModelChange: (kind: keyof ClipAgentModels, model: ClipAgentModelChoice) => void;
  readonly onRunAgent?: (() => Promise<void>) | undefined;
  readonly nodeError?: unknown;
  readonly timelineAddon?: TimelineAddon | undefined;
  readonly startWithSubtitle?: boolean | undefined;
  readonly autoRecognizeSubtitles?: boolean | undefined;
  readonly subtitleRecognizer?: SubtitleRecognizer | undefined;
  readonly dock?: {
    readonly height: number;
    readonly onResize: (height: number) => void;
    readonly onExpand: () => void;
  } | undefined;
}
const formatTime = (time: number) => {
  if (!Number.isFinite(time)) return "—";
  const ticks = Math.max(0, Math.round(time * 100));
  return `${Math.floor(ticks / 6000)}:${((ticks % 6000) / 100).toFixed(2).padStart(5, "0")}`;
};
const CLIP_AUDIO_LANES = [
  { role: "background_music", title: "背景音乐" },
  { role: "sound_effect", title: "音效" },
  { role: "narration", title: "旁白" },
] as const;
function ClipStripPoster({ target }: { target: ClipEdit["target"] }) {
  const { src } = useLocalVideoPoster(target.kind === "local_file" ? target.path : null);
  return src ? <span className="clip-timeline__strip-poster" style={{ backgroundImage: `url(${JSON.stringify(src)})` }} aria-hidden="true" /> : null;
}

function agentFailureSummary(error: string): string | undefined {
  let payload: unknown;
  try { payload = JSON.parse(error) as unknown; } catch { return undefined; /* Legacy plain text uses ErrorAlert's normal summary. */ }
  function messageFrom(value: unknown, depth = 0): string | undefined {
    if (!value || typeof value !== "object" || depth > 8) return undefined;
    const record = value as Record<string, unknown>;
    for (const key of ["error", "source", "details"]) {
      const nested = messageFrom(record[key], depth + 1);
      if (nested) return nested;
    }
    if (typeof record["rawResponse"] === "string") {
      try {
        const upstream = messageFrom(JSON.parse(record["rawResponse"]) as unknown, depth + 1);
        if (upstream) return upstream;
      } catch { /* The full non-JSON provider diagnostic remains expandable. */ }
    }
    return typeof record["message"] === "string" ? record["message"].replace(/^protocol error:\s*/, "") : undefined;
  }
  const message = messageFrom(payload);
  return message ? `Agent 调用失败：${message.slice(0, 400)}` : undefined;
}

/** The editor stores decisions and stable identities. Preview leases never enter the canvas document. */
const CLIP_TIMELINE_MIN_HEIGHT = 178;
const CLIP_TIMELINE_MAX_HEIGHT = 537;
const CLIP_EDITOR_SIDE_MIN = 320;
const CLIP_EDITOR_SIDE_MAX = 480;
const CLIP_EDITOR_SIDE_TABS = [
  { key: "canvas", label: "画布" },
  { key: "assets", label: "资产" },
  { key: "local", label: "本地文件夹" },
  { key: "transitions", label: "转场" },
] as const;
type ClipEditorSideTab = (typeof CLIP_EDITOR_SIDE_TABS)[number]["key"];

const CLIP_TRANSITION_LIBRARY = [
  { kind: "fade", label: "叠化", desc: "柔和交叉溶解过渡，适合镜头自然衔接", defaultSeconds: 0.4 },
  { kind: "black", label: "闪黑", desc: "穿黑转场（导出帧率下至少需 3 帧）", defaultSeconds: 0.3 },
  { kind: "white", label: "闪白", desc: "穿白转场（导出帧率下至少需 3 帧）", defaultSeconds: 0.3 },
  { kind: "fadein", label: "淡入", desc: "柔和淡入衔接下一镜头，保留前半段余韵", defaultSeconds: 0.4 },
  { kind: "fadeout", label: "淡出", desc: "先平稳淡出再揭示下一镜头，适合情绪收尾", defaultSeconds: 0.4 },
  { kind: "dip", label: "渐隐渐显", desc: "平滑渐暗后渐亮切入，适合转场或时间跳跃", defaultSeconds: 0.5 },
] as const;

const CLIP_GUIDE_STORAGE_KEY = "libtv-clip-editor-guide-v1";
const CLIP_GUIDE_STEPS = [
  { title: "从左侧快速添加素材与转场", desc: "在左侧「画布 / 转场」面板点击即可加入轨道或为片段衔接应用叠化、闪黑、闪白转场。" },
  { title: "在时间轴精准分割与吸附", desc: "拖动播放头后点击剪刀图标分割片段，开启吸附可自动对齐片段与字幕边界。" },
  { title: "一键去停顿与智能字幕", desc: "顶部「素材粗剪」可分析并移除原声停顿，「口播智能剪辑」与字幕轨支持批量样式同步。" },
  { title: "高清导出到本地或画布", desc: "完成编辑后点击右上角「导出」，支持导出 MP4 / WEBM 成片、SRT 字幕与工程文件。" },
] as const;

function readClipGuideDismissed(): boolean {
  try { return localStorage.getItem(CLIP_GUIDE_STORAGE_KEY) === "1"; } catch { return true; }
}

function dismissClipGuideStorage() {
  try { localStorage.setItem(CLIP_GUIDE_STORAGE_KEY, "1"); } catch { /* ignore */ }
}

export function VideoClipTimeline({ name, inputs, saved, savedSettings, params, jobs, autoStart, onSave, onRender, onCancelJob, onResumeJob, onClose, locateMix, readError, onRefresh, onImportParams, onCanvasExport, onUseCompleted, models, modelOptions, onModelChange, onRunAgent, nodeError, timelineAddon, startWithSubtitle, autoRecognizeSubtitles, subtitleRecognizer, dock }: VideoClipTimelineProps) {
  const docked = dock !== undefined;
  const titleId = useId();
  const dialogRef = useRef<HTMLDialogElement>(null);
  const dockResizeStart = useRef<{ y: number; height: number } | null>(null);
  const [clips, setClips] = useState<readonly ClipEdit[]>(autoStart ? [] : saved ?? []);
  const [settings, setSettings] = useState<ClipTimelineSettings>({ ...DEFAULT_CLIP_SETTINGS, ...savedSettings });
  const [durations, setDurations] = useState<ReadonlyMap<string, number>>(new Map());
  const identitiesRef = useRef(new Map<string, string>());
  const [selected, setSelected] = useState(-1);
  const [selectedOverlay, setSelectedOverlay] = useState<string | null>(null);
  const [selectedAudio, setSelectedAudio] = useState<string | null>(null);
  const [separatingStem, setSeparatingStem] = useState<AvSeparationMode | null>(null);
  const sessionKey = useMemo(() => (name || "default").slice(0, 80), [name]);
  const [resumableSession, setResumableSession] = useState<ClipResumableSession | null>(() => {
    if (autoStart) return null;
    const existing = readResumableClipSession((name || "default").slice(0, 80));
    if (!existing || existing.clips.length === 0) return null;
    const savedSig = JSON.stringify({ clips: saved ?? [], settings: savedSettings ?? DEFAULT_CLIP_SETTINGS });
    const resumeSig = JSON.stringify({ clips: existing.clips, settings: existing.settings });
    return savedSig === resumeSig ? null : existing;
  });
  useEffect(() => {
    if (autoStart || clips.length === 0) return;
    const timer = window.setTimeout(() => {
      saveResumableClipSession({
        version: 1,
        sessionKey,
        name,
        updatedAt: Date.now(),
        clips,
        settings,
        params,
      });
    }, 600);
    return () => window.clearTimeout(timer);
  }, [autoStart, clips, name, params, sessionKey, settings]);
  const [playingAsset, setPlayingAsset] = useState<string | null>(null);
  const [seek, setSeek] = useState<{ index: number; nonce: number; time?: number }>({ index: 0, nonce: 0 });
  const [timelineTime, setTimelineTime] = useState(0);
  const [error, setError] = useState<unknown>(null);
  const [loading, setLoading] = useState(true);
  const [sending, setSending] = useState(false);
  const [roughCut, setRoughCut] = useState<"open" | "analyzing" | readonly ClipEdit[] | null>(null);
  const [speechOpen, setSpeechOpen] = useState(false);
  const [selectedVisual, setSelectedVisual] = useState<string | null>(null);
  const [chosenJob, setChosenJob] = useState("");
  const [outputPreview, setOutputPreview] = useState<{ path: string; name: string } | null>(null);
  const [zoom, setZoom] = useState(timelineAddon ? 88 : 100);
  const [transport, setTransport] = useState<HTMLDivElement | null>(null);
  const [showPreview, setShowPreview] = useState(true);
  const [videoVisible, setVideoVisible] = useState(true);
  const [audioVisible, setAudioVisible] = useState(true);
  const [toolsOpen, setToolsOpen] = useState(false);
  const [transitionMenu, setTransitionMenu] = useState(false);
  const [exportMenu, setExportMenu] = useState(false);
  const [exportDraft, setExportDraft] = useState<{ local: boolean; format: ClipTimelineSettings["format"]; resolution: VideoClipParams["resolution"] } | null>(null);
  const [localExport, setLocalExport] = useState<string | null>(null);
  const [canvasExport, setCanvasExport] = useState<string | null>(null);
  const [trackHeight, setTrackHeight] = useState<number | null>(() => (dock ? null : CLIP_TIMELINE_MIN_HEIGHT));
  const [editorSideTab, setEditorSideTab] = useState<ClipEditorSideTab>("canvas");
  const [editorSideWidth, setEditorSideWidth] = useState(CLIP_EDITOR_SIDE_MIN);
  const editorSideDrag = useRef<{ id: number; x: number; width: number } | null>(null);
  const [guideStep, setGuideStep] = useState<number | null>(() => (!dock && !timelineAddon && !readClipGuideDismissed() ? 0 : null));
  const [snap, setSnap] = useState(true);
  const [assetFilter, setAssetFilter] = useState("");
  const [assetGrid, setAssetGrid] = useState(false);
  const [adjustments, setAdjustments] = useState(true);
  const [recognition, setRecognition] = useState<{ done: number; total: number; message?: string }>();
  const recognitionRun = useRef<AbortController | null>(null);
  const latestClips = useRef(clips);
  useEffect(() => { latestClips.current = clips; }, [clips]);
  useEffect(() => () => recognitionRun.current?.abort(), []);
  const audioDurations = useRef(new Map<string, number>());
  const placingAudio = useRef(false);
  const [audioPlacementBusy, setAudioPlacementBusy] = useState(false);
  const mounted = useRef(false);
  useEffect(() => { mounted.current = true; return () => { mounted.current = false; }; }, []);
  const sendingRef = useRef(false);
  const nativePickerRef = useRef(false);
  useEffect(() => {
    const guard = (event: KeyboardEvent) => {
      if (nativePickerRef.current && event.key === "Escape" && !event.isComposing && event.keyCode !== 229) { event.preventDefault(); event.stopImmediatePropagation(); }
    };
    document.addEventListener("keydown", guard, true);
    return () => document.removeEventListener("keydown", guard, true);
  }, []);
  const autoStartedRef = useRef(false);
  const initialSubtitleAdded = useRef(false);
  const initialSubtitleRecognized = useRef(false);
  const newestRef = useRef(jobs[0]?.id);
  const initialRef = useRef({
    inputs,
    saved: autoStart ? undefined : saved,
    outputProject: !autoStart && !saved
      ? jobs.find(job => job.agent?.outputs.length)?.agent?.outputs[0]?.projectPath
      : undefined,
    agent: Boolean(onRunAgent) || jobs.some(job => job.agent != null),
  });
  const onSaveRef = useRef(onSave);
  const settingsRef = useRef(settings);
  const undoRef = useRef<{ clips: readonly ClipEdit[]; settings: ClipTimelineSettings }[]>([]);
  const redoRef = useRef<{ clips: readonly ClipEdit[]; settings: ClipTimelineSettings }[]>([]);
  const draggedRef = useRef<{ index: number; x: number; y: number } | null>(null);
  const suppressDragClickRef = useRef(false);
  const [dragging, setDragging] = useState<number | null>(null);
  useEffect(() => { onSaveRef.current = onSave; settingsRef.current = settings; }, [onSave, settings]);
  const job = jobs.find(item => item.id === chosenJob) ?? jobs[0];
  useEffect(() => {
    if (nodeError || job?.agent && (job.status === "completed" || job.status === "failed")) setToolsOpen(true);
  }, [job?.id, job?.status, nodeError]);
  const running = jobs.some(clipJobActive);
  const blocked = running || sending || loading;
  const selectedClip = clips[selected];
  const overlay = settings.overlays.find(item => item.id === selectedOverlay);
  const audio = settings.audio.find(item => item.id === selectedAudio);
  const selectedAsset = audio?.target.kind === "local_file" ? timelineAddon?.assets.find(asset =>
    audio.target.kind === "local_file" && asset.path === audio.target.path) : undefined;
  const pendingAudio = timelineAddon?.pending;
  const audioLanes = useMemo(() => CLIP_AUDIO_LANES.flatMap(({ role, title }) =>
    clipTimeLanes(settings.audio.filter(item => (item.role ?? "background_music") === role), item =>
      [item.offset || 0, (item.offset || 0) + Math.max(0, clipAudioDuration(item) || 0)])
      .map(items => ({ role, title, items }))), [settings.audio]);
  const overlayLanes = useMemo(() => (["text", "subtitle"] as const).flatMap(kind =>
    clipTimeLanes(settings.overlays.filter(item => item.kind === kind), item => [item.start || 0, item.end || 0])
      .map(items => ({ kind, items }))), [settings.overlays]);
  const layout = useMemo(() => clipTimelineLayout(clips), [clips]);
  const total = layout.at(-1)?.end ?? 0;
  const visuals = settings.visuals ?? [];
  const visualLanes = useMemo(() => clipTimeLanes(settings.visuals ?? [], track => [track.offset, track.offset + track.end - track.start]), [settings.visuals]);
  const roughCutIssue = settings.overlays.length || settings.audio.length || visuals.length
    ? "请在添加独立文字、音频或补充画面轨之前粗剪，以免改变它们与视频的对齐。"
    : clips.some(clip => clip.transition || clip.caption.trim())
      ? "请在添加转场或片段字幕之前粗剪。"
      : null;
  const rulerEnd = Math.max(total, 16, ...settings.audio.map(track => (track.offset || 0) + (clipAudioDuration(track) || 0)),
    ...visuals.map(track => track.offset + (track.end - track.start)));
  const trackPercent = (seconds: number) => `${seconds / rulerEnd * 100}%`;
  const playhead = selectedClip ? selectedClip.start + timelineTime - (layout[selected]?.start ?? 0) : 0;
  const duration = selectedClip ? durations.get(JSON.stringify(selectedClip.target)) ?? selectedClip.end : 0;
  useEffect(() => {
    if (newestRef.current !== jobs[0]?.id) { setChosenJob(jobs[0]?.id ?? ""); newestRef.current = jobs[0]?.id; }
  }, [jobs[0]?.id]);
  useEffect(() => {
    const dialog = dialogRef.current;
    const previous = document.activeElement instanceof HTMLElement ? document.activeElement : null;
    if (docked) dialog?.show();
    else dialog?.showModal();
    return () => { dialog?.close(); if (previous?.isConnected) previous.focus({ preventScroll: true }); };
  }, [docked]);
  useEffect(() => {
    let disposed = false;
    const read = async () => {
      try {
        const initial = initialRef.current;
        const project = initial.outputProject ? await readClipProject(initial.outputProject) : null;
        const available = initial.inputs.filter(input => input.nodeType === "video" && input.target);
        const existing = project?.clips ?? initial.saved ?? [];
        if (!available.length && !existing.length && !initial.agent && !docked) throw new Error("请先连接一段已保存的视频素材。");
        const additions = project || initial.saved ? [] : available.map(input => ({ target: input.target!, name: input.name }));
        const values = new Map<string, number>();
        for (const input of [...existing, ...additions]) {
          const token = JSON.stringify(input.target);
          if (values.has(token)) continue;
          const probe = await videoPreparationClient.probe(input.target as MediaReferenceTarget);
          if (disposed) return;
          values.set(token, probe.durationSeconds); identitiesRef.current.set(token, probe.sourceIdentity);
        }
        if (disposed) return;
        setDurations(values);
        if (project) {
          setClips(project.clips);
          setSettings(project.settings);
        } else if (additions.length) {
          const next = additions.map(input => ({ ...input, start: 0, end: values.get(JSON.stringify(input.target))!, volume: 1, fade: false, caption: "" }));
          const audio: ClipAudio[] = [...settingsRef.current.audio];
          // Read connected audio once when creating a timeline; saved decisions win on reopen.
          for (const input of initialRef.current.inputs.filter(input => input.nodeType === "audio" && input.target).slice(0, Math.max(0, 30 - audio.length))) {
            try {
              const track = await readAudioInput(input, audio.reduce((end, item) => Math.max(end, item.offset + item.end - item.start), 0));
              if (disposed) return;
              audio.push(track);
            } catch (failure) { if (!disposed) setError(failure); }
          }
          if (disposed) return;
          const options = { ...settingsRef.current, audio };
          setClips(next);
          setSettings(options);
          if (!autoStart) onSaveRef.current(next, options);
        }
      } catch (failure) { if (!disposed) setError(failure); }
      finally { if (!disposed) setLoading(false); }
    };
    void read(); return () => { disposed = true; };
  }, []);

  function valid(next: readonly ClipEdit[], options: ClipTimelineSettings) {
    return next.every(clip => Number.isFinite(clip.start) && Number.isFinite(clip.end) && clip.start >= 0 && clip.end - clip.start >= 0.04
      && (!clip.transition || Number.isFinite(clip.transition.seconds) && clip.transition.seconds >= 0.04 && clip.transition.seconds <= 2))
      && options.audio.every(track => Number.isFinite(track.start) && Number.isFinite(track.end) && track.start >= 0 && track.end - track.start >= 0.04
        && (track.speed === undefined || track.speed >= 0.5 && track.speed <= 2)
        && [track.fadeIn ?? 0, track.fadeOut ?? 0].every(fade => Number.isFinite(fade) && fade >= 0 && fade <= 300)
        && track.offset >= 0 && track.offset < 300 && track.end <= (audioDurations.current.get(track.sourceIdentity) ?? Infinity) + 0.01)
       && options.overlays.every(item => Number.isFinite(item.start) && Number.isFinite(item.end) && item.start >= 0 && item.end - item.start >= 0.04 && item.end <= 300.1 && !clipTypographyIssue(item))
       && (options.visuals ?? []).every(track => Number.isFinite(track.start) && Number.isFinite(track.end) &&
         track.start >= 0 && track.end - track.start >= 0.04 - 1e-6 && track.offset >= 0 && track.offset < 300 && track.scale >= .15 && track.scale <= .75);
  }
  function chooseClip(index: number) {
    setSelected(index); setSelectedOverlay(null); setSelectedAudio(null); setOutputPreview(null); setSeek(current => ({ index, nonce: current.nonce + 1 }));
  }
  function change(next: readonly ClipEdit[], index = selected, options = settings) {
    if (blocked) return;
    if (roughCut && typeof roughCut !== "string") setRoughCut(null);
    undoRef.current = [...undoRef.current.slice(-59), { clips, settings }]; redoRef.current = [];
    setClips(next); setSettings(options); setSelected(Math.max(-1, Math.min(index, next.length - 1))); setOutputPreview(null);
    if (valid(next, options)) onSave(next, options);
  }
  function patch(value: Partial<ClipEdit>) { change(clips.map((clip, index) => index === selected ? { ...clip, ...value } : clip)); }
  function changeSettings(value: Partial<ClipTimelineSettings>) { change(clips, selected, { ...settings, ...value }); }
  function patchOverlay(value: Partial<ClipOverlay>) {
    changeSettings({ overlays: settings.overlays.map(item => {
      if (item.id !== selectedOverlay) return item;
      const next = { ...item, ...value };
      if (next.highlight && value.text != null && value.text !== item.text) next.highlight = { ...next.highlight, words: estimateClipWords(next.text, Math.max(0.04, next.end - next.start)) };
      else if (next.highlight && (value.start != null || value.end != null) && Number.isFinite(next.end - next.start) && next.end > next.start) {
        const factor = (next.end - next.start) / (item.end - item.start);
        next.highlight = { ...next.highlight, words: next.highlight.words.map(word => ({ ...word, start: word.start * factor, end: word.end * factor })) };
      }
      return next;
    }) });
  }
  function history(direction: "undo" | "redo") {
    if (blocked) return;
    const source = direction === "undo" ? undoRef : redoRef;
    const target = direction === "undo" ? redoRef : undoRef;
    const snapshot = source.current.pop(); if (!snapshot) return;
    if (roughCut && typeof roughCut !== "string") setRoughCut(null);
    target.current.push({ clips, settings }); setClips(snapshot.clips); setSettings(snapshot.settings); setOutputPreview(null);
    setSelectedOverlay(null); setSelectedAudio(null); setSelected(Math.min(selected, snapshot.clips.length - 1)); setSeek(current => ({ index: Math.min(selected, snapshot.clips.length - 1), nonce: current.nonce + 1 }));
    if (valid(snapshot.clips, snapshot.settings)) onSave(snapshot.clips, snapshot.settings);
  }
  function addOverlay(kind: ClipOverlay["kind"]) {
    const start = Math.min(timelineTime, Math.max(0, total - 0.04));
    const item: ClipOverlay = { id: crypto.randomUUID(), kind, text: kind === "text" ? "输入文本" : "输入字幕", start, end: Math.min(total, start + 3), x: 50, y: 88, size: kind === "text" ? 56 / 7.2 : 4.5, color: "#ffffff", background: false, bold: kind === "text", ...(kind === "text" ? { weight: 600 } : {}) };
    changeSettings({ overlays: [...settings.overlays, item] }); setSelectedAudio(null); setSelectedOverlay(item.id);
  }
  useEffect(() => {
    if (!startWithSubtitle || initialSubtitleAdded.current || blocked || total <= 0 || !clips.length || settings.overlays.length >= 200) return;
    initialSubtitleAdded.current = true;
    addOverlay("subtitle");
  }, [addOverlay, blocked, clips.length, settings.overlays.length, startWithSubtitle, total]);

  useEffect(() => {
    if (!autoRecognizeSubtitles || initialSubtitleRecognized.current || blocked || total <= 0 || !clips.length || settings.overlays.length >= 200) return;
    initialSubtitleRecognized.current = true;
    void recognizeSubtitles();
  }, [autoRecognizeSubtitles, blocked, clips.length, settings.overlays.length, total]);

  async function recognizeSubtitles() {
    if (blocked || recognitionRun.current || !clips.length) return;
    const count = clips.length;
    if (!subtitleRecognizer) {
      setRecognition({ done: 0, total: count, message: "请在供应商设置中启用支持音频理解的 Gemini 模型。" });
      return;
    }
    const request = new AbortController();
    recognitionRun.current = request;
    const signal = AbortSignal.any([request.signal, AbortSignal.timeout(15 * 60_000)]);
    setRecognition({ done: 0, total: count });
    try {
      const cues = await recognizeClipSubtitles(subtitleRecognizer, clips, signal, done => {
        if (!signal.aborted) setRecognition({ done, total: count });
      });
      signal.throwIfAborted();
      if (latestClips.current !== clips) throw new Error("视频片段已变更，请重试以重新对齐字幕。");
      if (!cues.length) { setRecognition({ done: count, total: count, message: "未识别到语音" }); return; }
      const current = settingsRef.current;
      if (current.overlays.length + cues.length > 200) throw new Error("字幕轨容量不足，请删减部分字幕后重试。");
      const next = { ...current, overlays: [...current.overlays, ...cues] };
      if (!valid(clips, next)) throw new Error("请先完成当前片段或轨道的无效编辑，再重试识别。");
      undoRef.current = [...undoRef.current.slice(-59), { clips, settings: current }];
      redoRef.current = [];
      settingsRef.current = next;
      setSettings(next);
      onSaveRef.current(clips, next);
      setRecognition(undefined);
    } catch (failure) {
      if (!request.signal.aborted) setRecognition({ done: 0, total: count,
        message: signal.aborted ? "字幕识别超时，请重试。" : backendErrorMessage(failure) });
    } finally {
      if (recognitionRun.current === request) recognitionRun.current = null;
    }
  }
  function removeRecognition() {
    recognitionRun.current?.abort();
    recognitionRun.current = null;
    setRecognition(undefined);
  }
  function renderOverlayLane({ kind, items }: (typeof overlayLanes)[number]) {
    return <Fragment key={items[0]!.id}>
      <div className="clip-timeline__gutter">{kind === "text" ? "文字" : "字幕"}</div>
      <div className="clip-timeline__text-lane" aria-label={kind === "text" ? "独立文字轨" : "独立字幕轨"}>
        {items.map(item => <button key={item.id} type="button" style={{ left: trackPercent(item.start), width: trackPercent(item.end - item.start) }}
          aria-pressed={selectedOverlay === item.id} onClick={() => { setSelected(-1); setSelectedAudio(null); setSelectedOverlay(item.id); seekTimeline(item.start); }}>
          {item.text || "空白内容"}
        </button>)}
      </div>
    </Fragment>;
  }
  async function analyzeRoughCut() {
    if (sendingRef.current || blocked || roughCutIssue || !clips.length) return;
    sendingRef.current = true;
    setSending(true); setRoughCut("analyzing"); setError(null);
    try {
      const next = await clipRenderClient.detectPauses(clips.map(clip => ({
        ...clip, sourceIdentity: clip.sourceIdentity ?? identitiesRef.current.get(JSON.stringify(clip.target)) ?? null,
      })));
      setRoughCut(next);
    } catch (failure) {
      setError(failure); setRoughCut("open");
    } finally {
      sendingRef.current = false; setSending(false);
    }
  }
  function detachCaptions() {
    const additions: ClipOverlay[] = layout.filter(item => item.clip.caption.trim()).map(item => ({ id: crypto.randomUUID(), kind: "subtitle", text: item.clip.caption, start: item.start, end: item.end, x: 50, y: 88, size: 4.5, color: "#ffffff", background: false, bold: false }));
    change(clips.map(clip => ({ ...clip, caption: "" })), selected, { ...settings, overlays: [...settings.overlays, ...additions] });
  }
  function moveClip(from: number, to: number) {
    if (from === to || from < 0 || to < 0 || from >= clips.length || to >= clips.length) return;
    const next = [...clips]; const [moved] = next.splice(from, 1); if (!moved) return; next.splice(to, 0, moved); change(next, to); chooseClip(to);
  }
  function dragStart(event: ReactPointerEvent<HTMLLIElement>, index: number) {
    if (blocked || event.button !== 0) return;
    draggedRef.current = { index, x: event.clientX, y: event.clientY }; suppressDragClickRef.current = false;
  }
  function dragMove(event: ReactPointerEvent<HTMLLIElement>) {
    const gesture = draggedRef.current;
    if (!gesture || Math.hypot(event.clientX - gesture.x, event.clientY - gesture.y) < 4) return;
    event.currentTarget.setPointerCapture(event.pointerId); setDragging(gesture.index); event.preventDefault();
  }
  function dragEnd(event: ReactPointerEvent<HTMLLIElement>) {
    const gesture = draggedRef.current; draggedRef.current = null; setDragging(null);
    if (event.currentTarget.hasPointerCapture(event.pointerId)) event.currentTarget.releasePointerCapture(event.pointerId);
    if (!gesture || Math.hypot(event.clientX - gesture.x, event.clientY - gesture.y) < 4) return;
    suppressDragClickRef.current = true; event.preventDefault(); event.stopPropagation();
    const hit = document.elementFromPoint(event.clientX, event.clientY)?.closest<HTMLElement>("[data-clip-order]");
    const index = hit?.dataset["clipOrder"];
    if (index != null && hit?.closest("dialog") === dialogRef.current) moveClip(gesture.index, Number(index));
  }
  async function readAudioInput(input: VideoClipInput, offset: number): Promise<ClipAudio> {
    if (!input.target || offset >= 300) throw new Error("音频轨超出最大剪辑时长。");
    const probe = await clipRenderClient.probeAudio(input.target);
    audioDurations.current.set(probe.sourceIdentity, probe.durationSeconds);
    return { id: crypto.randomUUID(), target: input.target, name: input.name, sourceIdentity: probe.sourceIdentity,
      offset, start: 0, end: probe.durationSeconds, volume: 1, fade: false };
  }
  async function addConnectedAudio(input: VideoClipInput) {
    if (blocked || settings.audio.length >= 30) return;
    // Block until the source identity and duration have both been measured.
    if (sendingRef.current) return;
    sendingRef.current = true; setSending(true);
    try {
      const item = await readAudioInput(input, Math.min(timelineTime, 299.96));
      const next = { ...settings, audio: [...settings.audio, item] };
      undoRef.current = [...undoRef.current.slice(-59), { clips, settings }]; redoRef.current = [];
      setSettings(next); setSelectedOverlay(null); setSelectedAudio(item.id); setOutputPreview(null);
      onSave(clips, next);
    } catch (failure) { setError(failure); }
    finally { sendingRef.current = false; setSending(false); }
  }
  async function placeGeneratedAudio(asset: GeneratedAudioAsset, offset: number, automatic: boolean) {
    if (placingAudio.current || sendingRef.current) return;
    const match = (track: ClipAudio) => track.target.kind === "local_file" && track.target.path === asset.path;
    const existing = settingsRef.current.audio.find(match);
    if (existing) {
      if (!automatic) { setSelected(-1); setSelectedOverlay(null); setSelectedAudio(existing.id); seekTimeline(existing.offset); }
      else timelineAddon?.onPlaced(asset.path);
      return;
    }
    placingAudio.current = true;
    setAudioPlacementBusy(true);
    try {
      const item = await readAudioInput({ key: asset.path, edgeId: asset.path, name: asset.name, nodeType: "audio", previewUrl: null,
        target: { kind: "local_file", path: asset.path, mediaType: "audio" } }, Math.min(Math.max(0, offset), 299.96));
      if (!mounted.current) return;
      const current = settingsRef.current;
      if (current.audio.length >= 30) throw new Error("音频轨已满，请移除片段后从资产库添加此音频。");
      const next = { ...current, audio: [...current.audio, { ...item, role: "background_music" as const }] };
      const latest = latestClips.current;
      if (!valid(latest, next)) throw new Error("请完成当前轨道的时间编辑，再从资产库添加此音频。");
      undoRef.current = [...undoRef.current.slice(-59), { clips: latest, settings: current }];
      redoRef.current = [];
      settingsRef.current = next; setSettings(next); setOutputPreview(null);
      if (!automatic) { setSelected(-1); setSelectedOverlay(null); setSelectedAudio(item.id); }
      onSaveRef.current(latest, next);
    } catch (failure) { if (mounted.current) setError(failure); }
    finally {
      placingAudio.current = false;
      if (mounted.current) { setAudioPlacementBusy(false); if (automatic) timelineAddon?.onPlaced(asset.path); }
    }
  }
  const autoAsset = timelineAddon?.assets.find(asset => asset.autoAt !== undefined);
  const placeRef = useRef(placeGeneratedAudio);
  useEffect(() => { placeRef.current = placeGeneratedAudio; });
  useEffect(() => {
    if (blocked || audioPlacementBusy || !autoAsset || autoAsset.autoAt === undefined) return;
    void placeRef.current(autoAsset, autoAsset.autoAt, true);
  }, [autoAsset, blocked, audioPlacementBusy]);
  const preparingAudio = (pendingAudio != null && !pendingAudio.error) || Boolean(autoAsset);
  async function render(intelligent: boolean, draft?: NonNullable<typeof exportDraft>) {
    if (sendingRef.current || blocked || preparingAudio || !clips.length) return;
    const typographyIssue = settings.overlays.map(clipTypographyIssue).find(Boolean);
    if (typographyIssue) { setError(new Error(typographyIssue)); return; }
    if (!valid(clips, settings) || clips.some(clip => clip.end > (durations.get(JSON.stringify(clip.target)) ?? Infinity) + 0.01)) { setError(new Error("裁切或文字轨时间无效，请检查开始和结束时间。")); return; }
    const exportFps = 30;
    const minBlackWhiteSec = 3 / exportFps;
    if (
      clips.some(
        (clip, idx) =>
          idx < clips.length - 1 &&
          clip.transition &&
          (clip.transition.kind === "black" || clip.transition.kind === "white") &&
          clip.transition.seconds < minBlackWhiteSec - 1e-4,
      )
    ) {
      setError(new Error("穿黑 / 穿白转场在导出帧率下至少需要三帧，请提高导出帧率或延长转场时长"));
      return;
    }
    if (!intelligent && total > 300.1) { setError(new Error("手动剪辑总时长不能超过300秒，请裁短素材。")); return; }
    sendingRef.current = true; setSending(true); setError(null);
    try {
      const options = { ...settings, format: draft?.format ?? settings.format, localOnly: draft?.local ?? false };
      const id = await onRender(clips.map(clip => ({ ...clip, sourceIdentity: clip.sourceIdentity ?? identitiesRef.current.get(JSON.stringify(clip.target)) ?? null })), intelligent, options, settings.instructions,
        !intelligent ? { ...params, resolution: draft?.resolution ?? params.resolution, durationSeconds: 0 } : undefined);
      if (id) {
        setChosenJob(id);
        if (draft?.local) setLocalExport(id);
        else if (draft && onCanvasExport) setCanvasExport(id);
      }
      if (draft) setExportDraft(null);
    }
    catch (failure) { setError(failure); }
    finally { sendingRef.current = false; setSending(false); }
  }
  const renderRef = useRef(render);
  useEffect(() => { renderRef.current = render; });
  useEffect(() => {
    if (!autoStart || loading || !clips.length || error || autoStartedRef.current) return;
    autoStartedRef.current = true; void renderRef.current(true);
  }, [autoStart, loading, clips.length, error]);
  async function exportFile(path: string, fileName: string) {
    nativePickerRef.current = true;
    try { await exportArtifactToDesktop(path, fileName); } catch (failure) { setError(failure); }
    finally { nativePickerRef.current = false; }
  }
  useEffect(() => {
    const current = jobs.find(item => item.id === localExport);
    if (!current || clipJobActive(current)) return;
    setLocalExport(null);
    if (current.status === "completed" && current.outputPath) void exportFile(current.outputPath, `${current.name}.${current.settings.format}`);
  }, [jobs, localExport]);
  useEffect(() => {
    const current = jobs.find(item => item.id === canvasExport);
    if (!current || clipJobActive(current)) return;
    setCanvasExport(null);
    if (current.status === "completed" && current.outputPath && onCanvasExport) {
      void onCanvasExport(current.outputPath).catch((failure: unknown) => setError(failure));
    }
  }, [jobs, canvasExport, onCanvasExport]);
  async function loadProject(path?: string) {
    if (running || sendingRef.current) return;
    sendingRef.current = true; setSending(true); setError(null);
    try {
      nativePickerRef.current = !path;
      const project = path ? await readClipProject(path) : await importClipProject();
      nativePickerRef.current = false;
      if (!project) return;
      const values = new Map(durations);
      for (const clip of project.clips) {
        const token = JSON.stringify(clip.target);
        const probe = await videoPreparationClient.probe(clip.target as MediaReferenceTarget);
        if (clip.sourceIdentity && probe.sourceIdentity !== clip.sourceIdentity) throw new Error(`“${clip.name}”的原文件内容已变化，请重新连接素材。`);
        values.set(token, probe.durationSeconds); identitiesRef.current.set(token, probe.sourceIdentity);
      }
      for (const track of project.settings.audio) {
        const probe = await clipRenderClient.probeAudio(track.target);
        if (probe.sourceIdentity !== track.sourceIdentity || track.end > probe.durationSeconds + .01) throw new Error(`“${track.name}”的音频已变化，无法载入此工程。`);
        audioDurations.current.set(probe.sourceIdentity, probe.durationSeconds);
      }
      undoRef.current.push({ clips, settings }); redoRef.current = [];
      setDurations(values); setClips(project.clips); setSettings(project.settings); setSelected(-1); setSelectedOverlay(null); setSelectedAudio(null); setOutputPreview(null);
      setSeek(current => ({ index: 0, nonce: current.nonce + 1 })); onSave(project.clips, project.settings); onImportParams(project.params);
      dialogRef.current?.querySelector(".clip-timeline__body")?.scrollTo({ top: 0, behavior: "smooth" });
    } catch (failure) { setError(failure); }
    finally { nativePickerRef.current = false; sendingRef.current = false; setSending(false); }
  }
  async function addConnectedVideo(input: VideoClipInput) {
    if (blocked || sendingRef.current || !input.target || clips.length >= 60) return;
    sendingRef.current = true; setSending(true); setError(null);
    try {
      const probe = await videoPreparationClient.probe(input.target as MediaReferenceTarget);
      const token = JSON.stringify(input.target);
      identitiesRef.current.set(token, probe.sourceIdentity);
      setDurations(current => new Map(current).set(token, probe.durationSeconds));
      const next = [...clips, { target: input.target, name: input.name, sourceIdentity: probe.sourceIdentity, start: 0, end: probe.durationSeconds, volume: 1, fade: false, caption: "" }];
      undoRef.current = [...undoRef.current.slice(-59), { clips, settings }]; redoRef.current = [];
      setClips(next); setSelected(next.length - 1); setSelectedOverlay(null); setOutputPreview(null);
      setSeek(current => ({ index: next.length - 1, nonce: current.nonce + 1 })); onSave(next, settings);
    } catch (failure) { setError(failure); }
    finally { sendingRef.current = false; setSending(false); }
  }
  const setExternalPosition = useRef(timelineAddon?.onPosition);
  useEffect(() => { setExternalPosition.current = timelineAddon?.onPosition; }, [timelineAddon]);
  const onPosition = useCallback((_index: number, _sourceSeconds: number, timelineSeconds: number) => {
    setTimelineTime(timelineSeconds); setExternalPosition.current?.(timelineSeconds);
  }, []);
  function seekTimeline(time: number) {
    let next = Math.max(0, Math.min(total, time));
    if (snap) next = [0, total, ...layout.map(item => item.start)].find(boundary => Math.abs(boundary - next) < 6 / zoom) ?? next;
    setOutputPreview(null);
    setSeek(current => ({ index: selected, time: next, nonce: current.nonce + 1 }));
  }
  function editAtPlayhead(action: "split" | "left" | "right") {
    if (!selectedClip || !canTrim) return;
    if (action === "split") {
      if (clips.length >= 60) { setError(new Error("视频轨最多保留 60 段。")); return; }
      const next = [...clips];
      next.splice(selected, 1, { ...selectedClip, end: playhead, transition: null }, { ...selectedClip, start: playhead });
      change(next, selected + 1);
    } else patch(action === "left" ? { start: playhead } : { end: playhead });
  }
  const canTrim = !blocked && !overlay && !audio && selectedClip != null && playhead > selectedClip.start + 0.04 && playhead < selectedClip.end - 0.04;
  const updateAudio = (value: Partial<ClipAudio>) => changeSettings({ audio: settings.audio.map(item => item.id === selectedAudio ? { ...item, ...value } : item) });
  function removeAudio() {
    if (!audio) return;
    changeSettings({ audio: settings.audio.filter(item => item.id !== audio.id) });
    setSelectedAudio(null);
  }
  function audioControls(track: ClipAudio) {
    const defaultFade = track.fade ? Math.min(0.3, clipAudioDuration(track) / 2) : 0;
    return <fieldset disabled={blocked}><legend>{selectedAsset?.name ?? track.name}</legend>
      {selectedAsset ? <><label>倍速<input aria-label="倍速" type="number" min={0.5} max={2} step={0.05} value={track.speed ?? 1}
        onChange={event => { const speed = event.currentTarget.valueAsNumber; if (speed >= 0.5 && speed <= 2) updateAudio({ speed }); }} /></label>
        <label className="clip-timeline__check"><input type="checkbox" role="switch" checked={track.muted ?? false} onChange={event => updateAudio({ muted: event.currentTarget.checked })} />静音</label></>
        : track.role !== "narration" ? <label>音频类型<CanvasSelect ariaLabel="音频类型" disabled={blocked} value={track.role ?? "background_music"} options={CLIP_AUDIO_LANES.slice(0, 2).map(({ role, title }) => ({ value: role, label: title }))} onChange={value => updateAudio({ role: value === "sound_effect" ? "sound_effect" : "background_music" })} /></label> : null}
      <label>时间轴位置（秒）<input aria-label="音频位置" type="number" min={0} max={299.96} step={0.01} value={Number.isFinite(track.offset) ? track.offset : ""} onChange={event => updateAudio({ offset: event.target.valueAsNumber })} /></label>
      <div className="clip-timeline__field-pair"><label>开始（秒）<input aria-label="音频裁切开始" type="number" min={0} step={0.01} value={Number.isFinite(track.start) ? track.start : ""} onChange={event => updateAudio({ start: event.target.valueAsNumber })} /></label>
        <label>结束（秒）<input aria-label="音频裁切结束" type="number" min={0} step={0.01} value={Number.isFinite(track.end) ? track.end : ""} onChange={event => updateAudio({ end: event.target.valueAsNumber })} /></label></div>
      <label>音量 {Math.round(track.volume * 100)}%<input aria-label="音频轨音量" type="range" min={0} max={1} step={0.01} value={track.volume} onChange={event => updateAudio({ volume: event.target.valueAsNumber })} /></label>
      {selectedAsset ? <div className="clip-timeline__field-pair">{(["fadeIn", "fadeOut"] as const).map((key, index) => <label key={key}>{index === 0 ? "淡入" : "淡出"}
        <input aria-label={index === 0 ? "淡入" : "淡出"} type="number" min={0} max={Math.min(300, clipAudioDuration(track))} step={0.01} value={track[key] ?? defaultFade}
          onChange={event => { const value = event.currentTarget.valueAsNumber; if (Number.isFinite(value) && value >= 0 && value <= 300) updateAudio({ [key]: value }); }} /></label>)}</div>
        : <label className="clip-timeline__check"><input type="checkbox" checked={track.fade} onChange={event => updateAudio({ fade: event.target.checked })} />音频首尾淡入淡出</label>}
      <button type="button" onClick={removeAudio}>移除这段音频</button>
    </fieldset>;
  }
  const showInspector = Boolean(overlay || audio || selectedClip);
  const showAdjustments = timelineAddon ? adjustments : showInspector;
  const preview = outputPreview
    ? <section className="clip-timeline__render-preview" aria-label="成片预览"><strong>{outputPreview.name}</strong><video src={toMediaSrc(outputPreview.path)} controls preload="metadata" onError={() => setError(new Error("成片无法播放，请检查本地文件。"))} /><button type="button" onClick={() => setOutputPreview(null)}>返回轨道预览</button></section>
    : clips.length ? <ClipTimelinePlayer clips={clips} settings={settings} params={params} seek={seek} transport={transport} showVideo={videoVisible} showAudio={audioVisible} onPosition={onPosition} onError={setError} />
    : <section className="clip-timeline__preview" role="status">{loading ? "正在读取原视频…" : job?.status === "completed" ? "成片已完成，可在下方预览或载入任一产物编辑" : running ? "Agent 正在处理，成片会自动保存到画布" : "连接素材，或在下方发起 Agent 创作"}</section>;
  const tickStep = zoom < 45 ? 5 : zoom < (timelineAddon ? 110 : 80) ? 2 : 1;
  function outputActions(path: string, subtitlePath: string, projectPath: string, outputName: string) {
    const extension = path.toLowerCase().endsWith(".webm") ? "webm" : "mp4";
    return <div className="clip-timeline__actions">
      <button type="button" onClick={() => { setOutputPreview({ path, name: outputName }); dialogRef.current?.querySelector(".clip-timeline__body")?.scrollTo({ top: 0, behavior: "smooth" }); }}>预览成片</button>
      <button type="button" disabled={blocked} onClick={() => { void loadProject(projectPath); }}>载入此产物编辑</button>
      <button type="button" onClick={() => { void exportFile(path, `${outputName}.${extension}`); }}>导出 {extension.toUpperCase()}</button>
      <button type="button" onClick={() => { void exportFile(subtitlePath, `${outputName}.srt`); }}>导出字幕</button>
      <button type="button" onClick={() => { void exportFile(projectPath, `${outputName}.timeline.json`); }}>导出工程</button>
      <button type="button" onClick={() => { void revealDesktopItem(path).catch((failure: unknown) => setError(failure)); }}>打开文件位置</button>
    </div>;
  }
  const resize = (height: number) => {
    if (dock) { dock.onResize(Math.max(160, Math.min(window.innerHeight - 160, height))); return; }
    setTrackHeight(Math.max(CLIP_TIMELINE_MIN_HEIGHT, Math.min(Math.min(CLIP_TIMELINE_MAX_HEIGHT, window.innerHeight - 160), Math.round(height))));
  };
  const exportTimelineHandoff = async (format: "edl" | "json") => {
    setExportMenu(false);
    const payload = buildTimelineHandoffPayload(name, params, clips, settings);
    dispatchTimelineHandoffEvent(payload);
    const ext = format === "edl" ? "edl" : "handoff.json";
    const text = format === "edl" ? payload.edl : JSON.stringify(payload, null, 2);
    const safeName = `${(name || "timeline").replace(/[<>:"/\\|?*]/g, "_")}.${ext}`;
    try {
      if (isDesktopRuntime()) {
        const [{ save }, { writeTextFile }] = await Promise.all([
          import("@tauri-apps/plugin-dialog"),
          import("@tauri-apps/plugin-fs"),
        ]);
        const target = await save({
          defaultPath: safeName,
          filters: [{ name: format === "edl" ? "EDL 时间线" : "时间线交接包", extensions: [format === "edl" ? "edl" : "json"] }],
        });
        if (!target) return;
        await writeTextFile(target, text);
      } else {
        const blob = new Blob([text], { type: format === "edl" ? "text/plain;charset=utf-8" : "application/json;charset=utf-8" });
        const url = URL.createObjectURL(blob);
        const a = document.createElement("a");
        a.href = url;
        a.download = safeName;
        a.click();
        window.setTimeout(() => URL.revokeObjectURL(url), 5000);
      }
    } catch (failure) {
      setError(failure);
    }
  };

  const separateSelectedClipAudio = async (mode: "vocals" | "background") => {
    if (!selectedClip || separatingStem || !isDesktopRuntime()) return;
    if (selectedClip.target.kind === "url") {
      setError(new Error("外链视频暂不支持轨内直接人声分离，请先将素材缓存或导入本地。"));
      return;
    }
    setError(null);
    setSeparatingStem(mode);
    try {
      const jobId = `clip-sep-${crypto.randomUUID()}`;
      const canvasId = `clip-editor-${sessionKey}`;
      let status = await avSeparationClient.start({
        jobId,
        canvasId,
        sourceNodeKey: selectedClip.target.canvasNodeKey ?? `clip-${selected}`,
        source: selectedClip.target as MediaReferenceTarget,
        name: selectedClip.name,
        mode,
      });
      const startedAt = Date.now();
      while (avSeparationActive(status) && Date.now() - startedAt < 180_000) {
        await new Promise((resolve) => window.setTimeout(resolve, 1200));
        const jobsList = await avSeparationClient.list(canvasId);
        const found = jobsList.find((item) => item.jobId === jobId);
        if (found) status = found;
      }
      if (status.status !== "completed") {
        throw new Error(status.message || "音轨分离未完成，请稍后重试。");
      }
      const audioOut = status.outputs.find((o) => o.kind === "audio");
      if (!audioOut) throw new Error("未返回可插入时间线的分离音频文件。");
      const target = { kind: "local_file" as const, path: audioOut.path, mediaType: "audio" as const };
      const probe = await clipRenderClient.probeAudio(target);
      const offset = layout[selected]?.start ?? timelineTime;
      const trackDuration = Math.min(probe.durationSeconds, Math.max(0.2, selectedClip.end - selectedClip.start));
      const newTrack: ClipAudio = {
        id: crypto.randomUUID(),
        target,
        sourceIdentity: probe.sourceIdentity,
        name: `${selectedClip.name} · ${mode === "vocals" ? "人声" : "伴奏"}`,
        offset,
        start: 0,
        end: trackDuration,
        volume: 1,
        fade: false,
        role: mode === "vocals" ? "narration" : "background_music",
      };
      changeSettings({ audio: [...settings.audio, newTrack] });
      setSelectedAudio(newTrack.id);
      await avSeparationClient.acknowledge(jobId, canvasId).catch(() => undefined);
    } catch (failure) {
      setError(failure);
    } finally {
      setSeparatingStem(null);
    }
  };

  return createPortal(<dialog ref={dialogRef} className={docked ? "clip-timeline clip-timeline--docked" : "clip-timeline"}
    style={dock ? { "--clip-dock-height": `${dock.height}px` } as React.CSSProperties : undefined}
    data-clip-canvas-fullscreen={!docked && !timelineAddon ? "" : undefined}
    data-episode-timeline={!!timelineAddon || undefined} aria-labelledby={titleId} onCancel={event => event.preventDefault()}
    onKeyDown={event => {
      if (event.defaultPrevented || event.nativeEvent.isComposing || event.keyCode === 229) return;
      if (event.key === "Escape") {
        event.preventDefault(); event.stopPropagation();
        if (exportDraft) setExportDraft(null);
        else if (exportMenu) setExportMenu(false);
       else if (speechOpen) setSpeechOpen(false);
        else if (transitionMenu) setTransitionMenu(false);
        else if (toolsOpen) setToolsOpen(false);
        else if (roughCut && roughCut !== "analyzing") setRoughCut(null);
        else if (roughCut === "analyzing") return;
        else if (showInspector) { setSelected(-1); setSelectedOverlay(null); setSelectedAudio(null); }
        else onClose();
        return;
      }
      const editable = event.target instanceof HTMLElement && Boolean(event.target.closest("input,textarea,[contenteditable='true']"));
      if (!editable && (event.ctrlKey || event.metaKey) && ["z", "y"].includes(event.key.toLowerCase())) {
        event.preventDefault(); event.stopPropagation(); history(event.key.toLowerCase() === "y" || event.shiftKey ? "redo" : "undo");
      }
    }}>
    <header className="clip-timeline__header">
      {!docked && !timelineAddon ? <button type="button" className="clip-timeline__back" aria-label="关闭视频编辑器并返回画布" title="返回画布" onClick={onClose}><ArrowLeft size={18} /></button> : null}
      <h2 id={titleId} title={name}>{docked ? "剪辑时间轴" : timelineAddon ? "多轨道编辑器" : "视频编辑器"}</h2>
      {dock ? <>
        {inputs.some(input => (input.nodeType === "audio" || input.nodeType === "video") && input.target) ?
          <CanvasSelect ariaLabel="添加到时间轴" value="" triggerValue={{ label: "添加到时间轴" }}
            disabled={blocked}
            options={inputs.filter(input => (input.nodeType === "audio" || input.nodeType === "video") && input.target)
              .map(input => ({ value: input.key, label: input.name }))}
            onChange={key => {
              const input = inputs.find(item => item.key === key);
              if (input) void (input.nodeType === "audio" ? addConnectedAudio(input) : addConnectedVideo(input));
            }} /> : null}
        <button type="button" onClick={dock.onExpand}>更多剪辑功能</button>
        <button type="button" onClick={onClose} aria-label="关闭时间轴"><X size={18} /></button>
      </> : <>
      {timelineAddon && clips.length && !loading ? <span className="drama-score-saved">已保存</span> : null}
      {job && (clipJobActive(job) || job.status === "completed") ? <button type="button" className="clip-timeline__job-status" aria-expanded={toolsOpen} onClick={() => setToolsOpen(value => !value)}>
        {CLIP_JOB_LABEL[job.status]}{clipJobActive(job) ? ` · ${Math.round(job.progress)}%` : ""}
      </button> : null}
      <button type="button" aria-label="素材粗剪" aria-expanded={Boolean(roughCut)} title="素材粗剪" disabled={blocked || !clips.length} onClick={() => { setExportMenu(false); setExportDraft(null); setSpeechOpen(false); setRoughCut(value => value ? null : "open"); }}><AudioLines size={16} /></button>
      <button type="button" aria-expanded={speechOpen} disabled={blocked || !clips.length || roughCut === "analyzing"}
        onClick={() => { setRoughCut(null); setExportMenu(false); setExportDraft(null); setSpeechOpen(value => !value); }}>口播智能剪辑</button>
      <button type="button" aria-label="剪辑工具和任务历史" aria-expanded={toolsOpen} title="剪辑工具和任务历史" onClick={() => { if (roughCut !== "analyzing") setRoughCut(null); setToolsOpen(value => !value); }}><Settings2 size={16} /></button>
      {timelineAddon ? <div className="drama-score-ratio"><CanvasSelect ariaLabel={`画幅比例：${params.aspectRatio}`} value={params.aspectRatio}
        options={["9:16", "16:9", "21:9", "3:4", "4:3", "1:1"].map((value, index) => ({ value, label: value + (["（竖屏）", "（横屏）", "（电影）"][index] ?? "") }))}
        onChange={value => onImportParams({ ...params, aspectRatio: value })} /></div> : null}
      {timelineAddon ? <button type="button" onClick={onClose} aria-label="收起" title="收起">收起</button> : null}
      <button type="button" className="clip-timeline__export-button" aria-expanded={exportMenu || Boolean(exportDraft)} disabled={blocked || preparingAudio || !clips.length} onClick={() => { setRoughCut(null); setSpeechOpen(false); setExportDraft(null); setExportMenu(value => !value); }}>导出 <ChevronDown size={12} /></button>
      </>}
    </header>
    {speechOpen && <ClipSpeechPanel clips={clips} inputs={inputs} visuals={visuals} selectedVisualId={selectedVisual}
      recognizer={subtitleRecognizer} cutIssue={roughCutIssue} time={timelineTime} total={total} blocked={blocked}
      onClose={() => setSpeechOpen(false)} onSelect={setSelectedVisual} onSeek={seekTimeline}
      onApply={(next, tracks) => change(next, next === clips ? selected : -1, { ...settings, visuals: tracks })} />}
    {roughCut ? <section className="clip-timeline__export-menu clip-timeline__export-dialog" aria-label="素材粗剪">
      <strong>素材粗剪 · 去停顿</strong>
      <p>{roughCutIssue ?? "分析所有视频的原声音轨，找出较长的静音区间。应用后仍可撤销。"}</p>
      {typeof roughCut !== "string" ? (() => {
        const removed = total - (clipTimelineLayout(roughCut).at(-1)?.end ?? 0);
        return <>
          <p role="status">{removed > 0.01 ? `建议缩短 ${removed.toFixed(2)} 秒，保留 ${roughCut.length} 段视频。` : "没有找到可移除的停顿。"}</p>
          <div className="clip-timeline__actions"><button type="button" onClick={() => setRoughCut(null)}>关闭</button><button type="button" className="clip-timeline__export-button" disabled={blocked || removed <= 0.01} onClick={() => { change(roughCut, -1); seekTimeline(0); setRoughCut(null); }}>应用粗剪</button></div>
        </>;
      })() : <div className="clip-timeline__actions">
        <button type="button" disabled={roughCut === "analyzing"} onClick={() => setRoughCut(null)}>关闭</button>
        <button type="button" className="clip-timeline__export-button" disabled={blocked || Boolean(roughCutIssue)} onClick={() => { void analyzeRoughCut(); }}>{roughCut === "analyzing" ? "正在分析原声…" : "分析停顿"}</button>
      </div>}
    </section> : null}
    {resumableSession ? (
      <div className="clip-timeline__resume-banner" role="status">
        <span>检测到上次未保存的剪辑进度（{resumableSession.clips.length} 段素材 · {new Date(resumableSession.updatedAt).toLocaleTimeString()}）</span>
        <div>
          <button type="button" onClick={() => {
            change(resumableSession.clips, 0, resumableSession.settings);
            onImportParams(resumableSession.params);
            setResumableSession(null);
          }}>恢复进度</button>
          <button type="button" onClick={() => {
            clearResumableClipSession(sessionKey);
            setResumableSession(null);
          }}>丢弃</button>
        </div>
      </div>
    ) : null}
    {exportMenu ? <div className="clip-timeline__export-menu" aria-label="导出位置"><span>导出位置</span>
      {([true, false] as const).map(local => <button type="button" key={String(local)} onClick={() => { setExportMenu(false); setExportDraft({ local, format: settings.format, resolution: params.resolution }); }}>{local ? "导出到本地" : "导出到画布"}</button>)}
      <hr className="clip-timeline__menu-sep" />
      <span>时间线交接（Handoff）</span>
      <button type="button" onClick={() => { void exportTimelineHandoff("edl"); }}>导出 EDL 时间线（DaVinci / PR）</button>
      <button type="button" onClick={() => { void exportTimelineHandoff("json"); }}>导出时间线交接包 (.json)</button>
    </div> : null}
    {exportDraft ? <section className="clip-timeline__export-menu clip-timeline__export-dialog" aria-label="导出设置">
      <strong>导出设置</strong>
      <label>导出位置<CanvasSelect ariaLabel="选择导出位置" value={exportDraft.local ? "local" : "canvas"} options={[{ value: "local", label: "导出到本地" }, { value: "canvas", label: "导出到画布" }]} onChange={value => setExportDraft({ ...exportDraft, local: value === "local" })} /></label>
      <label>分辨率<CanvasSelect ariaLabel="选择分辨率" value={exportDraft.resolution} options={VIDEO_CLIP_RESOLUTIONS.map(value => ({ value, label: value }))} onChange={value => setExportDraft({ ...exportDraft, resolution: value as VideoClipParams["resolution"] })} /></label>
      <label>格式<CanvasSelect ariaLabel="选择格式" value={exportDraft.format} options={[{ value: "mp4", label: "MP4" }, { value: "webm", label: "WEBM" }]} onChange={value => setExportDraft({ ...exportDraft, format: value as ClipTimelineSettings["format"] })} /></label>
      <div className="clip-timeline__actions"><button type="button" onClick={() => setExportDraft(null)}>取消</button><button type="button" className="clip-timeline__export-button" disabled={blocked || preparingAudio} onClick={() => { void render(false, exportDraft); }}>确认</button></div>
    </section> : null}
    {!docked && !timelineAddon && guideStep !== null && CLIP_GUIDE_STEPS[guideStep] ? (
      <aside className="clip-guide-card" role="dialog" aria-label={`智能剪辑引导 ${guideStep + 1}/${CLIP_GUIDE_STEPS.length}`}>
        <div className="clip-guide-card__head">
          <strong>{CLIP_GUIDE_STEPS[guideStep]!.title}</strong>
          <button
            type="button"
            className="clip-guide-card__close"
            aria-label="关闭引导"
            onClick={() => {
              dismissClipGuideStorage();
              setGuideStep(null);
            }}
          >
            <X size={14} />
          </button>
        </div>
        <p className="clip-guide-card__desc">{CLIP_GUIDE_STEPS[guideStep]!.desc}</p>
        <footer className="clip-guide-card__footer">
          <span className="clip-guide-card__step">{guideStep + 1}/{CLIP_GUIDE_STEPS.length}</span>
          <div className="clip-guide-card__actions">
            {guideStep > 0 ? (
              <button type="button" className="clip-guide-card__secondary" onClick={() => setGuideStep(guideStep - 1)}>
                上一步
              </button>
            ) : null}
            <button
              type="button"
              className="clip-guide-card__primary"
              onClick={() => {
                if (guideStep >= CLIP_GUIDE_STEPS.length - 1) {
                  dismissClipGuideStorage();
                  setGuideStep(null);
                } else {
                  setGuideStep(guideStep + 1);
                }
              }}
            >
              {guideStep >= CLIP_GUIDE_STEPS.length - 1 ? "知道了" : "下一步"}
            </button>
          </div>
        </footer>
      </aside>
    ) : null}
    <div className="clip-timeline__body"
      style={{ ...(trackHeight == null ? {} : { "--clip-track-height": `${trackHeight}px` }), ...(docked ? {} : { "--clip-editor-side": `${editorSideWidth}px` }) } as React.CSSProperties}>
      {!docked ? <>
        <aside className="clip-editor-assets" aria-label="素材区" style={{ width: editorSideWidth }}>
          <div className="clip-editor-assets__tabs" role="tablist" aria-label="素材来源">
            {CLIP_EDITOR_SIDE_TABS.map((tab) => (
              <button key={tab.key} type="button" role="tab" aria-selected={editorSideTab === tab.key}
                className={editorSideTab === tab.key ? "is-active" : undefined}
                onClick={() => setEditorSideTab(tab.key)}>{tab.label}</button>
            ))}
          </div>
          <div className="clip-editor-assets__body">
            {editorSideTab === "canvas" ? (
              inputs.some(input => (input.nodeType === "video" || input.nodeType === "audio") && input.target) ? (
                <div className="clip-editor-assets__list">
                  {inputs.filter(input => (input.nodeType === "video" || input.nodeType === "audio") && input.target).map(input => (
                    <button key={input.key} type="button" className="clip-editor-assets__item" disabled={blocked}
                      onClick={() => { void (input.nodeType === "audio" ? addConnectedAudio(input) : addConnectedVideo(input)); }}>
                      <span className="clip-editor-assets__item-name">{input.name}</span>
                      <small>{input.nodeType === "audio" ? "音频" : "视频"}</small>
                    </button>
                  ))}
                </div>
              ) : <p className="clip-editor-assets__empty">暂无可用素材</p>
            ) : editorSideTab === "transitions" ? (
              clips.length >= 2 ? (
                <div className="clip-editor-assets__list clip-editor-transitions">
                  {CLIP_TRANSITION_LIBRARY.map((preset) => {
                    const targetIndex = selected >= 0 && selected < clips.length - 1 ? selected : 0;
                    const activeKind = clips[targetIndex]?.transition?.kind === preset.kind;
                    return (
                      <button
                        key={preset.kind}
                        type="button"
                        className={`clip-editor-assets__item clip-editor-transition-card${activeKind ? " is-active" : ""}`}
                        disabled={blocked}
                        onClick={() => {
                          setSelected(targetIndex);
                          change(
                            clips.map((clip, index) =>
                              index === targetIndex
                                ? { ...clip, transition: { kind: preset.kind, seconds: preset.defaultSeconds } }
                                : clip,
                            ),
                            targetIndex,
                          );
                        }}
                      >
                        <div className="clip-editor-transition-card__body">
                          <span className="clip-editor-assets__item-name">{preset.label}</span>
                          <small>{preset.desc}</small>
                        </div>
                        <small>{activeKind ? "已应用" : `${preset.defaultSeconds}s`}</small>
                      </button>
                    );
                  })}
                  {(() => {
                    const targetIndex = selected >= 0 && selected < clips.length - 1 ? selected : 0;
                    return clips[targetIndex]?.transition ? (
                      <button
                        type="button"
                        className="clip-editor-assets__item"
                        disabled={blocked}
                        onClick={() => {
                          change(
                            clips.map((clip, index) =>
                              index === targetIndex ? { ...clip, transition: null } : clip,
                            ),
                            targetIndex,
                          );
                        }}
                      >
                        <span className="clip-editor-assets__item-name">移除当前转场</span>
                        <small>无转场</small>
                      </button>
                    ) : null;
                  })()}
                </div>
              ) : <p className="clip-editor-assets__empty">至少添加 2 段视频后可应用转场效果</p>
            ) : <p className="clip-editor-assets__empty">{editorSideTab === "assets" ? "请在画布左侧「资产库」将素材添加到当前剪辑节点" : "请在画布「本地文件夹」将本地音视频添加到当前剪辑节点"}</p>}
          </div>
        </aside>
        <div className="clip-editor-side-splitter" role="separator" aria-label="调整来源面板宽度"
          aria-orientation="vertical" aria-valuemin={CLIP_EDITOR_SIDE_MIN} aria-valuemax={CLIP_EDITOR_SIDE_MAX} aria-valuenow={editorSideWidth} tabIndex={0}
          onPointerDown={event => {
            if (event.button !== 0) return;
            event.preventDefault();
            editorSideDrag.current = { id: event.pointerId, x: event.clientX, width: editorSideWidth };
            event.currentTarget.setPointerCapture(event.pointerId);
          }}
          onPointerMove={event => {
            const gesture = editorSideDrag.current;
            if (!gesture || gesture.id !== event.pointerId) return;
            setEditorSideWidth(Math.max(CLIP_EDITOR_SIDE_MIN, Math.min(CLIP_EDITOR_SIDE_MAX, Math.round(gesture.width + event.clientX - gesture.x))));
          }}
          onLostPointerCapture={() => { editorSideDrag.current = null; }}
          onKeyDown={event => {
            if (event.key !== "ArrowLeft" && event.key !== "ArrowRight") return;
            event.preventDefault();
            setEditorSideWidth(width => Math.max(CLIP_EDITOR_SIDE_MIN, Math.min(CLIP_EDITOR_SIDE_MAX, width + (event.key === "ArrowLeft" ? 16 : -16))));
          }} />
      </> : null}
      <div className="clip-timeline__editor" data-inspector={showAdjustments || undefined} data-collapsed={!showPreview || undefined}
        data-episode-assets={!!timelineAddon || undefined}>
      {timelineAddon ? <aside className="drama-score-assets" aria-label="资产库">
        <header><strong>资产库</strong><button type="button" aria-label="列表" aria-pressed={!assetGrid} onClick={() => setAssetGrid(false)}><List size={15} /></button>
          <button type="button" aria-label="宫格" aria-pressed={assetGrid} onClick={() => setAssetGrid(true)}><Grid3X3 size={14} /></button></header>
        <input type="search" aria-label="搜索分集素材" placeholder="搜索分集素材" value={assetFilter} onChange={event => setAssetFilter(event.target.value)} />
        <p>本集片段分组</p>
        <div data-grid={assetGrid || undefined}>{inputs.filter(input => input.target && input.nodeType === "video" &&
          input.name.toLocaleLowerCase().includes(assetFilter.trim().toLocaleLowerCase())).map(input => {
          if (!input.target) return null;
          const index = clips.findIndex(clip => JSON.stringify(clip.target) === JSON.stringify(input.target));
          return <button type="button" key={input.key} disabled={blocked} onClick={() => {
            if (index >= 0) chooseClip(index);
            else void addConnectedVideo(input);
          }}><span className="drama-score-assets__poster"><ClipStripPoster target={input.target} /></span><span>{input.name}</span>
            {index >= 0 ? <small>已添加</small> : null}</button>;
        })}</div>
        {timelineAddon.assets.filter(asset => asset.autoAt === undefined && asset.name.toLocaleLowerCase().includes(assetFilter.trim().toLocaleLowerCase())).map(asset => {
          const uses = (item: ClipAudio) => item.target.kind === "local_file" && item.target.path === asset.path;
          return <GeneratedAudioCard key={asset.path} asset={asset} added={settings.audio.some(uses)}
            disabled={blocked || asset.autoAt !== undefined} playing={playingAsset === asset.path}
            onPlay={value => setPlayingAsset(value ? asset.path : null)} onError={setError}
            onAdd={() => void placeGeneratedAudio(asset, timelineTime, false)} onRename={name => {
              timelineAddon.onRename(asset.path, name);
              if (settings.audio.some(uses)) changeSettings({ audio: settings.audio.map(item => uses(item) ? { ...item, name } : item) });
            }} onDownload={() => {
              const extension = /\.[a-z0-9]{1,8}$/i.exec(asset.path)?.[0] ?? ".wav";
              void exportFile(asset.path, `${asset.name.replace(/[<>:"/\\|?*]/g, "_")}${extension}`);
            }} onRemove={() => {
              if (audio && uses(audio)) setSelectedAudio(null);
              timelineAddon.onRemove(asset.path);
              if (settings.audio.some(uses)) changeSettings({ audio: settings.audio.filter(item => !uses(item)) });
            }} />;
        })}
        {pendingAudio || autoAsset ? <article className="drama-generated-audio-card" aria-label="生成音频">
          <button type="button" disabled aria-label="播放音频"><AudioLines size={15} /></button>
          <span>生成音频<small role="status">{pendingAudio?.error ? "生成失败" : "生成中…"}</small></span>
        </article> : null}
      </aside> : null}
      {timelineAddon ? <div className="drama-score-preview">{preview}
        <div className="clip-timeline__transport drama-score-preview-controls" ref={setTransport} /></div> : preview}
      {showAdjustments ? <section className="clip-timeline__inspector" aria-label="轨道设置">
        {overlay ? <fieldset disabled={blocked}><legend>{overlay.kind === "text" ? "独立文字轨" : "独立字幕轨"}</legend>
          <label>内容<textarea aria-label="轨道文字内容" rows={3} maxLength={2000} value={overlay.text} onChange={event => patchOverlay({ text: event.target.value })} /></label>
          <ClipTextControls key={overlay.id} overlay={overlay} onChange={patchOverlay} onPickingChange={value => { nativePickerRef.current = value; }} onSeek={time => setSeek(current => ({ index: selected, time, nonce: current.nonce + 1 }))} />
          <div className="clip-timeline__field-pair"><label>出现（秒）<input aria-label="文字出现时间" type="number" min={0} max={300} step={0.01} value={Number.isFinite(overlay.start) ? overlay.start : ""} onChange={event => patchOverlay({ start: event.target.valueAsNumber })} /></label><label>结束（秒）<input aria-label="文字结束时间" type="number" min={0} max={300} step={0.01} value={Number.isFinite(overlay.end) ? overlay.end : ""} onChange={event => patchOverlay({ end: event.target.valueAsNumber })} /></label></div>
          <div className="clip-timeline__field-pair"><label>水平位置 %<input aria-label="文字水平位置" type="range" min={0} max={100} value={overlay.x} onChange={event => patchOverlay({ x: event.target.valueAsNumber })} /></label><label>垂直位置 %<input aria-label="文字垂直位置" type="range" min={0} max={100} value={overlay.y} onChange={event => patchOverlay({ y: event.target.valueAsNumber })} /></label></div>
          <label>字号（画面高度 %）<input aria-label="文字字号" type="range" min={1} max={20} step={0.5} value={overlay.size} onChange={event => patchOverlay({ size: event.target.valueAsNumber })} /></label>
          <label>文字颜色<input type="color" value={overlay.color} onChange={event => patchOverlay({ color: event.target.value })} /></label>
          {!overlay.font ? <label className="clip-timeline__check"><input type="checkbox" checked={overlay.bold} onChange={event => patchOverlay({ bold: event.target.checked, weight: event.target.checked ? 700 : 400 })} />粗体</label> : null}<label className="clip-timeline__check"><input type="checkbox" checked={overlay.background} onChange={event => patchOverlay({ background: event.target.checked })} />半透明背景</label>
          <button type="button" onClick={() => changeSettings({ overlays: settings.overlays.map(item => item.kind !== overlay.kind || item.id === overlay.id ? item : {
            ...item, font: overlay.font ?? null, weight: overlay.weight ?? (overlay.bold ? 700 : 400), bold: overlay.bold,
            color: overlay.color, background: overlay.background,
            animation: overlay.animation ?? DEFAULT_TEXT_ANIMATION,
            highlight: overlay.highlight ? { ...overlay.highlight, words: item.highlight?.words.map(word => word.text).join("") === item.text && item.highlight.words.length ? item.highlight.words : estimateClipWords(item.text, item.end - item.start) } : { enabled: false, textColor: "#fff36aff", backgroundColor: "#7148e680", words: [] },
          }) })}>应用样式到所有{overlay.kind === "subtitle" ? "字幕" : "文字"}</button>
          {overlay.kind === "subtitle" && settings.subtitles === "soft" ? <p>当前导出可关闭字幕。位置与颜色需选择「烧录字幕」后写入画面。</p> : null}
          <button type="button" onClick={() => { changeSettings({ overlays: settings.overlays.filter(item => item.id !== overlay.id) }); setSelectedOverlay(null); }}>删除这条文字</button><button type="button" onClick={() => setSelectedOverlay(null)}>返回片段设置</button>
        </fieldset> : audio ? selectedAsset && timelineAddon ? <GeneratedAudioInspector key={audio.id} asset={selectedAsset}
          settings={audioControls(audio)} canRegenerate={!blocked && !preparingAudio}
          onEdit={description => timelineAddon.onEditPrompt(selectedAsset.path, description)}
          onRegenerate={() => timelineAddon.onRegenerate(selectedAsset.path, audio.offset)} /> : audioControls(audio)
          : selectedClip ? <fieldset disabled={blocked}><legend>{selectedClip.name}</legend>
          <label>开始（秒）<input type="number" min={0} max={duration} step={0.01} value={Number.isFinite(selectedClip.start) ? selectedClip.start : ""} onChange={event => patch({ start: event.target.valueAsNumber })} /></label>
          <label>结束（秒）<input type="number" min={0} max={duration} step={0.01} value={Number.isFinite(selectedClip.end) ? selectedClip.end : ""} onChange={event => patch({ end: event.target.valueAsNumber })} /></label>
          <label>音量 {Math.round(selectedClip.volume * 100)}%<input type="range" min={0} max={2} step={0.01} value={selectedClip.volume} onChange={event => patch({ volume: event.target.valueAsNumber })} /></label>
          <label className="clip-timeline__check"><input type="checkbox" checked={selectedClip.fade} onChange={event => patch({ fade: event.target.checked })} />片段首尾淡入淡出</label>
          {selected < clips.length - 1 ? <><label>与下一段的转场<CanvasSelect ariaLabel="片段转场" value={selectedClip.transition?.kind ?? "none"} options={[{ value: "none", label: "无转场" }, { value: "fade", label: "叠化" }, { value: "black", label: "闪黑" }, { value: "white", label: "闪白" }, { value: "fadein", label: "淡入" }, { value: "fadeout", label: "淡出" }, { value: "dip", label: "渐隐渐显" }]} onChange={value => patch({ transition: value === "none" ? null : { kind: value as "fade" | "black" | "white" | "fadein" | "fadeout" | "dip", seconds: selectedClip.transition?.seconds ?? 0.35 } })} /></label>
            {selectedClip.transition ? <label>转场时长（秒）<input type="number" min={0.04} max={2} step={0.01} value={Number.isFinite(selectedClip.transition.seconds) ? selectedClip.transition.seconds : ""} onChange={event => patch({ transition: { ...selectedClip.transition!, seconds: event.target.valueAsNumber } })} /><small>实际重叠 {clipOverlap(selectedClip, clips[selected + 1]!).toFixed(2)} 秒，不超过相邻片段的一半。</small></label> : null}</> : null}
          <label>片段字幕<textarea value={selectedClip.caption} maxLength={2000} rows={2} onChange={event => patch({ caption: event.target.value })} /></label>
          {timelineAddon ? <div className="clip-timeline__actions">
            <button type="button" disabled={!canTrim} onClick={() => editAtPlayhead("left")}>向左裁剪</button>
            <button type="button" disabled={!canTrim} onClick={() => editAtPlayhead("right")}>向右裁剪</button>
          </div> : null}
          {isDesktopRuntime() ? (
            <div className="clip-timeline__actions clip-timeline__stem-actions">
              <button type="button" disabled={blocked || separatingStem !== null || settings.audio.length >= 30} onClick={() => { void separateSelectedClipAudio("vocals"); }}>
                {separatingStem === "vocals" ? "提取人声中…" : "分离人声到音轨"}
              </button>
              <button type="button" disabled={blocked || separatingStem !== null || settings.audio.length >= 30} onClick={() => { void separateSelectedClipAudio("background"); }}>
                {separatingStem === "background" ? "提取伴奏中…" : "分离伴奏到音轨"}
              </button>
            </div>
          ) : null}
          <div className="clip-timeline__actions"><button type="button" disabled={selected === 0} onClick={() => moveClip(selected, selected - 1)}>前移片段</button><button type="button" disabled={selected === clips.length - 1} onClick={() => moveClip(selected, selected + 1)}>后移片段</button><button type="button" disabled={clips.length < 2} onClick={() => change(clips.filter((_, index) => index !== selected))}>删除片段</button></div>
        </fieldset> : timelineAddon ? <div className="drama-score-inspector-empty"><strong>片段设置</strong><p>选择片段或字幕后进行调整。</p></div> : null}
      </section> : null}
      </div>
      <section className="clip-timeline__sequence" aria-label="剪辑时间轴">
        {timelineAddon?.panel}
        <div className="clip-timeline__resize" role="separator" tabIndex={0} aria-label="拖拽调整高度" aria-orientation="horizontal"
          aria-valuemin={dock ? undefined : CLIP_TIMELINE_MIN_HEIGHT} aria-valuemax={dock ? undefined : CLIP_TIMELINE_MAX_HEIGHT}
          aria-valuenow={dock ? undefined : trackHeight ?? CLIP_TIMELINE_MIN_HEIGHT}
          onPointerDown={event => {
            if (event.button !== 0) return;
            if (dock) dockResizeStart.current = { y: event.clientY, height: dock.height };
            event.currentTarget.setPointerCapture(event.pointerId);
          }}
          onPointerMove={event => {
            if (!event.currentTarget.hasPointerCapture(event.pointerId)) return;
            const start = dockResizeStart.current;
            resize(start ? start.height + start.y - event.clientY : window.innerHeight - event.clientY - 52);
          }}
          onLostPointerCapture={() => { dockResizeStart.current = null; }}
          onKeyDown={event => { if (event.key === "ArrowUp" || event.key === "ArrowDown") { event.preventDefault(); resize((dock?.height ?? trackHeight ?? CLIP_TIMELINE_MIN_HEIGHT) + (event.key === "ArrowUp" ? 24 : -24)); } }} />
        <div className="clip-timeline__toolbar">
          <div className="clip-timeline__actions">
            <button type="button" aria-label="撤销" title="撤销" disabled={blocked || !undoRef.current.length} onClick={() => history("undo")}><Undo2 size={16} /></button>
            <button type="button" aria-label="重做" title="重做" disabled={blocked || !redoRef.current.length} onClick={() => history("redo")}><Redo2 size={16} /></button>
            {timelineAddon ? <span className="drama-score-toolbar-divider" aria-hidden="true" /> : null}
            <button type="button" aria-label={timelineAddon ? "分割片段" : "分割"} title="分割" disabled={!canTrim} onClick={() => editAtPlayhead("split")}><Scissors size={16} /></button>
            {timelineAddon ? <>
              <button type="button" aria-label="删除片段" disabled={blocked || (!audio && (!selectedClip || clips.length < 2))}
                onClick={() => { if (audio) removeAudio(); else change(clips.filter((_, index) => index !== selected), -1); }}><Trash2 size={16} /></button>
              <span className="drama-score-toolbar-divider" aria-hidden="true" />
            </> : null}
            {!timelineAddon ? <>
              <button type="button" aria-label="向左裁剪" title="向左裁剪" disabled={!canTrim} onClick={() => editAtPlayhead("left")}><SkipBack size={16} /></button>
              <button type="button" aria-label="向右裁剪" title="向右裁剪" disabled={!canTrim} onClick={() => editAtPlayhead("right")}><SkipForward size={16} /></button>
            </> : null}
            {timelineAddon?.button}
            {timelineAddon ? <button className="drama-score-toolbar-caption" type="button" disabled={blocked || !clips.length || settings.overlays.length >= 200}
              onClick={() => addOverlay("subtitle")}><Subtitles size={15} />添加字幕</button> : null}
            {timelineAddon && (!recognition || recognition.message) ? <button className="drama-score-toolbar-recognition" type="button"
              data-tooltip={subtitleRecognizer ? `使用 ${subtitleRecognizer.providerName} 识别视频原声` : "请在供应商设置中启用音频理解模型"}
              disabled={blocked || !clips.length || settings.overlays.length >= 200} onClick={() => void recognizeSubtitles()}>
              <AudioLines size={15} />智能字幕识别</button> : null}
            <button type="button" aria-label="添加文字" title="添加文字" disabled={blocked || !clips.length || settings.overlays.length >= 200} onClick={() => addOverlay("text")}><Type size={16} /></button>
            {!timelineAddon ? <button type="button" aria-label="添加字幕" title="添加字幕" disabled={blocked || !clips.length || settings.overlays.length >= 200} onClick={() => addOverlay("subtitle")}><Subtitles size={16} /></button> : null}
            <div className="clip-timeline__transition">
              <button type="button" aria-label="添加转场" title="添加转场" aria-expanded={transitionMenu} disabled={blocked || clips.length < 2} onClick={() => setTransitionMenu(value => !value)}><GalleryHorizontalEnd size={16} /></button>
              {transitionMenu ? <div>{CLIP_TRANSITION_LIBRARY.map(item => <button type="button" key={item.kind} onClick={() => {
                const index = Math.min(clips.length - 2, selected >= 0 ? selected : (layout.filter(item => item.start <= timelineTime).at(-1)?.index ?? 0));
                change(clips.map((clip, i) => i === index ? { ...clip, transition: { kind: item.kind, seconds: item.defaultSeconds } } : clip), index);
                setSelectedAudio(null); setSelectedOverlay(null); setTransitionMenu(false);
              }}>{item.label}</button>)}</div> : null}
            </div>
          </div>
          {timelineAddon ? <div /> : <div className="clip-timeline__transport" ref={setTransport} />}
          <div className="clip-timeline__actions clip-timeline__zoom">
            {timelineAddon ? <button type="button" aria-label={adjustments ? "关闭调整面板" : "打开调整面板"} aria-pressed={adjustments}
              onClick={() => setAdjustments(value => !value)}><PanelRight size={16} /></button> : null}
            <button type="button" aria-label="吸附" title="吸附到片段边界" aria-pressed={snap} onClick={() => setSnap(value => !value)}>↔</button>
            <button type="button" aria-label="缩小" title="缩小" disabled={zoom <= 25} onClick={() => setZoom(value => Math.max(25, value - 25))}><ZoomOut size={16} /></button>
            <input aria-label="时间轴缩放" type="range" min={25} max={250} step={5} value={zoom} onChange={event => setZoom(event.target.valueAsNumber)} />
            <button type="button" aria-label="放大" title="放大" disabled={zoom >= 250} onClick={() => setZoom(value => Math.min(250, value + 25))}><ZoomIn size={16} /></button>
            <button type="button" aria-label={showPreview ? "收起预览" : "展开预览"} title={showPreview ? "收起预览" : "展开预览"} onClick={() => setShowPreview(value => !value)}>{showPreview ? <Minimize2 size={16} /> : <Maximize2 size={16} />}</button>
          </div>
        </div>
        {docked && !clips.length && !settings.audio.length && !loading ?
          <div className="clip-timeline__dock-empty" role="status">连接素材节点后可添加到时间轴</div> : null}
        <div className="clip-timeline__track-scroll"><div className="clip-timeline__track-content" style={{ width: `calc(var(--clip-gutter, 94px) + ${rulerEnd * zoom}px)` }}>
          <div className="clip-timeline__gutter clip-timeline__ruler-gutter" />
          <div className="clip-timeline__ruler" role="group" aria-label="时间刻度">
            {Array.from({ length: Math.floor(rulerEnd / tickStep) + 1 }, (_, index) => index * tickStep).slice(0, 601).map(second => <span key={second} style={{ left: trackPercent(second) }}>{formatTime(second).slice(0, -3)}</span>)}
            <input aria-label="整片播放位置" type="range" min={0} max={rulerEnd} step={0.01} value={Math.min(timelineTime, rulerEnd)} onChange={event => seekTimeline(event.target.valueAsNumber)} />
          </div>
          {timelineAddon ? overlayLanes.filter(lane => lane.kind === "subtitle").map(renderOverlayLane) : null}
          {recognition ? <>
            <div className="clip-timeline__gutter">字幕 {overlayLanes.filter(lane => lane.kind === "subtitle").length + 1}</div>
            <div className="clip-timeline__text-lane" aria-label="智能字幕识别轨">
              <div className="clip-timeline__subtitle-recognition" style={{ width: trackPercent(total) }}>
                <span role="status">{recognition.message ?? `正在识别字幕 · ${recognition.done}/${recognition.total}`}</span>
                {recognition.message ? <button type="button" disabled={blocked} onClick={() => void recognizeSubtitles()}>重试</button> : null}
                <button type="button" onClick={removeRecognition}>{recognition.message ? "移除" : "取消"}</button>
              </div>
            </div>
          </> : null}
          <div className="clip-timeline__gutter clip-timeline__video-gutter"><button type="button" aria-label={videoVisible ? "隐藏视频轨" : "显示视频轨"} aria-pressed={videoVisible} onClick={() => setVideoVisible(value => !value)}>{videoVisible ? <Eye size={15} /> : <EyeOff size={15} />}</button><button type="button" aria-label={settings.muted ? "恢复视频原声" : "静音视频原声"} disabled={blocked} aria-pressed={settings.muted} onClick={() => changeSettings({ muted: !settings.muted })}>{settings.muted ? <VolumeX size={15} /> : <Volume2 size={15} />}</button></div>
          <ol className="clip-timeline__video-lane" data-track-hidden={!videoVisible || undefined}>{layout.map(item => <li key={item.index} className={[item.index === selected && !overlay && !audio ? "is-selected" : "", dragging === item.index ? "is-dragging" : ""].join(" ")} data-clip-order={item.index} onPointerDown={event => dragStart(event, item.index)} onPointerMove={dragMove} onPointerUp={dragEnd} onPointerCancel={() => { draggedRef.current = null; setDragging(null); }} onClickCapture={event => { if (suppressDragClickRef.current) { event.preventDefault(); event.stopPropagation(); suppressDragClickRef.current = false; } }}
            style={{ left: trackPercent(item.start), width: trackPercent(item.end - item.start) }}>
            <button type="button" aria-pressed={item.index === selected && !overlay && !audio} onClick={() => chooseClip(item.index)} title={item.clip.name}><ClipStripPoster target={item.clip.target} /><span>{item.clip.name}</span><small>{formatTime(item.end - item.start)}</small></button>
          </li>)}</ol>
          {visualLanes.map((items, index) => <Fragment key={items[0]!.id}>
            <div className="clip-timeline__gutter">补充画面 {index + 1}</div>
            <div className="clip-timeline__text-lane" aria-label={"补充画面轨 " + (index + 1)}>
              {items.map(track => <button key={track.id} type="button" title={track.name} aria-pressed={track.id === selectedVisual}
                style={{ left: trackPercent(track.offset), width: trackPercent(track.end - track.start) }}
                onClick={() => { setSelectedVisual(track.id); setRoughCut(null); setExportMenu(false); setExportDraft(null); setSpeechOpen(true); seekTimeline(track.offset); }}>
                {track.mode === "picture_in_picture" ? "画中画 · " : ""}{track.name}
              </button>)}
            </div>
          </Fragment>)}
          {audioLanes.map(({ role, title, items }, index) => {
            const label = timelineAddon ? `音频 ${index + 1}` : title;
            const muted = items.every(item => item.muted);
            return <Fragment key={items[0]!.id}>
            {timelineAddon ? <div className="clip-timeline__gutter"><button type="button" aria-label={`${muted ? "启用" : "停用"} ${label}`} aria-pressed={muted} disabled={blocked}
              onClick={() => changeSettings({ audio: settings.audio.map(item => items.includes(item) ? { ...item, muted: !muted } : item) })}>
              {muted ? <VolumeX size={15} /> : <Volume2 size={15} />}</button></div> :
            <div className="clip-timeline__gutter">{index === 0 ? <><button type="button" aria-label={audioVisible ? "隐藏音频轨" : "显示音频轨"} aria-pressed={audioVisible} onClick={() => setAudioVisible(value => !value)}>{audioVisible ? <Eye size={15} /> : <EyeOff size={15} />}</button><button type="button" aria-label={settings.audioMuted ? "恢复音频轨" : "静音音频轨"} aria-pressed={settings.audioMuted} disabled={blocked} onClick={() => changeSettings({ audioMuted: !settings.audioMuted })}>{settings.audioMuted ? <VolumeX size={15} /> : <Volume2 size={15} />}</button></> : title}</div>
            }
            <div className="clip-timeline__audio-lane" aria-label={timelineAddon ? label : `${title}轨`} data-narration={role === "narration" || undefined} data-audio-role={role} data-track-hidden={!audioVisible || muted || undefined}>
              {items.map(track => {
                const name = track.target.kind === "local_file" ? timelineAddon?.assets.find(asset => track.target.kind === "local_file" && track.target.path === asset.path)?.name ?? track.name : track.name;
                const length = clipAudioDuration(track);
                return <button key={track.id} type="button" title={name} aria-label={timelineAddon ? `${name} · ${formatTime(length)}` : name} aria-pressed={selectedAudio === track.id}
                  style={{ left: trackPercent(track.offset || 0), width: trackPercent(Math.max(0, Math.min(rulerEnd - track.offset, length)) || 0) }}
                  onClick={() => { setSelected(-1); setSelectedOverlay(null); setSelectedAudio(track.id); seekTimeline(track.offset); }}><ClipTimelineAudioWave track={track} duration={audioDurations.current.get(track.sourceIdentity) ?? track.end} /><span>{name}</span></button>;
              })}
            </div>
          </Fragment>; })}
          {timelineAddon && (pendingAudio || autoAsset) ? <>
            <div className="clip-timeline__gutter">{`音频 ${audioLanes.length + 1}`}</div>
            <div className="clip-timeline__audio-lane" aria-label="生成音频轨"><div className="drama-generated-audio-pending"
              style={{ left: trackPercent(pendingAudio?.offset ?? autoAsset?.autoAt ?? 0), width: trackPercent(autoAsset?.seconds ?? 5) }}>
              <span role="status" title={pendingAudio?.error}>{pendingAudio?.error ?? "生成中…"}</span>
              {pendingAudio?.error ? <><button type="button" onClick={timelineAddon.onRetry}>重试</button><button type="button" onClick={timelineAddon.onDismiss}>移除</button></> : null}
            </div></div>
          </> : null}
          {overlayLanes.filter(lane => !timelineAddon || lane.kind !== "subtitle").map(renderOverlayLane)}
          <div className="clip-timeline__playhead" style={{ left: `calc(var(--clip-gutter, 94px) + ${timelineTime * zoom}px)` }} aria-hidden="true" />
        </div></div>
      </section>
      <aside className="clip-timeline__tools" hidden={!toolsOpen} aria-label="剪辑工具和任务历史">
      <div className="clip-timeline__topbar">
        {jobs.length > 0 ? <label>任务历史<CanvasSelect ariaLabel="智能剪辑任务历史" value={job?.id ?? ""} options={jobs.map((item, index) => ({ value: item.id, label: `${jobs.length - index}. ${item.name} · ${CLIP_JOB_LABEL[item.status]}` }))} onChange={value => { setChosenJob(value); setOutputPreview(null); }} /></label> : null}
        <button type="button" disabled={blocked} onClick={() => { void loadProject(); }}>导入剪辑工程</button>
      </div>
      <details className="clip-timeline__models"><summary>Agent 模型</summary><div>{(["text", "video", "speech"] as const).map(kind => <label key={kind}>{kind === "text" ? "规划模型" : kind === "video" ? "画面模型" : "语音模型"}
        <CanvasSelect ariaLabel={kind === "text" ? "规划模型" : kind === "video" ? "画面模型" : "语音模型"} disabled={running || sending} value={JSON.stringify([models[kind].providerId, models[kind].modelDefinitionId])}
          options={[{ value: "", label: "请选择模型" }, ...modelOptions[kind].map(option => ({ value: JSON.stringify([option.providerId, option.modelDefinitionId]), label: option.label }))]}
          onChange={value => { const choice = modelOptions[kind].find(option => JSON.stringify([option.providerId, option.modelDefinitionId]) === value); if (choice) onModelChange(kind, choice); }} /></label>)}</div><p>按本节点保存；已有任务使用受理时的模型。</p></details>
      {inputs.some(input => (input.nodeType === "video" || input.nodeType === "audio") && input.target) ? <details className="clip-timeline__connected"><summary>加入已连接素材</summary><div>{inputs.filter(input => (input.nodeType === "video" || input.nodeType === "audio") && input.target).map(input => <button key={input.key} type="button" disabled={blocked || (input.nodeType === "audio" ? settings.audio.length >= 30 : clips.length >= 60)} onClick={() => { void (input.nodeType === "audio" ? addConnectedAudio(input) : addConnectedVideo(input)); }}>加入轨道：{input.name}</button>)}</div></details> : null}
      <button type="button" disabled={blocked || !clips.some(clip => clip.caption.trim()) || settings.overlays.length + clips.filter(clip => clip.caption.trim()).length > 200} onClick={detachCaptions}>分离片段字幕到独立轨</button>
      <section className="clip-timeline__export-settings" aria-label="导出设置"><strong>导出设置</strong><div>
        <label>视频格式<CanvasSelect ariaLabel="视频导出格式" disabled={blocked} value={settings.format} options={[{ value: "mp4", label: "MP4 · H.264" }, { value: "webm", label: "WEBM · VP9" }]} onChange={value => changeSettings({ format: value as "mp4" | "webm" })} /></label>
        <label>字幕方式<CanvasSelect ariaLabel="字幕导出方式" disabled={blocked} value={settings.subtitles} options={[{ value: "soft", label: "可关闭字幕" }, { value: "burn", label: "烧录字幕" }, { value: "hidden", label: "隐藏字幕" }]} onChange={value => changeSettings({ subtitles: value as ClipTimelineSettings["subtitles"] })} /></label>
        <label>画面比例<CanvasSelect ariaLabel="剪辑导出比例" disabled={blocked} value={params.aspectRatio} options={VIDEO_CLIP_ASPECT_RATIOS.map(value => ({ value, label: value }))} onChange={value => onImportParams({ ...params, aspectRatio: value as VideoClipParams["aspectRatio"] })} /></label>
        <label>清晰度<CanvasSelect ariaLabel="剪辑导出清晰度" disabled={blocked} value={params.resolution} options={VIDEO_CLIP_RESOLUTIONS.map(value => ({ value, label: value }))} onChange={value => onImportParams({ ...params, resolution: value as VideoClipParams["resolution"] })} /></label>
        <label className="clip-timeline__check"><input type="checkbox" disabled={blocked} checked={settings.muted} onChange={event => changeSettings({ muted: event.target.checked })} />静音视频原声</label>
      </div><p>文字始终写入画面；独立轨与转场随本项目工程保存。SRT 另存一份，隐藏字幕时也可单独导出。</p></section>
      <section className="clip-timeline__revision"><label>本次改剪要求<textarea disabled={blocked} rows={2} maxLength={20000} value={settings.instructions} placeholder="例如：缩短开头，保留第二段，把最后一段移到片尾" onChange={event => changeSettings({ instructions: event.target.value })} /></label><p>按当前轨道智能改剪会发起新的规划调用，原素材与历史任务保留。</p></section>
      {nodeError ? <ErrorAlert error={nodeError} hint="在上方 Agent 模型中调整后重新开始。" /> : null}
      {readError ? <ErrorAlert error={readError} label="读取剪辑记录失败" hint="重新读取只查询已有任务。" /> : null}
      <button type="button" onClick={onRefresh}>重新读取任务记录</button>
      {job ? <section className="clip-timeline__job" aria-live="polite"><strong>{CLIP_JOB_LABEL[job.status]} · {Math.round(job.progress)}%{job.durationSeconds != null ? ` · 实际 ${job.durationSeconds.toFixed(2)} 秒` : ""}</strong>
        {clipJobActive(job) ? <button type="button" onClick={() => { void onCancelJob(job.id).catch((failure: unknown) => setError(failure)); }}>取消剪辑</button> : null}
        {job.error ? <ErrorAlert error={job.error} summaryText={job.agent ? agentFailureSummary(job.error) : undefined} hint="原调用与诊断已保留。继续原任务只复用已有结果，不会重发失败的模型调用。" /> : null}
        {job.status === "failed" || job.status === "interrupted" ? <button type="button" disabled={sending} onClick={() => { setSending(true); void onResumeJob(job.id).catch((failure: unknown) => setError(failure)).finally(() => setSending(false)); }}>继续原任务（复用已有结果）</button> : null}
        {job.agent ? <div className="clip-timeline__agent"><p>{job.agent.summary}</p><p>已保留 {job.agent.steps.filter(step => step.taskId).length} 个模型任务 · 最多 {job.agent.planningRoundLimit} 轮规划、{job.agent.modelCallLimit} 次模型调用</p>
          <ol aria-label="Agent执行步骤">{job.agent.steps.map(step => <li key={step.key} data-status={step.status}><span>{step.status === "succeeded" ? "已完成" : step.status === "failed" ? "失败" : "进行中"}</span><div><strong>{step.label}</strong>{step.detail ? <small>{step.detail}</small> : null}{step.taskId ? <small>任务 {step.taskId}</small> : null}</div></li>)}</ol>
          {job.agent.outputs.map(output => <div key={output.id} className="clip-timeline__agent-output">
            <strong>{output.name} · {output.durationSeconds.toFixed(2)}秒</strong>
            {outputActions(output.path, output.subtitlePath, output.projectPath, output.name)}
            {locateMix && output.mixSegments.length > 0 ? <button type="button" onClick={() => locateMix(output.id)}>在画布查看分段</button> : null}
          </div>)}
        </div> : null}
        {job.status === "completed" && !job.agent?.outputs.length && job.outputPath && job.subtitlePath && job.projectPath ? outputActions(job.outputPath, job.subtitlePath, job.projectPath, job.name) : null}
        {onUseCompleted && job.status === "completed" && job.outputPath?.toLowerCase().endsWith(".mp4") ?
          <button type="button" onClick={() => onUseCompleted(job)}>用作本集成片</button> : null}
      </section> : null}
      <button type="button" disabled={blocked || !clips.length} onClick={() => { void render(true); }}>按当前轨道智能改剪</button>
      {onRunAgent ? <button type="button" disabled={blocked} onClick={() => { if (sendingRef.current) return; sendingRef.current = true; setSending(true); void onRunAgent().catch((failure: unknown) => setError(failure)).finally(() => { sendingRef.current = false; setSending(false); }); }}>开始 Agent 创作</button> : null}
      </aside>
      {error || job?.error ? <div className="clip-timeline__errors"><ErrorAlert error={error ?? job?.error} hint="请检查素材、时间与导出设置。" /><button type="button" onClick={() => { setError(null); setToolsOpen(true); }}>查看剪辑工具与任务</button></div> : null}
    </div>
  </dialog>, document.body);
}
