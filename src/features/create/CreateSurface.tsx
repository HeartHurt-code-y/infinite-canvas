/*
 * 创作台：第二入口（`?view=create`）· 原站式整页外壳。
 *
 * 侧栏 + 顶栏 + 记录流 + 底部浮坞 + 资产库抽屉，五件套构成一页。
 *
 * 与画布工作台的关系：同一个前端产物，两个入口。
 *   - studio 画布工作台（默认）：节点、连线、素材库。
 *   - create 这一页：桌面端像原站创作页，资产库接本项目自己的素材库。
 *
 * 数据全部走本项目自有 API：模型来自已接入的供应商目录，参数来自模型自己声明
 * 的能力表，生成走 generationClient，资产库走本机 Base64 与云端素材库。
 * 不复用被逆向方的任何端点或签名。
 */
import { lazy, Suspense, useCallback, useEffect, useId, useLayoutEffect, useMemo, useRef, useState, useTransition, type SetStateAction } from "react";
import { ErrorAlert } from "../../components/ErrorAlert";
import {
  backendErrorMessage,
  pickLocalMediaFiles,
  type GenerationOperation,
  type MediaLibraryKind,
  type PromptOptimizationContextEntry,
} from "../../lib/backend";
import { frontendLog, invokeDesktopVoid, isDesktopRuntime } from "../../lib/ipc";
import { isSeedance25VideoModel, modelParameterCapabilities, type ModelParameterValue } from "../../lib/modelCapabilities";
import { isMusicAudioSchema } from "../../lib/providerAdapters";
import { toast } from "../../lib/toast";
import { DeferredDialogFallback, ProviderSettingsDialog } from "../workspace/deferredDialogs";
import {
  CREATE_COPY,
  createModeById,
  describeRecordParameters,
  mergeParameterValues,
  modeOperations,
  videoDurationValue,
  type CreateModeId,
} from "./createModel";
import {
  AGENT_PROMPT_MAX_LENGTH,
  AGENT_FEATURED_SKILLS,
  composeAgentPrompt,
  creationModeFromLocation,
  composerVariantFor,
  isPromptOverLimit,
  standardModeFor,
  type AgentCreationModeId,
  type AgentPromptContent,
  type AgentSkill,
  type AgentSubject,
  type CustomAgentSkill,
} from "./createAgentModel";
import {
  agentDraftSubjects,
  agentDraftWithContents,
  agentDraftWithSubjects,
  agentDraftWithText,
  agentPromptText,
  agentReferenceKey,
  agentSkillOffset,
  buildAgentReferenceSubmission,
  EMPTY_CREATE_PROMPT_DRAFT,
  numberAgentReferences,
  restoreCreatePromptDraft,
} from "./createAgentPromptDraft";
import { loadCreationPreferences, saveCreationPreferences } from "./createPreferences";
import {
  useCreateSession,
  referenceTargetOf,
  type CreateModelOption,
  type CreateRecord,
  type CreateReference,
  type CreateResultItem,
} from "./useCreateSession";
import { agentReferenceLimit, useCreateAgent } from "./useCreateAgent";
import { AGENT_PLAN_PREFIX, isAgentPlanningStep, runAgentTextStep, type CreateAgentRequest } from "./createAgentPlan";
import { agentModelKey, agentReferenceFromFile, importAgentClipboardReferences, validateAgentLocalReference } from "./createAgentMedia";
import { availableAgentPlanners } from "./createAgentPlanner";
import { confirmCreateAgentMedia, discardCreateAgentMedia, executeCreateAgent, useCreateAgentExecution } from "./createAgentExecution";
import { useCreateArchive } from "./createArchive";
import { DEFAULT_ZOOM, type AssetItem } from "../workspace/workspaceModel";
import { CreateAgentComposer } from "./CreateAgentComposer";
import { CreateAssetDrawer } from "./CreateAssetDrawer";
import { CreateCloudAssetCollection } from "./CreateCloudAssetCollection";
import { CreateComposer } from "./CreateComposer";
import { CreateSpecialComposer } from "./CreateSpecialComposer";
import {
  draftFromSpecialRecord, EMPTY_SPECIAL_DRAFT, isCreationSpeechStep, isSpecialMode, replaySpecialCreation,
  selectedSpecialModel, specialModeFromRecord, specialModels, startSpecialCreation,
  type SpecialDraft, type SpecialMode,
} from "./createSpecialModes";
import { CreateAssetsPage, type CreateAssetTab } from "./CreateCollections";
import { CreateLandingHeader, CreateLandingLinks } from "./CreateLanding";
import { CreateSkillMarket } from "./CreateSkillMarket";
import type { MarketSkillImport } from "./createSkillMarketData";
import { CreateSkillLibrary, parseAgentSkillDraft, type AgentSkillLibraryView } from "./CreateSkillLibrary";
import { canvasDocumentRepository, writeActiveCanvasId } from "../canvas/canvasDocumentRepository";
import { CreateSeedream55Landing } from "./CreateSeedream55Landing";
import {
  CreateSeedreamSubjectEditor, CreateSeedreamSubjectLibrary, newSeedreamSubject, readSeedreamSubjects,
  type SeedreamSubject,
} from "./CreateSeedreamSubjects";
import {
  isAtlasSeedream55, isCreateSeedream55, SEEDREAM_55_DEFAULTS, SEEDREAM_55_REFERENCE_LIMIT,
  seedream55Size, seedream55SizeError, seedream55SettingsFromHistory, type Seedream55Settings,
} from "./createSeedream55";
import { CreateRecordList } from "./CreateRecordList";
import { CreateSidebar, type CreatePage } from "./CreateSidebar";
import { CreateShortDrama } from "./CreateShortDrama";
import { JimengIcon } from "./JimengIcon";
import { CreateTopBar } from "./CreateTopBar";
import { CreateToolsPanel, ToolEditor, VideoResultEditor, type CreateToolResultSelection } from "./CreateToolsPanel";
import { CREATE_TOOLS, createToolForResult, isVideoResultTool, type CreateTool } from "./createTools";
import { sendCreateToolResultToCanvas } from "../../lib/createToolCanvasBridge";
import { watchReverseCanvases } from "./createReverseCanvas";
import { canReferenceCreateAsset, emptyRecordFilter, referenceFromAsset } from "./createPageModel";
import { useCreateAssetProviders, useCreateAssets } from "./useCreateAssets";
import {
  CreateConversationCanvas, createConversationCanvasId, DEFAULT_CREATE_CONVERSATION_ID,
  emptyCreateConversations, readCreateConversations, saveCreateConversations,
  type CreateConversation, type CreateConversations,
} from "./createConversations";
import "./CreateSurface.css";
import "./CreateAgentSurface.css";
import "./CreateSeedream55.css";

const CreateMarketingStudio = lazy(() => import("./CreateMarketingStudio"));
const CreateMotionStudio = lazy(() => import("./CreateMotionStudio"));
const CreateHistoryDialog = lazy(() => import("../history/HistoryDialog").then(module => ({ default: module.HistoryDialog })));

/**
 * 创作类型 → 生成操作。
 *
 * 带参考素材时优先走图生图 / 参考生视频：有参考图却按文生图提交，
 * 模型不会把它当条件，等于白传。
 */
function resolveOperation(
  model: CreateModelOption | null,
  mode: CreateModeId,
  hasImageReference: boolean,
): GenerationOperation {
  if (!model) return createModeById(mode).operation;
  const descriptor = createModeById(mode);
  if (mode === "image" && hasImageReference && model.operations.includes("image_to_image")) {
    return "image_to_image";
  }
  return modeOperations(mode).find(operation => model.operations.includes(operation)) ?? descriptor.operation;
}

export function CreateSurface() {
  const [conversations, setConversations] = useState(emptyCreateConversations);
  const [ready, setReady] = useState(false);
  const [saving, setSaving] = useState(false);
  const [conversationError, setConversationError] = useState<{ label: string; error: unknown } | null>(null);
  const current = useRef(emptyCreateConversations);
  const pending = useRef(false);
  const loaded = useRef(false);
  const [sidebarCollapsed, setSidebarCollapsed] = useState(false);

  useEffect(() => {
    let active = true;
    void readCreateConversations().then(value => {
      if (!active) return;
      current.current = value;
      loaded.current = true;
      setConversations(value);
    }).catch(error => {
      frontendLog("warn", `[create] 读取创作对话失败：${backendErrorMessage(error)}`);
      if (active) setConversationError({ label: "无法读取创作对话", error });
    }).finally(() => {
      if (active) setReady(true);
    });
    return () => { active = false; };
  }, []);

  const updateConversations = useCallback(async (
    change: (previous: CreateConversations) => CreateConversations,
    openConversation = false,
  ): Promise<boolean> => {
    if (!loaded.current || pending.current) return false;
    const next = change(current.current);
    if (next === current.current) return true;

    pending.current = true;
    setSaving(true);
    try {
      await saveCreateConversations(next);
      current.current = next;
      if (openConversation) {
        const location = new URL(window.location.href);
        for (const key of ["shortDramaProject", "entry"]) location.searchParams.delete(key);
        location.searchParams.set("studio", "conversation");
        window.history.replaceState(window.history.state, "", location);
      }
      setConversations(next);
      setConversationError(null);
      return true;
    } catch (error) {
      frontendLog("warn", `[create] 保存创作对话失败：${backendErrorMessage(error)}`);
      setConversationError({ label: "无法保存创作对话", error });
      return false;
    } finally {
      pending.current = false;
      setSaving(false);
    }
  }, []);

  const onNameFromRecord = useCallback((id: string, prompt: string) => {
    const title = Array.from(prompt.trim().replace(/\s+/gu, " ")).slice(0, 28).join("");
    if (!title) return;
    void updateConversations(previous => {
      if (!previous.items.some(item => item.id === id && item.title === null)) return previous;
      return { ...previous, items: previous.items.map(item => item.id === id ? { ...item, title } : item) };
    });
  }, [updateConversations]);

  const newConversation = useCallback(async () => {
    const item: CreateConversation = { id: crypto.randomUUID(), title: null, pinned: false, deletedAt: null };
    return await updateConversations(previous => ({ active: item.id, items: [item, ...previous.items] }), true)
      ? createConversationCanvasId(item.id) : null;
  }, [updateConversations]);

  if (!ready) return <div className="create-surface" aria-busy="true" />;
  const canvasId = createConversationCanvasId(conversations.active);
  return <CreateConversationCanvas.Provider value={canvasId}>
    <CreateConversationSurface
      key={canvasId}
      canvasId={canvasId}
      conversations={conversations}
      changesDisabled={!loaded.current || saving}
      conversationError={conversationError}
      onNewConversation={newConversation}
      onSelectConversation={id => {
        if (id !== current.current.active) void updateConversations(previous => ({ ...previous, active: id }), true);
      }}
      onUpdateConversation={(id, change) => updateConversations(previous => ({
        ...previous, items: previous.items.map(item => item.id === id ? { ...item, ...change } : item),
      }))}
      onDeleteConversation={id => updateConversations(previous => ({
        items: previous.items.map(item => item.id === id ? { ...item, deletedAt: Date.now() } : item),
        active: previous.active === id ? DEFAULT_CREATE_CONVERSATION_ID : previous.active,
      }), current.current.active === id)}
      onRestoreConversation={id => updateConversations(previous => ({
        ...previous, items: previous.items.map(item => item.id === id ? { ...item, deletedAt: null } : item),
      }))}
      onNameFromRecord={onNameFromRecord}
      sidebarCollapsed={sidebarCollapsed}
      onToggleSidebar={() => setSidebarCollapsed(value => !value)}
    />
  </CreateConversationCanvas.Provider>;
}

function CreateConversationSurface({
  canvasId, conversations, changesDisabled, conversationError, onNewConversation, onSelectConversation,
  onUpdateConversation, onDeleteConversation, onRestoreConversation, onNameFromRecord, sidebarCollapsed, onToggleSidebar,
}: {
  readonly canvasId: string;
  readonly conversations: CreateConversations;
  readonly changesDisabled: boolean;
  readonly conversationError: { readonly label: string; readonly error: unknown } | null;
  readonly onNewConversation: () => Promise<string | null>;
  readonly onSelectConversation: (id: string) => void;
  readonly onUpdateConversation: (id: string, change: Partial<Pick<CreateConversation, "title" | "pinned">>) => Promise<boolean>;
  readonly onDeleteConversation: (id: string) => Promise<boolean>;
  readonly onRestoreConversation: (id: string) => Promise<boolean>;
  readonly onNameFromRecord: (id: string, prompt: string) => void;
  readonly sidebarCollapsed: boolean;
  readonly onToggleSidebar: () => void;
}) {
  const session = useCreateSession(canvasId);
  useEffect(watchReverseCanvases, []);
  const unnamed = conversations.items.some(item => item.id === conversations.active && item.title === null);
  const firstPrompt = session.records.at(-1)?.prompt;
  const nameAttempt = useRef(false);
  useEffect(() => {
    if (!unnamed || !firstPrompt || changesDisabled || nameAttempt.current) return;
    nameAttempt.current = true;
    onNameFromRecord(conversations.active, firstPrompt);
  }, [changesDisabled, conversations.active, firstPrompt, onNameFromRecord, unnamed]);

  /*
   * 两套创作类型，互不干扰。
   *
   * - `standardMode` 是标准浮坞的模式（图片/视频/文本/音频），与服务端偏好
   *   一起持久化——这是本项目原有的行为，不动。
   * - `creationMode` 是 Agent 浮坞里那份 7 项清单的当前项（含 Agent 模式本身）。
   *
   * 原站这两份清单在两个浮坞里是分开的：Agent 浮坞的下拉有 7 项，
   * 标准浮坞的下拉只有 4 项 + 一个「Agent 模式」入口。所以本项目也是
   * 两份状态，不强行合成一份。
   */
  const [standardMode, setStandardMode] = useState<CreateModeId>(() =>
    new URLSearchParams(window.location.search).has("type") ? standardModeFor(creationModeFromLocation(window.location)) : "video",
  );
  const [creationMode, setCreationMode] = useState<AgentCreationModeId>(() =>
    creationModeFromLocation(typeof window === "undefined" ? null : window.location),
  );
  /** 当前渲染的是 Agent 浮坞还是标准浮坞。 */
  const variant = composerVariantFor(creationMode);

  const [preferredModelId, setPreferredModelId] = useState<string | null>(null);
  const [chosen, setChosen] = useState<Record<string, ModelParameterValue>>({});
  const [promptDraft, setPromptDraft] = useState(EMPTY_CREATE_PROMPT_DRAFT);
  const [skillFocusRequest, requestSkillFocus] = useState(0);
  const focusedSkillRequest = useRef(0);
  const createViewport = useRef<HTMLElement>(null);
  const { contents: promptContents, references } = promptDraft;
  const referenceOptions = useMemo(() => numberAgentReferences(references), [references]);
  const prompt = useMemo(() => agentPromptText(promptContents, referenceOptions, "omit"), [promptContents, referenceOptions]);
  const setPrompt = useCallback((update: SetStateAction<string>) => {
    setPromptDraft(previous => {
      const next = typeof update === "function"
        ? update(agentPromptText(previous.contents, numberAgentReferences(previous.references), "omit")) : update;
      return agentDraftWithText(previous, next);
    });
  }, []);
  const setReferences = useCallback((update: SetStateAction<readonly CreateReference[]>) => {
    setPromptDraft(previous => {
      const next = typeof update === "function" ? update(previous.references) : update;
      return agentDraftWithContents({ ...previous, references: next }, previous.contents);
    });
  }, []);
  const [specialDrafts, setSpecialDrafts] = useState<Partial<Record<SpecialMode, SpecialDraft>>>({});
  const [specialProgress, setSpecialProgress] = useState("");
  const latestReferences = useRef(references);
  useEffect(() => { latestReferences.current = references; }, [references]);
  const [seedreamEntry, setSeedreamEntry] = useState(() =>
    new URLSearchParams(window.location.search).get("entry") === "seedream55");
  const [seedreamWelcome, setSeedreamWelcome] = useState(true);
  const [seedreamSettings, setSeedreamSettings] = useState<Seedream55Settings>(SEEDREAM_55_DEFAULTS);
  const [seedreamSubjects, setSeedreamSubjects] = useState<SeedreamSubject[]>([]);
  const agent = useCreateAgent(seedreamSubjects);
  const skillContent = promptContents.find(part => part.type === "skill");
  const agentSkill = agent.skills.find(skill => skill.id === skillContent?.id && skill.enabled)
    ?? AGENT_FEATURED_SKILLS.find(skill => skill.id === skillContent?.id) ?? null;
  const subjectInputs = useMemo(() => new Map([
    ...agent.subjects.map(subject => [subject.referenceId, subject.references] as const),
    ...promptDraft.subjectSnapshots,
  ]), [agent.subjects, promptDraft.subjectSnapshots]);
  const selectedSubjects = useMemo(() => agentDraftSubjects(promptContents).flatMap((part): AgentSubject[] => {
    const subject = agent.subjects.find(item => item.referenceId === part.id);
    if (subject) return [subject];
    const media = subjectInputs.get(part.id)?.[0];
    return media ? [{ subjectId: part.id, dataId: "snapshot", referenceId: part.id, name: part.name, type: media.mediaType }] : [];
  }), [agent.subjects, promptContents, subjectInputs]);
  const onSubjectsChange = useCallback((selected: readonly AgentSubject[]) => {
    setPromptDraft(previous => agentDraftWithSubjects(previous, selected));
  }, []);
  const agentSubmission = useMemo(
    () => buildAgentReferenceSubmission(promptContents, referenceOptions, subjectInputs),
    [promptContents, referenceOptions, subjectInputs],
  );
  const agentRun = useCreateAgentExecution(canvasId);
  const observedAgentRun = useRef(false);
  useEffect(() => {
    const refresh = agentRun !== null || observedAgentRun.current;
    observedAgentRun.current = agentRun !== null;
    if (refresh) void session.refresh();
  }, [agentRun, session.refresh]);
  const agentLaunching = useRef(false);
  const [launchingAgent, setLaunchingAgent] = useState(false);
  const [agentPlannerSaving, startAgentPlannerSave] = useTransition();
  const { archive: createArchive } = useCreateArchive();
  const [subjectDraft, setSubjectDraft] = useState<SeedreamSubject | null>(null);
  const [subjectLibraryOpen, setSubjectLibraryOpen] = useState(false);
  useEffect(() => {
    if (!isDesktopRuntime()) return;
    let active = true;
    void readSeedreamSubjects().then(subjects => {
      if (active) setSeedreamSubjects(subjects);
    }).catch(error => {
      if (active) toast.error("无法读取主体库", { description: backendErrorMessage(error) });
    });
    return () => { active = false; };
  }, []);

  const [page, setPage] = useState<CreatePage>(() => {
    const params = new URLSearchParams(window.location.search);
    const studio = params.get("studio");
    if (studio === "explore") return "skills";
    return studio === "short-drama" ? "shortDrama"
      : studio === "marketing" || studio === "motion" || studio === "assets" || studio === "boards" || studio === "tools" || studio === "home" || studio === "skills"
        ? studio : studio || params.has("type") || params.has("entry") || conversations.active !== DEFAULT_CREATE_CONVERSATION_ID ? "create" : "home";
  });
  const skillsLanding = page === "skills";
  const isLanding = page === "home" || skillsLanding;
  const showsAgent = variant === "agentic" || skillsLanding;
  useEffect(() => {
    const location = new URL(window.location.href);
    const before = location.search;
    if (page === "shortDrama") location.searchParams.set("studio", "short-drama");
    else {
      location.searchParams.set("studio", page === "create" ? "conversation" : page);
      location.searchParams.delete("shortDramaProject");
    }
    if (location.search !== before) window.history.replaceState(window.history.state, "", location);
  }, [page]);
  useEffect(() => {
    if (!showsAgent || !isLanding || skillFocusRequest === focusedSkillRequest.current) return;
    const frame = requestAnimationFrame(() => {
      const viewport = createViewport.current;
      const editor = viewport?.querySelector<HTMLElement>(".create-agent-prompt-editor");
      if (!editor) return;
      editor.focus({ preventScroll: true });
      const reduceMotion = window.matchMedia("(prefers-reduced-motion: reduce)").matches;
      viewport?.scrollTo({ top: 0, behavior: reduceMotion ? "instant" : "smooth" });
      focusedSkillRequest.current = skillFocusRequest;
    });
    return () => cancelAnimationFrame(frame);
  }, [page, showsAgent, isLanding, skillFocusRequest]);
  const [assetTab, setAssetTab] = useState<CreateAssetTab>("cloud");
  const [taskHistory, setTaskHistory] = useState<{ taskId?: string } | null>(null);
  const [motionEntry, setMotionEntry] = useState<{ id: string | null } | null>(null);
  const storyboardToolTrigger = useRef<HTMLElement | null>(null);
  const [toolLaunch, setToolLaunch] = useState<{ readonly tool: CreateTool; readonly source?: CreateReference } | null>(null);
  const [resultTool, setResultTool] = useState<{
    readonly tool: CreateTool;
    readonly source: CreateReference;
    readonly selection: CreateToolResultSelection;
    readonly trigger: HTMLElement | null;
  } | null>(null);
  const resultToolReturnFocus = useRef<HTMLElement | null>(null);
  useLayoutEffect(() => {
    if (resultTool) return;
    const trigger = resultToolReturnFocus.current;
    resultToolReturnFocus.current = null;
    if (!trigger?.isConnected) return;
    trigger.scrollIntoView({ block: "nearest", inline: "nearest" });
    trigger.focus({ preventScroll: true });
  }, [resultTool]);
  const toolPicker = useRef<{ readonly kinds: readonly MediaLibraryKind[]; readonly limit: number; readonly confirmLabel?: string;
    readonly onPick: (items: readonly CreateReference[]) => void } | null>(null);
  const shortDramaAssetTarget = useRef<((item: CreateReference) => void) | null>(null);
  const [assetsOpen, setAssetsOpen] = useState(false);
  const [assetRevision, setAssetRevision] = useState(0);
  const refreshAssetLists = useCallback(() => setAssetRevision(revision => revision + 1), []);
  const assetProviders = useCreateAssetProviders();
  const { cloudProvider, cloudProviders } = assetProviders;
  const assets = useCreateAssets({ enabled: assetsOpen, cloudProviderId: cloudProvider?.id ?? null, revision: assetRevision });
  /** 抽屉当前是「浏览素材库」还是「挑参考素材」。 */
  const [picking, setPicking] = useState(false);
  /** 保留选中的素材身份，翻页或筛选后仍可一次添加。 */
  const [pickedAssets, setPickedAssets] = useState<readonly AssetItem[]>([]);
  function selectCloudAssetProvider(id: string) {
    if (cloudProvider?.id === id) return;
    setPickedAssets([]);
    assets.setGroupId(null);
    assetProviders.setCloudProvider(id);
  }
  const [search, setSearch] = useState("");
  const [filter, setFilter] = useState(emptyRecordFilter);
  const [settingsOpen, setSettingsOpen] = useState(false);
  const [skillLibrary, setSkillLibrary] = useState<AgentSkillLibraryView | null>(null);
  const [skillDraft, setSkillDraft] = useState<CustomAgentSkill>();
  const [marketSkillImport, setMarketSkillImport] = useState<MarketSkillImport>();
  const [creatingSkill, setCreatingSkill] = useState(false);
  const [skillRun, setSkillRun] = useState<AbortController | null>(null);
  const newCanvas = useRef(false);
  /**
   * 提交失败的报错 id：交给提交键做 `aria-describedby`（WCAG 3.3.1），
   * 键盘用户走到提交键就知道刚才为什么失败。
   */
  const submitErrorId = useId();

  /*
   * 主页面配置：进来先读上次用的创作类型与模型。
   *
   * 读到的模型可能已经不在目录里（供应商解绑、模型停用），那时退回列表首个，
   * 不报错——配置只是「上次用的」，不是「必须存在」。
   */
  const savedPreferenceRef = useRef<{
    readonly mode: CreateModeId | null;
    readonly modelDefinitionId: string | null;
  } | null>(null);
  useEffect(() => {
    let cancelled = false;
    void loadCreationPreferences().then((prefs) => {
      if (cancelled) return;
      savedPreferenceRef.current = prefs;
      // 读回来的只是「上次用的生成模式」；Agent 模式是浮坞形态，不在这里覆盖。
      if (prefs.mode && !new URLSearchParams(window.location.search).has("type")) setStandardMode(prefs.mode);
      if (prefs.modelDefinitionId) setPreferredModelId(prefs.modelDefinitionId);
    });
    return () => {
      cancelled = true;
    };
  }, []);

  /**
   * 创作类型或模型变化时把选择写回服务端偏好。
   *
   * 只在与「刚读到的／上次写过的」不同时才写：否则打开页面就会用默认值
   * 覆盖用户上一次的选择。
   */
  useEffect(() => {
    const previous = savedPreferenceRef.current;
    if (previous === null) return;
    if (previous.mode === standardMode && previous.modelDefinitionId === preferredModelId) return;
    savedPreferenceRef.current = { mode: standardMode, modelDefinitionId: preferredModelId };
    void saveCreationPreferences({ mode: standardMode, modelDefinitionId: preferredModelId });
  }, [standardMode, preferredModelId]);

  /**
   * 切换浮坞形态。
   *
   * URL 上的 `?type=` **只承载 agentic**：原站用 `?type=agentic` 切 Agent 浮坞，
   * 其余四种生成类型走的是服务端偏好那条线。把七项都写进 URL 会和
   * 服务端偏好打架（刷新后到底听谁的），所以这里只在进出 Agent 模式时
   * 写/删这个参数。
   */
  const onVariantChange = useCallback((next: AgentCreationModeId) => {
    setCreationMode(next);
    if (typeof window === "undefined") return;
    const url = new URL(window.location.href);
    url.searchParams.set("type", next);
    window.history.replaceState(null, "", url);
  }, []);

  /**
   * Agent 浮坞的「创作类型」下拉。
   *
   * 选「Agent 模式」留在 Agent 浮坞；选其它类型就切回标准浮坞，并把标准
   * 浮坞的模式一并带过去（音乐/数字人/动作模仿落到最接近的后端能力）。
   */
  const onAgentModeChange = (next: AgentCreationModeId) => {
    setSeedreamEntry(false);
    if (next !== "agentic") setStandardMode(standardModeFor(next));
    onVariantChange(next);
  };

  const models = useMemo(() => {
    const operations = modeOperations(standardMode);
    return session.models.filter((model) =>
      model.operations.some((operation) => operations.includes(operation)) &&
      (standardMode !== "speech" || !isMusicAudioSchema(model.operationSchema)),
    );
  }, [standardMode, session.models]);

  const seedreamActive = page === "create" && seedreamEntry && variant !== "agentic";
  const composerMode = seedreamActive ? "image" : standardMode;
  const specialMode = variant === "agentic" || seedreamActive ? null : isSpecialMode(creationMode) ? creationMode
    : composerMode === "music" ? "music" : composerMode === "speech" ? "audio" : null;
  const specialDraft = specialMode ? specialDrafts[specialMode] ?? EMPTY_SPECIAL_DRAFT : EMPTY_SPECIAL_DRAFT;
  const specialChoices = specialMode ? specialModels(specialMode, session.models, session.atlasProviderId, specialDraft.audioMode) : [];
  const specialModel = specialMode ? selectedSpecialModel(specialMode, specialDraft, specialChoices) : null;
  const speechChoices = specialMode === "digitalHuman" ? specialModels("audio", session.models, session.atlasProviderId, "reading") : [];
  const speechModel = speechChoices.find(item => item.value === specialDraft.speechModel) ?? speechChoices[0];
  const specialHint = specialModel && !specialModel.providerId ? "请在供应商设置中启用当前用途的模型。"
    : specialMode === "digitalHuman" && !specialDraft.drive && !speechModel?.providerId ? "请配置配音模型，或上传驱动音频。" : null;
  const composerModels = useMemo(() => seedreamActive
    ? session.models.filter(item => isCreateSeedream55(item.remoteModelId)
      && item.operations.some(op => modeOperations("image").includes(op)))
    : models, [models, seedreamActive, session.models]);
  const subjectReferences = agentSubmission.references;
  const hasImageReference = subjectReferences.some(reference => reference.mediaType === "image");
  const model = useMemo(() => {
    const inputOperation = composerMode === "image" ? hasImageReference ? "image_to_image" : "text_to_image" : null;
    const selected = composerModels.find(item => item.modelDefinitionId === preferredModelId)
      ?? composerModels.find(item => seedreamActive && isAtlasSeedream55(item.remoteModelId)
        && inputOperation && item.operations.includes(inputOperation))
      ?? composerModels.find(item => inputOperation && item.operations.includes(inputOperation))
      ?? composerModels[0] ?? null;
    if (!selected || !inputOperation || !isAtlasSeedream55(selected.remoteModelId)
      || selected.operations.includes(inputOperation)) return selected;
    return composerModels.find(item => item.providerConnectionId === selected.providerConnectionId
      && isAtlasSeedream55(item.remoteModelId) && item.operations.includes(inputOperation)) ?? selected;
  }, [composerMode, composerModels, hasImageReference, preferredModelId, seedreamActive]);
  const usingSeedream = composerMode === "image" && (seedreamActive || isCreateSeedream55(model?.remoteModelId));
  const atlasSeedream = isAtlasSeedream55(model?.remoteModelId);
  const seedreamControls = useMemo(() => ({
    settings: seedreamSettings, onChange: setSeedreamSettings, atlas: atlasSeedream,
  }), [atlasSeedream, seedreamSettings]);

  const operation = useMemo(
    () => resolveOperation(model, composerMode, hasImageReference),
    [composerMode, model, hasImageReference],
  );

  const capabilities = useMemo(
    () =>
      model
        ? modelParameterCapabilities(model.operationSchema, operation, model.remoteModelId)
        : [],
    [model, operation],
  );

  const values = useMemo(() => mergeParameterValues(capabilities, chosen), [capabilities, chosen]);
  const seedreamIssue = usingSeedream ? seedream55SizeError(seedreamSettings, atlasSeedream)
    ?? (subjectReferences.length > SEEDREAM_55_REFERENCE_LIMIT ? "最多支持 10 张参考图。"
      : subjectReferences.some(ref => ref.mediaType !== "image") ? "Seedream 5.5 只接受图片作为参考。" : null)
    : null;
  const imageInputIssue = model && composerMode === "image"
    ? hasImageReference && operation === "text_to_image" ? "当前模型未启用图生图。可更换模型或移除参考图。"
      : !hasImageReference && operation === "image_to_image" ? "请先添加参考图，或选择文生图模型。" : null
    : null;

  /* ── Agent 模式 ───────────────────────────────────────────────────── */

  const agentTextModels = useMemo(() => availableAgentPlanners(session.models), [session.models]);
  const plannerKey = agent.preferences.plannerKey;
  const agentPlanner = plannerKey === null ? agentTextModels[0]
    : agentTextModels.find(model => agentModelKey(model) === plannerKey);
  const visibleAgentRun = isLanding ? null : agentRun;
  const mediaApproval = visibleAgentRun?.approval;
  const cancelableAgentTask = session.records.find(record => record.taskId === visibleAgentRun?.taskId && record.canCancelUpstream);
  const agentPlanning = launchingAgent || skillRun !== null || visibleAgentRun != null && visibleAgentRun.stage !== "failed";

  function referenceLimit(items: readonly CreateReference[]) {
    const counts = { image: 0, video: 0, audio: 0, total: items.length };
    for (const reference of items) counts[reference.mediaType] += 1;
    return agentReferenceLimit(counts);
  }

  const referenceLimitHint = referenceLimit(subjectReferences);

  function attachAgentReferences(additions: readonly CreateReference[]) {
    if (!additions.length) return [];
    const incoming = new Map(additions.map(item => [agentReferenceKey(item), item]));
    const byId = new Map(latestReferences.current.map(item => [agentReferenceKey(item), item]));
    for (const [id, item] of incoming) byId.set(id, item);
    const merged = [...byId.values()];
    const limit = referenceLimit(merged);
    if (limit) { toast.error(limit); return []; }
    latestReferences.current = merged;
    setReferences(merged);
    const options = new Map(numberAgentReferences(merged).map(option => [option.resourceId, option]));
    return Array.from(incoming.keys(), id => options.get(id)!);
  }

  async function addAgentFiles(paths: readonly string[]) {
    if (paths.length === 0) return [];
    const additions = paths.map(agentReferenceFromFile).filter(reference => reference !== null);
    if (!additions.length) { toast.error("请选择图片、视频或音频。"); return []; }
    try { await Promise.all(additions.map(validateAgentLocalReference)); }
    catch (error) { toast.error("无法添加参考素材", { description: backendErrorMessage(error) }); return []; }
    return attachAgentReferences(additions);
  }

  async function pasteAgentFiles(files: readonly File[]) {
    try {
      const { attachments, failed, oversized, skipped } = await importAgentClipboardReferences(files);
      if (oversized.length) toast.error(`素材超过大小上限：${oversized.join("、")}。`);
      if (failed.length) toast.error(`无法添加参考素材：${failed.join("、")}。请检查文件格式和时长。`);
      if (skipped.length) toast.error(`不支持的参考素材：${skipped.join("、")}。`);
      return attachAgentReferences(attachments.flatMap(({ target, name }) =>
        target.kind === "local_base64_asset" && target.mediaType !== "text"
          ? [{ kind: target.kind, assetId: target.assetId, name, mediaType: target.mediaType }]
          : []));
    } catch (error) {
      toast.error("无法添加参考素材", { description: backendErrorMessage(error) });
      return [];
    }
  }

  async function uploadAgentFiles() {
    try {
      const paths = await pickLocalMediaFiles(["image", "video", "audio"], { title: "上传参考素材" });
      await addAgentFiles(paths);
    } catch (error) { toast.error(backendErrorMessage(error)); }
  }

  function moveAgentReference(fromId: string, toId: string) {
    if (fromId === toId) return;
    setReferences(previous => {
      const from = previous.findIndex(reference => agentReferenceKey(reference) === fromId);
      const to = previous.findIndex(reference => agentReferenceKey(reference) === toId);
      const item = previous[from];
      if (!item || to < 0) return previous;
      const next = [...previous];
      next.splice(from, 1);
      next.splice(to, 0, item);
      return next;
    });
  }

  function replaceAgentReference(id: string, replacement: CreateReference) {
    const current = latestReferences.current;
    const index = current.findIndex(reference => agentReferenceKey(reference) === id);
    const replacementId = agentReferenceKey(replacement);
    if (index < 0 || replacementId === id) return;
    if (current.some(reference => agentReferenceKey(reference) === replacementId)) {
      toast.error("这个素材已经在参考列表里。");
      return;
    }
    const next = current.map((reference, position) => position === index ? replacement : reference);
    const limit = referenceLimit(next);
    if (limit) { toast.error(limit); return; }
    latestReferences.current = next;
    setPromptDraft(previous => ({
      ...previous,
      references: next,
      contents: previous.contents.map(part => part.type === "reference-resource" && part.resourceId === id
        ? { ...part, resourceId: replacementId, mediaType: replacement.mediaType } : part),
    }));
  }

  async function chooseAgentReferenceReplacement(id: string, source: "file" | "library") {
    if (source === "library") {
      toolPicker.current = {
        kinds: ["image", "video", "audio"], limit: 1,
        confirmLabel: "替换参考",
        onPick: ([replacement]) => { if (replacement) replaceAgentReference(id, replacement); },
      };
      setPickedAssets([]);
      setPicking(true);
      setAssetsOpen(true);
      return;
    }
    try {
      const [path] = await pickLocalMediaFiles(["image", "video", "audio"], { multiple: false, title: "替换参考素材" });
      if (!path) return;
      const replacement = agentReferenceFromFile(path);
      if (!replacement) { toast.error("请选择图片、视频或音频。"); return; }
      await validateAgentLocalReference(replacement);
      replaceAgentReference(id, replacement);
    } catch (error) {
      toast.error("无法替换参考素材", { description: backendErrorMessage(error) });
    }
  }

  const agentDisabledHint = session.modelsLoading || !agent.loaded ? null
    : agentTextModels.length === 0 ? "请先配置 Agent 的推理模型。"
    : !agentPlanner ? "已选推理模型不可用，请重新选择。"
    : referenceLimitHint ?? (agentSubmission.request.referenceInfo.some(item => item.type === "subject" && !item.inputIndices.length)
      ? "有参考主体已不可用，请移除后重新选择。"
      : isPromptOverLimit(agentSubmission.request.prompt) ? `提示词超过 ${AGENT_PROMPT_MAX_LENGTH} 字。`
      : creatingSkill && prompt.includes("［输入") ? "填写技能名称与说明后生成草稿。" : null);
  const agentCanSubmit = Boolean(agentPlanner && agent.loaded && !agentPlanning && !agentPlannerSaving
    && !session.submitting && !agentDisabledHint && (prompt.trim() || agentSkill || subjectReferences.length > 0));

  async function agentSubmit(replay?: CreateRecord) {
    if ((!replay && !agentCanSubmit) || agentPlanning || agentLaunching.current || !agent.loaded) return;
    const preferences = replay?.agentRequest?.preferences ?? agent.preferences;
    const planner = replay
      ? agentTextModels.find(item => preferences.plannerKey ? agentModelKey(item) === preferences.plannerKey : item.modelDefinitionId === replay.modelDefinitionId)
      : agentPlanner;
    if (!planner) { toast.error("原对话的推理模型不可用，请选择可用模型后重新编辑。"); return; }
    const sources = replay?.references ?? subjectReferences;
    const issue = referenceLimit(sources);
    if (issue) { toast.error(issue); return; }
    const request: CreateAgentRequest = replay
      ? replay.agentRequest ?? { prompt: replay.prompt, input: replay.prompt }
      : agentSubmission.request;
    const context: PromptOptimizationContextEntry[] = isLanding ? [] : session.records.filter(item =>
      item.sourceNodeId.startsWith(AGENT_PLAN_PREFIX) && item.textOutput && !createArchive.removedRecords.includes(item.taskId)
      && (!replay || item.createdAt < replay.createdAt),
    ).slice(0, 8).reverse().flatMap(item => [
      { role: "user", content: item.agentRequest?.prompt || item.prompt ||
        (item.agentRequest?.skill ? `使用技能「${item.agentRequest.skill.name}」` : "基于当前参考素材进行创作。") },
      { role: "assistant", content: item.textOutput ?? "",
        ...(item.geminiParts?.length ? { geminiParts: item.geminiParts } : {}) },
    ]);
    agentLaunching.current = true;
    setLaunchingAgent(true);
    try {
      const target = isLanding ? await onNewConversation() : canvasId;
      if (!target) return;
      void executeCreateAgent({
        canvasId: target, request, references: sources, history: context, planner,
        skillSelection: replay ? null : agentSkill
          ? { kind: "manual", skill: agentSkill, offset: agentSkillOffset(promptContents, referenceOptions, "mention") }
          : { kind: "auto", catalog: agent.skills },
        preferences: { ...preferences, plannerKey: agentModelKey(planner) },
        models: session.models, onAccepted: () => {
          if (!replay && target === canvasId) {
            setPromptDraft(previous => previous === promptDraft ? EMPTY_CREATE_PROMPT_DRAFT : previous);
          }
          if (target === canvasId) void session.refresh();
        },
      }).then(() => { if (target === canvasId) void session.refresh(); });
    } finally {
      agentLaunching.current = false;
      setLaunchingAgent(false);
    }
  }

  async function submitAgentComposer() {
    if (!creatingSkill) { await agentSubmit(); return; }
    if (!agentCanSubmit || !agentPlanner || skillRun) return;
    const controller = new AbortController();
    setSkillRun(controller);
    try {
      const raw = await runAgentTextStep({
        canvasId: "create-agent-skills", sourceNodeId: `skill:${crypto.randomUUID()}`,
        providerConnectionId: agentPlanner.providerConnectionId, modelDefinitionId: agentPlanner.modelDefinitionId,
        userPrompt: `根据要求设计一份可复用的创作技能。只输出 JSON 对象，包含 name、description、instructions 三个字符串。name 最多 30 字，只用中文、英文、数字和连字符。description 最多 500 字。instructions 使用 Markdown，包含输入、创作步骤和交付格式。\n要求：${prompt}`,
      }, controller.signal);
      setSkillDraft(parseAgentSkillDraft(raw));
      setCreatingSkill(false);
      setPromptDraft(previous => previous === promptDraft ? { ...previous, contents: [] } : previous);
      setSkillLibrary("manual");
    } catch (error) {
      if (!controller.signal.aborted) toast.error("技能草稿生成失败", { description: backendErrorMessage(error) });
    } finally { setSkillRun(null); }
  }

  const onParameterChange = useCallback((key: string, value: ModelParameterValue) => {
    setChosen((previous) => ({ ...previous, [key]: value }));
  }, []);

  const submit = useCallback(async () => {
    if (!model || seedreamIssue || imageInputIssue || !prompt.trim()) return;
    if (page === "home") setPage("create");
    if (usingSeedream) {
      setSeedreamWelcome(false);
      await session.submit({
        operation, model, prompt, references: subjectReferences,
        parameters: {
          size: seedream55Size(seedreamSettings, atlasSeedream), background: seedreamSettings.background,
          output_format: "png", ...(atlasSeedream ? {} : { watermark: false }),
        },
        independentImageCount: seedreamSettings.count,
      });
      return;
    }
    await session.submit({
      operation,
      model,
      prompt: composeAgentPrompt({
        prompt,
        skill: null,
        subjects: selectedSubjects,
      }),
      references: subjectReferences,
      parameters: values,
    });
  }, [selectedSubjects, atlasSeedream, imageInputIssue, model, operation, page, prompt, subjectReferences, seedreamIssue, seedreamSettings, session, usingSeedream, values]);

  function changeSpecialDraft(mode: SpecialMode, patch: Partial<SpecialDraft>) {
    setSpecialDrafts(previous => ({ ...previous, [mode]: { ...(previous[mode] ?? EMPTY_SPECIAL_DRAFT), ...patch } }));
  }

  function submitSpecial() {
    if (!specialMode || !specialModel || specialHint || session.submitting) return;
    if (page === "home") setPage("create");
    void session.submitSpecial(() => startSpecialCreation(canvasId, specialMode, specialModel, specialDraft, speechModel, setSpecialProgress))
      .finally(() => setSpecialProgress(""));
  }

  const onEdit = useCallback((record: CreateRecord) => {
    const special = specialModeFromRecord(record);
    if (special) {
      setSpecialDrafts(previous => ({ ...previous, [special]: draftFromSpecialRecord(special, record) }));
      setSeedreamEntry(false);
      setStandardMode(standardModeFor(special));
      onVariantChange(special);
      return;
    }
    setPromptDraft(restoreCreatePromptDraft(record));
    if (isAgentPlanningStep(record.sourceNodeId)) {
      setSeedreamEntry(false);
      if (record.agentRequest?.preferences) {
        void agent.updatePreferences(previous => ({ ...previous, ...record.agentRequest?.preferences }));
      }
      onVariantChange("agentic");
      return;
    }
    const mode = record.operation === "video_generation" ? "video"
      : record.operation === "text_generation" ? "text"
      : record.operation === "speech_generation" && record.parameters["audio_tool"] === "music" ? "music"
      : modeOperations("speech").includes(record.operation) ? "speech" : "image";
    setStandardMode(mode);
    onVariantChange(mode === "speech" ? "audio" : mode);
    setPreferredModelId(record.modelDefinitionId);
    setChosen({ ...record.parameters });
    setSeedreamEntry(isCreateSeedream55(record.modelName));
    if (isCreateSeedream55(record.modelName)) {
      setSeedreamWelcome(false);
      setSeedreamSettings(seedream55SettingsFromHistory(
        record.parameters["size"], record.parameters["background"], isAtlasSeedream55(record.modelName),
      ));
    }
  }, [agent.updatePreferences, onVariantChange]);

  function onRegenerate(record: CreateRecord) {
    if (isAgentPlanningStep(record.sourceNodeId)) {
      void agentSubmit(record);
      return;
    }
    const special = specialModeFromRecord(record);
    if (special && record.providerConnectionId) {
      const draft = draftFromSpecialRecord(special, record);
      const model = specialModels(special, session.models, session.atlasProviderId, draft.audioMode).find(item =>
        item.providerId === record.providerConnectionId && (item.value === draft.model ||
          item.modelDefinitionId === record.modelDefinitionId && (!item.tool || item.preset === draft.model)));
      if (!model) { toast.error("原任务的模型连接不可用。"); return; }
      void session.submitSpecial(() => replaySpecialCreation(canvasId, special, model, record));
      return;
    }
    const original = session.models.find(item => item.modelDefinitionId === record.modelDefinitionId
      && (!record.providerConnectionId || item.providerConnectionId === record.providerConnectionId)
      && item.operations.includes(record.operation));
    if (!original) {
      toast.error("原任务的模型连接不可用。");
      return;
    }
    const seedream = isCreateSeedream55(record.modelName);
    if (seedream) setSeedreamWelcome(false);
    void session.submit({ operation: record.operation, model: original, prompt: record.prompt,
      references: record.references, parameters: record.parameters, ...(seedream ? { independentImageCount: 1 } : {}) });
  }

  const onUseEditSuggestion = useCallback((record: CreateRecord, result: CreateResultItem, instruction: string) => {
    if (!result.finalPath) return;
    onEdit(record);
    setReferences([{
      kind: "local_file", path: result.finalPath, mediaType: "image",
      name: result.finalPath.split(/[\\/]/).at(-1) ?? "生成图",
    }]);
    setPrompt(`以 @图片1 为底图。${instruction}`);
  }, [onEdit, setPrompt, setReferences]);

  /**
   * 把一个已生成产物作为参考素材送进浮坞（原站视频卡底部的「用作参考视频」）。
   *
   * 只有**本机已落盘**的产物能进参考素材：后端只认三种素材身份（本机文件 /
   * 云端素材 / 本机 Base64 素材），远端签名 URL 不是其中之一，直接塞 URL 会
   * 被后端按图片通道读视频、或直接忽略。
   */
  const handleUseAsReference = useCallback((result: CreateResultItem) => {
    const path = result.finalPath;
    if (!path) {
      toast.error("这个产物还没落到本机", {
        description: "等它下载完成后再作为参考素材添加。",
      });
      return;
    }
    const mediaType: MediaLibraryKind =
      result.mediaType === "video" ? "video" : result.mediaType === "audio" ? "audio" : "image";
    setReferences((previous) => previous.some(reference => reference.kind === "local_file" &&
      reference.path === path && reference.mediaType === mediaType) ? previous : [
      ...previous, {
        kind: "local_file",
        name: path.split(/[\\/]/).pop() ?? path,
        mediaType,
        path,
      },
    ]);
    toast.success("已作为参考素材", { description: "在浮坞的参考条里可以看到它。" });
  }, [setReferences]);

  const handleOpenResultTool = useCallback((action: string, result: CreateResultItem, record: CreateRecord, trigger: HTMLElement | null) => {
    if (!result.finalPath || (result.mediaType !== "image" && result.mediaType !== "video")) return;
    const source: CreateReference = {
      kind: "local_file",
      path: result.finalPath,
      name: result.finalPath.split(/[\\/]/).at(-1) ?? result.finalPath,
      mediaType: result.mediaType,
    };
    if (action === "create-subject" && result.mediaType === "image") {
      setSubjectDraft({ ...newSeedreamSubject(), references: [source] });
      return;
    }
    if (action === "canvas-edit") {
      void sendCreateToolResultToCanvas({ kind: "media", path: result.finalPath }).catch(failure =>
        toast.error("无法把产物添加到画布", { description: backendErrorMessage(failure) }));
      return;
    }
    const tool = createToolForResult(action, result.mediaType);
    if (!tool) return;
    toolPicker.current = null;
    setAssetsOpen(false);
    setPicking(false);
    setPickedAssets([]);
    if (result.mediaType === "image") {
      setResultTool({ tool, source, trigger, selection: {
        resultId: `${result.taskId}:${result.resultIndex}`,
        modelDefinitionId: record.modelDefinitionId, providerConnectionId: record.providerConnectionId ?? null,
      } });
    } else {
      setToolLaunch({ tool, source });
      setPage("tools");
    }
  }, []);

  function closeResultTool() {
    resultToolReturnFocus.current = resultTool?.trigger ?? null;
    setResultTool(null);
    toolPicker.current = null;
    setAssetsOpen(false);
    setPicking(false);
    setPickedAssets([]);
  }

  /**
   * 「使用提示词」：把记录里的提示词填进浮坞输入框。
   *
   * 原站在长提示词的展开层右下角放了这枚按钮，点了就把提示词送进输入框。
   */
  const handleUsePrompt = useCallback((prompt: string) => {
    if (specialMode && specialMode !== "actionCopy") {
      setSpecialDrafts(previous => ({ ...previous, [specialMode]: {
        ...(previous[specialMode] ?? EMPTY_SPECIAL_DRAFT), prompt,
      } }));
    } else setPrompt(prompt);
    toast.success("已填入提示词", { description: "在浮坞里改一改就能直接生成。" });
  }, [setPrompt, specialMode]);

  function fillAgentDraft(text: string, quote = false) {
    setSeedreamEntry(false);
    onVariantChange("agentic");
    setCreatingSkill(false);
    if (quote) {
      setPromptDraft(previous => {
        const existing = agentPromptText(previous.contents, numberAgentReferences(previous.references), "mention");
        const prefix = `引用回复：\n${text}\n\n`.slice(0, Math.max(0, AGENT_PROMPT_MAX_LENGTH - existing.length));
        return { ...previous, contents: [{ type: "text", text: prefix }, ...previous.contents] };
      });
    } else setPrompt(text.slice(0, AGENT_PROMPT_MAX_LENGTH));
    requestAnimationFrame(() => document.querySelector<HTMLElement>(".create-agent-prompt-editor")?.focus());
  }

  /**
   * 用一张图直接发起视频生成（原站图片格工具菜单里的「生成视频」）。
   *
   * 创作台本来就支持「带参考素材的参考生视频」，所以这一步只是：
   * 把图加进参考素材 + 切到视频生成档，剩下的交给浮坞。
   */
  const handleGenerateVideo = useCallback((result: CreateResultItem) => {
    const path = result.finalPath;
    if (!path) {
      toast.error("这个产物还没落到本机", {
        description: "等它下载完成后再用来生成视频。",
      });
      return;
    }
    setSeedreamEntry(false);
    setStandardMode("video");
    onVariantChange("video");
    setReferences([{
      kind: "local_file",
      name: path.split(/[\\/]/).pop() ?? path,
      mediaType: "image",
      path,
    }]);
    toast.success("已切到视频生成", {
      description: "这张图已经作为参考素材加进浮坞，补一句描述就能生成。",
    });
  }, [onVariantChange, setReferences]);

  /** 打开抽屉挑参考素材。 */
  const openAssetLibrary = useCallback(() => {
    toolPicker.current = null;
    if (usingSeedream) assets.setCategory("image");
    setPicking(true);
    setPickedAssets([]);
    setAssetsOpen(true);
  }, [assets.setCategory, usingSeedream]);

  /** 只浏览素材库。 */
  const toggleAssetLibrary = useCallback(() => {
    toolPicker.current = null;
    setPicking(false);
    setPickedAssets([]);
    setAssetsOpen((open) => !open);
  }, []);

  const onPick = useCallback((asset: AssetItem) => {
    if (!canReferenceCreateAsset(asset)) {
      toast.error("云端素材尚不可引用", { description: "请在素材就绪后重试。" });
      return;
    }
    const pick = toolPicker.current;
    if (pick && !pick.kinds.includes(asset.kind)) return;
    if (!pick && usingSeedream && asset.kind !== "image") {
      toast.error("Seedream 5.5 只接受图片作为参考。");
      return;
    }
    setPickedAssets(previous =>
      previous.some(item => item.id === asset.id)
        ? previous.filter(item => item.id !== asset.id)
        : pick?.limit === 1 ? [asset] : pick && previous.length >= pick.limit ? previous : [...previous, asset],
    );
  }, [usingSeedream]);

  /** 把抽屉里选中的素材转成参考素材。 */
  const confirmPick = useCallback(() => {
    const tool = toolPicker.current;
    toolPicker.current = null;
    const additions: CreateReference[] = [];
    for (const asset of pickedAssets) {
      if (tool ? !tool.kinds.includes(asset.kind) : references.some(reference =>
        reference.assetId === asset.id && reference.providerConnectionId === asset.providerConnectionId)) continue;
      additions.push(referenceFromAsset(asset));
    }
    if (tool) tool.onPick(additions);
    else if (additions.length > 0) setReferences([...references, ...additions]);
    setPickedAssets([]);
    setPicking(false);
    setAssetsOpen(false);
  }, [pickedAssets, references, setReferences]);

  const onPageChange = (next: CreatePage) => {
    if (next === page && !seedreamEntry && !resultTool) return;
    setSeedreamEntry(false);
    setToolLaunch(null);
    setResultTool(null);
    toolPicker.current = null;
    shortDramaAssetTarget.current = null;
    setAssetsOpen(false);
    setPicking(false);
    setPickedAssets([]);
    if (next !== "motion") setMotionEntry(null);
    setPage(next);
  };

  const openStudioArchiveEntry = (studio: "shortDrama" | "motion" | "marketing", id?: string) => {
    if (studio === "shortDrama") {
      const location = new URL(window.location.href);
      if (id) location.searchParams.set("shortDramaProject", id);
      else location.searchParams.delete("shortDramaProject");
      window.history.replaceState(window.history.state, "", location);
    }
    if (studio === "motion") setMotionEntry({ id: id ?? null });
    onPageChange(studio);
  };

  const useCollectionReference = (reference: CreateReference) => {
    if (reference.mediaType === "audio") changeSpecialDraft("audio", { references: [reference], audioMode: "dubbing" });
    else setReferences([reference]);
    const mode = reference.mediaType === "audio" ? "audio" : reference.mediaType;
    setStandardMode(standardModeFor(mode));
    onVariantChange(mode);
    onPageChange("create");
  };

  function createSubjectFromAsset(asset: AssetItem) {
    if (asset.kind !== "image" || !canReferenceCreateAsset(asset)) return;
    toolPicker.current = null;
    setPicking(false);
    setPickedAssets([]);
    setAssetsOpen(false);
    setSubjectDraft({
      ...newSeedreamSubject(),
      name: asset.name.replace(/\.[^.]+$/, "").slice(0, 20),
      references: [referenceFromAsset(asset)],
    });
  }

  function closeSettings() {
    setSettingsOpen(false);
    assetProviders.reload();
    refreshAssetLists();
  }

  function pickToolAssets(kinds: readonly MediaLibraryKind[], limit: number, onToolPick: (items: readonly CreateReference[]) => void) {
    toolPicker.current = { kinds, limit, onPick: onToolPick };
    assets.setCategory(kinds.length === 1 ? kinds[0]! : "all");
    setPickedAssets([]);
    setPicking(true);
    setAssetsOpen(true);
  }

  function openTool(id: string) {
    const tool = CREATE_TOOLS.find(item => item.id === id);
    if (!tool) return;
    onPageChange("tools");
    setToolLaunch({ tool });
  }

  function selectLibrarySkill(skill: AgentSkill) {
    setSeedreamEntry(false);
    onVariantChange("agentic");
    setPromptDraft(previous => ({ ...previous, contents: [
      { type: "skill", id: skill.id, displayName: skill.name },
      ...previous.contents.filter(part => part.type !== "skill"),
    ] }));
    setCreatingSkill(false);
    setSkillLibrary(null);
    if (isLanding) requestSkillFocus(value => value + 1);
  }

  function focusSkillCatalog() {
    createViewport.current?.querySelector<HTMLInputElement>(".create-skill-catalog input[type='search']")?.focus();
  }

  function renderSkillMarket() {
    return <CreateSkillMarket skills={agent.skills} ready={agent.loaded} onSave={agent.saveSkill}
      onUse={selectLibrarySkill} onManage={() => openAgentSkillView("manage")} onUpload={() => openAgentSkillView("upload")}
      onImport={skill => { openAgentSkillView("upload"); setMarketSkillImport(skill); }} />;
  }

  function openAgentSkillView(view: AgentSkillLibraryView) {
    setSkillDraft(undefined);
    setMarketSkillImport(undefined);
    if (view === "browse") {
      setSkillLibrary(null);
      if (isLanding) focusSkillCatalog();
      else onPageChange("skills");
    } else if (view === "agent") {
      setSkillLibrary(null);
      if (page === "skills") onPageChange("home");
      setCreatingSkill(true);
      setPromptDraft(previous => ({ ...previous, contents: previous.contents.filter(part => part.type !== "skill") }));
      setPrompt(previous => `我想创建的是：［输入技能名称］。这个技能可以：${previous.trim() || "［输入清晰、明确的技能描述］"}`);
    } else setSkillLibrary(view);
  }

  const onOpenSeedream = () => {
    if (!seedreamActive) {
      setPrompt("");
      setReferences([]);
      setSeedreamSettings(SEEDREAM_55_DEFAULTS);
      setSeedreamWelcome(true);
    }
    onVariantChange("image");
    setSeedreamEntry(true);
    setPage("create");
  };

  /**
   * 「回到画布工作台」。
   *
   * 桌面端创作台是**独立窗口**（label=create），画布工作台在另一个窗口（label=main）：
   * 这里把焦点交回那个窗口，而不是在创作台窗口里再导航一份画布。
   *
   * 为什么不能靠导航解决：入口在**挂载时**按 URL / 窗口标签定死（`createEntry.ts`），
   * 创作台窗口的标签永远是 `create`，在这里改地址只会把创作台自己重新加载一遍；
   * 而真把画布挂进这个窗口，同一张画布就会被两个 store 同时写、互相覆盖存档。
   *
   * 浏览器预览没有多窗口，才退化成导航到画布入口（那里没有窗口标签，导航过去
   * 确实是画布工作台）。
   */
  const onOpenWorkspace = useCallback(() => {
    if (typeof window === "undefined") return;
    if (!isDesktopRuntime()) {
      window.location.href = window.location.pathname;
      return;
    }
    // 失败不重复记日志：`ipc.ts` 的 invokeDesktop 已经把原始 payload 写进本地日志，
    // 这里只负责给人看的那一句。
    void invokeDesktopVoid("focus_main_window").catch((failure: unknown) => {
      toast.error("无法回到画布工作台", { description: backendErrorMessage(failure) });
    });
  }, []);

  async function onNewCanvas() {
    if (newCanvas.current) return;
    newCanvas.current = true;
    try {
      const [boards, { createCanvasState }] = await Promise.all([
        canvasDocumentRepository.list(), import("../canvas/canvasStore"),
      ]);
      const names = new Set(boards.map(item => item.title));
      let number = boards.length + 1;
      while (names.has(`画布 ${number}`)) number++;
      const id = `canvas-${crypto.randomUUID()}`;
      const document = createCanvasState(DEFAULT_ZOOM).commands.snapshotV2({});
      await canvasDocumentRepository.save({ id, title: `画布 ${number}`, document, expectedRevision: 0 });
      if (isDesktopRuntime()) await sendCreateToolResultToCanvas({ kind: "open", canvasId: id });
      else onOpenWorkspace();
    } catch (failure) {
      toast.error("无法创建画布", { description: backendErrorMessage(failure) });
    } finally {
      newCanvas.current = false;
    }
  }

  const canSubmit =
    !session.submitting &&
    session.modelsLoading === false &&
    model !== null &&
    seedreamIssue === null &&
    imageInputIssue === null &&
    prompt.trim() !== "";

  const disabledHint = useMemo(() => {
    if (session.modelsLoading) return null;
    if (seedreamIssue || imageInputIssue) return seedreamIssue ?? imageInputIssue;
    if (composerMode === "music" && !model) return "请先在设置中启用音乐生成模型。";
    if (seedreamActive && !model) return "请先配置 Seedream 5.5。";
    if (session.models.length === 0) return CREATE_COPY.noModelHint;
    if (model === null) return CREATE_COPY.noModelHint;
    /*
     * 提示词为空时**不给提示**。
     *
     * 原站的浮坞没有这行字：提交按钮只是变灰，要做什么由占位文案说
     * （「输入想法、剧本或上传参考，支持 / 使用技能，@ 添加主体…」）。
     * 我们原来在这里挂一句「先输入提示词或添加参考素材。」，既和占位文案
     * 重复，又把工具条从中间撑开——原站那行右侧是空的，提交按钮贴右缘。
     * 真需要用户动手的情况（没接供应商、提示词超限）仍然给提示。
     */
    return null;
  }, [composerMode, imageInputIssue, model, seedreamActive, seedreamIssue, session.models.length, session.modelsLoading]);

  const storyboardTool = page === "shortDrama" && toolLaunch?.source ? toolLaunch : null;
  const closeStoryboardTool = () => {
    setToolLaunch(null);
    requestAnimationFrame(() => storyboardToolTrigger.current?.focus());
  };
  const providerName = model?.providerName ?? session.models[0]?.providerName ?? null;
  const seedreamRecords = useMemo(() => session.records.filter(record => isCreateSeedream55(record.modelName)), [session.records]);

  return (
    <div className="create-surface" data-drawer={assetsOpen ? "open" : "closed"}
      data-seedream55={seedreamActive || undefined}>
      <CreateSidebar
        collapsed={sidebarCollapsed}
        onToggleCollapsed={onToggleSidebar}
        conversations={conversations}
        changesDisabled={changesDisabled}
        conversationError={conversationError}
        onNewConversation={() => void onNewConversation()}
        onSelectConversation={id => {
          if (id === conversations.active) onPageChange("create");
          else onSelectConversation(id);
        }}
        onUpdateConversation={onUpdateConversation}
        onDeleteConversation={onDeleteConversation}
        onRestoreConversation={onRestoreConversation}
        onNewCanvas={() => void onNewCanvas()}
        onOpenCanvas={id => {
          if (!isDesktopRuntime()) { writeActiveCanvasId(id); onOpenWorkspace(); return; }
          void sendCreateToolResultToCanvas({ kind: "open", canvasId: id }).catch(error => {
            toast.error("无法打开画布", { description: backendErrorMessage(error) });
          });
        }}
        onOpenAssets={() => { if (assetTab === "history") setAssetTab("cloud"); onPageChange("assets"); }}
        onOpenHistory={() => { setAssetTab("history"); onPageChange("assets"); }}
        historyActive={page === "assets" && assetTab === "history"}
        page={page}
        onPageChange={onPageChange}
        seedreamActive={seedreamActive}
        onOpenSeedream={onOpenSeedream}
      />

      {/*
        顶栏挂在**整页**上，不在内容列里。
        原站实测：顶栏的容器是 `top-actions-host`（`position: absolute`），
        挂在整页（1707 宽）上——资产库抽屉开合时主区会变窄，但顶栏**不动**。
        放在内容列里的话，抽屉一开顶栏就跟着左移 94px，视觉上「顶栏被挤走了」。
      */}
      {page === "create" && <CreateTopBar
        search={search}
        onSearchChange={setSearch}
        filter={filter}
        onFilterChange={setFilter}
        onOpenAssets={toggleAssetLibrary}
        assetsOpen={assetsOpen}
        providerName={providerName}
        welcome={seedreamActive && seedreamWelcome}
        onOpenHistory={seedreamActive && seedreamRecords.length ? () => setSeedreamWelcome(false) : undefined}
      />}

      {page === "boards" || page === "assets" ? <main className="create-main">
        <CreateAssetsPage tab={page === "boards" ? "boards" : assetTab} onTabChange={tab => {
          setAssetTab(tab);
          if (page === "boards") onPageChange("assets");
        }} cloudLibrary={<CreateCloudAssetCollection
          providers={{ ...assetProviders, setCloudProvider: selectCloudAssetProvider }}
          revision={assetRevision} onUploaded={refreshAssetLists} onOpenSettings={() => setSettingsOpen(true)}
          onReference={useCollectionReference} onCreateSubject={createSubjectFromAsset} />}
          subjects={seedreamSubjects} onEditSubject={subject => setSubjectDraft(subject ?? newSeedreamSubject())}
          onNewCanvas={() => void onNewCanvas()} onOpenStudio={openStudioArchiveEntry} onReference={useCollectionReference}
          onOpenTaskHistory={taskId => setTaskHistory(taskId ? { taskId } : {})} />
      </main> : page === "motion" ? <main className="create-main motion-studio-main">
        <Suspense fallback={<span role="status">正在打开动效工作室…</span>}>
          <CreateMotionStudio
            models={session.models}
            initialProjectId={motionEntry?.id}
            onOpenSettings={() => setSettingsOpen(true)}
            onPickAssets={(kinds, limit, onPick) => {
              toolPicker.current = { kinds, limit, onPick };
              assets.setCategory("all");
              setPickedAssets([]);
              setPicking(true);
              setAssetsOpen(true);
            }}
            onReference={reference => {
              setReferences([reference]);
              setStandardMode("video");
              onVariantChange("video");
              onPageChange("create");
            }}
          />
        </Suspense>
      </main> : page === "marketing" ? <Suspense fallback={<main className="create-main" aria-busy="true" />}>
        <CreateMarketingStudio
          drawerOpen={assetsOpen || settingsOpen}
          pickReferences={(kinds, limit, onPickReferences) => {
            toolPicker.current = { kinds, limit, onPick: onPickReferences };
            assets.setCategory(kinds.length === 1 ? kinds[0]! : "all");
            setPickedAssets([]);
            setPicking(true);
            setAssetsOpen(true);
          }}
          onOpenSettings={() => setSettingsOpen(true)}
        />
      </Suspense> : page === "shortDrama" ? <>
        <div className="create-storyboard-body" inert={Boolean(storyboardTool)}>
          <CreateShortDrama
            models={session.models}
            modelsLoading={session.modelsLoading}
            modelsError={session.modelsError}
            onOpenAssets={onReference => {
              if (!assetsOpen && cloudProvider) assets.setSource("cloud");
              shortDramaAssetTarget.current = onReference ?? null;
              toolPicker.current = null;
              setPicking(false);
              setPickedAssets([]);
              setAssetsOpen(true);
            }}
            assetsOpen={assetsOpen}
            onPickAssets={(kinds, limit, onPickReferences) => {
              toolPicker.current = { kinds, limit, onPick: onPickReferences };
              if (cloudProvider) assets.setSource("cloud");
              assets.setCategory(kinds.length === 1 ? kinds[0]! : "all");
              setPickedAssets([]);
              setPicking(true);
              setAssetsOpen(true);
            }}
            onOpenSettings={() => setSettingsOpen(true)}
            onOpenCanvas={onOpenWorkspace}
            onCreateCanvas={() => void onNewCanvas()}
            onOpenTool={openTool}
            onOpenShotTool={(action, source) => {
              const tool = createToolForResult(action, "video");
              if (!tool) return;
              storyboardToolTrigger.current = document.activeElement instanceof HTMLElement ? document.activeElement : null;
              setToolLaunch({ tool, source });
            }}
            onOpenFlash={() => {
              const flash = session.models.find(item => item.operations.includes("video_generation") &&
                isSeedance25VideoModel(item.remoteModelId) && /flash/i.test(item.remoteModelId));
              if (!flash) {
                setSettingsOpen(true);
                return;
              }
              setPreferredModelId(flash.modelDefinitionId);
              setStandardMode("video");
              onVariantChange("video");
              onPageChange("create");
            }}
            onOpenCharacterCard={() => {
              setPrompt("按输入的角色描述或参考图生成无头三视图角色卡。在浅色背景上等距排列正面、侧面和背面，构图从颈部以下展示直立站姿。三个视图保持同一体型、比例、服装、配饰和材质。完整呈现从肩部到鞋底的轮廓，画面不添加文字。");
              setStandardMode("image");
              onVariantChange("image");
              onPageChange("create");
            }}
          />
        </div>
        {storyboardTool?.source && <div className="create-storyboard-tool" role="dialog" aria-modal="true" aria-label={storyboardTool.tool.title}>
          {isVideoResultTool(storyboardTool.tool) ? <VideoResultEditor tool={storyboardTool.tool} source={storyboardTool.source}
            onClose={closeStoryboardTool} onOpenSettings={() => setSettingsOpen(true)} onRefresh={session.refresh}
            onUsePrompt={text => { setPrompt(text); onPageChange("create"); }} />
            : <ToolEditor tool={storyboardTool.tool} initialSource={storyboardTool.source} onClose={closeStoryboardTool}
              pickReferences={pickToolAssets} onOpenSettings={() => setSettingsOpen(true)} drawerOpen={assetsOpen}
              onRefresh={session.refresh} onUsePrompt={text => { setPrompt(text); onPageChange("create"); }} />}
        </div>}
      </> : page === "tools" ? <main className="create-main">
        <CreateToolsPanel
          launch={toolLaunch}
          onReturn={() => onPageChange("create")}
          openComposer={mode => { setStandardMode(mode); onVariantChange(mode); onPageChange("create"); }}
          pickReferences={pickToolAssets}
          onOpenSettings={() => setSettingsOpen(true)}
          onUsePrompt={text => { setPrompt(text); onPageChange("create"); }}
          onRefresh={session.refresh}
          drawerOpen={assetsOpen}
        />
      </main> : <main ref={createViewport} className="create-main" data-home={isLanding} data-skills={skillsLanding || undefined} data-agent={showsAgent}>
        <div className="create-main__workspace" inert={resultTool !== null}>
        {/*
          模型目录加载失败时，浮坞仍然在：用户可以先把提示词写好，等模型恢复
          回来直接生成。输入区整个换成错误会让用户白写一遍。
        */}
        {session.modelsError ? (
          <div className="create-banner">
            <ErrorAlert error={session.modelsError} hint="检查供应商连接与模型绑定后重试。" />
          </div>
        ) : null}

        {skillsLanding ? <h1 className="create-skills-heading">让 Skill 帮你迈出第一步</h1>
          : page === "home" ? <CreateLandingHeader onCanvas={() => onPageChange("boards")} /> : <div className="create-content">
          {seedreamActive && seedreamWelcome ? <CreateSeedream55Landing onUse={preset => {
            setPrompt(preset);
            setReferences([]);
            setSeedreamSettings(previous => ({ ...previous, ratio: "16:9", custom: false, locked: true, count: 4 }));
          }} /> : <CreateRecordList
            records={seedreamActive ? seedreamRecords : session.records.filter(record => !isCreationSpeechStep(record.sourceNodeId))}
            now={session.now}
            filter={filter}
            search={search}
            agentMode={variant === "agentic"}
            onAgentQuote={text => fillAgentDraft(text, true)}
            onAgentFollowup={fillAgentDraft}
            onRegenerate={onRegenerate}
            onEdit={onEdit}
            onUseAsReference={handleUseAsReference}
            onGenerateVideo={handleGenerateVideo}
            onOpenResultTool={handleOpenResultTool}
            onUsePrompt={handleUsePrompt}
            onUseEditSuggestion={onUseEditSuggestion}
            imageSuggestionModels={agentTextModels}
            /* 在途任务可中止：之前创作台没有取消入口，用户只能干等。 */
            onCancel={record => { void session.cancel(record.taskId); }}
          />}
        </div>}

        {/*
          提交失败：**必须看得见**。

          早前 `submit` 的异常只写进 `useCreateSession` 的 state，谁都没渲染：
          点「生成」→ 供应商拒绝参数 / 鉴权失败 / IPC 超时 → 抛错 → 按钮复原 →
          页面毫无变化 → 用户以为没点上 → 再点一次 → 第二次请求（可能重复扣费）。

          放在浮坞正上方（提交键就在它下面），并且与 `modelsError` **不互斥**：
          模型目录加载失败与提交失败完全可能同时存在。
        */}
        {session.submitError ? (
          <div className="create-banner create-banner--submit">
            <ErrorAlert
              id={submitErrorId}
              error={session.submitError}
              hint="检查供应商连接与模型绑定后重试；若已扣费，请先核对任务列表再重新生成。"
            />
          </div>
        ) : null}
        {showsAgent && visibleAgentRun?.stage === "failed" && <div className="create-banner create-banner--submit">
          <ErrorAlert label="Agent 生成失败" error={visibleAgentRun.error} />
        </div>}
        {!seedreamActive && mediaApproval && <section className="create-agent-approval" aria-label="生成确认">
          <div>
            <strong>确认生成</strong>
            <p>确认后将提交以下任务，可能产生费用。</p>
          </div>
          <ol>
            {mediaApproval.jobs.map(({ step, media, clientTaskId }) => {
              const { model, parameters } = media;
              const duration = step.type === "video" ? videoDurationValue(parameters) : undefined;
              const durationLabel = duration === -1 ? "智能时长" : duration !== undefined ? `${duration} 秒` : "";
              const labels = describeRecordParameters({ logicalRequest: { parameters } });
              return <li key={clientTaskId}>
                <span>{step.type === "video" ? "视频" : "图片"}</span>
                <div>
                  <strong>{model.providerName} · {model.displayName}</strong>
                  {model.remoteModelId !== model.displayName && <small>{model.remoteModelId}</small>}
                  {(labels.length > 0 || durationLabel) && <small>
                    {[...labels, durationLabel].filter(Boolean).join(" · ")}
                  </small>}
                </div>
              </li>;
            })}
          </ol>
          <footer>
            <button type="button" className="create-record__action"
              onClick={() => discardCreateAgentMedia(canvasId, mediaApproval)}>放弃生成</button>
            <button type="button" className="create-agent-approval__submit"
              onClick={() => void confirmCreateAgentMedia(canvasId, mediaApproval)}>确认并生成</button>
          </footer>
        </section>}
        {showsAgent && (skillRun || visibleAgentRun && visibleAgentRun.stage !== "failed" &&
          visibleAgentRun.stage !== "awaiting-confirmation") && <div className="create-agent-run-status" role="status">
          {skillRun ? "正在生成技能草稿…" : visibleAgentRun?.stage === "matching" ? "正在匹配本地技能…" : visibleAgentRun?.stage === "reviewing" ? "正在复查创作方案…" : visibleAgentRun?.step
            ? `正在生成第 ${visibleAgentRun.step.index} / ${visibleAgentRun.step.total} 步…` : "正在规划创作…"}
        </div>}
        {showsAgent && creatingSkill && !skillRun && <div className="create-agent-run-status">
          <button type="button" className="create-param-button" onClick={() => setCreatingSkill(false)}>取消创建技能</button>
        </div>}

        {/* 取消失败也要看得见：否则用户以为已经取消了，其实任务还在跑。 */}
        {session.cancelError ? (
          <div className="create-banner create-banner--submit">
            <ErrorAlert
              error={session.cancelError}
              hint="取消没有生效，任务可能仍在执行。可稍后重试取消，或到供应商后台处理。"
            />
          </div>
        ) : null}

        {/*
          两套浮坞：Agent 模式（`?type=agentic`）与普通创作页。
          原站用同一个 `?type=` 参数切换，本项目沿用同一套语义——
          入口仍然只有 studio / create 两个。
        */}
        {showsAgent ? (
          <CreateAgentComposer
            inline={isLanding}
            creatingSkill={creatingSkill}
            contents={promptContents}
            onContentsChange={(contents: readonly AgentPromptContent[]) => {
              if (creatingSkill && contents.some(part => part.type === "skill")) setCreatingSkill(false);
              setPromptDraft(previous => agentDraftWithContents(previous, contents));
            }}
            referenceOptions={referenceOptions}
            onRemoveReference={id => setReferences(previous => previous.filter(item => agentReferenceKey(item) !== id))}
            onMoveReference={moveAgentReference}
            onReplaceReference={(id, source) => void chooseAgentReferenceReplacement(id, source)}
            onOpenAssetLibrary={openAssetLibrary}
            onUploadReferences={() => void uploadAgentFiles()}
            onDropReferences={addAgentFiles}
            onPasteReferences={pasteAgentFiles}
            mode={skillsLanding ? "agentic" : creationMode}
            onModeChange={next => {
              onAgentModeChange(next);
              if (skillsLanding && next !== "agentic") onPageChange("home");
            }}
            skill={agentSkill}
            skills={agent.skills.filter(skill => skill.enabled)}
            onOpenSkillLibrary={openAgentSkillView}
            subjects={agent.subjects}
            hasImageReference={hasImageReference}
            onCreateSubject={() => setSubjectDraft(newSeedreamSubject())}
            onEditSubject={id => setSubjectDraft(seedreamSubjects.find(subject => subject.id === id) ?? null)}
            preferences={agent.preferences}
            onMediaPreferencesChange={(media, update) => {
              void agent.updatePreferences(previous => ({ ...previous, [media]: update(previous[media]) }));
            }}
            models={session.models}
            planningModels={agentTextModels}
            planningModelsLoading={session.modelsLoading || !agent.loaded}
            planningModel={agentPlanner}
            onPlanningModelChange={picked => startAgentPlannerSave(() =>
              agent.updatePreferences(previous => ({ ...previous, plannerKey: agentModelKey(picked) })))}
            onDeepChange={deep => startAgentPlannerSave(() => agent.updatePreferences(previous => ({ ...previous, deep })))}
            onConfigureModel={() => setSettingsOpen(true)}
            canSubmit={agentCanSubmit}
            submitting={agentPlanning && !mediaApproval || session.submitting}
            disabledHint={agentDisabledHint}
            onStop={cancelableAgentTask ? () => { void session.cancel(cancelableAgentTask.taskId); } : undefined}
            submitErrorId={submitErrorId}
            onSubmit={() => void submitAgentComposer()}
          />
        ) : specialMode && specialModel ? (
          <CreateSpecialComposer key={specialMode} mode={specialMode} inline={page === "home"}
            draft={specialDraft} choices={specialChoices} model={specialModel} submitting={session.submitting || session.modelsLoading}
            speechChoices={speechChoices} speechModel={speechModel}
            progress={specialProgress} disabledHint={specialHint} submitErrorId={submitErrorId}
            onChange={patch => changeSpecialDraft(specialMode, patch)} onModeChange={onAgentModeChange}
            onPickAssets={(kinds, limit, onPick) => {
              toolPicker.current = { kinds, limit, onPick };
              if (kinds.length === 1 && kinds[0]) assets.setCategory(kinds[0]);
              setPickedAssets([]);
              setPicking(true);
              setAssetsOpen(true);
            }}
            onConfigure={() => setSettingsOpen(true)} onSubmit={submitSpecial} />
        ) : (
          <CreateComposer
            prompt={prompt}
            onPromptChange={setPrompt}
            references={references}
            onReferencesChange={setReferences}
            onOpenAssetLibrary={openAssetLibrary}
            mode={composerMode}
            inline={page === "home"}
            onModeChange={onAgentModeChange}
            model={model}
            models={composerModels}
            onModelChange={(picked) => setPreferredModelId(picked.modelDefinitionId)}
            capabilities={capabilities}
            values={values}
            onParameterChange={onParameterChange}
            canSubmit={canSubmit}
            submitting={session.submitting}
            disabledHint={disabledHint}
            submitErrorId={submitErrorId}
            onSubmit={() => void submit()}
            seedream55={usingSeedream ? seedreamControls : undefined}
            onConfigureModel={seedreamActive || !model ? () => setSettingsOpen(true) : undefined}
            seedreamSubjects={seedreamSubjects}
            onEditSeedreamSubject={subject => setSubjectDraft(subject ?? newSeedreamSubject())}
            /*
             * 图片档占位文案里那枚「主体」芯片（原站普通创作页实测），
             * 弹出的就是 Agent 浮坞里那块 240 宽的主体选择器——同一套浮层。
             */
            subjects={agent.subjects}
            selectedSubjects={selectedSubjects}
            onSubjectsChange={onSubjectsChange}
            onCreateSubject={() => setSubjectDraft(newSeedreamSubject())}
          />
        )}
        {page === "home" && <CreateLandingLinks skills={AGENT_FEATURED_SKILLS} onSkill={selectLibrarySkill} onOpenSkills={focusSkillCatalog}
          skillBrowser={renderSkillMarket()}
          onOpen={(next, toolId) => { if (toolId) openTool(toolId); else onPageChange(next); }} />}
        {skillsLanding && renderSkillMarket()}
        </div>
        {resultTool && <ToolEditor key={`${resultTool.selection.resultId}:${resultTool.tool.id}`} tool={resultTool.tool}
          initialSource={resultTool.source} resultSelection={resultTool.selection}
          onClose={closeResultTool} pickReferences={pickToolAssets} onOpenSettings={() => setSettingsOpen(true)}
          onUsePrompt={setPrompt} onRefresh={session.refresh} drawerOpen={assetsOpen || settingsOpen} />}
      </main>}

      {skillLibrary && <CreateSkillLibrary view={skillLibrary} initialDraft={skillDraft} marketImport={marketSkillImport} skills={agent.skills}
        customSkills={agent.customSkills} onSave={agent.saveSkill} onDelete={agent.deleteSkill}
        onClose={() => setSkillLibrary(null)} onSelect={selectLibrarySkill} onCreateWithAgent={() => openAgentSkillView("agent")} />}

      {subjectLibraryOpen && !subjectDraft && <CreateSeedreamSubjectLibrary subjects={seedreamSubjects}
        onClose={() => setSubjectLibraryOpen(false)}
        onImport={setSeedreamSubjects}
        onEdit={subject => setSubjectDraft(subject ?? newSeedreamSubject())} />}
      {subjectDraft && <CreateSeedreamSubjectEditor subject={subjectDraft} pickingAssets={assetsOpen}
        cloudProvider={cloudProvider}
        cloudProviders={cloudProviders} onCloudProviderChange={selectCloudAssetProvider}
        onChange={setSubjectDraft} onClose={() => setSubjectDraft(null)}
        onUploaded={refreshAssetLists}
        onSaved={subjects => {
          setSeedreamSubjects(subjects);
          setSubjectDraft(null);
          if (page === "assets") setAssetTab("subjects");
        }}
        onAssets={() => {
          toolPicker.current = {
            kinds: ["image"], limit: 10 - subjectDraft.references.length,
            onPick: items => setSubjectDraft(current => {
              if (!current) return null;
              const references = [...current.references];
              const identities = new Set(references.map(item => JSON.stringify(referenceTargetOf(item))));
              for (const item of items) {
                if (references.length === 10) break;
                const identity = JSON.stringify(referenceTargetOf(item));
                if (identities.has(identity)) continue;
                identities.add(identity);
                references.push(item);
              }
              return { ...current, references };
            }),
          };
          if (subjectDraft.references.length === 10) {
            toolPicker.current = null;
            toast.error("主体最多可添加 10 张参考图。");
            return;
          }
          assets.setCategory("image");
          assets.setSource(cloudProvider ? "cloud" : "local");
          assets.setQuery("");
          setPickedAssets([]);
          setPicking(true);
          setAssetsOpen(true);
        }} />}

      <CreateAssetDrawer
        open={assetsOpen}
        onClose={() => {
          toolPicker.current = null;
          shortDramaAssetTarget.current = null;
          setAssetsOpen(false);
          setPicking(false);
          setPickedAssets([]);
        }}
        assets={assets.assets}
        loading={assets.loading}
        error={assets.error}
        total={assets.total}
        page={assets.page}
        hasMore={assets.hasMore}
        onPageChange={assets.setPage}
        source={assets.source}
        onSourceChange={source => {
          if (assets.source !== source) setPickedAssets([]);
          assets.setSource(source);
        }}
        category={assets.category}
        onCategoryChange={assets.setCategory}
        query={assets.query}
        onQueryChange={assets.setQuery}
        groups={assets.groups}
        groupId={assets.groupId}
        onGroupIdChange={assets.setGroupId}
        cloudAvailable={cloudProvider !== null}
        cloudProvider={cloudProvider}
        cloudProviders={cloudProviders}
        onUploadComplete={refreshAssetLists}
        onOpenSubjects={() => setSubjectLibraryOpen(true)}
        onCreateSubject={createSubjectFromAsset}
        onCloudProviderChange={selectCloudAssetProvider}
        picking={picking}
        pickedIds={pickedAssets.map(item => item.id)}
        onPick={onPick}
        onConfirmPick={confirmPick}
        confirmLabel={toolPicker.current?.confirmLabel}
        onUseAsReference={(asset) => {
          if (toolPicker.current) { onPick(asset); return; }
          if (!canReferenceCreateAsset(asset)) {
            toast.error("云端素材尚不可引用", { description: "请在素材就绪后重试。" });
            return;
          }
          if (page === "shortDrama") {
            shortDramaAssetTarget.current?.(referenceFromAsset(asset));
            return;
          }
          /*
           * 原站资产卡菜单里的「用作参考视频/图」：点了就直接成为参考素材，
           * 不必再回到挑选流程点一次「添加为参考」。
           */
          if (references.some(reference => reference.assetId === asset.id &&
            reference.providerConnectionId === asset.providerConnectionId)) {
            toast("这个素材已经在参考素材里了。");
            return;
          }
          setReferences([...references, referenceFromAsset(asset)]);
          toast.success("已作为参考素材", { description: "在浮坞的参考条里可以看到它。" });
        }}
      />

      {taskHistory ? <Suspense fallback={<DeferredDialogFallback id="generation-history-dialog"
        label="生成任务历史" onClose={() => setTaskHistory(null)} />}>
        <CreateHistoryDialog open initialTaskId={taskHistory.taskId ?? null} onClose={() => setTaskHistory(null)} />
      </Suspense> : null}
      {/* 供应商与模型配置：模型列表为空时用户无处可去，入口必须就在页面上。 */}
      {settingsOpen ? (
        <Suspense
          fallback={
            <DeferredDialogFallback
              id="generate-settings-dialog"
              label="供应商与模型设置"
              onClose={closeSettings}
            />
          }
        >
          <ProviderSettingsDialog
            open
            onClose={closeSettings}
            activeAssetProviderId={cloudProvider?.id ?? null}
            onAssetProviderChanged={selectCloudAssetProvider}
            onCatalogChanged={session.reloadModels}
          />
        </Suspense>
      ) : null}
      <button
        type="button"
        className="create-settings"
        data-short-drama={page === "shortDrama" || undefined}
        aria-label="供应商与模型设置"
        aria-haspopup="dialog"
        aria-expanded={settingsOpen}
        onClick={() => setSettingsOpen((open) => !open)}
      >
        {page === "shortDrama" ? <JimengIcon name="auto" /> : "设置"}
      </button>
    </div>
  );
}
