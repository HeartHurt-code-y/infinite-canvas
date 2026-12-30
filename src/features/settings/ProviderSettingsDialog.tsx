import { Icon } from "../../components/Icon";
import { Bell, Box, Info, LayoutGrid, Monitor, Puzzle, Settings as SettingsIcon, Sparkles } from "lucide-react";
import { ErrorAlert, type ErrorAlertNotice } from "../../components/ErrorAlert";
import {
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
  type FormEvent,
  type KeyboardEvent,
  type ReactNode,
} from "react";
import { createPortal } from "react-dom";
import {
  formatRawBackendError,
  frontendLog,
  assetLibraryClient,
  providerSettingsClient,
  tosStagingClient,
  type CloudAsset,
  type AssetLibraryClient,
  type GenerationOperation,
  type ProviderConnection,
  type ProviderSettingsClient,
  type ProviderTokenGroup,
  type RemoteModelOption,
  type TosStagingClient,
} from "../../lib/backend";
import { AboutSettingsPanel } from "./AboutSettingsPanel";
import { AssetLibraryTokenSettings } from "./AssetLibraryTokenSettings";
import { AgentSettingsPanel } from "./AgentSettingsPanel";
import { ProviderTokenGroupSettings } from "./ProviderTokenGroupSettings";
import { CanvasMcpSettings } from "./CanvasMcpSettings";
import { CanvasSettingsPanel } from "./CanvasSettingsPanel";
import { ComputerUseSettingsPanel } from "./ComputerUseSettingsPanel";
import { PluginExtensionsSettings } from "./PluginExtensionsSettings";
import { GeneralSettingsPanel } from "./GeneralSettingsPanel";
import { LocalComfyUiPanel } from "./LocalComfyUiPanel";
import { NotificationSettingsPanel } from "./NotificationSettingsPanel";
import { TosStagingSettings } from "./TosStagingSettings";
import { assetLibraryProviders } from "../../lib/assetLibrarySupport";
import { retiredModelReason } from "../../lib/canvasModelCapabilities";
import {
  ARK_ADAPTER_ID,
  ATLASCLOUD_ADAPTER_ID,
  ATLASCLOUD_BASE_URL,
  BAILIAN_ADAPTER_ID,
  DOUBAO_VOICE_ADAPTER_ID,
  ELEVENLABS_ADAPTER_ID,
  ELEVENLABS_BASE_URL,
  DOUBAO_VOICE_BASE_URL,
  GRSAI_ADAPTER_ID,
  FZY_ADAPTER_ID,
  FZY_BASE_URL,
  MOYU_ADAPTER_ID,
  MEDIAKIT_ADAPTER_ID,
  MEDIAKIT_BASE_URL,
  TOPAZ_ADAPTER_ID,
  TOPAZ_BASE_URL,
  assembleBailianBaseUrl,
  doubaoSamiCredentialRefs,
  GATEWAY_TTS_REQUEST_PROFILE,
  isArkAdapter,
  isBailianAdapter,
  isValidBailianWorkspaceId,
  parseBailianWorkspaceId,
  speechRequestProfile,
} from "../../lib/providerAdapters";
import { toast } from "../../lib/toast";

interface ProviderDraft {
  readonly id: string;
  readonly displayName: string;
  readonly baseUrl: string;
  readonly adapterId: string;
  readonly workspaceId: string;
}

/** 预置供应商连接模板：与后端 DEFAULT_PROVIDER_CONNECTIONS 保持一致。 */
interface ProviderPreset {
  readonly id: string;
  readonly displayName: string;
  readonly baseUrl: string;
  readonly adapterId: string;
}

const PROVIDER_PRESETS: readonly ProviderPreset[] = [
  { id: "elevenlabs", displayName: "ElevenLabs（配音／配乐／音效／音色）", baseUrl: ELEVENLABS_BASE_URL, adapterId: ELEVENLABS_ADAPTER_ID },
  { id: "topaz-labs", displayName: "Topaz Labs（图片／视频高清）", baseUrl: TOPAZ_BASE_URL, adapterId: TOPAZ_ADAPTER_ID },
  {
    id: "volcengine-mediakit",
    displayName: "火山 AI MediaKit（视频高清 / 去字幕 / 智能抠像）",
    baseUrl: MEDIAKIT_BASE_URL,
    adapterId: MEDIAKIT_ADAPTER_ID,
  },
  {
    id: "fzy-ai",
    displayName: "饭众烟 AI（图片与视频）",
    baseUrl: FZY_BASE_URL,
    adapterId: FZY_ADAPTER_ID,
  },
  {
    id: "doubao-voice",
    displayName: "火山豆包语音",
    baseUrl: DOUBAO_VOICE_BASE_URL,
    adapterId: DOUBAO_VOICE_ADAPTER_ID,
  },
  {
    id: "aliyun-bailian",
    displayName: "阿里云百炼",
    baseUrl: "",
    adapterId: BAILIAN_ADAPTER_ID,
  },
  {
    id: "volcengine-ark",
    displayName: "火山引擎",
    baseUrl: "https://ark.cn-beijing.volces.com/api/v3",
    adapterId: ARK_ADAPTER_ID,
  },
  {
    id: "rd-api",
    displayName: "RD API",
    // Seedance 2.5 RD 网关：上游就是文档声明的明文 HTTP 直连 IP（无域名、无 TLS），
    // 与文档保持一致。
    baseUrl: "http://101.34.211.152/",
    adapterId: MOYU_ADAPTER_ID,
  },
  {
    id: "grsai",
    displayName: "Grsai",
    // Grsai 图片生成 API（gpt-image-2 系列）：默认全球节点，国内可换
    // https://grsai.dakka.com.cn；没有模型目录与连接探测接口。
    baseUrl: "https://grsaiapi.com/",
    adapterId: GRSAI_ADAPTER_ID,
  },
  {
    id: "x6-ai",
    displayName: "X6.AI（Gemini 4 / 多模态）",
    // 统一大模型网关：模型目录与对话/多模态请求统一走 OpenAI 兼容 /v1/chat/completions
    //（含 `google/gemini-4-neon-default` 等型号，避免命中上游不稳定的 /v1beta 兼容层）。
    baseUrl: "https://api.x6.ai",
    adapterId: MOYU_ADAPTER_ID,
  },
  {
    id: "moyu-ai",
    displayName: "魔芋AI",
    baseUrl: "https://www.moyu.cn/",
    adapterId: MOYU_ADAPTER_ID,
  },
  {
    id: "overseas",
    displayName: "海外平台",
    baseUrl: "https://www.konjac.ai/v1",
    adapterId: MOYU_ADAPTER_ID,
  },
  {
    id: "sd20",
    displayName: "SD2.0",
    baseUrl: "https://47.94.250.161/",
    adapterId: MOYU_ADAPTER_ID,
  },
  {
    id: "maigateway",
    displayName: "MAIGateway",
    baseUrl: "https://mai.anquan.info/v1",
    adapterId: MOYU_ADAPTER_ID,
  },
  {
    id: "atlascloud",
    displayName: "Atlas Cloud",
    baseUrl: ATLASCLOUD_BASE_URL,
    adapterId: ATLASCLOUD_ADAPTER_ID,
  },
];

/** 新建连接时是否启用预置模板选择。 */
const CUSTOM_PRESET_ID = "__custom__";

const OPERATION_LABELS: Readonly<Record<GenerationOperation, string>> = {
  text_to_image: "文生图",
  image_to_image: "图生图",
  video_generation: "视频生成",
  text_generation: "文本生成",
  speech_generation: "语音生成",
};

const OPERATIONS_BY_TYPE = {
  image: ["text_to_image", "image_to_image"],
  video: ["video_generation"],
  text: ["text_generation"],
  speech: ["speech_generation"],
} satisfies Record<string, readonly GenerationOperation[]>;

type ModelType = keyof typeof OPERATIONS_BY_TYPE;
type ModelTypeFilter = "all" | ModelType;
type ModelAvailabilityFilter = "all" | "enabled" | "disabled";

function matchesModelType(model: RemoteModelOption, type: ModelType): boolean {
  return OPERATIONS_BY_TYPE[type].some((operation) => model.availableOperations.includes(operation));
}

const MODEL_AVAILABILITY_FILTERS = [
  { value: "all", label: "全部" },
  { value: "enabled", label: "已启用" },
  { value: "disabled", label: "未启用" },
] as const;

type BusyAction =
  | "loading-connections"
  | "restoring-models"
  | "saving-connection"
  | "fetching-models"
  | "changing-availability"
  | null;

const NEW_PROVIDER_ID = "__new_provider__";

function createProviderId(): string {
  const id = globalThis.crypto?.randomUUID?.();
  return id ? `provider-${id}` : `provider-${Date.now()}`;
}

function emptyProviderDraft(): ProviderDraft {
  return {
    id: createProviderId(),
    displayName: "公司接口",
    baseUrl: "",
    adapterId: MOYU_ADAPTER_ID,
    workspaceId: "",
  };
}

/** 应用预置模板到新建连接草稿（保持草稿 id 不变）。 */
function applyProviderPreset(draft: ProviderDraft, preset: ProviderPreset): ProviderDraft {
  const workspaceId = isBailianAdapter(preset.adapterId)
    ? parseBailianWorkspaceId(preset.baseUrl)
    : "";
  return {
    id: draft.id,
    displayName: preset.displayName,
    baseUrl: isBailianAdapter(preset.adapterId)
      ? assembleBailianBaseUrl(workspaceId)
      : preset.baseUrl,
    adapterId: preset.adapterId,
    workspaceId,
  };
}

function providerDraft(provider: ProviderConnection): ProviderDraft {
  const workspaceId = isBailianAdapter(provider.adapterId)
    ? parseBailianWorkspaceId(provider.baseUrl)
    : "";
  return {
    id: provider.id,
    displayName: provider.displayName,
    baseUrl: provider.baseUrl,
    adapterId: provider.adapterId,
    workspaceId,
  };
}

/** 用请求档案区分配音、配乐、音效与音色设计。 */
function speechModelNote(model: RemoteModelOption): string {
  const profile = speechRequestProfile(model.operationSchema);
  if (profile === "moyu_mureka_song_v1") return "音乐配乐 · Mureka 歌词生曲";
  if (profile === "atlascloud_music_v1") return "纯配乐 · Atlas Cloud";
  if (profile === "moyu_seed_audio_sfx_v1") return "音效生成 · 魔芋 Seed Audio";
  if (profile === "moyu_minimax_voice_design_v1") return "音色设计 · 魔芋 MiniMax";
  if (profile === "elevenlabs_music_v1") return "音乐配乐 · Eleven Music";
  if (profile === "elevenlabs_sfx_v1") return "音效生成 · ElevenLabs";
  if (profile === "elevenlabs_voice_design_v1") return "音色生成 · ElevenLabs";
  if (profile === "elevenlabs_speech_v1") return "配音旁白 · ElevenLabs";
  return profile === GATEWAY_TTS_REQUEST_PROFILE
    ? "语音合成 · 网关 /v1/tts/create"
    : "语音合成 · 豆包语音 V3";
}

export type GlobalSettingsSection =
  | "general"
  | "notifications"
  | "canvas"
  | "agent"
  | "plugins"
  | "models"
  | "computer"
  | "about";

const GLOBAL_SETTINGS_SECTIONS: readonly { readonly id: GlobalSettingsSection; readonly label: string; readonly group: string; readonly icon: ReactNode }[] = [
  { id: "general", label: "通用", group: "个人", icon: <SettingsIcon size={20} aria-hidden="true" /> },
  { id: "notifications", label: "通知", group: "个人", icon: <Bell size={20} aria-hidden="true" /> },
  { id: "canvas", label: "画布设置", group: "高级工具", icon: <LayoutGrid size={20} aria-hidden="true" /> },
  { id: "agent", label: "创作Agent", group: "高级工具", icon: <Sparkles size={20} aria-hidden="true" /> },
  { id: "plugins", label: "插件扩展", group: "高级工具", icon: <Puzzle size={20} aria-hidden="true" /> },
  { id: "models", label: "模型管理", group: "高级工具", icon: <Box size={20} aria-hidden="true" /> },
  { id: "computer", label: "操作电脑", group: "高级工具", icon: <Monitor size={20} aria-hidden="true" /> },
  { id: "about", label: "关于无限画布", group: "其他", icon: <Info size={20} aria-hidden="true" /> },
];

export function ProviderSettingsDialog({
  open,
  onClose,
  onCatalogChanged,
  initialSection,
  firstModelSetup = false,
  initialModelProviderId,
  initialAdapterId,
  activeAssetProviderId = null,
  onAssetProviderChanged = () => undefined,
  onAssetLibraryLoaded = () => undefined,
  onAssetLibraryLoading = () => undefined,
  onAssetLibraryLoadFailed = () => undefined,
  client = providerSettingsClient,
  assetClient = assetLibraryClient,
  tosClient = tosStagingClient,
}: {
  readonly open: boolean;
  readonly onClose: () => void;
  readonly onCatalogChanged: () => Promise<void> | void;
  readonly initialSection?: GlobalSettingsSection | undefined;
  readonly firstModelSetup?: boolean | undefined;
  readonly initialModelProviderId?: string | undefined;
  readonly initialAdapterId?: string | undefined;
  readonly activeAssetProviderId?: string | null;
  readonly onAssetProviderChanged?: (providerConnectionId: string) => void;
  readonly onAssetLibraryLoaded?: (
    providerConnectionId: string,
    assets: readonly CloudAsset[],
  ) => void;
  readonly onAssetLibraryLoading?: (providerConnectionId: string) => void;
  readonly onAssetLibraryLoadFailed?: (providerConnectionId: string, error: string) => void;
  readonly client?: ProviderSettingsClient;
  readonly assetClient?: AssetLibraryClient;
  readonly tosClient?: TosStagingClient;
}) {
  const dialogRef = useRef<HTMLElement | null>(null);
  const baseUrlRef = useRef<HTMLInputElement | null>(null);
  const apiKeyRef = useRef<HTMLInputElement | null>(null);
  const samiAppkeyRef = useRef<HTMLInputElement | null>(null);
  const samiTokenRef = useRef<HTMLInputElement | null>(null);
  const modelSearchRef = useRef<HTMLInputElement | null>(null);
  const bodyRef = useRef<HTMLDivElement | null>(null);
  const savedModelsRequestRef = useRef(0);
  const modelListScopeRef = useRef<{ providerId: string; tokenGroup: string | null } | null>(null);
  const apiKeyRequestRef = useRef(0);
  const apiKeyEditedRef = useRef(false);
  const initialAssetProviderId = useRef(activeAssetProviderId);
  const focusModelsOnOpen = useRef(initialModelProviderId !== undefined);
  const availabilityOnly = initialModelProviderId !== undefined;
  const initialCatalogTokenGroup = availabilityOnly ? null : "";
  const [settingsSection, setSettingsSection] = useState<GlobalSettingsSection>(() =>
    initialSection ??
    ((initialModelProviderId !== undefined || firstModelSetup || initialAdapterId !== undefined) ? "models" : "general"),
  );
  const [computerSubView, setComputerSubView] = useState<"overview" | "browser">("overview");
  const [providers, setProviders] = useState<ProviderConnection[]>([]);
  const [assetTokenProviderId, setAssetTokenProviderId] = useState<string | null>(
    activeAssetProviderId,
  );
  const [draft, setDraft] = useState<ProviderDraft>(() => emptyProviderDraft());
  const [remoteModels, setRemoteModels] = useState<RemoteModelOption[]>([]);
  const [modelSearch, setModelSearch] = useState("");
  const [modelTypeFilter, setModelTypeFilter] = useState<ModelTypeFilter>("all");
  const [availabilityFilter, setAvailabilityFilter] = useState<ModelAvailabilityFilter>("all");
  const [tokenGroupsByProvider, setTokenGroupsByProvider] = useState<Record<string, readonly ProviderTokenGroup[]>>({});
  const tokenGroups = tokenGroupsByProvider[draft.id] ?? [];
  // The empty string selects the connection's default API key.
  const [pullTokenGroup, setPullTokenGroup] = useState("");
  const pullTokenName = pullTokenGroup || "默认令牌";
  const [busyAction, setBusyAction] = useState<BusyAction>("loading-connections");
  // 存原始错误对象：摘要、展开与复制统一交给 ErrorAlert，界面不再自己拼 JSON。
  const [rawError, setRawError] = useState<ErrorAlertNotice | null>(null);
  const [successMessage, setSuccessMessage] = useState<string | null>(null);

  /**
   * 记录一次失败：原始 payload 只进日志，界面上交给 ErrorAlert 出人话摘要。
   *
   * 以前这里直接把 `formatRawBackendError` 的结果塞进 state，用户看到的是一坨
   * `{"details":null,"kind":"validation",…}`；现在调用点只负责递原始错误对象。
   */
  const showFailure = useCallback((error: unknown, label?: string) => {
    frontendLog("error", `[settings] ${label ?? "供应商设置操作失败"}：${formatRawBackendError(error)}`);
    setRawError({ label, error });
  }, []);

  // 已保存的模型从本地恢复。请求序号防止旧响应覆盖新选择。
  const restoreSavedModels = useCallback(
    async (providerId: string, tokenGroup: string | null) => {
      modelListScopeRef.current = { providerId, tokenGroup };
      const requestId = ++savedModelsRequestRef.current;
      setRemoteModels([]);
      setBusyAction("restoring-models");
      try {
        const models = await client.listSavedProviderModels(providerId, tokenGroup);
        if (requestId !== savedModelsRequestRef.current) return;
        setRemoteModels(models);
        setModelSearch("");
        setModelTypeFilter("all");
        setAvailabilityFilter("all");
      } catch (error: unknown) {
        if (requestId !== savedModelsRequestRef.current) return;
        showFailure(error);
      } finally {
        if (requestId === savedModelsRequestRef.current) setBusyAction(null);
      }
    },
    [client, showFailure],
  );

  // 重新打开设置 / 切换供应商时，把已保存的 API Key 明文回填到输入框，使其「持久化一直显露」。
  // 读取失败（如凭据不存在）则保持留空，沿用「留空则沿用已保存密钥」语义。请求序号防止
  // 快速切换时旧响应覆盖新选择。
  const loadApiKey = useCallback(
    async (provider: ProviderConnection) => {
      const requestId = ++apiKeyRequestRef.current;
      if (!provider.apiKeyRef) {
        if (apiKeyRef.current) apiKeyRef.current.value = "";
        return;
      }
      try {
        const secret = await client.getCredential(provider.apiKeyRef);
        if (requestId !== apiKeyRequestRef.current) return;
        if (!apiKeyEditedRef.current && apiKeyRef.current) apiKeyRef.current.value = secret ?? "";
      } catch {
        if (requestId !== apiKeyRequestRef.current) return;
        if (!apiKeyEditedRef.current && apiKeyRef.current) apiKeyRef.current.value = "";
      }
      if (provider.adapterId === DOUBAO_VOICE_ADAPTER_ID) {
        const refs = doubaoSamiCredentialRefs(provider.id);
        for (const [credentialRef, inputRef] of [
          [refs.appkey, samiAppkeyRef],
          [refs.token, samiTokenRef],
        ] as const) {
          try {
            const secret = await client.getCredential(credentialRef);
            if (requestId !== apiKeyRequestRef.current) return;
            if (inputRef.current) inputRef.current.value = secret ?? "";
          } catch {
            if (requestId !== apiKeyRequestRef.current) return;
            if (inputRef.current) inputRef.current.value = "";
          }
        }
      }
    },
    [client],
  );

  const handleTokenGroupsChanged = useCallback((
    providerId: string,
    groups: readonly ProviderTokenGroup[],
  ) => {
    setTokenGroupsByProvider((current) => ({ ...current, [providerId]: groups }));
  }, []);

  const handleTokenGroupKeyChanged = useCallback(async (providerId: string, removedGroup?: string) => {
    const scope = modelListScopeRef.current;
    if (scope?.providerId !== providerId) return;
    const removedSelectedGroup = scope.tokenGroup === removedGroup;
    if (removedSelectedGroup) setPullTokenGroup("");
    setSuccessMessage(null);
    await restoreSavedModels(providerId, removedSelectedGroup ? "" : scope.tokenGroup);
    try {
      await onCatalogChanged();
    } catch (error) {
      showFailure(error, "读取模型启用状态失败");
    }
  }, [onCatalogChanged, restoreSavedModels, showFailure]);

  const handleAssetProviderChanged = useCallback((providerConnectionId: string) => {
    setAssetTokenProviderId(providerConnectionId);
  }, []);

  useEffect(() => {
    if (!open) return;
    let active = true;
    setPullTokenGroup("");
    client
      .listProviderConnections()
      .then(async (connections) => {
        if (!active) return;
        setProviders(connections);
        const preferredConnection = connections.find((provider) => provider.adapterId === initialAdapterId);
        const preferredPreset = PROVIDER_PRESETS.find((preset) => preset.adapterId === initialAdapterId);
        if (preferredPreset && !preferredConnection) {
          setDraft(applyProviderPreset(emptyProviderDraft(), preferredPreset));
          return;
        }
        const initialProvider =
          connections.find((provider) => provider.id === initialModelProviderId) ??
          preferredConnection ??
          connections.find((provider) => provider.id === initialAssetProviderId.current) ??
          (initialModelProviderId === undefined ? undefined :
            connections.find((provider) => provider.enabled || provider.paused)) ??
          connections[0];
        setAssetTokenProviderId(initialProvider?.id ?? null);
        if (initialProvider) {
          setDraft(providerDraft(initialProvider));
          await restoreSavedModels(initialProvider.id, initialCatalogTokenGroup);
          await loadApiKey(initialProvider);
        }
      })
      .catch((error: unknown) => {
        if (active) showFailure(error);
      })
      .finally(() => {
        if (active) setBusyAction(null);
      });
    const animationFrame = window.requestAnimationFrame(() => baseUrlRef.current?.focus());
    return () => {
      active = false;
      savedModelsRequestRef.current += 1;
      window.cancelAnimationFrame(animationFrame);
    };
  }, [client, initialModelProviderId, initialAdapterId, initialCatalogTokenGroup, open, restoreSavedModels, loadApiKey, showFailure]);

  useEffect(() => {
    if (!open || !focusModelsOnOpen.current || busyAction !== null) return;
    focusModelsOnOpen.current = false;
    const search = modelSearchRef.current;
    const picker = search?.closest(".model-picker");
    const body = bodyRef.current;
    if (picker && body) body.scrollTop += picker.getBoundingClientRect().top - body.getBoundingClientRect().top;
    search?.focus({ preventScroll: true });
  }, [busyAction, open]);

  // 素材库令牌只对实现了云端素材库的连接有意义：RD API 这类网关没有素材库
  // 接口，令牌与素材请求都无从落地，因此不出现在这里（该连接仍可正常用于模型生成）。
  const assetTokenProviders = useMemo(() => assetLibraryProviders(providers), [providers]);
  // 当前选中的连接没有素材库时，退到第一条可用连接，而不是让整段配置变成空状态。
  const assetTokenProvider =
    assetTokenProviders.find((provider) => provider.id === assetTokenProviderId) ??
    assetTokenProviders[0] ??
    null;

  const modelsByAvailability = useMemo(() => ({
    all: remoteModels,
    enabled: remoteModels.filter((model) => model.enabled),
    disabled: remoteModels.filter((model) => !model.enabled),
  }), [remoteModels]);
  const modelsInFilter = modelsByAvailability[availabilityFilter];
  const visibleModels = useMemo(() => {
    const query = modelSearch.trim().toLocaleLowerCase();
    return modelsInFilter.filter((model) => {
      if (modelTypeFilter !== "all" && !matchesModelType(model, modelTypeFilter)) return false;
      return !query || `${model.displayName} ${model.id} ${model.ownedBy ?? ""}`
        .toLocaleLowerCase()
        .includes(query);
    });
  }, [modelSearch, modelTypeFilter, modelsInFilter]);

  const modelTypeCounts = useMemo(() => {
    const counts = { all: modelsInFilter.length, image: 0, video: 0, text: 0, speech: 0 };
    const types = Object.keys(OPERATIONS_BY_TYPE) as ModelType[];
    for (const model of modelsInFilter) {
      for (const type of types) {
        if (matchesModelType(model, type)) counts[type] += 1;
      }
    }
    return counts;
  }, [modelsInFilter]);

  if (!open) return null;

  const selectProvider = (providerId: string) => {
    apiKeyRequestRef.current += 1;
    apiKeyEditedRef.current = false;
    if (apiKeyRef.current) apiKeyRef.current.value = "";
    if (samiAppkeyRef.current) samiAppkeyRef.current.value = "";
    if (samiTokenRef.current) samiTokenRef.current.value = "";
    setRemoteModels([]);
    setModelSearch("");
    setModelTypeFilter("all");
    setAvailabilityFilter("all");
    setPullTokenGroup("");
    setRawError(null);
    setSuccessMessage(null);
    if (providerId === NEW_PROVIDER_ID) {
      modelListScopeRef.current = null;
      savedModelsRequestRef.current += 1;
      setDraft(emptyProviderDraft());
      setAssetTokenProviderId(null);
      if (apiKeyRef.current) apiKeyRef.current.value = "";
      return;
    }
    const provider = providers.find((candidate) => candidate.id === providerId);
    if (provider) {
      setDraft(providerDraft(provider));
      setAssetTokenProviderId(provider.id);
      onAssetProviderChanged(provider.id);
      void restoreSavedModels(provider.id, initialCatalogTokenGroup);
      void loadApiKey(provider);
    }
  };

  const selectedProvider = providers.find((provider) => provider.id === draft.id);
  const isNewProvider = !selectedProvider;
  const isVolcengineArkConnection = isArkAdapter(draft.adapterId);
  const isBailianConnection = isBailianAdapter(draft.adapterId);
  const isDoubaoVoiceConnection = draft.adapterId === DOUBAO_VOICE_ADAPTER_ID;
  const isMediaKitConnection = draft.adapterId === MEDIAKIT_ADAPTER_ID;
  const hasRemoteModelCatalog = draft.adapterId === MOYU_ADAPTER_ID || draft.adapterId === FZY_ADAPTER_ID
    || isVolcengineArkConnection || isBailianConnection;

  const selectPullTokenGroup = (group: string) => {
    setPullTokenGroup(group);
    setRawError(null);
    setSuccessMessage(null);
    if (selectedProvider) void restoreSavedModels(selectedProvider.id, group);
  };

  const changeModelAvailability = async (
    model: RemoteModelOption,
    enabled: boolean,
    tokenGroup = model.tokenGroup,
  ) => {
    if (!selectedProvider || busyAction !== null) return;
    const changedKey = tokenGroup !== model.tokenGroup;
    const label = changedKey ? "切换模型令牌" : enabled ? "启用模型" : "停用模型";
    setRawError(null);
    setBusyAction("changing-availability");
    try {
      const binding = await client.setProviderModelEnabled(selectedProvider.id, model, enabled, tokenGroup);
      setRemoteModels((current) => current.map((item) => item.id === model.id
        ? { ...item, modelDefinitionId: binding.modelDefinitionId, enabled: binding.enabled, tokenGroup: binding.tokenGroup }
        : item));
      await onCatalogChanged();
      toast.success(changedKey
        ? `${model.displayName} 已切换令牌，可手动启用`
        : `已${label} ${model.displayName}`);
      if (enabled !== model.enabled && availabilityFilter !== "all") {
        window.requestAnimationFrame(() => modelSearchRef.current?.focus({ preventScroll: true }));
      }
    } catch (error) {
      showFailure(error, `${label}失败`);
      window.requestAnimationFrame(() =>
        dialogRef.current?.querySelector(".error-alert")?.scrollIntoView({ block: "nearest" }),
      );
    } finally {
      setBusyAction(null);
    }
  };

  const changeProviderAvailability = async () => {
    if (!selectedProvider || busyAction !== null) return;
    const paused = !selectedProvider.paused;
    const label = paused ? "停用供应商" : "恢复供应商";
    setRawError(null);
    setBusyAction("changing-availability");
    try {
      await client.setGenerationPaused(selectedProvider.id, null, paused);
      setProviders((current) => current.map((provider) =>
        provider.id === selectedProvider.id ? { ...provider, paused, enabled: !paused } : provider,
      ));
      toast.success(`已${label} ${selectedProvider.displayName}`);
    } catch (error) {
      showFailure(error, `${label}失败`);
      window.requestAnimationFrame(() =>
        dialogRef.current?.querySelector(".error-alert")?.scrollIntoView({ block: "nearest" }),
      );
    } finally {
      setBusyAction(null);
    }
  };

  const providerAvailabilityAction = selectedProvider && (selectedProvider.enabled || selectedProvider.paused) ? (
    <button type="button" className="provider-availability-action"
      aria-disabled={busyAction !== null}
      onClick={() => { void changeProviderAvailability(); }}>
      {selectedProvider.paused ? "恢复供应商" : "停用供应商"}
    </button>
  ) : null;

  const validateConnectionDraft = (): { readonly apiKey: string } | null => {
    const existingProvider = providers.some((provider) => provider.id === draft.id);
    const apiKey = apiKeyEditedRef.current ? apiKeyRef.current?.value ?? "" : "";
    if (!draft.displayName.trim()) {
      setRawError({ error: "供应商名称不能为空。" });
      return null;
    }
    if (isBailianConnection) {
      if (!isValidBailianWorkspaceId(draft.workspaceId)) {
        setRawError({
          error:
            "请填写业务空间 ID。地址会按华北2（北京）拼接为 https://{业务空间ID}.cn-beijing.maas.aliyuncs.com。",
        });
        return null;
      }
    } else if (!draft.baseUrl.trim()) {
      setRawError({ error: "供应商名称和 Base URL 不能为空。完整地址会交给后端继续校验。" });
      return null;
    }
    // 火山引擎方舟连接通过素材库令牌（AK/SK JSON）鉴权，供应商级 API Key 允许留空。
    if (!existingProvider && !apiKey && !isVolcengineArkConnection) {
      setRawError({ error: "新供应商连接需要输入 API Key；保存后密钥只进入系统凭据管理器。" });
      return null;
    }
    return { apiKey };
  };

  const persistConnection = async (apiKey: string): Promise<ProviderConnection> => {
    const baseUrl = isBailianConnection
      ? assembleBailianBaseUrl(draft.workspaceId)
      : draft.baseUrl.trim();
    const provider = await client.upsertProviderConnection({
      id: draft.id,
      displayName: draft.displayName.trim(),
      adapterId: draft.adapterId,
      baseUrl,
      enabled: true,
    });
    if (apiKey) {
      await client.setCredential({ credentialRef: provider.apiKeyRef, secret: apiKey });
      if (apiKeyRef.current?.value === apiKey) apiKeyEditedRef.current = false;
    }
    if (provider.adapterId === DOUBAO_VOICE_ADAPTER_ID) {
      const refs = doubaoSamiCredentialRefs(provider.id);
      const appkey = samiAppkeyRef.current?.value.trim();
      const token = samiTokenRef.current?.value.trim();
      if (appkey) await client.setCredential({ credentialRef: refs.appkey, secret: appkey });
      if (token) await client.setCredential({ credentialRef: refs.token, secret: token });
    }
    setProviders((current) => {
      const withoutCurrent = current.filter((candidate) => candidate.id !== provider.id);
      return [...withoutCurrent, provider].sort((left, right) =>
        left.displayName.localeCompare(right.displayName, "zh-CN"),
      );
    });
    setDraft(providerDraft(provider));
    // 保存连接只更新配置，不切换工作区素材库。素材库仍随「供应商连接」下拉选择
    // 以及素材面板「素材库供应商」变更。
    setAssetTokenProviderId(provider.id);
    return provider;
  };

  const handleSaveConnection = async (event: FormEvent) => {
    event.preventDefault();
    setRawError(null);
    setSuccessMessage(null);
    const connectionInput = validateConnectionDraft();
    if (!connectionInput) return;

    setBusyAction("saving-connection");
    try {
      const provider = await persistConnection(connectionInput.apiKey);
      const scope = modelListScopeRef.current;
      await restoreSavedModels(provider.id, scope?.providerId === provider.id ? scope.tokenGroup : initialCatalogTokenGroup);
      await onCatalogChanged();
      setSuccessMessage(`已保存 ${provider.displayName} 的连接信息。`);
    } catch (error) {
      showFailure(error, "保存供应商连接失败");
    } finally {
      setBusyAction(null);
    }
  };

  const handleFetchModels = async () => {
    if (selectedProvider?.paused) return;
    setRawError(null);
    setSuccessMessage(null);
    const connectionInput = validateConnectionDraft();
    if (!connectionInput) return;

    const requestId = ++savedModelsRequestRef.current;
    modelListScopeRef.current = { providerId: draft.id, tokenGroup: pullTokenGroup };
    setRemoteModels([]);
    setBusyAction("fetching-models");
    try {
      const provider = await persistConnection(connectionInput.apiKey);
      if (requestId !== savedModelsRequestRef.current) return;
      const models = await client.fetchProviderModels(provider.id, pullTokenGroup || null);
      if (requestId !== savedModelsRequestRef.current) return;
      setRemoteModels(models);
      setModelSearch("");
      setModelTypeFilter("all");
      setAvailabilityFilter("all");
      setSuccessMessage(hasRemoteModelCatalog
        ? `使用「${pullTokenName}」从 ${provider.displayName} 拉取了 ${models.length} 个模型。`
        : `已加载 ${provider.displayName} 的 ${models.length} 个预置模型。`);
      window.requestAnimationFrame(() => modelSearchRef.current?.focus());
    } catch (error) {
      if (requestId === savedModelsRequestRef.current) showFailure(error, "拉取模型列表失败");
    } finally {
      if (requestId === savedModelsRequestRef.current) setBusyAction(null);
    }
  };

  const handleDialogKeyDown = (event: KeyboardEvent<HTMLElement>) => {
    if (event.key === "Escape" && !event.defaultPrevented && !event.nativeEvent.isComposing && event.keyCode !== 229) {
      event.preventDefault();
      onClose();
      return;
    }
    if (event.key !== "Tab") return;
    const focusable = Array.from(
      dialogRef.current?.querySelectorAll<HTMLElement>(
        "button:not(:disabled), input:not(:disabled), select:not(:disabled), [tabindex]:not([tabindex='-1'])",
      ) ?? [],
    );
    if (focusable.length === 0) return;
    const first = focusable[0];
    const last = focusable[focusable.length - 1];
    if (!first || !last) return;
    if (event.shiftKey && document.activeElement === first) {
      event.preventDefault();
      last.focus();
    } else if (!event.shiftKey && document.activeElement === last) {
      event.preventDefault();
      first.focus();
    }
  };

  return createPortal(
    <div className="settings-layer">
      <button
        type="button"
        className="settings-backdrop"
        aria-label="关闭全局设置"
        onClick={onClose}
      />
      <section
        id="global-settings-dialog"
        ref={dialogRef}
        className="settings-dialog"
        role="dialog"
        aria-modal="true"
        aria-labelledby="provider-settings-title"
        aria-busy={busyAction !== null}
        onKeyDown={handleDialogKeyDown}
      >
        <aside className="settings-dialog__sidebar">
          <nav aria-label="设置分类">
            {["个人", "高级工具", "其他"].map((group) => (
              <div className="settings-nav-group" key={group}>
                <p className="settings-nav-group-title">{group}</p>
                {GLOBAL_SETTINGS_SECTIONS.filter((entry) => entry.group === group).map((entry) => (
                  <button
                    key={entry.id}
                    type="button"
                    className={"settings-nav-item" + (settingsSection === entry.id ? " settings-nav-item--active" : "")}
                    aria-label={entry.label}
                    aria-current={settingsSection === entry.id ? "page" : undefined}
                    onClick={() => {
                      setSettingsSection(entry.id);
                      setComputerSubView("overview");
                    }}
                  >
                    <span className="settings-nav-icon" aria-hidden="true">{entry.icon}</span>
                    <span>{entry.label}</span>
                  </button>
                ))}
              </div>
            ))}
          </nav>
        </aside>
        <header className="settings-dialog__header">
          <div className="settings-dialog__header-copy">
            {settingsSection === "computer" && computerSubView === "browser" ? (
              <div className="settings-dialog__back-row">
                <button
                  type="button"
                  className="settings-dialog__back-btn"
                  aria-label="返回操作电脑"
                  onClick={() => setComputerSubView("overview")}
                >
                  <svg viewBox="0 0 24 24" aria-hidden="true">
                    <path d="M15 6L9 12L15 18" />
                  </svg>
                </button>
                <h1 id="provider-settings-title">浏览器权限</h1>
              </div>
            ) : (
              <>
                <h1 id="provider-settings-title">{GLOBAL_SETTINGS_SECTIONS.find((entry) => entry.id === settingsSection)?.label ?? "通用"}</h1>
                {settingsSection === "computer" ? (
                  <p className="settings-dialog__subtitle">让 Agent 在你的电脑上看屏幕、点鼠标、敲键盘，并使用你的 Chrome</p>
                ) : null}
              </>
            )}
          </div>
          <button
            type="button"
            className="settings-dialog__close"
            aria-label="关闭设置"
            onClick={onClose}
          >
            <Icon name="x" aria-hidden="true" size="lg" />
          </button>
        </header>

        {settingsSection === "models" ? (
        <div className="settings-dialog__body" ref={bodyRef}>
          <form
            className="provider-form"
            onSubmit={(event) => {
              void handleSaveConnection(event);
            }}
          >
            <div className="provider-form__heading">
              <span className="settings-step">01</span>
              <div>
                <strong>连接信息</strong>
                <p>同一个模型可以由多个供应商连接提供，每条连接使用独立地址和密钥。</p>
              </div>
            </div>
            <div className="provider-switcher">
              <label htmlFor="provider-connection-select">供应商连接</label>
              <div>
                <select
                  id="provider-connection-select"
                  value={
                    providers.some((provider) => provider.id === draft.id)
                      ? draft.id
                      : NEW_PROVIDER_ID
                  }
                  onChange={(event) => selectProvider(event.target.value)}
                  disabled={busyAction !== null}
                >
                  {providers.map((provider) => (
                    <option key={provider.id} value={provider.id}>
                      {provider.displayName}{provider.paused ? "（已停用）" : provider.enabled ? "" : "（未启用）"}
                    </option>
                  ))}
                  <option value={NEW_PROVIDER_ID}>新建连接</option>
                </select>
                <button type="button" disabled={busyAction !== null} onClick={() => selectProvider(NEW_PROVIDER_ID)}>
                  <Icon name="plus" aria-hidden="true" size="md" />
                  新建
                </button>
                {!availabilityOnly || remoteModels.length === 0 ? providerAvailabilityAction : null}
              </div>
              {selectedProvider?.paused ? (
                <small className="provider-availability-hint">供应商已停用。恢复后可继续使用原有模型和令牌。</small>
              ) : null}
            </div>

            <div className="provider-field-grid">
              {isNewProvider ? (
                <label className="provider-field--preset">
                  <span>预置模板</span>
                  <select
                    aria-label="预置模板"
                    value={CUSTOM_PRESET_ID}
                    onChange={(event) => {
                      if (event.target.value === CUSTOM_PRESET_ID) {
                        setDraft((current) => ({
                          ...emptyProviderDraft(),
                          id: current.id,
                        }));
                        return;
                      }
                      const preset = PROVIDER_PRESETS.find((p) => p.id === event.target.value);
                      if (preset) setDraft((current) => applyProviderPreset(current, preset));
                    }}
                    aria-describedby="preset-hint"
                  >
                    <option value={CUSTOM_PRESET_ID}>自定义（手动填写）</option>
                    {PROVIDER_PRESETS.map((preset) => (
                      <option key={preset.id} value={preset.id}>
                        {preset.displayName}
                      </option>
                    ))}
                  </select>
                  <small id="preset-hint">
                    选择预置模板会自动填入供应商名称与适配器。阿里云百炼需要填写业务空间
                    ID，地址按华北2（北京）拼接。
                  </small>
                </label>
              ) : null}
              <label>
                <span>供应商名称</span>
                <input
                  value={draft.displayName}
                  onChange={(event) =>
                    setDraft((current) => ({ ...current, displayName: event.target.value }))
                  }
                  autoComplete="organization"
                />
              </label>
              {isBailianConnection ? (
                <label className="provider-field--url">
                  <span>业务空间 ID</span>
                  <input
                    id="provider-workspace-id"
                    value={draft.workspaceId}
                    spellCheck={false}
                    autoComplete="off"
                    placeholder="llm-xxxxxxxx"
                    onChange={(event) => {
                      const workspaceId = event.target.value;
                      setDraft((current) => ({
                        ...current,
                        workspaceId,
                        baseUrl: assembleBailianBaseUrl(workspaceId),
                      }));
                    }}
                    aria-describedby="workspace-id-hint"
                  />
                  <small id="workspace-id-hint">
                    仅阿里云百炼需要。华北2（北京）完整地址：
                    {assembleBailianBaseUrl(draft.workspaceId || "{WorkspaceId}")}
                  </small>
                </label>
              ) : (
                <label className="provider-field--url">
                  <span>Base URL</span>
                  <input
                    ref={baseUrlRef}
                    value={draft.baseUrl}
                    inputMode="url"
                    spellCheck={false}
                    placeholder="https://api.company.com 或 …/v1"
                    readOnly={isDoubaoVoiceConnection}
                    onChange={(event) =>
                      setDraft((current) => ({ ...current, baseUrl: event.target.value }))
                    }
                    aria-describedby="base-url-hint"
                  />
                  <small id="base-url-hint">
                    {isDoubaoVoiceConnection
                      ? "豆包语音官方固定地址。独立于火山方舟模型推理接口。"
                      : isMediaKitConnection
                        ? "火山 AI MediaKit 地址；视频高清、去字幕和智能抠像使用专用接口。此服务独立于火山方舟。"
                      : "支持根地址和以 /v1 结尾的地址；模型从 /v1/models 拉取。"}
                  </small>
                </label>
              )}
              <label className="provider-field--key">
                <span>{isDoubaoVoiceConnection ? "豆包语音 API Key" : isMediaKitConnection ? "AI MediaKit API Key" : "API Key"}</span>
                <input
                  ref={apiKeyRef}
                  onChange={() => { apiKeyEditedRef.current = true; }}
                  type="text"
                  autoComplete="off"
                  spellCheck={false}
                  placeholder={
                    providers.some((provider) => provider.id === draft.id)
                      ? "留空则沿用已保存密钥"
                      : "输入该接口的 API Key"
                  }
                  aria-describedby="api-key-hint"
                />
                <small id="api-key-hint">
                  {isVolcengineArkConnection
                    ? "用于拉取模型目录的方舟 API Key（Bearer 令牌）；素材库鉴权在下方「素材库令牌」处分别填写 AK 和 SK。"
                    : isDoubaoVoiceConnection
                      ? "来自豆包语音新版控制台 API Key 管理。使用 X-Api-Key 鉴权；方舟 Ark Key 不能代替。"
                      : isBailianConnection
                        ? "阿里云百炼 API Key（Bearer）。须与业务空间同属华北2（北京）地域。"
                        : "只保存到系统凭据管理器（macOS 钥匙串 / Windows 凭据管理器），不写入数据库、画布或任务日志。"}
                  更换 Key 后，请重新启用使用该 Key 的模型。
                </small>
              </label>
              {isDoubaoVoiceConnection ? (
                <>
                  <label className="provider-field--key">
                    <span>歌词对齐 SAMI AppKey</span>
                    <input ref={samiAppkeyRef} type="text" autoComplete="off" spellCheck={false} />
                    <small>仅 MV 原唱歌词声学对齐使用；独立于豆包语音 API Key。</small>
                  </label>
                  <label className="provider-field--key">
                    <span>歌词对齐 SAMI Token</span>
                    <input ref={samiTokenRef} type="text" autoComplete="off" spellCheck={false} />
                    <small>从 SAMI 服务获取正式 Token；过期或未开通时对齐会阻断。</small>
                  </label>
                </>
              ) : null}
            </div>

            <div className="provider-form__actions">
              <button
                type="submit"
                className="provider-save-action"
                data-state={busyAction === "saving-connection" ? "loading" : undefined}
                disabled={busyAction !== null}
              >
                {busyAction === "saving-connection" ? (
                  <Icon name="circle-notch" aria-hidden="true" size="md" />
                ) : (
                  <Icon name="floppy-disk" aria-hidden="true" size="md" />
                )}
                {busyAction === "saving-connection" ? "正在保存…" : "保存连接"}
              </button>
              <div className="provider-pull-token">
                <span id="provider-pull-token-label">拉取令牌</span>
                <select
                  value={pullTokenGroup}
                  onChange={(event) => selectPullTokenGroup(event.target.value)}
                  disabled={busyAction !== null}
                  aria-labelledby="provider-pull-token-label"
                  aria-describedby="provider-pull-token-hint"
                >
                  <option value="">默认令牌</option>
                  {tokenGroups.map((group) => (
                    <option key={group.id} value={group.groupName}>{group.groupName}</option>
                  ))}
                </select>
                <small id="provider-pull-token-hint">
                  {hasRemoteModelCatalog ? "模型目录由当前所选令牌拉取。" : "此供应商提供预置模型，具体权限以调用结果为准。"}
                </small>
              </div>
              <button
                type="button"
                className="provider-fetch-action"
                data-state={busyAction === "fetching-models" ? "loading" : undefined}
                disabled={busyAction !== null || selectedProvider?.paused === true}
                onClick={() => {
                  void handleFetchModels();
                }}
              >
                {busyAction === "fetching-models" ? (
                  <Icon name="circle-notch" aria-hidden="true" size="md" />
                ) : (
                  <Icon name="magnifying-glass" aria-hidden="true" size="md" />
                )}
                {busyAction === "fetching-models" ? "正在拉取…" : "拉取模型"}
              </button>
            </div>
          </form>

          {rawError ? (
            <ErrorAlert
              error={rawError.error}
              label={rawError.label}
              hint="请检查上一步填写的内容后再试一次；展开完整报错可把诊断文本贴给开发者。"
            />
          ) : null}
          {successMessage ? (
            <p className="settings-success" role="status">
              <Icon name="check-circle" aria-hidden="true" size="md" />
              {successMessage}
            </p>
          ) : null}

          <AssetLibraryTokenSettings
            provider={assetTokenProvider}
            providers={assetTokenProviders}
            onProviderChanged={handleAssetProviderChanged}
            credentialClient={client}
            libraryClient={assetClient}
            onAssetsLoaded={onAssetLibraryLoaded}
            onPullStarted={onAssetLibraryLoading}
            onPullFailed={onAssetLibraryLoadFailed}
          />

          <ProviderTokenGroupSettings
            provider={providers.find((provider) => provider.id === assetTokenProviderId) ?? null}
            providers={providers}
            onProviderChanged={handleAssetProviderChanged}
            client={client}
            credentialClient={client}
            onTokenGroupsChanged={handleTokenGroupsChanged}
            onKeyChanged={handleTokenGroupKeyChanged}
          />

          {remoteModels.length > 0 ? (
            <section className="model-picker" data-availability-only={availabilityOnly || undefined} aria-labelledby="model-picker-title">
              <div className="model-picker__header">
                <div>
                  <span className="settings-step">02</span>
                  <h3 id="model-picker-title">{availabilityOnly && selectedProvider ? `管理模型 · ${selectedProvider.displayName}` : "管理模型"}</h3>
                  <p>
                    {selectedProvider?.paused
                      ? "供应商已停用。恢复后可继续使用原有模型和令牌。"
                      : "模型用途自动识别。请逐个启用需要的模型，开关即时保存。"}
                  </p>
                </div>
                {availabilityOnly ? providerAvailabilityAction : null}
              </div>

              <div className="model-availability-filter model-type-filter" role="group" aria-label="模型启用状态">
                {MODEL_AVAILABILITY_FILTERS.map(({ value, label }) => (
                  <button key={value} type="button" aria-pressed={availabilityFilter === value}
                    onClick={() => setAvailabilityFilter(value)}>
                    {label}<span>{modelsByAvailability[value].length}</span>
                  </button>
                ))}
              </div>
              <div className="model-picker__toolbar">
                <div className="model-type-filter" role="group" aria-label="按模型类型筛选">
                  <button
                    type="button"
                    aria-label={`全部模型，${modelTypeCounts.all} 个`}
                    aria-pressed={modelTypeFilter === "all"}
                    onClick={() => setModelTypeFilter("all")}
                  >
                    全部
                    <span aria-hidden="true">{modelTypeCounts.all}</span>
                  </button>
                  <button
                    type="button"
                    aria-label={`文本模型，${modelTypeCounts.text} 个`}
                    aria-pressed={modelTypeFilter === "text"}
                    onClick={() => setModelTypeFilter("text")}
                  >
                    <Icon name="text-aa" aria-hidden="true" size="sm" />
                    文本
                    <span aria-hidden="true">{modelTypeCounts.text}</span>
                  </button>
                  <button
                    type="button"
                    aria-label={`图片模型，${modelTypeCounts.image} 个`}
                    aria-pressed={modelTypeFilter === "image"}
                    onClick={() => setModelTypeFilter("image")}
                  >
                    <Icon name="image-square" aria-hidden="true" size="sm" />
                    图片
                    <span aria-hidden="true">{modelTypeCounts.image}</span>
                  </button>
                  <button
                    type="button"
                    aria-label={`视频模型，${modelTypeCounts.video} 个`}
                    aria-pressed={modelTypeFilter === "video"}
                    onClick={() => setModelTypeFilter("video")}
                  >
                    <Icon name="video-camera" aria-hidden="true" size="sm" />
                    视频
                    <span aria-hidden="true">{modelTypeCounts.video}</span>
                  </button>
                  <button
                    type="button"
                    aria-label={`语音模型，${modelTypeCounts.speech} 个`}
                    aria-pressed={modelTypeFilter === "speech"}
                    onClick={() => setModelTypeFilter("speech")}
                  >
                    语音
                    <span aria-hidden="true">{modelTypeCounts.speech}</span>
                  </button>
                </div>
                <label className="model-search">
                  <Icon name="magnifying-glass" aria-hidden="true" size="md" />
                  <span className="sr-only">搜索模型</span>
                  <input
                    ref={modelSearchRef}
                    type="search"
                    value={modelSearch}
                    placeholder="搜索模型名称或 ID"
                    onChange={(event) => setModelSearch(event.target.value)}
                  />
                </label>
              </div>

              <div className="model-list" aria-label="模型列表">
                {visibleModels.length > 0 ? (
                  visibleModels.map((model) => {
                    const canEnable = model.availableOperations.length > 0;
                    const retiredReason = retiredModelReason(selectedProvider?.adapterId ?? draft.adapterId, model.id);
                    const unavailableReason = retiredReason ?? "暂未识别可用能力";
                    const usage = model.availableOperations.map((operation) => operation === "speech_generation"
                      ? speechModelNote(model)
                      : OPERATION_LABELS[operation]).join(" · ");
                    return (
                      <article className="model-option" key={model.id}>
                        <div className="model-option__identity">
                          <strong>{model.displayName}</strong>
                          {model.id !== model.displayName ? <code>{model.id}</code> : null}
                          <span>{usage || unavailableReason}</span>
                        </div>
                        <div className="model-option__availability">
                          <button
                            type="button"
                            role="switch"
                            aria-label={`启用模型 ${model.displayName}`}
                            aria-checked={model.enabled}
                            aria-disabled={busyAction !== null || (!model.enabled && !canEnable)}
                            aria-description={canEnable ? undefined : unavailableReason}
                            onClick={() => {
                              if (model.enabled || canEnable) void changeModelAvailability(model, !model.enabled);
                            }}
                          >
                            {model.enabled ? "已启用" : "未启用"}
                          </button>
                        </div>
                        {!availabilityOnly && tokenGroups.length > 0 ? (
                          <label className="model-option__token">
                            <span>调用令牌</span>
                            <select
                              value={model.tokenGroup ?? ""}
                                disabled={busyAction !== null || retiredReason !== undefined}
                              aria-label={`${model.displayName}的调用令牌`}
                              onChange={(event) => {
                                void changeModelAvailability(model, false, event.target.value || null);
                              }}
                            >
                              <option value="">默认令牌</option>
                              {tokenGroups.map((group) => (
                                <option key={group.id} value={group.groupName}>{group.groupName}</option>
                              ))}
                            </select>
                          </label>
                        ) : null}
                      </article>
                    );
                  })
                ) : (
                  <div className="model-list__empty">
                    <Icon name="magnifying-glass" aria-hidden="true" size="xl" />
                    <strong>{!modelSearch.trim() && modelsInFilter.length === 0 && availabilityFilter === "enabled"
                      ? "暂无已启用的模型" : "没有匹配的模型"}</strong>
                    <span>
                      {modelSearch.trim()
                        ? "尝试缩短名称或直接搜索模型 ID。"
                        : "可以切换筛选条件或拉取最新模型。"}
                    </span>
                  </div>
                )}
              </div>

            </section>
          ) : busyAction == null ? (
            <div className="model-picker-placeholder">
              <span className="settings-step">02</span>
              <strong>模型会显示在这里</strong>
              <p>拉取模型后，可以启用你需要的模型。</p>
            </div>
          ) : null}

          <LocalComfyUiPanel />
          <TosStagingSettings client={tosClient} />
          <CanvasMcpSettings />
        </div>
        ) : settingsSection === "general" ? (
          <GeneralSettingsPanel />
        ) : settingsSection === "notifications" ? (
          <NotificationSettingsPanel />
        ) : settingsSection === "canvas" ? (
          <CanvasSettingsPanel />
        ) : settingsSection === "agent" ? (
          <AgentSettingsPanel />
        ) : settingsSection === "plugins" ? (
          <PluginExtensionsSettings />
        ) : settingsSection === "computer" ? (
          <ComputerUseSettingsPanel
            browserView={computerSubView === "browser"}
            onBrowserViewChange={(open) => setComputerSubView(open ? "browser" : "overview")}
          />
        ) : (
          <AboutSettingsPanel />
        )}
      </section>
    </div>,
    document.body,
  );
}
