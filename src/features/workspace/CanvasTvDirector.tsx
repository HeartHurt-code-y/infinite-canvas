import { useCallback, useEffect, useId, useLayoutEffect, useMemo, useRef, useState, type FormEvent, type Ref, type SetStateAction } from "react";
import { ArrowRight, FolderOpen, Minimize2, PanelsTopLeft, Plug, Share2, ShieldAlert, ShieldCheck, Terminal, X, type LucideIcon } from "lucide-react";
import * as v from "valibot";
import { CanvasSelect } from "../../components/CanvasSelect";
import { registerReferenceSlot } from "./canvasMcpControls";
import { ErrorAlert } from "../../components/ErrorAlert";
import { useEscapeHandler } from "../../components/escapeArbiter";
import { toast } from "../../lib/toast";
import {
  AGENT_NOTIFICATION_OPTIONS,
  isAgentCompletionNotification,
  notifyAgentCompletion,
} from "../../lib/agentNotification";
import {
  backendErrorDetails, backendErrorMessage, formatRawBackendError, generalSettingsClient, generationClient, getAgentAutoGenerateEnabled,
  getAgentCompletionNotification, isDesktopRuntime, pickPromptMultimodalFiles, promptMultimodalDefinitionForPath,
  promptNodeClient, subscribeAgentSettings, subscribeGenerationTextDeltas,
  readPromptMultimodalFiles, type AgentCompletionNotification, type GenerationTaskSummary, type PromptMultimodalInput, type PromptReferenceInput,
  type PromptGeminiPart,
} from "../../lib/backend";
import type { HomeComposerAttachment, HomeComposerPluginMention } from "../home/DesktopHomePluginCatalog";
import { setProjectSessionStatus } from "../home/projectSessionState";
import {
  buildDesktopAgentPrompt,
  executeDesktopAgentToolCall,
  parseDesktopAgentModelOutput,
  pickLocalDirectory,
  shouldUseDesktopAgent,
  type DesktopAgentApprovalRequest,
  type DesktopAgentToolRecord,
} from "./desktopAgentEngine";
import { assetArchiveKey, toggleArchiveId, updateCreateArchive, useCreateArchive } from "../create/createArchive";
import { customAgentSkillSchema, type CustomAgentSkill } from "../create/createAgentModel";
import { HomeSkillEditorDialog, type HomeSkillEditorMode } from "../home/HomeSkillEditorDialog";
import { CanvasFeatureAssetPicker, type ListFeatureAssets } from "./CanvasFeatureAssetPicker";
import type { CanvasFeatureTarget } from "./canvasFeatureCatalog";
import { LibTVMediaIcon, type LibTVMediaIconName } from "./LibTVMediaIcon";
import { STORYBOARD_ASSET_DRAG_TYPE, type StoryboardAsset, type StoryboardLayout } from "./storyboardProject";
import { TvDirectorScriptPresetDialog } from "./TvDirectorScriptPresetDialog";
import { TvDirectorMessageInput, type DirectorMention, type DirectorMessageEditor } from "./TvDirectorMessageInput";
import { DIRECTOR_WORKFLOW_LABEL, directorMessageText, emptyDirectorDraft, readDirectorDrafts, writeDirectorDrafts,
  type DirectorAttachment, type DirectorDraft, type DirectorMessage } from "./directorDraft";
import { TvDirectorRoleDialog, TvDirectorRoles } from "./TvDirectorRoles";
import { TvDirectorSkillPicker } from "./TvDirectorSkillPicker";
import { TvDirectorHistory } from "./TvDirectorHistory";
import { TvDirectorExecution, TvDirectorToolSteps } from "./TvDirectorExecution";
import { TvDirectorScreenplayTurn } from "./TvDirectorScreenplayTurn";
import { TvDirectorScreenplaySettings } from "./TvDirectorScreenplaySettings";
import {
  DirectorPickerScopes, directorMediaModelKey, directorModelKey as modelKey, directorReferenceGroups, directorReferenceOptionId,
  directorScopeIncludes, TvDirectorModelPicker, TvDirectorReferenceList, useDirectorLibraryAssets,
  type DirectorPickerScope, type DirectorReferenceChoice, type DirectorReferenceGroup, type DirectorReferenceSection,
} from "./TvDirectorComposerPickers";
import {
  bindDirectorRole, DIRECTOR_ROLES, loadDirectorRoles, saveDirectorRoles, subscribeDirectorRoles,
  type DirectorRole, type DirectorRoleBinding,
} from "./directorRoleCatalog";
import { buildSkillFromDraft as createSkillFromDraft, prepareDirectorSkill, type DirectorSkill } from "./directorSkills";
import {
  DIRECTOR_NODE_LABELS, DIRECTOR_SCRIPT_MODELS, DIRECTOR_TASKS, directorDefaultMode, directorDraftKey, directorModelForDraft, directorNodeKey, directorMediaTaskId, directorRequest, directorRunIds, directorToolSteps, loadDirectorHistory, saveDirectorDefaultMode,
  DIRECTOR_STORYBOARD_DRAFT, directorWelcomeTasks, newDirectorThread, parseDirectorReply, screenplayDirectorPlan,
  type DirectorCanvasContext, type DirectorHistory, type DirectorWelcomeAction,
  type DirectorJob, type DirectorMediaModelOption, type DirectorModelOption, type DirectorRunOptions, type DirectorRunPreview,
  type DirectorThread, type DirectorToolStep, type DirectorTurn, type DirectorSkillDraft,
} from "./tvDirector";
import { TASK_STATUS_LABELS, type AssetItem, type NodeModelSelection } from "./workspaceModel";
import type { ManuscriptAction } from "./screenplayManuscript";
import {
  mergeScreenplaySections, nextScreenplayEpisode, parseScreenplayStage, screenplayBrief, screenplayBriefText,
  screenplayDocumentVersion, screenplayStagePrompt, type ScreenplayBrief, type ScreenplaySnapshot, type ScreenplayStep,
} from "./screenplayCreation";
import { directorResizeEdges, useDirectorFloatingWindow } from "./useDirectorFloatingWindow";
import { createPortal } from "react-dom";
import {
  appendAgentMessage,
  compactAgentSession,
  formatThreadAsShareMarkdown,
  getAgentProjectPermission,
  listQueuedCommands,
  operateQueuedCommand,
  recordAgentAcpEvent,
  setAgentProjectPermission,
  splitReasoningAndContent,
  stageQueuedCommand,
  upsertAgentSession,
  type AgentClarificationQuestion,
  type AgentProjectPermissionRecord,
  type AgentQueuedCommandRecord,
} from "./agentLocalRuntime";
import {
  TvDirectorComputerUseStrip,
  TvDirectorContextMeter,
  TvDirectorDesktopHotPresets,
  TvDirectorMcpQuickEntry,
  TvDirectorPermissionDialog,
  TvDirectorQuestionPager,
  TvDirectorQueuedCommands,
  TvDirectorReasoningBlock,
  TvDirectorSlashSkillMenu,
} from "./TvDirectorAgentSubtrees";
import "./CanvasTvDirector.css";

type ScreenplayAction = { readonly kind: "answer"; readonly brief: ScreenplayBrief } | { readonly kind: "episode" };
const DIRECTOR_NOTIFICATION_KEY = "tv-director:completion-notification";
const DIRECTOR_DOCK_WIDTH_KEY = "tv-director:dock-width";
const AGENT_TOOL_TIMEOUT_MS = 11 * 60 * 1000;
const AGENT_MAX_PARALLEL_TOOLS = 5;

async function runWithAgentToolTimeout<T>(work: Promise<T>): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    return await Promise.race([
      work,
      new Promise<T>((_resolve, reject) => {
        timer = setTimeout(() => reject(new Error("工具执行超时（超过 11 分钟）")), AGENT_TOOL_TIMEOUT_MS);
      }),
    ]);
  } finally {
    if (timer !== undefined) clearTimeout(timer);
  }
}

async function mapWithAgentConcurrency<T, R>(
  items: readonly T[],
  limit: number,
  worker: (item: T) => Promise<R>,
): Promise<R[]> {
  const results = new Array<R>(items.length);
  let cursor = 0;
  const runnerCount = Math.min(Math.max(1, limit), items.length);
  const runners = Array.from({ length: runnerCount }, async () => {
    while (true) {
      const index = cursor;
      cursor += 1;
      if (index >= items.length) return;
      results[index] = await worker(items[index]!);
    }
  });
  await Promise.all(runners);
  return results;
}

export interface HomeDirectorLaunchRequest {
  readonly id: string;
  readonly text: string;
  readonly attachments?: readonly HomeComposerAttachment[] | undefined;
  readonly skill?: DirectorSkill | null | undefined;
  readonly plugins?: readonly HomeComposerPluginMention[] | undefined;
  readonly autoSend?: boolean | undefined;
  readonly computerUseWelcome?: boolean | undefined;
  readonly presetId?: string | undefined;
  readonly skillAssistant?: boolean | undefined;
  readonly editSkill?: CustomAgentSkill | undefined;
}

const SKILL_ASSISTANT_INTAKES = [
  { label: "从零聊出一个技能", prompt: "帮我从零创建一个新的创作技能，请先问我目标、输入和输出要求。" },
  { label: "基于当前对话创建技能", prompt: "请基于我们当前对话里的完整流程，帮我沉淀成一个可复用的技能草稿。" },
  { label: "基于当前画布创建技能", prompt: "请结合当前画布上的节点与工作流，帮我总结并生成一个可复用的技能草稿。", useCanvas: true },
  { label: "更新我的技能", prompt: "我想更新一个已有的本地技能，请告诉我需要确认哪些修改点。" },
  { label: "自测我的技能", prompt: "请帮我检查当前选中技能的规则漏洞，并设计 2 个测试用例验证效果。" },
] as const;

function constrainDockWidth(width: number) {
  const max = Math.min(600, Math.max(0, window.innerWidth - 64));
  return Math.round(Math.max(Math.min(320, max), Math.min(max, width)));
}

function loadDirectorNotification(): AgentCompletionNotification {
  try {
    const value = localStorage.getItem(DIRECTOR_NOTIFICATION_KEY);
    if (value === "inApp" || value === "system" || value === "off") return value;
    // 旧版把系统通知拆成 silent / sound，统一映射到桌面原生系统通知。
    if (value === "silent" || value === "sound") return "system";
    return "inApp";
  } catch {
    return "inApp";
  }
}

type Source = CanvasFeatureTarget & PromptReferenceInput;
type DirectorFavoriteCollection = "favoriteDirectorReferences" | "favoriteAssets" | "favoriteDirectorModels";
type ReferenceFilter = "all" | DirectorReferenceGroup;
const referenceCategories = ["all", ...directorReferenceGroups] as const;
const referencePageSize = 10;
const referenceTime = new Intl.DateTimeFormat("zh-CN", { month: "numeric", day: "numeric", hour: "2-digit", minute: "2-digit", hour12: false });
const storyboardWelcomeIcons: Partial<Record<DirectorWelcomeAction, string>> = {
  skill: "skill", canvas: "skill", presets: "script", adapt: "adaptation", storyboard: "storyboard", optimize: "storyboard",
};

function DirectorIconButton({ label, icon: Icon, onClick, pressed, disabled, size = 18, buttonRef }: {
  readonly label: string;
  readonly icon: LibTVMediaIconName | LucideIcon;
  readonly onClick: () => void;
  readonly pressed?: boolean;
  readonly disabled?: boolean;
  readonly size?: number;
  readonly buttonRef?: Ref<HTMLButtonElement>;
}) {
  return <button ref={buttonRef} type="button" className="tv-director__icon" aria-label={label} data-tooltip={label}
    aria-pressed={pressed} disabled={disabled} onClick={onClick}>
    {typeof Icon === "string" ? <LibTVMediaIcon name={Icon} size={size} /> : <Icon size={size} aria-hidden="true" />}
  </button>;
}

const matchModelId = (id: string) => id.split("/").at(-1)?.toLowerCase().replace(/[^a-z0-9]/g, "");
const presetModels = [...DIRECTOR_SCRIPT_MODELS.models].sort((left, right) =>
  Number(right.key === DIRECTOR_SCRIPT_MODELS.defaultKey) - Number(left.key === DIRECTOR_SCRIPT_MODELS.defaultKey));

function screenplayModelOption(model: DirectorModelOption): DirectorModelOption {
  if (model.label !== model.remoteModelId) return model;
  const preset = presetModels.find(item => [item.key, item.label].some(id => matchModelId(id) === matchModelId(model.remoteModelId)));
  return preset ? { ...model, label: preset.label } : model;
}
const qualityOptions = [
  { value: "auto", label: "自动" },
  { value: "hd", label: "高清", icon: <LibTVMediaIcon name="hd" size={15} /> },
];

export function CanvasTvDirector({ canvasId, open, onClose, models, modelsReady, mediaModels, defaultModel, nodeKeys, getCanvasContext, getSources,
  getProjectAssets, getReferenceTask, listAssets, assetReference, importFile, assetProviderId, onApply, onLocate, onRun, describeRun, storyboard, referenceRequest, onReferenceHandled,
  assetReferenceRequest, onAssetReferencesHandled,
  manuscriptRequest, onManuscriptHandled,
  initialPromptRequest, onInitialPromptHandled,
  onImportLocalPaths,
  manuscriptEditorKey,
  manuscriptGuideStep, onManuscriptGuideAction,
  screenplayEntry, screenplayNode, onScreenplayEntryHandled, onDirectorGuideStart, directorGuideStep, onDirectorGuideAdvance,
  onWorkingChange }: {
  readonly canvasId: string;
  readonly open: boolean;
  readonly onClose: () => void;
  readonly models: readonly DirectorModelOption[];
  readonly modelsReady: boolean;
  readonly mediaModels: readonly DirectorMediaModelOption[];
  readonly defaultModel: NodeModelSelection;
  readonly nodeKeys: ReadonlySet<string>;
  readonly getCanvasContext: (keys: readonly string[], includeCanvas: boolean) => {
    context: DirectorCanvasContext; sources: DirectorTurn["sources"]; sourceVersions: NonNullable<DirectorTurn["sourceVersions"]>;
  };
  readonly getSources: (kind: AssetItem["kind"]) => readonly Source[];
  readonly getProjectAssets: () => readonly StoryboardAsset[];
  readonly getReferenceTask: (key: string, taskId?: string) => Pick<GenerationTaskSummary, "status" | "createdAt" | "completedAt"> | undefined;
  readonly listAssets: ListFeatureAssets;
  readonly assetReference: (asset: AssetItem) => PromptReferenceInput | null;
  readonly importFile: (kind: AssetItem["kind"], path: string | null, signal: AbortSignal) => Promise<AssetItem | null>;
  readonly assetProviderId?: string | undefined;
  readonly onApply: (turn: DirectorTurn, panelLeft: number) => Record<string, string> | undefined;
  readonly onLocate: (keys: readonly string[], panelLeft: number) => void;
  readonly onRun: (turn: DirectorTurn, jobs: readonly DirectorJob[], saveJob: (job: DirectorJob) => void,
    setProgress: (progress: string) => void, signal: AbortSignal, options?: DirectorRunOptions) => Promise<void>;
  readonly describeRun: (turn: DirectorTurn, id: string) => DirectorRunPreview;
  readonly storyboard?: {
    readonly layout: StoryboardLayout;
    readonly onChange: (next: Partial<StoryboardLayout>) => void;
    readonly assetsVisible: boolean;
    readonly openScript: (key: string) => void;
    readonly openFilm: (turn: DirectorTurn, draftId: string) => Promise<void>;
  } | undefined;
  readonly referenceRequest?: { readonly id: string; readonly assets: readonly StoryboardAsset[] } | null;
  readonly assetReferenceRequest?: { readonly id: string; readonly references: readonly PromptReferenceInput[] } | null;
  readonly onAssetReferencesHandled?: (id: string) => void;
  readonly onReferenceHandled?: (id: string) => void;
  readonly manuscriptRequest?: (ManuscriptAction & { readonly id: string; readonly title: string }) | null;
  readonly onManuscriptHandled?: (id: string) => void;
  readonly initialPromptRequest?: HomeDirectorLaunchRequest | null;
  readonly onInitialPromptHandled?: (id: string) => void;
  readonly onImportLocalPaths?: ((paths: readonly string[]) => Promise<void>) | undefined;
  readonly manuscriptEditorKey?: string | null;
  readonly manuscriptGuideStep?: number | undefined;
  readonly onManuscriptGuideAction?: (action: "open-preset" | "cancel-preset" | "confirm-preset" | "send") => void;
  readonly screenplayEntry: "compose" | "settings" | null;
  readonly screenplayNode: {
    readonly read: (key: string) => ScreenplaySnapshot | null;
    readonly create: (key: string, panelLeft: number) => Promise<void>;
    readonly write: (key: string, previous: string, document: string, title?: string, slug?: string) => Promise<void>;
    readonly open: (key: string, section: string) => void;
  };
  readonly onScreenplayEntryHandled: () => void;
  readonly onDirectorGuideStart: () => void;
  readonly directorGuideStep?: number | undefined;
  readonly onDirectorGuideAdvance: () => void;
  readonly onWorkingChange?: ((working: boolean) => void) | undefined;
}) {
  const storageKey = "canvas-tv-director:v1:" + canvasId;
  const draftStorageKey = storageKey + ":drafts";
  const [history, setHistory] = useState(() => loadDirectorHistory(storageKey));
  const historyRef = useRef(history);
  const [drafts, setDrafts] = useState(() => readDirectorDrafts(draftStorageKey, new Set(history.threads.map(thread => thread.id))));
  const draftsRef = useRef(drafts);
  const draftsDirty = useRef(false);
  const [view, setView] = useState<"chat" | "history" | "attachments">("chat");
  const [screenplayHistoryOpen, setScreenplayHistoryOpen] = useState(false);
  const [defaultMode, setDefaultMode] = useState<"manual" | "automatic">(() =>
    isDesktopRuntime() && getAgentAutoGenerateEnabled() ? "automatic" : directorDefaultMode());
  const [presetOpen, setPresetOpen] = useState(false);
  const [screenplaySurface, setScreenplaySurface] = useState(false);
  // LibTV Desktop 的 Agent 收起也要走完整的 280ms 反放：先保留 DOM 再隐藏。
  const [present, setPresent] = useState(open);
  const [dockWidth, setDockWidth] = useState(() => {
    try { return Number(localStorage.getItem(DIRECTOR_DOCK_WIDTH_KEY)) || 400; }
    catch { return 400; }
  });
  const dockDrag = useRef<{ id: number; x: number; width: number; current: number } | null>(null);
  const [customRoles, setCustomRoles] = useState(loadDirectorRoles);
  const [roleDialog, setRoleDialog] = useState<{ initial: DirectorRole | null; importMode: boolean; asSkill?: boolean } | null>(null);
  const [rolePanel, setRolePanel] = useState(false);
  const [skillOpen, setSkillOpen] = useState(false);
  const [skillEditorMode, setSkillEditorMode] = useState<HomeSkillEditorMode | null>(null);
  const [editingSkillId, setEditingSkillId] = useState<string | null>(null);
  const closeSkills = useCallback(() => setSkillOpen(false), []);
  const [picker, setPicker] = useState<AssetItem["kind"] | null>(null);
  const [issue, setIssue] = useState("");
  const [checking, setChecking] = useState(false);
  const [busy, setBusy] = useState(false);
  const [screenplayPreview, setScreenplayPreview] = useState("");
  const [stoppingScreenplay, setStoppingScreenplay] = useState(false);
  const [focusedConfirmation, setFocusedConfirmation] = useState<string | null>(null);
  const [runProgress, setRunProgress] = useState("");
  const [reviewedDetails, setReviewedDetails] = useState<Readonly<Record<string, DirectorRunPreview>>>({});
  const [runningTurn, setRunningTurn] = useState<string | null>(null);
  const [openingFilm, setOpeningFilm] = useState(false);
  const [desktopPlugins, setDesktopPlugins] = useState<readonly HomeComposerPluginMention[]>([]);
  const [computerUseWelcome, setComputerUseWelcome] = useState(false);
  const [pendingApproval, setPendingApproval] = useState<{
    readonly turnId: string;
    readonly request: DesktopAgentApprovalRequest;
    readonly resolve: (decision: "once" | "session" | "deny") => void;
  } | null>(null);
  const sessionApprovedKindsRef = useRef<Set<string>>(new Set());
  const [pendingHomeAutoSend, setPendingHomeAutoSend] = useState<HomeDirectorLaunchRequest | null>(null);
  const [queuedCommands, setQueuedCommands] = useState<readonly AgentQueuedCommandRecord[]>([]);
  const [mcpQuickOpen, setMcpQuickOpen] = useState(false);
  const [permissionDialogOpen, setPermissionDialogOpen] = useState(false);
  const [agentPermission, setAgentPermission] = useState<AgentProjectPermissionRecord>({
    canvasId,
    policy: "ask",
    allowFiles: true,
    allowTerminal: false,
    allowInternet: true,
    budgetThreshold: 0,
    budgetSpent: 0,
    updatedAt: 0,
  });
  const [slashIndex, setSlashIndex] = useState(0);
  const [slashDismissed, setSlashDismissed] = useState(false);
  const [clarificationQuestions, setClarificationQuestions] = useState<readonly AgentClarificationQuestion[]>([]);
  const [compacting, setCompacting] = useState(false);
  const prevDirectorActiveRef = useRef(false);
  useEffect(() => {
    const waiting = pendingApproval !== null || clarificationQuestions.length > 0;
    const running = runningTurn !== null || busy;
    if (waiting) {
      prevDirectorActiveRef.current = true;
      setProjectSessionStatus(canvasId, "waiting");
    } else if (running) {
      prevDirectorActiveRef.current = true;
      setProjectSessionStatus(canvasId, "running");
    } else if (prevDirectorActiveRef.current) {
      prevDirectorActiveRef.current = false;
      setProjectSessionStatus(canvasId, "completed");
    }
  }, [busy, canvasId, clarificationQuestions.length, pendingApproval, runningTurn]);
  const runControl = useRef<AbortController | null>(null);
  const [notification, setNotification] = useState<AgentCompletionNotification>(() =>
    isDesktopRuntime() ? getAgentCompletionNotification() : loadDirectorNotification());
  const [headerMenu, setHeaderMenu] = useState<"settings" | "layout" | "attachments" | null>(null);
  const [projectPicker, setProjectPicker] = useState(false);
  const [mediaPicker, setMediaPicker] = useState(false);
  const [referenceQuery, setReferenceQuery] = useState("");
  const [referenceScope, setReferenceScope] = useState<DirectorPickerScope>("all");
  const [referenceCategory, setReferenceCategory] = useState<ReferenceFilter | null>(null);
  const [referenceShown, setReferenceShown] = useState<Partial<Record<DirectorReferenceGroup, number>>>({});
  const [mention, setMention] = useState<DirectorMention | null>(null);
  const [referenceFocus, setReferenceFocus] = useState<string | null>(null);
  const [referenceKeyboard, setReferenceKeyboard] = useState(false);
  const [dropActive, setDropActive] = useState(false);
  const handledReference = useRef<string | null>(null);
  const handledAssetReferences = useRef<string | null>(null);
  const handledManuscript = useRef<string | null>(null);
  const handledInitialPrompt = useRef<string | null>(null);
  const notificationsRef = useRef(notification);
  const inFlight = useRef<string | null>(null);
  const screenplayRun = useRef<{ id: string; body: string; hasReply: boolean; submitted?: boolean; stopRequested?: boolean } | null>(null);
  const pickingFiles = useRef(false);
  const panel = useRef<HTMLElement>(null);
  const panelMotion = useRef<Animation | null>(null);
  useEffect(() => {
    if (open) setPresent(true);
  }, [open]);
  useEffect(() => {
    if (open || !present) return;
    const timer = window.setTimeout(() => setPresent(false), 280);
    return () => window.clearTimeout(timer);
  }, [open, present]);
  useLayoutEffect(() => {
    const element = panel.current;
    if (!element || storyboard) return;
    if (open) {
      panelMotion.current?.cancel();
      panelMotion.current = element.animate([
        { transform: "translateY(24px) scale(.96)", opacity: 0 },
        { transform: "translateY(0) scale(1)", opacity: 1 },
      ], { duration: 280, easing: "cubic-bezier(.2, 0, 0, 1)" });
    } else if (present) {
      panelMotion.current?.cancel();
      const animation = element.animate([
        { transform: "translateY(0) scale(1)", opacity: 1 },
        { transform: "translateY(24px) scale(.96)", opacity: 0 },
      ], { duration: 280, easing: "cubic-bezier(.2, 0, 0, 1)", fill: "forwards" });
      panelMotion.current = animation;
      animation.onfinish = () => {
        if (panelMotion.current === animation) panelMotion.current = null;
        animation.cancel();
      };
    }
  }, [open, present, storyboard]);
  const composer = useRef<DirectorMessageEditor>(null);
  const composerForm = useRef<HTMLFormElement>(null);
  const skillAnchor = useRef<HTMLButtonElement>(null);
  const modelAnchor = useRef<HTMLButtonElement>(null);
  const threadScroll = useRef<HTMLDivElement>(null);
  const confirmation = useRef<HTMLDivElement>(null);
  const titleId = useId();
  const referenceListId = useId();
  const referenceHintId = useId();
  const modelFallbackId = useId();
  const { archive, error: archiveError } = useCreateArchive();
  const installedSkillIds = useMemo(() => new Set(archive.agentSkills.map(skill => skill.id)), [archive.agentSkills]);
  const current = history.threads.find(thread => thread.id === history.active)!;
  const composing = drafts[current.id] ?? initialDraft(current);
  const { intent, roleCreation, optimizingShots, scriptDraft, useCanvas, selectedSkill, chosenModel, chosenScriptModel } = composing;
  const skillCreation = Boolean(composing.skillCreation);
  const draft = directorMessageText(composing.message);
  const workflowSelected = useCanvas || composing.message.some(part => typeof part !== "string" && part.kind === "workflow");
  const attachments = useMemo(() => [...new Map([
    ...composing.message.flatMap(part => typeof part !== "string" && part.kind === "attachment" ? [part.attachment] : []),
    ...composing.attachments,
  ].map(item => [item.id, item])).values()], [composing.message, composing.attachments]);
  const chosenMedia = useMemo(() => [...new Map([
    ...composing.message.flatMap(part => typeof part !== "string" && part.kind === "model" ? [part.model] : []),
    ...composing.chosenMedia,
  ].map(item => [directorMediaModelKey(item), item])).values()], [composing.message, composing.chosenMedia]);
  const quality = history.quality ?? "auto";
  const generationMode = current.generationMode ?? "manual";
  const floating = present && !storyboard && !history.docked;
  const dockSide = history.dockSide ?? "right";
  const floatingWindow = useDirectorFloatingWindow(floating);
  const roles = useMemo(() => [...DIRECTOR_ROLES, ...customRoles], [customRoles]);
  const savedRole = roles.find(role => role.id === (current.role?.id ?? history.directorRoleId)) ?? DIRECTOR_ROLES[0]!;
  const boundRole = current.role;
  const sameRoleVersion = boundRole?.id === savedRole.id && (boundRole.revision ?? 1) === (savedRole.revision ?? 1);
  const selectedRole: DirectorRole = boundRole ? { ...(sameRoleVersion ? savedRole : {}), ...boundRole } : savedRole;
  const directing = intent === "directing";
  const scriptOriginal = intent === "script_original";
  const screenplayPanel = !storyboard && (screenplaySurface || scriptOriginal);
  const screenplayDocked = present && screenplayPanel && history.docked === true;
  const pendingScreenplay = current.turns.some(turn => turn.screenplay && turn.status === "pending");
  const lastScreenplay = current.turns.filter(turn => turn.screenplay && turn.status === "complete").at(-1);

  // 对齐 LibTV useClipTimelineObstacles：实时向 body 注入画布避让 CSS 变量
  useLayoutEffect(() => {
    const bodyStyle = document.body.style;
    if (!present) {
      bodyStyle.setProperty("--canvas-clip-left-inset", "0px");
      bodyStyle.setProperty("--canvas-clip-right-inset", "0px");
      bodyStyle.setProperty("--canvas-recovery-right-inset", "0px");
      return;
    }
    const width = history.docked ? (screenplayPanel ? dockWidth : 340) : floating ? floatingWindow.rect.width : 0;
    const leftInset = history.docked && dockSide === "left" ? width + 8 : 0;
    const rightInset = history.docked && dockSide === "right" ? width + 8 : floating ? floatingWindow.rect.width + 24 : 0;
    bodyStyle.setProperty("--canvas-clip-left-inset", `${leftInset}px`);
    bodyStyle.setProperty("--canvas-clip-right-inset", `${rightInset}px`);
    bodyStyle.setProperty("--canvas-recovery-right-inset", `${rightInset}px`);
    return () => {
      bodyStyle.setProperty("--canvas-clip-left-inset", "0px");
      bodyStyle.setProperty("--canvas-clip-right-inset", "0px");
      bodyStyle.setProperty("--canvas-recovery-right-inset", "0px");
    };
  }, [present, history.docked, dockSide, screenplayPanel, dockWidth, floating, floatingWindow.rect.width]);

  // 向上同步 Agent 后台运行态，供折叠态按钮渲染工作光环
  useEffect(() => {
    onWorkingChange?.(busy || runningTurn != null);
  }, [busy, runningTurn, onWorkingChange]);

  // 同步当前项目桌面权限策略与预算配置（Rust SQLite）
  useEffect(() => {
    let active = true;
    void getAgentProjectPermission(canvasId)
      .then((perm) => {
        if (active) setAgentPermission(perm);
      })
      .catch(() => undefined);
    return () => {
      active = false;
    };
  }, [canvasId]);

  // 加载当前会话的持久化排队指令（Rust SQLite agent_command_queue）
  useEffect(() => {
    let active = true;
    void listQueuedCommands(current.id)
      .then((rows) => {
        if (active) setQueuedCommands(rows);
      })
      .catch(() => undefined);
    void upsertAgentSession({
      sessionId: current.id,
      canvasId,
      name: current.title,
      executionMode: isDesktopRuntime() ? "local" : "cloud",
      approvalMode: generationMode === "automatic" ? "auto" : "ask_for_approval",
      runStatus: busy ? "running" : "idle",
      currentRunId: inFlight.current,
    }).catch(() => undefined);
    return () => {
      active = false;
    };
  }, [canvasId, current.id, current.title, generationMode, busy]);

  // 当前轮次结束后自动消费最高优先级排队指令（steer 优先）
  useEffect(() => {
    if (busy || inFlight.current || queuedCommands.length === 0) return;
    const next = queuedCommands[0];
    if (!next) return;
    const timer = window.setTimeout(() => {
      if (inFlight.current) return;
      void operateQueuedCommand(current.id, {
        commandId: next.commandId,
        action: "consume",
        runId: `run_${Date.now()}`,
      })
        .then(() => {
          setQueuedCommands((prev) => prev.filter((item) => item.commandId !== next.commandId));
          void submitMessage({ overrideInput: next.text });
        })
        .catch(() => undefined);
    }, 180);
    return () => window.clearTimeout(timer);
  }, [busy, queuedCommands, current.id]);

  // `/` 斜杠触发技能检索列表
  const slashQuery = !directing && !mention && !projectPicker && !slashDismissed
    ? (draft.match(/^\/([^\s]*)$/)?.[1] ?? null)
    : null;
  const slashSkills = useMemo<readonly DirectorSkill[]>(() => {
    if (slashQuery === null) return [];
    const q = slashQuery.toLocaleLowerCase();
    const list: DirectorSkill[] = [
      ...archive.agentSkills.filter((item) => item.enabled).map((item) => ({ ...item, source: "library" as const })),
      ...roles.map((role) => ({ ...role, source: "role" as const })),
    ];
    return list
      .filter((item) => !q || item.name.toLocaleLowerCase().includes(q) || item.description?.toLocaleLowerCase().includes(q))
      .slice(0, 12);
  }, [slashQuery, archive.agentSkills, roles]);

  useEffect(() => {
    if (!draft.startsWith("/")) setSlashDismissed(false);
    setSlashIndex(0);
  }, [draft]);
  useLayoutEffect(() => {
    if (!screenplayDocked) return;
    const shell = panel.current?.closest<HTMLElement>(".workspace-shell");
    if (!shell) return;
    shell.style.setProperty("--tv-director-dock-width", dockWidth + "px");
    return () => { shell.style.removeProperty("--tv-director-dock-width"); };
  }, [dockWidth, screenplayDocked]);
  const presetModel = intent !== "omni" ? presetModels
    .map(preset => models.find(option => [preset.key, preset.label].some(id => matchModelId(option.remoteModelId) === matchModelId(id))))
    .find(Boolean) : undefined;
  const chosenTextModel = intent === "omni" ? chosenModel : chosenScriptModel;
  const chosenModelOption = models.find(option => modelKey(option) === chosenTextModel);
  const model = chosenModelOption ?? presetModel ?? models.find(option => modelKey(option) === modelKey(defaultModel)) ?? models[0];
  const textModelLabel = intent === "omni" ? "文本模型" : "剧本模型";
  const modelFallback = modelsReady && chosenTextModel && !chosenModelOption
    ? model ? `上次选择的${textModelLabel}当前不可用，本轮将使用 ${[model.providerName, model.label].filter(Boolean).join(" · ")}。`
      : `上次选择的${textModelLabel}当前不可用，请到全局设置启用模型。`
    : undefined;
  const favoriteModels = new Set(archive.favoriteDirectorModels);
  const myModels = new Set([...archive.selectedDirectorModels, chosenModel, chosenScriptModel, ...chosenMedia.map(modelKey)]);
  const sourceOptions = picker && open ? getSources(picker) : [];
  const referenceMenuOpen = open && projectPicker && view === "chat" && !picker;
  const referenceText = referenceQuery.trim();
  const typedGroup = directorReferenceGroups.find(group => group === referenceText || referenceText.startsWith(group + " "));
  const referenceGroup = referenceCategory === "all" ? undefined : referenceCategory ?? typedGroup;
  const referenceKeyword = typedGroup ? referenceText.slice(typedGroup.length).trim() : referenceText;
  const showLibraryReferences = referenceMenuOpen && (!referenceGroup || referenceGroup === "资源");
  const libraryAssets = useDirectorLibraryAssets(showLibraryReferences, referenceKeyword, listAssets, canvasId, assetProviderId,
    referenceScope, archive.favoriteAssets);
  const matchingReferences = referenceMenuOpen ? collectReferenceChoices() : [];
  const referenceSections: DirectorReferenceSection[] = directorReferenceGroups.flatMap(group => {
    const choices = matchingReferences.filter(choice => choice.group === group);
    const hasMorePages = group === "资源" && libraryAssets.hasMore;
    return choices.length || hasMorePages ? [{
      group, total: choices.length, visible: choices.slice(0, referenceShown[group] ?? referencePageSize),
      hasMorePages, loadingMore: group === "资源" && libraryAssets.loadingMore,
    }] : [];
  });
  const referenceChoices = referenceSections.flatMap(section => section.visible);
  const activeReference = referenceChoices.find(choice => choice.id === referenceFocus) ?? referenceChoices[0];
  const activeReferenceId = activeReference && directorReferenceOptionId(referenceListId, activeReference.id);

  function initialDraft(thread: DirectorThread) {
    const last = thread.turns.at(-1);
    return emptyDirectorDraft(last, customRoles.some(role => role.id === "role-" + last?.id));
  }

  function replaceDrafts(next: Record<string, DirectorDraft>) {
    if (next === draftsRef.current) return;
    draftsRef.current = next;
    draftsDirty.current = true;
    setDrafts(next);
  }

  function updateDraft(update: (previous: DirectorDraft) => DirectorDraft, owner = historyRef.current.active) {
    const thread = historyRef.current.threads.find(item => item.id === owner);
    if (!thread) return;
    const previous = draftsRef.current[owner] ?? initialDraft(thread);
    const next = update(previous);
    if (next !== previous) replaceDrafts({ ...draftsRef.current, [owner]: next });
  }

  function edit<K extends keyof DirectorDraft>(field: K, value: SetStateAction<DirectorDraft[K]>) {
    updateDraft(previous => {
      const next = typeof value === "function" ? value(previous[field]) : value;
      return next === previous[field] ? previous : { ...previous, [field]: next };
    });
  }

  const setIntent = (value: DirectorDraft["intent"]) => updateDraft(previous => ({
    ...previous, intent: value, screenplaySession: value === "script_original" && !storyboard,
  }));
  const setRoleCreation = (value: boolean) => edit("roleCreation", value);
  const setSkillCreation = (value: boolean) => edit("skillCreation", value);
  const setOptimizingShots = (value: boolean) => edit("optimizingShots", value);
  const setUseCanvas = (value: boolean) => edit("useCanvas", value);
  const setScriptDraft = (value: DirectorDraft["scriptDraft"]) => updateDraft(previous => ({
    ...previous, scriptDraft: value,
    message: value ? previous.message : previous.message.filter(part => typeof part === "string" || part.kind !== "script-settings"),
  }));
  const setAttachments = (value: SetStateAction<readonly DirectorAttachment[]>) => edit("attachments", value);
  const setSelectedSkill = (value: SetStateAction<DirectorSkill | null>) => edit("selectedSkill", value);
  const setChosenModel = (value: string) => edit("chosenModel", value);
  const setChosenScriptModel = (value: string) => edit("chosenScriptModel", value);
  function setDraft(value: string) { edit("message", value ? [value] : []); }

  const flushDrafts = useCallback(() => {
    if (!draftsDirty.current) return;
    // The initial empty conversation has no history record until its first edit.
    if (localStorage.getItem(storageKey) == null) localStorage.setItem(storageKey, JSON.stringify(historyRef.current));
    writeDirectorDrafts(draftStorageKey, draftsRef.current);
    draftsDirty.current = false;
  }, [storageKey, draftStorageKey]);

  useEffect(() => {
    const timer = window.setTimeout(() => {
      try { flushDrafts(); }
      catch { setIssue("无法将草稿保存到本机。请检查存储空间，当前窗口仍保留草稿。"); }
    }, 180);
    return () => window.clearTimeout(timer);
  }, [drafts, flushDrafts]);

  useEffect(() => {
    function persist() { try { flushDrafts(); } catch { /* Keep the existing on-disk drafts if storage is unavailable. */ } }
    window.addEventListener("pagehide", persist);
    return () => { window.removeEventListener("pagehide", persist); persist(); };
  }, [flushDrafts]);

  function save(next: DirectorHistory, keepOnFailure = true) {
    try {
      localStorage.setItem(storageKey, JSON.stringify(next));
    } catch {
      setIssue("无法保存导演对话。当前内容仍可查看，请检查本机存储空间。");
      if (keepOnFailure) {
        historyRef.current = next;
        setHistory(next);
      }
      return false;
    }
    historyRef.current = next;
    setHistory(next);
    return true;
  }

  function append(turn: DirectorTurn, role?: DirectorRoleBinding, owner = historyRef.current.active) {
    const previous = historyRef.current;
    return save({
      ...previous,
      threads: previous.threads.map(thread => thread.id === owner ? {
        ...thread, updatedAt: Date.now(), title: thread.turns.length || thread.title !== "新对话" ? thread.title : turn.input.slice(0, 36),
        ...(role && !thread.role ? { role } : {}),
        turns: [...thread.turns, turn],
      } : thread),
    });
  }

  function updateTurn(turnId: string, update: (turn: DirectorTurn) => DirectorTurn) {
    const previous = historyRef.current;
    const owner = previous.threads.find(thread => thread.turns.some(turn => turn.id === turnId));
    if (!owner) return false;
    return save({
      ...previous,
      threads: previous.threads.map(thread => thread === owner ? {
        ...thread, turns: thread.turns.map(turn => turn.id === turnId ? update(turn) : turn),
      } : thread),
    });
  }

  function finish(turnId: string, result: Pick<DirectorTurn, "status" | "plan" | "error">) {
    return updateTurn(turnId, turn => ({ ...turn, ...result }));
  }

  function saveToolSteps(turnId: string, ...steps: DirectorToolStep[]) {
    return updateTurn(turnId, turn => ({ ...turn, toolSteps: directorToolSteps(turn, ...steps) }));
  }

  function isAutomaticTurn(turnId: string) {
    return historyRef.current.threads.find(thread => thread.turns.some(turn => turn.id === turnId))?.generationMode === "automatic";
  }

  const applyAgentModeRef = useRef<(mode: "manual" | "automatic", syncActiveThread: boolean) => void>(() => undefined);
  applyAgentModeRef.current = (mode, syncActiveThread) => {
    try { saveDirectorDefaultMode(mode); } catch { /* 忽略本地存储不可用，后端仍会持久化。 */ }
    setDefaultMode(mode);
    if (syncActiveThread) changeGenerationMode(mode);
  };

  useEffect(() => () => runControl.current?.abort(), []);
  useEffect(() => subscribeDirectorRoles(() => setCustomRoles(loadDirectorRoles())), []);
  useEffect(() => {
    if (!isDesktopRuntime()) return;
    const syncFromStore = (autoGenerate: boolean, completion: AgentCompletionNotification, syncActiveThread: boolean) => {
      const mode = autoGenerate ? "automatic" : "manual";
      applyAgentModeRef.current(mode, syncActiveThread);
      notificationsRef.current = completion;
      setNotification(completion);
      try { localStorage.setItem(DIRECTOR_NOTIFICATION_KEY, completion); } catch { /* 忽略本地存储异常。 */ }
    };
    const unsubscribe = subscribeAgentSettings((update) => {
      syncFromStore(update.autoGenerate, update.completionNotification, update.changedAutoGenerate);
    });
    let active = true;
    void generalSettingsClient.get()
      .then((loaded) => {
        if (active) syncFromStore(loaded.agentAutoGenerate, loaded.agentCompletionNotification, false);
      })
      .catch(() => undefined);
    return () => {
      active = false;
      unsubscribe();
    };
  }, []);

  useEffect(() => {
    if (directorGuideStep !== 1) return;
    setIntent("omni");
    setRoleCreation(false);
    setOptimizingShots(false);
    setView("chat");
    setPicker(null);
  }, [directorGuideStep]);

  useEffect(() => {
    if ((!projectPicker && !mediaPicker) || !open) return;
    const dismiss = (event: PointerEvent) => {
      if (event.target instanceof Element && !event.target.closest(".tv-director__project-picker, .tv-director__composer-tools") &&
          !composer.current?.contains(event.target)) {
        closeReferences();
        setMediaPicker(false);
      }
    };
    document.addEventListener("pointerdown", dismiss);
    return () => document.removeEventListener("pointerdown", dismiss);
  }, [projectPicker, mediaPicker, open]);

  useEffect(() => {
    if (open && present && !storyboard?.layout.enabled) composer.current?.focus({ preventScroll: true });
  }, [open, present, storyboard?.layout.enabled]);

  useEffect(() => {
    if (!open || !headerMenu || (screenplayPanel && headerMenu === "settings")) return;
    const dismiss = (event: PointerEvent) => {
      const target = event.target;
      if (target instanceof Element && (target.closest(".canvas-select__menu") ||
          (panel.current?.contains(target) && target.closest(headerMenu === "attachments"
            ? ".tv-director__attachments-menu, .tv-director__attachments-trigger"
            : ".tv-director__header, .tv-director__storyboard-menu")))) return;
      setHeaderMenu(null);
    };
    document.addEventListener("pointerdown", dismiss);
    return () => document.removeEventListener("pointerdown", dismiss);
  }, [open, headerMenu, screenplayPanel]);

  useEffect(() => {
    if (!open || !screenplayHistoryOpen) return;
    const dismiss = (event: PointerEvent) => {
      if (event.target instanceof Element && !event.target.closest(".tv-director__thread-title, [data-screenplay-history]")) {
        setScreenplayHistoryOpen(false);
      }
    };
    document.addEventListener("pointerdown", dismiss);
    return () => document.removeEventListener("pointerdown", dismiss);
  }, [open, screenplayHistoryOpen]);

  useEffect(() => {
    if (!open || !referenceRequest || handledReference.current === referenceRequest.id) return;
    handledReference.current = referenceRequest.id;
    attachProjectAssets(referenceRequest.assets);
    onReferenceHandled?.(referenceRequest.id);
  }, [open, referenceRequest, nodeKeys, onReferenceHandled]);
  useEffect(() => {
    if (!open || !assetReferenceRequest || handledAssetReferences.current === assetReferenceRequest.id) return;
    handledAssetReferences.current = assetReferenceRequest.id;
    addAttachments(assetReferenceRequest.references.map(reference => ({
      id: JSON.stringify(reference.target), name: reference.displayName, reference,
    })));
    setView("chat");
    onAssetReferencesHandled?.(assetReferenceRequest.id);
  }, [open, assetReferenceRequest, onAssetReferencesHandled]);

  useEffect(() => {
    if (!open || !manuscriptRequest || handledManuscript.current === manuscriptRequest.id) return;
    handledManuscript.current = manuscriptRequest.id;
    setAttachments(previous => [
      ...previous.filter(item => item.nodeKey !== manuscriptRequest.nodeKey).slice(-7),
      { id: manuscriptRequest.id, nodeKey: manuscriptRequest.nodeKey,
        name: manuscriptRequest.selection ? "剧本选区 · " + manuscriptRequest.selection.slice(0, 24) : manuscriptRequest.title,
        ...(manuscriptRequest.selection ? { selection: manuscriptRequest.selection } : {}) },
    ]);
    if (manuscriptRequest.instruction) setDraft(manuscriptRequest.instruction);
    setIntent("omni");
    setRoleCreation(false);
    setOptimizingShots(false);
    setScriptDraft(null);
    setPicker(null);
    setView("chat");
    onManuscriptHandled?.(manuscriptRequest.id);
    requestAnimationFrame(() => composer.current?.focus({ preventScroll: true }));
  }, [open, manuscriptRequest, onManuscriptHandled]);

  useEffect(() => {
    if (!open || !initialPromptRequest || handledInitialPrompt.current === initialPromptRequest.id) return;
    handledInitialPrompt.current = initialPromptRequest.id;
    const mappedAttachments: DirectorAttachment[] = (initialPromptRequest.attachments ?? []).map((item) => {
      if (item.reference) {
        return { id: item.id, name: item.label, reference: item.reference };
      }
      if (item.localPath) {
        const known = promptMultimodalDefinitionForPath(item.localPath);
        return {
          id: item.id,
          name: item.label,
          file: {
            localPath: item.localPath,
            displayName: item.label,
            kind: known?.kind ?? item.kind,
            mimeType: item.mimeType ?? known?.mimeType ?? "application/octet-stream",
            byteSize: item.byteSize ?? 0,
          },
        };
      }
      return { id: item.id, name: item.label };
    });

    updateDraft((previous) => ({
      ...previous,
      message: initialPromptRequest.text ? [initialPromptRequest.text] : [],
      attachments: mappedAttachments,
      selectedSkill: initialPromptRequest.editSkill
        ? { ...initialPromptRequest.editSkill, source: "library" }
        : (initialPromptRequest.skill ?? null),
      intent: "omni",
      roleCreation: false,
      skillCreation: Boolean(initialPromptRequest.skillAssistant),
      optimizingShots: false,
      scriptDraft: null,
    }));
    setEditingSkillId(initialPromptRequest.editSkill?.id ?? null);
    setDesktopPlugins(initialPromptRequest.plugins ?? []);
    setComputerUseWelcome(Boolean(initialPromptRequest.computerUseWelcome));
    setPicker(null);
    setView("chat");
    onInitialPromptHandled?.(initialPromptRequest.id);
    if (initialPromptRequest.autoSend) {
      setPendingHomeAutoSend(initialPromptRequest);
    } else {
      requestAnimationFrame(() => composer.current?.focus({ preventScroll: true }));
    }
  }, [open, initialPromptRequest, onInitialPromptHandled]);

  const autoSentHomeId = useRef<string | null>(null);

  useEffect(() => {
    if (!open || !pendingHomeAutoSend || !modelsReady || inFlight.current) return;
    if (autoSentHomeId.current === pendingHomeAutoSend.id) return;
    autoSentHomeId.current = pendingHomeAutoSend.id;
    const launch = pendingHomeAutoSend;
    setPendingHomeAutoSend(null);
    void submitMessage({
      overrideInput: launch.text,
      overridePlugins: launch.plugins ?? [],
      overrideSkill: launch.skill ?? null,
      ...(launch.presetId ? { presetId: launch.presetId } : {}),
      fromHome: true,
      overrideAttachments: (launch.attachments ?? []).map((item) => {
        if (item.reference) return { id: item.id, name: item.label, reference: item.reference };
        if (item.localPath) {
          const known = promptMultimodalDefinitionForPath(item.localPath);
          return {
            id: item.id,
            name: item.label,
            file: {
              localPath: item.localPath,
              displayName: item.label,
              kind: known?.kind ?? item.kind,
              mimeType: item.mimeType ?? known?.mimeType ?? "application/octet-stream",
              byteSize: item.byteSize ?? 0,
            },
          };
        }
        return { id: item.id, name: item.label };
      }),
    });
  }, [open, pendingHomeAutoSend, modelsReady]);

  useEffect(() => {
    const element = threadScroll.current;
    if (element && view === "chat") element.scrollTop = element.scrollHeight;
  }, [current.turns, open, present, screenplayPreview, view]);

  useEffect(() => {
    if (!open || !scriptOriginal) return;
    return subscribeGenerationTextDeltas(event => {
      const run = screenplayRun.current;
      if (!run || run.hasReply || event.canvasId !== canvasId || event.taskId !== run.id) return;
      run.body += event.delta;
      const reply = run.body.match(/"reply"\s*:\s*("(?:\\.|[^"\\])*")/s)?.[1];
      if (!reply) return;
      try {
        setScreenplayPreview(JSON.parse(reply) as string);
        run.hasReply = true;
      } catch { /* Wait for the final model reply. */ }
    });
  }, [canvasId, open, scriptOriginal]);

  useEffect(() => {
    if (focusedConfirmation) confirmation.current?.scrollIntoView({ block: "nearest" });
  }, [focusedConfirmation]);

  useEscapeHandler({
    canHandle: event => event.target instanceof Node && !!panel.current?.contains(event.target) &&
      (!storyboard || headerMenu != null || projectPicker || mediaPicker || picker != null || skillOpen || view !== "chat"),
    handle: () => {
      if (headerMenu) setHeaderMenu(null);
      else if (screenplayHistoryOpen) {
        setScreenplayHistoryOpen(false);
        panel.current?.querySelector<HTMLButtonElement>(".tv-director__thread-title")?.focus();
      }
      else if (projectPicker) closeReferences();
      else if (mediaPicker) setMediaPicker(false);
      else if (skillOpen) setSkillOpen(false);
      else if (picker) setPicker(null);
      else if (view !== "chat") setView("chat");
      else if (!storyboard) close();
    },
  }, open);

  function close() {
    closeComposerPanels();
    setScreenplaySurface(false);
    onClose();
  }

  function storeDockWidth(value: number) {
    setDockWidth(value);
    try { localStorage.setItem(DIRECTOR_DOCK_WIDTH_KEY, String(value)); } catch { /* Keep this window's width. */ }
  }

  function changeThread(id?: string) {
    const previous = historyRef.current;
    const next = id ? previous.threads.find(thread => thread.id === id) : newDirectorThread();
    if (!next) return;
    if (next.id !== previous.active && !save({ ...previous, active: next.id, threads: id ? previous.threads : [next, ...previous.threads] }, false)) return;
    closeComposerPanels();
    setView("chat");
    requestAnimationFrame(() => composer.current?.focus({ preventScroll: true }));
    return true;
  }

  function closeComposerPanels() {
    setIssue("");
    setScreenplayHistoryOpen(false);
    setPicker(null);
    setFocusedConfirmation(null);
    setPresetOpen(false);
    setRoleDialog(null);
    setRolePanel(false);
    setSkillOpen(false);
    closeReferences();
    setMediaPicker(false);
    setHeaderMenu(null);
  }

  function renameThread(id: string, title: string) {
    const previous = historyRef.current;
    setIssue("");
    return save({ ...previous, threads: previous.threads.map(thread => thread.id === id ? { ...thread, title, updatedAt: Date.now() } : thread) }, false);
  }

  function deleteThread(id: string) {
    const previous = historyRef.current;
    const target = previous.threads.find(thread => thread.id === id);
    if (!target || target.turns.some(turn => turn.id === inFlight.current || turn.id === runningTurn)) return false;
    const threads = previous.threads.filter(thread => thread.id !== id);
    if (!threads.length) threads.push(newDirectorThread());
    const next = threads.find(thread => thread.id === previous.active) ?? threads[0]!;
    setIssue("");
    if (!save({ ...previous, active: next.id, threads }, false)) return false;
    if (draftsRef.current[id]) {
      const remaining = { ...draftsRef.current };
      delete remaining[id];
      replaceDrafts(remaining);
    }
    if (previous.active === id) closeComposerPanels();
    return true;
  }

  useEffect(() => {
    if (!open || !screenplayEntry) return;
    onScreenplayEntryHandled();
    if (current.turns.length || (!scriptOriginal && (draft.trim() || attachments.length || intent !== "omni"))) {
      if (!changeThread()) return;
    } else {
      closeComposerPanels();
      setView("chat");
    }
    setScreenplaySurface(true);
    updateDraft(previous => ({ ...previous, intent: "script_original", useCanvas: false, screenplaySession: true,
      roleCreation: false, optimizingShots: false, selectedSkill: null, chosenMedia: [] }));
    if (screenplayEntry === "settings") setPresetOpen(true);
    else requestAnimationFrame(() => composer.current?.focus({ preventScroll: true }));
  }, [open, screenplayEntry, onScreenplayEntryHandled]);

  function attachReference(reference: PromptReferenceInput) {
    const id = JSON.stringify(reference.target);
    addAttachments([{ id, name: reference.displayName, reference }]);
    setPicker(null);
    setView("chat");
  }

  function attachAsset(asset: AssetItem) {
    const reference = assetReference(asset);
    if (reference) attachReference(reference);
    else setIssue("该素材暂时无法读取，请从画布或本地素材库重新选择。");
  }

  function attachProjectAsset(asset: StoryboardAsset, contextLabel?: string) {
    attachProjectAssets([asset], contextLabel);
  }

  function attachProjectAssets(assets: readonly StoryboardAsset[], contextLabel?: string) {
    const referenced = new Set(attachments.flatMap(item => item.nodeKey ? [item.nodeKey] : []));
    const pending = assets.filter(asset => nodeKeys.has(asset.key) && !referenced.has(asset.key));
    if (pending.length + attachments.length > 8) {
      setIssue("本轮最多添加 8 个引用，请减少选择后重试。");
      return;
    }
    addAttachments(pending.map(asset => ({
      id: "project:" + asset.key, name: asset.label, reference: asset.reference, nodeKey: asset.key, contextLabel,
    })));
    closeReferences();
    setPicker(null);
    setView("chat");
    requestAnimationFrame(() => composer.current?.focus({ preventScroll: true }));
  }

  function addAttachments(items: readonly DirectorAttachment[], owner = historyRef.current.active) {
    updateDraft(previous => {
      const ids = new Set(previous.attachments.map(item => item.id));
      for (const part of previous.message) if (typeof part !== "string" && part.kind === "attachment") ids.add(part.attachment.id);
      const accepted = items.filter(item => {
        if (ids.size >= 8 || ids.has(item.id)) return false;
        ids.add(item.id);
        return true;
      });
      return accepted.length ? { ...previous, attachments: [...previous.attachments, ...accepted] } : previous;
    }, owner);
  }

  function chooseProjectReference() {
    if (projectPicker) { closeReferences(); return; }
    openReferences();
  }

  function openReferences() {
    setHeaderMenu(null);
    setMediaPicker(false);
    setSkillOpen(false);
    setMention(null);
    setReferenceQuery("");
    setReferenceScope("all");
    setReferenceCategory(null);
    resetReferenceResults();
    setProjectPicker(true);
  }

  function closeReferences() {
    setProjectPicker(false);
    setMention(null);
    setReferenceScope("all");
    setReferenceCategory(null);
    resetReferenceResults();
  }

  function resetReferenceResults() {
    setReferenceShown({});
    setReferenceFocus(null);
    setReferenceKeyboard(false);
  }

  function showMoreReferences(section: DirectorReferenceSection) {
    setReferenceShown(previous => ({ ...previous, [section.group]: section.visible.length + referencePageSize }));
    if (section.visible.length >= section.total && section.hasMorePages) libraryAssets.loadMore();
  }

  function favoriteReference(collection: DirectorFavoriteCollection, id: string) {
    return { favorite: archive[collection].includes(id), toggleFavorite: () => toggleFavorite(collection, id) };
  }

  function toggleFavorite(collection: DirectorFavoriteCollection, id: string) {
    void updateCreateArchive(previous => ({ ...previous, [collection]: toggleArchiveId(previous[collection], id) }))
      .catch(() => undefined);
  }

  function rememberModel(key: string) {
    if (archive.selectedDirectorModels.includes(key)) return;
    void updateCreateArchive(previous => previous.selectedDirectorModels.includes(key) ? previous
      : { ...previous, selectedDirectorModels: [...previous.selectedDirectorModels, key] }).catch(() => undefined);
  }

  function pickTextModel(key: string) {
    if (intent === "omni") setChosenModel(key);
    else setChosenScriptModel(key);
    rememberModel(key);
    if ((storyboard || screenplayPanel) && intent !== "omni") {
      setMediaPicker(false);
      composer.current?.focus({ preventScroll: true });
    }
  }

  function toggleMediaModel(option: DirectorMediaModelOption) {
    const key = directorMediaModelKey(option);
    if (!chosenMedia.some(item => directorMediaModelKey(item) === key)) rememberModel(modelKey(option));
    updateDraft(previous => {
      const selected = (model: DirectorMediaModelOption) => directorMediaModelKey(model) === key;
      const message = previous.message.filter(part => typeof part === "string" || part.kind !== "model" || !selected(part.model));
      return message.length === previous.message.length && !previous.chosenMedia.some(selected)
        ? { ...previous, chosenMedia: [...previous.chosenMedia, option] }
        : { ...previous, message, chosenMedia: previous.chosenMedia.filter(model => !selected(model)) };
    });
  }

  function collectReferenceChoices(): DirectorReferenceChoice[] {
    const query = referenceKeyword.toLocaleLowerCase();
    const matches = (value: string) => value.toLocaleLowerCase().includes(query);
    const include = (group: DirectorReferenceGroup, favorite: boolean, mine: boolean) =>
      (!referenceGroup || group === referenceGroup) && directorScopeIncludes(referenceScope, favorite, mine);
    const workflowFavorite = favoriteReference("favoriteDirectorReferences", JSON.stringify([canvasId, "workflow"]));
    const workflows: DirectorReferenceChoice[] = !optimizingShots && !workflowSelected && nodeKeys.size &&
        include("工作流", workflowFavorite.favorite, true) &&
        (matches(DIRECTOR_WORKFLOW_LABEL) || matches("当前画布")) ? [{
      id: "workflow:current", label: DIRECTOR_WORKFLOW_LABEL, description: "引用当前画布中的节点和连线",
      ...workflowFavorite,
      icon: "hand-n", group: "工作流", inline: { kind: "workflow" }, select: () => setUseCanvas(true),
    }] : [];
    const canvasAssets = !referenceGroup || referenceGroup === "节点" ? getProjectAssets() : [];
    const nameKey = (asset: StoryboardAsset) => JSON.stringify([asset.kind, asset.label]);
    const nameCounts = new Map<string, number>();
    for (const asset of canvasAssets) {
      const key = nameKey(asset);
      nameCounts.set(key, (nameCounts.get(key) ?? 0) + 1);
    }
    const seenNames = new Map<string, number>();
    const nodes = canvasAssets.flatMap((asset): DirectorReferenceChoice[] => {
      const key = nameKey(asset);
      const ordinal = (seenNames.get(key) ?? 0) + 1;
      seenNames.set(key, ordinal);
      if ((optimizingShots && asset.kind !== "video") || attachments.some(item => item.nodeKey === asset.key)) return [];
      const favorite = favoriteReference("favoriteDirectorReferences", JSON.stringify([canvasId, "node", asset.key]));
      if (!include("节点", favorite.favorite, true)) return [];
      const task = getReferenceTask(asset.key, asset.delivery?.taskId);
      const timestamp = task?.completedAt ?? task?.createdAt;
      const count = nameCounts.get(key) ?? 1;
      const description = [
        asset.script ? "剧本节点" : DIRECTOR_NODE_LABELS[asset.kind] + "节点",
        asset.groupName,
        asset.delivery ? "已保存" : task ? TASK_STATUS_LABELS[task.status]
          : asset.shots ? `${asset.shots} 镜` : asset.kind !== "text" && !asset.src && !asset.reference ? "暂无产物" : undefined,
        timestamp != null && Number.isFinite(timestamp) ? referenceTime.format(timestamp) : undefined,
        count > 1 ? `同名项 ${ordinal}/${count}` : undefined,
      ].filter(Boolean).join(" · ");
      if (!matches(asset.label) && !matches(description)) return [];
      return [{
        id: "node:" + asset.key, label: asset.label, description,
        icon: asset.kind === "video" ? "icon-storyboard-gen" : "icon-canvas-add", group: "节点",
        thumbnail: asset.kind === "image" ? asset.src : asset.poster, ...favorite,
        videoPreview: asset.kind === "video" && asset.delivery ? asset.src : undefined,
        inline: { kind: "attachment", attachment: {
          id: "project:" + asset.key, name: asset.label, reference: asset.reference, nodeKey: asset.key, contextLabel: description,
        } },
        select: () => attachProjectAsset(asset, description),
      }];
    });
    const availableModels = optimizingShots ? [] : mediaModels.filter(model =>
      [model.label, model.providerName, model.remoteModelId].some(matches) &&
      include("模型", favoriteModels.has(modelKey(model)), myModels.has(modelKey(model))) &&
      !chosenMedia.some(chosen => directorMediaModelKey(chosen) === directorMediaModelKey(model)))
      .map((model): DirectorReferenceChoice => ({
        id: "model:" + directorMediaModelKey(model), label: model.label,
        description: DIRECTOR_NODE_LABELS[model.kind] + " · " + model.providerName, group: "模型", icon: "style-cube",
        inline: { kind: "model", model }, ...favoriteReference("favoriteDirectorModels", modelKey(model)),
        select: () => toggleMediaModel(model),
      }));
    const resources = libraryAssets.assets.flatMap(asset => {
      if (optimizingShots && asset.kind !== "video") return [];
      const key = assetArchiveKey(asset);
      const favorite = favoriteReference("favoriteAssets", key);
      if (archive.removedAssets.includes(key) || !include("资源", favorite.favorite, asset.source === "local")) return [];
      const reference = assetReference(asset);
      if (!reference || attachments.some(item => item.id === JSON.stringify(reference.target))) return [];
      return [{ id: "resource:" + key, label: asset.name,
        description: `${asset.source === "local" ? "本地素材库" : "云端素材库"} · ${DIRECTOR_NODE_LABELS[asset.kind]}`,
        thumbnail: (asset.kind === "image" ? asset.previewUrl : asset.coverUrl) ?? undefined,
        ...favorite,
        inline: { kind: "attachment", attachment: { id: JSON.stringify(reference.target), name: reference.displayName, reference } },
        group: "资源", icon: "library-q4-grid", select: () => attachReference(reference) } satisfies DirectorReferenceChoice];
    });
    return [...workflows, ...nodes, ...availableModels, ...resources];
  }

  function chooseReference(choice: DirectorReferenceChoice) {
    if (choice.inline.kind === "attachment" && attachments.length >= 8) {
      setIssue("本轮已添加 8 个引用，请移除一项后再添加。");
      return;
    }
    if (mention) {
      if (!composer.current?.insertReference(mention, choice.inline)) {
        setIssue("无法在当前位置插入引用，请重新输入 @ 后选择。");
        closeReferences();
        return;
      }
      if (choice.inline.kind === "model") rememberModel(modelKey(choice.inline.model));
    } else choice.select();
    closeReferences();
    requestAnimationFrame(() => composer.current?.focus({ preventScroll: true }));
  }

  function updateReferenceQuery(value: string) {
    setReferenceQuery(value);
    resetReferenceResults();
  }

  function updateComposer(message: DirectorMessage, next: DirectorMention | null) {
    updateDraft(previous => {
      const isSetting = (part: DirectorMessage[number]) => typeof part !== "string" && part.kind === "script-settings";
      const removedSetting = previous.message.some(isSetting) && !message.some(isSetting);
      return { ...previous, message, scriptDraft: removedSetting ? null : previous.scriptDraft };
    });
    if (!next) {
      if (mention) closeReferences();
      return;
    }
    setMediaPicker(false);
    setSkillOpen(false);
    if (!mention) setReferenceCategory(null);
    setMention(next);
    setHeaderMenu(null);
    updateReferenceQuery(next.query);
    setProjectPicker(true);
  }

  function navigateReferences(event: Pick<KeyboardEvent, "key" | "shiftKey" | "preventDefault">) {
    if (!referenceMenuOpen) return false;
    if (event.key === "Escape") {
      event.preventDefault();
      closeReferences();
      return true;
    }
    if (event.key === "Enter" && !event.shiftKey) {
      event.preventDefault();
      if (activeReference) chooseReference(activeReference);
      return true;
    }
    if (event.key !== "ArrowDown" && event.key !== "ArrowUp") return false;
    event.preventDefault();
    const step = event.key === "ArrowDown" ? 1 : -1;
    setReferenceKeyboard(true);
    if (activeReference) {
      const index = referenceChoices.indexOf(activeReference);
      setReferenceFocus(referenceChoices[(index + step + referenceChoices.length) % referenceChoices.length]!.id);
    }
    return true;
  }

  function attachmentRef(story: boolean) {
    return (button: HTMLButtonElement | null) => {
      if (!button) return;
      return registerReferenceSlot(button, {
        accepts: story ? ["document"] : ["image", "video", "audio", "document"],
        pathsOnly: true,
        attach: paths => attachFiles(story, paths),
      });
    };
  }

  async function attachFiles(story: boolean, paths?: readonly string[]) {
    if (pickingFiles.current || (paths && busy)) {
      if (paths) throw new Error("导演正在处理其他任务，请稍后再试。");
      return;
    }
    pickingFiles.current = true;
    const owner = historyRef.current.active;
    try {
      if (paths && (paths.length + attachments.length > 8 || new Set(paths).size !== paths.length ||
          paths.some(path => attachments.some(item => item.id === path)))) {
        throw new Error("每个对话最多添加 8 个附件，不能重复选择同一份文件。");
      }
      const files = paths ? await readPromptMultimodalFiles(paths) :
        await pickPromptMultimodalFiles(story ? { title: "上传故事来改编", kinds: ["document"] } : { title: "添加导演参考素材" });
      if (paths && (files.length !== paths.length || (story && files.some(file => file.kind !== "document")))) {
        throw new Error(story ? "故事改编需要本地文档。" : "请选择支持的图片、视频、音频或文档。");
      }
      if (paths && historyRef.current.active !== owner) throw new Error("当前对话已变化，请重新查看。");
      if (!files.length) return;
      if (paths) setHeaderMenu(null);
      if (paths && story) setUseCanvas(false);
      addAttachments(files.map(file => ({ id: file.localPath, name: file.displayName, file })), owner);
      if (story) updateDraft(previous => ({ ...previous, scriptDraft: null, intent: "script_adaptation",
        message: [DIRECTOR_TASKS.find(task => task.id === "adapt")!.draft] }), owner);
      if (historyRef.current.active === owner) setView("chat");
      return { added: files.map(file => file.displayName) };
    } catch (error) {
      if (paths) throw error;
      setIssue(backendErrorMessage(error));
    } finally {
      pickingFiles.current = false;
    }
  }

  async function pickFolderAndContinue(promptPrefix?: string) {
    if (inFlight.current) return;
    const folder = await pickLocalDirectory("选择本地剧本或素材文件夹");
    if (!folder) return;
    setView("chat");
    const followUp = promptPrefix
      ? `${promptPrefix}\n本地文件夹路径：${folder}`
      : `请读取并分析我选择的本地文件夹：${folder}`;
    await submitMessage({ overrideInput: followUp, fromHome: true });
  }

  async function submit(event: FormEvent) {
    event.preventDefault();
    await submitMessage();
  }

  async function submitMessage(options?: {
    readonly overrideInput?: string;
    readonly overrideAttachments?: readonly DirectorAttachment[];
    readonly overridePlugins?: readonly HomeComposerPluginMention[];
    readonly overrideSkill?: DirectorSkill | null;
    readonly presetId?: string;
    readonly fromHome?: boolean;
  }) {
    if (scriptOriginal && !storyboard && !options?.fromHome) {
      await submitScreenplay();
      return;
    }
    const activeAttachments = options?.overrideAttachments ?? attachments;
    const activePlugins = options?.overridePlugins ?? desktopPlugins;
    const input = (options?.overrideInput ?? draft).trim();
    if (!input && !activeAttachments.length && !scriptDraft) return;
    // 对齐 LibTV ChatQueuedMessages：运行中提交自动进入 SQLite 排队指令队列
    if (inFlight.current) {
      if (!input) return;
      try {
        const staged = await stageQueuedCommand({
          sessionId: current.id,
          canvasId,
          text: input,
          displayContent: input,
          origin: "busy_turn_fallback",
        });
        setQueuedCommands((prev) => [...prev, staged]);
        updateDraft((previous) => ({ ...previous, message: [] }), current.id);
        toast.success("已加入待执行队列，当前轮次完成后自动接续");
      } catch (err) {
        setIssue(backendErrorMessage(err));
      }
      return;
    }
    if (!isDesktopRuntime() || !model) {
      setIssue("请在桌面应用的设置中启用支持文本生成的模型。");
      return;
    }
    if (chosenMedia.some(choice => !mediaModels.some(modelOption => directorMediaModelKey(modelOption) === directorMediaModelKey(choice)))) {
      setIssue("本轮选择的媒体模型已停用或移除，请移除该模型后重新选择。");
      return;
    }
    const nodeReferences = activeAttachments.flatMap(attachment => attachment.nodeKey ? [attachment.nodeKey] : []);
    if (nodeReferences.some(key => !nodeKeys.has(key))) {
      setIssue("引用的项目素材已从画布移除，请重新选择。");
      return;
    }
    const includeCanvas = workflowSelected || (directing && !roleCreation && !nodeReferences.length);
    const context = includeCanvas || nodeReferences.length ? getCanvasContext(nodeReferences, includeCanvas) : null;
    if (optimizingShots && !context?.context.nodes.some(node => node.kind === "video" || node.kind === "video_clip") &&
        !activeAttachments.some(item => item.reference?.target.mediaType === "video" || item.file?.kind === "video")) {
      setIssue("请先引用要优化的画布视频节点或添加参考视频。");
      return;
    }
    const styleImage = scriptDraft?.value.styleImage;
    const files = activeAttachments.flatMap(attachment => attachment.file ? [attachment.file] : []);
    if (styleImage && !files.some(file => file.localPath === styleImage.localPath)) files.unshift(styleImage);
    const modelBindings = chosenMedia.map(({ providerId, modelDefinitionId, kind, label }, index) => ({
      providerId, modelDefinitionId, kind, label, alias: kind + "-" + (index + 1),
    }));
    const roleBinding = directing && !roleCreation ? bindDirectorRole(selectedRole) : undefined;
    const skill = !directing ? (options?.overrideSkill !== undefined ? options.overrideSkill : selectedSkill) : null;
    const automaticAtSend = generationMode === "automatic";
    const effectiveIntent = options?.fromHome ? "omni" : intent;
    const useDesktopAgentLoop =
      effectiveIntent === "omni" &&
      !roleCreation &&
      !skillCreation &&
      !optimizingShots &&
      shouldUseDesktopAgent({
        input,
        plugins: activePlugins,
        ...(options?.presetId ? { presetId: options.presetId } : {}),
        ...(options?.fromHome ? { fromHome: true } : {}),
        hasLocalPaths: files.length > 0,
      });

    const turn: DirectorTurn = {
      id: crypto.randomUUID(), status: "pending", input: input || (scriptDraft ? "根据剧本设定创作。" : "请分析所附参考素材。"),
      attachments: [
        ...files.map(file => file.displayName),
        ...activeAttachments.flatMap(attachment => attachment.reference || attachment.nodeKey ? [attachment.name] : []),
      ], sources: context?.sources ?? {}, sourceVersions: context?.sourceVersions, quality, intent, scriptSettings: scriptDraft?.settings,
      sourceNames: context ? Object.fromEntries(context.context.nodes.map(node => [node.id, node.name])) : undefined,
      ...(modelBindings.length ? { mediaModels: modelBindings } : {}),
      ...(directing ? { roleName: roleBinding?.name, roleRevision: roleBinding?.revision, roleCreation } : {}),
      ...(skillCreation ? { skillCreation: true } : {}),
      ...(skill ? { skillName: skill.name } : {}),
      ...(activePlugins.length ? { desktopPlugins: activePlugins.map(item => item.displayLabel ?? item.label) } : {}),
      toolSteps: [
        ...(context || activeAttachments.length || styleImage ? [{ id: "context", status: "complete", detail: [
          context ? `${context.context.nodes.length} 个画布节点` : "", activeAttachments.length ? `${activeAttachments.length} 个参考` : "",
          styleImage ? "剧本参考图" : "",
        ].filter(Boolean).join(" · ") } as const] : []),
        skill ? { id: "skill", status: "running", detail: skill.name } : { id: "plan", status: "running", detail: model.label },
      ],
    };
    setIssue("");
    if (!append(turn, roleBinding)) {
      finish(turn.id, { status: "failed", error: "未能保存本轮对话，请检查本机存储空间。" });
      return;
    }
    inFlight.current = turn.id;
    if (scriptOriginal) screenplayRun.current = { id: turn.id, body: "", hasReply: false, submitted: true };
    onManuscriptGuideAction?.("send");
    setBusy(true);
    setRolePanel(false);
    setSkillOpen(false);
    setMcpQuickOpen(false);
    closeReferences();
    setMediaPicker(false);
    // 异步投影用户消息与 RUN_STARTED AG-UI 事件到 SQLite 7 表内核
    void upsertAgentSession({
      sessionId: current.id,
      canvasId,
      name: current.title,
      executionMode: isDesktopRuntime() ? "local" : "cloud",
      approvalMode: generationMode === "automatic" ? "auto" : "ask_for_approval",
      runStatus: "running",
      currentRunId: turn.id,
    }).catch(() => undefined);
    void appendAgentMessage({
      sessionId: current.id,
      canvasId,
      recordKind: "complete_message",
      messageId: `u_${turn.id}`,
      runId: turn.id,
      role: "user",
      contentJson: JSON.stringify({ text: turn.input, attachments: turn.attachments }),
      projectToContext: true,
    });
    void recordAgentAcpEvent({
      sessionId: current.id,
      canvasId,
      runId: turn.id,
      connectionId: "local-desktop",
      streamKey: current.id,
      eventType: "RUN_STARTED",
      envelopeJson: JSON.stringify({ turnId: turn.id, model: model.label, timestamp: Date.now() }),
    });
    let preparedSkill: Awaited<ReturnType<typeof prepareDirectorSkill>> | undefined;
    let tool: "skill" | "plan" = skill ? "skill" : "plan";
    try {
      if (skill) {
        preparedSkill = await prepareDirectorSkill(skill, turn.input);
        tool = "plan";
        const loadedDetail = preparedSkill.referenceCount > 0
          ? `${skill.name} · 已读取 ${preparedSkill.referenceCount} 个参考`
          : skill.name;
        saveToolSteps(turn.id, { id: "skill", status: "complete", detail: loadedDetail }, { id: "plan", status: "running", detail: model.label });
      }

      const historySlice = current.turns.filter(item => item.plan).slice(-8).flatMap(item => [
        { role: "user" as const, content: item.input.slice(0, 1600) },
        { role: "assistant" as const, content: (item.plan?.reply ?? "").slice(0, 4000),
          ...(item.geminiParts?.length ? { geminiParts: item.geminiParts } : {}) },
      ]);
      const referencesForModel = [
        ...activeAttachments.flatMap(attachment => attachment.reference ? [attachment.reference] : []),
        ...(preparedSkill?.references ?? []),
      ];

      let response: ReturnType<typeof parseDirectorReply>;
      let folderPromptReason: string | undefined;
      let turnGeminiParts: readonly PromptGeminiPart[] | undefined = undefined;

      if (useDesktopAgentLoop) {
        const MAX_ROUNDS = 6;
        const toolTranscript: Array<{ readonly tool: string; readonly args: unknown; readonly result: unknown }> = [];
        const desktopToolRecords: DesktopAgentToolRecord[] = [];
        const importedPathsSet = new Set<string>();
        const visualMultimodalOnly = files.filter(file => file.kind === "image" && promptMultimodalDefinitionForPath(file.localPath));
        const attachedLocalPaths = files.map(file => file.localPath);

        const upsertToolRecord = (rec: DesktopAgentToolRecord) => {
          const idx = desktopToolRecords.findIndex(item => item.id === rec.id);
          if (idx >= 0) desktopToolRecords[idx] = rec;
          else desktopToolRecords.push(rec);
          updateTurn(turn.id, previous => ({
            ...previous,
            desktopTools: desktopToolRecords.map(item => ({
              id: item.id,
              name: item.name,
              label: item.label,
              status: item.status,
              summary: item.summary,
              ...(item.previewImages ? { previewImages: item.previewImages.map(img => ({ ...img })) } : {}),
              ...(item.outputPaths ? { outputPaths: [...item.outputPaths] } : {}),
              ...(item.commandText ? { commandText: item.commandText } : {}),
              ...(item.folderPromptReason ? { folderPromptReason: item.folderPromptReason } : {}),
            })),
          }));
        };

        let importChain: Promise<void> = Promise.resolve();
        const importToCanvasOnce = (paths: readonly string[]): Promise<void> => {
          const run = importChain.then(async () => {
            const pending = paths.filter(p => !importedPathsSet.has(p));
            if (!pending.length || !onImportLocalPaths) return;
            await onImportLocalPaths(pending);
            for (const p of pending) importedPathsSet.add(p);
          });
          importChain = run.catch(() => undefined);
          return run;
        };

        let finalPlanJson: Record<string, unknown> | undefined;
        const toolScreenshots: PromptMultimodalInput[] = [];

        for (let round = 0; round < MAX_ROUNDS; round += 1) {
          saveToolSteps(turn.id, {
            id: "plan",
            status: "running",
            detail: round === 0 ? `${model.label} · 桌面 Agent` : `${model.label} · 第 ${round + 1} 轮协同`,
          });

          const agentPrompt = buildDesktopAgentPrompt({
            input: turn.input,
            canvas: context?.context ?? null,
            plugins: activePlugins,
            ...(options?.presetId ? { presetId: options.presetId } : {}),
            attachedLocalPaths,
            mediaModels: modelBindings,
            ...(preparedSkill ? { skill: preparedSkill } : {}),
            toolTranscript,
            round,
            maxRounds: MAX_ROUNDS,
          });

          const stepResult = await promptNodeClient.run({
            canvasId,
            sourceNodeId: `tv-director-${turn.id}-r${round}`,
            mode: "video_prompt",
            generalText: true,
            task: "generate",
            providerConnectionId: model.providerId,
            modelDefinitionId: model.modelDefinitionId,
            userPrompt: agentPrompt,
            contextHistory: historySlice,
            multimodalInputs: [...(round === 0 ? visualMultimodalOnly : []), ...toolScreenshots],
            referenceInputs: round === 0 ? referencesForModel : [],
          });
          turnGeminiParts = stepResult.geminiParts;

          const parsedRound = parseDesktopAgentModelOutput(stepResult.optimizedPrompt);

          if (parsedRound.toolCalls && parsedRound.toolCalls.length > 0 && round < MAX_ROUNDS - 1) {
            const calls = parsedRound.toolCalls.slice(0, 6);
            let stopForFolder: string | undefined;
            let approvalChain: Promise<unknown> = Promise.resolve();
            const queueApproval = (request: DesktopAgentApprovalRequest): Promise<boolean> => {
              const decide = async (): Promise<boolean> => {
                // 项目级完全授权策略检查：满足对应三项能力授权时自动放行
                const capAllowed =
                  request.kind === "external"
                    ? agentPermission.allowInternet
                    : request.kind === "command"
                      ? agentPermission.allowTerminal || agentPermission.allowFiles
                      : agentPermission.allowFiles;
                if (agentPermission.policy === "full_access" && capAllowed) {
                  return true;
                }
                const sessionKey = `${current.id}:${request.kind}`;
                if (sessionApprovedKindsRef.current.has(sessionKey)) {
                  return true;
                }
                return new Promise<boolean>((resolve) => {
                  setPendingApproval({
                    turnId: turn.id,
                    request,
                    resolve: (decision) => {
                      if (decision === "session") {
                        sessionApprovedKindsRef.current.add(sessionKey);
                      }
                      setPendingApproval(null);
                      resolve(decision !== "deny");
                    },
                  });
                });
              };
              const result = approvalChain.then(decide, decide);
              approvalChain = result.then(() => undefined, () => undefined);
              return result;
            };
            type AgentCall = (typeof calls)[number];
            const runOne = async (call: AgentCall): Promise<{
              readonly record: DesktopAgentToolRecord;
              readonly resultForModel: unknown;
              readonly stopLoopWithFolderReason?: string;
            }> => {
              try {
                return await runWithAgentToolTimeout(
                  executeDesktopAgentToolCall(call, {
                    onImportToCanvas: importToCanvasOnce,
                    onProgressRecord: upsertToolRecord,
                    onRequestApproval: queueApproval,
                  }),
                );
              } catch (failure) {
                const message = backendErrorMessage(failure);
                const record: DesktopAgentToolRecord = {
                  id: crypto.randomUUID(),
                  name: call.name,
                  label: call.name,
                  status: "failed",
                  summary: message,
                };
                upsertToolRecord(record);
                return { record, resultForModel: { error: message } };
              }
            };
            const commit = (call: AgentCall, executed: Awaited<ReturnType<typeof runOne>>) => {
              toolTranscript.push({ tool: call.name, args: call.args, result: executed.resultForModel });
              if (call.name === "computer_use" && call.args["action"] === "screenshot") {
                for (const image of executed.record.previewImages ?? []) {
                  if (toolScreenshots.some((item) => item.localPath === image.localPath)) continue;
                  toolScreenshots.push({
                    localPath: image.localPath,
                    displayName: image.title || "主屏幕截图",
                    kind: "image",
                    mimeType: "image/png",
                  });
                }
                if (toolScreenshots.length > 2) {
                  toolScreenshots.splice(0, toolScreenshots.length - 2);
                }
              }
              if (executed.stopLoopWithFolderReason) {
                stopForFolder ??= executed.stopLoopWithFolderReason;
              }
            };
            let batch: AgentCall[] = [];
            const flushBatch = async () => {
              if (batch.length === 0) return;
              const current = batch;
              batch = [];
              const executedList = await mapWithAgentConcurrency(current, AGENT_MAX_PARALLEL_TOOLS, runOne);
              for (let index = 0; index < current.length; index += 1) {
                commit(current[index]!, executedList[index]!);
              }
            };
            for (const call of calls) {
              if (call.name === "apply_patch" || call.name === "request_local_folder") {
                await flushBatch();
                commit(call, await runOne(call));
                if (stopForFolder) break;
              } else {
                batch.push(call);
              }
            }
            await flushBatch();
            if (stopForFolder) {
              folderPromptReason = stopForFolder;
              const normalizedReason = stopForFolder.replace(/[。！!？?]+$/u, "");
              finalPlanJson = {
                reply: `${normalizedReason}。点击下方按钮选择本地文件夹或上传文件后，我将立即读取内容并为你继续执行。`,
                nodes: [],
                links: [],
                run: [],
              };
              break;
            }
            continue;
          }

          if (parsedRound.requestFolderReason) {
            folderPromptReason = parsedRound.requestFolderReason;
          }
          if (parsedRound.questions && parsedRound.questions.length > 0) {
            setClarificationQuestions(parsedRound.questions);
          }
          if (parsedRound.importPaths && parsedRound.importPaths.length > 0) {
            await importToCanvasOnce(parsedRound.importPaths).catch(() => undefined);
          }
          finalPlanJson = parsedRound.finalPlanRaw ?? {
            reply: stepResult.optimizedPrompt.trim() || "已完成执行。",
            nodes: [],
            links: [],
            run: [],
          };
          break;
        }

        const finalText = JSON.stringify(finalPlanJson ?? { reply: "桌面 Agent 执行完成。", nodes: [], links: [], run: [] });
        try {
          response = parseDirectorReply(finalText, turn.sources, turn.roleCreation, turn.mediaModels);
        } catch {
          const fallbackReply =
            typeof finalPlanJson?.["reply"] === "string" && finalPlanJson["reply"].trim()
              ? finalPlanJson["reply"]
              : "桌面 Agent 已完成本轮工具执行。";
          response = { reply: fallbackReply, nodes: [], links: [] };
        }
      } else {
        const editingSkill = skillCreation
          ? archive.agentSkills.find(item => item.id === editingSkillId)
            ?? (skill?.source === "library" ? archive.agentSkills.find(item => item.id === skill.id) : undefined)
          : undefined;
        const result = await promptNodeClient.run({
          canvasId, sourceNodeId: "tv-director-" + turn.id,
          mode: "video_prompt", generalText: true, task: "generate",
          providerConnectionId: model.providerId, modelDefinitionId: model.modelDefinitionId,
          userPrompt: directorRequest(turn.input, context?.context ?? null, intent, scriptDraft?.settings,
            activeAttachments.flatMap(attachment => attachment.selection ? [attachment.selection] : []),
            directing ? { role: roleBinding ?? bindDirectorRole(selectedRole), createRole: roleCreation } : undefined,
            modelBindings, preparedSkill,
            skillCreation ? (editingSkill ? { editing: {
              id: editingSkill.id,
              name: editingSkill.name,
              description: editingSkill.description,
              instructions: editingSkill.instructions,
            } } : {}) : undefined),
          contextHistory: historySlice,
          multimodalInputs: files,
          referenceInputs: referencesForModel,
        }, scriptOriginal ? turn.id : undefined);
        turnGeminiParts = result.geminiParts;
        response = parseDirectorReply(result.optimizedPrompt, turn.sources, turn.roleCreation, turn.mediaModels, turn.skillCreation);
      }

      updateDraft(previous => {
        if (options?.overrideInput === undefined && (
          previous.message !== composing.message || previous.attachments !== composing.attachments ||
          previous.scriptDraft !== composing.scriptDraft || previous.chosenMedia !== composing.chosenMedia)) return previous;
        return { ...previous, message: [], attachments: [], scriptDraft: null, chosenMedia: [] };
      }, current.id);
      setDesktopPlugins([]);
      const rawPlan = scriptOriginal ? screenplayDirectorPlan(response) :
        optimizingShots ? { ...response, run: [], nodes: response.nodes.map(node => ({ ...node, target: undefined })) } : response;
      const split = splitReasoningAndContent(rawPlan.reply);
      const plan = split.reasoning ? { ...rawPlan, reply: split.answer || rawPlan.reply } : rawPlan;
      const saved = updateTurn(turn.id, previous => ({ ...previous, status: "complete", plan,
        ...(turnGeminiParts?.length ? { geminiParts: [...turnGeminiParts] } : {}),
        ...(split.reasoning ? { reasoning: split.reasoning } : {}),
        ...(folderPromptReason ? { folderPromptReason } : {}),
        toolSteps: directorToolSteps(previous, { id: "plan", status: "complete", detail: model.label }) }));
      void appendAgentMessage({
        sessionId: current.id,
        canvasId,
        recordKind: "complete_message",
        messageId: `a_${turn.id}`,
        runId: turn.id,
        role: "assistant",
        contentJson: JSON.stringify({ reply: plan.reply, reasoning: split.reasoning, nodes: plan.nodes.length }),
        projectToContext: true,
      });
      void recordAgentAcpEvent({
        sessionId: current.id,
        canvasId,
        runId: turn.id,
        connectionId: "local-desktop",
        streamKey: current.id,
        eventType: "RUN_FINISHED",
        envelopeJson: JSON.stringify({ turnId: turn.id, timestamp: Date.now() }),
      });
      void setAgentProjectPermission({ canvasId, budgetSpentDelta: 1 })
        .then((nextPerm) => {
          setAgentPermission(nextPerm);
          if (nextPerm.budgetThreshold > 0 && nextPerm.budgetSpent >= nextPerm.budgetThreshold) {
            toast.warning(`本项目 Agent 累计执行已达 ${nextPerm.budgetSpent} 次（设定阈值 ${nextPerm.budgetThreshold}）`);
          }
        })
        .catch(() => undefined);
      if (saved && !roleCreation && !skillCreation && !optimizingShots && (panel.current || scriptOriginal)) {
        const completed: DirectorTurn = { ...turn, status: "complete", plan };
        const applied = plan.nodes.length ? applyTurn(completed) : completed;
        if (applied && directorRunIds(plan).length) {
          if (automaticAtSend && isAutomaticTurn(turn.id)) await runPlan(applied, true);
          else if (historyRef.current.active === current.id) setFocusedConfirmation(turn.id);
        }
      }
      notifyAgentCompletion("导演回复已就绪。", notificationsRef.current, "创作Agent");
    } catch (error) {
      const detail = backendErrorMessage(error);
      const stopped = scriptOriginal && await generationClient.getProgress(turn.id)
        .then(result => result.summary.status === "cancelled", () => false);
      if (stopped) {
        updateTurn(turn.id, previous => ({ ...previous, status: "stopped",
          toolSteps: directorToolSteps(previous, { id: "plan", status: "paused" }) }));
        return;
      }
      const errorDetails = backendErrorDetails(error) ?? (scriptOriginal ? formatRawBackendError(error) : undefined);
      updateTurn(turn.id, previous => ({ ...previous, status: "failed", error: detail,
        ...(errorDetails ? { errorDetails } : {}),
        toolSteps: directorToolSteps(previous, { id: tool, status: "failed", detail }) }));
    } finally {
      await preparedSkill?.release();
      setPendingApproval(null);
      inFlight.current = null;
      screenplayRun.current = null;
      setScreenplayPreview("");
      setStoppingScreenplay(false);
      setBusy(false);
    }
  }

  async function settleScreenplay(turn: DirectorTurn, output: string, geminiParts?: readonly PromptGeminiPart[]) {
    const step = turn.screenplay!;
    const result = parseScreenplayStage(step, output);
    if (result.sections?.length) {
      const snapshot = screenplayNode.read(step.nodeKey);
      if (!snapshot) throw new Error("剧本节点已从画布移除。");
      const document = mergeScreenplaySections(snapshot.document, step, result.sections);
      if (document !== snapshot.document && await screenplayDocumentVersion(snapshot.document) !== step.version) {
        throw new Error("生成期间剧本已被编辑，请重新发送修改要求。");
      }
      const name = /^剧本\d*$/.test(snapshot.title) ? result.title : undefined;
      await screenplayNode.write(step.nodeKey, snapshot.document, document, name, name ? result.slug : undefined);
    }
    const brief = result.choices && turn.scriptSettings?.episodes
      ? { ...result.choices, episodes: turn.scriptSettings.episodes } : result.choices;
    const next = { ...step, choices: brief, sections: result.sections?.map(({ title, label }) => ({ title, label })) };
    const plan = { reply: result.reply.slice(0, 24000), nodes: [], links: [] };
    if (!updateTurn(turn.id, previous => ({ ...previous, status: "complete", screenplay: next, plan,
      ...(geminiParts?.length ? { geminiParts: [...geminiParts] } : {}),
      error: undefined, errorDetails: undefined }))) throw new Error("未能保存本轮剧本对话。");
    if (result.conversationTitle) {
      const previous = historyRef.current;
      const owner = previous.threads.find(thread => thread.turns.some(item => item.id === turn.id));
      if (owner && owner.title === owner.turns[0]?.input.slice(0, 36)) save({ ...previous, threads: previous.threads.map(thread =>
        thread === owner ? { ...thread, title: result.conversationTitle! } : thread) });
    }
    return next;
  }

  async function submitScreenplay(action?: ScreenplayAction) {
    if (inFlight.current || pendingScreenplay) return;
    const input = draft.trim();
    if (!action && !input && !attachments.length) return;
    if (!isDesktopRuntime() || !model) {
      setIssue("请在桌面应用的设置中启用支持文本生成的模型。");
      return;
    }
    const nodeReferences = attachments.flatMap(attachment => attachment.nodeKey ? [attachment.nodeKey] : []);
    if (nodeReferences.some(key => !nodeKeys.has(key))) {
      setIssue("引用的项目素材已从画布移除，请重新选择。");
      return;
    }
    const firstCompleted = current.turns.find(turn => turn.screenplay?.phase === "questions" && turn.status === "complete");
    const first = firstCompleted ?? current.turns.find(turn => turn.screenplay);
    const latest = lastScreenplay?.screenplay;
    const id = crypto.randomUUID();
    const nodeKey = latest?.nodeKey ?? first?.screenplay?.nodeKey ?? directorDraftKey(id, "screenplay");
    const written = latest ? nextScreenplayEpisode(current.turns, latest) - 1 : 0;
    const episode = written + 1;
    const phase = action?.kind === "episode" ? "episode" : !latest ? "questions" :
      latest.phase === "questions" || (latest.phase === "outline" && !written) ? "outline" : "revision";
    const brief = action?.kind === "answer" ? action.brief :
      latest?.brief ?? (latest?.choices ? screenplayBrief(latest.choices) : undefined);
    if (phase === "episode" && (!brief || episode > brief.episodes)) return;
    const text = action?.kind === "answer" ? screenplayBriefText(action.brief) :
      action?.kind === "episode" ? (episode === 1 ? "就这样，写正文" : `继续写第 ${episode} 集`) :
      input || "请根据所附参考素材创作原创剧本。";
    const premise = firstCompleted?.input ?? text;
    const scriptSettings = scriptDraft?.settings ?? firstCompleted?.scriptSettings;
    const styleImage = scriptDraft?.value.styleImage;
    const files = attachments.flatMap(item => item.file ? [item.file] : []);
    if (styleImage && !files.some(file => file.localPath === styleImage.localPath)) files.unshift(styleImage);
    const references = attachments.flatMap(item => item.reference ? [item.reference] : []);
    const context = workflowSelected || nodeReferences.length ? getCanvasContext(nodeReferences, workflowSelected).context : null;
    const selections = attachments.flatMap(item => item.selection ? [item.selection] : []);
    const originalMaterials = firstCompleted?.screenplay?.materials;
    let step: ScreenplayStep = { nodeKey, phase, brief, ...(phase === "episode" ? { episode } : {}),
      ...(action?.kind === "episode" && !written ? { confirmation: "outline" } :
        action?.kind === "answer" ? { confirmation: "brief" } : {}),
      ...(phase === "questions" && (files.length || references.length) ? { materials: { files, references } } : {}) };
    let turn: DirectorTurn = {
      id, status: "pending", input: text, intent: "script_original", scriptSettings,
      screenplay: step, sources: {}, attachments: [...files.map(file => file.displayName),
        ...attachments.flatMap(item => !item.file ? [item.name] : [])],
    };
    let run: NonNullable<typeof screenplayRun.current> = { id, body: "", hasReply: false };
    let recorded = false;
    let clearedDraft: DirectorDraft | undefined;
    const automatic = current.generationMode === "automatic";
    inFlight.current = id;
    screenplayRun.current = run;
    setBusy(true);
    setIssue("");
    closeReferences();
    setMediaPicker(false);
    try {
      let userPrompt = text;
      while (true) {
        const original = screenplayNode.read(nodeKey);
        if (!original && step.phase !== "questions") throw new Error("剧本节点已从画布移除，请新建对话继续创作。");
        if (step.phase !== "questions") step = { ...step, version: await screenplayDocumentVersion(original?.document ?? "") };
        turn = { ...turn, screenplay: step };
        if (!append(turn, undefined, current.id)) throw new Error("未能保存本轮对话，请检查本机存储空间。");
        recorded = true;
        if (turn.id === id && !action) {
          updateDraft(previous => {
            if (previous !== composing && (previous.message !== composing.message || previous.attachments !== composing.attachments ||
                previous.scriptDraft !== composing.scriptDraft || previous.chosenMedia !== composing.chosenMedia)) return previous;
            clearedDraft = { ...previous, message: [], attachments: [], scriptDraft: null, chosenMedia: [] };
            return clearedDraft;
          }, current.id);
          onManuscriptGuideAction?.("send");
        }
        if (step.phase === "questions") await screenplayNode.create(nodeKey, panel.current?.getBoundingClientRect().left ?? window.innerWidth);
        if (run.stopRequested) {
          updateTurn(turn.id, previous => ({ ...previous, status: "stopped" }));
          return;
        }
        run.submitted = true;
        const stageFiles = step.phase === "outline"
          ? [...new Map([...(originalMaterials?.files ?? []), ...files].map(file => [file.localPath, file])).values()] :
          turn.id === id ? files : [];
        const stageReferences = step.phase === "outline"
          ? [...new Map([...(originalMaterials?.references ?? []), ...references].map(item => [JSON.stringify(item.target), item])).values()] :
          turn.id === id ? references : [];
        const reply = await promptNodeClient.run({
          canvasId, sourceNodeId: "tv-director-" + turn.id, mode: "video_prompt", generalText: true, task: "generate",
          providerConnectionId: model.providerId, modelDefinitionId: model.modelDefinitionId,
          userPrompt: screenplayStagePrompt(step, userPrompt, premise, scriptSettings, original?.document ?? "", context, selections),
          multimodalInputs: stageFiles, referenceInputs: stageReferences,
        }, turn.id);
        const finished = await settleScreenplay(turn, reply.optimizedPrompt, reply.geminiParts);
        if (step.phase === "episode" || step.phase === "revision") {
          notifyAgentCompletion("剧本已写入画布。", notificationsRef.current, "创作Agent");
        }
        if (!automatic || run.stopRequested || step.phase === "revision" ||
          !panel.current || historyRef.current.active !== current.id || !isAutomaticTurn(turn.id)) return;
        const newBrief = finished.choices ? screenplayBrief(finished.choices) : finished.brief;
        const followingEpisode = (finished.episode ?? 0) + 1;
        if (!newBrief || followingEpisode > newBrief.episodes) return;
        step = finished.phase === "questions" ? { nodeKey, phase: "outline", brief: newBrief, confirmation: "brief" } :
          { nodeKey, phase: "episode", brief: newBrief, episode: followingEpisode,
            ...(followingEpisode === 1 ? { confirmation: "outline" } : {}) };
        userPrompt = step.phase === "outline" ? screenplayBriefText(newBrief) :
          followingEpisode === 1 ? "就这样，写正文" : `继续写第 ${followingEpisode} 集`;
        const nextId = crypto.randomUUID();
        turn = { id: nextId, status: "pending", input: userPrompt, intent: "script_original", scriptSettings, screenplay: step, sources: {}, attachments: [] };
        recorded = false;
        run = { id: nextId, body: "", hasReply: false };
        screenplayRun.current = run;
        inFlight.current = nextId;
        setScreenplayPreview("");
      }
    } catch (error) {
      const stopped = run.stopRequested && await generationClient.getProgress(turn.id)
        .then(result => result.summary.status === "cancelled", () => !run.submitted);
      if (recorded) updateTurn(turn.id, previous => ({ ...previous, status: stopped ? "stopped" : "failed",
        ...(stopped ? {} : { error: backendErrorMessage(error), errorDetails: formatRawBackendError(error) }) }));
      else setIssue(backendErrorMessage(error));
      if (turn.id === id && !stopped && clearedDraft) updateDraft(previous => previous === clearedDraft ? composing : previous, current.id);
    } finally {
      inFlight.current = null;
      screenplayRun.current = null;
      setScreenplayPreview("");
      setStoppingScreenplay(false);
      setBusy(false);
    }
  }

  async function stopScreenplay() {
    const run = screenplayRun.current;
    if (!run || stoppingScreenplay || run.stopRequested) return;
    run.stopRequested = true;
    setStoppingScreenplay(true);
    if (!run.submitted) return;
    try {
      await generationClient.cancel(run.id);
    } catch (error) {
      run.stopRequested = false;
      if (screenplayRun.current === run) setIssue(backendErrorMessage(error));
    } finally {
      setStoppingScreenplay(false);
    }
  }

  function applyTurn(turn: DirectorTurn) {
    try {
      const appliedQuality = onApply(turn, panel.current?.getBoundingClientRect().left ?? window.innerWidth);
      const next = { ...turn, applied: true, appliedQuality, applyError: undefined };
      return updateTurn(turn.id, currentTurn => ({ ...currentTurn, applied: true, appliedQuality, applyError: undefined,
        toolSteps: directorToolSteps(currentTurn, { id: "canvas", status: "complete", detail: `${turn.plan?.nodes.length ?? 0} 个节点` }),
      })) ? next : null;
    } catch (error) {
      const detail = backendErrorMessage(error);
      updateTurn(turn.id, currentTurn => ({ ...currentTurn, applyError: detail,
        toolSteps: directorToolSteps(currentTurn, { id: "canvas", status: "failed", detail }) }));
      return null;
    }
  }

  async function recover(turn: DirectorTurn) {
    if (checking || turn.id === inFlight.current) return;
    setChecking(true);
    setIssue("");
    try {
      const { items } = await generationClient.list({ canvasId, sourceNodeId: "tv-director-" + turn.id, limit: 1 });
      const task = items[0];
      if (!task && turn.screenplay) {
        updateTurn(turn.id, previous => ({ ...previous, status: "failed", error: "未找到本轮供应商请求，可以重新发送。" }));
      } else if (!task) {
        setIssue("暂未找到本轮请求记录。可以稍后再次查询。");
      } else if (task.status === "succeeded") {
        const detail = await generationClient.get(task.id);
        const output = detail.textOutput?.optimizedPrompt ?? "";
        if (turn.screenplay) await settleScreenplay(turn, output, detail.textOutput?.geminiParts);
        else {
          const response = parseDirectorReply(output, turn.sources, turn.roleCreation, turn.mediaModels, turn.skillCreation);
          const plan = turn.intent === "script_original" ? screenplayDirectorPlan(response) : response;
          updateTurn(turn.id, previous => ({ ...previous, status: "complete", plan,
            ...(detail.textOutput?.geminiParts?.length ? { geminiParts: [...detail.textOutput.geminiParts] } : {}),
            toolSteps: directorToolSteps(previous, { id: "plan", status: "complete" }) }));
        }
      } else if (task.status === "cancelled" && turn.intent === "script_original") {
        updateTurn(turn.id, previous => ({ ...previous, status: "stopped",
          toolSteps: directorToolSteps(previous, { id: "plan", status: "paused" }) }));
      } else if (["failed", "interrupted", "unknown", "cancelled"].includes(task.status)) {
        const detail = await generationClient.get(task.id);
        const error = detail.finalError ? backendErrorMessage(detail.finalError) : "请求已结束，未收到完整回复。";
        const errorDetails = detail.finalError ? formatRawBackendError(detail.finalError) : undefined;
        updateTurn(turn.id, previous => ({ ...previous, status: "failed", error,
          ...(errorDetails ? { errorDetails } : {}),
          toolSteps: directorToolSteps(previous, { id: "plan", status: "failed", detail: error }) }));
      } else {
        setIssue("供应商还在处理这一轮，请稍后查询。");
      }
    } catch (error) {
      setIssue(backendErrorMessage(error));
    } finally {
      setChecking(false);
    }
  }

  function displayedRun(turn: DirectorTurn, draftId: string) {
    const preview = describeRun(turn, draftId);
    const revised = reviewedDetails[`${turn.id}/${draftId}`];
    return !preview.issue && revised?.configuration === preview.configuration && revised?.details
      ? { ...preview, details: revised.details } : preview;
  }

  async function runPlan(turn: DirectorTurn, automatic = false, reviewed?: readonly DirectorRunPreview[]) {
    if (runControl.current || !turn.plan) return;
    setIssue("");
    setFocusedConfirmation(null);
    const controller = new AbortController();
    runControl.current = controller;
    setRunningTurn(turn.id);
    setRunProgress("检查生成方案…");
    try {
      const jobs = turn.jobs ?? await Promise.all(directorRunIds(turn.plan)
        .map(async (id): Promise<DirectorJob> => ({
          draftId: id, taskId: await directorMediaTaskId(turn.id, id), status: "ready",
        })));
      controller.signal.throwIfAborted();
      if (!updateTurn(turn.id, currentTurn => ({ ...currentTurn, jobs, mediaDeferred: undefined, mediaError: undefined, mediaErrorDetails: undefined,
        toolSteps: directorToolSteps(currentTurn, { id: "media", status: "running" }) }))) return;
      await onRun(turn, jobs, job => {
        if (!updateTurn(turn.id, currentTurn => ({
          ...currentTurn, jobs: currentTurn.jobs?.map(candidate => candidate.draftId === job.draftId ? job : candidate) ?? [],
        }))) throw new Error("未能保存任务记录，已暂停方案。");
      }, setRunProgress, controller.signal, automatic ? { allowNewSubmission: () => isAutomaticTurn(turn.id) } : {
        ...(reviewed ? { reviewed } : {}),
        onReviewChange: preview => setReviewedDetails(previous => ({ ...previous, [`${turn.id}/${preview.draftId}`]: preview })),
      });
      saveToolSteps(turn.id, { id: "media", status: "complete" });
    } catch (error) {
      const detail = controller.signal.aborted ? undefined : backendErrorMessage(error);
      const rawErrorDetails = controller.signal.aborted
        ? undefined
        : error != null && typeof error === "object" && "details" in error && (error as { details?: unknown }).details != null
          ? formatRawBackendError((error as { details?: unknown }).details)
          : backendErrorDetails(error) ?? undefined;
      updateTurn(turn.id, currentTurn => ({
        ...currentTurn, mediaDeferred: controller.signal.aborted || undefined,
        mediaError: detail, mediaErrorDetails: rawErrorDetails,
        toolSteps: directorToolSteps(currentTurn, { id: "media", status: detail ? "failed" : "paused", detail }),
      }));
    } finally {
      runControl.current = null;
      setRunningTurn(null);
      setRunProgress("");
    }
  }

  function updateNotification(value: AgentCompletionNotification) {
    const previous = notificationsRef.current;
    notificationsRef.current = value;
    setNotification(value);
    try {
      localStorage.setItem(DIRECTOR_NOTIFICATION_KEY, value);
    } catch (error) {
      if (!isDesktopRuntime()) {
        notificationsRef.current = previous;
        setNotification(previous);
        setIssue(backendErrorMessage(error));
        return;
      }
    }
    if (isDesktopRuntime()) {
      void generalSettingsClient.save({ agentCompletionNotification: value }).catch((error: unknown) => {
        notificationsRef.current = previous;
        setNotification(previous);
        try { localStorage.setItem(DIRECTOR_NOTIFICATION_KEY, previous); } catch { /* 忽略回滚镜像失败。 */ }
        setIssue(backendErrorMessage(error));
      });
    }
  }

  function updateDefaultMode(mode: "manual" | "automatic", syncActiveThread: boolean) {
    const previous = defaultMode;
    try {
      saveDirectorDefaultMode(mode);
    } catch (error) {
      if (!isDesktopRuntime()) {
        setIssue(backendErrorMessage(error));
        return false;
      }
    }
    setDefaultMode(mode);
    if (syncActiveThread && !changeGenerationMode(mode)) return false;
    if (isDesktopRuntime()) {
      void generalSettingsClient.save({ agentAutoGenerate: mode === "automatic" }).catch((error: unknown) => {
        try { saveDirectorDefaultMode(previous); } catch { /* 忽略回滚镜像失败。 */ }
        setDefaultMode(previous);
        setIssue(backendErrorMessage(error));
      });
    }
    return true;
  }

  function openDirectorTask(id: DirectorWelcomeAction) {
    setIssue("");
    if (id === "skill") {
      closeReferences();
      setMediaPicker(false);
      setSkillOpen(true);
      return;
    }
    setSkillOpen(false);
    setRoleCreation(false);
    setOptimizingShots(id === "optimize");
    if (id === "presets") {
      if (storyboard) {
        setIntent("script_original");
        setSkillOpen(false);
        setMediaPicker(false);
        closeReferences();
      }
      setPresetOpen(true);
      onManuscriptGuideAction?.("open-preset");
      return;
    }
    setScriptDraft(null);
    if (id === "storyboard") {
      setIntent("directing");
      setUseCanvas(false);
      setRolePanel(true);
      prefillDirecting(DIRECTOR_STORYBOARD_DRAFT);
      return;
    }
    if (id === "adapt") {
      setIntent("script_adaptation");
      setUseCanvas(false);
      void attachFiles(true);
      return;
    }
    const directed = id === "directing" || id === "optimize";
    setIntent(directed ? "directing" : "omni");
    setUseCanvas(id === "canvas");
    const text = DIRECTOR_TASKS.find(task => task.id === id)?.draft;
    if (id === "optimize") setDraft("请批量优化已引用视频节点的镜头语言和提示词，逐一保留原意。");
    else if (text) setDraft(text);
    if (directed) {
      if (directorGuideStep === 1) {
        closeReferences();
        setRolePanel(true);
        onDirectorGuideAdvance();
      } else openReferences();
    } else composer.current?.focus();
  }

  function startSkillAssistant(prompt?: string, editSkill?: CustomAgentSkill, useCurrentCanvas = false) {
    setIntent("omni");
    setRoleCreation(false);
    setSkillCreation(true);
    setOptimizingShots(false);
    setUseCanvas(useCurrentCanvas);
    closeReferences();
    setRolePanel(false);
    setSkillOpen(false);
    if (editSkill) {
      setEditingSkillId(editSkill.id);
      setSelectedSkill({ ...editSkill, source: "library" });
    } else {
      setEditingSkillId(null);
    }
    if (prompt !== undefined) setDraft(prompt);
    else if (editSkill) setDraft(`请帮我优化和修改技能「${editSkill.name}」。`);
    requestAnimationFrame(() => composer.current?.focus());
  }

  function buildSkillFromDraft(skillDraft: DirectorSkillDraft, saveAsNew: boolean): CustomAgentSkill {
    return createSkillFromDraft(skillDraft, archive.agentSkills, editingSkillId, saveAsNew);
  }

  async function saveLocalSkillFromDirector(saved: CustomAgentSkill, useAfterSave = true) {
    await updateCreateArchive(previous => ({
      ...previous,
      agentSkills: [...previous.agentSkills.filter(item => item.id !== saved.id), saved],
    }));
    toast.success(`已保存技能「${saved.name}」`);
    if (useAfterSave && saved.enabled) {
      setSelectedSkill({ ...saved, source: "library" });
      setSkillCreation(false);
      setEditingSkillId(null);
    }
  }

  function createRoleInChat() {
    setIntent("directing");
    setRoleCreation(true);
    setOptimizingShots(false);
    setUseCanvas(false);
    closeReferences();
    setRolePanel(false);
    setSkillOpen(false);
    setDraft("帮我创建一个新的导演角色");
    requestAnimationFrame(() => composer.current?.focus());
  }

  function saveRole(role: DirectorRole) {
    const currentRoles = loadDirectorRoles();
    const existing = currentRoles.find(item => item.id === role.id);
    const version = { ...role, revision: existing ? (existing.revision ?? 1) + 1 : 1 };
    saveDirectorRoles(existing ? currentRoles.map(item => item.id === role.id ? version : item) : [...currentRoles, version]);
    if (roleDialog?.asSkill) setSelectedSkill({ ...version, source: "role" });
    else selectRole(version);
    setRoleDialog(null);
    requestAnimationFrame(() => composer.current?.focus({ preventScroll: true }));
  }

  function chooseRole(id: string) {
    const role = roles.find(item => item.id === id);
    if (role) selectRole(role);
  }

  function selectRole(role: DirectorRole) {
    const previous = historyRef.current;
    save({ ...previous, directorRoleId: role.id, threads: previous.threads.map(thread => thread.id === previous.active
      ? { ...thread, role: bindDirectorRole(role) } : thread) });
    setRoleCreation(false);
  }

  function prefillDirecting(value: string, references = false) {
    setIssue("");
    setDraft(value);
    setRoleCreation(false);
    setOptimizingShots(references);
    if (references) openReferences();
    else {
      closeReferences();
      composer.current?.focus();
    }
  }

  function toggleHistory() {
    setPicker(null);
    setHeaderMenu(null);
    setSkillOpen(false);
    setMediaPicker(false);
    closeReferences();
    setIssue("");
    if (screenplayPanel) setScreenplayHistoryOpen(!screenplayHistoryOpen);
    else setView(view === "history" ? "chat" : "history");
  }

  function toggleSkills() {
    closeReferences();
    setHeaderMenu(null);
    setMediaPicker(false);
    setSkillOpen(!skillOpen);
  }

  function deleteRole(id: string) {
    saveDirectorRoles(loadDirectorRoles().filter(role => role.id !== id));
    const previous = historyRef.current;
    save({ ...previous, directorRoleId: previous.directorRoleId === id ? "auto" : previous.directorRoleId,
      threads: previous.threads.map(thread => thread.role?.id === id ? { ...thread, role: undefined } : thread) });
    setSelectedSkill(skill => skill?.source === "role" && skill.id === id ? null : skill);
    setRoleDialog(null);
  }

  if (!present) return null;
  const welcomeTasks = directorWelcomeTasks(!!storyboard, nodeKeys.size > 0);
  const compactComposer = !!storyboard && intent === "omni";
  const screenplayComposer = screenplayPanel && scriptOriginal;
  const canStopScreenplay = busy && current.turns.some(turn => turn.id === screenplayRun.current?.id);
  const modelLabel = model && (screenplayComposer ? screenplayModelOption(model).label : model.label);
  const centeredWelcome = !!storyboard && !storyboard.assetsVisible && view === "chat" && !picker && !current.turns.length && !roleCreation;
  const storyboardPlaceholder = directing ? "选择视频节点或直接输入你的想法..." :
    scriptOriginal ? "输入你的剧本想法..." : intent === "script_adaptation" ? "上传故事或输入改编需求..." :
      "开始你的创作，或者 @ 引用工作流/节点/资源";
  const newThreadAvailable = !!(current.turns.length || draft.trim() || attachments.length || chosenMedia.length ||
    selectedSkill || scriptDraft || useCanvas || intent !== "omni");
  const modelControl = <button ref={modelAnchor} type="button" className={"tv-director__model-trigger" + (compactComposer ? " tv-director__model-trigger--compact" : "")}
    aria-label={screenplayComposer || (storyboard && intent !== "omni") ? "选择剧本模型" : "选择导演模型"} aria-expanded={mediaPicker}
    aria-describedby={modelFallback && !mediaPicker ? modelFallbackId : undefined}
    data-tooltip={model ? [model.providerName, model.label].filter(Boolean).join(" · ") : "请在全局设置启用文本模型"}
    onClick={() => { closeReferences(); setHeaderMenu(null); setSkillOpen(false); setMediaPicker(!mediaPicker); }}>
    {(!storyboard && !screenplayComposer) || compactComposer ? <LibTVMediaIcon name={storyboard ? "agent-composer-model" : "style-cube"} size={16} /> : null}
    {compactComposer ? null : <>
      <span>{storyboard || screenplayComposer ? null : <small>{textModelLabel}</small>}<strong>{storyboard ? "剧本模型" : modelLabel ?? "未配置"}</strong></span>
      <LibTVMediaIcon name="icon-chevron-down-small" size={storyboard || screenplayComposer ? 16 : 12} />
    </>}
  </button>;
  function changeGenerationMode(value: "manual" | "automatic") {
    const next = historyRef.current;
    const activeThread = next.threads.find(thread => thread.id === next.active);
    if (activeThread?.generationMode === value) return true;
    return save({ ...next, threads: next.threads.map(thread => thread.id === next.active
      ? { ...thread, generationMode: value } : thread) }, false);
  }
  const generationControl = <CanvasSelect ariaLabel={screenplayComposer ? generationMode === "manual" ? "手动生成" : "自动生成" : "导演生成模式"}
    className={"tv-director__generation" + (compactComposer || screenplayComposer ? " tv-director__generation--compact" : "")} preferAbove
    chevronIcon={compactComposer || screenplayComposer ? <></> : undefined}
    menuWidth={240} menuClassName="tv-director__generation-menu" showOptionDescriptions
    value={generationMode} options={[
      { value: "manual", label: "手动生成", description: "TV Director 每次生成前询问",
        icon: <LibTVMediaIcon name={storyboard || screenplayComposer ? "agent-composer-hand" : "hand-n"} size={16} /> },
      { value: "automatic", label: "自动生成", description: "TV Director 直接提交生成任务",
        icon: <LibTVMediaIcon name={storyboard || screenplayComposer ? "agent-composer-auto" : "prompt-optimize"} size={16} /> },
    ]}
    title={screenplayComposer ? "切换剧本生成方式" : "自动生成会应用新方案并提交媒体任务，使用所配置供应商的额度"}
    onChange={value => {
      if (value === "manual" || value === "automatic") changeGenerationMode(value);
    }} />;
  const qualityControl = <CanvasSelect ariaLabel="导演输出画质" className="tv-director__quality" value={quality} preferAbove
      title="高清按已选媒体模型支持的画质写入新节点"
      options={qualityOptions} onChange={value => {
        if (value === "auto" || value === "hd") save({ ...historyRef.current, quality: value });
      }} />
  const intentLabel = scriptOriginal ? "剧本原创" : intent === "script_adaptation" ? "剧本改编" : "导演执导";
  const content = (
    <>
    <aside ref={panel} className={"tv-director" + (storyboard ? " tv-director--storyboard" : history.docked ? (dockSide === "left" ? " tv-director--docked tv-director--docked-left" : " tv-director--docked") : " tv-director--floating") + (!open ? " tv-director--leaving" : "")}
      data-screenplay={screenplayPanel || undefined}
      style={floating ? floatingWindow.rect : undefined}
      aria-labelledby={titleId} onDragOver={event => {
        if (!storyboard || !event.dataTransfer.types.includes(STORYBOARD_ASSET_DRAG_TYPE)) return;
        event.preventDefault();
        event.dataTransfer.dropEffect = "copy";
        setDropActive(true);
      }} onDragLeave={event => {
        if (!(event.relatedTarget instanceof Node) || !event.currentTarget.contains(event.relatedTarget)) setDropActive(false);
      }} onDrop={event => {
        if (!storyboard || !event.dataTransfer.types.includes(STORYBOARD_ASSET_DRAG_TYPE)) return;
        event.preventDefault();
        setDropActive(false);
        const key = event.dataTransfer.getData(STORYBOARD_ASSET_DRAG_TYPE);
        const asset = getProjectAssets().find(candidate => candidate.key === key);
        if (asset) attachProjectAsset(asset);
      }}>
      <header className="tv-director__header" data-dragging={floatingWindow.dragging || undefined}
        onPointerDown={floating ? floatingWindow.move : undefined}
        onClickCapture={floating ? floatingWindow.preventDraggedTitleClick : undefined}>
        <h2 id={titleId}><button type="button" className="tv-director__thread-title"
          aria-label={current.title + " · 对话历史"} aria-expanded={view === "history" || screenplayHistoryOpen} onClick={toggleHistory}>
          <span>{view === "attachments" ? "添加素材" : view === "history" ? "历史对话" : current.title}</span>
          <LibTVMediaIcon name="icon-chevron-down-small" size={screenplayPanel ? 16 : 12} />
        </button></h2>
        <DirectorIconButton label="新对话" icon={storyboard || screenplayPanel ? "agent-chat-new" : "plus-s"} size={storyboard || screenplayPanel ? 16 : 18}
          disabled={(!!storyboard || screenplayPanel) && !newThreadAvailable} onClick={() => changeThread()} />
        {storyboard || screenplayPanel ? null : <DirectorIconButton label="导演执导教程" icon="text-file" onClick={onDirectorGuideStart} />}
        <DirectorIconButton label="TV Director 全局设置" icon={storyboard || screenplayPanel ? "agent-settings" : "icon-generate-settings1"} size={storyboard || screenplayPanel ? 16 : 18} pressed={headerMenu === "settings"}
          onClick={() => setHeaderMenu(headerMenu === "settings" ? null : "settings")} />
        {storyboard ? <>
          <DirectorIconButton label="布局" icon="storyboard" size={16} pressed={headerMenu === "layout"}
            onClick={() => setHeaderMenu(headerMenu === "layout" ? null : "layout")} />
        </> : <>
          {history.docked ? (
            <DirectorIconButton
              label={dockSide === "left" ? "切到右侧停靠" : "切到左侧停靠"}
              icon="storyboard"
              size={screenplayPanel ? 16 : 18}
              onClick={() => save({ ...historyRef.current, dockSide: dockSide === "left" ? "right" : "left" })}
            />
          ) : null}
          <DirectorIconButton label={history.docked ? "切换为浮窗" : "停靠到侧边"}
            icon={screenplayPanel ? history.docked ? PanelsTopLeft : "agent-dock-right" : "storyboard"} size={screenplayPanel ? 16 : 18}
            pressed={history.docked === true}
            onClick={() => save({ ...historyRef.current, docked: !historyRef.current.docked })} />
          <DirectorIconButton label={screenplayPanel ? "收起对话" : "关闭 TV Director"} icon={screenplayPanel ? "agent-collapse" : "close"}
            size={screenplayPanel ? 16 : 18} onClick={close} />
        </>}
      </header>
      {screenplayPanel && screenplayHistoryOpen ? <TvDirectorHistory compact threads={history.threads} activeId={history.active}
        executingId={inFlight.current} runningId={runningTurn} onChoose={changeThread} onRename={renameThread} onDelete={deleteThread} /> : null}
      {headerMenu === "settings" && screenplayPanel ? <TvDirectorScreenplaySettings automatic={defaultMode === "automatic"}
        notification={notification} onClose={() => setHeaderMenu(null)}
        onSave={(automatic, completion) => {
          const mode = automatic ? "automatic" : "manual";
          if (!updateDefaultMode(mode, true)) return;
          if (completion !== undefined) updateNotification(completion);
          setHeaderMenu(null);
        }} /> : headerMenu && headerMenu !== "attachments" ? <div className={"tv-director__storyboard-menu" +
        (headerMenu === "settings" ? " tv-director__settings" : " tv-director__layout-menu")}
        role={headerMenu === "settings" ? "dialog" : undefined}
        aria-label={headerMenu === "settings" ? "导演设置" : "布局"}>
        {headerMenu === "layout" && storyboard ? <>
          {storyboard.assetsVisible ? <>
            <small>对话位置</small>
            {(["left", "right"] as const).map(side => <button key={side} type="button"
              aria-pressed={storyboard.layout.chatSide === side} onClick={() => { storyboard.onChange({ chatSide: side }); setHeaderMenu(null); }}>
              <LibTVMediaIcon name="storyboard" size={14} className={side === "right" ? "tv-director__layout-mirror" : ""} />
              <span>{side === "left" ? "左侧" : "右侧"}</span>
              {storyboard.layout.chatSide === side ? <LibTVMediaIcon name="check" size={14} /> : null}
            </button>)}
            <hr />
          </> : null}
          <button type="button" role="switch" aria-checked={storyboard.layout.showAssets}
            onClick={() => storyboard.onChange({ showAssets: !storyboard.layout.showAssets })}>
            <span>显示项目素材</span><i className="tv-director__layout-switch" aria-hidden="true" />
          </button>
        </> : <>
          <strong>TV Director 全局设置</strong>
          <button type="button" role="switch" aria-checked={defaultMode === "automatic"}
            onClick={() => {
              const next = defaultMode === "automatic" ? "manual" : "automatic";
              updateDefaultMode(next, true);
            }}>自动生成图片/视频/音频/剧本</button>
          <small>开启后无需逐次确认，直接提交生成任务。</small>
          <span>输出画质</span>{qualityControl}
          <span>完成通知</span><CanvasSelect ariaLabel="完成通知" value={notification} options={AGENT_NOTIFICATION_OPTIONS}
            onChange={value => {
              if (isAgentCompletionNotification(value)) updateNotification(value);
            }} />
          {storyboard ? <button type="button" onClick={() => { setHeaderMenu(null); onDirectorGuideStart(); }}>
            <LibTVMediaIcon name="text-file" size={16} />导演执导教程
          </button> : null}
          <button type="button" onClick={() => { setHeaderMenu(null); setPermissionDialogOpen(true); }}>
            <ShieldCheck size={15} aria-hidden="true" />桌面权限与预算（{agentPermission.policy === "full_access" ? "完全授权" : "逐次确认"}）
          </button>
          <button type="button" disabled={compacting || current.turns.length < 2} onClick={() => {
            setCompacting(true);
            const summary = current.turns.slice(0, -2).map((t, i) => `${i + 1}. ${t.input.slice(0, 80)}`).join("；");
            void compactAgentSession({ sessionId: current.id, canvasId, summaryText: summary || current.title, keepRecent: 4 })
              .then((res) => { toast.success(`已完成上下文压缩（归档 ${res.compactedCount} 条，保留 ${res.remainingCount} 条）`); })
              .catch((err) => { toast.error(backendErrorMessage(err)); })
              .finally(() => { setCompacting(false); setHeaderMenu(null); });
          }}>
            <Minimize2 size={15} aria-hidden="true" />{compacting ? "正在压缩上下文…" : "压缩当前会话上下文"}
          </button>
          <button type="button" disabled={current.turns.length === 0} onClick={() => {
            const md = formatThreadAsShareMarkdown(
              current.title,
              current.turns.map(t => ({
                input: t.input,
                ...(t.plan?.reply !== undefined ? { reply: t.plan.reply } : {}),
              })),
            );
            void navigator.clipboard.writeText(md)
              .then(() => toast.success("已复制当前对话 Markdown 分享文本"))
              .catch(() => toast.error("复制分享内容失败"));
            setHeaderMenu(null);
          }}>
            <Share2 size={15} aria-hidden="true" />复制分享当前对话
          </button>
          <button type="button" onClick={() => setHeaderMenu(null)}>完成</button>
        </>}
      </div> : null}

      <div className="tv-director__workspace-content" data-centered={centeredWelcome || undefined} data-mode={storyboard ? intent : undefined}>
      {picker ? <CanvasFeatureAssetPicker kind={picker} targets={sourceOptions} titleId={titleId + "-assets"} listAssets={listAssets}
        hasCloud={!!assetProviderId} onBack={() => setPicker(null)}
        onChoose={key => {
          const source = getSources(picker).find(item => item.key === key);
          if (source) attachReference(source);
        }}
        onChooseAsset={attachAsset}
        onChooseFile={async (path, signal) => {
          const asset = await importFile(picker, path, signal);
          if (asset && !signal.aborted) attachAsset(asset);
        }} /> : (
        <div className="tv-director__body" ref={threadScroll}>
          {view === "history" ? (
            <TvDirectorHistory threads={history.threads} activeId={history.active} executingId={inFlight.current} runningId={runningTurn}
              onChoose={changeThread} onRename={renameThread} onDelete={deleteThread} />
          ) : view === "attachments" ? (
            <div className="tv-director__choices">
              <button type="button" onClick={() => setView("chat")}>返回对话</button>
              <button ref={attachmentRef(false)} type="button" onClick={() => void attachFiles(false)}><LibTVMediaIcon name="upload" />上传文件</button>
              {isDesktopRuntime() ? (
                <button type="button" onClick={() => void pickFolderAndContinue()}>
                  <FolderOpen size={15} aria-hidden="true" />选择本地文件夹
                </button>
              ) : null}
              {(["image", "video", "audio"] as const).map(kind => <button key={kind} type="button" onClick={() => setPicker(kind)}>
                <LibTVMediaIcon name="library-q4-grid" />从画布或素材库选{DIRECTOR_NODE_LABELS[kind]}
              </button>)}
            </div>
          ) : directing && (!current.turns.length || rolePanel) ? <TvDirectorRoles roles={roles} role={selectedRole} storyboard={!!storyboard}
            onSelect={id => { chooseRole(id); setRolePanel(false); }}
            onImport={() => setRoleDialog({ initial: null, importMode: true })}
            onCreate={createRoleInChat}
            onEdit={role => setRoleDialog({ initial: role, importMode: false })}
            onOptimize={() => prefillDirecting("请批量优化已引用视频节点的镜头语言和提示词，逐一保留原意。", true)}
            onStoryboard={() => prefillDirecting(DIRECTOR_STORYBOARD_DRAFT)} />
          : !current.turns.length && !screenplayComposer ? (
            <div className="tv-director__welcome">
              <h3>让 创作Agent 辅助你的无限创意</h3>
              <div className="tv-director__choices">
                {welcomeTasks.map(task => <button key={task.id} type="button" ref={task.id === "adapt" ? attachmentRef(true) : undefined} onClick={() => openDirectorTask(task.id)}>
                  {storyboard && storyboardWelcomeIcons[task.id] ?
                    <img src={`/storyboard/${storyboardWelcomeIcons[task.id]}.svg`} alt="" /> : <LibTVMediaIcon name={task.icon} />}
                  <span>{task.label}</span>
                </button>)}
              </div>
              {isDesktopRuntime() && !storyboard ? (
                <TvDirectorDesktopHotPresets
                  onSelect={(preset) => {
                    updateDraft((prev) => ({ ...prev, message: [preset.prompt], intent: "omni" }));
                    composer.current?.focus();
                  }}
                />
              ) : null}
            </div>
          ) : current.turns.map((turn, index) => {
            if (turn.screenplay) {
              const step = turn.screenplay;
              const node = screenplayNode.read(step.nodeKey);
              const active = turn === lastScreenplay;
              const episode = active && step.brief ? nextScreenplayEpisode(current.turns, step) : undefined;
              return <TvDirectorScreenplayTurn key={turn.id} turn={{ ...turn, screenplay: step }} active={active}
                waiting={pendingScreenplay || busy || !node} title={node?.title ?? ""} nodeExists={node != null}
                progress={inFlight.current === turn.id} preview={screenplayRun.current?.id === turn.id ? screenplayPreview : ""}
                answer={current.turns[index + 1]}
                nextEpisode={episode && step.brief && episode <= step.brief.episodes ? episode : undefined}
                checking={checking} onAnswer={brief => void submitScreenplay({ kind: "answer", brief })}
                onEpisode={() => void submitScreenplay({ kind: "episode" })}
                onRevise={() => composer.current?.focus()}
                onOpen={section => screenplayNode.open(step.nodeKey, section)}
                onLocate={() => onLocate([step.nodeKey], panel.current?.getBoundingClientRect().left ?? window.innerWidth)}
                onRecover={() => void recover(turn)}
                onCopy={reply => void navigator.clipboard.writeText(reply).catch(error => setIssue(backendErrorMessage(error)))} />;
            }
            const plan = turn.plan;
            const applied = turn.applied ?? (plan?.nodes.some(node => !node.target && nodeKeys.has(directorNodeKey(turn, node.id))) === true);
            const runIds = plan ? directorRunIds(plan) : [];
            const placed = [...new Set([
              ...(applied ? plan?.nodes.map(node => directorNodeKey(turn, node.id)) ?? [] : []),
              ...runIds.filter(id => Object.hasOwn(turn.sources, id)).map(id => directorNodeKey(turn, id)),
            ])].filter(key => nodeKeys.has(key));
            const canRun = Boolean(plan && (!plan.nodes.length || applied) && runIds.every(id => nodeKeys.has(directorNodeKey(turn, id))));
            return <section key={turn.id} className="tv-director__turn">
              {index === 0 && computerUseWelcome ? (
                <div className="tv-director__computer-use-banner" role="note">
                  <Terminal size={15} aria-hidden="true" />
                  <span>已启用桌面操控协同模式：所有本机命令行与外部软件启动均会在执行前弹窗征求你的确认。</span>
                  <button type="button" aria-label="关闭提示" onClick={() => setComputerUseWelcome(false)}>
                    <X size={13} aria-hidden="true" />
                  </button>
                </div>
              ) : null}
              <div className="tv-director__bubble">{turn.input}
                {turn.scriptSettings ? <small>剧本设定 · {turn.scriptSettings.genre} · {turn.scriptSettings.episodes == null ? "自动" : `${turn.scriptSettings.episodes} 集`}</small> : null}
                {turn.roleName ? <small>导演角色 · {turn.roleName}{turn.roleRevision ? ` · v${turn.roleRevision}` : ""}</small> : null}
                {turn.skillName ? <small>Skill · {turn.skillName}</small> : null}
                {turn.desktopPlugins?.length ? <small>桌面插件 · {turn.desktopPlugins.join("、")}</small> : null}
                {turn.mediaModels?.length ? <small>媒体模型 · {turn.mediaModels.map(item => item.label).join("、")}</small> : null}
                {turn.attachments.length ? <small>{turn.attachments.join(" · ")}</small> : null}
              </div>
              <div className="tv-director__reply">
                <strong>TV Director</strong>
                <TvDirectorToolSteps turn={turn} active={inFlight.current === turn.id} mediaActive={runningTurn === turn.id} />
                {turn.desktopTools && turn.desktopTools.length > 0 ? (() => {
                  const cuaTool = [...turn.desktopTools]
                    .reverse()
                    .find((t) => /computer|browser|chrome|search_images|window/i.test(t.name));
                  return (
                    <>
                      {cuaTool ? (
                        <TvDirectorComputerUseStrip
                          label={cuaTool.label}
                          summary={cuaTool.summary}
                          running={cuaTool.status === "running" || cuaTool.status === "awaiting_approval"}
                          previewImageUrl={cuaTool.previewImages?.[0]?.previewUrl}
                          onOpenPermissions={() => setPermissionDialogOpen(true)}
                        />
                      ) : null}
                      <div className="tv-director__desktop-tools" aria-label="桌面 Agent 工具执行记录">
                        {turn.desktopTools.map((toolItem) => (
                          <div key={toolItem.id} className="tv-director__desktop-tool" data-state={toolItem.status}>
                            <div className="tv-director__desktop-tool-head">
                              <strong>{toolItem.label}</strong>
                              <span>
                                {toolItem.status === "running"
                                  ? "执行中"
                                  : toolItem.status === "complete"
                                    ? "已完成"
                                    : toolItem.status === "awaiting_approval"
                                      ? "待授权"
                                      : toolItem.status === "rejected"
                                        ? "已拒绝"
                                        : "失败"}
                              </span>
                            </div>
                            <small>{toolItem.summary}</small>
                            {toolItem.commandText ? <code className="tv-director__desktop-tool-cmd">{toolItem.commandText}</code> : null}
                            {toolItem.previewImages && toolItem.previewImages.length > 0 ? (
                              <div className="tv-director__desktop-tool-gallery">
                                {toolItem.previewImages.map((img) => (
                                  <figure key={img.localPath} className="tv-director__desktop-tool-thumb" title={`${img.title} (${img.width}×${img.height})`}>
                                    <img src={img.previewUrl} alt={img.title} loading="lazy" />
                                  </figure>
                                ))}
                              </div>
                            ) : null}
                            {toolItem.outputPaths && toolItem.outputPaths.length > 0 && onImportLocalPaths && toolItem.name !== "import_files_to_canvas" ? (
                              <div className="tv-director__desktop-tool-actions">
                                <button
                                  type="button"
                                  onClick={() => void onImportLocalPaths(toolItem.outputPaths!).catch(err => setIssue(backendErrorMessage(err)))}
                                >
                                  导入 {toolItem.outputPaths.length} 个产物到画布
                                </button>
                              </div>
                            ) : null}
                          </div>
                        ))}
                      </div>
                    </>
                  );
                })() : null}
                {pendingApproval && pendingApproval.turnId === turn.id ? (() => {
                  const cmdText = pendingApproval.request.commandDisplay || "";
                  const hasEscapeRisk = /(\.\.[\\/]|symlink|mklink|C:\\Windows|\/etc\/|rm\s+-rf)/i.test(cmdText);
                  const diffAdds = (cmdText.match(/^\+[^+]/gm) ?? []).length;
                  const diffDels = (cmdText.match(/^-[^-]/gm) ?? []).length;
                  return (
                    <div className="tv-director__approval-card" role="alertdialog" aria-label={pendingApproval.request.title}>
                      <div className="tv-director__approval-head">
                        <ShieldAlert size={16} aria-hidden="true" />
                        <strong>{pendingApproval.request.title}</strong>
                      </div>
                      {hasEscapeRisk ? (
                        <div className="tv-director__approval-warning" role="alert">
                          路径或命令涉及沙箱外 / 软链风险，请仔细核对后再授权
                        </div>
                      ) : null}
                      {diffAdds > 0 || diffDels > 0 ? (
                        <small>补丁变更：+{diffAdds} / -{diffDels} 行</small>
                      ) : null}
                      <p>{pendingApproval.request.reason}</p>
                      <code className="tv-director__desktop-tool-cmd">{cmdText}</code>
                      {pendingApproval.request.cwd ? <small>工作目录：{pendingApproval.request.cwd}</small> : null}
                      <div className="tv-director__approval-actions">
                        <button
                          type="button"
                          className="tv-director__confirm-media"
                          onClick={() => pendingApproval.resolve("once")}
                        >
                          仅本次允许
                        </button>
                        <button
                          type="button"
                          onClick={() => pendingApproval.resolve("session")}
                        >
                          本次会话允许
                        </button>
                        <button type="button" onClick={() => pendingApproval.resolve("deny")}>
                          拒绝
                        </button>
                      </div>
                    </div>
                  );
                })() : null}
                {turn.folderPromptReason && turn.status === "complete" ? (
                  <div className="tv-director__folder-card">
                    <div className="tv-director__folder-card-actions">
                      <button
                        type="button"
                        className="tv-director__confirm-media"
                        disabled={busy}
                        onClick={() => void pickFolderAndContinue(turn.input)}
                      >
                        <FolderOpen size={14} aria-hidden="true" />
                        选择本地文件夹并继续
                      </button>
                      <button
                        type="button"
                        disabled={busy}
                        ref={attachmentRef(false)}
                        onClick={() => void attachFiles(false)}
                      >
                        上传本地文件
                      </button>
                    </div>
                  </div>
                ) : null}
                {turn.status === "pending" && (inFlight.current !== turn.id || !turn.toolSteps?.length) ? <div className="tv-director__execution">
                  <div className="tv-director__execution-status" role="status">
                    <strong>{inFlight.current === turn.id ? "执行中" : "待核对"}</strong>
                    <span>生成导演方案</span>
                  </div>
                  {inFlight.current !== turn.id ?
                    <button type="button" disabled={checking} onClick={() => void recover(turn)}>查询已提交的回复</button> : null}
                </div> : null}
                {turn.status === "failed" ? <>
                  <ErrorAlert error={turn.error ?? "没有收到回复。"} detailsText={turn.errorDetails}
                    label={turn.intent === "script_original" ? "撰写原创剧本" : "生成导演方案"} />
                  <button type="button" disabled={checking} onClick={() => void recover(turn)}>查询任务记录</button>
                </> : null}
                {turn.status === "stopped" ? <p role="status">已停止接收剧本生成。</p> : null}
                {turn.status === "pending" && turn.id === screenplayRun.current?.id && screenplayPreview ? <p>{screenplayPreview}</p> : null}
                {turn.reasoning ? <TvDirectorReasoningBlock reasoning={turn.reasoning} /> : null}
                {plan ? <p>{plan.reply}</p> : null}
                {plan?.roleDraft ? <div className="tv-director__plan">
                  <strong>导演角色 · {plan.roleDraft.name}</strong>
                  <button type="button" onClick={() => {
                    const id = "role-" + turn.id;
                    const previous = customRoles.find(role => role.id === id);
                    setRoleDialog({ initial: previous ?? { ...plan.roleDraft!, id, avatar: 0 }, importMode: false });
                  }}>查看并保存角色</button>
                </div> : null}
                {plan?.skillDraft ? (() => {
                  const skillDraft = plan.skillDraft;
                  const isUpdate = Boolean(
                    archive.agentSkills.some(item => item.id === (skillDraft.targetId ?? editingSkillId ?? "")),
                  );
                  return <div className="tv-director__plan">
                    <strong>{isUpdate ? "已更新技能草稿" : "已创建技能草稿"} · {skillDraft.name}</strong>
                    <small>{skillDraft.description}</small>
                    <div className="tv-director__skill-draft-actions">
                      <button type="button" onClick={() => {
                        setSkillEditorMode({ kind: "draft", skill: buildSkillFromDraft(skillDraft, false) });
                      }}>编辑并保存</button>
                      <button type="button" onClick={() => {
                        setSkillEditorMode({ kind: "draft", skill: buildSkillFromDraft(skillDraft, true) });
                      }}>另存为新技能</button>
                      <button type="button" onClick={() => {
                        const candidate = buildSkillFromDraft(skillDraft, false);
                        const checked = v.safeParse(customAgentSkillSchema, candidate);
                        if (!checked.success) {
                          setSkillEditorMode({ kind: "draft", skill: candidate });
                          return;
                        }
                        void saveLocalSkillFromDirector(checked.output, true).catch(error => {
                          setIssue(backendErrorMessage(error));
                        });
                      }}>添加到对话使用</button>
                    </div>
                  </div>;
                })() : null}
                {!skillCreation && !roleCreation && turn.status === "complete" && !turn.skillCreation && !turn.roleCreation &&
                  plan && plan.nodes.length > 0 && turn.id === current.turns.at(-1)?.id ? (
                  <div className="tv-director__skill-summary-tip">
                    <span>要把这次流程总结成技能吗？</span>
                    <button type="button" onClick={() => startSkillAssistant("请把本次创作流程沉淀为一个可复用的技能草稿。")}>创建技能</button>
                  </div>
                ) : null}
                {plan && (plan.nodes.length || runIds.length) ? <div className="tv-director__plan">
                  <strong>{plan.nodes.length ? `画布方案 · ${plan.nodes.length} 个节点 · ${plan.links.length} 条连线` : `运行画布节点 · ${runIds.length} 个节点`}</strong>
                  {plan.nodes.length ? <small className="tv-director__plan-placement">{applied ? "已写入画布" : "等待写入画布"}</small> : null}
                  {runIds.filter(id => Object.hasOwn(turn.sources, id)).map(id =>
                    <div key={id} className="tv-director__plan-row">运行 · {turn.sourceNames?.[id] ?? "画布节点"}</div>)}
                  {plan.nodes.map(node => {
                    const key = directorNodeKey(turn, node.id);
                    const mediaModel = directorModelForDraft(turn, node);
                    return <div className="tv-director__plan-row" key={node.id}>
                      <details>
                        <summary>{node.target ? "更新" : "新建"} {DIRECTOR_NODE_LABELS[node.kind]} · {node.name}</summary>
                        {mediaModel ? <small>{mediaModel.label}</small> : null}
                        {node.kind === "video" && node.durationSeconds ? <small>时长 {node.durationSeconds} 秒</small> : null}
                        {placed.length && turn.appliedQuality?.[node.id] ? <small>{turn.appliedQuality[node.id]}</small> : null}
                        <p>{node.prompt}</p>
                      </details>
                      {placed.includes(key) && storyboard ? <div className="tv-director__plan-actions">
                        {node.kind === "screenplay" ? <button type="button" onClick={() => {
                          setIssue("");
                          try { storyboard.openScript(key); } catch (error) { setIssue(backendErrorMessage(error)); }
                        }}><LibTVMediaIcon name="icon-storyboard-gen" size={15} />制作分镜</button> : null}
                        {node.kind === "video_clip" ? <button type="button" disabled={openingFilm}
                          onClick={() => {
                            setIssue("");
                            setOpeningFilm(true);
                            void Promise.resolve().then(() => storyboard.openFilm(turn, node.id))
                              .catch(error => setIssue(backendErrorMessage(error))).finally(() => setOpeningFilm(false));
                          }}><LibTVMediaIcon name="icon-storyboard-gen" size={15} />{openingFilm ? "正在读取片段…" : "剪辑成片"}</button> : null}
                      </div> : null}
                    </div>;
                  })}
                  {placed.length ? <button type="button" onClick={() =>
                    onLocate(placed, panel.current?.getBoundingClientRect().left ?? window.innerWidth)}>定位画布节点</button> : null}
                  {turn.applyError ? <ErrorAlert error={turn.applyError} label="写入画布" /> : null}
                  {!applied && plan.nodes.length ?
                    <button type="button" onClick={() => {
                      setIssue("");
                      if (applyTurn(turn) && runIds.length) setFocusedConfirmation(turn.id);
                    }}>{plan.nodes.some(node => node.target) ? "应用节点更新" : "放到画布"}</button> : null}
                  <TvDirectorExecution turn={turn} runIds={runIds} describeRun={displayedRun} canRun={canRun} running={runningTurn === turn.id}
                    anotherRunning={runningTurn != null && runningTurn !== turn.id} progress={runProgress}
                    confirmationRef={focusedConfirmation === turn.id ? confirmation : undefined}
                    onRun={reviewed => void runPlan(turn, false, reviewed)} onPause={() => runControl.current?.abort()}
                    onDefer={deferred => { updateTurn(turn.id, previous => ({ ...previous, mediaDeferred: deferred })); }} />
                </div> : null}
              </div>
            </section>;
          })}
        </div>
      )}
      {issue ? <div className="tv-director__issue"><ErrorAlert error={issue} variant="inline" /></div> : null}
      {view === "chat" && clarificationQuestions.length > 0 ? (
        <TvDirectorQuestionPager
          questions={clarificationQuestions}
          onDismiss={() => setClarificationQuestions([])}
          onSubmit={(formattedAnswer) => {
            setClarificationQuestions([]);
            void submitMessage({ overrideInput: formattedAnswer });
          }}
        />
      ) : null}
      {view === "chat" && !picker ? (
        <TvDirectorContextMeter
          turnCount={current.turns.length}
          estimatedChars={current.turns.reduce(
            (sum, t) =>
              sum +
              t.input.length +
              (t.plan?.reply?.length ?? 0) +
              (t.reasoning?.length ?? 0) +
              (t.desktopTools?.reduce((s, d) => s + d.summary.length + (d.commandText?.length ?? 0), 0) ?? 0),
            0,
          )}
          compacting={compacting}
          onCompact={() => {
            setCompacting(true);
            const summary = current.turns
              .slice(0, -2)
              .map((t, i) => `${i + 1}. ${t.input.slice(0, 80)}`)
              .join("；");
            void compactAgentSession({
              sessionId: current.id,
              canvasId,
              summaryText: summary || current.title,
              keepRecent: 4,
            })
              .then((res) => {
                toast.success(`已完成上下文压缩（归档 ${res.compactedCount} 条，保留 ${res.remainingCount} 条）`);
              })
              .catch((err) => {
                toast.error(backendErrorMessage(err));
              })
              .finally(() => {
                setCompacting(false);
              });
          }}
        />
      ) : null}
      {view === "chat" && !picker ? (
        <TvDirectorQueuedCommands
          commands={queuedCommands}
          onCancel={(commandId) => {
            void operateQueuedCommand(current.id, { commandId, action: "cancel" }).then(() => {
              setQueuedCommands((prev) => prev.filter((item) => item.commandId !== commandId));
            });
          }}
          onPromoteSteer={(commandId) => {
            void operateQueuedCommand(current.id, { commandId, action: "steer" }).then(() => {
              setQueuedCommands((prev) => {
                const updated = prev.map((item) => (item.commandId === commandId ? { ...item, origin: "steer" as const } : item));
                return [...updated].sort((a, b) => (a.origin === "steer" ? 0 : 1) - (b.origin === "steer" ? 0 : 1));
              });
            });
          }}
          onEdit={(commandId, nextText) => {
            void operateQueuedCommand(current.id, { commandId, action: "edit", text: nextText }).then(() => {
              setQueuedCommands((prev) =>
                prev.map((item) => (item.commandId === commandId ? { ...item, text: nextText, displayContent: nextText } : item)),
              );
            });
          }}
        />
      ) : null}
      {view === "chat" && !picker && !directing && !screenplayComposer ? <div className="tv-director__storyboard-options">
        <div className="tv-director__storyboard-modes" role="group" aria-label="导演创作模式">
          {manuscriptGuideStep === 1 ? <button type="button" className="tv-director__script-settings-trigger"
            onClick={() => openDirectorTask("presets")}><LibTVMediaIcon name="icon-script-ai" />剧本设定器</button> : null}
          <button type="button" aria-pressed={scriptOriginal} onClick={() => {
            setSkillOpen(false);
            setIntent("script_original");
            setUseCanvas(false);
            composer.current?.focus();
          }}>
            {storyboard ? <img src="/storyboard/script.svg" alt="" /> : <LibTVMediaIcon name="icon-script-ai" />}剧本原创
          </button>
          <button type="button" aria-pressed={intent === "script_adaptation"} onClick={() => {
            setSkillOpen(false);
            setIntent("script_adaptation");
            setScriptDraft(null);
            composer.current?.focus();
          }}>
            {storyboard ? <img src="/storyboard/adaptation.svg" alt="" /> : <LibTVMediaIcon name="prompt-optimize" />}剧本改编
          </button>
          <button type="button" className="tv-director__directing-entry" onClick={() => openDirectorTask("directing")}>
            {storyboard ? <img src="/storyboard/storyboard.svg" alt="" /> : <LibTVMediaIcon name="icon-storyboard-gen" />}导演执导
          </button>
          {intent !== "omni" ? <DirectorIconButton label={"退出" + intentLabel} icon="close" onClick={() => {
            setIntent("omni"); setScriptDraft(null); setUseCanvas(false);
          }} /> : null}
        </div>
      </div> : null}
      {view === "chat" && !picker && screenplayComposer && !current.turns.length && !scriptDraft ?
        <button type="button" className="tv-director__script-settings-trigger tv-director__screenplay-preset"
          onClick={() => openDirectorTask("presets")}>
          <span className="tv-director__screenplay-art" aria-hidden="true"><img src="/storyboard/script-setting.webp" alt="" /></span>
          <span className="tv-director__screenplay-description">
            <span>用剧本设定器来快速应用预设</span><span>一键设定题材、受众和核心看点等</span>
          </span>
          <ArrowRight size={16} strokeWidth={1.5} aria-hidden="true" />
        </button> : null}
      {view === "chat" && !picker ? <form ref={composerForm} className="tv-director__composer"
        data-screenplay-composer={screenplayComposer || undefined} onSubmit={event => void submit(event)}>
        {screenplayComposer ? <div className="tv-director__screenplay-mode">
          <LibTVMediaIcon name="icon-script-ai" size={16} /><span>剧本原创</span>
          <DirectorIconButton label="退出剧本原创" icon={X} size={10} onClick={() => {
            setIntent("omni");
            setScriptDraft(null);
            composer.current?.focus();
          }} />
        </div> : null}
        {skillCreation ? <div className="tv-director__directing-mode">
          <span>技能助手</span>
          <DirectorIconButton label="退出技能助手" icon="close" onClick={() => {
            setSkillCreation(false);
            setEditingSkillId(null);
            composer.current?.focus();
          }} />
        </div> : null}
        {skillCreation && !draft.trim() ? <div className="tv-director__skill-intake" role="group" aria-label="技能助手快捷入口">
          {SKILL_ASSISTANT_INTAKES.map(entry => (
            <button
              key={entry.label}
              type="button"
              onClick={() => startSkillAssistant(entry.prompt, undefined, "useCanvas" in entry && entry.useCanvas)}
            >
              {entry.label}
            </button>
          ))}
        </div> : null}
        {selectedSkill && !directing ? <div className="tv-director__skill-chip">
          {selectedSkill.name}
          <DirectorIconButton label="移除 Skill" icon="close" onClick={() => setSelectedSkill(null)} />
        </div> : null}
        {desktopPlugins.length > 0 ? (
          <div className="tv-director__desktop-plugins-row">
            {desktopPlugins.map((plugin) => (
              <span key={plugin.selector + (plugin.displayLabel ?? plugin.label)} className="tv-director__desktop-plugin-chip">
                <span>{plugin.displayLabel ?? plugin.label}</span>
                <button
                  type="button"
                  aria-label={`移除插件 ${plugin.displayLabel ?? plugin.label}`}
                  onClick={() => setDesktopPlugins((prev) => prev.filter((item) => item !== plugin))}
                >
                  <X size={11} aria-hidden="true" />
                </button>
              </span>
            ))}
          </div>
        ) : null}
        {directing ? <div className="tv-director__directing-mode">
          <span>{storyboard ? <img src="/storyboard/storyboard.svg" alt="" /> : <LibTVMediaIcon name="icon-storyboard-gen" size={15} />}
            {roleCreation ? "创建导演角色" : "导演执导"}</span>
          <DirectorIconButton label="退出导演执导" icon="close" onClick={() => {
            setIntent("omni");
            setRoleCreation(false);
            setOptimizingShots(false);
            setUseCanvas(false);
            closeReferences();
            setRolePanel(false);
            if (draft === DIRECTOR_STORYBOARD_DRAFT) setDraft("");
          }} />
          {current.turns.length && !roleCreation ? <button type="button" className="tv-director__role-toggle"
            aria-expanded={rolePanel} onClick={() => setRolePanel(!rolePanel)}>{selectedRole.name}
            <LibTVMediaIcon name="icon-chevron-down-small" size={12} /></button> : null}
        </div> : null}
        {scriptDraft && !composing.message.some(part => typeof part !== "string" && part.kind === "script-settings") ? <div className="tv-director__preset-chip">
          <button type="button" data-tooltip="编辑剧本设定" onClick={() => setPresetOpen(true)}>
            <LibTVMediaIcon name="icon-script-ai" size={15} />{scriptDraft.settings.genre} · {scriptDraft.settings.episodes == null ? "自动" : `${scriptDraft.settings.episodes} 集`}
          </button>
          <DirectorIconButton label="移除剧本设定" icon="close" onClick={() => setScriptDraft(null)} />
        </div> : null}
        {composing.attachments.length || composing.chosenMedia.length ? <div className="tv-director__attachments">
          {composing.chosenMedia.map(item => <div key={directorMediaModelKey(item)} className="tv-director__attachment tv-director__model-chip">
            <LibTVMediaIcon name="style-cube" size={13} />
            <span data-tooltip={item.providerName + " · " + item.label}>{DIRECTOR_NODE_LABELS[item.kind]} · {item.label}</span>
            <button type="button" aria-label={"移除模型 " + item.label} onClick={() => toggleMediaModel(item)}>
              <LibTVMediaIcon name="close" size={12} />
            </button>
          </div>)}
          {composing.attachments.map(item => (
          <div key={item.id} className="tv-director__attachment">
            {item.nodeKey ? <button type="button" className="tv-director__attachment-name"
              data-tooltip={item.contextLabel ? `${item.contextLabel} · 定位到画布节点` : "定位到画布节点"} onClick={() => {
                if (!item.nodeKey || !nodeKeys.has(item.nodeKey)) return;
                onLocate([item.nodeKey], panel.current?.getBoundingClientRect().left ?? window.innerWidth);
              }}><span>{item.name}</span></button> : <span>{item.name}</span>}
            <button type="button" aria-label={"移除附件 " + item.name}
              onClick={() => setAttachments(previous => previous.filter(candidate => candidate.id !== item.id))}>
              <LibTVMediaIcon name="close" size={12} />
            </button>
          </div>
        ))}</div> : null}
        {referenceMenuOpen ? <div className="tv-director__project-picker tv-director__reference-picker"
          data-inline={!!storyboard && !!mention || undefined} aria-label="引用工作流、节点、模型或资源">
          {mention ? null : <div className="tv-director__picker-header">
            <input role="combobox" aria-label="搜索项目素材" aria-controls={referenceListId} aria-activedescendant={activeReferenceId}
              aria-expanded="true" aria-autocomplete="list" aria-describedby={referenceHintId}
              placeholder="搜索工作流、节点、模型或资源" value={referenceQuery} autoFocus
              onChange={event => updateReferenceQuery(event.target.value)} onKeyDown={event => {
                if (!event.nativeEvent.isComposing && event.nativeEvent.keyCode !== 229) navigateReferences(event);
              }} />
            <DirectorIconButton label="关闭项目素材选择" icon="close" onClick={closeReferences} />
          </div>}
          <DirectorPickerScopes label="引用筛选" value={referenceScope} mineHint="当前画布、本地素材和曾选过的媒体模型" onChange={scope => {
            if (scope === referenceScope) return;
            setReferenceScope(scope);
            resetReferenceResults();
          }} />
          <div className="tv-director__reference-types" role="group" aria-label="引用类型">
            {referenceCategories.map(group => <button key={group} type="button" aria-pressed={(referenceGroup ?? "all") === group}
              onMouseDown={event => event.preventDefault()} onClick={() => {
                if ((referenceGroup ?? "all") === group) return;
                setReferenceCategory(group);
                resetReferenceResults();
              }}>{group === "all" ? "全部类型" : group}</button>)}
          </div>
          <TvDirectorReferenceList id={referenceListId} sections={referenceSections} activeId={activeReference?.id}
            loading={libraryAssets.loading} error={archiveError ?? libraryAssets.error}
            empty={!referenceKeyword && referenceScope === "favorites" ? "暂无收藏的引用" : "没有匹配的引用"}
            keyboardFocus={referenceKeyboard} onMore={showMoreReferences}
            onHover={id => { setReferenceKeyboard(false); setReferenceFocus(id); }} onSelect={chooseReference} />
          <p className="tv-director__reference-keys" id={referenceHintId}>
            <span><kbd>↑ ↓</kbd> 选择</span><span><kbd>Enter</kbd> 插入</span><span><kbd>Esc</kbd> 关闭</span>
          </p>
        </div> : null}
        {mediaPicker ? <TvDirectorModelPicker textModels={screenplayComposer ? models.map(screenplayModelOption) : models}
          textModel={model} mediaModels={mediaModels} selected={chosenMedia}
          favorites={favoriteModels} mine={myModels} error={archiveError} onFavorite={key => toggleFavorite("favoriteDirectorModels", key)}
          textOnly={screenplayComposer || (!!storyboard && intent !== "omni")} compactScript={screenplayComposer}
          anchorRef={storyboard ? modelAnchor : undefined} fallback={modelFallback}
          onText={pickTextModel} onToggle={toggleMediaModel}
          onClose={() => { setMediaPicker(false); composer.current?.focus({ preventScroll: true }); }} /> : null}
        {slashQuery !== null ? (
          <TvDirectorSlashSkillMenu
            query={slashQuery}
            skills={slashSkills}
            activeIndex={Math.min(slashIndex, Math.max(0, slashSkills.length - 1))}
            onHover={setSlashIndex}
            onClose={() => setSlashDismissed(true)}
            onImportLocal={() => {
              setSlashDismissed(true);
              setSkillEditorMode({ kind: "import" });
            }}
            onSelect={(picked) => {
              setSelectedSkill(picked);
              updateDraft((previous) => ({ ...previous, message: [] }), current.id);
              composer.current?.focus();
            }}
          />
        ) : null}
        {mcpQuickOpen ? <TvDirectorMcpQuickEntry onClose={() => setMcpQuickOpen(false)} /> : null}
        <TvDirectorMessageInput key={current.id} editorRef={composer} value={composing.message}
          placeholder={storyboard || screenplayComposer ? storyboardPlaceholder : undefined}
          listId={mention ? referenceListId : undefined} optionId={mention ? activeReferenceId : undefined}
          hintId={mention ? referenceHintId : undefined}
          onOpenScriptSettings={() => setPresetOpen(true)}
          onChange={updateComposer} onCaret={caret => {
            if (mention && (caret?.start !== mention.start || caret.end !== mention.end)) closeReferences();
          }}
          onKeyDown={event => {
            if (slashQuery !== null && slashSkills.length > 0) {
              if (event.key === "ArrowDown") {
                event.preventDefault();
                setSlashIndex((idx) => (idx + 1) % slashSkills.length);
                return true;
              }
              if (event.key === "ArrowUp") {
                event.preventDefault();
                setSlashIndex((idx) => (idx - 1 + slashSkills.length) % slashSkills.length);
                return true;
              }
              if (event.key === "Enter") {
                event.preventDefault();
                const picked = slashSkills[Math.min(slashIndex, slashSkills.length - 1)];
                if (picked) {
                  setSelectedSkill(picked);
                  updateDraft((previous) => ({ ...previous, message: [] }), current.id);
                }
                return true;
              }
              if (event.key === "Escape") {
                event.preventDefault();
                setSlashDismissed(true);
                return true;
              }
            }
            if (navigateReferences(event)) return true;
            if (event.key !== "Enter" || event.shiftKey) return false;
            event.preventDefault();
            composerForm.current?.requestSubmit();
            return true;
          }} />
        {modelFallback && !mediaPicker ? <p id={modelFallbackId} className="tv-director__model-fallback" role="status">{modelFallback}</p> : null}
        <div className="tv-director__composer-tools">
          {storyboard || screenplayComposer ? <>
            <span className="tv-director__attachments-trigger">
              <DirectorIconButton label="添加附件" icon="agent-composer-add" size={16} pressed={headerMenu === "attachments"} onClick={() => {
                closeReferences();
                setSkillOpen(false);
                setMediaPicker(false);
                setHeaderMenu(headerMenu === "attachments" ? null : "attachments");
              }} />
            </span>
            {headerMenu === "attachments" ? <div className="tv-director__project-picker tv-director__attachments-menu" role="group" aria-label="添加附件">
              <button ref={attachmentRef(false)} type="button" onClick={() => { setHeaderMenu(null); void attachFiles(false); }}>
                <LibTVMediaIcon name="upload" size={16} />上传文件
              </button>
              <button type="button" onClick={() => { setHeaderMenu(null); setView("attachments"); }}>
                <LibTVMediaIcon name="library-q4-grid" size={16} />从素材库添加
              </button>
              <button type="button" onClick={() => { setHeaderMenu(null); openReferences(); }}>
                <LibTVMediaIcon name="icon-canvas-add" size={16} />引用项目素材
              </button>
            </div> : null}
            {modelControl}
            {compactComposer ? <DirectorIconButton label="Skill" icon="agent-composer-skill" size={16}
              pressed={skillOpen} buttonRef={skillAnchor} onClick={toggleSkills} /> : null}
            {!directing ? generationControl : null}
            {useCanvas ? <DirectorIconButton label="移除当前工作流引用" icon="hand-n" pressed onClick={() => setUseCanvas(false)} /> : null}
          </> : directing ? <>
            <DirectorIconButton label="添加附件" icon="plus-s" onClick={() => setView("attachments")} />
            <DirectorIconButton label="引用项目素材" icon="icon-canvas-add"
              pressed={projectPicker} onClick={chooseProjectReference} />
            {modelControl}
            {generationControl}
          </> : <>
          <DirectorIconButton label="添加素材" icon="plus-s" onClick={() => setView("attachments")} />
          {intent !== "omni" ? <div className="tv-director__script-mode">
            <button type="button" className="tv-director__mode" onClick={() => {
              if (scriptOriginal) setPresetOpen(true);
              else setUseCanvas(!useCanvas);
            }}>{intentLabel}</button>
            <button type="button" aria-label={"退出" + intentLabel} data-tooltip={"退出" + intentLabel} onClick={() => {
              setIntent("omni");
              setScriptDraft(null);
            }}><LibTVMediaIcon name="close" size={12} /></button>
          </div> : <DirectorIconButton label="感知画布" icon="hand-n" pressed={useCanvas} onClick={() => setUseCanvas(!useCanvas)} />}
          {modelControl}
          <DirectorIconButton label="Skill" icon="prompt-optimize" pressed={skillOpen} onClick={toggleSkills} />
          <DirectorIconButton label="本地 MCP 服务" icon={Plug} size={15} pressed={mcpQuickOpen} onClick={() => {
            setSkillOpen(false);
            setMediaPicker(false);
            setMcpQuickOpen((prev) => !prev);
          }} />
          <DirectorIconButton
            label={agentPermission.policy === "full_access" ? "桌面权限：完全授权" : "桌面权限：逐次确认"}
            icon={agentPermission.policy === "full_access" ? ShieldAlert : ShieldCheck}
            size={15}
            pressed={permissionDialogOpen}
            onClick={() => setPermissionDialogOpen(true)}
          />
          {generationControl}
          </>}
          {canStopScreenplay ? <button type="button" className="tv-director__send" aria-label="停止接收剧本生成"
            data-tooltip="停止接收剧本生成" disabled={stoppingScreenplay} onClick={() => void stopScreenplay()}>
            <LibTVMediaIcon name="icon-pause-filled-small" size={12} />
          </button> : <button type="submit" className="tv-director__send" aria-label={busy ? "加入待执行队列" : "发送给创作 Agent"}
            data-tooltip={busy ? "运行中：点击加入待执行队列" : screenplayComposer ? "发送" : "发送 · 使用所选模型的供应商额度"}
            disabled={(screenplayComposer && pendingScreenplay) || (!draft.trim() && !attachments.length && (screenplayComposer || !scriptDraft))}>
            <LibTVMediaIcon name="up-arrow" size={storyboard || screenplayComposer ? 12 : 18} />
          </button>}
        </div>
        {skillOpen && !directing && (!storyboard || compactComposer) ? <TvDirectorSkillPicker roles={roles}
          anchorRef={storyboard ? skillAnchor : undefined} onClose={closeSkills} onCreate={() => startSkillAssistant()}
          onImport={() => { closeSkills(); setSkillEditorMode({ kind: "import" }); }}
          onSelect={skill => {
            setSelectedSkill(skill);
            setSkillOpen(false);
            composer.current?.focus();
          }} /> : null}
      </form> : null}
      </div>
      {screenplayDocked ? <div className="tv-director__dock-resize" role="separator" aria-label="调整对话宽度"
        aria-orientation="vertical" aria-valuemin={constrainDockWidth(320)} aria-valuemax={constrainDockWidth(600)}
        aria-valuenow={constrainDockWidth(dockWidth)} tabIndex={0}
        onPointerDown={event => {
          if (!event.isPrimary || event.button !== 0) return;
          event.preventDefault();
          const width = constrainDockWidth(dockWidth);
          dockDrag.current = { id: event.pointerId, x: event.clientX, width, current: width };
          event.currentTarget.setPointerCapture(event.pointerId);
        }}
        onPointerMove={event => {
          const gesture = dockDrag.current;
          if (!gesture || gesture.id !== event.pointerId) return;
          gesture.current = constrainDockWidth(gesture.width + gesture.x - event.clientX);
          setDockWidth(gesture.current);
        }}
        onLostPointerCapture={event => {
          const gesture = dockDrag.current;
          if (gesture?.id !== event.pointerId) return;
          dockDrag.current = null;
          storeDockWidth(gesture.current);
        }}
        onKeyDown={event => {
          if (event.key !== "ArrowLeft" && event.key !== "ArrowRight") return;
          event.preventDefault();
          storeDockWidth(constrainDockWidth(dockWidth + (event.key === "ArrowLeft" ? 16 : -16)));
        }} /> : null}
      {dropActive && storyboard ? <div className="tv-director__drop-hint">拖到这里，作为对话素材</div> : null}
    </aside>
    {floating ? <div className="tv-director__resize-layer" style={floatingWindow.rect}>
      {directorResizeEdges.map(edge => <div key={edge} role="separator" aria-label="调整浮窗大小"
        className="tv-director__resize-handle" data-edge={edge} onPointerDown={event => floatingWindow.resize(event, edge)} />)}
    </div> : null}
    {roleDialog ? <TvDirectorRoleDialog initial={roleDialog.initial} importMode={roleDialog.importMode}
      onClose={() => setRoleDialog(null)} onSave={saveRole}
      onDelete={customRoles.some(role => role.id === roleDialog.initial?.id) ? deleteRole : undefined} /> : null}
    {skillEditorMode ? <HomeSkillEditorDialog
      mode={skillEditorMode}
      existingIds={installedSkillIds}
      onClose={() => setSkillEditorMode(null)}
      onEditInChat={skill => startSkillAssistant(undefined, skill)}
      onSave={async (saved, options) => {
        await saveLocalSkillFromDirector(saved, options?.useAfterSave !== false);
      }}
    /> : null}
    {permissionDialogOpen ? (
      <TvDirectorPermissionDialog
        permission={agentPermission}
        onClose={() => setPermissionDialogOpen(false)}
        onSave={async (next) => {
          const saved = await setAgentProjectPermission({ canvasId, ...next });
          setAgentPermission(saved);
          toast.success(next.policy === "full_access" ? "已切换为本项目完全授权模式" : "已切换为逐次确认模式");
        }}
      />
    ) : null}
    {presetOpen ? <TvDirectorScriptPresetDialog initial={scriptDraft?.value ?? null}
      onClose={() => { setPresetOpen(false); onManuscriptGuideAction?.("cancel-preset"); }} onConfirm={(value, settings, prefill) => {
        updateDraft(previous => {
          const label = `${settings.genre} · ${settings.episodes == null ? "自动" : `${settings.episodes} 集`}`;
          const scriptMessage: DirectorMessage = [{ kind: "script-settings", label },
            " " + (prefill ?? "基于我的设定，帮我写个剧本")];
          const boardIntro = prefill ?? (!draft.trim() ? `我想创作一部「${settings.genre}」题材的短剧剧本：` : undefined);
          return { ...previous, scriptDraft: { value, settings }, intent: "script_original", roleCreation: false,
            optimizingShots: false, useCanvas: false, screenplaySession: !storyboard,
            message: !storyboard ? scriptMessage : boardIntro ? [...previous.message.filter(part => typeof part !== "string"), boardIntro] : previous.message,
          };
        });
        setPresetOpen(false);
        onManuscriptGuideAction?.("confirm-preset");
        requestAnimationFrame(() => composer.current?.focus({ preventScroll: true }));
      }} /> : null}
    </>
  );
  const manuscriptEditor = manuscriptEditorKey ? document.getElementById("node-editor-" + manuscriptEditorKey) : null;
  return manuscriptEditor?.classList.contains("manuscript-editor") ? createPortal(content, manuscriptEditor) : content;
}
