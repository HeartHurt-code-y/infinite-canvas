import { convertFileSrc } from "@tauri-apps/api/core";
import * as v from "valibot";
import { ensureUploadConsent } from "./uploadConsent";
import type { SeedanceTaskMode } from "./seedanceTasks";
// 跨语言契约类型由 bun run codegen 使用 ts-rs 从 src-tauri 的 Rust 类型生成。
// 手写 union 一律不再维护；需要前端独有变体时在本地联合里显式扩展（见 StagingStatus）。
import type { GenerationOperation } from "./bindings/GenerationOperation";
import type { GenerationTaskStatus } from "./bindings/GenerationTaskStatus";
import type { QueryHealth } from "./bindings/QueryHealth";
import type { SaveStatus } from "./bindings/SaveStatus";
import type { CloudAssetStatus } from "./bindings/CloudAssetStatus";
import type { MediaType } from "./bindings/MediaType";
import type { PromptSegment } from "./bindings/PromptSegment";
import type { RemoteVideoTaskStatus } from "./bindings/RemoteVideoTaskStatus";
import type { VideoDownloadStatus } from "./bindings/VideoDownloadStatus";
import type { VideoDownloaderEngineState } from "./bindings/VideoDownloaderEngineState";
import type { VideoDownloadQualityMode } from "./bindings/VideoDownloadQualityMode";
import type { VideoDownloadCredentialSource } from "./bindings/VideoDownloadCredentialSource";
import type { VideoCookieBrowser as VideoDownloaderCookieBrowser } from "./bindings/VideoCookieBrowser";
import type { VideoFrameExtractionStatus } from "./bindings/VideoFrameExtractionStatus";

import {
  formatRawBackendError,
  frontendLog,
  invokeDesktop,
  invokeDesktopVoid,
  isDesktopRuntime,
  notifyDesktop,
  subscribeBackendEvent,
} from "./ipc";
// 错误文本的还原规则收敛在 errorFormat：后端摘要与素材库摘要共用同一套判断，
// 免得同一段 JSON 在两个地方被解读成两种样子。
import {
  errorPayloadFromText,
  looksLikeSerializedError,
  providerResponseErrorMessage,
  textModelResponseErrorMessage,
  seedanceReferenceVideoDurationMessage,
} from "./errorFormat";

// IPC 收口在 ./ipc：invoke/listen 只在那里出现。这里 re-export 公共守卫与
// 错误类型，保持既有 `from "./backend"` 导入路径稳定。
export { isDesktopRuntime, frontendLog, formatRawBackendError, BackendContractError } from "./ipc";
export type { BackendContractIssue, FrontendLogLevel } from "./ipc";

import {
  assetGroupSchema,
  assetGroupsSchema,
  canvasDocumentRecordSchema,
  canvasDocumentSummariesSchema,
  assetStatusObservationSchema,
  cloudAssetKindTotalsSchema,
  cloudAssetsSchema,
  connectivityTestResultSchema,
  generationCreatedEventSchema,
  generationResultReadyEventSchema,
  generationResultRecordSchema,
  generationResultSavedEventSchema,
  generationResultSaveProgressEventSchema,
  generationPollingStoppedEventSchema,
  generationRetryEventSchema,
  generationRetryExhaustedEventSchema,
  generationStateChangedEventSchema,
  generationTextDeltaEventSchema,
  generationTaskDetailSchema,
  generationTaskProgressSchema,
  generationTaskPageSchema,
  localAssetPageSchema,
  localBase64AssetGroupSchema,
  localBase64AssetGroupsSchema,
  localBase64AssetPageSchema,
  generationModelCatalogSchema,
  numberSchema,
  localBase64AssetRecordSchema,
  modelDefinitionsSchema,
  nullableMediaThumbnailSchema,
  nullableStringSchema,
  nullableTosStagingConfigSchema,
  optimizedPromptResultSchema,
  providerConnectionSchema,
  providerConnectionsSchema,
  providerModelBindingSchema,
  providerModelBindingsSchema,
  providerTokenGroupSchema,
  providerTokenGroupsSchema,
  remoteModelOptionsSchema,
  realPersonAuthLinkSchema,
  realPersonGroupsSchema,
  remoteVideoTaskPageSchema,
  saveExistingAssetResultSchema,
  assetImportOutputRecordsSchema,
  nullableImportedAssetSourceSchema,
  stagingJobRecordSchema,
  stagingStateChangedEventSchema,
  cacheStatusSchema,
  diagnosticExportResultSchema,
  generalSettingsSchema,
  mainWindowCloseActionSchema,
  stringSchema,
  translateCanvasTextResultSchema,
  tosBucketPullSummarySchema,
  workspaceUiPrefsSchema,
  videoDownloaderEngineStatusSchema,
  videoDownloadJobRecordSchema,
  videoFrameExtractionJobRecordSchema,
} from "./backendSchemas";

export type { GenerationOperation };

/**
 * Canonical, provider-neutral operation schema persisted with a model definition.
 * The Rust backend validates the JSON before using it to construct a request; the
 * frontend keeps it as JSON so providers can add parameter fields without a release.
 */
export type ModelOperationSchema = Readonly<Record<string, unknown>>;

export interface ProviderConnection {
  readonly id: string;
  readonly displayName: string;
  readonly adapterId: string;
  readonly baseUrl: string;
  readonly apiKeyRef: string;
  readonly enabled: boolean;
  readonly paused?: boolean | undefined;
  readonly createdAt: number;
  readonly updatedAt: number;
}

export interface ModelDefinition {
  readonly id: string;
  readonly displayName: string;
  readonly remoteModelId: string | null;
  readonly operations: Record<string, unknown>;
  readonly createdAt: number;
  readonly updatedAt: number;
}

export interface ProviderModelBinding {
  readonly providerConnectionId: string;
  readonly modelDefinitionId: string;
  readonly enabledOperations: readonly GenerationOperation[];
  readonly remoteModelId: string | null;
  readonly enabled: boolean;
  readonly paused?: boolean | undefined;
  /** 调用该模型使用的令牌分组；null = 供应商默认令牌（主 API Key）。 */
  readonly tokenGroup: string | null;
  readonly createdAt: number;
  readonly updatedAt: number;
}

/** 供应商连接下的令牌分组：同一供应商内按令牌区分模型，各组持独立密钥。 */
export interface ProviderTokenGroup {
  readonly id: string;
  readonly providerConnectionId: string;
  readonly groupName: string;
  readonly credentialRef: string;
  readonly enabled: boolean;
  readonly createdAt: number;
  readonly updatedAt: number;
}

export interface RemoteModelOption {
  readonly id: string;
  readonly modelDefinitionId: string;
  readonly displayName: string;
  readonly ownedBy: string | null;
  readonly enabled: boolean;
  readonly availableOperations: readonly GenerationOperation[];
  readonly operationSchema: ModelOperationSchema;
  /** 该模型应使用的令牌分组；null = 供应商默认令牌。 */
  readonly tokenGroup: string | null;
}

/**
 * 创作台模型目录项。
 *
 * 服务端一次性下发「模型 + 该模型声明的参数能力表」：参数范围与枚举来自
 * 服务端声明，客户端只按声明渲染，不按模型名自行推断。
 */
export interface GenerationModelCatalogEntry {
  readonly providerConnectionId: string;
  readonly providerDisplayName: string;
  readonly modelDefinitionId: string;
  readonly remoteModelId: string;
  readonly displayName: string;
  readonly operations: readonly GenerationOperation[];
  readonly operationSchema: ModelOperationSchema;
}

/**
 * 创作台模型目录。
 *
 * 一次 IPC 拿齐供应商、模型与参数能力表；相比前端分三次查询再拼装，
 * 少两轮往返，也避免两端拼装规则漂移。
 */
export async function loadGenerationModelCatalog(): Promise<GenerationModelCatalogEntry[]> {
  return invokeDesktop("list_generation_models", generationModelCatalogSchema);
}

/**
 * 模型定义 ID 的规范作用域格式，与后端 provider_scoped_model_definition_id 保持一致：
 * `remote::{provider_connection_id}::{remote_model_id}`。
 * 画布内置工具与保存的模型配置共用此格式。
 */
export function providerScopedModelDefinitionId(
  providerConnectionId: string,
  remoteModelId: string,
): string {
  return `remote::${providerConnectionId}::${remoteModelId}`;
}

/**
 * 连通性测试的统一结果：ok 表示请求到达服务端并通过鉴权。
 * 失败时 reason 提供机器可读类别，detail 是服务端/网络错误的原始摘要，
 * 由 describeConnectivityTest 生成本地化提示。
 */
export interface ConnectivityTestResult {
  readonly ok: boolean;
  readonly httpStatus: number | null;
  readonly elapsedMs: number;
  readonly reason: string | null;
  readonly detail: string | null;
}

/** 把连通性测试结果翻译为面向用户的中文提示，subject 如「供应商 xxx」或「对象存储」。 */
export function describeConnectivityTest(result: ConnectivityTestResult, subject: string): string {
  const elapsed = result.elapsedMs > 0 ? `，耗时 ${result.elapsedMs}ms` : "";
  if (result.ok) {
    return `${subject}连通性测试通过${elapsed}。`;
  }
  if (result.reason === "generation-only-api") {
    return `${subject}连接已保存。${result.detail ?? "首次真实生成时验证凭据与权限。"}`;
  }
  const status = result.httpStatus != null ? `（HTTP ${result.httpStatus}）` : "";
  const reason = (() => {
    switch (result.reason) {
      case "auth-rejected":
        return "凭据被拒绝，请检查密钥是否正确";
      case "bucket-not-found":
        return "桶不存在，请检查桶名和地域";
      case "redirected":
        return "请求被重定向，请确认 Endpoint、地域与桶名是否与火山引擎控制台完全一致（预签名请求不会自动跟随重定向）";
      case "network-error":
        return "网络请求失败，请检查网络连接和服务地址";
      case "not-configured":
        return "配置不完整";
      case "credential-error":
        return "读取已保存凭据失败";
      case "http-error":
        return "服务返回了错误状态";
      case null:
        return "测试失败";
      default:
        return "测试失败";
    }
  })();
  const detail = result.detail ? `（${result.detail}）` : "";
  return `${subject}连通性测试失败${status}：${reason}${detail}`;
}

export interface ConfiguredModel {
  readonly definitionId: string;
  readonly remoteModelId: string;
  readonly displayName: string;
  readonly operations: readonly GenerationOperation[];
  readonly operationSchema: ModelOperationSchema;
}

export interface ProviderCatalogEntry {
  readonly provider: ProviderConnection;
  readonly models: readonly ConfiguredModel[];
  readonly pausedModels?: readonly Pick<ConfiguredModel, "definitionId" | "displayName">[];
}

export interface ProviderSettingsClient {
  listProviderConnections(this: void): Promise<ProviderConnection[]>;
  upsertProviderConnection(
    this: void,
    command: {
      readonly id: string;
      readonly displayName: string;
      /** 适配器方言：`moyu_v1`（魔芋 OpenAI 兼容）或 `volcengine_ark_v1`（火山引擎方舟 OpenAPI）。 */
      readonly adapterId: string;
      readonly baseUrl: string;
      readonly enabled: boolean;
    },
  ): Promise<ProviderConnection>;
  setCredential(
    this: void,
    command: {
      readonly credentialRef: string;
      readonly secret: string;
    },
  ): Promise<void>;
  /** 按引用名回读已保存的凭据明文，供设置界面重新打开时明文回填（用户要求持久化可见）。 */
  getCredential(this: void, credentialRef: string): Promise<string>;
  fetchProviderModels(
    this: void,
    providerConnectionId: string,
    tokenGroup?: string | null,
  ): Promise<RemoteModelOption[]>;
  listSavedProviderModels(
    this: void,
    providerConnectionId: string,
    catalogTokenGroup?: string | null,
  ): Promise<RemoteModelOption[]>;
  setGenerationPaused(
    this: void,
    providerConnectionId: string,
    modelDefinitionId: string | null,
    paused: boolean,
  ): Promise<void>;
  testConnection(
    this: void,
    providerConnectionId: string,
    tokenGroup?: string | null,
  ): Promise<ConnectivityTestResult>;
  setProviderModelEnabled(
    this: void,
    providerConnectionId: string,
    model: RemoteModelOption,
    enabled: boolean,
    tokenGroup?: string | null,
  ): Promise<ProviderModelBinding>;
  listProviderTokenGroups(this: void, providerConnectionId: string): Promise<ProviderTokenGroup[]>;
  upsertProviderTokenGroup(
    this: void,
    command: {
      readonly providerConnectionId: string;
      readonly groupName: string;
      readonly enabled: boolean;
      readonly secret?: string | null;
    },
  ): Promise<ProviderTokenGroup>;
  deleteProviderTokenGroup(
    this: void,
    providerConnectionId: string,
    groupName: string,
  ): Promise<void>;
}

const providerCatalogChanged = "provider-catalog:changed";

export const providerSettingsClient: ProviderSettingsClient = {
  listProviderConnections: () =>
    invokeDesktop("list_provider_connections", providerConnectionsSchema),
  upsertProviderConnection: async (command) => {
    const provider = await invokeDesktop("upsert_provider_connection", providerConnectionSchema, { command });
    await notifyDesktop(providerCatalogChanged, provider.id);
    return provider;
  },
  setCredential: (command) => invokeDesktopVoid("set_credential", { command }),
  getCredential: (credentialRef) =>
    invokeDesktop("get_credential", stringSchema, { credentialRef }),
  fetchProviderModels: (providerConnectionId, tokenGroup = null) =>
    invokeDesktop("fetch_provider_models", remoteModelOptionsSchema, {
      providerConnectionId,
      tokenGroup,
    }),
  listSavedProviderModels: (providerConnectionId, catalogTokenGroup = null) =>
    invokeDesktop("list_saved_provider_models", remoteModelOptionsSchema, {
      providerConnectionId,
      catalogTokenGroup,
    }),
  setGenerationPaused: async (providerConnectionId, modelDefinitionId, paused) => {
    await invokeDesktopVoid("set_generation_paused", { providerConnectionId, modelDefinitionId, paused });
    await notifyDesktop(providerCatalogChanged, providerConnectionId);
  },
  testConnection: (providerConnectionId, tokenGroup = null) =>
    invokeDesktop("test_provider_connection", connectivityTestResultSchema, {
      providerConnectionId,
      tokenGroup,
    }),
  setProviderModelEnabled: async (providerConnectionId, model, enabled, tokenGroup = model.tokenGroup) => {
    const binding = await invokeDesktop("set_provider_model_enabled", providerModelBindingSchema, {
      command: {
        providerConnectionId,
        remoteModelId: model.id,
        displayName: model.displayName,
        operationSchema: model.operationSchema,
        enabled,
        tokenGroup,
      },
    });
    await notifyDesktop(providerCatalogChanged, providerConnectionId);
    return binding;
  },
  listProviderTokenGroups: (providerConnectionId) =>
    invokeDesktop("list_provider_token_groups", providerTokenGroupsSchema, {
      providerConnectionId,
    }),
  upsertProviderTokenGroup: (command) =>
    invokeDesktop("upsert_provider_token_group", providerTokenGroupSchema, { command }),
  deleteProviderTokenGroup: (providerConnectionId, groupName) =>
    invokeDesktopVoid("delete_provider_token_group", {
      command: { providerConnectionId, groupName },
    }),
};

export function subscribeProviderCatalogChanged(onChange: () => void): () => void {
  return subscribeBackendEvent(providerCatalogChanged, stringSchema, onChange);
}

export async function loadProviderCatalog(): Promise<ProviderCatalogEntry[]> {
  const [providers, available, bindings] = await Promise.all([
    providerSettingsClient.listProviderConnections(),
    loadGenerationModelCatalog(),
    invokeDesktop("list_provider_model_bindings", providerModelBindingsSchema, {
      providerConnectionId: null,
    }),
  ]);
  const pausedProviders = new Set(providers.filter(provider => provider.paused).map(provider => provider.id));
  const paused = bindings.filter(binding => binding.paused ||
    binding.enabled && pausedProviders.has(binding.providerConnectionId));
  // Only suspended selections need definitions that are absent from the generation catalog.
  const definitions = paused.length ? await invokeDesktop("list_model_definitions", modelDefinitionsSchema) : [];
  const definitionById = new Map(definitions.map((definition) => [definition.id, definition]));

  return providers.map((provider) => ({
    provider,
    pausedModels: paused.flatMap((binding) => {
      if (binding.providerConnectionId !== provider.id) return [];
      const definition = definitionById.get(binding.modelDefinitionId);
      return definition ? [{ definitionId: definition.id, displayName: definition.displayName }] : [];
    }),
    models: provider.enabled && !provider.paused ? available.flatMap(model =>
      model.providerConnectionId === provider.id ? [{
        definitionId: model.modelDefinitionId,
        remoteModelId: model.remoteModelId,
        displayName: model.displayName,
        operations: model.operations,
        operationSchema: model.operationSchema,
      }] : []) : [],
  }));
}

/**
 * 手动触发恢复单个生成结果的本地保存（图片/视频均可）。
 * 仅对 saveStatus 为 failed/interrupted/local_missing/conflict 的结果生效；
 * 内部复用后端恢复流程（含指数退避重试下载 + 校验 + 原子落盘）。
 */
export async function resumeGenerationResult(command: {
  readonly taskId: string;
  readonly resultIndex: number;
}): Promise<GenerationResultRecord> {
  return invokeDesktop("resume_generation_result", generationResultRecordSchema, { command });
}

export function verifyLocalGenerationResult(result: { readonly taskId: string; readonly resultIndex: number }) {
  return invokeDesktop("verify_local_result", generationResultRecordSchema, result);
}

export interface TosStagingConfig {
  readonly region: string;
  readonly endpoint: string;
  readonly bucket: string;
  readonly credentialRef: string | null;
  readonly objectPrefix: string;
  readonly enabled: boolean;
}

export interface WorkspaceUiPrefs {
  readonly activeAssetProviderId: string | null;
  readonly assetLibrarySource: "cloud" | "local" | null;
  /**
   * 创作台默认创作类型（image / video / text / speech）。
   *
   * 可选字段：保存时省略表示「不改这一项」，服务端按非空才覆盖来合并。
   */
  readonly creationMode?: string | null;
  /** 创作台默认模型（模型定义 ID）；省略表示不改这一项。 */
  readonly creationModelDefinitionId?: string | null;
}

import type { StagingStatus as BackendStagingStatus } from "./bindings/StagingStatus";
// 仅前端占位 "preparing"：文件已选定、startUpload 尚未返回 jobId 前的等待期状态，
// 后端任务记录不会出现该值；其余 11 个状态由 ts-rs 从 Rust 枚举生成。
export type StagingStatus = "preparing" | BackendStagingStatus;

export interface StagingAssetImportTarget {
  readonly providerConnectionId: string;
  readonly name: string | null;
  /**
   * 素材库分组 ID（字符串形态，兼容魔芋数值 ID 与火山引擎 `asset-group-…`）。
   *
   * 传入时素材直接归入该分组；省略/null 时由后端发现/创建默认上传分组。
   * 真人素材的数值分组 ID（listRealPersonGroups 返回）同样以字符串传入。
   */
  readonly groupId?: string | null | undefined;
}

export interface StartStagingCommand {
  readonly localPath: string;
  readonly purpose: string;
  readonly mediaType: MediaLibraryKind;
  readonly import?: StagingAssetImportTarget | null;
}

export interface StagingJobRecord {
  readonly id: string;
  readonly localPath: string;
  readonly purpose: string;
  /** 上传请求只收三媒体；读回来的记录同样是三媒体（Rust 生产端不产 text）。 */
  readonly mediaType: MediaLibraryKind;
  readonly objectKey: string | null;
  readonly status: StagingStatus;
  readonly bytesTotal: number | null;
  readonly bytesUploaded: number;
  readonly assetId: string | null;
  /** 海外上传回执的续查键，不是可用于生成的素材 ID。 */
  readonly overseasDbId?: number | null | undefined;
  readonly importTarget: StagingAssetImportTarget | null;
  /** 上传前的自动调整说明（目前只有「图片尺寸归一化」），未调整时为 null。 */
  readonly adjustment?: string | null | undefined;
  readonly error: unknown;
  readonly createdAt: number;
  readonly updatedAt: number;
}

/**
 * 产物上传到云端素材库的入库记录（应用重启恢复用）。
 *
 * 上传任务不会回到前端内存：前端既拿不到 jobId → 产物节点的映射，也不知道后台是否还在推进。
 * 启动时按本记录重建映射与在途上传行，用户不必重传一次。
 */
export interface AssetImportOutputRecord {
  readonly jobId: string;
  readonly providerConnectionId?: string | undefined;
  readonly localPath: string;
  readonly mediaType: MediaLibraryKind;
  readonly status: StagingStatus;
  /** 入库成功后拿到的素材 ID；尚未入库完成时为 null。 */
  readonly assetId: string | null;
  /** 海外上传回执的续查键，重启后按此继续查询原任务。 */
  readonly overseasDbId?: number | null | undefined;
  /** 上传时选中的素材库分组；未选中时为 null（由服务端决定默认上传分组）。 */
  readonly groupId: string | null;
  readonly bytesUploaded: number;
  readonly bytesTotal: number | null;
  readonly error: unknown;
  readonly createdAt: number;
  readonly updatedAt: number;
}

/** 云端素材导入时留在本机的原件。没有记录或文件已不在时为 null。 */
export interface ImportedAssetSource {
  readonly localPath: string;
  readonly mediaType: MediaLibraryKind;
  readonly groupId: string | null;
  readonly name: string | null;
}

/** 旧版对象存储素材：本机只有 SQLite 索引，媒体正文在 TOS。 */ export interface LocalAssetRecord {
  readonly id: string;
  readonly name: string;
  readonly mediaType: MediaLibraryKind;
  readonly objectKey: string;
  readonly previewUrl: string;
  readonly byteSize: number;
  readonly createdAt: number;
}

/**
 * 本地素材预览续签参数：按素材身份重新签发对象存储只读地址。
 *
 * 本地素材的 `previewUrl` 是短期预签名地址（后端 `LEASE_URL_EXPIRY_SECS`，1 小时）；
 * 画布文档把它持久化后必然过期，续签只能按 staging job id 重新签发。
 */
export interface RefreshLocalAssetMediaCommand {
  /** 本地素材身份：完成上传的 staging job id（即 `LocalAssetRecord.id`）。 */
  readonly stagingJobId: string;
  /** 期望的素材类型；后端索引记录类型不符时报错。 */
  readonly mediaType: MediaLibraryKind;
}

/** 本地素材库按类型计数（全库范围，不受查询过滤影响）。 */
export type LocalAssetKindTotals = Record<MediaLibraryKind, number>;

/** 本地素材分页查询参数：按类型与文件名子串过滤后返回单页。 */
export interface LocalAssetListQuery {
  readonly mediaType?: MediaType | null;
  readonly name?: string | null;
  readonly oldestFirst?: boolean;
  /**
   * 分组过滤：null/省略 = 全部素材；`ungrouped` 哨兵 = 未分组；其余为分组 ID。
   * 仅本机 Base64 素材库生效，旧对象存储列表忽略该字段。
   */
  readonly groupId?: string | null;
  /** 本机库在指定画布导入或已放上该画布的素材。 */
  readonly canvasId?: string;
  readonly uploadedOnly?: boolean;
  readonly tag?: string | null;
  /** 1-based 页码，缺省 1。 */
  readonly page?: number | null;
  readonly pageSize?: number | null;
}

/** 本地素材分页结果。`total` 为应用过滤后的总条数，用于计算总页数。 */
export interface LocalAssetPage {
  readonly items: readonly LocalAssetRecord[];
  readonly total: number;
  readonly page: number;
  readonly pageSize: number;
  readonly kindTotals: LocalAssetKindTotals;
}

/** 素材正文以 Base64 文件保存在本机应用数据目录，独立于对象存储。 */
export interface LocalBase64AssetRecord {
  readonly id: string;
  readonly name: string;
  readonly mediaType: MediaLibraryKind;
  readonly mimeType: string;
  /** 本机原生协议地址；不含远端签名，不会过期。 */
  readonly previewUrl: string;
  readonly byteSize: number;
  readonly createdAt: number;
  /** 所属本地分组 ID；null/缺省 = 未分组（旧持久化与测试夹具可能没有该字段）。 */
  readonly groupId?: string | null | undefined;
}

export interface LocalBase64AssetPage {
  readonly items: readonly LocalBase64AssetRecord[];
  readonly total: number;
  readonly page: number;
  readonly pageSize: number;
  readonly kindTotals: LocalAssetKindTotals;
}

export interface ImportLocalBase64AssetCommand {
  readonly localPath: string;
  readonly name?: string | null;
  /** 新素材归入的本地分组；null = 未分组。内容去重复用时保留原分组。 */
  readonly groupId?: string | null;
}

/** 本地素材分组（文件夹语义）：只存在本机，删除分组不删除素材。 */
export interface LocalBase64AssetGroupRecord {
  readonly id: string;
  readonly name: string;
  readonly assetCount: number;
  readonly createdAt: number;
}

export interface CreateLocalBase64AssetGroupCommand {
  readonly name: string;
}

export interface DeleteLocalBase64AssetGroupCommand {
  readonly id: string;
}

/** 批量移动本地素材到分组；`groupId` 为 null 时移出分组（未分组）。 */
export interface MoveLocalBase64AssetsCommand {
  readonly assetIds: readonly string[];
  readonly groupId?: string | null;
}

export interface DeleteLocalBase64AssetCommand {
  readonly id: string;
}

/**
 * 分组过滤哨兵：查询/选择器里表示「未分组」。真实分组 ID 一律是
 * `local-group-{uuid}`，与哨兵不可能冲突。
 */
export const LOCAL_ASSET_UNGROUPED_GROUP_ID = "ungrouped";

export const localBase64AssetClient = {
  importAsset: (command: ImportLocalBase64AssetCommand, canvasId?: string): Promise<LocalBase64AssetRecord> =>
    invokeDesktop("import_local_base64_asset", localBase64AssetRecordSchema, { command, canvasId }),
  listAssets: (query?: LocalAssetListQuery): Promise<LocalBase64AssetPage> =>
    invokeDesktop("list_local_base64_assets", localBase64AssetPageSchema, { query: query ?? null }),
  refreshMedia: (command: {
    readonly assetId: string;
    readonly mediaType: MediaLibraryKind;
  }): Promise<string> => invokeDesktop("refresh_local_base64_asset_media", stringSchema, command),
  listGroups: (): Promise<LocalBase64AssetGroupRecord[]> =>
    invokeDesktop("list_local_base64_asset_groups", localBase64AssetGroupsSchema),
  listTags: (assetId?: string) => invokeDesktop("list_local_asset_tags", v.array(v.string()), { assetId }),
  removeUpload: (assetId: string, canvasId: string | null) => invokeDesktopVoid("remove_canvas_uploaded_media", { assetId, canvasId }),
  createTag: (name: string) => invokeDesktopVoid("create_local_asset_tag", { name }),
  updateMetadata: (assetId: string, name: string, groupId: string | null, tags: readonly string[]) =>
    invokeDesktopVoid("update_local_asset_metadata", { assetId, name, groupId, tags }),
  createGroup: (
    command: CreateLocalBase64AssetGroupCommand,
  ): Promise<LocalBase64AssetGroupRecord> =>
    invokeDesktop("create_local_base64_asset_group", localBase64AssetGroupSchema, { command }),
  /** 删除本地分组：组内素材保留并回到未分组。 */
  deleteGroup: (command: DeleteLocalBase64AssetGroupCommand): Promise<void> =>
    invokeDesktopVoid("delete_local_base64_asset_group", { command }),
  /** 批量移动本地素材到分组；返回实际命中的素材数。 */
  moveAssets: (command: MoveLocalBase64AssetsCommand): Promise<number> =>
    invokeDesktop("move_local_base64_assets", numberSchema, { command }),
  /** 删除本地 Base64 素材（正文文件 + 索引行），不可恢复。 */
  deleteAsset: (command: DeleteLocalBase64AssetCommand): Promise<string> =>
    invokeDesktop("delete_local_base64_asset", stringSchema, { command }),
};

/** Copy an existing library material by its durable identity, without using its preview URL. */
export interface SaveExistingAssetCommand {
  readonly source: {
    readonly kind: "local_base64" | "object_storage" | "cloud";
    readonly assetId: string;
    readonly providerConnectionId?: string | null;
    readonly mediaType: MediaLibraryKind;
  };
  readonly destination: "local" | "cloud" | "object_storage";
  readonly targetProviderConnectionId?: string | null;
  readonly groupId?: string | null;
  readonly name?: string | null;
}

export interface SaveExistingAssetResult {
  readonly destination: SaveExistingAssetCommand["destination"];
  readonly assetId: string;
  /** True when the destination already contained the same material. */
  readonly reused: boolean;
}

export const existingAssetClient = {
  saveToLibrary: (command: SaveExistingAssetCommand): Promise<SaveExistingAssetResult> =>
    invokeDesktop("save_existing_asset_to_library", saveExistingAssetResultSchema, { command }),
};

/** 「拉取存储桶素材」结果汇总（后端通过 ListObjectsV2 分页列举桶内对象）。 */
export interface TosBucketPullSummary {
  readonly totalObjects: number;
  readonly imported: number;
  readonly skippedExisting: number;
  readonly ignoredUnsupported: number;
  readonly prefix: string;
}

export interface TosStagingClient {
  getConfig(this: void): Promise<TosStagingConfig | null>;
  configure(this: void, config: TosStagingConfig): Promise<void>;
  testConnectivity(this: void): Promise<ConnectivityTestResult>;
  setCredential(
    this: void,
    command: {
      readonly credentialRef: string;
      readonly secret: string;
    },
  ): Promise<void>;
  /** 按引用名回读已保存的凭据明文（TOS 存为 JSON），供设置界面重新打开时明文回填 AK/SK。 */
  getCredential(this: void, credentialRef: string): Promise<string>;
  startUpload(this: void, command: StartStagingCommand): Promise<string>;
  /** 只按已保存的 db_id 续查同一个海外素材任务，立即返回 jobId。 */
  resumeStagingImport(this: void, jobId: string): Promise<string>;
  getJob(this: void, jobId: string): Promise<StagingJobRecord>;
  /**
   * 列出仍在推进或刚完成的产物入库上传，供应用重启后重建
   * `jobId → 产物节点` 映射并恢复在途上传行。
   */
  listAssetImportOutputs(this: void): Promise<readonly AssetImportOutputRecord[]>;
  /**
   * 按云端素材身份找回导入时的本机原件。
   * 没有导入记录，或原件已经不在磁盘上时返回 null。调用方不得据此删除云端素材。
   */
  resolveImportedAssetSource(this: void, assetId: string, providerConnectionId?: string): Promise<ImportedAssetSource | null>;
  /**
   * 分页查询本地素材索引：按类型与文件名子串过滤后返回单页（仅页内条目签发预签名 URL）。
   * 不传查询时返回全量。
   */
  listLocalAssets(this: void, query?: LocalAssetListQuery): Promise<LocalAssetPage>;
  /**
   * 本地素材预览续签（画布素材节点用）：按素材身份重新签发对象存储只读地址。
   * 与云端素材的 `assetLibraryClient.refreshAssetMedia` 对称，取代已过期的持久化签名地址。
   */
  refreshLocalAssetMedia(this: void, command: RefreshLocalAssetMediaCommand): Promise<string>;
  /**
   * 拉取整个对象存储桶（可选指定前缀）下的素材文件到本地素材索引。
   * 后端走火山引擎 TOS ListObjectsV2 分页列举，按对象键去重。
   */
  pullBucketAssets(this: void, prefix?: string): Promise<TosBucketPullSummary>;
  /**
   * 过期暂存对象地址续签：把一个失效的暂存租约地址换成新签名地址。
   *
   * 素材入库会把导入时的租约地址（1 小时有效）当预览地址写进上游素材库，上游记录随后
   * 原样回放这个死地址；对象本身仍在用户自己的暂存桶里，因此按同一对象键重签即可恢复预览。
   * 只接受当前配置暂存桶（且落在配置前缀内）的地址，其余地址后端直接拒绝。
   * 只部署在桌面端：浏览器预览与测试注入的客户端可以没有该方法。
   */
  refreshStagingObjectUrl?(this: void, url: string): Promise<string>;
}

export const tosStagingClient: TosStagingClient = {
  getConfig: () => invokeDesktop("get_tos_staging_config", nullableTosStagingConfigSchema),
  configure: (config) => invokeDesktopVoid("configure_tos_staging", { config }),
  testConnectivity: () => invokeDesktop("test_tos_connectivity", connectivityTestResultSchema),
  setCredential: (command) => invokeDesktopVoid("set_credential", { command }),
  getCredential: (credentialRef) =>
    invokeDesktop("get_credential", stringSchema, { credentialRef }),
  startUpload: (command) => invokeDesktop("start_staging_upload", stringSchema, { command }),
  resumeStagingImport: (jobId) => invokeDesktop("resume_staging_import", stringSchema, { jobId }),
  getJob: (jobId) => invokeDesktop("get_staging_job", stagingJobRecordSchema, { jobId }),
  listAssetImportOutputs: () =>
    invokeDesktop("list_asset_import_outputs", assetImportOutputRecordsSchema),
  resolveImportedAssetSource: (assetId, providerConnectionId) =>
    invokeDesktop("resolve_imported_asset_source", nullableImportedAssetSourceSchema, {
      assetId,
      providerConnectionId,
    }),
  listLocalAssets: (query) =>
    invokeDesktop("list_local_assets", localAssetPageSchema, { query: query ?? null }),
  refreshLocalAssetMedia: (command) =>
    invokeDesktop("refresh_local_asset_media", stringSchema, {
      command: {
        stagingJobId: command.stagingJobId,
        mediaType: command.mediaType,
      },
    }),
  pullBucketAssets: (prefix) =>
    invokeDesktop("pull_tos_bucket_assets", tosBucketPullSummarySchema, {
      prefix: prefix ?? null,
    }),
  refreshStagingObjectUrl: (url) =>
    invokeDesktop("refresh_staging_object_url", stringSchema, { command: { url } }),
};

const emptyWorkspaceUiPrefs: WorkspaceUiPrefs = {
  activeAssetProviderId: null,
  assetLibrarySource: null,
  creationMode: null,
  creationModelDefinitionId: null,
};

export const workspaceUiClient = {
  async get(): Promise<WorkspaceUiPrefs> {
    try {
      const payload = await invokeDesktop(
        "get_workspace_ui_prefs",
        v.union([workspaceUiPrefsSchema, v.null()]),
      );
      if (payload == null) return emptyWorkspaceUiPrefs;
      const trimmedProvider = payload.activeAssetProviderId?.trim();
      const trimmedMode = payload.creationMode?.trim();
      const trimmedModel = payload.creationModelDefinitionId?.trim();
      return {
        activeAssetProviderId: trimmedProvider ? trimmedProvider : null,
        assetLibrarySource:
          payload.assetLibrarySource === "local" || payload.assetLibrarySource === "cloud"
            ? payload.assetLibrarySource
            : null,
        creationMode: trimmedMode ? trimmedMode : null,
        creationModelDefinitionId: trimmedModel ? trimmedModel : null,
      };
    } catch {
      return emptyWorkspaceUiPrefs;
    }
  },
  save(prefs: WorkspaceUiPrefs): Promise<void> {
    return invokeDesktopVoid("save_workspace_ui_prefs", { prefs });
  },
};

/**
 * 素材签名地址续签（云端与本地共用入口）：按素材身份重新取一份可读取地址。
 *
 * 云端素材回读供应商记录（`refreshAssetMedia`），本地素材按 staging job id 重签
 * 对象存储地址（`refreshLocalAssetMedia`）；本地素材没有 `providerConnectionId`，
 * 只判断云端分支会让本地素材的过期签名无法恢复。续签失败返回 null，调用方保持置灰。
 * 源类型按 `string` 放宽，避免 `exactOptionalPropertyTypes` 下调用方为可选字段
 * （`source?: AssetLibrarySource`）额外补 undefined。
 */
export async function refreshAssetItemMediaUrl(
  asset: {
    readonly id: string;
    readonly source?: string | null | undefined;
    readonly providerConnectionId?: string | null | undefined;
  },
  mediaType: MediaType,
): Promise<string | null> {
  // 文本产物（Context-IR）没有可续签的媒体地址；调用方多为生成结果行，直接短路。
  if (mediaType === "text") return null;
  const providerConnectionId = asset.providerConnectionId ?? "";
  try {
    if ((asset.source ?? "cloud") === "cloud") {
      if (providerConnectionId === "" || asset.id === "") return null;
      return await assetLibraryClient.refreshAssetMedia({
        providerConnectionId,
        id: asset.id,
        mediaType,
      });
    }
    if (asset.id === "") return null;
    if (asset.id.startsWith("local-b64-")) {
      return await localBase64AssetClient.refreshMedia({ assetId: asset.id, mediaType });
    }
    return await tosStagingClient.refreshLocalAssetMedia({
      stagingJobId: asset.id,
      mediaType,
    });
  } catch {
    return null;
  }
}

/**
 * 素材预览地址续签（含「上游记录里就是死地址」的兜底）。
 *
 * 先按素材身份走 `refreshAssetItemMediaUrl`；素材入库会把导入时的暂存租约地址当预览地址
 * 写进上游素材库，上游读取只会原样回放这个死地址（实测魔芋 `/v1/assets/get`），
 * 于是续签「成功」但地址没变、预览依旧只剩类型图标。此时按失败地址重签自己的暂存对象：
 * 对象没被删就能恢复真实预览，地址不属于当前暂存桶则后端拒绝，调用方照旧回退图标。
 * 续签失败一律返回 null，不阻断其他素材行。
 *
 * `failedUrl` 同样按「地址缺席」把 undefined 放宽进来：调用方直接传
 * `AssetItem.previewUrl` / `videoUrl` 这类可选字段，`exactOptionalPropertyTypes`
 * 下读取结果含 undefined（同 `refreshAssetItemMediaUrl` 的源类型处理）。undefined
 * 与 null 在这里语义相同 —— 都是「没有失败地址」，只需回读续签结果。
 */
export async function refreshMediaUrlWithStagingFallback(
  asset: {
    readonly id: string;
    readonly source?: string | null | undefined;
    readonly providerConnectionId?: string | null | undefined;
  },
  mediaType: MediaType,
  failedUrl: string | null | undefined,
): Promise<string | null> {
  const renewed = await refreshAssetItemMediaUrl(asset, mediaType);
  // Base64 素材使用稳定的本机协议地址，不存在对象存储租约。
  if (asset.id.startsWith("local-b64-")) return renewed;
  // 地址变了就是有效续签；上游回放同一个死地址（或没有素材身份可续签）才走暂存重签。
  if (renewed != null && renewed !== "" && renewed !== failedUrl) return renewed;
  if (failedUrl == null || failedUrl === "") return renewed;
  const resign = tosStagingClient.refreshStagingObjectUrl;
  if (resign == null) return renewed ?? null;
  try {
    return await resign(failedUrl);
  } catch {
    return renewed ?? null;
  }
}

/**
 * 关键帧封面地址续签（素材库视频卡片用）：云端素材回读供应商封面
 * （`refreshAssetCover`）；本地素材没有独立封面，退回重签对象存储正文地址
 * （视频中间帧封面直接由正文抽取）。续签失败返回 null，调用方保持置灰。
 */
export async function refreshAssetItemCoverUrl(asset: {
  readonly id: string;
  readonly source?: string | null | undefined;
  readonly providerConnectionId?: string | null | undefined;
}): Promise<string | null> {
  const providerConnectionId = asset.providerConnectionId ?? "";
  try {
    if ((asset.source ?? "cloud") === "cloud") {
      if (providerConnectionId === "" || asset.id === "") return null;
      return await assetLibraryClient.refreshAssetCover({
        providerConnectionId,
        id: asset.id,
      });
    }
    if (asset.id === "") return null;
    if (asset.id.startsWith("local-b64-")) {
      return await localBase64AssetClient.refreshMedia({ assetId: asset.id, mediaType: "video" });
    }
    return await tosStagingClient.refreshLocalAssetMedia({
      stagingJobId: asset.id,
      mediaType: "video",
    });
  } catch {
    return null;
  }
}

export interface StagingStateChangedEvent {
  readonly jobId: string;
  readonly job?: StagingJobRecord | undefined;
  readonly error?: unknown;
}

export function subscribeStagingEvents(
  handler: (payload: StagingStateChangedEvent) => void,
): () => void {
  return subscribeBackendEvent("staging:state-changed", stagingStateChangedEventSchema, handler);
}

/*
 * 后端错误的 Rust 侧显示前缀（`BackendError` 的 `#[error("…")]`）。
 * 这是给日志和排障用的分类名，对用户只是噪声，必须在展示前剥掉。
 *
 * 前缀清单来自 `src-tauri/src/backend/error.rs` 的每个变体：
 *   validation error: / database error: / credential error: / HTTP transport error:
 *   I/O error: / JSON error: / URL error: / desktop runtime error: / protocol error:
 *   not found: / conflict:
 *
 * 「not found:」与「conflict:」**不含 "error" 字样**，之前的正则要求前缀里
 * 必须有 error，于是这两类前缀剥不掉 —— 用户会看到
 * 「conflict: 画布已在别处被修改（…）」这种半中半英的文案。
 * 所以这里改成显式列举，不再依赖 "error" 这个字样。
 */
const BACKEND_ERROR_KIND_PREFIX =
  /^(?:validation|database|credential|HTTP transport|I\/O|JSON|URL|desktop runtime|protocol|not found|conflict)\s*(?:error)?:\s*/;

function backendErrorMessageOf(error: unknown): string | null {
  if (error != null && typeof error === "object" && !(error instanceof Error)) {
    const payload = error as Record<string, unknown>;
    const message = payload["message"];
    const details = payload["details"] as Record<string, unknown> | null | undefined;
    // 旧任务只把通用包装消息放在顶层；仍要读出原始素材错误，不能要求用户
    // 展开整段诊断才能知道哪份参考已失效。
    if (typeof message === "string" && message.replace(BACKEND_ERROR_KIND_PREFIX, "").trim() === "media reference resolution failed") {
      const source = details?.["sourceError"] as Record<string, unknown> | null | undefined;
      if (typeof source?.["message"] === "string") {
        const sourceDetails = source["details"] as Record<string, unknown> | null | undefined;
        let raw: unknown = sourceDetails?.["rawResponse"];
        if (typeof raw === "string") {
          try { raw = JSON.parse(raw) as unknown; } catch { raw = null; }
        }
        const body = raw != null && typeof raw === "object" ? raw as Record<string, unknown> : null;
        const data = body?.["data"] ?? body;
        const asset = data != null && typeof data === "object" ? data as Record<string, unknown> : null;
        const missing = asset?.["exists"] === false;
        const sourceMessage = source["message"].replace(BACKEND_ERROR_KIND_PREFIX, "");
        const reason = missing
          ? "云端素材不存在，或当前素材库令牌无权访问；请重新上传该素材，或恢复上传时使用的素材库令牌。"
          : sourceMessage === "ready asset has no remote-readable reference"
            ? "素材已就绪，但当前生成连接或令牌无法直接使用其 asset:// 引用，平台也未提供下载地址；请从本地上传原图，或使用与素材库一致的生成令牌。"
            : sourceMessage;
        const kind = details?.["mediaType"];
        const label = kind === "image" ? "图片" : kind === "video" ? "视频" : kind === "audio" ? "音频" : "素材";
        const position = typeof details?.["typePosition"] === "number" ? details["typePosition"] : "";
        const displayName = details?.["displayName"] ?? asset?.["name"];
        const name = typeof displayName === "string" ? `「${displayName}」` : "";
        return `参考${label}${position}${name}解析失败：${reason}`;
      }
    }
    if (typeof details?.["assetImportFailure"] === "string" && typeof message === "string") {
      return message;
    }
    const providerMessage = providerResponseErrorMessage(details?.["rawResponse"], details?.["httpStatus"]);
    if (providerMessage) return providerMessage;
    if (details?.["errorOrigin"] === "model" || (details && typeof message === "string" &&
        message.replace(BACKEND_ERROR_KIND_PREFIX, "").trim() === "prompt model chat completion failed")) {
      const reason = textModelResponseErrorMessage(details);
      if (reason) return reason;
    }
    if (typeof message === "string") return seedanceReferenceVideoDurationMessage(message) ?? message;
  }
  return null;
}

/** Task history and form state can retain the serialized Tauri payload. */
function serializedBackendError(value: string): Record<string, unknown> | null {
  if (!value.trimStart().startsWith("{")) return null;
  try {
    const parsed: unknown = JSON.parse(value);
    if (parsed != null && typeof parsed === "object" && !Array.isArray(parsed)) {
      const payload = parsed as Record<string, unknown>;
      if (typeof payload["kind"] === "string" && typeof payload["message"] === "string") {
        return payload;
      }
    }
  } catch {
    // Plain error messages need no JSON decoding.
  }
  return null;
}

function backendErrorTextMessage(value: string): string | null {
  const serialized = backendErrorMessageOf(serializedBackendError(value));
  if (serialized != null) return serialized;
  // `formatRawBackendError` 摊平的 Error 实例没有 `kind` 字段，但同样能从
  // JSON 里还原出 `message`；还原不出来就返回 null，绝不把整坨 JSON 当成
  // 一句人话交出去。
  const plain = backendErrorMessageOf(errorPayloadFromText(value));
  if (plain != null) return plain;
  // Older histories store the status line and raw HTTP body as one string.
  const response = /^HTTP[ \t]+(\d{3})[^\r\n]*\r?\n([\s\S]*)$/i.exec(value.trim());
  if (!response) return null;
  const status = response[1];
  const body = response[2] ?? "";
  if (/^(?:\uFEFF)?\s*(?:<!doctype\s+html\b|<html\b)/i.test(body)) {
    return `供应商返回了网页而不是接口数据（HTTP ${status}）。请核对 API 地址，并向供应商确认当前接口是否已开通。`;
  }
  try {
    const payload: unknown = JSON.parse(body);
    const providerMessage = providerResponseErrorMessage(payload, status);
    if (providerMessage) return providerMessage;
    const upstream =
      payload != null && typeof payload === "object"
        ? (payload as Record<string, unknown>)["error"]
        : null;
    const message =
      backendErrorMessageOf(upstream) ??
      backendErrorMessageOf(payload) ??
      (typeof upstream === "string" ? upstream : null);
    if (message) return `${message}（HTTP ${status}）`;
  } catch {
    // The complete malformed body remains available in backendErrorDetails.
  }
  return `接口返回的数据无法识别（HTTP ${status}）。请展开完整报错，并向供应商确认接口地址和响应格式。`;
}

/**
 * 面向用户的报错摘要：从后端错误里取出人能读懂的一句话。
 *
 * 为什么不能直接用 `formatRawBackendError`
 * --------------------------------------
 * Tauri 命令失败时 reject 的是后端 payload（`{ kind, message, details }`），
 * 调试用的格式化函数会把它整坨 JSON 印到界面上——用户看到的不是「这张图为什么
 * 不能用」，而是一段 nobody 能读懂的 `{"details":null,"kind":"validation",…}`。
 * 报错要能在不看技术细节的情况下读懂，这是无障碍对「错误识别」的最低要求
 * （WCAG 3.3.1），因此所有面向用户的展示都从这里取摘要。
 *
 * 这里接受三种形态，调用点直接把原始错误对象交过来即可：
 *   1. Tauri 载荷对象 `{kind, message, details}`：取 `message`；
 *   2. `Error` 实例（含 `BackendContractError` / `DesktopInvocationError`）：取 `message`；
 *   3. 字符串：可能是普通句子，也可能是被序列化过的载荷 JSON，都能还原。
 *
 * 分类前缀（`validation error:` 等）是给日志用的，一并剥掉；完整原文交给
 * `backendErrorDetails` 的「展开完整报错」，排查不受影响。
 *
 * 兜底有两条：真的一句话都取不出来时，也不能把 undefined/空串当错误显示；
 * 原文看起来还是一段 JSON 时，宁可给一句通用提示，也不要把 JSON 印给用户。
 */
export function backendErrorMessage(error: unknown): string {
  const candidate =
    typeof error === "string"
      ? error
      : error instanceof Error
        ? error.message
        : backendErrorMessageOf(error);
  const message = candidate == null ? "" : backendErrorTextMessage(candidate);
  const fallback = candidate == null || looksLikeSerializedError(candidate) ? "" : candidate;
  const summary = (message ?? fallback).replace(BACKEND_ERROR_KIND_PREFIX, "").trim();
  if (summary === "TOS staging is not configured") return "尚未配置对象存储。请在全局设置中配置 TOS 后再提交。";
  if (summary === "prompt model chat completion failed") return "文本模型请求失败，请在任务记录中查看供应商返回的原因。";
  return summary && !looksLikeSerializedError(summary) ? summary : "操作失败，请重试。";
}

/**
 * 展开后给人看的完整原始错误；摘要之外没有额外信息时返回 null，
 * 调用方因此不会渲染一个点开只有一句废话的「展开完整报错」。
 *
 * 普通 `Error` 的堆栈对用户没有意义，只有像桌面调用错误那样自带
 * `kind` / `details` 字段的对象才值得展开排查。
 */
export function backendErrorDetails(error: unknown): string | null {
  if (error == null) return null;
  if (typeof error === "string") return backendErrorTextMessage(error) != null ? error : null;
  if (error instanceof Error) {
    if (backendErrorTextMessage(error.message) != null) return error.message;
    const structured = Object.keys(error).some(
      (key) => key !== "name" && key !== "message" && key !== "stack",
    );
    return structured ? formatRawBackendError(error) : null;
  }
  return formatRawBackendError(error);
}

/** 历史全局素材库令牌引用；仅用于兼容旧版本已保存的凭据。 */
export const ASSET_LIBRARY_CREDENTIAL_REF = "asset-library-token";

/** 素材库令牌按供应商连接隔离，避免切换 Base URL 后复用其他供应商的令牌。 */
export function assetLibraryCredentialRef(providerConnectionId: string): string {
  return `${ASSET_LIBRARY_CREDENTIAL_REF}:${providerConnectionId}`;
}

export type { CloudAssetStatus };

export interface CloudAsset {
  readonly providerConnectionId: string;
  readonly id: string;
  /** 素材审核任务号。有则单独展示，不写入素材 ID。 */
  readonly reviewTaskId?: string | null | undefined;
  /** 海外上传记录的数值查询键，用于精确定位和清理该记录。 */
  readonly dbId: number | null;
  readonly name: string;
  readonly kind: MediaLibraryKind;
  readonly status: CloudAssetStatus;
  readonly rawStatus: string;
  readonly previewUrl: string | null;
  readonly assetUrl: string | null;
  /** 关键帧封面（视频素材的缩略图），缺失时由前端抽取视频中间帧兜底。 */
  readonly coverUrl: string | null;
  /** 所属云端素材库分组 ID（字符串形态，兼容魔芋数值 ID 与火山引擎 `asset-group-…`）。 */
  readonly groupId: string | null;
}

/** 云端对单条素材的最新结论。`missing` 表示上游明确没有这条记录。 */
export interface AssetStatusObservation {
  readonly status: CloudAssetStatus;
  readonly rawStatus: string;
  readonly failureReason: string | null;
  readonly missing: boolean;
  readonly previewUrl: string | null;
  readonly coverUrl: string | null;
}

export interface ObserveAssetStatusCommand {
  readonly providerConnectionId: string;
  readonly id: string;
}

export interface AssetListQuery {
  readonly providerConnectionId: string;
  readonly pageNumber?: number;
  readonly pageSize?: number;
  readonly name?: string | null;
  /** 分组 ID（字符串形态，兼容魔芋数值 ID 与火山引擎 `asset-group-…`）。 */
  readonly groupId?: string | null;
  /**
   * 按素材类型过滤。魔芋方言会把国际版 `kind`（`image`/`video`/`audio`）交给
   * `/v1/assets/list`；若上游忽略该参数，后端再逐页扫描。不传时单次透传上游分页。
   */
  readonly kind?: MediaType | null;
}

/** 画布素材节点预览续签：按素材身份重新读取签名预览地址。 */
export interface RefreshAssetMediaCommand {
  readonly providerConnectionId: string;
  /** Cloud `asset-xxx` ID; an `asset://` prefix is accepted and stripped. */
  readonly id: string;
  /** 期望素材类型；上游返回类型不符时报错。 */
  readonly mediaType: MediaLibraryKind;
}

export interface RealPersonAuthLink {
  readonly h5Url: string;
  readonly tip: string | null;
}

export interface RealPersonGroup {
  /** Positive platform group ID used as the upload `groupId`. */
  readonly id: number;
  /** Upstream `group-xxx` identifier; display-only. */
  readonly remoteGroupId: string;
  readonly artistName: string;
  readonly artistDesc: string | null;
  /** Display-only timestamp; may be null while the upstream record is still synchronizing. */
  readonly authorizedAt: string | null;
  readonly assetCount: number;
}

export interface CreateRealPersonAuthLinkCommand {
  readonly providerConnectionId: string;
  readonly artistName: string;
  readonly artistDesc?: string | null;
}

export interface DeleteRealPersonAssetCommand {
  readonly providerConnectionId: string;
  /** Stable `asset-xxx` ID without the `asset://` prefix. */
  readonly id: string;
}

export interface DeleteAssetCommand {
  readonly providerConnectionId: string;
  /** Cloud `asset-xxx` ID; an `asset://` prefix is accepted and stripped. */
  readonly id: string;
}

export interface RefreshAssetCoverCommand {
  readonly providerConnectionId: string;
  /** Cloud `asset-xxx` ID; an `asset://` prefix is accepted and stripped. */
  readonly id: string;
}

export interface DeleteRealPersonGroupCommand {
  readonly providerConnectionId: string;
  /** Positive platform group ID, not `remoteGroupId`. */
  readonly id: number;
}

/** 云端素材库分组（魔芋 `GET /v1/assets/groups` / 火山引擎 `ListAssetGroups`）。 */
export interface AssetGroupRecord {
  /** 分组 ID（字符串形态：魔芋数值 ID 的字符串形态，火山引擎 `asset-group-…`）。 */
  readonly id: string;
  /** 纯展示名（上游已去除令牌前缀），前端只展示该字段。 */
  readonly name: string;
  /** 带 `user-{uid}-token-{tid}-` 前缀的全名（火山方言下等于 `name`），仅用于诊断。 */
  readonly groupName: string;
  readonly isDefault: boolean;
  readonly assetCount: number;
}

export interface CreateAssetGroupCommand {
  readonly providerConnectionId: string;
  /** 用户自定义分组名称；上游会自动追加令牌前缀。 */
  readonly name: string;
}

export interface RenameAssetCommand {
  readonly providerConnectionId: string;
  /** Cloud `asset-xxx` ID; an `asset://` prefix is accepted and stripped. */
  readonly id: string;
  /** 新名称，上限 64 字符。 */
  readonly name: string;
}

/** 更新云端素材库分组信息（火山引擎 `UpdateAssetGroup`：名称/描述）。 */
export interface UpdateAssetGroupCommand {
  readonly providerConnectionId: string;
  /** 云端素材库分组 ID（字符串形态）。 */
  readonly id: string;
  /** 新名称，上限 64 字符；缺省表示不修改。 */
  readonly name?: string | null;
  /** 新描述，上限 300 字符；缺省表示不修改。 */
  readonly description?: string | null;
}

/** 删除云端素材库分组及其全部素材（火山引擎 `DeleteAssetGroup`，不可逆）。 */
export interface DeleteAssetGroupCommand {
  readonly providerConnectionId: string;
  /** 云端素材库分组 ID（字符串形态）。 */
  readonly id: string;
}

/** 云端素材类型计数扫描参数：只按连接与分组限定范围，不叠加类型或名称过滤。 */
export interface AssetKindCountQuery {
  readonly providerConnectionId: string;
  /** 云端素材库分组 ID；缺省/null 表示整个连接（全部素材）。 */
  readonly groupId?: string | null;
}

/**
 * 云端素材库按类型计数（扫描范围内全量，不受分页与当前类型 Tab 影响），
 * 驱动素材面板类型 Tab 角标；与本地素材的 `LocalAssetKindTotals` 同形。
 */
export type CloudAssetKindTotals = Record<MediaLibraryKind, number>;

/** 云端素材类型计数只部署在桌面端；浏览器预览与测试注入的客户端可以没有该方法。 */
export interface AssetKindCountClient {
  /**
   * 按类型统计云端素材数量。上游不返回任何类型总数，后端为此翻完扫描范围内的
   * 全部页（每页 100 条，最多 50 页）；调用方应只在素材面板打开时调用一次，
   * 之后按上传/删除结果增量维护，避免每次翻页或切换类型都扫全库。
   */
  countAssetsByKind?(this: void, query: AssetKindCountQuery): Promise<CloudAssetKindTotals>;
}

export interface AssetLibraryClient {
  list(this: void, query: AssetListQuery): Promise<CloudAsset[]>;
  /**
   * 复核一条未就绪素材的云端结论。传输失败会抛错，调用方不得据此删除素材。
   */
  observeAssetStatus(
    this: void,
    command: ObserveAssetStatusCommand,
  ): Promise<AssetStatusObservation>;
  /** 永久删除云端素材（上游 `POST /v1/assets/delete`），返回被删除的素材 ID。 */
  deleteAsset(this: void, command: DeleteAssetCommand): Promise<string>;
  /** 按素材身份重新读取关键帧封面 URL（上游 `POST /v1/assets/get`），续签过期的签名封面。 */
  refreshAssetCover(this: void, command: RefreshAssetCoverCommand): Promise<string>;
  /**
   * 画布素材节点预览续签（上游 `POST /v1/assets/get`）：重新读取签名预览地址，
   * 图片预览与视频播放共用；上游记录无预览地址时返回 null。
   */
  refreshAssetMedia(this: void, command: RefreshAssetMediaCommand): Promise<string | null>;
  /** 列出当前令牌作用域下的云端素材库分组（上游 `GET /v1/assets/groups`）。 */
  listAssetGroups(this: void, providerConnectionId: string): Promise<AssetGroupRecord[]>;
  /** 以用户自定义名称新建云端素材库分组（上游 `POST /v1/assets/groups`）。 */
  createAssetGroup(this: void, command: CreateAssetGroupCommand): Promise<AssetGroupRecord>;
  /** 更新云端素材名称（上游 `POST /v1/assets/update`），返回素材 ID。 */
  renameAsset(this: void, command: RenameAssetCommand): Promise<string>;
  /** 更新云端素材库分组信息（火山引擎 `UpdateAssetGroup`），返回分组 ID。 */
  updateAssetGroup(this: void, command: UpdateAssetGroupCommand): Promise<string>;
  /** 删除云端素材库分组及组内全部素材（火山引擎 `DeleteAssetGroup`，不可逆）。 */
  deleteAssetGroup(this: void, command: DeleteAssetGroupCommand): Promise<string>;
}

const assetLibraryAccountsSchema = v.array(v.object({
  id: stringSchema,
  providerConnectionId: stringSchema,
  providerDisplayName: stringSchema,
  providerUpdatedAt: v.number(),
  providerPaused: v.boolean(),
  label: stringSchema,
}));

export type AssetLibraryAccount = Readonly<v.InferOutput<typeof assetLibraryAccountsSchema>[number]>;

export function listAssetLibraryAccounts(): Promise<AssetLibraryAccount[]> {
  return invokeDesktop("list_asset_library_accounts", assetLibraryAccountsSchema);
}

/**
 * 生成模型绑定实际使用的素材库账号 ID（含 `asset-account:` 凭据槽位）。
 *
 * 素材库按令牌隔离：列表和预览必须使用模型绑定的令牌对应账号，否则界面会把
 * 另一个令牌的素材库当成模型的素材库。历史重生成等没有账号选择器的界面用它解析，
 * 解析不到时返回 null，由调用方退回供应商连接本身。
 */
export async function generationAssetAccountId(
  providerConnectionId: string,
  modelDefinitionId: string,
): Promise<string | null> {
  const [bindings, accounts, groups] = await Promise.all([
    invokeDesktop("list_provider_model_bindings", providerModelBindingsSchema, { providerConnectionId }),
    listAssetLibraryAccounts(),
    providerSettingsClient.listProviderTokenGroups(providerConnectionId).catch((): ProviderTokenGroup[] => []),
  ]);
  const providerAccounts = accounts.filter(account => account.providerConnectionId === providerConnectionId);
  if (providerAccounts.length === 0) return null;
  const groupName = bindings.find(binding => binding.modelDefinitionId === modelDefinitionId)?.tokenGroup ?? null;
  if (groupName == null) {
    // 火山方舟只有素材库 AK/SK 账号，没有主 API Key 素材库账号。
    return providerAccounts.find(account => account.id === `asset-account:main:${providerConnectionId}`)?.id
      ?? providerAccounts.find(account => account.id === `asset-account:library:${providerConnectionId}`)?.id
      ?? null;
  }
  const group = groups.find(entry => entry.groupName === groupName);
  return group
    ? providerAccounts.find(account => account.id === `asset-account:${group.id}:${providerConnectionId}`)?.id ?? null
    : null;
}

export interface RealPersonAssetLibraryClient {
  createRealPersonAuthLink(
    this: void,
    command: CreateRealPersonAuthLinkCommand,
  ): Promise<RealPersonAuthLink>;
  listRealPersonGroups(this: void, providerConnectionId: string): Promise<RealPersonGroup[]>;
  deleteRealPersonAsset(this: void, command: DeleteRealPersonAssetCommand): Promise<string>;
  deleteRealPersonGroup(this: void, command: DeleteRealPersonGroupCommand): Promise<void>;
}

export const assetLibraryClient: AssetLibraryClient &
  RealPersonAssetLibraryClient &
  AssetKindCountClient = {
  observeAssetStatus: (command) =>
    invokeDesktop("observe_asset_status", assetStatusObservationSchema, {
      command: {
        providerConnectionId: command.providerConnectionId,
        id: command.id,
      },
    }),
  list: (query) =>
    invokeDesktop("list_assets", cloudAssetsSchema, {
      command: {
        providerConnectionId: query.providerConnectionId,
        pageNumber: query.pageNumber ?? 1,
        // 国际版素材库协议规定单页最多 100 条。
        pageSize: query.pageSize ?? 100,
        name: query.name ?? null,
        groupId: query.groupId ?? null,
        kind: query.kind ?? null,
      },
    }),
  countAssetsByKind: (query) =>
    invokeDesktop("count_assets_by_kind", cloudAssetKindTotalsSchema, {
      command: {
        providerConnectionId: query.providerConnectionId,
        groupId: query.groupId ?? null,
      },
    }),
  deleteAsset: (command) =>
    invokeDesktop("delete_asset", stringSchema, {
      command: {
        providerConnectionId: command.providerConnectionId,
        id: command.id,
      },
    }),
  refreshAssetCover: (command) =>
    invokeDesktop("refresh_asset_cover", stringSchema, {
      command: {
        providerConnectionId: command.providerConnectionId,
        id: command.id,
      },
    }),
  refreshAssetMedia: (command) =>
    invokeDesktop("refresh_asset_media", nullableStringSchema, {
      command: {
        providerConnectionId: command.providerConnectionId,
        id: command.id,
        mediaType: command.mediaType,
      },
    }),
  listAssetGroups: (providerConnectionId) =>
    invokeDesktop("list_asset_groups", assetGroupsSchema, {
      command: { providerConnectionId },
    }),
  createAssetGroup: (command) =>
    invokeDesktop("create_asset_group", assetGroupSchema, {
      command: {
        providerConnectionId: command.providerConnectionId,
        name: command.name,
      },
    }),
  renameAsset: (command) =>
    invokeDesktop("rename_asset", stringSchema, {
      command: {
        providerConnectionId: command.providerConnectionId,
        id: command.id,
        name: command.name,
      },
    }),
  updateAssetGroup: (command) =>
    invokeDesktop("update_asset_group", stringSchema, {
      command: {
        providerConnectionId: command.providerConnectionId,
        id: command.id,
        name: command.name ?? null,
        description: command.description ?? null,
      },
    }),
  deleteAssetGroup: (command) =>
    invokeDesktop("delete_asset_group", stringSchema, {
      command: {
        providerConnectionId: command.providerConnectionId,
        id: command.id,
      },
    }),
  createRealPersonAuthLink: (command) =>
    invokeDesktop("create_real_person_auth_link", realPersonAuthLinkSchema, {
      command: {
        providerConnectionId: command.providerConnectionId,
        artistName: command.artistName,
        artistDesc: command.artistDesc ?? null,
      },
    }),
  listRealPersonGroups: (providerConnectionId) =>
    invokeDesktop("list_real_person_groups", realPersonGroupsSchema, {
      command: { providerConnectionId },
    }),
  deleteRealPersonAsset: (command) =>
    invokeDesktop("delete_real_person_asset", stringSchema, { command }),
  deleteRealPersonGroup: (command) => invokeDesktopVoid("delete_real_person_group", { command }),
};

const MEDIA_EXTENSION_KINDS: Record<string, MediaLibraryKind> = {
  png: "image",
  jpg: "image",
  jpeg: "image",
  webp: "image",
  gif: "image",
  bmp: "image",
  tif: "image",
  tiff: "image",
  heic: "image",
  heif: "image",
  avif: "image",
  mp4: "video",
  m4v: "video",
  mov: "video",
  webm: "video",
  avi: "video",
  mkv: "video",
  mp3: "audio",
  wav: "audio",
  aac: "audio",
  flac: "audio",
  ogg: "audio",
  opus: "audio",
  m4a: "audio",
};

export function inferMediaKindFromName(fileName: string): MediaLibraryKind | null {
  // 只有带协议的 URL 才剥离查询与片段。原生路径里的 # 和 ? 可能是文件名或路径前缀的一部分。
  const path = /^[a-z][a-z\d+.-]+:\/\//i.test(fileName)
    ? (fileName.split(/[?#]/, 1)[0] ?? "")
    : fileName;
  const name = path.split(/[\\/]/).at(-1) ?? "";
  const dot = name.lastIndexOf(".");
  if (dot < 0) return null;
  const extension = name.slice(dot + 1).toLowerCase();
  return Object.hasOwn(MEDIA_EXTENSION_KINDS, extension) ? MEDIA_EXTENSION_KINDS[extension] ?? null : null;
}

export async function pickLocalMediaFiles(
  accept?: readonly MediaLibraryKind[],
  options?: { readonly multiple?: boolean; readonly title?: string; readonly extraExtensions?: readonly string[] },
): Promise<readonly string[]> {
  if (!isDesktopRuntime()) return [];
  const { open } = await import("@tauri-apps/plugin-dialog");
  const kinds = accept == null || accept.length === 0 ? null : new Set(accept);
  const extensions = Object.entries(MEDIA_EXTENSION_KINDS)
    .filter(([, kind]) => kinds == null || kinds.has(kind))
    .map(([extension]) => extension);
  if (extensions.length === 0) return [];
  const selection = await open({
    multiple: options?.multiple ?? true,
    title: options?.title ?? "选择要上传的素材文件",
    filters: [
      {
        name:
          options?.extraExtensions?.length ? "图片 / 视频 / 音频 / 文本" : kinds == null
            ? "图片 / 视频 / 音频"
            : kinds.size === 1
              ? kinds.has("audio")
                ? "音频"
                : kinds.has("video")
                  ? "视频"
                  : "图片"
              : "图片 / 视频 / 音频",
        extensions: [...extensions, ...(options?.extraExtensions ?? [])],
      },
    ],
  });
  if (selection == null) return [];
  return Array.isArray(selection) ? selection : [selection];
}

/** 选择图片作为文本节点的视觉参考；取消选择时不改变画布。 */
export async function pickLocalImageFile(): Promise<string | null> {
  if (!isDesktopRuntime()) return null;
  const { open } = await import("@tauri-apps/plugin-dialog");
  const selection = await open({
    multiple: false,
    title: "选择要反推提示词的图片",
    filters: [
      {
        name: "图片",
        // 与后端视觉理解支持的格式一致，避免导入后才发现无法提交。
        extensions: ["png", "jpg", "jpeg", "webp", "gif"],
      },
    ],
  });
  return typeof selection === "string" ? selection : null;
}

const PROMPT_MATERIAL_BY_EXTENSION: Readonly<
  Record<string, { readonly kind: PromptMaterialKind; readonly mimeType: string }>
> = {
  png: { kind: "image", mimeType: "image/png" },
  jpg: { kind: "image", mimeType: "image/jpeg" },
  jpeg: { kind: "image", mimeType: "image/jpeg" },
  webp: { kind: "image", mimeType: "image/webp" },
  gif: { kind: "image", mimeType: "image/gif" },
  mp3: { kind: "audio", mimeType: "audio/mpeg" },
  wav: { kind: "audio", mimeType: "audio/wav" },
  m4a: { kind: "audio", mimeType: "audio/mp4" },
  aac: { kind: "audio", mimeType: "audio/aac" },
  ogg: { kind: "audio", mimeType: "audio/ogg" },
  flac: { kind: "audio", mimeType: "audio/flac" },
  mp4: { kind: "video", mimeType: "video/mp4" },
  webm: { kind: "video", mimeType: "video/webm" },
  mov: { kind: "video", mimeType: "video/quicktime" },
  mkv: { kind: "video", mimeType: "video/x-matroska" },
  pdf: { kind: "document", mimeType: "application/pdf" },
  txt: { kind: "document", mimeType: "text/plain" },
  md: { kind: "document", mimeType: "text/markdown" },
  markdown: { kind: "document", mimeType: "text/markdown" },
  json: { kind: "document", mimeType: "application/json" },
};

/**
 * 为剧本节点选择本地参考素材。只保存路径与轻量元数据，避免把大体积 Base64
 * 写进画布存档；文件字节会在用户真正发送时由 Rust 后端读取。
 */
export async function pickPromptMultimodalFiles(options?: {
  readonly title?: string;
  readonly kinds?: readonly PromptMaterialKind[];
}): Promise<readonly PickedPromptMaterial[]> {
  if (!isDesktopRuntime()) return [];
  const { open } = await import("@tauri-apps/plugin-dialog");
  const selection = await open({
    multiple: true,
    title: options?.title ?? "为剧本添加参考素材",
    filters: [
      {
        name:
          options?.kinds?.length === 1 && options.kinds[0] === "image"
            ? "图片"
            : options?.kinds?.length === 1 && options.kinds[0] === "document"
              ? "故事文档"
            : options?.kinds
              ? "商品图片 / PDF / 文本"
              : "图片 / 音频 / 视频 / PDF / 文本",
        extensions: Object.entries(PROMPT_MATERIAL_BY_EXTENSION)
          .filter(([, definition]) => !options?.kinds || options.kinds.includes(definition.kind))
          .map(([extension]) => extension),
      },
    ],
  });
  if (selection == null) return [];
  const paths = Array.isArray(selection) ? selection : [selection];
  return readPromptMultimodalFiles(paths);
}

export async function readPromptMultimodalFiles(paths: readonly string[]): Promise<readonly PickedPromptMaterial[]> {
  const { stat } = await import("@tauri-apps/plugin-fs");
  const materials = await Promise.all(
    paths.map(async (localPath): Promise<PickedPromptMaterial | null> => {
      const extension = localPath.split(".").pop()?.toLowerCase() ?? "";
      const definition = PROMPT_MATERIAL_BY_EXTENSION[extension];
      if (!definition) return null;
      const info = await stat(localPath);
      if (!info.isFile) return null;
      return {
        localPath,
        displayName: localPath.split(/[\\/]/).pop() ?? localPath,
        kind: definition.kind,
        mimeType: definition.mimeType,
        byteSize: info.size,
      };
    }),
  );
  return materials.filter((material): material is PickedPromptMaterial => material != null);
}

/**
 * 按本地文件路径解析多模态素材的类型与 MIME（与后端 expected_multimodal_mime 一致）。
 * 产物节点等已有本地文件的引用场景复用同一份映射，避免前端声明与后端校验漂移。
 */
export function promptMultimodalDefinitionForPath(
  localPath: string,
): { readonly kind: PromptMaterialKind; readonly mimeType: string } | null {
  const normalized = localPath.replace(/[\\/]/g, "/");
  const fileName = normalized.split("/").pop() ?? "";
  const dotIndex = fileName.lastIndexOf(".");
  const extension = dotIndex >= 0 ? fileName.slice(dotIndex + 1).toLowerCase() : "";
  return PROMPT_MATERIAL_BY_EXTENSION[extension] ?? null;
}

export type { GenerationTaskStatus };

export type { QueryHealth };

export interface TokenUsage {
  readonly promptTokens: number | null;
  readonly completionTokens: number | null;
  readonly totalTokens: number | null;
}

export interface GenerationTaskSummary {
  readonly outputName?: string | null | undefined;
  readonly id: string;
  readonly canvasId: string;
  readonly sourceNodeId: string;
  readonly operation: GenerationOperation;
  readonly status: GenerationTaskStatus;
  readonly queryHealth: QueryHealth;
  readonly providerConnectionId: string;
  readonly providerDisplayNameSnapshot: string;
  readonly modelDefinitionId: string;
  /** 供应商适配器快照：任务详情里的请求体会被截断，适配器身份由这里给。 */
  /** 供应商适配器快照。旧后端没有这个字段（前端字段一律 optional）。 */
  readonly adapterIdSnapshot?: string | undefined;
  readonly canCancelUpstream?: boolean | undefined;
  readonly remoteModelIdSnapshot: string | null;
  readonly remoteTaskId: string | null;
  readonly progress: number | null;
  readonly tokens: TokenUsage | null;
  readonly createdAt: number;
  readonly updatedAt: number;
  readonly completedAt: number | null;
}

/** Matches history ordering: creation time descending, then task ID ascending. */
export interface GenerationTaskCursor {
  readonly createdAt: number;
  readonly id: string;
}

export interface GenerationTaskListQuery {
  readonly search?: string;
  readonly canvasId?: string | null;
  readonly sourceNodeId?: string | null;
  readonly statuses?: readonly GenerationTaskStatus[] | null;
  readonly savedMediaType?: MediaType;
  readonly oldestFirst?: boolean;
  readonly createdFrom?: number;
  readonly createdTo?: number;
  readonly cursor?: GenerationTaskCursor | null;
  readonly limit?: number;
}

export interface GenerationTaskPage {
  readonly items: readonly GenerationTaskSummary[];
  readonly nextCursor: GenerationTaskCursor | null;
}

export type { MediaType };
/**
 * 素材库三媒体（图片/视频/音频）。
 *
 * Rust 的 `MediaType` 有四个值（含 Context-IR 的 "text"），但那一套服务于**生成结果**
 * 记录（见 `GenerationResultMediaType`）。**素材库**这一侧不收文本：Rust 的
 * `parse_media_type` 只认 image/video/audio，其余一律 None，素材库里不会出现
 * text 记录。所以「发出去的请求」与「读回来的记录」都用本类型。
 */
export type MediaLibraryKind = Exclude<MediaType, "text">;

const canvasHistoryMediaItem = {
  taskId: v.string(),
  resultIndex: v.number(),
  finalPath: v.string(),
  displayName: v.nullable(v.string()),
  createdAt: v.optional(v.number(), 0),
  mediaType: v.picklist(["image", "video", "audio"]),
  canvasId: v.string(),
  sourceNodeId: v.string(),
} as const;

const canvasHistoryMediaPageSchema = v.object({
  items: v.array(v.object(canvasHistoryMediaItem)),
  total: v.number(),
  kindTotals: v.object({ image: v.number(), video: v.number(), audio: v.number() }),
});

export type CanvasHistoryMediaItem = v.InferOutput<typeof canvasHistoryMediaPageSchema>["items"][number];

export function listCanvasHistoryMedia(mediaType: MediaLibraryKind | null, page: number, pageSize: number,
  options?: { readonly canvasId?: string | null; readonly oldestFirst?: boolean }) {
  return invokeDesktop("list_canvas_history_media", canvasHistoryMediaPageSchema, {
    mediaType, page, pageSize, ...options,
  });
}

const videoHistoryPageSchema = v.object({
  items: v.array(v.object({
    ...canvasHistoryMediaItem,
    mediaType: v.literal("video"),
    finalPath: v.nullable(v.string()),
    saveStatus: v.string(),
    error: v.nullable(v.string()),
  })),
  total: v.number(),
});

export type CreateVideoHistoryItem = v.InferOutput<typeof videoHistoryPageSchema>["items"][number];

export function listCreateVideoHistory(page: number, pageSize: number, oldestFirst: boolean) {
  return invokeDesktop("list_canvas_history_media", videoHistoryPageSchema, {
    mediaType: "video", page, pageSize, oldestFirst, includeUnsavedVideo: true,
  });
}

export type LiblibHistorySource = "lib-generator" | "webui" | "comfyui" | "ai-app";
const liblibHistorySchema = v.object({
  items: v.array(v.object({
    id: v.string(),
    name: v.string(),
    mediaType: v.picklist(["image", "video", "audio"]),
    url: v.string(),
    thumbnailUrl: v.nullable(v.string()),
  })),
  total: v.number(),
  requiresLogin: v.boolean(),
});

export type LiblibHistoryMediaItem = v.InferOutput<typeof liblibHistorySchema>["items"][number];

const liblibToolboxRow = v.object({ uuid: v.string(), name: v.string(), coverUrl: v.nullish(v.string()), ownerId: v.nullish(v.number()) });
const liblibToolboxDetail = v.object({ snapshotData: v.string() });

export const liblibToolboxClient = {
  materialize: (assetId: string, mediaType: "image" | "video") => invokeDesktop("materialize_liblib_toolbox_media", v.string(), { assetId, mediaType }),
  list: (teamId: number) => invokeDesktop("read_liblib_toolbox", v.object({ workflowList: v.array(liblibToolboxRow) }),
    { operation: "list", teamId, workflowUuid: null }),
  detail: (workflowUuid: string) => invokeDesktop("read_liblib_toolbox", v.union([
    liblibToolboxDetail, v.object({ workflowDetail: liblibToolboxDetail }),
  ]), { operation: "detail", teamId: null, workflowUuid }),
};

export const liblibHistoryClient = {
  list: (source: LiblibHistorySource, mediaType: MediaLibraryKind, page: number, pageSize: number) =>
    invokeDesktop("list_liblib_history", liblibHistorySchema, { query: { source, mediaType, page, pageSize } }),
  connect: (token: string | null) => invokeDesktopVoid("set_liblib_history_token", { token }),
  import: (item: LiblibHistoryMediaItem, groupId: string | null) =>
    invokeDesktop("import_liblib_history_media", localBase64AssetRecordSchema, {
      url: item.url, mediaType: item.mediaType, name: item.name, groupId,
    }),
};

export function removeCanvasHistoryMedia(taskId: string, resultIndex: number): Promise<void> {
  return invokeDesktopVoid("remove_canvas_history_media", { taskId, resultIndex });
}

/**
 * 生成结果记录的类型。历史名字：Rust 的 MediaType 本就含 "text"
 * （Context-IR 等文本产物），前端曾经手抄一份三变体 union 再拼上 "text"。
 */
export type GenerationResultMediaType = MediaType;

export type { SaveStatus };

export interface GenerationResultRecord {
  readonly displayName?: string | null | undefined;
  readonly taskId: string;
  readonly resultIndex: number;
  readonly mediaType: GenerationResultMediaType;
  readonly remoteTaskId: string | null;
  readonly source: unknown;
  readonly saveStatus: SaveStatus;
  readonly finalPath: string | null;
  readonly relativePath: string | null;
  readonly byteSize: number | null;
  readonly mimeType: string | null;
  readonly sha256: string | null;
  readonly savedAt: number | null;
  readonly error: unknown;
}

export interface ProviderCallRecord {
  readonly id: string;
  readonly taskId: string;
  readonly attemptId: string;
  readonly phase: string;
  /** 请求体。小报文是完整 JSON；大报文只带截断预览。 */
  readonly request: unknown;
  /** 请求体原始字节数。大于预览长度即说明正文已被省略。 */
  /** 请求体原始字节数。旧后端没有这个字段（前端字段一律 optional）。 */
  readonly requestBytes?: number | undefined;
  readonly sentAt: number | null;
  readonly responseReceivedAt: number | null;
  readonly durationMs: number | null;
  readonly httpStatus: number | null;
  readonly responseHeaders: unknown;
  /** 响应体（超长时已截断）。 */
  readonly rawResponse: string | null;
  /** 响应体原始字节数。大于返回长度即说明正文已被截断。 */
  /** 响应体原始字节数。旧后端没有这个字段（前端字段一律 optional）。 */
  readonly responseBytes?: number | null | undefined;
  readonly runtimeError: unknown;
}

export interface GenerationTaskDetail {
  readonly summary: GenerationTaskSummary;
  readonly logicalRequest: unknown;
  readonly resolvedRequest: unknown;
  readonly attempts: readonly unknown[];
  readonly calls: readonly ProviderCallRecord[];
  readonly events: readonly unknown[];
  readonly results: readonly GenerationResultRecord[];
  readonly textOutput: TextGenerationOutputRecord | null;
  readonly finalError: unknown;
}

/**
 * Status-only polling data: it carries no provider request/response bodies and no
 * resolved media payloads, so a status check never moves whole base64 assets over
 * the WebView IPC boundary.
 */
export interface GenerationTaskProgress {
  readonly summary: GenerationTaskSummary;
  /** 逻辑请求快照：提示词、参数与素材引用。 */
  readonly logicalRequest: unknown;
  readonly results: readonly (Pick<
    GenerationResultRecord,
    "taskId" | "resultIndex" | "mediaType" | "saveStatus" | "finalPath" | "error"
  > & { readonly source: unknown })[];
  /**
   * 文本任务的回答正文。文本生成没有媒体产物，正文就是交付物。
   *
   * optional：旧后端还没有这个字段。
   */
  readonly textOutput?: TextGenerationOutputRecord | null | undefined;
  readonly finalError: unknown;
  readonly submissionRejected?: boolean | undefined;
}

export interface TextGenerationOutputRecord {
  /** 应用从模型输出中提取、实际交付给节点的提示词正文。 */
  readonly optimizedPrompt: string;
  /** 未经过围栏剥离或业务清洗的完整模型文本。 */
  readonly rawModelOutput: string;
  /** Gemini 原生响应中可原样回传的模型 parts（含 thoughtSignature）。 */
  readonly geminiParts?: readonly PromptGeminiPart[] | undefined;
}

import type { MediaReferenceTarget as BackendMediaReferenceTarget } from "./bindings/MediaReferenceTarget";
import type { PromptSegment as BackendPromptSegment } from "./bindings/PromptSegment";

export type TextPromptSegment = Extract<BackendPromptSegment, { kind: "text" }>;
export type MediaReferencePromptSegment = Extract<
  BackendPromptSegment,
  { kind: "media_reference" }
>;
export type { PromptSegment };

/** @ 引用（mention）目标：契约去掉 url 变体——url 仅用于显式媒体输入，不进 mention 系统。 */
export type MediaReferenceTarget = Exclude<BackendMediaReferenceTarget, { kind: "url" }>;
export type UrlMediaReferenceTarget = Extract<BackendMediaReferenceTarget, { kind: "url" }>;
export type ExplicitMediaTarget = BackendMediaReferenceTarget;

export interface ExplicitMediaInput {
  readonly target: ExplicitMediaTarget;
  readonly role: string;
  readonly displayNameSnapshot: string;
  /** 前端先按连线、再按附件顺序分配的同类序号，即「图片N」中的 N。 */
  readonly typePosition?: number;
  /** 与同类编号一起冻结的全局序号，用于确定 content 数组顺序。 */
  readonly contentIndex?: number;
}

export interface StartGenerationCommand {
  /** 提交前分配的稳定任务身份，可用来查询本机回执。 */
  readonly clientTaskId?: string;
  /** 节点名称快照，仅用于本地历史和文件命名。 */
  readonly outputName?: string;
  /** 本地视频任务意图，仅用于参数校验及重试，不原样发送给供应商。 */
  readonly videoTaskType?: SeedanceTaskMode;
  /** Freeze the user's choice of file delivery alongside the cloud reference. */
  readonly useOriginalCloudMedia?: boolean;
  readonly canvasId: string;
  readonly sourceNodeId: string;
  readonly operation: GenerationOperation;
  readonly providerConnectionId: string;
  readonly modelDefinitionId: string;
  readonly prompt: readonly PromptSegment[];
  readonly explicitMedia?: readonly ExplicitMediaInput[];
  readonly parameters?: Record<string, unknown>;
  readonly generationCount?: number;
}

export interface GenerationTaskClient {
  start(this: void, command: StartGenerationCommand): Promise<string>;
  list(this: void, query: GenerationTaskListQuery): Promise<GenerationTaskPage>;
  get(this: void, taskId: string): Promise<GenerationTaskDetail>;
  getProgress(this: void, taskId: string): Promise<GenerationTaskProgress>;
  queryVideoTaskNow(this: void, taskId: string): Promise<void>;
  /** 仅请求供应商支持的撤销，供应商确认后返回已取消的记录。 */
  cancel(this: void, taskId: string): Promise<GenerationTaskDetail>;
}

export const generationClient: GenerationTaskClient = {
  start: async (command) => {
    const localUploads = (command.explicitMedia ?? []).filter((item) => {
      const kind = item.target.kind;
      return kind === "local_file" || kind === "local_base64_asset" || kind === "local_result" || kind === "local_asset";
    });
    if (localUploads.length > 0) {
      const allowed = await ensureUploadConsent({
        files: localUploads.map((item) => ({
          displayName: item.displayNameSnapshot,
          ...(item.target.kind === "local_file" ? { localPath: item.target.path } : {}),
        })),
        projectId: command.canvasId,
      });
      if (!allowed) throw new Error("已取消上传本地素材，未提交生成任务。");
    }
    if (command.clientTaskId) {
      return invokeDesktop("start_generation", stringSchema, { command });
    }
    const taskId = crypto.randomUUID();
    try {
      return await invokeDesktop("start_generation", stringSchema, {
        command: { ...command, clientTaskId: taskId },
      });
    } catch (error) {
      // The desktop can persist the task before the WebView receives the reply.
      const receipt = await generationClient.getProgress(taskId).catch(() => null);
      if (receipt?.summary.id === taskId) return taskId;
      throw error;
    }
  },
  list: (query) => invokeDesktop("list_generation_tasks", generationTaskPageSchema, { query }),
  get: (taskId) => invokeDesktop("get_generation_task", generationTaskDetailSchema, { taskId }),
  getProgress: (taskId) =>
    invokeDesktop("get_generation_task_progress", generationTaskProgressSchema, { taskId }),
  queryVideoTaskNow: (taskId) => invokeDesktopVoid("query_video_task_now", { taskId }),
  cancel: (taskId) => invokeDesktop("cancel_generation_task", generationTaskDetailSchema, { taskId }),
};

/**
 * 创作台文本生成的提交参数。
 *
 * 与 `StartGenerationCommand` 是两件事：媒体生成走统一任务管线，文本生成走
 * 文本模型通道（`start_text_generation`）——提交后**立刻**返回任务 ID，模型在
 * 后台跑，前端按任务轮询。走管线的话一次几十秒的模型调用会按住提交按钮。
 */
export interface StartTextGenerationCommand {
  readonly clientTaskId?: string;
  readonly videoPromptReverse?: boolean;
  readonly canvasId: string;
  readonly sourceNodeId: string;
  readonly providerConnectionId: string;
  readonly modelDefinitionId: string;
  readonly userPrompt: string;
  readonly contextHistory?: readonly PromptOptimizationContextEntry[];
  readonly multimodalInputs?: readonly PromptMultimodalInput[];
  readonly referenceInputs?: readonly PromptReferenceInput[];
}

export interface TextGenerationClient {
  start(this: void, command: StartTextGenerationCommand): Promise<string>;
}

async function assertMultimodalUploadConsent(command: {
  readonly canvasId?: string;
  readonly multimodalInputs?: readonly PromptMultimodalInput[];
}): Promise<void> {
  const inputs = command.multimodalInputs;
  if (!inputs || inputs.length === 0) return;
  const allowed = await ensureUploadConsent({
    files: inputs.map((item) => ({ displayName: item.displayName, localPath: item.localPath })),
    ...(command.canvasId ? { projectId: command.canvasId } : {}),
  });
  if (!allowed) throw new Error("已取消上传本地文件，未发送给模型服务。");
}

export const textGenerationClient: TextGenerationClient = {
  start: async (command) => {
    await assertMultimodalUploadConsent(command);
    return invokeDesktop("start_text_generation", stringSchema, { command });
  },
};

/** Create a separate final task from a reviewed draft using its frozen credential scope. */
export function promoteSeedanceDraft(taskId: string, resolution: import("./seedanceDraft").SeedanceDraftFinalResolution): Promise<string> {
  return invokeDesktop("promote_seedance_draft", stringSchema, { taskId, resolution });
}

/* ── 智能剪辑（video clip）合成请求 ───────────────────────────────────── */

/**
 * 智能剪辑模式键。与 Rust 侧 `VideoClipMode` 的 snake_case 序列化一一对应。
 *
 * 五个模式对应原站 liblib 的五个剪辑模式：默认模式 / 讲解视频 / 批量广告 /
 * 口播视频 / 素材混剪。
 */
export type VideoClipMode =
  "default" | "explainer_video" | "batch_ad" | "talking_head_video" | "smart_mix_cut";

/** 合成参数：比例 / 时长（秒）/ 清晰度。 */
export interface VideoClipParamsPayload {
  readonly aspectRatio: string;
  readonly durationSeconds: number;
  readonly resolution: string;
}

/** 一条参与合成的素材。槽位键与原站 `slotKey` 一致。 */
export interface VideoClipMaterialPayload {
  readonly slotKey: string;
  readonly nodeType: string;
  readonly displayName: string;
  readonly role: string;
  /** 文字槽位正文；媒体槽位为 null。 */
  readonly text: string | null;
  /** 媒体槽位的素材身份；文字槽位为 null。 */
  readonly target: ExplicitMediaTarget | null;
}

/** 智能剪辑合成命令。字段名与 Rust 侧 `StartVideoClipCommand` 一致（camelCase）。 */
export interface StartVideoClipCommand {
  readonly clientTaskId: string;
  readonly canvasId: string;
  readonly sourceNodeId: string;
  readonly mode: VideoClipMode;
  readonly prompt: string;
  readonly materials: readonly VideoClipMaterialPayload[];
  readonly params: VideoClipParamsPayload;
  readonly providerConnectionId: string;
  readonly modelDefinitionId: string;
  readonly operation: GenerationOperation;
  /**
   * 产物名：与 Rust 侧 `Option<String>` 对齐，显式给 `null` 表示不指定。
   * 不用可选字段（`?`）——那会让「忘了传」与「明确不要」变成同一种请求。
   */
  readonly outputName: string | null;
}

export interface VideoClipClient {
  /** 发起合成；返回生成任务 id（与既有生成任务同一套管线）。 */
  start(this: void, command: StartVideoClipCommand): Promise<string>;
}

export const videoClipClient: VideoClipClient = {
  start: (command) => invokeDesktop("start_video_clip", stringSchema, { command }),
};

export async function renameGenerationResult(
  taskId: string,
  resultIndex: number,
  name: string,
): Promise<void> {
  await invokeDesktopVoid("rename_generation_result", { taskId, resultIndex, name });
}

export type { RemoteVideoTaskStatus };

export interface RemoteVideoTaskQuery {
  readonly providerConnectionId: string;
  readonly tokenGroup?: string | null;
  /** Provider list timestamps use Unix seconds; local history uses milliseconds. */
  readonly startTimestamp?: number | null;
  readonly endTimestamp?: number | null;
  readonly status?: RemoteVideoTaskStatus | null;
  readonly page?: number;
  readonly pageSize?: number;
}

export interface RemoteVideoTask {
  readonly taskId: string;
  readonly submitTime: number;
  readonly startTime: number;
  readonly finishTime: number;
  readonly status: string;
  readonly progress: string;
  readonly videoUrl: string | null;
  readonly failureReason: string | null;
  readonly promptTokens: number;
  readonly completionTokens: number;
  readonly localTaskId: string | null;
  readonly localTaskStatus: GenerationTaskStatus | null;
  readonly canResumePolling: boolean;
}

export interface RemoteVideoTaskPage {
  readonly page: number;
  readonly pageSize: number;
  readonly total: number;
  readonly items: readonly RemoteVideoTask[];
}

export interface RemoteVideoTaskClient {
  list(this: void, query: RemoteVideoTaskQuery): Promise<RemoteVideoTaskPage>;
  restore(this: void, command: {
    readonly providerConnectionId: string;
    readonly tokenGroup?: string | null | undefined;
    readonly remoteTaskId: string;
    readonly submitTime: number;
  }): Promise<GenerationResultRecord>;
}

export const remoteVideoTaskClient: RemoteVideoTaskClient = {
  list: (command) =>
    invokeDesktop("list_remote_video_tasks", remoteVideoTaskPageSchema, { command }),
  restore: (command) => invokeDesktop("restore_remote_video", generationResultRecordSchema, { command }),
};

/** 画布文档（本地 SQLite 持久化），document 为版本化的画布状态 JSON。 */
export interface CanvasDocumentRecord {
  readonly id: string;
  readonly title: string;
  readonly document: unknown;
  readonly revision: number;
  readonly createdAt: number;
  readonly updatedAt: number;
}

export type CanvasDocumentSummary = Omit<CanvasDocumentRecord, "document">;

export interface SaveCanvasDocumentCommand {
  readonly id: string;
  readonly title: string;
  readonly document: unknown;
  readonly expectedRevision?: number | null;
}

export interface CanvasDocumentClient {
  list(this: void): Promise<readonly CanvasDocumentSummary[]>;
  save(this: void, command: SaveCanvasDocumentCommand): Promise<CanvasDocumentRecord>;
  get(this: void, canvasId: string): Promise<CanvasDocumentRecord>;
  delete(this: void, canvasId: string): Promise<void>;
}

export const canvasDocumentClient: CanvasDocumentClient = {
  list: () => invokeDesktop("list_canvas_documents", canvasDocumentSummariesSchema),
  save: (command) =>
    invokeDesktop("save_canvas_document", canvasDocumentRecordSchema, {
      command,
    }),
  get: (canvasId) => invokeDesktop("get_canvas_document", canvasDocumentRecordSchema, { canvasId }),
  delete: (canvasId) => invokeDesktopVoid("delete_canvas_document", { canvasId }),
};

/** 应用内本地 MCP 服务的连接信息。URL 含本机访问令牌，只显示在当前桌面应用里。 */
export interface CanvasMcpInfo {
  readonly running: boolean;
  readonly url: string | null;
  readonly command: string | null;
  readonly error: string | null;
}

export const canvasMcpInfoSchema = v.object({
  running: v.boolean(),
  url: v.nullable(v.string()),
  command: v.nullable(v.string()),
  error: v.nullable(v.string()),
});

export const canvasMcpClient = {
  info: (): Promise<CanvasMcpInfo> => invokeDesktop("canvas_mcp_info", canvasMcpInfoSchema),
  installCodexPlugin: (): Promise<void> => invokeDesktopVoid("install_canvas_codex_plugin"),
};

/**
 * 窗口关闭兜底。
 *
 * Rust 侧给「先存后关」的关闭流程上了一个看门狗：JS 侧没接住关闭请求时，超时
 * 后强制销毁窗口——渲染进程崩了以后 JS 根本不会跑，原生关闭又被 Tauri 的
 * `prevent_close` 吞掉，窗口会永远关不掉，只能任务管理器。
 *
 * 前端明确「保存失败、窗口保持打开」时要调 `cancelForcedClose` 把看门狗撤掉：
 * 这时窗口的去留由前端决定，不能再被兜底强杀（否则与「窗口保持打开」的提示
 * 自相矛盾）。
 */
export type NotificationTaskKind = "generation" | "export" | "download" | "agent";
export type AgentCompletionNotification = "inApp" | "system" | "off";

export interface AuthorizedComputerApp {
  readonly id: string;
  readonly name: string;
  readonly target: string;
  readonly authorizedAt: string;
}

export interface GeneralSettings {
  readonly showInTray: boolean;
  readonly launchAtLogin: boolean;
  readonly keepAwake: boolean;
  readonly autoDownloadUpdates: boolean;
  readonly notifyGeneration: boolean;
  readonly notifyExport: boolean;
  readonly notifyDownload: boolean;
  readonly highPerformanceCanvas: boolean;
  readonly agentAutoGenerate: boolean;
  readonly agentCompletionNotification: AgentCompletionNotification;
  readonly computerUseEnabled: boolean;
  readonly computerAllowLocalFiles: boolean;
  readonly computerAllowShellCommand: boolean;
  readonly computerAllowOpenExternal: boolean;
  readonly computerConfirmBeforeRun: boolean;
  readonly computerAllowAnyApp: boolean;
  readonly computerBrowserEnabled: boolean;
  readonly computerBrowserAllowAllSites: boolean;
  readonly computerBrowserAllowedSites: readonly string[];
  readonly computerBrowserBlockedSites: readonly string[];
  readonly computerAuthorizedApps: readonly AuthorizedComputerApp[];
  readonly cacheLimitMb: number;
  readonly cacheDirectory: string | null;
  readonly defaultProjectRoot: string | null;
  readonly previousProjectRoots: readonly string[];
}

export interface SaveGeneralSettingsPatch {
  readonly showInTray?: boolean;
  readonly launchAtLogin?: boolean;
  readonly keepAwake?: boolean;
  readonly autoDownloadUpdates?: boolean;
  readonly notifyGeneration?: boolean;
  readonly notifyExport?: boolean;
  readonly notifyDownload?: boolean;
  readonly highPerformanceCanvas?: boolean;
  readonly agentAutoGenerate?: boolean;
  readonly agentCompletionNotification?: AgentCompletionNotification;
  readonly computerUseEnabled?: boolean;
  readonly computerAllowLocalFiles?: boolean;
  readonly computerAllowShellCommand?: boolean;
  readonly computerAllowOpenExternal?: boolean;
  readonly computerConfirmBeforeRun?: boolean;
  readonly computerAllowAnyApp?: boolean;
  readonly computerBrowserEnabled?: boolean;
  readonly computerBrowserAllowAllSites?: boolean;
  readonly computerBrowserAllowedSites?: readonly string[];
  readonly computerBrowserBlockedSites?: readonly string[];
  readonly computerAuthorizedApps?: readonly AuthorizedComputerApp[];
  readonly cacheLimitMb?: number;
  readonly cacheDirectory?: string | null;
  readonly defaultProjectRoot?: string | null;
  readonly previousProjectRoots?: readonly string[];
}

export interface ProjectCacheEntry {
  readonly canvasId: string;
  readonly title: string;
  readonly usedBytes: number;
  readonly fileCount: number;
  readonly updatedAt: string;
  readonly busy: boolean;
}

export interface CacheStatus {
  readonly usedBytes: number;
  readonly previewCacheBytes: number;
  readonly thumbnailCacheBytes: number;
  readonly fileCount: number;
  readonly activeDirectory: string;
  readonly defaultDirectory: string;
  readonly customDirectory: string | null;
  readonly limitMb: number;
  readonly directoryAvailable: boolean;
  readonly projectCaches: readonly ProjectCacheEntry[];
}

let highPerformanceCanvasEnabled = true;
const highPerformanceCanvasListeners = new Set<() => void>();

export function getHighPerformanceCanvasEnabled(): boolean {
  return highPerformanceCanvasEnabled;
}

export function setHighPerformanceCanvasEnabled(enabled: boolean): void {
  if (highPerformanceCanvasEnabled === enabled) return;
  highPerformanceCanvasEnabled = enabled;
  for (const listener of highPerformanceCanvasListeners) listener();
}

export function subscribeHighPerformanceCanvas(listener: () => void): () => void {
  highPerformanceCanvasListeners.add(listener);
  return () => {
    highPerformanceCanvasListeners.delete(listener);
  };
}

let agentAutoGenerateEnabled = false;
let agentCompletionNotificationMode: AgentCompletionNotification = "inApp";

export interface AgentSettingsUpdate {
  readonly autoGenerate: boolean;
  readonly completionNotification: AgentCompletionNotification;
  readonly changedAutoGenerate: boolean;
  readonly changedNotification: boolean;
}

const agentSettingsListeners = new Set<(update: AgentSettingsUpdate) => void>();

export function getAgentAutoGenerateEnabled(): boolean {
  return agentAutoGenerateEnabled;
}

export function getAgentCompletionNotification(): AgentCompletionNotification {
  return agentCompletionNotificationMode;
}

function syncAgentSettings(
  autoGenerate: boolean,
  completionNotification: AgentCompletionNotification,
  changedAutoGenerate: boolean,
  changedNotification: boolean,
): void {
  const prevAuto = agentAutoGenerateEnabled;
  const prevNotify = agentCompletionNotificationMode;
  agentAutoGenerateEnabled = autoGenerate;
  agentCompletionNotificationMode = completionNotification;
  if (!changedAutoGenerate && !changedNotification && prevAuto === autoGenerate && prevNotify === completionNotification) {
    return;
  }
  const update: AgentSettingsUpdate = {
    autoGenerate,
    completionNotification,
    changedAutoGenerate,
    changedNotification,
  };
  for (const listener of agentSettingsListeners) listener(update);
}

export function subscribeAgentSettings(listener: (update: AgentSettingsUpdate) => void): () => void {
  agentSettingsListeners.add(listener);
  return () => {
    agentSettingsListeners.delete(listener);
  };
}

export interface ComputerUseSettings {
  readonly enabled: boolean;
  readonly allowLocalFiles: boolean;
  readonly allowShellCommand: boolean;
  readonly allowOpenExternal: boolean;
  readonly confirmBeforeRun: boolean;
  readonly allowAnyApp: boolean;
  readonly browserEnabled: boolean;
  readonly browserAllowAllSites: boolean;
  readonly browserAllowedSites: readonly string[];
  readonly browserBlockedSites: readonly string[];
  readonly authorizedApps: readonly AuthorizedComputerApp[];
}

let computerUseSettingsState: ComputerUseSettings = {
  enabled: true,
  allowLocalFiles: true,
  allowShellCommand: true,
  allowOpenExternal: true,
  confirmBeforeRun: true,
  allowAnyApp: false,
  browserEnabled: true,
  browserAllowAllSites: false,
  browserAllowedSites: [],
  browserBlockedSites: [],
  authorizedApps: [],
};

const computerUseSettingsListeners = new Set<(settings: ComputerUseSettings) => void>();

export function getComputerUseSettings(): ComputerUseSettings {
  return computerUseSettingsState;
}

function syncComputerUseSettings(next: ComputerUseSettings): void {
  computerUseSettingsState = next;
  for (const listener of computerUseSettingsListeners) listener(next);
}

export function subscribeComputerUseSettings(
  listener: (settings: ComputerUseSettings) => void,
): () => void {
  computerUseSettingsListeners.add(listener);
  return () => {
    computerUseSettingsListeners.delete(listener);
  };
}

export const generalSettingsClient = {
  async get(): Promise<GeneralSettings> {
    const payload = await invokeDesktop("get_general_settings", generalSettingsSchema);
    setHighPerformanceCanvasEnabled(payload.highPerformanceCanvas);
    syncAgentSettings(payload.agentAutoGenerate, payload.agentCompletionNotification, false, false);
    syncComputerUseSettings({
      enabled: payload.computerUseEnabled,
      allowLocalFiles: payload.computerAllowLocalFiles,
      allowShellCommand: payload.computerAllowShellCommand,
      allowOpenExternal: payload.computerAllowOpenExternal,
      confirmBeforeRun: payload.computerConfirmBeforeRun,
      allowAnyApp: payload.computerAllowAnyApp,
      browserEnabled: payload.computerBrowserEnabled,
      browserAllowAllSites: payload.computerBrowserAllowAllSites,
      browserAllowedSites: payload.computerBrowserAllowedSites,
      browserBlockedSites: payload.computerBrowserBlockedSites,
      authorizedApps: payload.computerAuthorizedApps,
    });
    return {
      showInTray: payload.showInTray,
      launchAtLogin: payload.launchAtLogin,
      keepAwake: payload.keepAwake,
      autoDownloadUpdates: payload.autoDownloadUpdates,
      notifyGeneration: payload.notifyGeneration,
      notifyExport: payload.notifyExport,
      notifyDownload: payload.notifyDownload,
      highPerformanceCanvas: payload.highPerformanceCanvas,
      agentAutoGenerate: payload.agentAutoGenerate,
      agentCompletionNotification: payload.agentCompletionNotification,
      computerUseEnabled: payload.computerUseEnabled,
      computerAllowLocalFiles: payload.computerAllowLocalFiles,
      computerAllowShellCommand: payload.computerAllowShellCommand,
      computerAllowOpenExternal: payload.computerAllowOpenExternal,
      computerConfirmBeforeRun: payload.computerConfirmBeforeRun,
      computerAllowAnyApp: payload.computerAllowAnyApp,
      computerBrowserEnabled: payload.computerBrowserEnabled,
      computerBrowserAllowAllSites: payload.computerBrowserAllowAllSites,
      computerBrowserAllowedSites: payload.computerBrowserAllowedSites,
      computerBrowserBlockedSites: payload.computerBrowserBlockedSites,
      computerAuthorizedApps: payload.computerAuthorizedApps,
      cacheLimitMb: payload.cacheLimitMb,
      cacheDirectory: payload.cacheDirectory ?? null,
      defaultProjectRoot: payload.defaultProjectRoot ?? null,
      previousProjectRoots: payload.previousProjectRoots ?? [],
    };
  },
  async save(patch: SaveGeneralSettingsPatch): Promise<GeneralSettings> {
    const payload = await invokeDesktop("save_general_settings", generalSettingsSchema, { patch });
    setHighPerformanceCanvasEnabled(payload.highPerformanceCanvas);
    syncAgentSettings(
      payload.agentAutoGenerate,
      payload.agentCompletionNotification,
      patch.agentAutoGenerate !== undefined,
      patch.agentCompletionNotification !== undefined,
    );
    syncComputerUseSettings({
      enabled: payload.computerUseEnabled,
      allowLocalFiles: payload.computerAllowLocalFiles,
      allowShellCommand: payload.computerAllowShellCommand,
      allowOpenExternal: payload.computerAllowOpenExternal,
      confirmBeforeRun: payload.computerConfirmBeforeRun,
      allowAnyApp: payload.computerAllowAnyApp,
      browserEnabled: payload.computerBrowserEnabled,
      browserAllowAllSites: payload.computerBrowserAllowAllSites,
      browserAllowedSites: payload.computerBrowserAllowedSites,
      browserBlockedSites: payload.computerBrowserBlockedSites,
      authorizedApps: payload.computerAuthorizedApps,
    });
    return {
      showInTray: payload.showInTray,
      launchAtLogin: payload.launchAtLogin,
      keepAwake: payload.keepAwake,
      autoDownloadUpdates: payload.autoDownloadUpdates,
      notifyGeneration: payload.notifyGeneration,
      notifyExport: payload.notifyExport,
      notifyDownload: payload.notifyDownload,
      highPerformanceCanvas: payload.highPerformanceCanvas,
      agentAutoGenerate: payload.agentAutoGenerate,
      agentCompletionNotification: payload.agentCompletionNotification,
      computerUseEnabled: payload.computerUseEnabled,
      computerAllowLocalFiles: payload.computerAllowLocalFiles,
      computerAllowShellCommand: payload.computerAllowShellCommand,
      computerAllowOpenExternal: payload.computerAllowOpenExternal,
      computerConfirmBeforeRun: payload.computerConfirmBeforeRun,
      computerAllowAnyApp: payload.computerAllowAnyApp,
      computerBrowserEnabled: payload.computerBrowserEnabled,
      computerBrowserAllowAllSites: payload.computerBrowserAllowAllSites,
      computerBrowserAllowedSites: payload.computerBrowserAllowedSites,
      computerBrowserBlockedSites: payload.computerBrowserBlockedSites,
      computerAuthorizedApps: payload.computerAuthorizedApps,
      cacheLimitMb: payload.cacheLimitMb,
      cacheDirectory: payload.cacheDirectory ?? null,
      defaultProjectRoot: payload.defaultProjectRoot ?? null,
      previousProjectRoots: payload.previousProjectRoots ?? [],
    };
  },
  async openSystemNotificationSettings(): Promise<void> {
    await invokeDesktopVoid("open_system_notification_settings");
  },
  async openSystemComputerPermissions(): Promise<void> {
    await invokeDesktopVoid("open_system_computer_permissions");
  },
  async getCacheStatus(): Promise<CacheStatus> {
    const payload = await invokeDesktop("get_cache_status", cacheStatusSchema);
    return {
      usedBytes: payload.usedBytes,
      previewCacheBytes: payload.previewCacheBytes,
      thumbnailCacheBytes: payload.thumbnailCacheBytes,
      fileCount: payload.fileCount,
      activeDirectory: payload.activeDirectory,
      defaultDirectory: payload.defaultDirectory,
      customDirectory: payload.customDirectory ?? null,
      limitMb: payload.limitMb,
      directoryAvailable: payload.directoryAvailable,
      projectCaches: payload.projectCaches,
    };
  },
  async clearCache(): Promise<CacheStatus> {
    const payload = await invokeDesktop("clear_app_cache", cacheStatusSchema);
    return {
      usedBytes: payload.usedBytes,
      previewCacheBytes: payload.previewCacheBytes,
      thumbnailCacheBytes: payload.thumbnailCacheBytes,
      fileCount: payload.fileCount,
      activeDirectory: payload.activeDirectory,
      defaultDirectory: payload.defaultDirectory,
      customDirectory: payload.customDirectory ?? null,
      limitMb: payload.limitMb,
      directoryAvailable: payload.directoryAvailable,
      projectCaches: payload.projectCaches,
    };
  },
  async clearProjectCache(canvasId: string): Promise<CacheStatus> {
    const payload = await invokeDesktop("clear_project_cache", cacheStatusSchema, { canvasId });
    return {
      usedBytes: payload.usedBytes,
      previewCacheBytes: payload.previewCacheBytes,
      thumbnailCacheBytes: payload.thumbnailCacheBytes,
      fileCount: payload.fileCount,
      activeDirectory: payload.activeDirectory,
      defaultDirectory: payload.defaultDirectory,
      customDirectory: payload.customDirectory ?? null,
      limitMb: payload.limitMb,
      directoryAvailable: payload.directoryAvailable,
      projectCaches: payload.projectCaches,
    };
  },
  async openLogDirectory(): Promise<string> {
    return invokeDesktop("open_log_directory", stringSchema);
  },
  async exportDiagnosticLogs(destinationPath: string): Promise<{
    readonly path: string;
    readonly fileCount: number;
    readonly totalBytes: number;
  }> {
    const payload = await invokeDesktop("export_diagnostic_logs", diagnosticExportResultSchema, {
      destinationPath,
    });
    return {
      path: payload.path,
      fileCount: payload.fileCount,
      totalBytes: payload.totalBytes,
    };
  },
};

export function notifyTaskEvent(kind: NotificationTaskKind, title: string, body: string): void {
  if (!isDesktopRuntime()) return;
  void invokeDesktopVoid("send_task_notification", { kind, title, body }).catch(() => undefined);
}

export const windowCloseClient = {
  cancelForcedClose: (): Promise<void> => invokeDesktopVoid("cancel_forced_window_close"),
  completeClose: (): Promise<"hidden" | "quit" | "close"> =>
    invokeDesktop("complete_main_window_close", mainWindowCloseActionSchema),
};

/** 文本模型请求注入系统提示词的历史上下文条目。 */
export type PromptGeminiPart = Readonly<Record<string, unknown>>;

export interface PromptOptimizationContextEntry {
  readonly role: string;
  readonly content: string;
  /** Gemini 原生响应的模型轮次 parts；assistant 条目原样回传，其他模型协议忽略。 */
  readonly geminiParts?: readonly PromptGeminiPart[] | undefined;
}

/**
 * 连入提示词节点、供视觉理解的图片素材（画布连线顺序即图片传入顺序）。
 * 后端会取回素材字节并以 Base64 图片内容块注入文本模型请求。
 */
export interface PromptVisionImageInput {
  /** 普通画布素材引用；与 dataUrl 二选一。 */
  readonly target?: MediaReferenceTarget;
  /** 爆款视频复刻节点在本地 WebView 生成的带时间码联系表。 */
  readonly dataUrl?: string;
  readonly displayName: string;
}

/** 剧本节点直接选择的本地多模态素材；后端在发送时读取并校验文件签名。 */
export type PromptMaterialKind = "image" | "audio" | "video" | "document";

export interface PromptMultimodalInput {
  readonly localPath: string;
  readonly displayName: string;
  readonly kind: PromptMaterialKind;
  readonly mimeType: string;
}

/** 文件选择器返回的持久化元数据；正文仍留在本地文件中，不写入画布 JSON。 */
export interface PickedPromptMaterial extends PromptMultimodalInput {
  readonly byteSize: number;
}

/** 连线素材保留来源身份，后端在每次请求时读取实际媒体正文。 */
export interface PromptReferenceInput {
  readonly target: MediaReferenceTarget;
  readonly displayName: string;
}

export interface OptimizeVideoPromptCommand {
  readonly directorStyleKey?: string;
  /** 用于把文本模型调用归档到当前画布与来源节点；旧调用方可省略。 */
  readonly canvasId?: string;
  readonly sourceNodeId?: string;
  readonly providerConnectionId: string;
  readonly modelDefinitionId: string;
  readonly mode: "general_prompt" | "video_prompt" | "screenplay";
  /** 悬浮文本生成器走通用文本合同，不加载视频提示词技能。 */
  readonly generalText?: boolean;
  /** 脚本生成器使用后端内置的结构化分镜合同。 */
  readonly scriptGenerator?: boolean;
  readonly scriptTargetSeconds?: number | undefined;
  /** 针对既有镜头智能合成图片及视频提示词。 */
  readonly scriptPromptCompose?: boolean;
  readonly userPrompt: string;
  /** 提示词节点的执行意图；旧版视频节点省略时由后端按 optimize 处理。 */
  readonly task?: "generate" | "optimize";
  readonly contextHistory?: readonly PromptOptimizationContextEntry[];
  /** 连入提示词节点的图片素材（按连线顺序）；省略时按纯文本调用。 */
  readonly visionImages?: readonly PromptVisionImageInput[];
  /** 剧本节点直接选择的图片、音频、视频或文档素材。 */
  readonly multimodalInputs?: readonly PromptMultimodalInput[];
  readonly referenceInputs?: readonly PromptReferenceInput[];
}

export interface OptimizedPromptResult {
  /** 仅含优化后的提示词正文（后端已剥离问题分析、优化说明等无关部分）。 */
  readonly optimizedPrompt: string;
  readonly rawModelOutput: string;
  /** Gemini 原生响应中可原样回传的模型 parts（含 thoughtSignature）。 */
  readonly geminiParts?: readonly PromptGeminiPart[] | undefined;
}

export interface PromptNodeClient {
  run(this: void, command: OptimizeVideoPromptCommand, clientTaskId?: string): Promise<OptimizedPromptResult>;
}

export const promptNodeClient: PromptNodeClient = {
  run: async (command, clientTaskId) => {
    await assertMultimodalUploadConsent(command);
    return invokeDesktop("run_prompt_node", optimizedPromptResultSchema, { command, clientTaskId });
  },
};

/**
 * 文本节点悬浮生成器面板的「翻译提示词」请求。
 *
 * 逆向规格：docs/integrations/liblib-text-node-re.md 第 4.6 节（原站是
 * `POST /api/canva/translate`）；本项目走自己的文本模型链路，
 * 译文直接回填面板输入框。
 */
export interface TranslateCanvasTextCommand {
  readonly providerConnectionId: string;
  readonly modelDefinitionId: string;
  readonly text: string;
  /** 目标语言：只接受 `English` / `Chinese`。 */
  readonly targetLanguage: "English" | "Chinese";
  readonly canvasId?: string;
  readonly sourceNodeId?: string;
}

export interface TranslateCanvasTextResult {
  readonly translatedText: string;
  readonly targetLanguage: string;
  /** 本次文本调用落进生成任务表的任务 id，便于在历史里追溯这次翻译。 */
  readonly taskId: string;
}

export interface TranslateCanvasTextClient {
  run(this: void, command: TranslateCanvasTextCommand): Promise<TranslateCanvasTextResult>;
}

export const translateCanvasTextClient: TranslateCanvasTextClient = {
  run: (command) =>
    invokeDesktop("translate_canvas_text", translateCanvasTextResultSchema, { command }),
};

export type GenerationEventName =
  | "generation:created"
  | "generation:state-changed"
  | "generation:text-delta"
  | "generation:result-ready"
  | "generation:result-saved"
  | "generation:result-save-progress"
  | "generation:polling-stopped"
  | "generation:retry"
  | "generation:retry-exhausted";

/**
 * 文本模型正在生成的正文增量。
 *
 * `delta` 是**本次新增**的片段，前端按节点累加即可；后端已按时间节流（约 120ms），
 * 因此事件频率有上限，不会把画布重渲染打满。任务结束时会再补发一次尾部增量。
 */
export interface GenerationTextDeltaEvent {
  readonly taskId: string;
  /** 发起本轮文本调用的画布节点 key；前端按它路由到对应节点。 */
  readonly sourceNodeId: string;
  readonly canvasId: string;
  readonly delta: string;
}

export function subscribeGenerationTextDeltas(handler: (event: GenerationTextDeltaEvent) => void): () => void {
  return subscribeBackendEvent("generation:text-delta", generationTextDeltaEventSchema, handler);
}

export interface GenerationStateChangedEvent {
  readonly taskId: string;
  readonly status: GenerationTaskStatus;
  readonly progress: number | null;
  readonly error: unknown;
}

export interface GenerationResultSavedEvent {
  readonly taskId: string;
  readonly result: GenerationResultRecord;
}

export interface GenerationResultReadyEvent {
  readonly taskId: string;
  readonly result: GenerationResultRecord;
  /** 仅用于当前会话预览；本地保存完成后由 result-saved 提供 finalPath。 */
  readonly previewSrc: string | null;
}

export interface GenerationResultSaveProgress {
  readonly taskId: string;
  readonly resultIndex: number;
  readonly received: number;
  readonly total: number | null;
  readonly bytesPerSec: number;
}

export interface GenerationRetryEvent {
  readonly taskId: string;
  readonly retry: number;
  readonly maxRetries: number;
  readonly delayMs: number;
  readonly queryOnly: boolean;
  readonly reason: unknown;
  readonly risk: string;
}

export const GENERATION_EVENT_NAMES: readonly GenerationEventName[] = [
  "generation:created",
  "generation:state-changed",
  "generation:text-delta",
  "generation:result-ready",
  "generation:result-saved",
  "generation:result-save-progress",
  "generation:polling-stopped",
  "generation:retry",
  "generation:retry-exhausted",
];

const GENERATION_EVENT_SCHEMAS = {
  "generation:created": generationCreatedEventSchema,
  "generation:state-changed": generationStateChangedEventSchema,
  "generation:text-delta": generationTextDeltaEventSchema,
  "generation:result-ready": generationResultReadyEventSchema,
  "generation:result-saved": generationResultSavedEventSchema,
  "generation:result-save-progress": generationResultSaveProgressEventSchema,
  "generation:polling-stopped": generationPollingStoppedEventSchema,
  "generation:retry": generationRetryEventSchema,
  "generation:retry-exhausted": generationRetryExhaustedEventSchema,
} as const satisfies Record<GenerationEventName, v.GenericSchema>;

/** 生成事件订阅建立次数：>1 说明调用方处理器引用不稳定，事件存在丢失风险。 */
let generationEventSubscriptionCount = 0;

export function subscribeGenerationEvents(
  handler: (eventName: GenerationEventName, payload: unknown) => void,
): () => void {
  // 订阅期数只在挂载时增长一次；调用方必须保证不会反复重建订阅——`result-ready` 与
  // `result-saved` 之间如果有一次退订/重订，图片结果的那次保存事件就会被静默丢弃，
  // 卡片永久停在「正在保存本地副本」。这里把期数记进日志，便于日后回看是否又出现抖动。
  generationEventSubscriptionCount += 1;
  if (generationEventSubscriptionCount > 1) {
    frontendLog(
      "warn",
      `[generation] 生成事件订阅被重复建立（第 ${generationEventSubscriptionCount} 次）：处理器引用不稳定会导致事件丢失`,
    );
  }
  const unlistenFns = GENERATION_EVENT_NAMES.map((name) =>
    subscribeBackendEvent(name, GENERATION_EVENT_SCHEMAS[name], (payload) =>
      handler(name, payload),
    ),
  );
  return () => {
    for (const unlisten of unlistenFns) unlisten();
  };
}

export function toMediaSrc(filePath: string): string {
  return isDesktopRuntime() ? convertFileSrc(filePath) : filePath;
}

export function formatBytes(bytes: number | null): string | null {
  if (bytes == null || !Number.isFinite(bytes) || bytes <= 0) return null;
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
}

function formatSizeLabel(bytes: number): string {
  if (!Number.isFinite(bytes) || bytes <= 0) return "0 B";
  if (bytes < 1024) return `${Math.round(bytes)} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
}

function formatEta(seconds: number): string | null {
  if (!Number.isFinite(seconds) || seconds <= 0) return null;
  if (seconds < 45) return "不到 1 分钟";
  const minutes = Math.round(seconds / 60);
  if (minutes < 60) return `约 ${minutes} 分钟`;
  return `约 ${Math.round(minutes / 60)} 小时`;
}

/** 生成结果正在落盘时的中文进度：已下/总量 · 速度 · 剩余时间。 */
export function formatSaveProgress(
  progress: Pick<GenerationResultSaveProgress, "received" | "total" | "bytesPerSec">,
): string {
  const received = formatSizeLabel(progress.received);
  const speed = progress.bytesPerSec > 0 ? `${formatSizeLabel(progress.bytesPerSec)}/s` : null;
  if (progress.total != null && progress.total > 0) {
    const total = formatSizeLabel(progress.total);
    const remaining = Math.max(0, progress.total - progress.received);
    const eta = progress.bytesPerSec > 0 ? formatEta(remaining / progress.bytesPerSec) : null;
    return [`正在保存 ${received} / ${total}`, speed, eta].filter(Boolean).join(" · ");
  }
  return [`正在保存 ${received}`, speed].filter(Boolean).join(" · ");
}

// ---------- 网络爆款视频下载（内置 yt-dlp 引擎） ----------

export type { VideoDownloadStatus };

export type { VideoDownloaderEngineState };

/** B 站画质路由：best=最高可用画质；sd480=未登录封顶 480P。 */
export type { VideoDownloadQualityMode };

/** 本次真实下载实际使用的来源；none 表示未携带 Cookies。 */
export type { VideoDownloadCredentialSource };

export interface VideoDownloadJobRecord {
  readonly jobId: string;
  readonly url: string;
  readonly status: VideoDownloadStatus;
  /** 0-100；引擎准备阶段为 null。 */
  readonly progress: number | null;
  readonly finalPath: string | null;
  readonly fileName: string | null;
  /** 本次任务实际采用的画质路由；非 B 站为 null。 */
  readonly qualityMode: VideoDownloadQualityMode | null;
  /** 面向用户的中文画质说明（B 站下载时给出）。 */
  readonly qualityHint: string | null;
  /** B 站成片下载后是否已自动去除右上角水印（非 B 站恒为 false）。 */
  readonly watermarkRemoved: boolean;
  /** 自动来源预检期间为 null，真实下载启动时才确定。 */
  readonly credentialSource?: VideoDownloadCredentialSource | null | undefined;
  /** 自动模式当前候选的预检状态；选定来源或结束时清空。 */
  readonly probeStatus?: string | null | undefined;
  readonly error: string | null;
  readonly createdAt: number;
  readonly updatedAt: number;
}

export interface VideoDownloaderEngineStatus {
  readonly state: VideoDownloaderEngineState;
  readonly version: string | null;
  readonly binaryPath: string | null;
  readonly cookiesInstalled: boolean;
  /** 浏览器模式仅保存浏览器名；Cookies 在每次下载时由 yt-dlp 读取。 */
  readonly cookieBrowser?: VideoDownloaderCookieBrowser | null | undefined;
  /** 已导入的 cookies.txt 是否含 B 站登录态（SESSDATA）。 */
  readonly bilibiliLoggedIn: boolean;
  readonly lastError: string | null;
}

export type { VideoDownloaderCookieBrowser };

export interface VideoDownloaderClient {
  getEngine: () => Promise<VideoDownloaderEngineStatus>;
  installEngine: () => Promise<VideoDownloaderEngineStatus>;
  updateEngine: () => Promise<VideoDownloaderEngineStatus>;
  importCookies: (sourcePath: string) => Promise<VideoDownloaderEngineStatus>;
  setCookieBrowser: (
    browser: VideoDownloaderCookieBrowser | null,
  ) => Promise<VideoDownloaderEngineStatus>;
  clearCookies: () => Promise<VideoDownloaderEngineStatus>;
  startDownload: (url: string) => Promise<VideoDownloadJobRecord>;
  getJob: (jobId: string) => Promise<VideoDownloadJobRecord>;
  cancelJob: (jobId: string) => Promise<VideoDownloadJobRecord>;
}

export const videoDownloaderClient: VideoDownloaderClient = {
  getEngine: () => invokeDesktop("get_video_downloader_engine", videoDownloaderEngineStatusSchema),
  installEngine: () =>
    invokeDesktop("install_video_downloader_engine", videoDownloaderEngineStatusSchema),
  updateEngine: () =>
    invokeDesktop("update_video_downloader_engine", videoDownloaderEngineStatusSchema),
  importCookies: (sourcePath) =>
    invokeDesktop("import_downloader_cookies", videoDownloaderEngineStatusSchema, { sourcePath }),
  setCookieBrowser: (browser) =>
    invokeDesktop("set_downloader_cookie_browser", videoDownloaderEngineStatusSchema, { browser }),
  clearCookies: () => invokeDesktop("clear_downloader_cookies", videoDownloaderEngineStatusSchema),
  startDownload: (url) =>
    invokeDesktop("start_video_download", videoDownloadJobRecordSchema, {
      command: { url },
    }),
  getJob: (jobId) =>
    invokeDesktop("get_video_download_job", videoDownloadJobRecordSchema, { jobId }),
  cancelJob: (jobId) =>
    invokeDesktop("cancel_video_download", videoDownloadJobRecordSchema, { jobId }),
};

// ---------- 画布视频抽帧（复用内置 FFmpeg 引擎） ----------

export type { VideoFrameExtractionStatus };

/** 单张抽帧结果。 */
export interface ExtractedFrame {
  /** 图片文件绝对路径（桌面端经 convertFileSrc 展示）。 */
  readonly path: string;
  /** 抽取时刻（秒）。 */
  readonly timestampSeconds: number;
  readonly width: number;
  readonly height: number;
}

export interface VideoFrameExtractionJobRecord {
  readonly jobId: string;
  /** 输入视频的绝对路径。 */
  readonly videoPath: string;
  readonly status: VideoFrameExtractionStatus;
  /** 0-100；引擎准备阶段为 null。 */
  readonly progress: number | null;
  readonly frames: readonly ExtractedFrame[];
  readonly error: string | null;
  readonly createdAt: number;
  readonly updatedAt: number;
}

export interface VideoFrameExtractionClient {
  startExtraction: (
    videoPath: string,
    timestamps: readonly number[],
    /** 可选的 0~1 比例采样点；由后端在探测实际视频时长后换算，避免计划时长漂移。 */
    percentages?: readonly number[],
    requestId?: string,
  ) => Promise<VideoFrameExtractionJobRecord>;
  getJob: (jobId: string) => Promise<VideoFrameExtractionJobRecord>;
  cancelJob: (jobId: string) => Promise<VideoFrameExtractionJobRecord>;
  retryJob: (jobId: string) => Promise<VideoFrameExtractionJobRecord>;
}

export const videoFrameExtractionClient: VideoFrameExtractionClient = {
  startExtraction: (videoPath, timestamps, percentages, requestId) =>
    invokeDesktop("start_video_frame_extraction", videoFrameExtractionJobRecordSchema, {
      command: {
        videoPath,
        timestamps: [...timestamps],
        percentages: [...(percentages ?? [])],
        ...(requestId ? { requestId } : {}),
      },
    }),
  getJob: (jobId) =>
    invokeDesktop("get_video_frame_extraction_job", videoFrameExtractionJobRecordSchema, {
      jobId,
    }),
  cancelJob: (jobId) =>
    invokeDesktop("cancel_video_frame_extraction", videoFrameExtractionJobRecordSchema, {
      jobId,
    }),
  retryJob: (jobId) =>
    invokeDesktop("retry_video_frame_extraction", videoFrameExtractionJobRecordSchema, { jobId }),
};

// ---------- 本地媒体缩略图 ----------

export interface MediaThumbnail {
  /** 缩略图绝对路径（可能命中磁盘缓存），前端转 asset:// 协议展示。 */
  readonly path: string;
  readonly width: number;
  readonly height: number;
}

export interface MediaClient {
  /**
   * 生成本地图片的缩略图（磁盘缓存，源文件变化或尺寸变化时重新生成）。
   * 格式不可缩放或文件缺失时返回 null；卡片显示不可用状态，避免解码原图。
   */
  createThumbnail: (
    sourcePath: string,
    maxDimension?: number,
    videoPreset?: VideoPosterPreset,
  ) => Promise<MediaThumbnail | null>;
}

export type VideoPosterPreset = "shortDrama";

export const mediaClient: MediaClient = {
  createThumbnail: (sourcePath, maxDimension, videoPreset) =>
    invokeDesktop("create_media_thumbnail", nullableMediaThumbnailSchema, {
      sourcePath,
      maxDimension: maxDimension ?? null,
      videoPreset: videoPreset ?? null,
    }),
};
