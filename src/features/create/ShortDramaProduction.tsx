import { lazy, Suspense, useEffect, useMemo, useRef, useState, type CSSProperties, type ReactNode } from "react";
import { createPortal, flushSync } from "react-dom";
import { AudioLines, Box, Film, Info, LayoutGrid, List, ListOrdered, Music2, PanelLeftClose, Search, Video } from "lucide-react";
import {
  backendErrorMessage, generationClient, pickLocalMediaFiles, providerSettingsClient, subscribeProviderCatalogChanged, toMediaSrc, type MediaLibraryKind,
} from "../../lib/backend";
import { sendCreateToolResultToCanvas } from "../../lib/createToolCanvasBridge";
import { MEDIAKIT_ADAPTER_ID, speechRequestProfile } from "../../lib/providerAdapters";
import { isSeedance25VideoModel, modelParameterCapabilities, type ModelParameterValue } from "../../lib/modelCapabilities";
import { isImageGenerationModel, isVideoGenerationModel } from "../workspace/workspaceModel";
import { ATLAS_SEED_AUDIO_PROFILE } from "../workspace/audioStudio";
import { clipJobActive, clipRenderClient, DEFAULT_CLIP_SETTINGS, type ClipEdit } from "../../lib/videoClipEditing";
import { saveVideoEditFrame } from "../../lib/videoLocalEdit";
import { captureFrame, videoFrameName, type VideoFrameKind } from "../workspace/canvasVideoFrames";
import { videoPreparationClient } from "../../lib/videoPreparation";
import { Icon } from "../../components/Icon";
import { ShareProductionAssetDialog, SharedProductionAssetPicker } from "../../components/SharedProductionAssetsDialog";
import { sharedProductionAssetLabels, type SharedProductionAsset } from "../../lib/sharedProductionAssets";
import { toast } from "../../lib/toast";
import { useLocalVideoPoster } from "../workspace/localVideoPoster";
import { isLiveStatus } from "./createModel";
import { nearestToolRatio } from "./createToolDimensions";
import { toolMediaSrc } from "./CreateToolPreview";
import { CreateSelect } from "./CreateSelect";
import { dramaEpisodes, dramaRatios, productionAssetKinds, productionDefinitions, setShotDuration, shortDramaRestyleMode, shortDramaRestyleRole, shotDuration, type DramaEpisode, type ProductionDefinition, type ProductionKind } from "./shortDramaModel";
import { findRemakeTaskId, prepareRemakeClip } from "./shortDramaRemakeModel";
import { finishWhiteModelReference, isRemakeReferenceKey, isRemakeWhiteKey, remakeReferenceKey, remakeReferenceLabels, remakeReferencePreview, shortDramaVideoPrompt, startRemakeReference, type RemakeReferenceKind } from "./shortDramaRemakeReference";
import { buildCreateExplicitMedia, buildCreateVideoInputs, buildSubmitParameters, referenceTargetOf, type CreateModelOption, type CreateReference } from "./useCreateSession";
import { dramaModelKey, type DramaAssembly, type DramaProject, type ProductionMedia } from "./useShortDrama";
import { compileShotMentions, ShortDramaShotText, shotAssetIds } from "./ShortDramaShotText";
import { addShotBeat, changeBeatDuration, shotBeats, timedShotPrompt } from "./shortDramaTiming";
import { generateDramaSoundtrack, type DramaSoundtrack } from "./shortDramaSoundtrack";
import { generateSeedAudioScore } from "./shortDramaSeedAudio";
import { analyzeSoundtrack, applySoundtrackReferences, type SoundtrackPicture } from "./shortDramaSoundtrackAnalysis";
import { ShortDramaShotPreview, type ShotPreviewMedia, type StoryboardVideoTool } from "./ShortDramaShotPreview";
import { ShortDramaComparison, type ShotComparisonSegment } from "./ShortDramaComparison";
import { JimengIcon } from "./JimengIcon";
import { ShortDramaSoundtrackPanel, type SoundtrackComposerDraft, type SoundtrackPanelMode } from "./ShortDramaSoundtrackPanel";
import { clipTimelineLayout } from "../workspace/clipTimelineLayout";
import { openShortDramaDirector } from "./shortDramaCanvas";
import { collectRemakeLibrary, remakeMediaTabs, ShortDramaRemakeLibrary, type RemakeMediaTab } from "./ShortDramaRemakeLibrary";
import { applySharedAssetToDrama, sharedAssetReference, shortDramaShareDraft } from "./shortDramaSharedAssets";

const DramaTimeline = lazy(() => import("./ShortDramaTimeline").then(module => ({ default: module.ShortDramaTimeline })));
const mediaLibraryTabs = { image: "图片", video: "视频", audio: "音频" } as const;

function ShotThumbnail({ path, pending }: { path: string | undefined; pending: boolean }) {
  const { src } = useLocalVideoPoster(path ?? null);
  return <span className="drama-shot-timeline-thumb" aria-hidden="true">
    {src ? <img src={src} alt="" /> : <Icon name={pending ? "clock" : "play"} />}
  </span>;
}

export function ShortDramaProduction({ project, document, models, disabled, onPickAssets, onUpdate, onGeneratePlan, onGenerateAllPlans, onOpenCanvas, onOpenEpisodes, boardToolbar, boardPreferences, onOpenShotTool, onBackSources, onOpenTimeline, initialTimelineEpisode }: {
  project: DramaProject;
  document: "assets" | "shots";
  models: readonly CreateModelOption[];
  disabled: boolean;
  onPickAssets: (kinds: readonly MediaLibraryKind[], limit: number, apply: (items: readonly CreateReference[]) => void) => void;
  onUpdate: (apply: (project: DramaProject) => DramaProject) => void;
  onGeneratePlan: (episode?: DramaEpisode, maxSeconds?: 15 | 30) => void;
  onGenerateAllPlans?: () => void;
  onOpenCanvas: () => void;
  onOpenEpisodes: () => void;
  boardToolbar?: HTMLElement | null;
  boardPreferences?: ReactNode;
  onOpenShotTool?: (action: StoryboardVideoTool, source: CreateReference) => void;
  onBackSources?: () => void;
  onOpenTimeline?: (episode: number) => void;
  initialTimelineEpisode?: number | null;
}) {
  const [assetKind, setAssetKind] = useState<ProductionKind>("角色");
  const [mediaTab, setMediaTab] = useState<RemakeMediaTab | null>(null);
  const [sharedPicker, setSharedPicker] = useState<"project" | "video" | "reference" | null>(null);
  const [sharing, setSharing] = useState<{ draft: ReturnType<typeof shortDramaShareDraft>; itemId?: string } | null>(null);
  const [query, setQuery] = useState("");
  const [edit, setEdit] = useState(false);
  const [issue, setIssue] = useState("");
  const [newName, setNewName] = useState("");
  const [newPrompt, setNewPrompt] = useState("");
  const [newShotIndex, setNewShotIndex] = useState<number | null>(null);
  const [useAssets, setUseAssets] = useState(Boolean(project.remake));
  const [submitting, setSubmitting] = useState<ReadonlySet<string>>(() => new Set());
  const [assembling, setAssembling] = useState(false);
  const [episode, setEpisode] = useState<number | null>(initialTimelineEpisode ?? null);
  const [strategy, setStrategy] = useState<15 | 30 | null>(null);
  const [productionDialog, setProductionDialog] = useState<"plan" | "import" | "new" | "references" | "series" | "preview" | "info" | "shot" | "new-shot" | null>(null);
  const [assetPreview, setAssetPreview] = useState<{ id: string; name: string } | null>(null);
  const [draft, setDraft] = useState("");
  const [batch, setBatch] = useState(false);
  const [selecting, setSelecting] = useState(false);
  const [selectedEpisodes, setSelectedEpisodes] = useState<number[]>([]);
  const [activeShot, setActiveShot] = useState("");
  const [previewShots, setPreviewShots] = useState<string[] | null>(null);
  const [shotSelectionMode, setShotSelectionMode] = useState<"preview" | "batch" | RemakeReferenceKind>("preview");
  const [motionProviders, setMotionProviders] = useState<{ value: string; label: string }[]>([]);
  const [showSample, setShowSample] = useState(false);
  const [sourcePreview, setSourcePreview] = useState<"original" | "reference" | "compare" | null>(null);
  const previewVideo = useRef<HTMLVideoElement>(null);
  const compareTrigger = useRef<HTMLButtonElement>(null);
  const [comparison, setComparison] = useState<{ segments: ShotComparisonSegment[]; initialId: string; initialTime: number }>();
  const comparisonSource = useRef<HTMLVideoElement>(null);
  const [previewMuted, setPreviewMuted] = useState(false);
  const [previewVolume, setPreviewVolume] = useState(1);
  const [sequentialPreview, setSequentialPreview] = useState(false);
  const [autoPlayShot, setAutoPlayShot] = useState<string>();
  const [assetSearchOpen, setAssetSearchOpen] = useState(false);
  const [directorOpening, setDirectorOpening] = useState(false);
  const [editingTimeline, setEditingTimeline] = useState<"timeline" | "subtitle" | null>(initialTimelineEpisode ? "timeline" : null);
  const [soundtrackMode, setSoundtrackMode] = useState<SoundtrackPanelMode>();
  const [soundtrackDrafts, setSoundtrackDrafts] = useState<Record<number, SoundtrackComposerDraft>>({});
  const soundtrackAnchor = useRef<HTMLButtonElement>(null);
  const soundtrackPosition = useRef(0);
  const [pendingScore, setPendingScore] = useState<{ episode: number; offset: number; draft: SoundtrackComposerDraft; error?: string }>();
  const soundtrackWorking = useRef(false);
  const [lookCharacter, setLookCharacter] = useState<string | null>(null);
  const [lookName, setLookName] = useState("");
  const [lookDescription, setLookDescription] = useState("");
  const [lookEditing, setLookEditing] = useState<string | null>(null);
  const [shotView, setShotView] = useState<"list" | "grid">("list");
  const [assetPanel, setAssetPanel] = useState(true);
  const [assetLayout, setAssetLayout] = useState<"list" | "grid">("list");
  const [assetQuery, setAssetQuery] = useState("");
  const [assetTag, setAssetTag] = useState<RemakeReferenceKind | "">("");
  const [resolutionChoices, setResolutionChoices] = useState<Readonly<Record<string, ModelParameterValue>>>({});
  const [assetGroup, setAssetGroup] = useState<(typeof productionAssetKinds)[number] | "">("");
  const [episodeAssetsOnly, setEpisodeAssetsOnly] = useState(Boolean(project.remake));
  const [historyOpen, setHistoryOpen] = useState(false);
  const [assetWidth, setAssetWidth] = useState(project.remake ? 340 : 230);
  const [previewWidth, setPreviewWidth] = useState(project.remake ? 28.08 : 39);
  const boardRef = useRef<HTMLElement>(null);
  const dragDivider = useRef<{ start: number; width: number } | undefined>(undefined);
  const [autoAssemble, setAutoAssemble] = useState<number | null>(null);
  const batchRunning = useRef(false);
  const dialogRef = useRef<HTMLDialogElement>(null);
  const assemblyStart = useRef(false);
  const submitIds = useRef(new Set<string>());
  const preparedReferencePreviews = useRef(new Set<string>());
  const whitePreparations = useRef(new Map<string, Promise<string>>());
  const updateRef = useRef(onUpdate);
  useEffect(() => { updateRef.current = onUpdate; }, [onUpdate]);
  useEffect(() => {
    if (productionDialog && !dialogRef.current?.open) dialogRef.current?.showModal();
  }, [productionDialog]);

  const kind = document === "shots" ? "镜头" : assetKind;
  const remakeAssets = document === "assets" && Boolean(project.remake);
  const projectLibrary = useMemo(() => document === "assets" ? collectRemakeLibrary(project) : undefined, [project, document]);
  const mediaType = document === "shots" ? "video" : "image";
  const operation = document === "shots" ? "video_generation" : "text_to_image";
  const remakeShots = Boolean(project.remake && document === "shots");
  const motionProviderId = motionProviders.find(item => item.value === project.remake?.motionProviderId)?.value ?? motionProviders[0]?.value;
  useEffect(() => {
    if (!remakeShots) return;
    let active = true;
    function load() {
      void providerSettingsClient.listProviderConnections().then(providers => {
        if (active) setMotionProviders(providers.filter(item => item.adapterId === MEDIAKIT_ADAPTER_ID && item.enabled && !item.paused)
          .map(item => ({ value: item.id, label: item.displayName })));
      }).catch(() => { if (active) setMotionProviders([]); });
    }
    load();
    const unsubscribe = subscribeProviderCatalogChanged(load);
    return () => { active = false; unsubscribe(); };
  }, [remakeShots]);
  const sourceReferenceMode = document === "shots" && project.remake && project.remake.generationMode !== "ordinary";
  const activeOptions = models.filter(document === "shots" ? (option => isVideoGenerationModel(option) &&
    (!sourceReferenceMode || !!shortDramaRestyleMode(option, Boolean(project.preferences.ratio)))) : isImageGenerationModel);
  const modelKey = project.productionModels?.[mediaType];
  const boundModel = activeOptions.find(model => dramaModelKey(model) === modelKey);
  const unavailableRemakeModel = remakeShots && Boolean(modelKey) && !boundModel;
  const selected = unavailableRemakeModel ? undefined : boundModel
    ?? activeOptions.find(model => document === "shots" ? isSeedance25VideoModel(model.remoteModelId) : model.operations.includes(operation))
    ?? activeOptions[0];
  const episodes = dramaEpisodes(project.docs.script ?? "");
  const currentEpisode = episodes.find(item => item.number === episode);
  const episodeNumber = currentEpisode?.number ?? 1;
  const episodeBusy = document === "shots" && autoAssemble === episodeNumber;
  const remakeEpisode = project.remake?.episodes[episodeNumber - 1];
  const planOf = (number: number) => project.episodePlans?.[number] ?? (number === 1 ? project.docs.shots : "") ?? "";
  const body = document === "shots" ? planOf(episodeNumber) : project.docs.assets ?? "";
  const definitions = productionDefinitions(body, episodeNumber).filter(item => document === "shots" ? item.kind === "镜头" : item.kind !== "镜头");
  const visible = definitions.filter(item => item.kind === kind && (item.name + item.prompt).includes(query.trim()));
  const pending = Object.entries(project.production ?? {}).flatMap(([id, item]) => item.taskId ? [[id, item.taskId] as const] : []);
  const pendingKey = JSON.stringify(pending);
  const stagedReferenceKey = JSON.stringify(Object.entries(project.production ?? {}).flatMap(([id, item]) =>
    isRemakeReferenceKey(id) && !item.taskId && item.referenceRequest ? [[id, item.referenceRequest] as const] : []));
  const whitePreparationKey = JSON.stringify(Object.entries(project.production ?? {}).flatMap(([id, item]) =>
    isRemakeWhiteKey(id) && item.reference?.kind === "local_result" && !item.referencePreviewPath && !item.error
      ? [[id, item.reference] as const] : []));
  const canvasId = `short-drama-${project.id}`;
  const assemblyScope = document === "shots" && !currentEpisode ? 0 : episodeNumber;
  const episodeAssembly = (number: number) => project.episodeAssemblies?.[number] ?? (number === 1 ? project.assembly : undefined);
  const assembly = assemblyScope === 0 ? project.seriesAssembly : episodeAssembly(assemblyScope);
  const assemblyId = assembly && !assembly.path && !assembly.error ? assembly.id : undefined;
  const allShotsReady = document === "shots" && definitions.length > 0 && definitions.every(item =>
    project.production?.[item.id]?.reference?.mediaType === "video" && !project.production[item.id]?.taskId);
  const assets = productionDefinitions(project.docs.assets ?? "");
  const missingVisuals = assets.some(item => item.kind === "角色" && !project.production?.[item.id]?.reference);
  const focusedShot = document === "shots" ? definitions.find(item => item.id === activeShot) ?? definitions[0] : undefined;
  const focusedMedia = focusedShot ? project.production?.[focusedShot.id] : undefined;
  const focusedReferenceKind = focusedMedia?.remakeReferenceKind;
  const focusedReferenceKey = focusedShot && focusedReferenceKind ? remakeReferenceKey(focusedShot.id, focusedReferenceKind) : "";
  const focusedReference = focusedReferenceKey ? project.production?.[focusedReferenceKey] : undefined;
  const finishingWhite = focusedReferenceKind === "white" && focusedReference?.reference?.kind === "local_result" && !focusedReference.referencePreviewPath;
  const referencePath = !finishingWhite && (focusedReference?.referencePreviewPath ?? focusedReference?.reference?.path);
  const referencePreviewSrc = referencePath ? toMediaSrc(referencePath) : !finishingWhite && focusedReference?.reference && toolMediaSrc(focusedReference.reference);
  const referenceTool = shotSelectionMode === "motion" || shotSelectionMode === "white" ? shotSelectionMode : undefined;
  const selectableShots = referenceTool ? definitions.filter(item => {
    const reference = project.production?.[remakeReferenceKey(item.id, referenceTool)];
    return remakeEpisode?.ranges?.some(range => range.label === item.name) && !reference?.taskId && !reference?.referenceRequest && !reference?.reference
      && !submitting.has(remakeReferenceKey(item.id, referenceTool));
  }) : definitions;
  const originalRange = focusedShot && remakeEpisode?.ranges?.find(entry => entry.label === focusedShot.name);
  const originalMedia = originalRange ? focusedMedia?.remakeSource ?? remakeEpisode?.analysisPreview ?? remakeEpisode?.reference : undefined;
  const originalSrc = originalMedia && toolMediaSrc(originalMedia);
  const originalOffset = focusedMedia?.remakeSource ? 0 : originalRange?.start ?? 0;
  const originalEnd = originalRange ? originalOffset + originalRange.end - originalRange.start : undefined;
  const sampleId = (id: string) => `sample:${id}`;
  const focusedSample = focusedShot ? project.production?.[sampleId(focusedShot.id)] : undefined;
  const previewMedia = showSample ? focusedSample : focusedMedia;
  const plannedSeconds = focusedShot ? shotDuration(focusedShot.prompt) : undefined;
  const shotParts = focusedShot ? shotBeats(focusedShot.prompt) : [];
  const inlineReferences = focusedMedia?.inlineReferences ?? {};
  const referenceKey = (reference: CreateReference) => JSON.stringify(referenceTargetOf(reference));
  const assetCandidates = [...new Map([
    ...focusedMedia?.inputs ?? [],
    ...Object.values(inlineReferences),
    ...(project.libraryAssets ?? []).filter(reference => reference.mediaType === "image"),
    ...assets.flatMap(item => [item.id, ...(project.characterLooks?.[item.id] ?? []).map(look => look.id)]
      .flatMap(id => {
        const reference = project.production?.[id]?.reference;
        return reference?.mediaType === "image" ? [reference] : [];
      })),
  ].map(reference => [referenceKey(reference), reference])).values()];
  const videoCapabilities = document === "shots" && selected
    ? modelParameterCapabilities(selected.operationSchema, operation, selected.remoteModelId) : [];
  const videoDuration = videoCapabilities.find(field => field.key === "duration");
  const videoResolution = videoCapabilities.find(field => field.key === "resolution");
  const resolutionChoice = selected && (resolutionChoices[dramaModelKey(selected)] ?? videoResolution?.defaultValue);
  const durationOptions = videoDuration?.options.length
    ? videoDuration.options.map(option => Number(option.value)).filter(value => Number.isFinite(value) && value > 0)
    : videoDuration ? Array.from({ length: Math.max(0, Math.min(30, videoDuration.maximum ?? 30) - Math.ceil(videoDuration.minimum ?? 4) + 1) },
      (_, index) => Math.ceil(videoDuration.minimum ?? 4) + index) : [];
  const durationValues = plannedSeconds === undefined || durationOptions.includes(plannedSeconds)
    ? durationOptions : [...durationOptions, plannedSeconds].sort((a, b) => a - b);
  const episodeAssetText = `${currentEpisode?.text ?? ""}\n${body}`;
  const boardAssets = assets.filter(item =>
    !assetTag && (!assetGroup || item.kind === assetGroup) && (!episodeAssetsOnly || episodeAssetText.includes(item.name)));
  const referenceAssets = project.remake && document === "shots" && assetPanel && !assetGroup
    ? Object.entries(project.production ?? {}).flatMap(([id, { reference, referencePreviewPath }]) => {
      if (!isRemakeReferenceKey(id) || !reference || reference.mediaType !== "video") return [];
      const kind = isRemakeWhiteKey(id) ? "white" : "motion";
      const shotIndex = definitions.findIndex(shot => remakeReferenceKey(shot.id, kind) === id);
      if (episodeAssetsOnly && shotIndex < 0) return [];
      if (kind === "white" && reference.kind === "local_result" && !referencePreviewPath) return [];
      const shot = definitions[shotIndex];
      const range = shot && remakeEpisode?.ranges?.find(item => item.label === shot.name);
      const seconds = range ? range.end - range.start : shot ? shotDuration(shot.prompt) : undefined;
      const name = shotIndex < 0 ? reference.name : `第${episodeNumber}集 | 片段${String(shotIndex + 1).padStart(2, "0")} | ${kind === "white" ? "白模" : remakeReferenceLabels.motion}`;
      const normalizedQuery = assetQuery.trim().toLowerCase();
      return `${name} ${reference.name}`.toLowerCase().includes(normalizedQuery)
        ? [{ id, kind, name, seconds, path: referencePreviewPath ?? reference.path }] : [];
    }) : [];
  const character = assets.find(item => item.kind === "角色" && item.id === lookCharacter);
  const looks = character ? project.characterLooks?.[character.id] ?? [] : [];
  const timelineInputs = definitions.flatMap(item => {
    const reference = project.production?.[item.id]?.reference;
    if (reference?.mediaType !== "video") return [];
    return [{ key: item.id, edgeId: item.id, name: item.name, nodeType: "video" as const,
      previewUrl: toolMediaSrc(reference) ?? null, target: referenceTargetOf(reference) }];
  });
  const soundtrack = project.episodeSoundtracks?.[episodeNumber];
  const scoreAssets = project.episodeScoreAssets?.[episodeNumber] ?? (soundtrack ? [soundtrack] : []);
  const episodePending = pendingScore?.episode === episodeNumber ? pendingScore : undefined;
  const seedAudioModels = models.filter(model => model.operations.includes("speech_generation") &&
    speechRequestProfile(model.operationSchema) === ATLAS_SEED_AUDIO_PROFILE);
  const soundtrackDraft: SoundtrackComposerDraft = soundtrackDrafts[episodeNumber] ?? {
    description: "", sampleRate: soundtrack?.sampleRate ?? 44100, references: [],
    model: seedAudioModels.length ? "seedAudio" : "standard",
  };
  const savedTimeline = project.episodeTimelines?.[episodeNumber];
  const timelineAvailable = !!(savedTimeline?.clips?.length || timelineInputs.length);
  function changeScoreAssets(apply: (assets: readonly DramaSoundtrack[]) => readonly DramaSoundtrack[]) {
    onUpdate(current => {
      const legacy = current.episodeSoundtracks?.[episodeNumber];
      const assets = current.episodeScoreAssets?.[episodeNumber] ?? (legacy ? [legacy] : []);
      return { ...current, episodeScoreAssets: { ...current.episodeScoreAssets, [episodeNumber]: apply(assets) } };
    });
  }

  async function makeSoundtrack(draft: SoundtrackComposerDraft, offset = soundtrackPosition.current) {
    if (soundtrackWorking.current || !timelineAvailable) return;
    soundtrackWorking.current = true;
    setSoundtrackMode(undefined);
    const { description, sampleRate, references, model, modelKey } = draft;
    const seedModel = modelKey ? seedAudioModels.find(option => dramaModelKey(option) === modelKey) : seedAudioModels[0];
    const frozenKey = model === "seedAudio" && seedModel ? dramaModelKey(seedModel) : modelKey;
    const request = { episode: episodeNumber, offset, draft: { ...draft, modelKey: frozenKey } };
    setPendingScore(request);
    try {
      if (model === "seedAudio" && !seedModel) throw new Error("当前配乐模型不可用，请重新选择供应商。");
      const beatAnchors = (title: string) => {
        let elapsed = 0;
        const entry = definitions.find(item => item.name === title);
        return entry ? shotBeats(entry.prompt).slice(0, -1).flatMap(part => {
          elapsed += part.seconds ?? 0;
          return part.seconds ? [elapsed] : [];
        }) : [];
      };
      let pictures: SoundtrackPicture[];
      if (savedTimeline?.clips?.length) {
        pictures = clipTimelineLayout(savedTimeline.clips).map(({ clip, start, end }) => ({
          target: clip.target, start, end, sourceStart: clip.start, sourceEnd: clip.end, beats: beatAnchors(clip.name),
        }));
      } else {
        let offset = 0;
        pictures = [];
        for (const input of timelineInputs) {
          const probe = await videoPreparationClient.probe(input.target);
          const end = offset + probe.durationSeconds;
          pictures.push({ target: input.target, start: offset, end, sourceStart: 0, sourceEnd: probe.durationSeconds, beats: beatAnchors(input.name) });
          offset = end;
        }
      }
      const signal = AbortSignal.timeout(180_000);
      const measured = await analyzeSoundtrack(pictures, pictures.at(-1)?.end ?? 0, signal);
      const { analysis, tempo } = await applySoundtrackReferences(measured, references, signal);
      const result = model === "seedAudio" && seedModel
        ? await generateSeedAudioScore({ model: seedModel, canvasId, episode: episodeNumber, description, sampleRate, references, analysis })
        : await generateDramaSoundtrack(description, sampleRate, analysis, tempo);
      changeScoreAssets(assets => [...assets, { ...result, ...(frozenKey ? { modelKey: frozenKey } : {}),
        name: "生成音频", description, references, autoAt: offset }]);
      setPendingScore(undefined);
    } catch (error) { setPendingScore({ ...request, error: backendErrorMessage(error) }); }
    finally { soundtrackWorking.current = false; }
  }

  async function openProjectDirector(number: number, prompt: string) {
    await openShortDramaDirector(project.id, number, `${project.title} · 第 ${number} 集导演台`, prompt);
    if (project.remake && !project.directorEpisodes?.includes(number)) {
      onUpdate(current => ({ ...current, directorEpisodes: [...new Set([...(current.directorEpisodes ?? []), number])] }));
    }
  }

  async function openDirector() {
    if (directorOpening) return;
    setDirectorOpening(true);
    try { await openProjectDirector(episodeNumber, focusedShot ? `${focusedShot.name}\n${focusedShot.prompt}` : currentEpisode?.text ?? ""); }
    catch (error) { setIssue(backendErrorMessage(error)); }
    finally { setDirectorOpening(false); }
  }

  function setModelKey(key: string) {
    onUpdate(current => ({ ...current, productionModels: { ...current.productionModels, [mediaType]: key } }));
  }

  function saveCharacterLook(characterId: string) {
    const name = lookName.trim();
    if (!name || looks.some(item => item.name === name && item.id !== lookEditing)) return;
    const value = { id: lookEditing ?? `look:${crypto.randomUUID()}`, name, description: lookDescription.trim() };
    onUpdate(current => {
      const previous = current.characterLooks?.[characterId] ?? [];
      return { ...current, characterLooks: { ...current.characterLooks, [characterId]: lookEditing
        ? previous.map(item => item.id === lookEditing ? value : item) : [...previous, value] } };
    });
    setLookName(""); setLookDescription(""); setLookEditing(null);
  }

  function updateAssembly(value: DramaAssembly, match?: string) {
    updateRef.current(current => {
      const previous = assemblyScope === 0 ? current.seriesAssembly
        : current.episodeAssemblies?.[assemblyScope] ?? (assemblyScope === 1 ? current.assembly : undefined);
      if (match && previous?.id !== match) return current;
      return assemblyScope === 0 ? { ...current, seriesAssembly: value }
        : { ...current, episodeAssemblies: { ...current.episodeAssemblies, [assemblyScope]: value } };
    });
  }

  function rememberPlan(current: DramaProject, text: string) {
    const history = current.episodePlanHistory?.[episodeNumber] ?? [];
    if (!text.trim() || history[0]?.text === text) return current;
    return { ...current, episodePlanHistory: { ...current.episodePlanHistory,
      [episodeNumber]: [{ id: crypto.randomUUID(), text, time: Date.now() }, ...history].slice(0, 30) } };
  }

  function updatePlan(value: string, remember = true) {
    updateRef.current(current => {
      if (document === "assets") return { ...current, docs: { ...current.docs, assets: value } };
      const before = current.episodePlans?.[episodeNumber] ?? (episodeNumber === 1 ? current.docs.shots : "") ?? "";
      const snapshot = remember && before !== value ? rememberPlan(current, before) : current;
      return { ...snapshot, episodePlans: { ...snapshot.episodePlans, [episodeNumber]: value } };
    });
  }

  function updateMedia(id: string, apply: (previous: ProductionMedia) => ProductionMedia) {
    updateRef.current(current => ({ ...current, production: { ...current.production, [id]: apply(current.production?.[id] ?? {}) } }));
  }

  function chooseRemakeReference(shotId: string, value: "original" | RemakeReferenceKind) {
    updateMedia(shotId, ({ remakeReferenceKind: _previous, ...saved }) =>
      value === "original" ? saved : { ...saved, remakeReferenceKind: value });
  }

  function ensureWhiteReference(key: string, reference: CreateReference) {
    const identity = key + ":" + reference.generationTaskId + ":" + reference.resultIndex;
    const existing = whitePreparations.current.get(identity);
    if (existing) return existing;
    const task = finishWhiteModelReference(reference).then(path => {
      updateMedia(key, previous => {
        if (previous.reference?.generationTaskId !== reference.generationTaskId) return previous;
        const { error: _error, ...saved } = previous;
        return { ...saved, referencePreviewPath: path };
      });
      return path;
    }).catch(failure => {
      updateMedia(key, previous => previous.reference?.generationTaskId === reference.generationTaskId
        ? { ...previous, error: backendErrorMessage(failure) } : previous);
      throw failure;
    }).finally(() => { whitePreparations.current.delete(identity); });
    whitePreparations.current.set(identity, task);
    return task;
  }

  useEffect(() => {
    for (const [key, reference] of JSON.parse(whitePreparationKey) as [string, CreateReference][]) {
      void ensureWhiteReference(key, reference).catch(() => undefined);
    }
  }, [whitePreparationKey]);

  async function importRemakeReference(shot: ProductionDefinition, kind: RemakeReferenceKind) {
    try {
      const [path] = await pickLocalMediaFiles(["video"], { multiple: false });
      if (!path) return;
      const reference: CreateReference = { path, kind: "local_file", mediaType: "video", name: path.split(/[\\/]/).at(-1) || remakeReferenceLabels[kind] };
      const probe = await videoPreparationClient.probe(referenceTargetOf(reference));
      if (!probe.width || !probe.height) throw new Error("所选文件没有可用的视频画面。");
      updateMedia(remakeReferenceKey(shot.id, kind), previous => previous.taskId || previous.referenceRequest ? previous : { reference });
      chooseRemakeReference(shot.id, kind);
      setSourcePreview("reference");
    } catch (failure) { setIssue(backendErrorMessage(failure)); }
  }

  async function generateRemakeReference(item: ProductionDefinition, kind: RemakeReferenceKind) {
    const key = remakeReferenceKey(item.id, kind);
    const old = project.production?.[key];
    const sourceEpisode = project.remake?.episodes[(item.episode ?? episodeNumber) - 1];
    const range = sourceEpisode?.ranges?.find(entry => entry.label === item.name);
    if (submitIds.current.has(key) || old?.taskId || old?.referenceRequest || old?.reference || !sourceEpisode || !range) return;
    submitIds.current.add(key);
    setSubmitting(new Set(submitIds.current));
    let requestId: string | undefined;
    try {
      const source = project.production?.[item.id]?.remakeSource ?? await prepareRemakeClip(sourceEpisode, range);
      const identity = crypto.randomUUID();
      requestId = identity;
      flushSync(() => {
        updateMedia(item.id, previous => ({ ...previous, remakeSource: source, remakeReferenceKind: kind }));
        updateMedia(key, ({ error: _error, ...previous }) => ({ ...previous, referenceRequest: { id: identity, startedAt: Date.now() } }));
      });
      const taskId = await startRemakeReference(kind, source, canvasId, identity, `第 ${item.episode ?? episodeNumber} 集 · ${item.name} · ${remakeReferenceLabels[kind]}`,
        motionProviderId, selected);
      updateMedia(key, ({ referenceRequest: _request, ...previous }) => ({ ...previous, taskId }));
    } catch (failure) {
      if (requestId) {
        try {
          const taskId = await findRemakeTaskId(canvasId, requestId);
          if (taskId) {
            updateMedia(key, ({ referenceRequest: _request, ...previous }) => ({ ...previous, taskId }));
            return;
          }
        } catch { return; } // A restored view will reconcile this request before allowing a new one.
      }
      updateMedia(key, ({ referenceRequest: _request, ...previous }) => ({ ...previous, error: backendErrorMessage(failure) }));
    } finally {
      submitIds.current.delete(key);
      setSubmitting(new Set(submitIds.current));
    }
  }

  async function generateRemakeReferences(items: ProductionDefinition[], kind: RemakeReferenceKind) {
    if (batchRunning.current) return;
    if (kind === "motion" && !motionProviderId) {
      setIssue("动作捕捉需要启用火山 AI MediaKit 供应商。");
      return;
    }
    if (kind === "white" && (!selected || !shortDramaRestyleMode(selected, false))) {
      setIssue("请选择支持视频参考的成片模型生成白模，或导入已有的白模视频。");
      return;
    }
    batchRunning.current = true;
    setBatch(true);
    setIssue("");
    setPreviewShots(null);
    setActiveShot(items[0]?.id ?? "");
    setSourcePreview("reference");
    try {
      for (let offset = 0; offset < items.length; offset += 3) {
        await Promise.all(items.slice(offset, offset + 3).map(item => generateRemakeReference(item, kind)));
      }
    } finally {
      batchRunning.current = false;
      setBatch(false);
    }
  }

  useEffect(() => {
    const requests = JSON.parse(stagedReferenceKey) as [string, NonNullable<ProductionMedia["referenceRequest"]>][];
    if (!requests.length) return;
    let active = true;
    let timer: number | undefined;
    async function recover() {
      await Promise.allSettled(requests.map(async ([id, request]) => {
        if (submitIds.current.has(id)) return;
        const taskId = await findRemakeTaskId(canvasId, request.id);
        if (!active || !taskId && Date.now() - request.startedAt < 20_000) return;
        updateMedia(id, previous => {
          if (previous.referenceRequest?.id !== request.id) return previous;
          const { referenceRequest: _request, ...saved } = previous;
          return taskId ? { ...saved, taskId } : { ...saved, error: "未查到这次参考视频的任务回执，请核对生成记录后重试。" };
        });
      }));
      if (active) timer = window.setTimeout(() => void recover(), 2000);
    }
    void recover();
    return () => { active = false; window.clearTimeout(timer); };
  }, [canvasId, stagedReferenceKey]);

  const assetPreviewMedia = assetPreview && project.production?.[assetPreview.id];
  const assetPreviewSrc = assetPreviewMedia?.referencePreviewPath ? toMediaSrc(assetPreviewMedia.referencePreviewPath)
    : assetPreviewMedia?.reference && toolMediaSrc(assetPreviewMedia.reference);
  const motionPreviewId = productionDialog === "preview" && assetPreview && !isRemakeWhiteKey(assetPreview.id)
    ? assetPreview.id : sourcePreview === "reference" && focusedReferenceKind === "motion" ? focusedReferenceKey : "";
  const motionPreviewMedia = project.production?.[motionPreviewId];
  useEffect(() => {
    const reference = motionPreviewMedia?.reference;
    if (!motionPreviewId || !reference || motionPreviewMedia.referencePreviewPath) return;
    const previewKey = motionPreviewId + (reference.path ?? "");
    if (preparedReferencePreviews.current.has(previewKey)) return;
    preparedReferencePreviews.current.add(previewKey);
    void remakeReferencePreview(reference).then(path => {
      if (path) updateMedia(motionPreviewId, previous => previous.reference?.path === reference.path
        ? { ...previous, referencePreviewPath: path } : previous);
    }).catch(failure => setIssue(backendErrorMessage(failure)));
  }, [motionPreviewId, motionPreviewMedia]);

  useEffect(() => {
    const jobs = JSON.parse(pendingKey) as [string, string][];
    if (!jobs.length) return;
    let active = true;
    let timer: number | undefined;
    async function check() {
      const results = await Promise.allSettled(jobs.map(async ([id, taskId]) => ({ id, taskId, progress: await generationClient.getProgress(taskId) })));
      if (!active) return;
      let waiting = false;
      const finished: { id: string; taskId: string; path?: string; resultIndex?: number; name?: string | null; error?: string }[] = [];
      for (const result of results) {
        if (result.status === "rejected") { waiting = true; continue; }
        const { id, taskId, progress } = result.value;
        if (isLiveStatus(progress.summary.status) || progress.results.some(item => item.saveStatus === "pending" || item.saveStatus === "writing")) {
          waiting = true; continue;
        }
        const output = progress.results.find(item => item.finalPath && (!isRemakeReferenceKey(id) || item.mediaType === "video"));
        const path = output?.finalPath;
        finished.push(path && output ? { id, taskId, path, resultIndex: output.resultIndex, name: progress.summary.outputName ?? null } : { id, taskId, error: progress.finalError
          ? backendErrorMessage(progress.finalError) : "任务已结束，但没有保存可用的产物。" });
      }
      if (finished.length) updateRef.current(current => {
        const production = { ...current.production };
        for (const { id, taskId, path, resultIndex, name, error } of finished) {
          const previous = production[id];
          if (previous?.taskId !== taskId) continue;
          const { taskId: _task, error: _error, referencePreviewPath, ...saved } = previous;
          const referenceJob = isRemakeReferenceKey(id) && resultIndex !== undefined;
          if (path) production[id] = {
            ...saved,
            reference: { ...(referenceJob ? { kind: "local_result", generationTaskId: taskId, resultIndex } : { kind: "local_file" }),
              path, name: name || id.replace(/^sample:/, "").split(":").slice(1).join(":"),
              mediaType: referenceJob || /^(?:sample:)?镜头:/.test(id) ? "video" : "image" },
            variants: saved.reference ? [saved.reference, ...saved.variants ?? []].slice(0, 12) : saved.variants ?? [],
          };
          else production[id] = { ...saved, ...(referencePreviewPath ? { referencePreviewPath } : {}), error: error || "生成失败。" };
        }
        return { ...current, production };
      });
      if (waiting && !finished.length) timer = window.setTimeout(() => void check(), 2000);
    }
    void check();
    return () => { active = false; window.clearTimeout(timer); };
  }, [pendingKey]);

  useEffect(() => {
    if (!assemblyId) return;
    let active = true;
    let missing = 0;
    let timer: number | undefined;
    const poll = async () => {
      try {
        const job = (await clipRenderClient.list(canvasId)).find(item => item.id === assemblyId);
        if (!active) return;
        if (job && !clipJobActive(job)) {
          updateAssembly(job.outputPath ? { id: assemblyId, path: job.outputPath }
            : { id: assemblyId, error: job.error || "没有保存可用的成片。" }, assemblyId);
          return;
        }
        if (!job && ++missing >= 5) {
          updateAssembly({ id: assemblyId, error: "未找到本次合成的任务回执。" }, assemblyId);
          return;
        }
      } catch { /* UI only reads job status here. */ }
      if (active) timer = window.setTimeout(() => void poll(), 2000);
    };
    void poll();
    return () => { active = false; window.clearTimeout(timer); };
  }, [assemblyId, canvasId, assemblyScope]);

  async function renderClips(items: { name: string; reference: CreateReference }[], name: string) {
    if (!items.length || assemblyId || assemblyStart.current) return;
    assemblyStart.current = true;
    setAssembling(true);
    setIssue("");
    const id = crypto.randomUUID();
    try {
      if (!project.remake && items.length > 60) throw new Error("一次最多可合成 60 段视频。");
      const clips: ClipEdit[] = [];
      let sourceRatio: string | undefined;
      for (const item of items) {
        const target = referenceTargetOf(item.reference);
        const source = await videoPreparationClient.probe(target);
        if (project.remake) sourceRatio ??= nearestToolRatio(source, dramaRatios);
        clips.push({ target, sourceIdentity: source.sourceIdentity, name: item.name, start: 0, end: source.durationSeconds, volume: 1, fade: false, caption: "" });
      }
      if (!project.remake && clips.reduce((seconds, clip) => seconds + clip.end, 0) > 300) throw new Error("本次合成超过 300 秒，请缩短片段或分批导出。");
      const job = await clipRenderClient.start({
        requestId: id, canvasId, sourceNodeId: id, name,
        params: { aspectRatio: project.preferences.ratio || sourceRatio || "16:9", durationSeconds: 0, resolution: "720P" },
        clips, planner: null, settings: { ...DEFAULT_CLIP_SETTINGS, localOnly: true },
        shortDramaAssembly: Boolean(project.remake),
      });
      updateAssembly({ id: job.id });
    } catch (failure) {
      setIssue(backendErrorMessage(failure));
    } finally {
      setAssembling(false);
      assemblyStart.current = false;
    }
  }

  async function assemble() {
    if (!allShotsReady) return;
    const items = definitions.flatMap(item => {
      const reference = project.production?.[item.id]?.reference;
      return reference?.mediaType === "video" ? [{ name: item.name, reference }] : [];
    });
    await renderClips(items, `${project.title} · 第 ${episodeNumber} 集`);
  }

  function renderSeries() {
    const items = episodes.flatMap(item => {
      const path = episodeAssembly(item.number)?.path;
      const name = `第 ${item.number} 集`;
      return path ? [{ name, reference: { kind: "local_file" as const, mediaType: "video" as const, name, path } }] : [];
    });
    if (items.length === episodes.length) void renderClips(items, `${project.title} · 全集`);
  }

  async function exportVideo(path: string, label: string) {
    try {
      const { save } = await import("@tauri-apps/plugin-dialog");
      const name = `${project.title} ${label}`.replace(/[<>:"/\\|?*]/g, "_");
      const extension = path.match(/\.([a-z\d]{2,5})$/i)?.[1]?.toLowerCase() || "mp4";
      const destination = await save({ defaultPath: `${name}.${extension}`, filters: [{ name: extension.toUpperCase(), extensions: [extension] }] });
      if (destination && destination !== path) await (await import("@tauri-apps/plugin-fs")).copyFile(path, destination);
    } catch (failure) { setIssue(backendErrorMessage(failure)); }
  }

  useEffect(() => {
    if (document !== "shots" || !currentEpisode || autoAssemble !== episodeNumber || batch || submitting.size) return;
    if (allShotsReady && !assemblyId && !assembling) {
      setAutoAssemble(null);
      void assemble();
    } else if (definitions.some(item => project.production?.[item.id]?.error)) {
      setAutoAssemble(null);
      setIssue("有片段未能生成。处理片段上的错误后可以继续生成本集。");
    }
  }, [allShotsReady, assemblyId, assembling, autoAssemble, batch, currentEpisode, definitions, document, episodeNumber, project.production, submitting]);

  async function generate(item: ProductionDefinition, onlyMissing = false, sample = false, baseReference?: CreateReference) {
    const id = sample ? sampleId(item.id) : item.id;
    const model = sample && selected && isSeedance25VideoModel(selected.remoteModelId)
      ? activeOptions.find(option => option.providerConnectionId === selected.providerConnectionId &&
        isSeedance25VideoModel(option.remoteModelId) && option.remoteModelId.toLowerCase().includes("flash")) ?? selected
      : selected;
    if (!model || submitIds.current.has(id) || project.production?.[id]?.taskId ||
      (onlyMissing && project.production?.[id]?.reference)) return;
    submitIds.current.add(id);
    setIssue("");
    setSubmitting(new Set(submitIds.current));
    let clientTaskId: string | undefined;
    try {
      const media = project.production?.[item.id];
      const sourceEpisode = mediaType === "video" ? project.remake?.episodes[(item.episode ?? episodeNumber) - 1] : undefined;
      const range = sourceReferenceMode && sourceEpisode?.ranges?.find(entry => entry.label === item.name);
      const referenceKind = sourceReferenceMode && media?.remakeReferenceKind;
      const derivedKey = referenceKind ? remakeReferenceKey(item.id, referenceKind) : "";
      const derivedMedia = derivedKey ? project.production?.[derivedKey] : undefined;
      let derivedReference = derivedMedia?.reference;
      if (referenceKind && !derivedReference) throw new Error(`请先完成${remakeReferenceLabels[referenceKind]}，或为当前片段选择原片参考。`);
      if (referenceKind === "white" && derivedReference?.kind === "local_result") {
        const path = derivedMedia?.referencePreviewPath ?? await ensureWhiteReference(derivedKey, derivedReference);
        derivedReference = { kind: "local_file", path, mediaType: "video", name: derivedReference.name };
      }
      const remakeTaskType = range || derivedReference ? shortDramaRestyleMode(model, Boolean(derivedReference || sample || project.preferences.ratio)) : undefined;
      if ((range || derivedReference) && !remakeTaskType) throw new Error("所选模型无法使用当前的视频参考，请更换模型。");
      const storedSource = project.production?.[id]?.remakeSource;
      const remakeSource = derivedReference ?? (range && sourceEpisode ? storedSource ?? await prepareRemakeClip(sourceEpisode, sample
        ? { ...range, end: Math.min(range.start + 5, range.end) } : range) : undefined);
      if (remakeSource && !derivedReference && !storedSource) updateMedia(id, previous => ({ ...previous, remakeSource }));
      const assetInputs = mediaType === "image" ? (baseReference ? [baseReference] : media?.inputs ?? []) : [];
      if (mediaType === "image" && assetInputs.length > 0 && !model.operations.includes("image_to_image")) {
        throw new Error("当前模型未启用图生图。请更换模型或移除参考图。");
      }
      if (mediaType === "image" && assetInputs.length === 0 && !model.operations.includes("text_to_image")) {
        throw new Error("当前模型需要参考图。请添加参考图或选择支持文生图的模型。");
      }
      const taskOperation = assetInputs.length ? "image_to_image" : operation;
      const capabilities = modelParameterCapabilities(model.operationSchema, taskOperation, model.remoteModelId);
      const ratio = capabilities.find(field => ["ratio", "aspect_ratio", "aspectRatio"].includes(field.key));
      const ratioOptions = ratio?.options.length ? ratio.options.map(field => String(field.value)) : dramaRatios;
      const sourceRatio = sourceEpisode?.probe && nearestToolRatio(sourceEpisode.probe, ratioOptions);
      const chosenRatio = project.preferences.ratio || sourceRatio || "16:9";
      const values: Record<string, ModelParameterValue> = {};
      if (range && project.preferences.ratio && (!ratio || ratio.options.length && !ratio.options.some(field => field.value === chosenRatio))) {
        throw new Error("所选模型不支持该画面比例，请选择其他比例或跟随原片。");
      }
      if (ratio && (!ratio.options.length || ratio.options.some(field => field.value === chosenRatio))) values[ratio.key] = chosenRatio;
      const resolution = resolutionChoices[dramaModelKey(model)];
      if (resolution !== undefined && capabilities.some(field => field.key === "resolution" &&
        field.options.some(option => option.value === resolution))) values["resolution"] = resolution;
      const duration = capabilities.find(field => field.key === "duration");
      const seconds = mediaType === "video" ? sample ? 5 : shotDuration(item.prompt) : undefined;
      if (duration && seconds !== undefined) {
        const supported = duration.options.map(option => Number(option.value)).filter(value => Number.isFinite(value) && value >= seconds);
        const maximum = duration.maximum ?? 30;
        const actual = duration.options.length ? Math.min(...supported) : Math.max(duration.minimum ?? 4, Math.ceil(seconds));
        if (!Number.isFinite(actual) || actual > maximum) throw new Error(`所选模型不支持 ${seconds} 秒片段。请选择支持该时长的模型，或重新规划分镜。`);
        const option = duration.options.find(entry => Number(entry.value) === actual);
        values[duration.key] = option?.value ?? actual;
      }
      const mentionedIds = mediaType === "video" ? shotAssetIds(item.prompt) : [];
      const mentioned = mentionedIds.map(key => {
        const reference = media?.inlineReferences?.[key];
        if (!reference) throw new Error("正文里有无法读取的资产引用，请删除该引用后重新插入。");
        return reference;
      });
      const explicitReferences = mediaType === "image" ? assetInputs : [...mentioned, ...media?.inputs ?? []];
      const inferredReferences = useAssets && mediaType === "video" ? assets.flatMap(asset => {
        if (!item.prompt.includes(asset.name) && !item.name.includes(asset.name)) return [];
        const looks = project.characterLooks?.[asset.id] ?? [];
        const match = looks.find(look => item.prompt.includes(`${asset.name}·${look.name}`) || item.name.includes(`${asset.name}·${look.name}`));
        const look = match && project.production?.[match.id]?.reference;
        const reference = look || project.production?.[asset.id]?.reference;
        return reference?.mediaType === "image" ? [{ name: match && look ? `${asset.name}·${match.name}` : asset.name, reference }] : [];
      }) : [];
      const unique = new Map<string, { name: string; reference: CreateReference }>();
      for (const entry of [...explicitReferences.map(reference => ({ name: reference.name, reference })), ...inferredReferences]) {
        const key = referenceKey(entry.reference);
        if (!unique.has(key)) unique.set(key, entry);
      }
      if (new Set(explicitReferences.map(referenceKey)).size > 6) throw new Error("片段最多引用 6 张不同的参考图。请从正文或参考图中移除多余素材。");
      const references = [...unique.values()].slice(0, 6);
      const submittedText = mediaType === "video" ? compileShotMentions(timedShotPrompt(item.prompt, sample ? 5 : undefined), key => {
        const source = media?.inlineReferences?.[key];
        const index = source ? references.findIndex(entry => referenceKey(entry.reference) === referenceKey(source)) : -1;
        return index < 0 ? undefined : index + 1;
      }) : item.prompt;
      const parameters = buildSubmitParameters(capabilities, values, Boolean(remakeSource) || references.length > 0);
      const mediaReferences = references.map(({ name, reference }) => ({ ...reference, name }));
      const generationInputs = remakeSource && remakeTaskType ? { videoTaskType: remakeTaskType, explicitMedia: buildCreateExplicitMedia([
        ...mediaReferences, { ...remakeSource, role: shortDramaRestyleRole(model, remakeTaskType) },
      ]) } : mediaType === "video" ? buildCreateVideoInputs(model, mediaReferences)
        : { explicitMedia: buildCreateExplicitMedia(mediaReferences) };
      const prompt = [
        mediaType === "video" ? "生成一个短剧镜头。按分镜描述执行，维持角色和场景一致，画面不要出现制作说明或水印。" : "生成短剧设定图，视觉明确，便于保持后续各镜头一致。不要添加水印。",
        `${item.kind}：${item.name}`, submittedText, baseReference && "沿用参考图人物身份和五官，仅调整本形象要求的造型。",
        remakeSource && (referenceKind ? `@视频1 是${remakeReferenceLabels[referenceKind]}视频。沿用其中的动作节奏、机位、切镜、人物站位、遮挡和空间距离。剧情与对白依照分镜，外观和色彩采用设定资产与目标画风。最终输出完整有材质的画面。`
          : remakeTaskType === "edit" ? "将 @视频1 作为待编辑原片，按新的风格和地区进行转绘，保留原片的动作、镜头顺序和时序。"
          : "依据 @视频1 的动作节奏、镜头顺序和机位，按新的风格和地区生成新片段。"),
        sample && "制作 5 秒预演样片，优先呈现场景、角色站位和核心运镜。",
        project.preferences.style && `视觉风格：${project.preferences.styleDescription || project.preferences.style}`,
        references.map(({ name }, index) => `@图片${index + 1} 是 ${name}`).join("；"),
      ].filter(Boolean).join("\n");
      clientTaskId = crypto.randomUUID();
      const taskId = await generationClient.start({
        clientTaskId, canvasId: `short-drama-${project.id}`, sourceNodeId: clientTaskId, operation: taskOperation,
        outputName: sample ? `${item.name} · 样片` : item.name,
        providerConnectionId: model.providerConnectionId, modelDefinitionId: model.modelDefinitionId,
        prompt: mediaType === "video" ? shortDramaVideoPrompt(model, prompt, generationInputs.explicitMedia)
          : [{ kind: "text", text: prompt }], parameters, ...generationInputs,
      });
      updateMedia(id, previous => {
        const { error: _error, ...saved } = previous;
        return { ...saved, taskId };
      });
    } catch (failure) {
      if (project.remake && clientTaskId) {
        const taskId = await findRemakeTaskId(canvasId, clientTaskId).catch(() => undefined);
        if (taskId) {
          updateMedia(id, ({ error: _error, ...saved }) => ({ ...saved, taskId }));
          return;
        }
      }
      updateMedia(id, previous => ({ ...previous, error: backendErrorMessage(failure) }));
    } finally {
      submitIds.current.delete(id);
      setSubmitting(new Set(submitIds.current));
    }
  }

  async function generateMissing(items: ProductionDefinition[], sample = false) {
    if (batchRunning.current || disabled || !selected) return;
    batchRunning.current = true;
    setBatch(true);
    try {
      for (let offset = 0; offset < items.length; offset += 3) {
        await Promise.all(items.slice(offset, offset + 3).map(item => generate(item, !sample, sample)));
      }
    } finally {
      batchRunning.current = false;
      setBatch(false);
    }
  }

  function attach(item: ProductionDefinition, reference: CreateReference) {
    updateMedia(item.id, previous => ({
      ...previous,
      reference,
      variants: previous.reference ? [previous.reference, ...previous.variants ?? []].slice(0, 12) : previous.variants ?? [],
    }));
  }

  function openShare(item: ProductionDefinition | CreateReference) {
    setSharing({
      draft: shortDramaShareDraft(project, item),
      ...("id" in item && item.kind !== "镜头" ? { itemId: item.id } : {}),
    });
  }

  function useSharedAsset(asset: SharedProductionAsset) {
    if (sharedPicker === "project") {
      if (asset.kind === "media") {
        if (asset.media) setMediaTab(mediaLibraryTabs[asset.media.target.mediaType]);
      } else {
        setMediaTab(null);
        setAssetKind(sharedProductionAssetLabels[asset.kind]);
      }
      setQuery("");
      onUpdate(current => applySharedAssetToDrama(current, asset));
      return;
    }
    const reference = sharedAssetReference(asset);
    if (!focusedShot || !reference || focusedMedia?.taskId || submitting.has(focusedShot.id) || episodeBusy) {
      throw new Error("片段状态已变化，请重新选取素材。");
    }
    if (sharedPicker === "video") {
      attach(focusedShot, reference);
      setShowSample(false);
      setSourcePreview(null);
      return;
    }
    const currentInputs = focusedMedia?.inputs ?? [];
    if (currentInputs.some(item => referenceKey(item) === referenceKey(reference))) return;
    if (currentInputs.length >= 6) throw new Error("片段参考图已满，请先移除一张。");
    addReferences(focusedShot, [reference]);
  }

  const sharedDialogs = <>
    {sharing ? <ShareProductionAssetDialog draft={sharing.draft} onClose={() => setSharing(null)} onSaved={asset => {
      if (sharing.itemId) updateMedia(sharing.itemId, previous => ({ ...previous, sharedAssetId: asset.id }));
      toast.success("已加入共享资产");
    }} /> : null}
    {sharedPicker ? <SharedProductionAssetPicker
      action={sharedPicker === "project" ? "加入短剧" : sharedPicker === "video" ? "用作片段视频" : "用作片段参考"}
      accepts={asset => sharedPicker === "project" || asset.media?.target.mediaType === (sharedPicker === "video" ? "video" : "image")}
      onUse={useSharedAsset} onClose={() => setSharedPicker(null)} /> : null}
  </>;

  function writeShots(items: ProductionDefinition[], remember = true) {
    updatePlan(items.map(item => `## 镜头：${item.name}\n${item.prompt}`).join("\n\n"), remember);
  }

  function addReferences(shot: ProductionDefinition, incoming: readonly CreateReference[]) {
    updateMedia(shot.id, previous => {
      const next = [...previous.inputs ?? []];
      for (const item of incoming) {
        if (next.length >= 6) break;
        if (!next.some(existing => existing.kind === item.kind && existing.path === item.path &&
          existing.assetId === item.assetId && existing.providerConnectionId === item.providerConnectionId)) next.push(item);
      }
      return { ...previous, inputs: next };
    });
  }

  function bindShotReference(shot: ProductionDefinition, reference: CreateReference) {
    const key = referenceKey(reference);
    const boundInText = shotAssetIds(shot.prompt).filter(id => !!inlineReferences[id]);
    const used = new Set([...focusedMedia?.inputs ?? [], ...boundInText.map(id => inlineReferences[id]!)].map(referenceKey));
    if (!used.has(key) && used.size >= 6) {
      setIssue("片段最多引用 6 张不同的参考图。");
      return undefined;
    }
    const bound = Object.entries(inlineReferences).find(([, item]) => referenceKey(item) === key);
    if (bound) return bound[0];
    const id = crypto.randomUUID();
    updateMedia(shot.id, previous => ({ ...previous, inlineReferences: { ...previous.inlineReferences, [id]: reference } }));
    return id;
  }

  function editShotText(shot: ProductionDefinition, prompt: string, remember = true) {
    writeShots(definitions.map(item => item.id === shot.id ? { ...item, prompt } : item), remember);
  }

  function setDividerWidth(side: "assets" | "preview", value: number) {
    if (side === "assets") setAssetWidth(Math.min(345, Math.max(148, value)));
    else setPreviewWidth(Math.min(55, Math.max(26, value)));
  }

  function divider(side: "assets" | "preview") {
    const width = side === "assets" ? assetWidth : previewWidth;
    const step = side === "assets" ? 12 : 2;
    return <div className={`drama-shot-divider drama-shot-divider--${side}`} tabIndex={0} role="separator"
      aria-label={side === "assets" ? "调整资产库宽度" : "调整视频预览宽度"} aria-orientation="vertical"
      aria-valuemin={side === "assets" ? 148 : 26} aria-valuemax={side === "assets" ? 345 : 55} aria-valuenow={width}
      onPointerDown={event => { dragDivider.current = { start: event.clientX, width }; event.currentTarget.setPointerCapture(event.pointerId); }}
      onPointerMove={event => {
        if (!dragDivider.current || !event.currentTarget.hasPointerCapture(event.pointerId)) return;
        const delta = event.clientX - dragDivider.current.start;
        setDividerWidth(side, dragDivider.current.width + (side === "assets" ? delta : -100 * delta / (boardRef.current?.clientWidth || 1)));
      }} onLostPointerCapture={() => { dragDivider.current = undefined; }} onKeyDown={event => {
        if (event.key !== "ArrowLeft" && event.key !== "ArrowRight") return;
        event.preventDefault(); setDividerWidth(side, width + (event.key === "ArrowRight" ? step : -step) * (side === "assets" ? 1 : -1));
      }} />;
  }

  function moveShot(item: ProductionDefinition, offset: number) {
    const index = definitions.findIndex(shot => shot.id === item.id);
    const target = index + offset;
    if (target < 0 || target >= definitions.length) return;
    const next = [...definitions];
    const other = next[target];
    if (!other) return;
    next[index] = other;
    next[target] = item;
    setActiveShot(item.id);
    writeShots(next);
  }

  function chooseCloud(item: ProductionDefinition) {
    onPickAssets([mediaType], 1, items => { if (items[0]) attach(item, items[0]); });
  }

  async function chooseLocal(item: ProductionDefinition) {
    try {
      const [path] = await pickLocalMediaFiles([mediaType], { multiple: false });
      if (path) attach(item, { kind: "local_file", mediaType, path, name: path.split(/[\\/]/).pop() || item.name });
    } catch (failure) { setIssue(backendErrorMessage(failure)); }
  }

  function openDialog(next: NonNullable<typeof productionDialog>) {
    setDraft(next === "import" ? body : "");
    setStrategy(null);
    setProductionDialog(next);
  }

  function acceptDraft() {
    if (productionDialog === "import") {
      const normalized = productionDefinitions(draft).some(item => item.kind === "镜头") ? draft.trim()
        : draft.trim().split(/\n[ \t]*\n/).map((paragraph, index) =>
          `## 镜头：${String(index + 1).padStart(2, "0")}\n${paragraph}`).join("\n\n");
      updatePlan(normalized);
    } else if (productionDialog === "new") {
      const number = Math.max(0, ...episodes.map(item => item.number)) + 1;
      if (number > 100) return;
      const title = draft.trim().split(/\r?\n/, 1)[0]?.trim() || "未命名剧集";
      const content = draft.trim().slice(title.length).trim();
      onUpdate(current => {
        const script = current.docs.script?.trim();
        const hasEpisodeHeading = /^[ \t]*(?:#{1,4}[ \t]+)?第[ \t]*\d+[ \t]*集/m.test(script ?? "");
        const prior = script && !hasEpisodeHeading ? `## 第 1 集\n\n${script}` : script;
        return { ...current, docs: { ...current.docs, script: [prior, `## 第 ${number} 集：${title}\n\n${content}`].filter(Boolean).join("\n\n") } };
      });
      setEpisode(number);
    }
    setProductionDialog(null);
  }

  function openShotInsertion(index: number) {
    setNewShotIndex(index); setNewName(""); setNewPrompt(""); openDialog("new-shot");
  }

  const shotTiming = focusedShot ? <div className="drama-shot-timing">
    {durationValues.length && !shotParts.length ? <label>时长 <select aria-label="片段时长" value={plannedSeconds ?? ""} disabled={episodeBusy || disabled || !!focusedMedia?.taskId}
        onChange={event => {
          const seconds = Number(event.target.value);
          writeShots(definitions.map(item => item.id === focusedShot.id
            ? { ...item, prompt: setShotDuration(item.prompt, seconds || undefined) } : item));
        }}>
        <option value="">模型默认</option>
      {durationValues.map(seconds => <option value={seconds} key={seconds}>{seconds} 秒</option>)}
    </select></label> : null}
    <div className="drama-shot-beats" aria-label="逐镜计时">
        {shotParts.map((part, index) => <label key={`${part.number}:${index}`}>分镜 {part.number}
          <input aria-label={`分镜 ${part.number} 时长`} type="number" min="0.1" max="30" step="0.1"
            defaultValue={part.seconds ?? ""} key={part.seconds ?? "unset"} disabled={episodeBusy || disabled || !!focusedMedia?.taskId}
            onBlur={event => {
              const seconds = event.target.valueAsNumber;
              if (seconds >= 0.1 && seconds <= 30 && seconds !== part.seconds) editShotText(focusedShot, changeBeatDuration(focusedShot.prompt, part, seconds));
              else event.target.value = String(part.seconds ?? "");
            }} onKeyDown={event => { if (event.key === "Enter" && !event.nativeEvent.isComposing) event.currentTarget.blur(); }} /> 秒</label>)}
        {shotParts.length ? <span>合计 {plannedSeconds ?? "—"} 秒</span> : null}
        <button type="button" disabled={episodeBusy || disabled || !!focusedMedia?.taskId}
          onClick={() => editShotText(focusedShot, addShotBeat(focusedShot.prompt))}>新增分镜计时</button>
    </div>
  </div> : null;
  const dialogTitle = productionDialog && {
    plan: "选择脚本规划方式",
    import: "我有脚本",
    new: "新增一集",
    references: "要继续下一步吗？",
    series: "全集成片",
    preview: assetPreview?.name ?? "参考视频预览",
    info: "项目信息",
    shot: "片段工具",
    "new-shot": "新增片段",
  }[productionDialog];
  const dialog = productionDialog ? <dialog ref={dialogRef} className="short-drama-modal"
    aria-label={dialogTitle ?? undefined}
    onCancel={event => { event.preventDefault(); setProductionDialog(null); }}>
    <header><h2>{dialogTitle}</h2>
      <button type="button" aria-label="关闭" onClick={() => setProductionDialog(null)}><Icon name="x" /></button></header>
    {productionDialog === "plan" ? <>
      <p>根据单片段时长上限选择规划策略</p>
      <div className="short-drama-plan-options" role="radiogroup" aria-label="选择脚本规划方式">
        {([15, 30] as const).map(seconds => <label key={seconds}>
          <input type="radio" name="shot-cap" checked={strategy === seconds} onChange={() => setStrategy(seconds)} />
          <span><strong>{seconds}s 上限/片段</strong><small>{seconds === 15 ? "适用于短镜头和常见模型" : "需要支持长片段的 Seedance 模型"}</small></span>
        </label>)}
      </div>
      <footer><button type="button" onClick={() => setProductionDialog(null)}>取消</button>
        <button type="button" disabled={!strategy || !currentEpisode?.text || disabled} onClick={() => {
          if (!strategy || !currentEpisode) return;
          setProductionDialog(null);
          onGeneratePlan(currentEpisode, strategy);
        }}>生成脚本</button></footer>
    </> : productionDialog === "references" ? <>
      <p>角色形象将用于生成片段。继续前可先上传或生成角色形象。</p>
      <footer><button type="button" onClick={() => setProductionDialog(null)}>生成或上传形象</button>
        <button type="button" onClick={() => { setProductionDialog(null); onOpenEpisodes(); }}>仍然继续</button></footer>
    </> : productionDialog === "series" ? <>
      {project.seriesAssembly?.path && <div className="short-drama-video-result">
        <video aria-label="全集成片" src={toMediaSrc(project.seriesAssembly.path)} controls />
        <button type="button" onClick={() => { if (project.seriesAssembly?.path) void exportVideo(project.seriesAssembly.path, "全集"); }}>导出全集</button>
      </div>}
    </> : productionDialog === "info" ? <>
      <p>{project.title} · 共 {episodes.length} 集</p>
      <div className="drama-board-dialog-actions">
        <label><input type="checkbox" checked={useAssets} onChange={event => setUseAssets(event.currentTarget.checked)} />按分镜描述匹配资产</label>
        <button type="button" onClick={() => { setProductionDialog(null); setHistoryOpen(value => !value); }}>历史修改</button>
        <button type="button" disabled={directorOpening} onClick={() => { setProductionDialog(null); void openDirector(); }}>3D 导演台</button>
        <button type="button" onClick={() => { setProductionDialog(null); setEdit(value => !value); }}>{edit ? "完成编辑" : "编辑条目文本"}</button>
        <button type="button" onClick={() => { setProductionDialog(null); onOpenCanvas(); }}>画布</button>
        <button type="button" disabled={!timelineAvailable} onClick={() => { setProductionDialog(null); setEditingTimeline("timeline"); }}>多轨编辑器</button>
        <button type="button" disabled={disabled || episodeBusy} onClick={() => { setProductionDialog(null); onGeneratePlan(currentEpisode); }}>重新生成脚本</button>
      </div>
    </> : productionDialog === "shot" && focusedShot ? <>
      {shotTiming}
      <div className="drama-board-dialog-actions">
      <button type="button" disabled={episodeBusy || !!focusedMedia?.taskId} onClick={() => { setProductionDialog(null); chooseCloud(focusedShot); }}>从云端选择视频</button>
      <button type="button" disabled={episodeBusy || !!focusedMedia?.taskId} onClick={() => { setProductionDialog(null); void chooseLocal(focusedShot); }}>上传视频</button>
      {originalRange && <div className="drama-board-dialog-actions">
        <CreateSelect ariaLabel="片段参考视频" value={focusedReferenceKind ?? "original"} options={[
          { value: "original", label: "原片参考" }, { value: "motion", label: remakeReferenceLabels.motion }, { value: "white", label: remakeReferenceLabels.white },
        ]} onChange={value => {
          if (value !== "original" && value !== "motion" && value !== "white") return;
          chooseRemakeReference(focusedShot.id, value);
          setSourcePreview(value === "original" ? "original" : "reference");
          setProductionDialog(null);
        }} />
        {(["motion", "white"] as const).map(kind => <button type="button" key={kind}
          disabled={!!project.production?.[remakeReferenceKey(focusedShot.id, kind)]?.taskId || batch}
          onClick={() => { setProductionDialog(null); void importRemakeReference(focusedShot, kind); }}>导入{remakeReferenceLabels[kind]}</button>)}
      </div>}
      {focusedSample?.reference && <button type="button" onClick={() => { setProductionDialog(null); setShowSample(true); setSourcePreview(null); }}>预览样片</button>}
      {focusedMedia?.variants?.map((version, index) => <button type="button" key={index} disabled={episodeBusy || !!focusedMedia.taskId}
        onClick={() => { attach(focusedShot, version); setProductionDialog(null); }}>使用版本 {index + 1}</button>)}
      <button type="button" disabled={episodeBusy || definitions[0]?.id === focusedShot.id} onClick={() => moveShot(focusedShot, -1)}>前移</button>
      <button type="button" disabled={episodeBusy || definitions.at(-1)?.id === focusedShot.id} onClick={() => moveShot(focusedShot, 1)}>后移</button>
      <button type="button" disabled={episodeBusy || !!focusedMedia?.taskId || submitting.has(focusedShot.id)}
        onClick={() => { writeShots(definitions.filter(item => item.id !== focusedShot.id)); setProductionDialog(null); }}>删除分镜</button>
    </div></> : productionDialog === "new-shot" ? <form onSubmit={event => {
      event.preventDefault();
      const name = newName.trim().replace(/[\r\n]/g, " ");
      if (!name || definitions.some(item => item.name === name)) return;
      const draftShot = { name, kind: "镜头" as const, prompt: newPrompt.trim(), id: "" };
      const next = [...definitions];
      next.splice(newShotIndex ?? next.length, 0, draftShot);
      writeShots(next);
      const inserted = productionDefinitions(`## 镜头：${name}\n${draftShot.prompt}`, episodeNumber)[0];
      if (inserted) setActiveShot(inserted.id);
      setNewName(""); setNewPrompt(""); setProductionDialog(null);
    }}>
      <input aria-label="片段名称" placeholder="片段名称" value={newName} maxLength={50} onChange={event => setNewName(event.target.value)} />
      <textarea aria-label="片段描述" placeholder="片段描述" value={newPrompt} onChange={event => setNewPrompt(event.target.value)} />
      <footer><button type="submit" disabled={disabled || episodeBusy || !newName.trim()}>新增片段</button></footer>
    </form> : productionDialog === "preview" && assetPreview ? <div className="short-drama-video-result">
      <video aria-label="资产参考预览" src={assetPreviewSrc} controls preload="metadata" />
    </div> : <form onSubmit={event => { event.preventDefault(); if (draft.trim()) acceptDraft(); }}>
      <textarea aria-label={productionDialog === "new" ? "标题与剧本正文" : "已有分镜脚本"}
        placeholder={productionDialog === "new" ? "第一行输入标题，下面输入剧本正文" : "粘贴已有分镜脚本，每个镜头之间留一个空行"}
        value={draft} onChange={event => setDraft(event.target.value)} />
      <footer><button type="button" onClick={() => setProductionDialog(null)}>取消</button><button type="submit" disabled={!draft.trim()}>保存</button></footer>
    </form>}
  </dialog> : null;

  if (document === "assets" && character) {
    const looksToRender = [{ id: character.id, name: "基础形象", description: character.prompt }, ...looks];
    return <section className="short-drama-production" aria-label={`${character.name}的形象`}>
      <div className="short-drama-production__tools"><button type="button" onClick={() => {
        setLookCharacter(null); setLookEditing(null); setLookName(""); setLookDescription("");
      }}>返回角色库</button><strong>{character.name} · 角色形象</strong>
        {activeOptions.length ? <select aria-label="图片模型" value={selected ? dramaModelKey(selected) : ""}
          onChange={event => setModelKey(event.target.value)}>{activeOptions.map(model => <option key={dramaModelKey(model)} value={dramaModelKey(model)}>
            {model.displayName} · {model.providerName}</option>)}</select> : null}</div>
      <div className="short-drama-production__grid">{looksToRender.map(look => {
        const state = project.production?.[look.id];
        const source = state?.reference && toolMediaSrc(state.reference);
        const item = { ...character, id: look.id, name: look.id === character.id ? character.name : `${character.name}·${look.name}`,
          prompt: look.id === character.id ? character.prompt : `${character.prompt}\n形象：${look.name}\n${look.description}` };
        const working = !!state?.taskId || submitting.has(look.id);
        return <article key={look.id}>
          <div className="short-drama-production__media">{source ? <img src={source} alt={look.name} /> : <Icon name="image" />}</div>
          <strong>{look.name}</strong><p>{look.description}</p>
          {state?.error ? <p className="short-drama-error" role="alert">{state.error}</p> : null}
          <footer>
            <button type="button" disabled={working} onClick={() => chooseCloud(item)}>从云端选择</button>
            <button type="button" disabled={working} onClick={() => void chooseLocal(item)}>上传</button>
            <button type="button" disabled={working} onClick={() => openShare(item)}>加入共享资产</button>
            <button type="button" disabled={working || disabled || !selected}
              onClick={() => void generate(item, false, false, look.id !== character.id ? project.production?.[character.id]?.reference : undefined)}>
              {working ? "生成中…" : "生成形象"}</button>
            {look.id !== character.id ? <button type="button" onClick={() => {
              setLookEditing(look.id); setLookName(look.name); setLookDescription(look.description);
            }}>编辑形象</button> : null}
            {state?.variants?.length ? <details><summary>形象历史</summary>{state.variants.map((version, index) =>
              <button type="button" key={index} disabled={working} onClick={() => attach(item, version)}>使用版本 {index + 1}</button>)}</details> : null}
          </footer>
        </article>;
      })}</div>
      <form className="short-drama-production__tools" onSubmit={event => { event.preventDefault(); saveCharacterLook(character.id); }}>
        <input aria-label="形象名称" placeholder="形象名称" value={lookName} maxLength={50} onChange={event => setLookName(event.target.value)} />
        <input aria-label="形象描述" placeholder="形象描述" value={lookDescription} onChange={event => setLookDescription(event.target.value)} />
        <button type="submit" disabled={!lookName.trim() || looks.some(item => item.name === lookName.trim() && item.id !== lookEditing)}>{lookEditing ? "保存形象" : "新增形象"}</button>
        {lookEditing ? <button type="button" onClick={() => { setLookEditing(null); setLookName(""); setLookDescription(""); }}>取消编辑</button> : null}
      </form>
      {issue ? <p className="short-drama-error" role="alert">{issue}</p> : null}
      {sharedDialogs}
    </section>;
  }

  if (document === "shots" && !currentEpisode) {
    const readyToGenerate = episodes.filter(item => productionDefinitions(planOf(item.number), item.number).some(shot => shot.kind === "镜头" &&
      !project.production?.[shot.id]?.reference && !project.production?.[shot.id]?.taskId));
    const selectedItems = readyToGenerate.filter(item => selectedEpisodes.includes(item.number))
      .flatMap(item => productionDefinitions(planOf(item.number), item.number).filter(shot => shot.kind === "镜头"));
    return <div className="short-drama-production" data-episode-list={Boolean(project.remake)}>
      <div className="short-drama-production__tools"><div>{project.remake && <h1>分集视频</h1>}
        <span>共 {episodes.length} 集{project.remake && <span className="drama-episode-cost-note"> ｜ 生成脚本按所选模型计费</span>}</span></div><div>
        {project.remake ? selecting && <button type="button" disabled={disabled || episodes.every(item => !!planOf(item.number))} onClick={onGenerateAllPlans}>批量生成脚本</button>
          : <button type="button" disabled={disabled || episodes.length >= 100} onClick={() => openDialog("new")}>新增一集</button>}
        <button type="button" aria-expanded={selecting} onClick={() => { setSelecting(value => !value); setSelectedEpisodes([]); }}>
          {project.remake && !selecting && <ListOrdered size={14} />}{selecting ? "取消" : "批量"}</button>
        {selecting ? <button type="button" disabled={!readyToGenerate.length} onClick={() => setSelectedEpisodes(readyToGenerate.map(item => item.number))}>全选</button> : null}
        {selecting ? <button type="button" disabled={disabled || batch || !selected || !selectedItems.length}
          onClick={() => void generateMissing(selectedItems)}>生成所选集的缺失视频</button> : null}
        {(!project.remake || assembling || assemblyId || episodes.length > 0 && episodes.every(item => !!episodeAssembly(item.number)?.path)) &&
          <button type="button" disabled={disabled || assembling || !!assemblyId || !episodes.length || episodes.some(item => !episodeAssembly(item.number)?.path)}
            onClick={renderSeries}>{assembling || assemblyId ? "正在合成全集…" : "合成全集"}</button>}
        {project.remake && project.seriesAssembly?.path ? <button type="button" onClick={() => openDialog("series")}>查看全集</button> : null}
      </div></div>
      {selecting && activeOptions.length ? <label>视频模型 <select aria-label="批量视频模型" value={selected ? dramaModelKey(selected) : ""}
        onChange={event => setModelKey(event.target.value)}>
        {unavailableRemakeModel ? <option value="" disabled>所选成片模型不可用</option> : null}
        {activeOptions.map(model => <option key={dramaModelKey(model)} value={dramaModelKey(model)}>{model.displayName} · {model.providerName}</option>)}
      </select></label> : null}
      <div className="short-drama-production__grid short-drama-episode-grid">
        {episodes.map(item => {
          const shots = productionDefinitions(planOf(item.number), item.number).filter(shot => shot.kind === "镜头");
          const completed = shots.filter(shot => project.production?.[shot.id]?.reference?.mediaType === "video").length;
          const resultPath = episodeAssembly(item.number)?.path;
          return <article key={item.number}>
            {project.remake ? <div className="short-drama-episode-grid__cover">
              <ShotThumbnail path={resultPath} pending={false} />
            </div> : null}
            <div className="short-drama-episode-grid__detail">
            {selecting ? <label><input type="checkbox" disabled={!readyToGenerate.some(ready => ready.number === item.number)}
              checked={selectedEpisodes.includes(item.number)} onChange={event => {
                const checked = event.target.checked;
                setSelectedEpisodes(current => checked ? [...current, item.number] : current.filter(number => number !== item.number));
              }} />选择第 {item.number} 集</label> : null}
            <small data-complete={Boolean(resultPath)}>{resultPath ? "已成片" : shots.some(shot => project.production?.[shot.id]?.taskId) ? "生成中" : "待生成"}</small>
            <strong>第 {item.number} 集{item.name ? `${project.remake ? "：" : " · "}${item.name}` : ""}</strong>
            <span>{project.remake && <>{(["角色", "场景"] as const).map(group => <span key={group}>
              {group} {assets.filter(asset => asset.kind === group && shots.some(shot => shot.prompt.includes(asset.name))).length}　</span>)}</>}
              分镜视频 {completed}/{shots.length}</span>
            <footer>{shots.length ? <button type="button" onClick={() => setEpisode(item.number)}>编辑</button> : <>
              <button type="button" disabled={!item.text || disabled} onClick={() => {
                if (project.remake) onGeneratePlan(item);
                else { setEpisode(item.number); openDialog("plan"); }
              }}>生成脚本</button>
              {!project.remake && <button type="button" disabled={disabled} onClick={() => { setEpisode(item.number); setDraft(""); setProductionDialog("import"); }}>我有脚本</button>}
            </>}{resultPath ? <button type="button" onClick={() => void exportVideo(resultPath, `第 ${item.number} 集`)}>导出</button> : null}</footer>
            </div>
          </article>;
        })}
      </div>
      {issue || assembly?.error ? <p className="short-drama-error" role="alert">{issue || assembly?.error}</p> : null}
      {!project.remake && assembly?.path ? <div className="short-drama-video-result"><video aria-label="全集成片" src={toMediaSrc(assembly.path)} controls />
        <button type="button" onClick={() => { if (assembly.path) void exportVideo(assembly.path, "全集"); }}>导出全集</button></div> : null}
      {dialog}
    </div>;
  }

  const assetLibraryTabs = projectLibrary && <div className={remakeAssets ? "drama-remake-library__tabs" : undefined} role="tablist" aria-label="资产库类型">
    {(remakeAssets ? ["角色", "场景", ...remakeMediaTabs, "道具"] as const :
      [...productionAssetKinds, ...Object.values(mediaLibraryTabs)]).map(tab => {
      const isMedia = tab !== "角色" && tab !== "场景" && tab !== "道具";
      const count = isMedia ? projectLibrary[tab].length : definitions.filter(item => item.kind === tab).length;
      return <button key={tab} type="button" role="tab" data-asset-kind={tab} aria-selected={isMedia ? tab === mediaTab : !mediaTab && tab === assetKind}
        onClick={() => {
          setQuery("");
          if (isMedia) setMediaTab(tab);
          else { setMediaTab(null); setAssetKind(tab); }
        }}>{tab} <span>{count}</span></button>;
    })}
  </div>;
  const assetLibraryNotice = <span>角色和场景设定图会应用到整部剧集，请确认后再生成视频。</span>;
  if (projectLibrary && mediaTab) return <div className="short-drama-production drama-remake-library" data-catalog="media">
    <h1>资产库</h1>
    {assetLibraryTabs}
    <ShortDramaRemakeLibrary key={mediaTab} tab={mediaTab} items={projectLibrary[mediaTab]}
      episodes={episodes.map(item => item.number)} onImport={items => {
        if (items.length) onUpdate(current => ({ ...current, libraryAssets: [...(current.libraryAssets ?? []), ...items] }));
      }} onShare={openShare} onDirector={number => openProjectDirector(number, planOf(number))} onTimeline={number => onOpenTimeline?.(number)} />
    <footer className="drama-remake-library__footer">
      <button type="button" disabled={disabled} onClick={() => setSharedPicker("project")}>共享资产</button>
      {remakeAssets ? <>{assetLibraryNotice}<button type="button" onClick={onBackSources}>回到原片</button></> : null}
      <button type="button" onClick={onOpenEpisodes}>生成分集视频</button>
    </footer>
    {sharedDialogs}
  </div>;

  const missing = definitions.filter(item => item.kind === kind && !project.production?.[item.id]?.reference &&
    !project.production?.[item.id]?.taskId && !submitting.has(item.id));
  const showingBoard = document === "shots" && !!currentEpisode;
  const compactToolbar = showingBoard && !!boardToolbar;
  const seriesHistory = project.episodePlanHistory?.[episodeNumber] ?? [];
  const seriesPending = !!project.seriesAssembly?.id && !project.seriesAssembly.path && !project.seriesAssembly.error;
  function selectEpisode(number: number | null) {
    setEpisode(number); setActiveShot(""); setEdit(false); setHistoryOpen(false); setQuery("");
    setPreviewShots(null); setShowSample(false); setSourcePreview(null); setEditingTimeline(null); setAutoPlayShot(undefined);
  }
  const toolbar = compactToolbar ? <>
    <div className="short-drama-production__navigation drama-board-navigation">
      <button type="button" aria-label="返回分集视频" onClick={() => selectEpisode(null)}>分集视频</button>
      <Icon name="caret-right" size="xs" />
      <strong data-tooltip={currentEpisode.name}>第 {episodeNumber} 集 · {currentEpisode.name}</strong>
      <CreateSelect className="drama-board-episode-select" ariaLabel="切换分镜集数" value={String(episodeNumber)}
        icon={<ListOrdered size={16} />} options={episodes.filter(item => !!planOf(item.number))
          .map(item => ({ value: String(item.number), label: `第 ${item.number} 集 · ${item.name}` }))}
        onChange={value => selectEpisode(Number(value))} />
      <button type="button" aria-label="查看项目信息" data-tooltip="查看项目信息" onClick={() => openDialog("info")}><Info size={15} /></button>
      <div className="drama-shot-view" role="group" aria-label="切换故事板视图">
        <button type="button" aria-label="列表视图" aria-pressed={shotView === "list"} data-tooltip="列表视图" onClick={() => setShotView("list")}><List size={15} /></button>
        <button type="button" aria-label="平铺视图" aria-pressed={shotView === "grid"} data-tooltip="平铺视图" onClick={() => setShotView("grid")}><LayoutGrid size={14} /></button>
      </div>
    </div>
    <div className="drama-board-models">
      {activeOptions.length ? <CreateSelect className="drama-board-model-select" ariaLabel="视频模型" title="视频模型" popoverWidth={310}
        value={selected ? dramaModelKey(selected) : modelKey ?? null} fallbackLabel="所选成片模型不可用" icon={<Box size={14} />} options={activeOptions.map(model => ({
          value: dramaModelKey(model), label: model.displayName, description: model.providerName,
        }))} onChange={setModelKey} /> : null}
      {selected && videoResolution?.options.length ? <CreateSelect ariaLabel="分镜视频分辨率" value={String(resolutionChoice ?? "")}
        options={videoResolution.options.map(option => ({ value: String(option.value), label: option.label }))}
        onChange={value => {
          const option = videoResolution.options.find(item => String(item.value) === value);
          if (option) setResolutionChoices(current => ({ ...current, [dramaModelKey(selected)]: option.value }));
        }} /> : null}
    </div>
    {boardPreferences}
    <button className="drama-board-assembly" type="button" disabled={disabled || assembling || seriesPending || !episodes.length ||
      (!project.seriesAssembly?.path && episodes.some(item => !episodeAssembly(item.number)?.path))}
      onClick={() => project.seriesAssembly?.path ? openDialog("series") : renderSeries()}>{project.seriesAssembly?.path ? "查看全集" : seriesPending || assembling ? "合成中…" : "合成全集"}</button>
  </> : <><div className="short-drama-production__tools short-drama-production__navigation">
      {document === "assets" ? assetLibraryTabs : <div>
        <button type="button" aria-label="返回分集视频" onClick={() => selectEpisode(null)}>
          {project.remake && showingBoard ? "分集视频" : "返回分集视频"}</button>
        {project.remake && showingBoard && <Icon name="caret-right" size="xs" />}
        <strong>第 {episodeNumber} 集 · {currentEpisode?.name}</strong>
      </div>}
      <div>{document === "assets" ? <button type="button" disabled={disabled} onClick={() => setSharedPicker("project")}>共享资产</button> : null}
        {currentEpisode ? <>
        <button type="button" aria-label="历史修改" aria-expanded={historyOpen}
          onClick={() => setHistoryOpen(value => !value)}>历史修改</button>
        <div className="drama-shot-view" role="group" aria-label="切换故事板视图">
          <button type="button" aria-label="列表视图" aria-pressed={shotView === "list"}
            onClick={() => setShotView("list")}>列表视图</button>
          <button type="button" aria-label="平铺视图" aria-pressed={shotView === "grid"}
            onClick={() => setShotView("grid")}>平铺视图</button>
        </div>
        <button type="button" aria-label="3D 导演台"
          disabled={directorOpening} onClick={() => void openDirector()}>3D 导演台</button>
        <button type="button" disabled={!timelineInputs.length && !project.episodeTimelines?.[episodeNumber]?.clips?.length}
          aria-label="多轨编辑器"
          onClick={() => setEditingTimeline("timeline")}>多轨编辑器</button>
      </> : null}
        <button type="button" aria-label={edit ? "完成编辑" : "编辑条目文本"}
          onClick={() => setEdit(value => !value)}>{edit ? "完成编辑" : "编辑条目文本"}</button>
        {!remakeAssets && <button type="button" aria-label="画布" onClick={onOpenCanvas}>画布</button>}</div>
    </div>
    <div className="short-drama-production__tools short-drama-production__model-toolbar">
      {(!project.remake || !showingBoard || shotView === "grid") &&
        <input type="search" aria-label={`搜索${kind}`} placeholder={`搜索${kind}`} value={query} onChange={event => setQuery(event.target.value)} />}
      {activeOptions.length ? <div><select aria-label={`${mediaType === "image" ? "图片" : "视频"}模型`} value={selected ? dramaModelKey(selected) : ""}
        onChange={event => setModelKey(event.target.value)}>
        {unavailableRemakeModel ? <option value="" disabled>所选成片模型不可用</option> : null}
        {activeOptions.map(model => <option key={dramaModelKey(model)} value={dramaModelKey(model)}>{model.displayName} · {model.providerName}</option>)}
      </select>
        {showingBoard && selected && videoResolution?.options.length ? <select aria-label="分镜视频分辨率" value={String(resolutionChoice ?? "")}
          onChange={event => {
            const option = videoResolution.options.find(item => String(item.value) === event.target.value);
            if (option) setResolutionChoices(current => ({ ...current, [dramaModelKey(selected)]: option.value }));
          }}>{videoResolution.options.map(option => <option key={String(option.value)} value={String(option.value)}>{option.label}</option>)}</select> : null}
      </div> : null}
    </div></>;
  const resultSrc = previewMedia?.reference && toolMediaSrc(previewMedia.reference);
  const originalPreview = originalSrc ? { src: originalSrc, label: "原片预览", start: originalOffset,
    ...(originalEnd === undefined ? {} : { end: originalEnd }) } : undefined;
  const displayedMedia: ShotPreviewMedia | undefined = sourcePreview === "original" ? originalPreview : sourcePreview === "reference"
    ? referencePreviewSrc && focusedReferenceKind ? { src: referencePreviewSrc, label: `${remakeReferenceLabels[focusedReferenceKind]}预览` } : undefined
    : resultSrc ? { src: resultSrc, label: showSample ? "样片预览" : "片段预览" } : undefined;
  const displayedPath = sourcePreview === "original" ? originalMedia?.path : sourcePreview === "reference" ? referencePath || undefined : previewMedia?.reference?.path;

  async function exportShotPreview(shot: ProductionDefinition, file: string) {
    try {
      if (sourcePreview === "original" && !focusedMedia?.remakeSource && remakeEpisode && originalRange) {
        const clip = await prepareRemakeClip(remakeEpisode, originalRange);
        if (!clip.path) throw new Error("无法导出这个原片片段。");
        await exportVideo(clip.path, shot.name);
      } else {
        await exportVideo(file, shot.name);
      }
    } catch (failure) { setIssue(backendErrorMessage(failure)); }
  }

  function previewNextShot() {
    if (!sequentialPreview || !focusedShot) return;
    const next = definitions.slice(definitions.indexOf(focusedShot) + 1).find(item => {
      const media = project.production?.[item.id];
      const range = remakeEpisode?.ranges?.some(entry => entry.label === item.name);
      if (sourcePreview === "original") return range;
      if (sourcePreview === "reference") {
        const kind = media?.remakeReferenceKind;
        const reference = kind && project.production?.[remakeReferenceKey(item.id, kind)];
        return reference && (reference.referencePreviewPath || reference.reference &&
          (kind !== "white" || reference.reference.kind !== "local_result"));
      }
      const result = showSample ? project.production?.[sampleId(item.id)] : media;
      return (sourcePreview !== "compare" || range) && result?.reference && toolMediaSrc(result.reference);
    });
    setAutoPlayShot(next?.id);
    if (next) setActiveShot(next.id);
  }

  function comparePreviews() {
    if (!focusedShot) return;
    const segments: ShotComparisonSegment[] = definitions.flatMap(shot => {
      const media = project.production?.[shot.id];
      const range = remakeEpisode?.ranges?.find(entry => entry.label === shot.name);
      const original = media?.remakeSource ?? remakeEpisode?.analysisPreview ?? remakeEpisode?.reference;
      const result = showSample ? project.production?.[sampleId(shot.id)]?.reference : media?.reference;
      if (!range || !original || !result) return [];
      const originalSrc = toolMediaSrc(original);
      const resultSrc = toolMediaSrc(result);
      const duration = range.end - range.start;
      if (!originalSrc || !resultSrc || !Number.isFinite(duration) || duration <= 0) return [];
      const start = media?.remakeSource ? 0 : range.start;
      return [{ id: shot.id, duration, redraw: { src: resultSrc, label: "转绘" },
        original: { src: originalSrc, label: "原片", start, end: start + duration } }];
    });
    if (!segments.some(segment => segment.id === focusedShot.id)) return;
    const target = previewVideo.current;
    target?.pause();
    setComparison({ segments, initialId: focusedShot.id, initialTime: Math.max(0, (target?.currentTime ?? 0) - (displayedMedia?.start ?? 0)) });
  }

  async function captureShotFrame(shot: ProductionDefinition, src: string, kind: VideoFrameKind, seconds: number) {
    try {
      setIssue("");
      const frame = await captureFrame(src, "current", seconds, new AbortController().signal);
      const { path } = await saveVideoEditFrame(frame.toDataURL("image/png"));
      addReferences(shot, [{ kind: "local_file", path, mediaType: "image", name: `${shot.name} · ${videoFrameName(kind, seconds)}` }]);
    } catch (failure) { setIssue(backendErrorMessage(failure)); }
  }

  const shotResult = !sourcePreview && !showSample && focusedMedia?.reference;
  const resultActions = onOpenShotTool && shotResult && shotResult.path ? <>
    <button type="button" aria-label="片段重拍" data-tooltip="片段重拍" onClick={() => onOpenShotTool("retake", shotResult)}><JimengIcon name="toolRetake" size="16" /></button>
    <button type="button" aria-label="提升画质" data-tooltip="提升画质" onClick={() => onOpenShotTool("ultra-clear", shotResult)}><JimengIcon name="toolSuperResolution" size="16" /></button>
    <button type="button" aria-label="擦除字幕" data-tooltip="擦除字幕" onClick={() => onOpenShotTool("remove-subtitle", shotResult)}><JimengIcon name="toolRemoveSubtitle" size="16" /></button>
  </> : null;

  const previewHeader = <header className="drama-preview-header">
    <span>预览</span>
    <div role="group" aria-label="片段预览版本">
      <button type="button" aria-pressed={!sourcePreview} onClick={() => { setShowSample(false); setSourcePreview(null); setAutoPlayShot(undefined); }}>转绘</button>
      <button type="button" aria-pressed={sourcePreview === "original"} disabled={!originalSrc}
        onClick={() => { setSourcePreview("original"); setAutoPlayShot(undefined); }}>原片</button>
      <button type="button" aria-pressed={sourcePreview === "reference"} disabled={!focusedReferenceKind}
        onClick={() => { setSourcePreview("reference"); setAutoPlayShot(undefined); }}>参考</button>
      <button type="button" ref={compareTrigger} aria-haspopup="dialog" disabled={!originalSrc || !resultSrc}
        onClick={comparePreviews}>对比</button>
    </div>
  </header>;
  return <div className={`short-drama-production${showingBoard ? " short-drama-production--board" : ""}${remakeAssets ? " drama-remake-library" : ""}`}>
    {remakeAssets && <h1>资产库</h1>}
    {showingBoard && boardToolbar ? createPortal(toolbar, boardToolbar) : toolbar}
    {comparison && <ShortDramaComparison {...comparison} onClose={() => {
      setComparison(undefined);
      compareTrigger.current?.focus();
    }} />}
    {missing.length && !compactToolbar ? <div className="short-drama-production__banner">
      <span>{document === "assets" ? `生成或导入${kind}形象图 · ${missing.length} 项待补齐` : `${missing.length} 个分镜缺少视频`}</span>
      <button type="button" disabled={disabled || batch || !selected} onClick={() => void generateMissing(missing)}>批量生成</button>
    </div> : null}
    {showingBoard && historyOpen ? <section className="drama-shot-history" aria-label="分镜修改历史">
      <strong>历史修改</strong>{seriesHistory.length ? seriesHistory.map(version => <button type="button" key={version.id}
        disabled={disabled || episodeBusy} onClick={() => { updatePlan(version.text); setHistoryOpen(false); }}>
        恢复 {new Date(version.time).toLocaleString()}</button>) : <span>暂无修改记录。</span>}
    </section> : null}
    {compactToolbar && shotView === "grid" && <input type="search" aria-label="搜索镜头" placeholder="搜索镜头" value={query} onChange={event => setQuery(event.target.value)} />}
    {focusedShot && shotView === "list" ? <section ref={boardRef} className="short-drama-shot-editor" aria-label="片段编辑器"
      data-assets={assetPanel} style={{ "--shot-asset-width": `${assetWidth}px`, "--shot-preview-width": `${previewWidth}%` } as CSSProperties}>
      {assetPanel ? <><aside className="drama-shot-assets" aria-label="片段资产库">
        <header><strong>资产库</strong>
          <button type="button" disabled={episodeBusy || !!focusedMedia?.taskId}
            onClick={() => setSharedPicker("reference")}>引用共享资产</button>
          <div className="drama-shot-view" role="group" aria-label="资产展示方式">
          <button type="button" aria-label="列表视图" aria-pressed={assetLayout === "list"} onClick={() => setAssetLayout("list")}>{compactToolbar ? <List size={14} /> : "列表视图"}</button>
          <button type="button" aria-label="宫格视图" aria-pressed={assetLayout === "grid"} onClick={() => setAssetLayout("grid")}>{compactToolbar ? <LayoutGrid size={13} /> : "宫格视图"}</button>
        </div><button type="button" onClick={() => setAssetPanel(false)} aria-label="收起资产库">{compactToolbar ? <PanelLeftClose size={14} /> : "‹"}</button></header>
        {(!compactToolbar || assetSearchOpen) && <input type="search" aria-label="搜索资产库" placeholder="搜索资产库" autoFocus={compactToolbar}
          value={assetQuery} onChange={event => setAssetQuery(event.target.value)} />}
        <div className="drama-shot-assets__filters">
          {compactToolbar ? <>
            <button type="button" aria-label="搜索资产库" aria-expanded={assetSearchOpen} onClick={() => {
              setAssetSearchOpen(value => !value); if (assetSearchOpen) setAssetQuery("");
            }}><Search size={15} /></button>
            <CreateSelect ariaLabel="资产范围切换" value={episodeAssetsOnly ? "episode" : "all"}
              options={[{ value: "episode", label: `第 ${episodeNumber} 集` }, { value: "all", label: "全剧" }]}
              onChange={value => setEpisodeAssetsOnly(value === "episode")} />
            <CreateSelect ariaLabel="资产分类：分组" value={assetGroup} options={[
              { value: "", label: "分组" }, ...productionAssetKinds.map(kind => ({ value: kind, label: kind })),
            ]} onChange={value => { setAssetGroup(productionAssetKinds.find(kind => kind === value) ?? ""); setAssetTag(""); }} />
            <CreateSelect ariaLabel="资产标签" value={assetTag} options={[
              { value: "", label: "标签" }, { value: "motion", label: remakeReferenceLabels.motion }, { value: "white", label: remakeReferenceLabels.white },
            ]} onChange={value => { setAssetTag(value === "motion" || value === "white" ? value : ""); setAssetGroup(""); }} />
          </> : <>
            <select aria-label="资产范围" value={episodeAssetsOnly ? "episode" : "all"} onChange={event => setEpisodeAssetsOnly(event.target.value === "episode")}>
              <option value="all">全剧</option><option value="episode">第 {episodeNumber} 集</option>
            </select>
            <select aria-label="资产分组" value={assetGroup} onChange={event => setAssetGroup(productionAssetKinds.find(kind => kind === event.target.value) ?? "")}>
              <option value="">全部分组</option>{productionAssetKinds.map(kind => <option key={kind}>{kind}</option>)}
            </select>
          </>}
        </div>
        {!compactToolbar && <label><input type="checkbox" checked={useAssets} onChange={event => setUseAssets(event.currentTarget.checked)} />按分镜描述匹配资产</label>}
        <div className="drama-shot-assets__list" data-layout={assetLayout}>
          {(["motion", "white"] as const).map(kind => {
            const entries = referenceAssets.filter(item => item.kind === kind && (!assetTag || item.kind === assetTag));
            return entries.length > 0 && <section key={kind} aria-label={remakeReferenceLabels[kind]}>
              <h3>{(!compactToolbar || kind === "motion") && <Icon name="folder-open" />}{compactToolbar && kind === "white" ? "未分组" : remakeReferenceLabels[kind]}</h3>
              <div>{entries.map(item => <button type="button" key={item.id} data-tooltip={item.name} onClick={() => {
                setAssetPreview({ id: item.id, name: item.name });
                openDialog("preview");
              }}><span className="drama-shot-asset-thumbnail"><ShotThumbnail path={item.path} pending={false} />
                {compactToolbar && item.seconds !== undefined && <small>{`0:${String(Math.round(item.seconds)).padStart(2, "0")}`}</small>}
              </span><span>{item.name}</span></button>)}</div>
            </section>;
          })}
          {boardAssets.map(item => {
          const entries = [{ id: item.id, name: item.name }, ...(project.characterLooks?.[item.id] ?? [])
            .map(look => ({ id: look.id, name: `${item.name} · ${look.name}` }))]
            .filter(entry => entry.name.toLowerCase().includes(assetQuery.trim().toLowerCase()) &&
              (!compactToolbar || !!assetGroup || !!project.production?.[entry.id]?.reference));
          return entries.length ? <section key={item.id} aria-label={item.name}><h3><Icon name="folder-open" />{item.name}</h3><div>{entries.map(entry => {
            const source = project.production?.[entry.id]?.reference;
            const preview = source && toolMediaSrc(source);
            return <button type="button" key={entry.id} disabled={episodeBusy || source?.mediaType !== "image"}
              onClick={() => { if (source) addReferences(focusedShot, [source]); }}>
              {preview ? <img src={preview} alt="" /> : <Icon name="image" />}<span>{entry.name}</span></button>;
          })}</div></section> : null;
        })}</div>
        <button className="drama-shot-assets__picker" type="button" disabled={episodeBusy} onClick={() => onPickAssets(["image"], 6, items => addReferences(focusedShot, items))}>
          {compactToolbar ? <><Icon name="plus" size="xs" />创建</> : "从云端素材库选择"}</button>
      </aside>{divider("assets")}</> : null}
      <div className="short-drama-shot-editor__fields">
        <div className="short-drama-production__tools drama-shot-heading"><div>
          {!assetPanel ? <button type="button" onClick={() => setAssetPanel(true)}>展开资产库</button> : null}
          <strong>{compactToolbar ? `片段 ${String(definitions.indexOf(focusedShot) + 1).padStart(2, "0")}`
            : `片段 ${String(definitions.indexOf(focusedShot) + 1).padStart(2, "0")} · ${focusedShot.name}`}</strong>
          {compactToolbar && <button type="button" className="drama-shot-tools-trigger" onClick={() => openDialog("shot")}>引用资产及工具</button>}
        </div></div>
        <div className="drama-shot-references" aria-label="片段参考图">
          {compactToolbar && referencePath && focusedReferenceKind && <button type="button" className="drama-shot-reference-asset"
            aria-label={`预览${remakeReferenceLabels[focusedReferenceKind]}`} onClick={() => setSourcePreview("reference")}>
            <ShotThumbnail path={referencePath} pending={false} /></button>}
          {focusedMedia?.inputs?.map((item, index) => <button key={`${item.assetId ?? item.path ?? item.name}:${index}`}
            type="button" disabled={episodeBusy} onClick={() => updateMedia(focusedShot.id, previous => ({
              ...previous, inputs: (previous.inputs ?? []).filter((_, position) => position !== index),
            }))} aria-label={`移除 ${item.name}`} data-tooltip={item.name}>
              {toolMediaSrc(item) ? <img src={toolMediaSrc(item)} alt="" /> : <Icon name="image" />}<span aria-hidden="true">×</span>
            </button>)}
          <button type="button" aria-label="引用素材" disabled={episodeBusy || (focusedMedia?.inputs?.length ?? 0) >= 6}
            onClick={() => onPickAssets(["image"], 6, items => addReferences(focusedShot, items))}><Icon name="plus" /></button>
        </div>
        <div className="drama-shot-description">
          {!compactToolbar && shotTiming}
          <ShortDramaShotText key={focusedShot.id} value={focusedShot.prompt} references={inlineReferences} candidates={assetCandidates}
            disabled={episodeBusy || disabled} onChange={text => editShotText(focusedShot, text, false)}
            onBind={reference => bindShotReference(focusedShot, reference)}
            onCommit={(initial, edited) => {
              if (initial.trim() === edited.trim()) return;
              const previous = definitions.map(item => `## 镜头：${item.name}\n${item.id === focusedShot.id ? initial : item.prompt}`).join("\n\n");
              updateRef.current(current => rememberPlan(current, previous));
            }} />
        </div>
        <div className="short-drama-production__tools drama-shot-generate">
          {compactToolbar && <button className="drama-shot-tools-trigger" type="button" aria-label="片段工具" data-tooltip="片段工具"
            onClick={() => openDialog("shot")}><Video size={15} /></button>}
          <button className="drama-shot-generate-final" type="button" disabled={disabled || episodeBusy || !selected || !!focusedMedia?.taskId || submitting.has(focusedShot.id)}
            onClick={() => { setShowSample(false); setSourcePreview(null); void generate(focusedShot); }}>{focusedMedia?.taskId ? "正在生成成片…" : "生成成片"}</button>
          <button className="drama-shot-generate-sample" type="button" disabled={disabled || batch || !selected || !!focusedSample?.taskId || submitting.has(sampleId(focusedShot.id))}
            onClick={() => { setShowSample(true); setSourcePreview(null); void generate(focusedShot, false, true); }}>{focusedSample?.taskId ? "正在生成样片…" : "生成样片"}</button>
          {!compactToolbar && focusedMedia?.variants?.length ? <details><summary>历史记录</summary><div>
            {focusedMedia.variants.map((version, index) => <button type="button" key={index}
              disabled={episodeBusy || !!focusedMedia.taskId} onClick={() => attach(focusedShot, version)}>使用版本 {index + 1}</button>)}
          </div></details> : null}
        </div>
      </div>
      {divider("preview")}
      {compactToolbar ? <div className="short-drama-shot-editor__preview drama-remake-preview">
        {displayedMedia ? <ShortDramaShotPreview key={`${focusedShot.id}:${sourcePreview}:${displayedMedia.src}`} media={displayedMedia}
          video={previewVideo} header={previewHeader} actions={resultActions} muted={previewMuted} volume={previewVolume} sequence={sequentialPreview} autoPlay={autoPlayShot === focusedShot.id}
          onMutedChange={setPreviewMuted} onVolumeChange={volume => {
            setPreviewVolume(volume);
            setPreviewMuted(volume === 0);
          }} onSequence={() => setSequentialPreview(value => !value)} onEnded={previewNextShot}
          onFrame={episodeBusy || (focusedMedia?.inputs?.length ?? 0) >= 6 ? undefined : (src, kind, seconds) => captureShotFrame(focusedShot, src, kind, seconds)}
          onDownload={displayedPath ? () => void exportShotPreview(focusedShot, displayedPath) : undefined} />
          : <div className="drama-preview-stack">{previewHeader}<div className="drama-shot-preview-empty">
            <Video size={28} />
            {sourcePreview === "reference" ? <span role="status">{focusedReference?.taskId || focusedReference?.referenceRequest ? "参考视频生成中…"
              : finishingWhite && !focusedReference?.error ? "正在处理白模视频…" : "暂无参考视频"}</span>
              : <span role="status">{previewMedia?.taskId ? showSample ? "正在生成样片…" : "正在生成成片…" : "未生成内容"}</span>}
            {sourcePreview === "reference" && finishingWhite && focusedReference?.error && focusedReference.reference &&
              <button type="button" onClick={() => {
                const reference = focusedReference.reference;
                if (!reference) return;
                updateMedia(focusedReferenceKey, ({ error: _error, ...saved }) => saved);
                void ensureWhiteReference(focusedReferenceKey, reference).catch(() => undefined);
              }}>重试白模处理</button>}
            {sourcePreview !== "reference" && !previewMedia?.taskId && <button type="button" disabled={episodeBusy || !!focusedMedia?.taskId}
              onClick={() => openDialog("shot")}>导入视频</button>}
          </div></div>}
        {(sourcePreview === "reference" ? focusedReference?.error : previewMedia?.error) &&
          <p className="short-drama-error" role="alert">{sourcePreview === "reference" ? focusedReference?.error : previewMedia?.error}</p>}
      </div> : <div className="short-drama-shot-editor__preview">
        <div className="short-drama-production__tools" role="group" aria-label="片段预览版本">
          <button type="button" aria-pressed={!sourcePreview && !showSample} onClick={() => { setShowSample(false); setSourcePreview(null); }}>成片</button>
          <button type="button" aria-pressed={!sourcePreview && showSample} onClick={() => { setShowSample(true); setSourcePreview(null); }}>样片</button>
          {originalSrc && <><button type="button" aria-pressed={sourcePreview === "original"} onClick={() => setSourcePreview("original")}>原片</button>
            <button type="button" aria-pressed={sourcePreview === "reference"} disabled={!focusedReferenceKind}
              onClick={() => setSourcePreview("reference")}>参考</button>
            <button type="button" aria-pressed={sourcePreview === "compare"} disabled={!focusedMedia?.reference} onClick={() => setSourcePreview("compare")}>对比</button></>}
        </div>
        {remakeShots && originalRange && <div className="short-drama-production__tools drama-shot-preview-settings">
          <CreateSelect ariaLabel="片段参考视频" value={focusedReferenceKind ?? "original"} options={[
            { value: "original", label: "原片参考" }, { value: "motion", label: remakeReferenceLabels.motion }, { value: "white", label: remakeReferenceLabels.white },
          ]} onChange={value => {
            if (value !== "original" && value !== "motion" && value !== "white") return;
            chooseRemakeReference(focusedShot.id, value);
            setSourcePreview(value === "original" ? "original" : "reference");
          }} />
          <details><summary>导入参考</summary><div>
            {(["motion", "white"] as const).map(kind => <button type="button" key={kind}
              disabled={!!project.production?.[remakeReferenceKey(focusedShot.id, kind)]?.taskId || batch}
              onClick={() => void importRemakeReference(focusedShot, kind)}>导入{remakeReferenceLabels[kind]}</button>)}
          </div></details>
        </div>}
        {originalSrc && sourcePreview === "original" ? <video key={`${originalSrc}:${originalOffset}`} aria-label="原片预览"
          controls preload="metadata" src={`${originalSrc}#t=${originalOffset},${originalEnd ?? ""}`} />
          : sourcePreview === "reference" && focusedReferenceKind ? referencePreviewSrc
            ? <video key={referencePreviewSrc} aria-label={`${remakeReferenceLabels[focusedReferenceKind]}预览`} controls preload="metadata" src={referencePreviewSrc} />
            : <div className="drama-shot-preview-empty"><Icon name="video-camera" />
              <span role="status">{focusedReference?.taskId || focusedReference?.referenceRequest ? "参考视频生成中…"
                : finishingWhite && !focusedReference?.error ? "正在处理白模视频…" : "暂无参考视频"}</span>
              {finishingWhite && focusedReference?.error && focusedReference.reference && <button type="button" onClick={() => {
                const reference = focusedReference.reference;
                if (!reference) return;
                updateMedia(focusedReferenceKey, ({ error: _error, ...saved }) => saved);
                void ensureWhiteReference(focusedReferenceKey, reference).catch(() => undefined);
              }}>重试白模处理</button>}</div>
          : originalSrc && sourcePreview === "compare" && focusedMedia?.reference ? <div className="short-drama-remake__comparison">
            <div><span>原片</span><video ref={comparisonSource} aria-label="对比原片" preload="metadata" muted
              src={`${originalSrc}#t=${originalOffset},${originalEnd ?? ""}`} /></div>
            <div><span>转绘</span><video controls preload="metadata" aria-label="对比成片" src={toolMediaSrc(focusedMedia.reference)}
              onPlay={event => {
                const first = comparisonSource.current;
                if (!first) return;
                first.currentTime = originalOffset + event.currentTarget.currentTime;
                void first.play().catch(() => undefined);
              }} onPause={() => comparisonSource.current?.pause()} onEnded={() => comparisonSource.current?.pause()}
              onSeeking={event => { const first = comparisonSource.current; if (first) first.currentTime = originalOffset + event.currentTarget.currentTime; }}
              onRateChange={event => { const first = comparisonSource.current; if (first) first.playbackRate = event.currentTarget.playbackRate; }} /></div>
          </div> : previewMedia?.reference ? <video key={toolMediaSrc(previewMedia.reference)} aria-label={showSample ? "样片预览" : "片段预览"}
          controls preload="metadata" src={toolMediaSrc(previewMedia.reference)} /> : <div className="drama-shot-preview-empty">
          <Icon name="play" />
          {previewMedia?.taskId ? <span role="status">{showSample ? "正在生成样片…" : "正在生成成片…"}</span> : <>
            <span>未生成内容</span>
            <div><button type="button" disabled={disabled || episodeBusy || !selected || !!focusedMedia?.taskId || submitting.has(focusedShot.id)}
              onClick={() => { setShowSample(false); void generate(focusedShot); }}>立即生成</button>
            <button type="button" disabled={disabled || batch || !selected || !!focusedSample?.taskId || submitting.has(sampleId(focusedShot.id))}
              onClick={() => { setShowSample(true); void generate(focusedShot, false, true); }}>生成样片</button></div>
          </>}
        </div>}
        {(sourcePreview === "reference" ? focusedReference?.error : previewMedia?.error) &&
          <p className="short-drama-error" role="alert">{sourcePreview === "reference" ? focusedReference?.error : previewMedia?.error}</p>}
        <div className="short-drama-production__tools">
          <button type="button" disabled={episodeBusy || !!focusedMedia?.taskId} onClick={() => chooseCloud(focusedShot)}>从云端选择视频</button>
          <button type="button" disabled={episodeBusy || !!focusedMedia?.taskId} onClick={() => void chooseLocal(focusedShot)}>上传视频</button>
          <button type="button" disabled={episodeBusy || !!focusedMedia?.taskId} onClick={() => setSharedPicker("video")}>从共享资产选视频</button>
        </div>
      </div>}
      <div className={compactToolbar ? "drama-remake-shot-rail" : "drama-shot-rail"}>
      <div className="short-drama-production__tools drama-shot-rail-tools" role="toolbar" aria-label="分镜编辑">
        <div className="drama-shot-rail-tools__primary"><button type="button" aria-label="批量" aria-pressed={previewShots !== null && shotSelectionMode === "batch"} onClick={() => {
          setPreviewShots(previewShots && shotSelectionMode === "batch" ? null : []); setShotSelectionMode("batch");
        }}>{compactToolbar && <JimengIcon name="storyboardMulti" size="14" />}{previewShots && shotSelectionMode === "batch" ? "退出批量" : "批量"}</button>
        <button type="button" aria-label="智能预演" aria-pressed={previewShots !== null && shotSelectionMode === "preview"} onClick={() => {
          setPreviewShots(previewShots && shotSelectionMode === "preview" ? null : []); setShotSelectionMode("preview");
        }}>{compactToolbar && <Film size={14} />}{previewShots && shotSelectionMode === "preview" ? "退出智能预演" : "智能预演"}</button>
        {remakeShots && (["motion", "white"] as const).map(kind => <button type="button" key={kind} disabled={batch}
          aria-pressed={previewShots !== null && shotSelectionMode === kind} onClick={() => {
            setPreviewShots(previewShots && shotSelectionMode === kind ? null : []); setShotSelectionMode(kind);
          }}>{compactToolbar && (kind === "motion" ? <JimengIcon name="storyboardMotion" size="14" /> : <JimengIcon name="storyboardWhite" size="14" />)}
          {previewShots && shotSelectionMode === kind ? `退出${remakeReferenceLabels[kind]}` : remakeReferenceLabels[kind]}</button>)}</div>
        <div className="drama-shot-rail-tools__secondary">
          {compactToolbar && <button type="button" disabled={!timelineAvailable} onClick={() => setEditingTimeline("subtitle")}><JimengIcon name="storyboardSubtitles" size="14" />添加字幕</button>}
          <button className="drama-shot-soundtrack-trigger" type="button" disabled={!timelineAvailable}
            onClick={() => { setSoundtrackMode("生成配乐"); setEditingTimeline("timeline"); }}>{compactToolbar ? <JimengIcon name="storyboardMusic" size="14" /> : <Music2 size={14} />}生成配乐</button>
          {compactToolbar && <button type="button" disabled={!timelineAvailable} onClick={() => setEditingTimeline("timeline")}><JimengIcon name="storyboardTimeline" size="14" />多轨编辑器</button>}
        </div>
      </div>
      {previewShots ? <div className="short-drama-production__tools drama-shot-rail-selection"><label><input type="checkbox" checked={!!selectableShots.length && selectableShots.every(item => previewShots.includes(item.id))}
          disabled={!selectableShots.length} onChange={event => setPreviewShots(event.target.checked ? selectableShots.map(item => item.id) : [])} />全选</label>
          <span role="status">已选 {previewShots.length} 个</span>
          {referenceTool === "motion" && motionProviders.length > 1 && <CreateSelect ariaLabel="动捕供应商" options={motionProviders} value={motionProviderId ?? null}
            onChange={motionProviderId => updateRef.current(current => current.remake ? { ...current, remake: { ...current.remake, motionProviderId } } : current)} />}
          <button type="button" disabled={disabled || batch || (referenceTool !== "motion" && !selected) || !selectableShots.some(item => previewShots.includes(item.id))} onClick={() => {
            const chosen = selectableShots.filter(item => previewShots.includes(item.id));
            if (!chosen.length) return;
            if (referenceTool) { void generateRemakeReferences(chosen, referenceTool); return; }
            const sample = shotSelectionMode === "preview";
            setActiveShot(chosen[0]?.id ?? ""); setShowSample(sample); setPreviewShots(null); void generateMissing(chosen, sample);
          }}>{referenceTool === "motion" ? "生成动捕视频" : referenceTool === "white" ? "生成白模参考"
            : shotSelectionMode === "preview" ? "开始智能预演" : "批量生成缺失片段"}</button></div> : null}
      <div className="short-drama-shot-editor__timeline" aria-label="分镜时间线">
        {definitions.map((item, index) => {
          const label = `片段 ${String(index + 1).padStart(2, "0")}`;
          const sample = project.production?.[sampleId(item.id)];
          const result = project.production?.[item.id];
          const generatedReference = result?.remakeReferenceKind && project.production?.[remakeReferenceKey(item.id, result.remakeReferenceKind)];
          const whiteProcessing = result?.remakeReferenceKind === "white" && generatedReference?.reference?.kind === "local_result" && !generatedReference.referencePreviewPath;
          const status = result?.taskId ? "成片生成中" : result?.error ? "成片生成失败" : result?.reference ? "成片就绪" : "待生成";
          return <div key={item.id}>
            <button type="button" className="drama-shot-tile" aria-pressed={item.id === focusedShot.id} onClick={() => { setAutoPlayShot(undefined); setActiveShot(item.id); }} onKeyDown={event => {
              if (event.key !== "ArrowLeft" && event.key !== "ArrowRight") return;
              const next = definitions[index + (event.key === "ArrowLeft" ? -1 : 1)];
              if (!next) return;
              event.preventDefault();
              setAutoPlayShot(undefined); setActiveShot(next.id);
              const entry = event.key === "ArrowLeft" ? event.currentTarget.parentElement?.previousElementSibling
                : event.currentTarget.parentElement?.nextElementSibling;
              entry?.querySelector<HTMLButtonElement>(".drama-shot-tile")?.focus();
            }}>
              <ShotThumbnail path={result?.reference?.path} pending={!!result?.taskId} />
              {compactToolbar && <span className="drama-shot-readiness" data-ready={!!result?.reference} data-status={status} aria-label={status} />}
              <strong>{label}{compactToolbar && shotDuration(item.prompt) ? <small>{shotDuration(item.prompt)}s</small> : null}</strong>
              {!compactToolbar && <small>{shotDuration(item.prompt) ? `${shotDuration(item.prompt)}s · ` : ""}{status}</small>}
              {!compactToolbar && result?.remakeReferenceKind && <small>{remakeReferenceLabels[result.remakeReferenceKind]}{generatedReference?.taskId || generatedReference?.referenceRequest
                ? "生成中" : generatedReference?.error ? "生成失败" : whiteProcessing ? "处理中" : generatedReference?.reference ? "已就绪" : ""}</small>}
              {!compactToolbar && (sample?.taskId || sample?.reference || sample?.error) ? <small>{sample.taskId ? "样片生成中" : sample.error ? "样片生成失败" : "样片就绪"}</small> : null}
            </button>
            {compactToolbar && !previewShots && <>
              {index === 0 && <button className="drama-shot-insert drama-shot-insert--first" type="button" aria-label="在首个片段前新增片段" data-tooltip="新增片段"
                disabled={disabled || episodeBusy} onClick={() => openShotInsertion(0)}><Icon name="plus" size="xs" /></button>}
              <button className="drama-shot-insert" type="button" aria-label={`在${label}后新增片段`} data-tooltip="新增片段"
                disabled={disabled || episodeBusy} onClick={() => openShotInsertion(index + 1)}><Icon name="plus" size="xs" /></button>
            </>}
            {compactToolbar && !previewShots && !!result?.variants?.length && <button type="button" className="drama-shot-history-trigger" aria-label={`${label}历史记录`}
              data-tooltip="历史记录" onClick={() => { setActiveShot(item.id); openDialog("shot"); }}><Icon name="clock" size="xs" /></button>}
            {previewShots ? <label><input type="checkbox" aria-label={`选择${label}`} checked={previewShots.includes(item.id)} disabled={!selectableShots.some(shot => shot.id === item.id)}
              onChange={event => setPreviewShots(event.target.checked ? [...previewShots, item.id] : previewShots.filter(id => id !== item.id))} />{shotSelectionMode === "preview" ? "预演" : "选择"}</label> : null}
          </div>;
        })}
      </div>
      </div>
      {!compactToolbar && <div className="short-drama-production__tools">
        <div>
          <button type="button" disabled={episodeBusy || definitions[0]?.id === focusedShot.id} onClick={() => moveShot(focusedShot, -1)}>前移</button>
          <button type="button" disabled={episodeBusy || definitions.at(-1)?.id === focusedShot.id} onClick={() => moveShot(focusedShot, 1)}>后移</button>
        </div>
        <button type="button" disabled={episodeBusy || !!focusedMedia?.taskId || submitting.has(focusedShot.id)}
          onClick={() => writeShots(definitions.filter(item => item.id !== focusedShot.id))}>删除分镜</button>
      </div>}
    </section> : null}
    {edit ? <textarea className="short-drama-production__text" aria-label={document === "shots" ? "分镜文本" : "资产设定文本"}
      value={body} disabled={disabled || episodeBusy} onChange={event => {
        updatePlan(event.target.value);
      }} /> : null}
    {!visible.length ? <p className="short-drama-empty">{body && !definitions.length ? "没有识别到条目。可在编辑区补上“## 角色：名称”或“## 镜头：名称”等标题。" : `暂无${kind}，可手动添加或从剧本生成。`}</p> : null}
    {(!showingBoard || shotView === "grid") ? <div className="short-drama-production__grid">
      {visible.map(item => {
        const state = project.production?.[item.id];
        const reference = state?.reference;
        const media = reference && toolMediaSrc(reference);
        const working = !!state?.taskId || submitting.has(item.id);
        return <article key={item.id}>
          <div className="short-drama-production__media">{media ? (mediaType === "video" ? <video src={media} controls preload="metadata" />
            : <img src={media} alt={item.name} />) : <Icon name={mediaType === "video" ? "video-camera" : "image"} />}</div>
          <strong>{item.name}</strong><details><summary>设定</summary><p>{item.prompt}</p></details>
          {state?.error ? <p className="short-drama-error" role="alert">{state.error}</p> : null}
          <footer>
            {item.kind === "镜头" ? <button type="button" onClick={() => { setActiveShot(item.id); setShotView("list"); }}>编辑片段</button> : null}
            {item.kind === "角色" ? <button type="button" onClick={() => setLookCharacter(item.id)}>角色形象</button> : null}
            <button type="button" disabled={working || episodeBusy} onClick={() => chooseCloud(item)}>从云端选择</button>
            <button type="button" disabled={working || episodeBusy} onClick={() => void chooseLocal(item)}>上传</button>
            <button type="button" disabled={working || item.kind === "镜头" && !reference} onClick={() => openShare(item)}>加入共享资产</button>
            <button type="button" disabled={disabled || working || episodeBusy || !selected} onClick={() => void generate(item)}>{working ? "生成中…" : mediaType === "video" ? "生成视频" : "生成形象"}</button>
            {reference?.path ? <button type="button" onClick={() => {
              if (reference.path) void sendCreateToolResultToCanvas({ kind: "media", path: reference.path }).catch(failure => setIssue(backendErrorMessage(failure)));
            }}>添加到画布</button> : null}
          </footer>
        </article>;
      })}
    </div> : null}
    {(!compactToolbar || shotView === "grid" || !focusedShot) && <form className="short-drama-production__tools" onSubmit={event => {
      event.preventDefault();
      const name = newName.trim().replace(/[\r\n]/g, " ");
      if (!name || definitions.some(item => item.kind === kind && item.name === name)) return;
      updatePlan([body.trim(), `## ${kind}：${name}\n${newPrompt.trim()}`].filter(Boolean).join("\n\n"));
      setNewName(""); setNewPrompt("");
    }}><input aria-label={`新${kind}名称`} placeholder={`新${kind}名称`} value={newName} maxLength={50} onChange={event => setNewName(event.target.value)} />
      <input aria-label={`新${kind}描述`} placeholder="设定描述" value={newPrompt} onChange={event => setNewPrompt(event.target.value)} />
      <button type="submit" disabled={disabled || episodeBusy || !newName.trim()}>新建{kind}</button></form>}
    {issue ? <p className="short-drama-error" role="alert">{issue}</p> : null}
    <div className={`short-drama-doc-actions${compactToolbar ? " drama-board-document-actions" : ""}${remakeAssets ? " drama-remake-library__footer" : ""}`}>
      {remakeAssets && <>{assetLibraryNotice}<button type="button" onClick={onBackSources}>回到原片</button></>}
      {(!project.remake || document === "shots") && <button type="button" disabled={disabled || episodeBusy}
      onClick={() => project.remake ? onGeneratePlan(currentEpisode) : document === "assets" ? onGeneratePlan() : openDialog("plan")}>
      {document === "assets" ? "剧本资产拆解" : project.remake ? "重新生成脚本" : "生成脚本"}</button>}
      {document === "assets" ? <button type="button" onClick={() => missingVisuals ? openDialog("references") : onOpenEpisodes()}>生成分集视频</button> : null}
      {document === "shots" && !project.remake ? <button type="button" disabled={disabled || episodeBusy} onClick={() => openDialog("import")}>我有脚本</button> : null}
      {document === "shots" ? <button type="button" disabled={disabled || !allShotsReady || !!assemblyId || assembling} onClick={() => void assemble()}>
        {assemblyId || assembling ? "正在合成…" : "合成分镜视频"}</button> : null}
      {document === "shots" && missing.length && !episodeBusy ? <button type="button"
        disabled={disabled || !selected || batch || !!assemblyId} onClick={() => {
          setAutoAssemble(episodeNumber);
          void generateMissing(missing);
        }}>生成本集视频</button> : null}
      {episodeBusy ? <button type="button" onClick={() => setAutoAssemble(null)}>停止自动合成</button> : null}
    </div>
    {document === "shots" && assembly?.error ? <p className="short-drama-error" role="alert">{assembly.error}</p> : null}
    {document === "shots" && assembly?.path ? <div className="short-drama-video-result">
      <video aria-label="分镜成片" src={toMediaSrc(assembly.path)} controls />
      <button type="button" onClick={() => { if (assembly.path) void exportVideo(assembly.path, `第 ${episodeNumber} 集`); }}>导出本集</button>
      <button type="button" onClick={() => {
        const path = assembly.path;
        if (path) void sendCreateToolResultToCanvas({ kind: "media", path }).catch(failure => setIssue(backendErrorMessage(failure)));
      }}>把成片添加到画布</button>
    </div> : null}
    {document === "shots" && editingTimeline ? <Suspense fallback={<p role="status">正在打开多轨剪辑…</p>}>
      <DramaTimeline key={episodeNumber} canvasId={canvasId} episode={episodeNumber} name={`${project.title} · 第 ${episodeNumber} 集`}
        ratio={project.preferences.ratio} inputs={timelineInputs} models={models} saved={project.episodeTimelines?.[episodeNumber]}
        startWithSubtitle={editingTimeline === "subtitle"} timelineAddon={{
          button: <button ref={soundtrackAnchor} className="drama-score-toolbar-button" type="button" aria-expanded={!!soundtrackMode} disabled={!timelineAvailable}
            onClick={() => setSoundtrackMode(value => value ? undefined : "生成音频")}><AudioLines size={14} />生成音频</button>,
          panel: soundtrackMode ? <ShortDramaSoundtrackPanel mode={soundtrackMode} anchor={soundtrackAnchor} draft={soundtrackDraft}
            onDraftChange={patch => setSoundtrackDrafts(drafts => ({ ...drafts, [episodeNumber]: { ...soundtrackDraft, ...drafts[episodeNumber], ...patch } }))}
            busy={Boolean(pendingScore && !pendingScore.error)}
            seedModels={seedAudioModels.map(model => ({ key: dramaModelKey(model), providerName: model.providerName }))}
            onGenerate={draft => void makeSoundtrack(draft)}
            onClose={() => setSoundtrackMode(undefined)} episodeResources={(savedTimeline?.clips ?? timelineInputs).map(item => item.name)} /> : null,
          assets: scoreAssets,
          pending: episodePending,
          onPosition: position => { soundtrackPosition.current = position; },
          onPlaced: path => changeScoreAssets(assets => assets.map(asset => {
            if (asset.path !== path) return asset;
            const { autoAt, ...placed } = asset;
            return placed;
          })),
          onRename: (path, name) => changeScoreAssets(assets => assets.map(asset => asset.path === path ? { ...asset, name } : asset)),
          onEditPrompt: (path, description) => changeScoreAssets(assets => assets.map(asset => asset.path === path ? { ...asset, description } : asset)),
          onRegenerate: (path, offset) => {
            const asset = scoreAssets.find(item => item.path === path);
            if (asset?.description) void makeSoundtrack({
              description: asset.description, sampleRate: asset.sampleRate ?? 44100, references: asset.references ?? [],
              model: asset.model ?? "standard", modelKey: asset.modelKey,
            }, offset);
          },
          onRemove: path => changeScoreAssets(assets => assets.filter(asset => asset.path !== path)),
          onRetry: () => {
            if (!episodePending?.error) return;
            void makeSoundtrack(episodePending.draft, episodePending.offset);
          },
          onDismiss: () => setPendingScore(undefined),
        }}
        onUseCompleted={job => { if (job.outputPath) { updateAssembly({ id: job.id, path: job.outputPath }); setEditingTimeline(null); setSoundtrackMode(undefined); } }}
        onClose={() => { setEditingTimeline(null); setSoundtrackMode(undefined); soundtrackPosition.current = 0; }} onSave={apply => onUpdate(current => ({ ...current,
          episodeTimelines: { ...current.episodeTimelines, [episodeNumber]: apply(current.episodeTimelines?.[episodeNumber] ?? {}) },
        }))} />
    </Suspense> : null}
    {dialog}
    {sharedDialogs}
  </div>;
}
