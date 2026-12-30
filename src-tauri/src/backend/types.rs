use serde::{Deserialize, Serialize};
use serde_json::Value;
use ts_rs::TS;

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize, TS)]
#[serde(rename_all = "snake_case")]
#[ts(export)]
pub enum GenerationOperation {
    TextToImage,
    ImageToImage,
    VideoGeneration,
    TextGeneration,
    SpeechGeneration,
}

impl GenerationOperation {
    pub fn as_str(self) -> &'static str {
        match self {
            Self::TextToImage => "text_to_image",
            Self::ImageToImage => "image_to_image",
            Self::VideoGeneration => "video_generation",
            Self::TextGeneration => "text_generation",
            Self::SpeechGeneration => "speech_generation",
        }
    }
}

impl TryFrom<&str> for GenerationOperation {
    type Error = String;

    fn try_from(value: &str) -> Result<Self, Self::Error> {
        match value {
            "text_to_image" => Ok(Self::TextToImage),
            "image_to_image" => Ok(Self::ImageToImage),
            "video_generation" => Ok(Self::VideoGeneration),
            "text_generation" => Ok(Self::TextGeneration),
            "speech_generation" => Ok(Self::SpeechGeneration),
            _ => Err(format!("unknown generation operation: {value}")),
        }
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize, TS)]
#[serde(rename_all = "snake_case")]
#[ts(export)]
pub enum GenerationTaskStatus {
    Created,
    Submitting,
    RetryWait,
    Queued,
    Running,
    Succeeded,
    Failed,
    Unknown,
    Interrupted,
    Cancelled,
}

impl GenerationTaskStatus {
    pub fn as_str(self) -> &'static str {
        match self {
            Self::Created => "created",
            Self::Submitting => "submitting",
            Self::RetryWait => "retry_wait",
            Self::Queued => "queued",
            Self::Running => "running",
            Self::Succeeded => "succeeded",
            Self::Failed => "failed",
            Self::Unknown => "unknown",
            Self::Interrupted => "interrupted",
            Self::Cancelled => "cancelled",
        }
    }

    pub fn is_terminal(self) -> bool {
        matches!(
            self,
            Self::Succeeded | Self::Failed | Self::Unknown | Self::Interrupted | Self::Cancelled
        )
    }
}

impl TryFrom<&str> for GenerationTaskStatus {
    type Error = String;

    fn try_from(value: &str) -> Result<Self, Self::Error> {
        match value {
            "created" => Ok(Self::Created),
            "submitting" => Ok(Self::Submitting),
            "retry_wait" => Ok(Self::RetryWait),
            "queued" => Ok(Self::Queued),
            "running" => Ok(Self::Running),
            "succeeded" => Ok(Self::Succeeded),
            "failed" => Ok(Self::Failed),
            "unknown" => Ok(Self::Unknown),
            "interrupted" => Ok(Self::Interrupted),
            "cancelled" => Ok(Self::Cancelled),
            _ => Err(format!("unknown task status: {value}")),
        }
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize, TS)]
#[serde(rename_all = "snake_case")]
#[ts(export)]
pub enum QueryHealth {
    Healthy,
    RetryWait,
    Degraded,
}

impl QueryHealth {
    pub fn as_str(self) -> &'static str {
        match self {
            Self::Healthy => "healthy",
            Self::RetryWait => "retry_wait",
            Self::Degraded => "degraded",
        }
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize, TS)]
#[serde(rename_all = "snake_case")]
#[ts(export)]
pub enum SaveStatus {
    Pending,
    Writing,
    Succeeded,
    Failed,
    Interrupted,
    LocalMissing,
    Conflict,
}

impl SaveStatus {
    pub fn as_str(self) -> &'static str {
        match self {
            Self::Pending => "pending",
            Self::Writing => "writing",
            Self::Succeeded => "succeeded",
            Self::Failed => "failed",
            Self::Interrupted => "interrupted",
            Self::LocalMissing => "local_missing",
            Self::Conflict => "conflict",
        }
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash, Serialize, Deserialize, TS)]
#[serde(rename_all = "snake_case")]
#[ts(export)]
pub enum MediaType {
    Image,
    Video,
    Audio,
    /// Context-IR（MiniMax-H3 h3_context_ir）等文本产物：非媒体文件，保存为 .txt。
    Text,
}

impl MediaType {
    pub fn as_str(self) -> &'static str {
        match self {
            Self::Image => "image",
            Self::Video => "video",
            Self::Audio => "audio",
            Self::Text => "text",
        }
    }

    pub fn position_label(self) -> &'static str {
        match self {
            Self::Image => "图片",
            Self::Video => "视频",
            Self::Audio => "音频",
            Self::Text => "文本",
        }
    }
}

#[derive(Debug, Clone, Serialize, Deserialize, TS)]
#[serde(
    tag = "kind",
    rename_all = "snake_case",
    rename_all_fields = "camelCase"
)]
#[ts(export)]
pub enum PromptSegment {
    Text {
        text: String,
    },
    MediaReference {
        mention_id: String,
        target: MediaReferenceTarget,
        display_name_snapshot: String,
        /// 前端按输入（连线）顺序分配的同类序号，即「图片N」中的 N。
        /// 由前端显式携带，保证 UI 显示与请求体编号一致；缺失时回退到按出现顺序分配。
        #[serde(default, skip_serializing_if = "Option::is_none")]
        type_position: Option<u32>,
        /// 前端按输入（连线）顺序分配的全局序号，用于确定 content 数组顺序。
        #[serde(default, skip_serializing_if = "Option::is_none")]
        content_index: Option<u32>,
    },
}

#[derive(Debug, Clone, PartialEq, Eq, Hash, Serialize, Deserialize, TS)]
#[serde(
    tag = "kind",
    rename_all = "snake_case",
    rename_all_fields = "camelCase"
)]
#[ts(export)]
pub enum MediaReferenceTarget {
    Asset {
        provider_connection_id: String,
        asset_id: String,
        media_type: MediaType,
        #[serde(default, skip_serializing_if = "Option::is_none")]
        canvas_node_key: Option<String>,
    },
    LocalAsset {
        staging_job_id: String,
        media_type: MediaType,
        #[serde(default, skip_serializing_if = "Option::is_none")]
        canvas_node_key: Option<String>,
    },
    /// Base64 正文保存在本机应用数据目录的素材，不依赖对象存储。
    LocalBase64Asset {
        asset_id: String,
        media_type: MediaType,
        #[serde(default, skip_serializing_if = "Option::is_none")]
        canvas_node_key: Option<String>,
    },
    LocalResult {
        generation_task_id: String,
        result_index: u32,
        media_type: MediaType,
        #[serde(default, skip_serializing_if = "Option::is_none")]
        canvas_node_key: Option<String>,
    },
    /// 任意本地文件引用（如视频抽帧产物）：直接读取磁盘路径，不经对象存储。
    LocalFile {
        path: String,
        media_type: MediaType,
        #[serde(default, skip_serializing_if = "Option::is_none")]
        canvas_node_key: Option<String>,
    },
    /// 公网 http(s) URL 引用（文档/网页生视频的 file/link 素材）：不经对象存储，
    /// 直接把 URL 作为媒体引用传给供应商。仅支持无需登录的公开页面。
    Url {
        url: String,
        media_type: MediaType,
        #[serde(default, skip_serializing_if = "Option::is_none")]
        canvas_node_key: Option<String>,
    },
}

impl MediaReferenceTarget {
    pub fn media_type(&self) -> MediaType {
        match self {
            Self::Asset { media_type, .. }
            | Self::LocalAsset { media_type, .. }
            | Self::LocalBase64Asset { media_type, .. }
            | Self::LocalResult { media_type, .. }
            | Self::LocalFile { media_type, .. }
            | Self::Url { media_type, .. } => *media_type,
        }
    }
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ExplicitMediaInput {
    pub target: MediaReferenceTarget,
    pub role: String,
    pub display_name_snapshot: String,
    /// 前端按输入（连线）顺序分配的同类序号，即「图片N」中的 N。
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub type_position: Option<u32>,
    /// 前端按输入（连线）顺序分配的全局序号，用于确定 content 数组顺序。
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub content_index: Option<u32>,
}

fn default_generation_count() -> u32 {
    1
}

/// 本地视频任务意图，用于跨供应商校验；不会作为未知字段写入远端请求。
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum VideoTaskType {
    Auto,
    Reference,
    FirstFrame,
    FirstLastFrame,
    Edit,
    Extend,
}

impl VideoTaskType {
    pub fn omni_reference_task_type(self) -> &'static str {
        match self {
            Self::Auto | Self::FirstFrame | Self::FirstLastFrame => "auto",
            Self::Reference => "reference",
            Self::Edit => "edit",
            Self::Extend => "extend",
        }
    }
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct StartGenerationCommand {
    /// 批量生成可预先分配任务身份；相同身份和请求只创建一次任务。
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub client_task_id: Option<String>,
    /// Local photography intent receipt; never serialized as a provider parameter.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub camera_control_snapshot: Option<super::camera_control::FrozenCameraControl>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub multi_angle_snapshot: Option<super::multi_angle::FrozenMultiAngle>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub relight_snapshot: Option<super::image_relight::FrozenRelight>,
    /// Local image-preset receipt, frozen with logical_request and never sent as a model parameter.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub image_preset_snapshot: Option<super::image_presets::FrozenImagePreset>,
    /// Local naming metadata, frozen with the task and never sent as a provider parameter.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub output_name: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub workflow_run_id: Option<String>,
    pub canvas_id: String,
    pub source_node_id: String,
    pub operation: GenerationOperation,
    pub provider_connection_id: String,
    pub model_definition_id: String,
    pub prompt: Vec<PromptSegment>,
    #[serde(default)]
    pub explicit_media: Vec<ExplicitMediaInput>,
    #[serde(default)]
    pub parameters: Value,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub video_task_type: Option<VideoTaskType>,
    /// Explicit Seedance delivery preference. Cloud identity remains in the task receipt.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub use_original_cloud_media: Option<bool>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub model_operation_schema_snapshot: Option<Value>,
    #[serde(default = "default_generation_count")]
    pub generation_count: u32,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ProviderConnection {
    pub id: String,
    pub display_name: String,
    pub adapter_id: String,
    pub base_url: String,
    pub api_key_ref: String,
    pub enabled: bool,
    #[serde(default)]
    pub paused: bool,
    pub created_at: i64,
    pub updated_at: i64,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct UpsertProviderConnectionCommand {
    pub id: String,
    pub display_name: String,
    pub adapter_id: String,
    pub base_url: String,
    pub enabled: bool,
}

/// 供应商连接下的令牌分组：同一供应商接口可能签发多组分组令牌，
/// 不同分组能拉取/调用的模型不同（如 as 分组可调 sd、默认分组可调 image）。
/// 每个模型绑定记录使用哪个分组令牌；分组密钥保存在 Windows 凭据管理器。
#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ProviderTokenGroup {
    pub id: String,
    pub provider_connection_id: String,
    pub group_name: String,
    pub credential_ref: String,
    pub enabled: bool,
    pub created_at: i64,
    pub updated_at: i64,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct UpsertProviderTokenGroupCommand {
    pub provider_connection_id: String,
    pub group_name: String,
    pub enabled: bool,
    /// 非空时由命令层写入该分组的密钥（Windows 凭据管理器）。
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub secret: Option<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct DeleteProviderTokenGroupCommand {
    pub provider_connection_id: String,
    pub group_name: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct SetCredentialCommand {
    pub credential_ref: String,
    pub secret: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct CredentialStatus {
    pub credential_ref: String,
    pub configured: bool,
}

/// 创作台模型目录项：服务端一次性下发的「模型 + 该模型声明的参数能力表」。
///
/// 形状与前端 `generationModelCatalogEntrySchema` 对齐；参数范围与枚举由服务端
/// 的能力表说了算，前端只按声明渲染，不再按模型名推断。
#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct GenerationModelCatalogEntry {
    pub provider_connection_id: String,
    pub provider_display_name: String,
    pub model_definition_id: String,
    pub remote_model_id: String,
    pub display_name: String,
    pub operations: Vec<GenerationOperation>,
    pub operation_schema: Value,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ModelDefinition {
    pub id: String,
    pub display_name: String,
    pub remote_model_id: Option<String>,
    pub operations: Value,
    pub created_at: i64,
    pub updated_at: i64,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ProviderModelBinding {
    pub provider_connection_id: String,
    pub model_definition_id: String,
    pub enabled_operations: Vec<GenerationOperation>,
    pub remote_model_id: Option<String>,
    pub enabled: bool,
    #[serde(default)]
    pub paused: bool,
    /// 调用该模型使用的令牌分组；None = 使用供应商主 API Key（默认令牌）。
    #[serde(default)]
    pub token_group: Option<String>,
    pub created_at: i64,
    pub updated_at: i64,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct RemoteModelOption {
    pub id: String,
    pub model_definition_id: String,
    pub display_name: String,
    pub owned_by: Option<String>,
    pub enabled: bool,
    pub available_operations: Vec<GenerationOperation>,
    pub operation_schema: Value,
    /// 该模型应使用的令牌分组；None = 供应商默认令牌。
    #[serde(default)]
    pub token_group: Option<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct SetProviderModelEnabledCommand {
    pub provider_connection_id: String,
    pub display_name: String,
    pub remote_model_id: String,
    pub enabled: bool,
    #[serde(default)]
    pub operation_schema: Value,
    /// 调用该模型使用的令牌分组；None = 供应商默认令牌。
    #[serde(default)]
    pub token_group: Option<String>,
}

/// 供应商接口响应中的 token 用量（usage 字段）。图片同步响应和视频轮询响应
/// 都可能携带；轮询到达时覆盖更新，最终保留任务终态时的最后一份用量。
#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct TokenUsage {
    pub prompt_tokens: Option<u64>,
    pub completion_tokens: Option<u64>,
    pub total_tokens: Option<u64>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct GenerationTaskSummary {
    pub output_name: Option<String>,
    pub id: String,
    pub canvas_id: String,
    pub source_node_id: String,
    pub operation: GenerationOperation,
    pub status: GenerationTaskStatus,
    pub query_health: QueryHealth,
    pub provider_connection_id: String,
    pub provider_display_name_snapshot: String,
    pub model_definition_id: String,
    /// 供应商适配器快照。任务详情里的请求体会被截断，适配器身份改由这里给。
    pub adapter_id_snapshot: String,
    #[serde(default)]
    pub can_cancel_upstream: bool,
    pub remote_model_id_snapshot: Option<String>,
    pub remote_task_id: Option<String>,
    pub progress: Option<f64>,
    pub tokens: Option<TokenUsage>,
    pub created_at: i64,
    pub updated_at: i64,
    pub completed_at: Option<i64>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct GenerationAttemptRecord {
    pub id: String,
    pub task_id: String,
    pub attempt_number: u32,
    pub phase: String,
    pub started_at: i64,
    pub finished_at: Option<i64>,
    pub backoff_ms: Option<u64>,
    pub outcome: Option<String>,
    pub error: Option<Value>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ProviderCallRecord {
    pub id: String,
    pub task_id: String,
    pub attempt_id: String,
    pub phase: String,
    /// 请求体。小报文是完整 JSON；大报文（整包 base64 素材）只带截断预览，
    /// 原始字节数见 [`Self::request_bytes`]。
    pub request: Value,
    /// 请求体原始字节数。大于预览长度即说明正文已被省略。
    pub request_bytes: i64,
    pub sent_at: Option<i64>,
    pub response_received_at: Option<i64>,
    pub duration_ms: Option<i64>,
    pub http_status: Option<u16>,
    pub response_headers: Option<Value>,
    /// 响应体（超长时已截断，原始字节数见 [`Self::response_bytes`]）。
    pub raw_response: Option<String>,
    /// 响应体原始字节数。大于返回长度即说明正文已被截断。
    pub response_bytes: Option<i64>,
    pub runtime_error: Option<Value>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct GenerationTaskEvent {
    pub id: i64,
    pub task_id: String,
    pub event_type: String,
    pub payload: Value,
    pub created_at: i64,
}

/// 文本模型任务的最终产物。`optimized_prompt` 是应用实际采用的提取结果，
/// `raw_model_output` 是从供应商响应中抽出的、未经业务清洗的完整模型文本。
#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct TextGenerationOutputRecord {
    pub optimized_prompt: String,
    pub raw_model_output: String,
    /// Gemini 原生响应中可原样回传的模型 parts（含 `thoughtSignature`）。
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub gemini_parts: Option<Vec<Value>>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct GenerationResultRecord {
    #[serde(default)]
    pub display_name: Option<String>,
    pub task_id: String,
    pub result_index: u32,
    pub media_type: MediaType,
    pub remote_task_id: Option<String>,
    pub source: Value,
    pub save_status: SaveStatus,
    pub final_path: Option<String>,
    pub relative_path: Option<String>,
    pub byte_size: Option<u64>,
    pub mime_type: Option<String>,
    pub sha256: Option<String>,
    pub saved_at: Option<i64>,
    pub error: Option<Value>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct GenerationTaskDetail {
    pub summary: GenerationTaskSummary,
    pub logical_request: Value,
    pub resolved_request: Option<Value>,
    pub attempts: Vec<GenerationAttemptRecord>,
    pub calls: Vec<ProviderCallRecord>,
    pub events: Vec<GenerationTaskEvent>,
    pub results: Vec<GenerationResultRecord>,
    pub text_output: Option<TextGenerationOutputRecord>,
    pub final_error: Option<Value>,
}

/// Small polling payload for workflows. Provider responses and result sources may
/// contain entire base64 images, so they must not cross the WebView IPC boundary
/// on every status check.
#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct GenerationTaskProgress {
    pub summary: GenerationTaskSummary,
    /// 逻辑请求快照：提示词、参数与素材引用都在这里。它是提交时的原始命令，
    /// 不含解析后的整包素材，体量小到可以每次状态检查都带回来。
    pub logical_request: Value,
    pub results: Vec<GenerationProgressResult>,
    /// 文本任务的回答正文。文本生成没有媒体产物，正文就是交付物，
    /// 轮询路径靠它渲染记录卡，不必再拉一次详情。
    pub text_output: Option<TextGenerationOutputRecord>,
    pub final_error: Option<Value>,
    /// A video prompt reverse request ended before the provider accepted it.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub submission_rejected: Option<bool>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct GenerationProgressResult {
    pub task_id: String,
    pub result_index: u32,
    pub media_type: MediaType,
    pub save_status: SaveStatus,
    pub final_path: Option<String>,
    /// 结果来源（远端地址或归档标记）。它只记身份，不含 base64 正文。
    pub source: Value,
    pub error: Option<Value>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct GenerationTaskCursor {
    pub created_at: i64,
    pub id: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct GenerationTaskListQuery {
    pub search: Option<String>,
    pub canvas_id: Option<String>,
    pub source_node_id: Option<String>,
    pub statuses: Option<Vec<GenerationTaskStatus>>,
    pub saved_media_type: Option<MediaType>,
    #[serde(default)]
    pub oldest_first: bool,
    pub created_from: Option<i64>,
    pub created_to: Option<i64>,
    pub cursor: Option<GenerationTaskCursor>,
    #[serde(default = "default_page_size")]
    pub limit: u32,
}

fn default_page_size() -> u32 {
    50
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct GenerationTaskPage {
    pub items: Vec<GenerationTaskSummary>,
    pub next_cursor: Option<GenerationTaskCursor>,
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct CanvasHistoryMediaItem {
    pub task_id: String,
    pub result_index: u32,
    pub final_path: Option<String>,
    pub save_status: SaveStatus,
    pub error: Option<String>,
    pub display_name: Option<String>,
    pub created_at: i64,
    pub media_type: MediaType,
    pub canvas_id: String,
    pub source_node_id: String,
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct CanvasHistoryMediaPage {
    pub items: Vec<CanvasHistoryMediaItem>,
    pub total: i64,
    pub kind_totals: LocalAssetKindTotals,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct RecoveryReport {
    pub recovered_video_tasks: u32,
    pub interrupted_image_tasks: u32,
    pub resumed_local_saves: u32,
    pub failed_to_recover: Vec<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct VideoTaskListCommand {
    pub provider_connection_id: String,
    pub token_group: Option<String>,
    pub start_timestamp: Option<i64>,
    pub end_timestamp: Option<i64>,
    #[serde(default = "default_page_number")]
    pub page: u32,
    #[serde(default = "default_remote_page_size")]
    pub page_size: u32,
    pub status: Option<String>,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize, TS)]
#[serde(rename_all = "SCREAMING_SNAKE_CASE")]
#[ts(export)]
pub enum RemoteVideoTaskStatus {
    NotStart,
    Submitted,
    Queued,
    InProgress,
    Success,
    Failure,
    #[serde(other)]
    Unknown,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct RemoteVideoTask {
    pub task_id: String,
    pub submit_time: i64,
    pub start_time: i64,
    pub finish_time: i64,
    pub status: RemoteVideoTaskStatus,
    pub progress: String,
    pub video_url: Option<String>,
    pub failure_reason: Option<String>,
    pub prompt_tokens: u64,
    pub completion_tokens: u64,
    pub local_task_id: Option<String>,
    pub local_task_status: Option<GenerationTaskStatus>,
    pub can_resume_polling: bool,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct RemoteVideoTaskPage {
    pub page: u32,
    pub page_size: u32,
    pub total: u64,
    pub items: Vec<RemoteVideoTask>,
}

fn default_page_number() -> u32 {
    1
}

fn default_remote_page_size() -> u32 {
    10
}

/// 网络爆款视频下载节点的启动命令：url 支持直接粘贴分享口令整段文本，
/// 后端会提取其中的第一个 http(s) 链接。
#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct StartVideoDownloadCommand {
    pub url: String,
}

/// 视频抽帧节点的启动命令：输入本地视频绝对路径 + 若干抽帧秒数。
#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct StartVideoFrameExtractionCommand {
    pub video_path: String,
    #[serde(default)]
    pub request_id: Option<String>,
    #[serde(default)]
    pub timestamps: Vec<f64>,
    /// 0~1 的视频比例采样点。后端先探测实际时长再换算，和 timestamps 二选一。
    #[serde(default)]
    pub percentages: Vec<f64>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct SaveCanvasDocumentCommand {
    pub id: String,
    pub title: String,
    pub document: Value,
    pub expected_revision: Option<u64>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct CanvasDocumentRecord {
    pub id: String,
    pub title: String,
    pub document: Value,
    pub revision: u64,
    pub created_at: i64,
    pub updated_at: i64,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct CanvasDocumentSummary {
    pub id: String,
    pub title: String,
    pub revision: u64,
    pub created_at: i64,
    pub updated_at: i64,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct RawProviderResponse {
    pub status: u16,
    pub headers: Value,
    pub body: String,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize, TS)]
#[serde(rename_all = "snake_case")]
#[ts(export)]
pub enum CloudAssetStatus {
    Processing,
    Ready,
    Failed,
    Deleted,
    Unknown,
}

#[derive(Debug, Clone, PartialEq, Eq, Hash, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct CloudAssetIdentity {
    /// 素材账号 ID，旧文档可只包含供应商连接 ID。
    pub provider_connection_id: String,
    pub asset_id: String,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct AssetLibraryAccount {
    pub id: String,
    pub provider_connection_id: String,
    pub provider_display_name: String,
    pub provider_updated_at: i64,
    pub provider_paused: bool,
    pub label: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct CloudAssetRecord {
    pub provider_connection_id: String,
    pub id: String,
    /// 素材审核任务号（`task-…`）。和素材 ID 分开：列表里的 `id` 在审核完成前经常就是任务号。
    #[serde(default)]
    pub review_task_id: Option<String>,
    /// 海外上传记录的数值查询键，用于精确匹配上传结果与本地清理记录。
    #[serde(default)]
    pub db_id: Option<u64>,
    pub name: String,
    pub kind: MediaType,
    pub status: CloudAssetStatus,
    pub raw_status: String,
    pub preview_url: Option<String>,
    pub asset_url: Option<String>,
    pub cover_url: Option<String>,
    /// 所属云端素材库分组 ID。魔芋平台为数值 ID 的字符串形态，火山引擎为
    /// `asset-group-…` 形态；跨方言统一按字符串传递。
    pub group_id: Option<String>,
}

/// 连通性测试的统一结果。`ok` 表示请求到达服务端并通过鉴权；
/// 任何失败（网络、凭据、非 2xx）都转换为 `ok=false` 的结果而不是错误，
/// 让前端能以「配置已保存，但连通失败」的方式提示用户。
/// `reason` 是机器可读的失败类别（network-error / auth-rejected /
/// bucket-not-found / http-error / not-configured / credential-error / error），
/// 供前端生成本地化文案。
#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ConnectivityTestResult {
    pub ok: bool,
    pub http_status: Option<u16>,
    pub elapsed_ms: u64,
    pub reason: Option<String>,
    pub detail: Option<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct AssetListCommand {
    pub provider_connection_id: String,
    pub page_number: Option<u32>,
    pub page_size: Option<u32>,
    pub name: Option<String>,
    /// 所属云端素材库分组 ID（字符串形态，兼容魔芽数值 ID 与火山引擎组 ID）。
    pub group_id: Option<String>,
    /// 按素材类型过滤。魔芋方言透传国际版 `kind`（`image`/`video`/`audio`）；
    /// 若上游忽略该参数，后端再逐页扫描并本地过滤。
    pub kind: Option<MediaType>,
}

/// 云端素材类型计数扫描参数：只按连接与分组限定范围，不叠加类型或名称过滤。
#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct AssetKindCountCommand {
    pub provider_connection_id: String,
    /// 所属云端素材库分组 ID；为空表示整个连接（全部素材）。
    pub group_id: Option<String>,
}

/// 云端素材库按类型计数（扫描范围内全量，不受分页与类型 Tab 影响），
/// 驱动素材面板类型 Tab 角标；与 [`LocalAssetKindTotals`] 同形。
#[derive(Debug, Clone, Copy, Default, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct CloudAssetKindTotals {
    pub image: u64,
    pub video: u64,
    pub audio: u64,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct CreateRealPersonAuthLinkCommand {
    pub provider_connection_id: String,
    pub artist_name: String,
    pub artist_desc: Option<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct RealPersonAuthLink {
    pub h5_url: String,
    pub tip: Option<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct RealPersonGroup {
    /// Platform group ID. This integer, rather than `remote_group_id`, is used for uploads.
    pub id: i64,
    /// Upstream `group-xxx` identifier, retained only for display and diagnostics.
    pub remote_group_id: String,
    pub artist_name: String,
    pub artist_desc: Option<String>,
    /// Display-only authorization timestamp. Some upstream responses omit it briefly after auth.
    pub authorized_at: Option<String>,
    pub asset_count: u64,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct RealPersonProviderCommand {
    pub provider_connection_id: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct DeleteRealPersonAssetCommand {
    pub provider_connection_id: String,
    pub id: String,
}

/// 向云端复核一条素材的当前状态，用来区分「仍在处理」和「已经报错、没有可用结果」。
#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ObserveAssetStatusCommand {
    pub provider_connection_id: String,
    /// 云端素材 ID（`asset-…`，不带 `asset://` 前缀）。
    pub id: String,
}

/// 云端对单条素材的最新结论。`missing` 表示上游明确没有这条记录（HTTP 404/410）。
#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct AssetStatusObservation {
    pub status: CloudAssetStatus,
    pub raw_status: String,
    /// 失败或缺失时的云端原因；仍在处理或已就绪时为空。
    pub failure_reason: Option<String>,
    pub missing: bool,
    pub preview_url: Option<String>,
    pub cover_url: Option<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct DeleteAssetCommand {
    pub provider_connection_id: String,
    /// 云端素材 ID（`asset-…`，不带 `asset://` 前缀）。
    pub id: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct DeleteRealPersonGroupCommand {
    pub provider_connection_id: String,
    pub id: i64,
}

/// 云端素材库分组（魔芋 `GET /v1/assets/groups` / 火山引擎 ListAssetGroups）。
/// `id` 统一为字符串：魔芋为数值 ID 的字符串形态，火山引擎为 `asset-group-…`。
/// `name` 是上游返回的纯展示名（不含 `user-{uid}-token-{tid}-` 前缀），前端只展示该字段；
/// `group_name` 是带令牌前缀的全名（火山方言下等于 `name`），仅用于诊断。
#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct AssetGroupRecord {
    pub id: String,
    /// 纯展示名（上游已去除令牌前缀），前端只展示该字段。
    pub name: String,
    /// 带 `user-{uid}-token-{tid}-` 前缀的全名（火山方言下等于 `name`），仅用于诊断。
    pub group_name: String,
    pub is_default: bool,
    pub asset_count: u64,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ListAssetGroupsCommand {
    pub provider_connection_id: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct CreateAssetGroupCommand {
    pub provider_connection_id: String,
    /// 用户自定义分组名称；上游会自动追加令牌前缀。
    pub name: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct RenameAssetCommand {
    pub provider_connection_id: String,
    /// 云端素材 ID（`asset-…`，不带 `asset://` 前缀）。
    pub id: String,
    /// 新名称，上限 64 字符。
    pub name: String,
}

/// 更新云端素材库分组信息（火山引擎 `UpdateAssetGroup`：名称/描述）。
/// `name` 与 `description` 至少提供一个；均上限见火山引擎文档（64/300 字符）。
#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct UpdateAssetGroupCommand {
    pub provider_connection_id: String,
    /// 云端素材库分组 ID（字符串形态）。
    pub id: String,
    /// 新名称，上限 64 字符；`None` 表示不修改。
    pub name: Option<String>,
    /// 新描述，上限 300 字符；`None` 表示不修改。
    pub description: Option<String>,
}

/// 删除云端素材库分组及其全部素材（火山引擎 `DeleteAssetGroup`，不可逆）。
#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct DeleteAssetGroupCommand {
    pub provider_connection_id: String,
    /// 云端素材库分组 ID（字符串形态）。
    pub id: String,
}

/// 按素材身份重新向供应商读取关键帧封面 URL（自动续签过期的签名地址）。
#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct RefreshAssetCoverCommand {
    pub provider_connection_id: String,
    /// 云端素材 ID（`asset-…`，不带 `asset://` 前缀）。
    pub id: String,
}

/// 画布素材节点预览续签：按素材身份重新读取签名预览地址（图片预览与视频播放共用）。
#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct RefreshAssetMediaCommand {
    pub provider_connection_id: String,
    /// 云端素材 ID（`asset-…`，不带 `asset://` 前缀）。
    pub id: String,
    /// 期望的素材类型；上游返回类型不符时报错，避免把错误素材的地址喂给节点。
    pub media_type: MediaType,
}

/// 旧版对象存储素材读取地址续签：按 staging job id 重新签发预签名只读地址。
///
/// 本地素材的 `previewUrl` 是短期签名地址（`LEASE_URL_EXPIRY_SECS`），
/// 画布节点把地址持久化进画布文档后会随签名过期而失效，必须能按身份重新签发。
#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct RefreshLocalAssetMediaCommand {
    /// 本地素材身份：完成上传的 staging job id。
    pub staging_job_id: String,
    /// 期望的素材类型；索引记录类型不符时报错，避免把错误素材的地址喂给节点。
    pub media_type: MediaType,
}

/// 过期暂存对象地址的续签：把一个已经过期的预签名读取地址换成新签名地址。
///
/// 素材入库会把暂存租约地址（`LEASE_URL_EXPIRY_SECS`，1 小时）当成素材预览地址交给上游
/// 素材库，上游记录里的这个地址随后必然失效，且重新读取素材记录仍然只会拿回同一个死地址
/// （实测魔芋 `/v1/assets/get` 原样回放导入时的租约）。对象本身就在用户自己的暂存桶里，
/// 因此这里按同一对象键重新签发，让预览可以随用随续，而不是导入一小时后永久置灰。
#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct RefreshStagingObjectCommand {
    /// 已失效的预签名读取地址；只有指向当前配置的暂存桶时才续签。
    pub url: String,
}

fn default_tos_region() -> String {
    "cn-beijing".to_string()
}

fn default_tos_endpoint() -> String {
    "tos-cn-beijing.volces.com".to_string()
}

fn default_tos_object_prefix() -> String {
    "staging".to_string()
}

/// 工作区 UI 偏好：随 sqlite 持久化，避免自动更新清空 WebView localStorage 后切到别的供应商。
#[derive(Debug, Clone, Default, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct WorkspaceUiPrefs {
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub active_asset_provider_id: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub asset_library_source: Option<String>,
    /// 创作台默认创作类型（image / video / text / speech）。
    ///
    /// 必须与前端 `WorkspaceUiPrefs` 一一对应：前端结构体多出来的字段会被 serde
    /// **静默丢弃**（没有 deny_unknown_fields），于是「记住上次创作类型与模型」在
    /// 服务端永远存不进去，用户每次进创作台都要重选，且没有任何报错。
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub creation_mode: Option<String>,
    /// 创作台默认模型（模型定义 ID）。
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub creation_model_definition_id: Option<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct TosStagingConfig {
    /// TOS 地域，例如 `cn-beijing`。
    #[serde(default = "default_tos_region")]
    pub region: String,
    /// TOS Endpoint 主机，例如 `tos-cn-beijing.volces.com`。
    #[serde(default = "default_tos_endpoint")]
    pub endpoint: String,
    /// 暂存桶名。
    #[serde(default)]
    pub bucket: String,
    /// AK/SK 在系统凭据管理器中的引用名。
    #[serde(default, alias = "credential_ref")]
    pub credential_ref: Option<String>,
    #[serde(default = "default_tos_object_prefix", alias = "object_prefix")]
    pub object_prefix: String,
    #[serde(default)]
    pub enabled: bool,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct StartStagingCommand {
    pub local_path: String,
    pub purpose: String,
    pub media_type: MediaType,
    pub import: Option<StagingAssetImportTarget>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct StagingAssetImportTarget {
    pub provider_connection_id: String,
    pub name: Option<String>,
    /// 目标素材库分组 ID，字符串形态以兼容两种方言（魔芋数值 ID、火山引擎 `asset-group-…`）。
    /// `None`/空串表示未指定分组，由方言自行发现/创建默认上传分组。
    #[serde(default, deserialize_with = "deserialize_optional_group_id")]
    pub group_id: Option<String>,
}

/// 产物上传到云端素材库的入库记录（重启恢复用）。
///
/// 上传任务在应用重启后不会回到前端内存：前端既拿不到 jobId → 产物节点的映射，
/// 也不知道后台是否还在推进。启动时按本记录重建映射与在途行，用户不必重传一次。
///
/// 只暴露恢复所需的最小字段：完整 `StagingJobRecord` 里的 object_key / error 等
/// 属于上传内部实现，前端不依赖，也就不随命令一起越过边界。
#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct AssetImportOutputRecord {
    pub job_id: String,
    /// 上传时选择的素材库连接，用于按连接 + db_id 精确屏蔽超时记录。
    pub provider_connection_id: String,
    pub local_path: String,
    pub media_type: MediaType,
    pub status: StagingStatus,
    /// 入库成功后拿到的素材 ID；未入库完成时为 None。
    pub asset_id: Option<String>,
    /// 海外上传回执中的数据库 ID，仅用于继续查询，不是可使用的素材 ID。
    #[serde(default)]
    pub overseas_db_id: Option<u64>,
    /// 分组 ID：上传时选中的素材库分组，未选中时为 None（由服务端决定默认上传分组）。
    pub group_id: Option<String>,
    pub bytes_uploaded: u64,
    pub bytes_total: Option<u64>,
    pub error: Option<Value>,
    pub created_at: i64,
    pub updated_at: i64,
}

/// 云端素材导入时留在本机的原件。预览确认不可用时用它重新上传，再删除旧记录。
#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct ImportedAssetSource {
    pub local_path: String,
    pub media_type: MediaType,
    pub group_id: Option<String>,
    pub name: Option<String>,
}

/// 分组 ID 兼容历史数据：早期版本只支持真人分组，把数值 ID 直接序列化成 JSON 数字，
/// 旧的暂存任务记录里仍是 `"groupId": 128`；统一为字符串后必须仍能读回这些行。
fn deserialize_optional_group_id<'de, D>(deserializer: D) -> Result<Option<String>, D::Error>
where
    D: serde::Deserializer<'de>,
{
    let value = Option::<Value>::deserialize(deserializer)?;
    Ok(match value {
        None | Some(Value::Null) => None,
        Some(Value::String(group_id)) => {
            let trimmed = group_id.trim();
            if trimmed.is_empty() {
                None
            } else {
                Some(trimmed.to_string())
            }
        }
        Some(Value::Number(number)) => Some(number.to_string()),
        Some(other) => {
            return Err(serde::de::Error::custom(format!(
                "groupId must be a string or a number, got {other}"
            )));
        }
    })
}

#[derive(Debug, Clone, Copy, Serialize, Deserialize, TS)]
#[serde(rename_all = "snake_case")]
#[ts(export)]
pub enum StagingStatus {
    Validating,
    Authorizing,
    Uploading,
    Staged,
    Importing,
    Active,
    InUse,
    Failed,
    Interrupted,
    Cleaning,
    Cleaned,
}

impl StagingStatus {
    pub fn as_str(&self) -> &'static str {
        match self {
            Self::Validating => "validating",
            Self::Authorizing => "authorizing",
            Self::Uploading => "uploading",
            Self::Staged => "staged",
            Self::Importing => "importing",
            Self::Active => "active",
            Self::InUse => "in_use",
            Self::Failed => "failed",
            Self::Interrupted => "interrupted",
            Self::Cleaning => "cleaning",
            Self::Cleaned => "cleaned",
        }
    }
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct StagingJobRecord {
    pub id: String,
    pub local_path: String,
    pub purpose: String,
    pub media_type: MediaType,
    pub object_key: Option<String>,
    pub status: StagingStatus,
    pub bytes_total: Option<u64>,
    pub bytes_uploaded: u64,
    pub asset_id: Option<String>,
    /// 海外素材上传已被受理时返回的查询键；本地等待超时后仍须保留。
    #[serde(default)]
    pub overseas_db_id: Option<u64>,
    pub import_target: Option<StagingAssetImportTarget>,
    /// 上传前的自动调整说明（目前只有「图片尺寸归一化」），面向用户展示。
    #[serde(default)]
    pub adjustment: Option<String>,
    pub error: Option<Value>,
    pub created_at: i64,
    pub updated_at: i64,
}

/// 暂存对象回收候选行。
///
/// 启动回收器只需要这几列，因此单独一个结构：不把回收用的列塞进
/// [`StagingJobRecord`]，免得全仓几十处 staging 行查询都得跟着改。
#[derive(Debug, Clone)]
pub struct StagingCleanupCandidate {
    pub id: String,
    /// 暂存用途：`generation_input`（生成中转）/ `asset_import`（素材库导入中转）。
    pub purpose: String,
    /// 仍需删除的对象键。回收完成后键会保留（云端素材预览兜底还要靠它找原始文件），
    /// 「是否已回收」由回收器自己的记账列表达。
    pub object_key: String,
    pub status: StagingStatus,
    /// 已经失败过的删除尝试次数；达到上限后该行进入终态，不再重试。
    pub cleanup_retry_count: u32,
}

/// 旧版对象存储素材条目。目录索引保存在本机 SQLite，媒体正文在对象存储。
#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct LocalAssetRecord {
    /// 复用完成上传的 staging job id 作为稳定素材身份。
    pub id: String,
    pub name: String,
    pub media_type: MediaType,
    pub object_key: String,
    /// 每次查询时重新签发，避免把短期签名持久化到数据库。
    pub preview_url: String,
    pub byte_size: u64,
    pub created_at: i64,
}

/// 本地素材分页查询参数：按类型与文件名子串过滤后返回单页。
#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct LocalAssetListQuery {
    pub media_type: Option<MediaType>,
    pub name: Option<String>,
    #[serde(default)]
    pub oldest_first: bool,
    /// 分组过滤：None/空 = 全部素材；`ungrouped` 哨兵 = 未分组；其余为分组 ID。
    /// 旧版对象存储列表忽略该字段。
    pub group_id: Option<String>,
    pub canvas_id: Option<String>,
    #[serde(default)]
    pub uploaded_only: bool,
    pub tag: Option<String>,
    /// 1-based 页码，缺省 1。
    pub page: Option<u32>,
    pub page_size: Option<u32>,
}

/// 本地素材库按类型计数（全库范围，不受查询过滤影响），驱动素材面板类型 Tab 计数。
#[derive(Debug, Clone, Copy, Default, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct LocalAssetKindTotals {
    pub image: u64,
    pub video: u64,
    pub audio: u64,
}

/// 本地素材分页结果。`total` 为应用过滤后的总条数，用于计算总页数。
#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct LocalAssetPage {
    pub items: Vec<LocalAssetRecord>,
    pub total: u64,
    pub page: u32,
    pub page_size: u32,
    pub kind_totals: LocalAssetKindTotals,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ImportLocalBase64AssetCommand {
    pub local_path: String,
    #[serde(default)]
    pub name: Option<String>,
    /// 新素材直接归入的分组；None = 未分组。内容去重复用时保留原分组不变。
    #[serde(default)]
    pub group_id: Option<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct LocalBase64AssetRecord {
    pub id: String,
    pub name: String,
    pub media_type: MediaType,
    pub mime_type: String,
    pub preview_url: String,
    pub byte_size: u64,
    pub created_at: i64,
    /// 所属分组 ID；None = 未分组。
    #[serde(default)]
    pub group_id: Option<String>,
}

/// 本地素材分组（文件夹语义）：只存在本机 SQLite，与云端素材库分组互不影响；
/// 删除分组不删除素材，组内素材回到未分组。
#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct LocalBase64AssetGroupRecord {
    pub id: String,
    pub name: String,
    pub asset_count: u64,
    pub created_at: i64,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct CreateLocalBase64AssetGroupCommand {
    pub name: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct DeleteLocalBase64AssetGroupCommand {
    pub id: String,
}

/// 批量移动本地素材到分组；`group_id` 为 None 时移出分组（未分组）。
#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct MoveLocalBase64AssetsCommand {
    pub asset_ids: Vec<String>,
    #[serde(default)]
    pub group_id: Option<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct DeleteLocalBase64AssetCommand {
    pub id: String,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct LocalBase64AssetPage {
    pub items: Vec<LocalBase64AssetRecord>,
    pub total: u64,
    pub page: u32,
    pub page_size: u32,
    pub kind_totals: LocalAssetKindTotals,
}

#[derive(Debug, Clone, Copy, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "snake_case")]
pub enum MaterialLibraryDestination {
    Local,
    Cloud,
    ObjectStorage,
}

#[derive(Debug, Clone, Copy, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "snake_case")]
pub enum ExistingMaterialSourceKind {
    LocalBase64,
    ObjectStorage,
    Cloud,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ExistingMaterialSource {
    pub kind: ExistingMaterialSourceKind,
    pub asset_id: String,
    pub provider_connection_id: Option<String>,
    pub media_type: MediaType,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct SaveExistingAssetCommand {
    pub source: ExistingMaterialSource,
    pub destination: MaterialLibraryDestination,
    pub target_provider_connection_id: Option<String>,
    pub group_id: Option<String>,
    pub name: Option<String>,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct SaveExistingAssetResult {
    pub destination: MaterialLibraryDestination,
    pub asset_id: String,
    pub reused: bool,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct BackendErrorPayload {
    pub kind: String,
    pub message: String,
    pub details: Value,
}

/// 「拉取存储桶素材」结果汇总。通过 ListObjectsV2 分页列举桶内对象后写入本地索引。
#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct TosBucketPullSummary {
    /// 列举到的对象总数（含已存在跳过与非媒体忽略，不含文件夹占位对象）。
    pub total_objects: u64,
    /// 本次新写入本地索引的素材数。
    pub imported: u64,
    /// 对象键已存在于本地索引而跳过的数量。
    pub skipped_existing: u64,
    /// 扩展名不属于图片/视频/音频而被忽略的数量。
    pub ignored_unsupported: u64,
    /// 列举使用的对象前缀；空字符串表示整个桶。
    pub prefix: String,
}
