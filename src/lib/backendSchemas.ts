import * as v from "valibot";

import type {
  AssetGroupRecord,
  AssetImportOutputRecord,
  CanvasDocumentRecord,
  CanvasDocumentSummary,
  AssetStatusObservation,
  CloudAsset,
  ConnectivityTestResult,
  GenerationResultReadyEvent,
  GenerationResultRecord,
  GenerationResultSaveProgress,
  GenerationResultSavedEvent,
  GenerationRetryEvent,
  GenerationStateChangedEvent,
  GenerationTextDeltaEvent,
  GenerationTaskDetail,
  GenerationTaskProgress,
  GenerationModelCatalogEntry,
  GenerationTaskPage,
  LocalAssetPage,
  LocalAssetRecord,
  LocalBase64AssetGroupRecord,
  LocalBase64AssetPage,
  LocalBase64AssetRecord,
  MediaThumbnail,
  ModelDefinition,
  OptimizedPromptResult,
  ProviderConnection,
  ProviderModelBinding,
  ProviderTokenGroup,
  RealPersonAuthLink,
  RealPersonGroup,
  RemoteModelOption,
  RemoteVideoTaskPage,
  SaveExistingAssetResult,
  StagingJobRecord,
  StagingStateChangedEvent,
  TosBucketPullSummary,
  TosStagingConfig,
  TranslateCanvasTextResult,
  VideoDownloadJobRecord,
  VideoDownloaderEngineStatus,
  VideoFrameExtractionJobRecord,
} from "./backend";

export const nullableStringSchema = v.nullable(v.string());
const nullableNumberSchema = v.nullable(v.number());
/** 桌面 IPC 偶发把整数编成字符串；保存进度事件必须收下，否则卡片永远不更新。 */
const ipcNumberSchema = v.pipe(
  v.union([v.number(), v.string()]),
  v.transform((value) => (typeof value === "number" ? value : Number(value))),
  v.number(),
);
const jsonObjectSchema = v.record(v.string(), v.unknown());

export const generationOperationSchema = v.picklist([
  "text_to_image",
  "image_to_image",
  "video_generation",
  "text_generation",
  "speech_generation",
]);

export const providerConnectionSchema = v.looseObject({
  id: v.string(),
  displayName: v.string(),
  adapterId: v.string(),
  baseUrl: v.string(),
  apiKeyRef: v.string(),
  enabled: v.boolean(),
  paused: v.optional(v.boolean(), false),
  createdAt: v.number(),
  updatedAt: v.number(),
}) satisfies v.GenericSchema<ProviderConnection>;

export const providerConnectionsSchema = v.array(providerConnectionSchema);

export const modelDefinitionSchema = v.looseObject({
  id: v.string(),
  displayName: v.string(),
  remoteModelId: nullableStringSchema,
  operations: jsonObjectSchema,
  createdAt: v.number(),
  updatedAt: v.number(),
}) satisfies v.GenericSchema<ModelDefinition>;

export const modelDefinitionsSchema = v.array(modelDefinitionSchema);

export const providerModelBindingSchema = v.looseObject({
  providerConnectionId: v.string(),
  modelDefinitionId: v.string(),
  enabledOperations: v.array(generationOperationSchema),
  remoteModelId: nullableStringSchema,
  enabled: v.boolean(),
  paused: v.optional(v.boolean(), false),
  tokenGroup: nullableStringSchema,
  createdAt: v.number(),
  updatedAt: v.number(),
}) satisfies v.GenericSchema<ProviderModelBinding>;

export const providerModelBindingsSchema = v.array(providerModelBindingSchema);

export const providerTokenGroupSchema = v.looseObject({
  id: v.string(),
  providerConnectionId: v.string(),
  groupName: v.string(),
  credentialRef: v.string(),
  enabled: v.boolean(),
  createdAt: v.number(),
  updatedAt: v.number(),
}) satisfies v.GenericSchema<ProviderTokenGroup>;

export const providerTokenGroupsSchema = v.array(providerTokenGroupSchema);

export const remoteModelOptionSchema = v.looseObject({
  id: v.string(),
  modelDefinitionId: v.string(),
  displayName: v.string(),
  ownedBy: nullableStringSchema,
  enabled: v.boolean(),
  availableOperations: v.array(generationOperationSchema),
  operationSchema: jsonObjectSchema,
  tokenGroup: nullableStringSchema,
}) satisfies v.GenericSchema<RemoteModelOption>;

export const remoteModelOptionsSchema = v.array(remoteModelOptionSchema);

/**
 * 创作台模型目录项：服务端一次性下发的「模型 + 该模型的参数能力表」。
 *
 * 形状与 Rust `GenerationModelCatalogEntry` 对齐（见 backend/types.rs）。
 */
export const generationModelCatalogEntrySchema = v.looseObject({
  providerConnectionId: v.string(),
  providerDisplayName: v.string(),
  modelDefinitionId: v.string(),
  remoteModelId: v.string(),
  displayName: v.string(),
  operations: v.array(generationOperationSchema),
  operationSchema: jsonObjectSchema,
}) satisfies v.GenericSchema<GenerationModelCatalogEntry>;

export const generationModelCatalogSchema = v.array(generationModelCatalogEntrySchema);

export const connectivityTestResultSchema = v.looseObject({
  ok: v.boolean(),
  httpStatus: nullableNumberSchema,
  elapsedMs: v.number(),
  reason: nullableStringSchema,
  detail: nullableStringSchema,
}) satisfies v.GenericSchema<ConnectivityTestResult>;

export const tosStagingConfigSchema = v.looseObject({
  region: v.string(),
  endpoint: v.string(),
  bucket: v.string(),
  credentialRef: nullableStringSchema,
  objectPrefix: v.string(),
  enabled: v.boolean(),
}) satisfies v.GenericSchema<TosStagingConfig>;

export const nullableTosStagingConfigSchema = v.nullable(tosStagingConfigSchema);

export const workspaceUiPrefsSchema = v.looseObject({
  activeAssetProviderId: v.optional(nullableStringSchema),
  assetLibrarySource: v.optional(v.nullable(v.picklist(["cloud", "local"]))),
  /** 创作台默认创作类型与默认模型（模型定义 ID）。 */
  creationMode: v.optional(nullableStringSchema),
  creationModelDefinitionId: v.optional(nullableStringSchema),
});

/*
 * 枚举 picklist 是这些跨语言契约在值层面的单一来源。
 *
 * 值域是**三媒体**（图片/视频/音频），与 Rust 的 `MediaType`（四值，含 Context-IR
 * 的 "text"）不是同一套：Rust 的 `MediaType` 还服务于生成结果记录，那边确实会出现
 * 文本产物（见 `generationResultMediaTypeSchema`）。但**素材库**这一侧不收文本——
 * Rust 的 `parse_media_type` 只认 image/video/audio，其余一律 None，
 * 素材库里不会出现 text 记录。
 *
 * 所以这里保持三变体：picklist 是硬失败校验，放宽到四值会让运行时接受一个
 * UI 与类型系统都不认识的 kind（素材类型 Tab 只有三格），把问题往后拖。
 * 将来真的要让素材库支持文本时，两端一起改：Rust 生产端放开 + 这里加值 +
 * 素材类型 Tab 加一格。
 */
export const mediaTypeSchema = v.picklist(["image", "video", "audio"]);

/** 生成结果记录的类型：媒体产物之外，Context-IR 等任务产出文本（"text"）。 */
export const generationResultMediaTypeSchema = v.picklist(["image", "video", "audio", "text"]);

export const stagingStatusSchema = v.picklist([
  "validating",
  "authorizing",
  "uploading",
  "staged",
  "importing",
  "active",
  "in_use",
  "failed",
  "interrupted",
  "cleaning",
  "cleaned",
]);

const stagingAssetImportTargetSchema = v.looseObject({
  providerConnectionId: v.string(),
  name: nullableStringSchema,
  // 分组 ID 为字符串形态（魔芋数值 ID / 火山引擎 `asset-group-…`），缺省表示未指定分组。
  groupId: v.optional(nullableStringSchema),
});

export const stagingJobRecordSchema = v.looseObject({
  id: v.string(),
  localPath: v.string(),
  purpose: v.string(),
  mediaType: mediaTypeSchema,
  objectKey: nullableStringSchema,
  status: stagingStatusSchema,
  bytesTotal: nullableNumberSchema,
  bytesUploaded: v.number(),
  assetId: nullableStringSchema,
  overseasDbId: v.optional(nullableNumberSchema),
  importTarget: v.nullable(stagingAssetImportTargetSchema),
  // 上传前的自动调整说明（旧后端没有该字段，缺省即「未调整」）。
  adjustment: v.optional(nullableStringSchema),
  error: v.unknown(),
  createdAt: v.number(),
  updatedAt: v.number(),
}) satisfies v.GenericSchema<StagingJobRecord>;

export const stagingStateChangedEventSchema = v.looseObject({
  jobId: v.string(),
  job: v.optional(stagingJobRecordSchema),
  error: v.optional(v.unknown()),
}) satisfies v.GenericSchema<StagingStateChangedEvent>;

const assetImportOutputRecordSchema = v.looseObject({
  jobId: v.string(),
  providerConnectionId: v.optional(v.string()),
  localPath: v.string(),
  mediaType: mediaTypeSchema,
  status: stagingStatusSchema,
  assetId: nullableStringSchema,
  overseasDbId: v.optional(nullableNumberSchema),
  // 后端总是显式给出该字段（未指定分组时为 null）。
  groupId: nullableStringSchema,
  bytesUploaded: v.number(),
  bytesTotal: nullableNumberSchema,
  error: v.unknown(),
  createdAt: v.number(),
  updatedAt: v.number(),
}) satisfies v.GenericSchema<AssetImportOutputRecord>;

export const assetImportOutputRecordsSchema = v.array(assetImportOutputRecordSchema);

export const nullableImportedAssetSourceSchema = v.nullable(
  v.looseObject({
    localPath: v.string(),
    mediaType: mediaTypeSchema,
    groupId: nullableStringSchema,
    name: nullableStringSchema,
  }),
);

export const localAssetRecordSchema = v.looseObject({
  id: v.string(),
  name: v.string(),
  mediaType: mediaTypeSchema,
  objectKey: v.string(),
  previewUrl: v.string(),
  byteSize: v.number(),
  createdAt: v.number(),
}) satisfies v.GenericSchema<LocalAssetRecord>;

export const localAssetRecordsSchema = v.array(localAssetRecordSchema);

export const localAssetPageSchema = v.looseObject({
  items: localAssetRecordsSchema,
  total: v.number(),
  page: v.number(),
  pageSize: v.number(),
  kindTotals: v.looseObject({
    image: v.number(),
    video: v.number(),
    audio: v.number(),
  }),
}) satisfies v.GenericSchema<LocalAssetPage>;

export const localBase64AssetRecordSchema = v.looseObject({
  id: v.string(),
  name: v.string(),
  mediaType: mediaTypeSchema,
  mimeType: v.string(),
  previewUrl: v.string(),
  byteSize: v.number(),
  createdAt: v.number(),
  // 旧持久化/测试夹具可能没有该字段；缺失按未分组处理。
  groupId: v.optional(nullableStringSchema, null),
}) satisfies v.GenericSchema<LocalBase64AssetRecord>;

export const localBase64AssetPageSchema = v.looseObject({
  items: v.array(localBase64AssetRecordSchema),
  total: v.number(),
  page: v.number(),
  pageSize: v.number(),
  kindTotals: v.looseObject({
    image: v.number(),
    video: v.number(),
    audio: v.number(),
  }),
}) satisfies v.GenericSchema<LocalBase64AssetPage>;

export const localBase64AssetGroupSchema = v.looseObject({
  id: v.string(),
  name: v.string(),
  assetCount: v.number(),
  createdAt: v.number(),
}) satisfies v.GenericSchema<LocalBase64AssetGroupRecord>;

export const localBase64AssetGroupsSchema = v.array(localBase64AssetGroupSchema);

export const saveExistingAssetResultSchema = v.looseObject({
  destination: v.picklist(["local", "cloud", "object_storage"]),
  assetId: v.string(),
  reused: v.boolean(),
}) satisfies v.GenericSchema<SaveExistingAssetResult>;

export const tosBucketPullSummarySchema = v.looseObject({
  totalObjects: v.number(),
  imported: v.number(),
  skippedExisting: v.number(),
  ignoredUnsupported: v.number(),
  prefix: v.string(),
}) satisfies v.GenericSchema<TosBucketPullSummary>;

export const cloudAssetStatusSchema = v.picklist([
  "processing",
  "ready",
  "failed",
  "deleted",
  "unknown",
]);

export const cloudAssetSchema = v.looseObject({
  providerConnectionId: v.string(),
  id: v.string(),
  reviewTaskId: v.optional(nullableStringSchema),
  dbId: v.nullable(v.number()),
  name: v.string(),
  kind: mediaTypeSchema,
  status: cloudAssetStatusSchema,
  rawStatus: v.string(),
  previewUrl: nullableStringSchema,
  assetUrl: nullableStringSchema,
  coverUrl: nullableStringSchema,
  groupId: nullableStringSchema,
}) satisfies v.GenericSchema<CloudAsset>;

export const cloudAssetsSchema = v.array(cloudAssetSchema);

/** 单条云端素材的复核结论：仍在处理、已就绪，或失败/缺失。 */
export const assetStatusObservationSchema = v.looseObject({
  status: cloudAssetStatusSchema,
  rawStatus: v.string(),
  failureReason: nullableStringSchema,
  missing: v.boolean(),
  previewUrl: nullableStringSchema,
  coverUrl: nullableStringSchema,
}) satisfies v.GenericSchema<AssetStatusObservation>;

/** 云端素材按类型计数（后端扫描全部页后得到，与本地素材计数同形）。 */
export const cloudAssetKindTotalsSchema = v.looseObject({
  image: v.number(),
  video: v.number(),
  audio: v.number(),
});

export const assetGroupSchema = v.looseObject({
  id: v.string(),
  /** 纯展示名（上游已去除令牌前缀），前端只展示该字段。 */
  name: v.string(),
  /** 带 `user-{uid}-token-{tid}-` 前缀的全名，仅用于诊断。 */
  groupName: v.string(),
  isDefault: v.boolean(),
  assetCount: v.number(),
}) satisfies v.GenericSchema<AssetGroupRecord>;

export const assetGroupsSchema = v.array(assetGroupSchema);

export const realPersonAuthLinkSchema = v.looseObject({
  h5Url: v.string(),
  tip: nullableStringSchema,
}) satisfies v.GenericSchema<RealPersonAuthLink>;

export const realPersonGroupSchema = v.looseObject({
  id: v.number(),
  remoteGroupId: v.string(),
  artistName: v.string(),
  artistDesc: nullableStringSchema,
  authorizedAt: nullableStringSchema,
  assetCount: v.number(),
}) satisfies v.GenericSchema<RealPersonGroup>;

export const realPersonGroupsSchema = v.array(realPersonGroupSchema);

export const generationTaskStatusSchema = v.picklist([
  "created",
  "submitting",
  "retry_wait",
  "queued",
  "running",
  "succeeded",
  "failed",
  "unknown",
  "interrupted",
  // 生成任务可被显式取消（cancel_generation_task）或随画布删除而收敛。
  // 这是严格 picklist：少这一条，任务列表、任务详情、进度查询与状态变更事件
  // 的 Zod 校验会整体失败。
  "cancelled",
]);

export const queryHealthSchema = v.picklist(["healthy", "retry_wait", "degraded"]);

export const saveStatusSchema = v.picklist([
  "pending",
  "writing",
  "succeeded",
  "failed",
  "interrupted",
  "local_missing",
  "conflict",
]);

const tokenUsageSchema = v.looseObject({
  promptTokens: nullableNumberSchema,
  completionTokens: nullableNumberSchema,
  totalTokens: nullableNumberSchema,
});

const generationTaskSummarySchema = v.looseObject({
  outputName: v.optional(nullableStringSchema),
  id: v.string(),
  canvasId: v.string(),
  sourceNodeId: v.string(),
  operation: generationOperationSchema,
  status: generationTaskStatusSchema,
  queryHealth: queryHealthSchema,
  providerConnectionId: v.string(),
  providerDisplayNameSnapshot: v.string(),
  modelDefinitionId: v.string(),
  /*
   * 新增字段一律 optional。
   *
   * 开发环境下前端实时更新，后端二进制可能还是旧的：字段缺失会让
   * `looseObject` 的必填键校验失败 → `invokeDesktop` 抛 BackendContractError
   * → 整页记录列表/历史面板都打不开。新增字段写成 optional，新旧后端都能用。
   */
  adapterIdSnapshot: v.optional(v.string()),
  canCancelUpstream: v.optional(v.boolean()),
  remoteModelIdSnapshot: nullableStringSchema,
  remoteTaskId: nullableStringSchema,
  progress: nullableNumberSchema,
  tokens: v.nullable(tokenUsageSchema),
  createdAt: v.number(),
  updatedAt: v.number(),
  completedAt: nullableNumberSchema,
});

export const generationTaskPageSchema = v.looseObject({
  items: v.array(generationTaskSummarySchema),
  nextCursor: v.nullable(v.object({ createdAt: v.number(), id: v.string() })),
}) satisfies v.GenericSchema<GenerationTaskPage>;

export const remoteVideoTaskPageSchema = v.looseObject({
  page: v.pipe(v.number(), v.integer(), v.minValue(1)),
  pageSize: v.pipe(v.number(), v.integer(), v.minValue(1), v.maxValue(100)),
  total: v.pipe(v.number(), v.integer(), v.minValue(0)),
  items: v.array(
    v.looseObject({
      taskId: v.string(),
      submitTime: v.number(),
      startTime: v.number(),
      finishTime: v.number(),
      status: v.string(),
      progress: v.string(),
      videoUrl: nullableStringSchema,
      failureReason: nullableStringSchema,
      promptTokens: v.number(),
      completionTokens: v.number(),
      localTaskId: nullableStringSchema,
      localTaskStatus: v.nullable(generationTaskStatusSchema),
      canResumePolling: v.boolean(),
    }),
  ),
}) satisfies v.GenericSchema<RemoteVideoTaskPage>;

export const generationResultRecordSchema = v.looseObject({
  displayName: v.optional(nullableStringSchema),
  taskId: v.string(),
  resultIndex: v.number(),
  mediaType: generationResultMediaTypeSchema,
  remoteTaskId: nullableStringSchema,
  source: v.unknown(),
  saveStatus: saveStatusSchema,
  finalPath: nullableStringSchema,
  relativePath: nullableStringSchema,
  byteSize: nullableNumberSchema,
  mimeType: nullableStringSchema,
  sha256: nullableStringSchema,
  savedAt: nullableNumberSchema,
  error: v.unknown(),
}) satisfies v.GenericSchema<GenerationResultRecord>;

const providerCallRecordSchema = v.looseObject({
  id: v.string(),
  taskId: v.string(),
  attemptId: v.string(),
  phase: v.string(),
  request: v.unknown(),
  requestBytes: v.optional(v.number()),
  sentAt: nullableNumberSchema,
  responseReceivedAt: nullableNumberSchema,
  durationMs: nullableNumberSchema,
  httpStatus: nullableNumberSchema,
  responseHeaders: v.unknown(),
  rawResponse: nullableStringSchema,
  responseBytes: v.optional(nullableNumberSchema),
  runtimeError: v.unknown(),
});

const geminiPartsSchema = v.optional(v.array(v.record(v.string(), v.unknown())));

const textGenerationOutputRecordSchema = v.looseObject({
  optimizedPrompt: v.string(),
  rawModelOutput: v.string(),
  geminiParts: geminiPartsSchema,
});

export const generationTaskDetailSchema = v.looseObject({
  summary: generationTaskSummarySchema,
  logicalRequest: v.unknown(),
  resolvedRequest: v.unknown(),
  attempts: v.array(v.unknown()),
  calls: v.array(providerCallRecordSchema),
  events: v.array(v.unknown()),
  results: v.array(generationResultRecordSchema),
  textOutput: v.nullable(textGenerationOutputRecordSchema),
  finalError: v.unknown(),
}) satisfies v.GenericSchema<GenerationTaskDetail>;

export const generationTaskProgressSchema = v.looseObject({
  summary: generationTaskSummarySchema,
  logicalRequest: v.unknown(),
  results: v.array(
    v.looseObject({
      taskId: v.string(),
      resultIndex: v.number(),
      mediaType: generationResultMediaTypeSchema,
      saveStatus: generationResultRecordSchema.entries.saveStatus,
      finalPath: nullableStringSchema,
      source: v.unknown(),
      error: v.unknown(),
    }),
  ),
  textOutput: v.optional(v.nullable(textGenerationOutputRecordSchema)),
  finalError: v.unknown(),
  submissionRejected: v.optional(v.boolean()),
}) satisfies v.GenericSchema<GenerationTaskProgress>;

export const canvasDocumentRecordSchema = v.looseObject({
  id: v.string(),
  title: v.string(),
  document: v.unknown(),
  revision: v.number(),
  createdAt: v.number(),
  updatedAt: v.number(),
}) satisfies v.GenericSchema<CanvasDocumentRecord>;

export const canvasDocumentSummarySchema = v.looseObject({
  id: v.string(),
  title: v.string(),
  revision: v.number(),
  createdAt: v.number(),
  updatedAt: v.number(),
}) satisfies v.GenericSchema<CanvasDocumentSummary>;

export const canvasDocumentSummariesSchema = v.array(canvasDocumentSummarySchema);

export const optimizedPromptResultSchema = v.looseObject({
  optimizedPrompt: v.string(),
  rawModelOutput: v.string(),
  geminiParts: geminiPartsSchema,
}) satisfies v.GenericSchema<OptimizedPromptResult>;

export const translateCanvasTextResultSchema = v.looseObject({
  translatedText: v.string(),
  targetLanguage: v.string(),
  taskId: v.string(),
}) satisfies v.GenericSchema<TranslateCanvasTextResult>;

export const generationCreatedEventSchema = v.looseObject({
  taskId: v.string(),
  sourceNodeId: v.string(),
});

export const generationStateChangedEventSchema = v.looseObject({
  taskId: v.string(),
  status: generationTaskStatusSchema,
  progress: nullableNumberSchema,
  error: v.unknown(),
}) satisfies v.GenericSchema<GenerationStateChangedEvent>;

export const generationTextDeltaEventSchema = v.looseObject({
  taskId: v.string(),
  sourceNodeId: v.string(),
  canvasId: v.string(),
  delta: v.string(),
}) satisfies v.GenericSchema<GenerationTextDeltaEvent>;

export const generationResultSavedEventSchema = v.looseObject({
  taskId: v.string(),
  result: generationResultRecordSchema,
}) satisfies v.GenericSchema<GenerationResultSavedEvent>;

export const generationResultReadyEventSchema = v.looseObject({
  taskId: v.string(),
  result: generationResultRecordSchema,
  previewSrc: nullableStringSchema,
}) satisfies v.GenericSchema<GenerationResultReadyEvent>;

export const generationResultSaveProgressEventSchema = v.pipe(
  v.looseObject({
    taskId: v.string(),
    resultIndex: ipcNumberSchema,
    received: ipcNumberSchema,
    total: v.optional(v.nullable(ipcNumberSchema)),
    bytesPerSec: v.optional(v.nullable(ipcNumberSchema)),
  }),
  v.transform((value): GenerationResultSaveProgress => ({
    taskId: value.taskId,
    resultIndex: value.resultIndex,
    received: value.received,
    total: value.total ?? null,
    bytesPerSec: Number.isFinite(value.bytesPerSec ?? Number.NaN) ? Number(value.bytesPerSec) : 0,
  })),
  // pipe 的输入是 string|number，输出才是 GenerationResultSaveProgress；
  // GenericSchema<T> 要求输入输出同型，这里只能断言输出类型。
) as v.GenericSchema<GenerationResultSaveProgress>;

export const generationRetryEventSchema = v.looseObject({
  taskId: v.string(),
  retry: v.number(),
  maxRetries: v.number(),
  delayMs: v.number(),
  queryOnly: v.boolean(),
  reason: v.unknown(),
  risk: v.string(),
}) satisfies v.GenericSchema<GenerationRetryEvent>;

export const generationRetryExhaustedEventSchema = v.looseObject({
  taskId: v.string(),
  maxRetries: v.number(),
  reason: v.unknown(),
});

/**
 * 自动查询已停止（PixVerse 达 10 分钟上限）。
 *
 * 后端停止轮询但**任务状态仍是 running**（`ChangeQueryHealth` 只改 query_health），
 * 所以前端若不订阅这个事件，卡片会永远转圈、用户等不到结果也看不出该去手动查询。
 */
export const generationPollingStoppedEventSchema = v.looseObject({
  taskId: v.string(),
  reason: v.unknown(),
  queryOnly: v.boolean(),
});

export const videoDownloadStatusSchema = v.picklist([
  "preparing_engine",
  "downloading",
  "completed",
  "failed",
  "cancelled",
]);

export const videoDownloadQualityModeSchema = v.picklist(["best", "sd480"]);

export const videoDownloadCredentialSourceSchema = v.picklist([
  "chrome",
  "edge",
  "firefox",
  "brave",
  "manual",
  "site_session",
  "none",
]);

export const videoDownloadJobRecordSchema = v.looseObject({
  jobId: v.string(),
  url: v.string(),
  status: videoDownloadStatusSchema,
  progress: nullableNumberSchema,
  finalPath: nullableStringSchema,
  fileName: nullableStringSchema,
  qualityMode: v.nullable(videoDownloadQualityModeSchema),
  qualityHint: nullableStringSchema,
  watermarkRemoved: v.boolean(),
  credentialSource: v.optional(v.nullable(videoDownloadCredentialSourceSchema), null),
  probeStatus: v.optional(nullableStringSchema, null),
  error: nullableStringSchema,
  createdAt: v.number(),
  updatedAt: v.number(),
}) satisfies v.GenericSchema<VideoDownloadJobRecord>;

export const videoDownloaderEngineStateSchema = v.picklist([
  "not_installed",
  "installing",
  "ready",
  "failed",
]);

export const videoCookieBrowserSchema = v.picklist(["auto", "chrome", "edge", "firefox", "brave"]);

export const videoDownloaderEngineStatusSchema = v.looseObject({
  state: videoDownloaderEngineStateSchema,
  version: nullableStringSchema,
  binaryPath: nullableStringSchema,
  cookiesInstalled: v.boolean(),
  cookieBrowser: v.optional(v.nullable(videoCookieBrowserSchema), null),
  bilibiliLoggedIn: v.boolean(),
  lastError: nullableStringSchema,
}) satisfies v.GenericSchema<VideoDownloaderEngineStatus>;

export const mediaThumbnailSchema = v.looseObject({
  path: v.string(),
  width: v.number(),
  height: v.number(),
}) satisfies v.GenericSchema<MediaThumbnail>;

export const nullableMediaThumbnailSchema = v.nullable(mediaThumbnailSchema);

export const videoFrameExtractionStatusSchema = v.picklist([
  "preparing_engine",
  "processing",
  "paused",
  "completed",
  "failed",
  "cancelled",
]);

export const videoFrameExtractionJobRecordSchema = v.looseObject({
  jobId: v.string(),
  videoPath: v.string(),
  status: videoFrameExtractionStatusSchema,
  progress: nullableNumberSchema,
  frames: v.array(
    v.looseObject({
      path: v.string(),
      timestampSeconds: v.number(),
      width: v.number(),
      height: v.number(),
    }),
  ),
  error: nullableStringSchema,
  createdAt: v.number(),
  updatedAt: v.number(),
}) satisfies v.GenericSchema<VideoFrameExtractionJobRecord>;

export const agentCompletionNotificationSchema = v.picklist(["inApp", "system", "off"]);

export const authorizedComputerAppSchema = v.looseObject({
  id: v.string(),
  name: v.string(),
  target: v.string(),
  authorizedAt: v.optional(v.string(), ""),
});

export const generalSettingsSchema = v.looseObject({
  showInTray: v.boolean(),
  launchAtLogin: v.boolean(),
  keepAwake: v.boolean(),
  autoDownloadUpdates: v.boolean(),
  notifyGeneration: v.optional(v.boolean(), true),
  notifyExport: v.optional(v.boolean(), true),
  notifyDownload: v.optional(v.boolean(), true),
  highPerformanceCanvas: v.optional(v.boolean(), true),
  agentAutoGenerate: v.optional(v.boolean(), false),
  agentCompletionNotification: v.optional(agentCompletionNotificationSchema, "inApp"),
  computerUseEnabled: v.optional(v.boolean(), true),
  computerAllowLocalFiles: v.optional(v.boolean(), true),
  computerAllowShellCommand: v.optional(v.boolean(), true),
  computerAllowOpenExternal: v.optional(v.boolean(), true),
  computerConfirmBeforeRun: v.optional(v.boolean(), true),
  computerAllowAnyApp: v.optional(v.boolean(), false),
  computerBrowserEnabled: v.optional(v.boolean(), true),
  computerBrowserAllowAllSites: v.optional(v.boolean(), false),
  computerBrowserAllowedSites: v.optional(v.array(v.string()), []),
  computerBrowserBlockedSites: v.optional(v.array(v.string()), []),
  computerAuthorizedApps: v.optional(v.array(authorizedComputerAppSchema), []),
  cacheLimitMb: v.number(),
  cacheDirectory: v.optional(nullableStringSchema),
  defaultProjectRoot: v.optional(nullableStringSchema),
  previousProjectRoots: v.optional(v.array(v.string())),
});

export const projectCacheEntrySchema = v.looseObject({
  canvasId: v.string(),
  title: v.string(),
  usedBytes: v.number(),
  fileCount: v.number(),
  updatedAt: v.string(),
  busy: v.boolean(),
});

export const cacheStatusSchema = v.looseObject({
  usedBytes: v.number(),
  previewCacheBytes: v.number(),
  thumbnailCacheBytes: v.number(),
  fileCount: v.number(),
  activeDirectory: v.string(),
  defaultDirectory: v.string(),
  customDirectory: v.optional(nullableStringSchema),
  limitMb: v.number(),
  directoryAvailable: v.optional(v.boolean(), true),
  projectCaches: v.optional(v.array(projectCacheEntrySchema), []),
});

export const diagnosticExportResultSchema = v.looseObject({
  path: v.string(),
  fileCount: v.number(),
  totalBytes: v.number(),
});

export const mainWindowCloseActionSchema = v.picklist(["hidden", "quit", "close"]);

export const stringSchema = v.string();
export const numberSchema = v.number();
export const unknownSchema = v.unknown();
