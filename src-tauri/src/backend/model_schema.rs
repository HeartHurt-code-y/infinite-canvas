use serde_json::{Map, Value, json};

use super::{
    error::{BackendError, BackendResult},
    gateway_profile::GatewayProfile,
    provider_adapter::{
        ARK_ADAPTER_ID, ATLASCLOUD_ADAPTER_ID, BAILIAN_ADAPTER_ID, BAILIAN_VIDEO_OBSERVE_PATH,
        BAILIAN_VIDEO_PATH, DASHSCOPE_VIDEO_ENVELOPE, FZY_ADAPTER_ID, GRSAI_ADAPTER_ID,
    },
    types::GenerationOperation,
};

const OPERATION_KEYS: [(&str, GenerationOperation); 5] = [
    ("text_to_image", GenerationOperation::TextToImage),
    ("image_to_image", GenerationOperation::ImageToImage),
    ("video_generation", GenerationOperation::VideoGeneration),
    ("text_generation", GenerationOperation::TextGeneration),
    ("speech_generation", GenerationOperation::SpeechGeneration),
];

pub fn provider_scoped_model_definition_id(
    provider_connection_id: &str,
    remote_model_id: &str,
) -> String {
    format!("remote::{provider_connection_id}::{remote_model_id}")
}

pub fn operations_from_schema(schema: &Value) -> Vec<GenerationOperation> {
    OPERATION_KEYS
        .iter()
        .filter_map(|(key, operation)| schema.get(*key).map(|_| *operation))
        .collect()
}

/// 供应商连接的请求方言。
///
/// 端点是**供应商连接**的属性，不是模型名的属性：同一个 `doubao-seedance-*`，
/// 在火山方舟原生接口上是 `/contents/generations/tasks`，在 OpenAI 兼容网关上
/// （魔芋聚合平台，以及 new-api / One API 内核的聚合站）是 `/v1/video/generations`。
/// 历史实现只看模型名，把网关发布的 `doubao-*` 也发到了方舟原生路径，上游于是返回
/// `HTTP 404 {"error":{"message":"Invalid URL (POST /v1/contents/generations/tasks)"}}`。
/// 模型名只用来判断能力与参数，端点一律由连接适配器决定。
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum RequestDialect {
    /// OpenAI 兼容网关：`/v1/video/generations`、`/v1/images/generations`、
    /// `/v1/chat/completions`。
    OpenAiCompatible,
    /// 火山方舟原生接口：`/contents/generations/tasks`、`/images/generations`、
    /// `/chat/completions`。
    VolcengineArk,
    /// 阿里云百炼（华北2）官方 DashScope：万相走
    /// `/api/v1/services/aigc/video-generation/video-synthesis`。
    AliyunBailian,
    /// Grsai 图片生成 API（gpt-image-2 系列）：提交 `POST /v1/api/generate`，
    /// 轮询 `GET /v1/api/result?id={task_id}`；同名模型在聚合网关上走
    /// `/v1/images/generations`，契约必须按连接方言区分。
    Grsai,
    /// 饭众烟图片与视频任务：契约由连接决定，不套用同名模型的原生协议。
    FzyAi,
    /// Atlas Cloud 图片与视频生成 API（Grok Imagine Image 2.0 / Midjourney V8.2 /
    /// FLUX 3 / Qwen Image 3.0 家族出图，Vidu Q4 家族出视频）：图片提交
    /// `POST /api/v1/model/generateImage`、视频提交
    /// `POST /api/v1/model/generateVideo`，轮询统一是
    /// `GET /api/v1/model/prediction/{id}`；平台回答套一层 `data` 信封，
    /// 与 OpenAI 兼容网关的 `/v1/images/*` 完全不同。
    AtlasCloud,
}

impl RequestDialect {
    /// 适配器 → 方言。方舟推理 API 的 Base URL 自带 `/api/v3`，端点因此不带
    /// `/v1` 前缀；百炼走官方 MaaS 路径；Grsai 与 Atlas Cloud 是自有协议；
    /// 其余适配器都是 OpenAI 兼容网关。
    pub fn for_adapter(adapter_id: &str) -> Self {
        if adapter_id == ARK_ADAPTER_ID {
            Self::VolcengineArk
        } else if adapter_id == BAILIAN_ADAPTER_ID {
            Self::AliyunBailian
        } else if adapter_id == GRSAI_ADAPTER_ID {
            Self::Grsai
        } else if adapter_id == FZY_ADAPTER_ID {
            Self::FzyAi
        } else if adapter_id == ATLASCLOUD_ADAPTER_ID {
            Self::AtlasCloud
        } else {
            Self::OpenAiCompatible
        }
    }
}

/// 方舟原生 Seedance 视频任务接口：提交与轮询同路径，参数平铺在顶层。
const ARK_VIDEO_PATH: &str = "/contents/generations/tasks";
const ARK_VIDEO_OBSERVE_PATH: &str = "/contents/generations/tasks/{task_id}";
/// OpenAI 兼容网关的视频任务接口（魔芋 API 文档与 new-api 内核一致）。
const GATEWAY_VIDEO_PATH: &str = "/v1/video/generations";
/// 方舟原生 Seedream 文生图接口（网关对应 `/v1/images/generations`）。
const ARK_IMAGE_PATH: &str = "/images/generations";
const GATEWAY_IMAGE_PATH: &str = "/v1/images/generations";
pub(crate) const MOYU_KLING_IMAGE_PROFILE: &str = "moyu_kling_image_v1";
pub(crate) const MOYU_KLING_IMAGE_OBSERVE_PATH: &str = "/v1/video/generations/{task_id}";
/// doubao 文本模型的原生对话接口（网关对应 `/v1/chat/completions`）。
const ARK_CHAT_PATH: &str = "/chat/completions";
const GATEWAY_CHAT_PATH: &str = "/v1/chat/completions";
/// OpenAI 兼容网关的语音合成接口（魔芋 `seed-audio` 系文档）：JSON 提交，
/// 成功响应体直接是音频二进制，字幕走 `X-Subtitle` 响应头。
pub const GATEWAY_TTS_PATH: &str = "/v1/tts/create";
/// 豆包语音 OpenSpeech 的合成接口，只在独立语音连接上存在。
pub const DOUBAO_TTS_PATH: &str = "/api/v3/tts/unidirectional/sse";
pub const GATEWAY_TTS_REQUEST_PROFILE: &str = "gateway_tts_create_v1";
pub const DOUBAO_TTS_REQUEST_PROFILE: &str = "doubao_voice_tts_v3_sse";

/// 按连接方言改写操作 Schema 里的请求端点。
///
/// `default_operation_schema` 只看得到模型名，只能给出 OpenAI 兼容网关的规范值；
/// 本函数是方舟连接的唯一改写入口，也在保存模型与打开数据库时把历史按模型名写下的
/// 方舟原生端点改回网关端点。只在这三对互为替代的端点之间互换，其他家族
/// （Veo / Vidu / Wan / MiniMax、Gemini、Anthropic）自己的路径原样保留；
/// Grsai 图片连接，以及精确 Seedance 草稿样片模型在兼容网关上的契约，会按
/// 对应文档同时改写端点、轮询和参数（见 `apply_grsai_image_dialect` 与
/// `apply_seedance_draft_video_dialect`）。
///
/// 返回是否发生改写，调用方据此决定是否需要把定义写回数据库。
pub fn apply_request_dialect(schema: &mut Value, model_id: &str, dialect: RequestDialect) -> bool {
    if GatewayProfile::for_dialect(Some(model_id), dialect) == Some(GatewayProfile::HappyWan) {
        let current = json!({"video_generation": moyu_happywan_video_operation(model_id)});
        let changed = *schema != current;
        *schema = current;
        return changed;
    }
    if GatewayProfile::for_dialect(Some(model_id), dialect) == Some(GatewayProfile::Magi2) {
        let current = json!({"video_generation": moyu_magi2_video_operation()});
        let changed = *schema != current;
        *schema = current;
        return changed;
    }
    if dialect == RequestDialect::OpenAiCompatible && model_id.eq_ignore_ascii_case("kling-image-4.0") {
        let operation = moyu_kling_image_operation();
        let current = json!({"text_to_image": operation.clone(), "image_to_image": operation});
        let changed = *schema != current;
        *schema = current;
        return changed;
    }
    let identity = model_id.to_ascii_lowercase();
    let video = apply_video_dialect(schema, &identity, dialect);
    let duration = matches!(
        dialect,
        RequestDialect::OpenAiCompatible | RequestDialect::VolcengineArk
    ) && refresh_seedance_25_output_duration(schema, &identity);
    let image = apply_image_dialect(schema, &identity, dialect);
    let text = apply_text_dialect(schema, &identity, dialect);
    let speech = apply_speech_dialect(schema, &identity);
    video || duration || image || text || speech
}

pub(super) fn moyu_happywan_video_operation(model_id: &str) -> Value {
    // https://doc.moyu.info/9789968m0.md
    // HappyWan Prime 的 4K/HDR 参数沿用同一提交契约（resolution=4K、
    // dynamic_range=hdr、4K 专用 UHD/DCI 画幅）：
    // https://help.aliyun.com/zh/model-studio/happywan-video-generation-api-reference
    let prime = model_id.trim().eq_ignore_ascii_case("happywan-prime");
    let mut durations = vec![json!(-1)];
    durations.extend((2..=45).map(Value::from));
    let resolutions = if prime {
        json!(["480P", "720P", "1080P", "4K"])
    } else {
        json!(["480P", "720P", "1080P"])
    };
    let ratios = if prime {
        json!(["adaptive", "21:9", "16:9", "4:3", "1:1", "3:4", "9:16", "UHD", "DCI"])
    } else {
        json!(["adaptive", "21:9", "16:9", "4:3", "1:1", "3:4", "9:16"])
    };
    let mut parameters = json!({
        "resolution": {"type": "string", "label": "分辨率", "default": "720P",
            "enum": resolutions, "order": 0},
        "ratio": {"type": "string", "label": "画幅", "default": "adaptive",
            "enum": ratios, "order": 1},
        "duration": {"type": "integer", "label": "时长", "default": 5,
            "enum": durations, "order": 2},
        "audio": {"type": "boolean", "label": "生成声音", "default": true, "order": 3},
        "watermark": {"type": "boolean", "label": "添加水印", "default": false, "order": 4}
    });
    if prime {
        parameters["ratio"]["description"] =
            json!("UHD（16:9）与 DCI（17:9）仅在 4K 分辨率下可选。");
        parameters["dynamic_range"] = json!({
            "type": "string", "label": "动态范围", "optional": true,
            "enum": ["sdr", "hdr"], "order": 5,
            "description": "留空按上游默认 SDR；HDR 仅在 4K 分辨率下可用。"
        });
    }
    json!({
        "resultType": "video",
        "requestProfileId": GatewayProfile::HappyWan.profile_id(),
        "profileVersion": 1,
        "request": {
            "path": GATEWAY_VIDEO_PATH,
            "observePath": "/v1/video/generations/{task_id}",
            "encoding": "json",
            "parameterContainer": "root",
            "mediaEncoding": "wan_media_array",
            "mediaField": "media"
        },
        "parameters": parameters
    })
}

pub(super) fn moyu_magi2_video_operation() -> Value {
    // https://doc.moyu.info/9785538m0.md
    // Magi-2.5 沿用同一 /v2/generations 多模态参考契约。
    let durations: Vec<Value> = (4..=30).map(Value::from).collect();
    json!({
        "resultType": "video",
        "requestProfileId": GatewayProfile::Magi2.profile_id(),
        "profileVersion": 1,
        "request": {
            "path": "/v2/generations",
            "observePath": "/v2/generations/{task_id}",
            "encoding": "json",
            "parameterContainer": "root"
        },
        "parameters": {
            "aspect_ratio": {
                "type": "string",
                "label": "画幅",
                "default": "16:9",
                "enum": ["16:9", "9:16", "1:1", "4:3", "3:4", "21:9"],
                "requestField": "aspectRatio",
                "order": 0
            },
            "resolution": {
                "type": "string",
                "label": "分辨率",
                "default": "1080p",
                "enum": ["1080p"],
                "order": 1
            },
            "duration": {
                "type": "integer",
                "label": "时长",
                "default": 5,
                "minimum": 4,
                "maximum": 30,
                "enum": durations,
                "order": 2
            },
            "generate_audio": {
                "type": "boolean",
                "label": "生成声音",
                "default": true,
                "requestField": "generateAudio",
                "order": 3
            },
            "enhance_prompt": {
                "type": "boolean",
                "label": "提示词增强",
                "optional": true,
                "requestField": "enhancePrompt",
                "order": 4
            },
            "seed": {
                "type": "integer",
                "label": "随机种子",
                "optional": true,
                "minimum": -1,
                "maximum": 4294967295_u64,
                "order": 5
            }
        }
    })
}

/// 魔芋 Magi-2 / Magi-2.5 的模型 ID；两者共用 `/v2/generations` 契约。
pub(crate) fn is_moyu_magi_video_model(model_id: &str) -> bool {
    matches!(
        model_id.trim().to_ascii_lowercase().as_str(),
        "magi-2" | "magi-2.5" | "magi-2-5"
    )
}

fn moyu_kling_image_operation() -> Value {
    // Moyu's async relay chooses the long-image endpoint from metadata.skill.
    // https://kling.ai/document-api/api/image/4-0/image-generation
    // https://kling.ai/document-api/api/image/4-0/long-image-generation
    json!({
        "resultType": "image", "requestProfileId": MOYU_KLING_IMAGE_PROFILE, "profileVersion": 2,
        "request": {
            "path": GATEWAY_VIDEO_PATH, "observePath": MOYU_KLING_IMAGE_OBSERVE_PATH,
            "encoding": "json", "parameterContainer": "metadata"
        },
        "parameters": {
            "aspect_ratio": {"type": "string", "label": "画幅", "default": "auto",
                "enum": ["auto", "16:9", "9:16", "1:1", "4:3", "3:4", "3:2", "2:3", "21:9"], "order": 0},
            "resolution": {"type": "string", "label": "分辨率", "default": "2k",
                "enum": ["2k", "4k", {"value": "8k", "label": "8K"}],
                "requestLocation": "root", "requestField": "size", "order": 1},
            "long_resolution": {"type": "string", "label": "分辨率", "default": "1k",
                "enum": ["1k", "2k"], "order": 1},
            "n": {"type": "integer", "label": "单图张数", "default": 1, "minimum": 1, "maximum": 9,
                "enum": [1, 2, 3, 4, 5, 6, 7, 8, 9], "order": 2},
            "result_type": {"type": "string", "label": "出图模式", "default": "single",
                "description": "网页长图每次生成一张。电商详情页需要 1–3 张商品参考图。",
                "enum": [{"value": "single", "label": "单图"}, {"value": "series", "label": "组图"},
                    {"value": "webpage", "label": "网页长图"}, {"value": "ecommerce", "label": "电商详情页"}], "order": -1},
            "series_amount": {"type": "integer", "label": "组图张数", "default": 4,
                "description": "用于组图模式。选择自动时由模型决定张数。",
                "enum": [2, 3, 4, 5, 6, 7, 8, 9, 10, "auto"], "order": 4},
            "length": {"type": "string", "label": "详情页长度", "default": "medium",
                "enum": [{"value": "short", "label": "短图"}, {"value": "medium", "label": "中图"},
                    {"value": "long", "label": "长图"}], "order": 5}
        }
    })
}

fn operation_object_mut(
    schema: &mut Value,
    operation: GenerationOperation,
) -> Option<&mut Map<String, Value>> {
    schema
        .get_mut(operation.as_str())
        .and_then(Value::as_object_mut)
}

fn request_object_mut(
    schema: &mut Value,
    operation: GenerationOperation,
) -> Option<&mut Map<String, Value>> {
    operation_object_mut(schema, operation)?
        .get_mut("request")
        .and_then(Value::as_object_mut)
}

fn current_request_path(request: &Map<String, Value>) -> &str {
    request
        .get("path")
        .and_then(Value::as_str)
        .unwrap_or_default()
}

/// 只在值确实变化时写入，避免仅因键序不同就把定义标记成「已改写」。
fn set_request_field(request: &mut Map<String, Value>, field: &str, value: Value) -> bool {
    if request.get(field) == Some(&value) {
        return false;
    }
    request.insert(field.to_string(), value);
    true
}

/// 方舟、BytePlus 与魔芋均声明 Seedance 2.5 标准生视频支持 4–30 秒。
/// 修复旧绑定的时长档位，保留渠道的参数容器、自定义字段与有效默认值。
fn refresh_seedance_25_output_duration(schema: &mut Value, model_id: &str) -> bool {
    if !is_seedance_25_video_model(model_id) {
        return false;
    }
    let Some(operation) = operation_object_mut(schema, GenerationOperation::VideoGeneration) else {
        return false;
    };
    let profile = operation.get("requestProfileId").and_then(Value::as_str);
    if profile.is_some_and(|value| {
        value != "moyu_video_metadata_v1"
            && value != GatewayProfile::SeedanceDraft.profile_id()
            && value != GatewayProfile::RdVideo.profile_id()
    }) {
        return false;
    }
    let defaults = default_operation_schema(model_id, GenerationOperation::VideoGeneration);
    let Some(default_duration) = defaults.pointer("/parameters/duration") else {
        return false;
    };
    let Some(options) = default_duration.get("enum").and_then(Value::as_array) else {
        return false;
    };
    let Some(parameters) = operation.get_mut("parameters").and_then(Value::as_object_mut) else {
        return false;
    };
    let mut duration = parameters.get("duration").and_then(Value::as_object)
        .cloned().unwrap_or_default();
    if !duration.get("default").is_some_and(|value| options.contains(value)) {
        duration.insert("default".into(), default_duration["default"].clone());
    }
    duration.entry("label").or_insert_with(|| json!("时长"));
    duration.insert("type".into(), json!("integer"));
    duration.insert("enum".into(), Value::Array(options.clone()));
    for key in ["minimum", "maximum", "step"] {
        duration.remove(key);
    }
    set_request_field(parameters, "duration", Value::Object(duration))
}

/// 视频：网关 `/v1/video/generations` ↔ 方舟原生 `/contents/generations/tasks`
/// ↔ 百炼官方万相 `/api/v1/services/aigc/video-generation/video-synthesis`。
fn apply_video_dialect(schema: &mut Value, identity: &str, dialect: RequestDialect) -> bool {
    if dialect == RequestDialect::FzyAi {
        return apply_fzy_video_dialect(schema);
    }
    if dialect == RequestDialect::AtlasCloud {
        // Atlas Cloud 有自己的视频端点（`/api/v1/model/generateVideo`）与参数表，
        // 必须在通用网关改写之前先接管：同一个模型名（`vidu/q4-preview/…`）在
        // 兼容网关连接上仍走魔芋的 Vidu 契约，两者按连接方言分开。
        return apply_atlascloud_video_dialect(schema, identity);
    }
    if dialect == RequestDialect::AliyunBailian {
        return apply_bailian_wan_video_dialect(schema, identity);
    }
    // PixVerse 的已知合同属于兼容网关；同名模型出现在其他连接时，不能把
    // 供应商自定义的原生路径替换成魔芋路径。
    let pixverse_profile_changed = dialect == RequestDialect::OpenAiCompatible
        && refresh_pixverse_video_defaults(schema, identity);
    let draft_profile_changed = apply_seedance_draft_video_dialect(schema, identity, dialect);
    let Some(operation) = operation_object_mut(schema, GenerationOperation::VideoGeneration) else {
        return false;
    };
    let profile = operation
        .get("requestProfileId")
        .and_then(Value::as_str)
        .unwrap_or_default()
        .to_string();
    let Some(request) = operation.get_mut("request").and_then(Value::as_object_mut) else {
        return false;
    };
    let path = current_request_path(request).to_string();
    match dialect {
        RequestDialect::AliyunBailian => false,
        // Grsai 只承载 gpt-image 系图片契约；图片家族改写在 `apply_image_dialect`
        // 已提前返回，视频契约在这里保持原样（不被误改写成网关端点）。
        // Atlas Cloud 同理：它的视频契约在函数入口就整条接管（Vidu Q4 家族），
        // 图片契约在 `apply_image_dialect` 里改写，都不会落到这里。
        RequestDialect::Grsai | RequestDialect::FzyAi | RequestDialect::AtlasCloud => false,
        // 方舟只承载自家 Seedance（含 1.x）。Vidu / Wan / Veo / MiniMax 在方舟上
        // 没有端点，它们自己的契约保持原样。
        RequestDialect::VolcengineArk => {
            let byteplus = matches!(
                identity,
                "dreamina-seedance-2-0-260128"
                    | "dreamina-seedance-2-0-fast-260128"
                    | "dreamina-seedance-2-0-mini-260615"
                    | "dreamina-seedance-2-5-260628"
                    | "dreamina-seedance-2-5-flash-261115"
            );
            let native_seedance = identity.contains("seedance")
                && (!is_dreamina_seedance_video_model(identity) || byteplus);
            if !native_seedance {
                return draft_profile_changed || pixverse_profile_changed;
            }
            let mut changed = draft_profile_changed;
            changed |= set_request_field(request, "path", json!(ARK_VIDEO_PATH));
            changed |= set_request_field(request, "parameterContainer", json!("root"));
            // 原生请求体的 content 数组也在顶层（网关契约才把它放进 metadata）。
            changed |= set_request_field(request, "contentContainer", json!("root"));
            // 原生任务接口的轮询是 `GET /contents/generations/tasks/{id}`；默认的
            // `/v1/video/generations/{id}` 在方舟上不存在。
            changed |= set_request_field(request, "observePath", json!(ARK_VIDEO_OBSERVE_PATH));
            let draft = is_ark_seedance_draft_video_model(identity);
            if (draft || identity == "dreamina-seedance-2-0-260128")
                && let Some(parameters) = operation
                    .get_mut("parameters")
                    .and_then(Value::as_object_mut)
            {
                if let Some(values) = parameters
                    .get_mut("resolution")
                    .and_then(|definition| definition.get_mut("enum"))
                    .and_then(Value::as_array_mut)
                {
                    for resolution in ["1080p", "4k"] {
                        if !values.iter().any(|value| value == resolution) {
                            values.push(json!(resolution));
                            changed = true;
                        }
                    }
                }
                if draft {
                    changed |= set_request_field(
                        parameters, "draft",
                        json!({ "type": "boolean", "label": "生成草稿样片", "default": false }),
                    );
                }
            }
            changed
        }
        RequestDialect::OpenAiCompatible => {
            // 方舟/百炼原生路径只可能由「按模型名推导」或连接方言写下；
            // 网关从来不用它们，因此改回 `/v1/video/generations`。
            if path == BAILIAN_VIDEO_PATH {
                let mut changed = set_request_field(request, "path", json!(GATEWAY_VIDEO_PATH));
                if request.get("observePath").and_then(Value::as_str)
                    == Some(BAILIAN_VIDEO_OBSERVE_PATH)
                {
                    request.remove("observePath");
                    changed = true;
                }
                if request.get("envelope").and_then(Value::as_str) == Some(DASHSCOPE_VIDEO_ENVELOPE)
                {
                    request.remove("envelope");
                    changed = true;
                }
                return changed;
            }
            if path != ARK_VIDEO_PATH {
                return draft_profile_changed || pixverse_profile_changed;
            }
            let mut changed = set_request_field(request, "path", json!(GATEWAY_VIDEO_PATH));
            // 参数容器随方言走：原生契约把画幅/时长/分辨率平铺在顶层、content 也在顶层，
            // 网关契约把它们归入 `metadata`。只认通用视频档案，供应商自定义档案的
            // 顶层参数容器保持原样。
            if profile == "moyu_video_metadata_v1"
                && request.get("parameterContainer").and_then(Value::as_str) == Some("root")
            {
                changed |= set_request_field(request, "parameterContainer", json!("metadata"));
            }
            if request.get("contentContainer").and_then(Value::as_str) == Some("root") {
                request.remove("contentContainer");
                changed = true;
            }
            if request.get("observePath").and_then(Value::as_str) == Some(ARK_VIDEO_OBSERVE_PATH) {
                request.remove("observePath");
                changed = true;
            }
            changed
        }
    }
}

/// 百炼只改写万相 3.0：官方异步视频合成端点 + DashScope input/parameters 信封。
fn apply_bailian_wan_video_dialect(schema: &mut Value, identity: &str) -> bool {
    if !is_wan_30_video_model(identity) {
        return false;
    }
    let Some(operation) = operation_object_mut(schema, GenerationOperation::VideoGeneration) else {
        return false;
    };
    let mut changed = {
        let Some(request) = operation.get_mut("request").and_then(Value::as_object_mut) else {
            return false;
        };
        let mut changed = set_request_field(request, "path", json!(BAILIAN_VIDEO_PATH));
        changed |= set_request_field(request, "observePath", json!(BAILIAN_VIDEO_OBSERVE_PATH));
        changed |= set_request_field(request, "parameterContainer", json!("root"));
        changed |= set_request_field(request, "envelope", json!(DASHSCOPE_VIDEO_ENVELOPE));
        changed |= set_request_field(request, "mediaEncoding", json!("wan_media_array"));
        changed |= set_request_field(request, "promptMode", json!("prompt_or_media"));
        changed
    };
    let Some(parameters) = operation
        .get_mut("parameters")
        .and_then(Value::as_object_mut)
    else {
        return changed;
    };
    if let Some(ratio) = parameters.get_mut("ratio")
        && let Some(values) = ratio.get_mut("enum").and_then(Value::as_array_mut)
        && !values.iter().any(|value| value.as_str() == Some("21:9"))
    {
        values.insert(1, json!("21:9"));
        changed = true;
    }
    if !parameters.contains_key("audio") {
        parameters.insert(
            "audio".into(),
            json!({
                "type": "boolean",
                "label": "输出音频",
                "default": true,
                "order": 5
            }),
        );
        changed = true;
    }
    if !parameters.contains_key("prompt_extend") {
        parameters.insert(
            "prompt_extend".into(),
            json!({
                "type": "boolean",
                "label": "智能改写",
                "default": true,
                "order": 6
            }),
        );
        changed = true;
    }
    changed
}

/// 文生图与图生图共用同一对图片端点：
/// 网关 `/v1/images/generations` ↔ 方舟原生 `/images/generations`。
/// Grsai 连接例外：端点、轮询与参数整条换成 Grsai 自有协议。
/// Atlas Cloud 连接同理：换成 `POST /api/v1/model/generateImage` +
/// `GET /api/v1/model/prediction/{id}`。
fn apply_image_dialect(schema: &mut Value, identity: &str, dialect: RequestDialect) -> bool {
    if dialect == RequestDialect::FzyAi {
        return apply_fzy_image_dialect(schema);
    }
    if dialect == RequestDialect::Grsai {
        return apply_grsai_image_dialect(schema, identity);
    }
    if dialect == RequestDialect::AtlasCloud {
        return apply_atlascloud_image_dialect(schema, identity);
    }
    let flexible_gpt_image_size = dialect == RequestDialect::OpenAiCompatible
        && matches!(identity, "gpt-image-2" | "gpt-image-2(按次)");
    let mut changed = flexible_gpt_image_size && refresh_legacy_image_parameter_defaults(schema, identity);
    for operation in [
        GenerationOperation::TextToImage,
        GenerationOperation::ImageToImage,
    ] {
        changed |= apply_image_operation_dialect(schema, identity, dialect, operation);
        if flexible_gpt_image_size {
            changed |= mark_flexible_gpt_image_size(schema, operation);
        }
        if dialect == RequestDialect::VolcengineArk
            && seedream_image_version(identity) == Some("5.0-pro")
            && let Some(parameters) = operation_object_mut(schema, operation)
                .and_then(|definition| definition.get_mut("parameters"))
                .and_then(Value::as_object_mut)
        {
            // quality is a Moyu extension, absent from the native Pro API.
            changed |= parameters.remove("quality").is_some();
        }
    }
    changed
}

const GPT_IMAGE_SIZE_FORMAT: &str = "gpt_image_size";

pub(super) fn explicit_gpt_image_size(logical_request: &Value) -> Option<&str> {
    if logical_request.pointer("/modelOperationSchemaSnapshot/parameters/size/format")
        .and_then(Value::as_str) != Some(GPT_IMAGE_SIZE_FORMAT)
    {
        return None;
    }
    logical_request.pointer("/parameters/size").and_then(Value::as_str).filter(|size| *size != "auto")
}

/// The native Images routes on OpenAI and the Konjac per-use model accept WIDTHxHEIGHT.
/// Keep the standard sizes as shortcuts and leave provider-specific routes untouched.
fn mark_flexible_gpt_image_size(schema: &mut Value, operation: GenerationOperation) -> bool {
    let (profile, path) = match operation {
        GenerationOperation::TextToImage => ("openai_images_v1", GATEWAY_IMAGE_PATH),
        GenerationOperation::ImageToImage => ("openai_image_edits_v1", "/v1/images/edits"),
        _ => return false,
    };
    let Some(definition) = schema.get_mut(operation.as_str()) else {
        return false;
    };
    if definition["requestProfileId"] != profile
        || definition.pointer("/request/path").and_then(Value::as_str) != Some(path)
    {
        return false;
    }
    let Some(size) = definition.pointer_mut("/parameters/size").and_then(Value::as_object_mut) else {
        return false;
    };
    if size.get("format").is_some()
        || size.get("enum").is_some_and(|options| *options != gpt_image_size_parameter()["enum"])
        || size.get("requestField").is_some_and(|field| field != "size")
    {
        return false;
    }
    set_request_field(size, "format", json!(GPT_IMAGE_SIZE_FORMAT))
}

fn apply_image_operation_dialect(
    schema: &mut Value,
    identity: &str,
    dialect: RequestDialect,
    operation: GenerationOperation,
) -> bool {
    let Some(request) = request_object_mut(schema, operation) else {
        return false;
    };
    let path = current_request_path(request).to_string();
    match dialect {
        RequestDialect::AliyunBailian => false,
        // Grsai 连接的图片契约在 `apply_image_dialect` 入口整条改写，不会走到这里。
        // Atlas Cloud 连接同理。
        RequestDialect::Grsai | RequestDialect::FzyAi | RequestDialect::AtlasCloud => false,
        // 方舟原生图片接口只承载自家 Seedream；其他家族的图片契约保持原样。
        RequestDialect::VolcengineArk => {
            if !is_seedream_image_model(identity) || path != GATEWAY_IMAGE_PATH {
                return false;
            }
            set_request_field(request, "path", json!(ARK_IMAGE_PATH))
        }
        RequestDialect::OpenAiCompatible => {
            if path != ARK_IMAGE_PATH {
                return false;
            }
            set_request_field(request, "path", json!(GATEWAY_IMAGE_PATH))
        }
    }
}

/// 文本对话：网关 `/v1/chat/completions` ↔ 方舟原生 `/chat/completions`。
fn apply_text_dialect(schema: &mut Value, identity: &str, dialect: RequestDialect) -> bool {
    let Some(request) = request_object_mut(schema, GenerationOperation::TextGeneration) else {
        return false;
    };
    let path = current_request_path(request).to_string();
    let domestic_doubao = identity.starts_with("doubao-") || identity == "doubao";
    match dialect {
        RequestDialect::AliyunBailian => false,
        // Grsai 连接不承载文本对话模型，文本契约保持原样。
        // Atlas Cloud 连接同样只承载图片模型。
        RequestDialect::Grsai | RequestDialect::FzyAi | RequestDialect::AtlasCloud => false,
        RequestDialect::VolcengineArk => {
            if !domestic_doubao || path != GATEWAY_CHAT_PATH {
                return false;
            }
            set_request_field(request, "path", json!(ARK_CHAT_PATH))
        }
        // 只处理 OpenAI 兼容对话端点；Anthropic `/v1/messages` 与 Gemini
        // `…:generateContent` 不受影响。
        RequestDialect::OpenAiCompatible => {
            if path != ARK_CHAT_PATH {
                return false;
            }
            set_request_field(request, "path", json!(GATEWAY_CHAT_PATH))
        }
    }
}

/// 语音：`seed-tts-*` ↔ 豆包 OpenSpeech SSE，`seed-audio-*` ↔ 网关 `/v1/tts/create`。
///
/// 端点由模型家族唯一决定（豆包语音模型只在独立语音连接上提供，网关 TTS 模型只在
/// OpenAI 兼容网关上提供），所以这里不参与连接方言判断，只把历史上按另一家族写下的
/// 定义归一回来，保证 `synthesize_speech` 读到的请求档案与路径始终成对。
fn apply_speech_dialect(schema: &mut Value, identity: &str) -> bool {
    if !is_doubao_voice_tts_model(identity) && !is_gateway_tts_model(identity) {
        return false;
    }
    let Some(operation) = operation_object_mut(schema, GenerationOperation::SpeechGeneration)
    else {
        return false;
    };
    let profile = speech_request_profile(identity);
    let path = if profile == DOUBAO_TTS_REQUEST_PROFILE {
        DOUBAO_TTS_PATH
    } else {
        GATEWAY_TTS_PATH
    };
    let mut changed = set_request_field(operation, "requestProfileId", json!(profile));
    if let Some(request) = operation.get_mut("request").and_then(Value::as_object_mut) {
        changed |= set_request_field(request, "path", json!(path));
        changed |= set_request_field(request, "encoding", json!("json"));
        changed |= set_request_field(request, "parameterContainer", json!("root"));
    }
    changed
}

pub fn infer_catalog_schema(item: &Value, model_id: &str, display_name: &str) -> Value {
    if super::provider::canvas_audio::contract(model_id).is_some() {
        return default_model_schema(model_id, &[GenerationOperation::SpeechGeneration]);
    }
    // PixVerse 和 Seedance 2.5 Flash 的视频能力不能被目录通用 chat 标签覆盖。
    // 若目录提供视频扩展 Schema，仍保留其中的自定义参数与标记。
    if is_pixverse_video_model(model_id) || is_seedance_flash_video_model(model_id) {
        if let Some(schema) = advertised_schema(item)
            && schema.get("video_generation").is_some_and(Value::is_object)
        {
            let mut schema = complete_advertised_schema(schema, model_id);
            if let Some(object) = schema.as_object_mut() {
                object.retain(|key, _| key == "video_generation");
            }
            return schema;
        }
        return default_model_schema(model_id, &[GenerationOperation::VideoGeneration]);
    }
    // 草稿样片契约以完整模型 ID 为准，不能被聚合目录里的 text/chat 标签覆盖。
    if is_seedance_draft_video_model(model_id) {
        return default_model_schema(model_id, &[GenerationOperation::VideoGeneration]);
    }
    // 这八个远端 ID 有明确的按次视频合同。聚合网关的通用目录能力字段可能把
    // 它们误报成 chat/文本，不能让泛化标签覆盖已知的视频请求协议。
    if is_sp25_per_use_video_model(model_id) {
        return default_model_schema(model_id, &[GenerationOperation::VideoGeneration]);
    }
    // RD 网关的三个模型同理：目录能力字段可能把它们误报成 chat/文本。
    if is_rd_video_model(model_id) || is_moyu_magi_video_model(model_id) {
        return default_model_schema(model_id, &[GenerationOperation::VideoGeneration]);
    }
    if is_doubao_voice_tts_model(model_id) || is_gateway_tts_model(model_id) {
        // 语音家族有确定的合成合同（SSE 或二进制音频端点）。聚合目录把这类型号
        // 泛化上报成 chat/text 时，不能让通用能力标签覆盖已知端点，同上面的按次
        // 视频模型规则。
        return default_model_schema(model_id, &[GenerationOperation::SpeechGeneration]);
    }
    if let Some(schema) = advertised_schema(item) {
        return complete_advertised_schema(schema, model_id);
    }

    let advertised = advertised_operation_names(item);
    if !advertised.is_empty() {
        return default_model_schema(model_id, &advertised);
    }

    let identity = format!("{model_id} {display_name}").to_ascii_lowercase();
    // 媒体生成型号必须先于厂商品牌级文本规则判断。例如 seedream 仍以
    // `doubao-` 开头、Gemini Image 仍以 `gemini-` 开头；若先匹配品牌，
    // 它们会被错误预选为文本模型。
    if is_video_model_identity(&identity) {
        return default_model_schema(model_id, &[GenerationOperation::VideoGeneration]);
    }
    if identity.contains("qwen-audio-") && identity.contains("-tts")
        || identity.contains("cosyvoice-v")
    {
        return default_model_schema(model_id, &[GenerationOperation::SpeechGeneration]);
    }
    if identity.contains("gpt-image") || identity.contains("dall-e") {
        return default_model_schema(
            model_id,
            &[
                GenerationOperation::TextToImage,
                GenerationOperation::ImageToImage,
            ],
        );
    }
    if is_image_model_identity(&identity) {
        let name = model_id.to_ascii_lowercase();
        let can_edit = is_gemini_image_model(model_id)
            || matches!(
                seedream_image_version(model_id),
                Some("4.0" | "4.5" | "5.0" | "5.0-lite" | "5.0-pro" | "5.5")
            );
        if name.contains("image-to-image") || name.ends_with("/edit") {
            return default_model_schema(model_id, &[GenerationOperation::ImageToImage]);
        }
        if can_edit && !name.contains("text-to-image") {
            return default_model_schema(
                model_id,
                &[GenerationOperation::TextToImage, GenerationOperation::ImageToImage],
            );
        }
        return default_model_schema(model_id, &[GenerationOperation::TextToImage]);
    }
    if catalog_declares_text_only_output(item) || is_text_model_identity(&identity) {
        return default_model_schema(model_id, &[GenerationOperation::TextGeneration]);
    }
    Value::Object(Map::new())
}

/// 模型目录条目明确声明输出只有文本时（例如 x6.ai 的
/// `architecture.output_modalities: ["text"]`），无需依赖模型命名约定即可判定为文本模型。
fn catalog_declares_text_only_output(item: &Value) -> bool {
    let Some(outputs) = item
        .pointer("/architecture/output_modalities")
        .or_else(|| item.pointer("/architecture/outputModalities"))
        .and_then(Value::as_array)
    else {
        return false;
    };
    let mut has_text = false;
    for output in outputs {
        if output.as_str() == Some("text") {
            has_text = true;
        } else {
            return false;
        }
    }
    has_text
}

/// 判断身份串中是否包含一个由非字母数字分隔的完整 ASCII 标记。
fn contains_identity_token(identity: &str, expected: &str) -> bool {
    identity
        .split(|character: char| !character.is_ascii_alphanumeric())
        .any(|token| token == expected)
}

fn is_wan_30_video_model(model_id: &str) -> bool {
    let identity = model_id.to_ascii_lowercase();
    identity.contains("wan3.0-video") || identity.contains("wan3-0-video")
}

/// 只接受文档的完整型号，避免把 PixVerse-V5 或未来后缀型号误套 V6/C1 能力。
pub(crate) fn is_pixverse_video_model(model_id: &str) -> bool {
    ["PixVerse-V6", "PixVerse-C1", "PixVerse-V6-Max"].iter()
        .any(|id| model_id.eq_ignore_ascii_case(id))
}

fn pixverse_video_operation_schema(model_id: &str) -> Option<Value> {
    if !is_pixverse_video_model(model_id) {
        return None;
    }
    let mut parameters = json!({
        "aspect_ratio": {
            "type": "string", "label": "画幅", "default": "16:9",
            "enum": ["16:9", "9:16", "4:3", "3:4", "1:1", "2:3", "3:2", "21:9"],
            "order": 0
        },
        "duration": {
            "type": "integer", "label": "时长", "default": 5,
            "enum": (1..=15).map(Value::from).collect::<Vec<_>>(), "order": 1
        },
        "quality": {
            "type": "string", "label": "清晰度", "default": "540p",
            "enum": ["360p", "540p", "720p", "1080p"],
            "requestLocation": "metadata", "order": 2
        },
        "generate_audio_switch": {
            "type": "boolean", "label": "生成音频", "default": false,
            "requestLocation": "metadata", "order": 3
        },
        "seed": {
            "type": "integer", "label": "随机种子", "optional": true, "minimum": 0, "maximum": 2147483647, "order": 5
        },
        "template_id": {
            "type": "integer", "label": "特效模板 ID", "optional": true,
            "requestLocation": "metadata", "order": 6
        },
        "action": {
            "type": "string", "label": "能力模式", "optional": true,
            "enum": ["text", "img", "transition", "extend", "fusion", "lip_sync",
                "sound_effect", "restyle", "swap", "multi_transition", "mimic", "modify",
                "upscale", "avatar", "agent"], "requestLocation": "metadata", "order": 7
        },
        "source_video_id": {
            "type": "string", "label": "源视频任务 ID", "optional": true,
            "requestLocation": "metadata", "order": 8
        },
        "video_media_id": {"type": "string", "label": "已上传视频 ID", "optional": true, "requestLocation": "metadata", "order": 8.1},
        "audio_media_id": {"type": "string", "label": "已上传音频 ID", "optional": true, "requestLocation": "metadata", "order": 10.1},
        "sound_effect_content": {"type": "string", "label": "音效描述", "optional": true, "requestLocation": "metadata", "order": 10.2},
        "sound_effect_switch": {"type": "boolean", "label": "生成音效", "default": true, "requestLocation": "metadata", "order": 10.3},
        "restyle_id": {
            "type": "string", "label": "重绘风格 ID", "optional": true,
            "requestLocation": "metadata", "order": 9
        },
        "lip_sync_tts_content": {
            "type": "string", "label": "对口型朗读文本", "optional": true,
            "requestLocation": "metadata", "order": 10
        },
        "lip_sync_tts_speaker_id": {
            "type": "string", "label": "对口型音色 ID", "optional": true,
            "requestLocation": "metadata", "order": 11
        }
    });
    if model_id.eq_ignore_ascii_case("PixVerse-V6") {
        parameters["reference_mode"] = json!({"type": "string", "label": "参考模式", "optional": true, "enum": ["omni"], "requestLocation": "metadata", "order": 7.1});
        parameters["generate_multi_clip_switch"] = json!({
            "type": "boolean", "label": "多镜头", "default": false,
            "requestLocation": "metadata", "order": 4
        });
    }
    if let Some(actions) = parameters["action"]["enum"].as_array_mut() {
        actions.retain(|action| action.as_str().is_some_and(|action|
            super::canvas_model_capabilities::pixverse_action_restriction(model_id, action).is_none()));
    }
    Some(json!({
        "resultType": "video",
        "requestProfileId": GatewayProfile::PixVerse.profile_id(),
        "profileVersion": 1,
        "request": {
            "path": GATEWAY_VIDEO_PATH,
            "observePath": "/v1/video/generations/{task_id}",
            "encoding": "json", "parameterContainer": "root",
            "mediaEncoding": "pixverse_image_inputs", "mediaField": "images",
            "metadataField": "metadata", "promptMode": "prompt_or_media"
        },
        "parameters": parameters
    }))
}

pub(crate) fn is_seedance_20_video_model(model_id: &str) -> bool {
    let identity = model_id.to_ascii_lowercase();
    identity.contains("seedance-2-0") || identity.contains("seedance-2.0")
}

/// 方舟把 Seedance 2.6 与 2.5 归为同一合同（4–30 秒、30/10/10 参考素材、任务类型），
/// 故 2.6 复用本判定；与 2.5 的差异（无 480p、无样片）在 `is_seedance_26_video_model` 处理。
pub(crate) fn is_seedance_25_video_model(model_id: &str) -> bool {
    let identity = model_id.to_ascii_lowercase();
    identity.contains("seedance-2-5") || identity.contains("seedance-2.5") || is_seedance_26_video_model(&identity)
}

pub(crate) fn is_seedance_26_video_model(model_id: &str) -> bool {
    let identity = model_id.to_ascii_lowercase();
    identity.contains("seedance-2-6") || identity.contains("seedance-2.6")
}

pub(crate) const SEEDANCE_25_FLASH_MODEL: &str = "doubao-seedance-2-5-flash-261115";
pub(crate) const SEEDANCE_25_FLASH_DISPLAY_NAME: &str = "Seedance 2.5 Flash";
pub(crate) const SEEDANCE_26_FLASH_MODEL: &str = "doubao-seedance-2-6-flash-261215";
pub(crate) const SEEDANCE_26_FLASH_DISPLAY_NAME: &str = "Seedance 2.6 Flash";

pub(crate) fn is_seedance_25_flash_video_model(model_id: &str) -> bool {
    model_id.eq_ignore_ascii_case(SEEDANCE_25_FLASH_MODEL)
}

pub(crate) fn is_seedance_26_flash_video_model(model_id: &str) -> bool {
    model_id.eq_ignore_ascii_case(SEEDANCE_26_FLASH_MODEL)
}

/// 任一 Seedance Flash 型号（2.5 / 2.6）：目录标签兜底与能力提示共用。
pub(crate) fn is_seedance_flash_video_model(model_id: &str) -> bool {
    is_seedance_25_flash_video_model(model_id) || is_seedance_26_flash_video_model(model_id)
}

pub(crate) fn is_seedance_draft_video_model(model_id: &str) -> bool {
    matches!(
        model_id,
        "doubao-seedance-2-5-260628" | "doubao-seedance-2.5"
    )
}

pub(crate) fn is_ark_seedance_draft_video_model(model_id: &str) -> bool {
    is_seedance_draft_video_model(model_id)
        || model_id.eq_ignore_ascii_case("dreamina-seedance-2-5-260628")
}

/// Seedance 系列「全模态参考」的素材上限。
///
/// 来源：火山方舟与 BytePlus ModelArk（海外 Dreamina）《创建视频生成任务 API ·
/// 模型能力》与《视频生成教程 · 使用限制》：
///
/// - Seedance 2.5（国内 `doubao-seedance-2-5-*` 与海外 `dreamina-seedance-2.5` /
///   `dreamina-seedance-2-5-*`）：参考图片 0–30 张、参考视频 0–10 个（单个 2–30 秒、
///   所有参考视频合计 ≤ 30 秒）、参考音频 0–10 段（单个 2–30 秒、
///   所有参考音频合计 ≤ 30 秒）；
/// - Seedance 2.5 Flash：参考图片 0–10 张、参考视频 0–5 个、参考音频 0–5 段，
///   参考视频与参考音频各自合计 ≤ 30 秒；
/// - Seedance 2.0 系列（国内与海外 Dreamina）：参考图片 0–9 张、参考视频 0–3 个
///   （单个 2–15 秒、合计 ≤ 15 秒）、参考音频 0–3 段（单个 2–15 秒、合计 ≤ 15 秒）。
///
/// 供应商对参考视频/参考音频时长给予约 0.2 秒容器/编码帧取整容差（例如 2.5 上游
/// 实际校验 `<= 30.2`，2.0 为 `<= 15.2`），超限一律返回 400 InvalidParameter
/// （"The parameter `content` specified in the request is not valid: the parameter
/// video/audio total duration (seconds) specified in the request must be less than
/// or equal to 30.2 for model dreamina-seedance-2-5 / doubao-seedance-2-5 in r2v"）。
/// 应用侧按上游真实上限先校验：既不误杀 30.0 秒裁剪后因编码帧填充变成 30.05 秒
/// 的合法片段，又能在明显超限时于本地提前拦下并说清每段参考素材的实测时长。
#[derive(Clone, Copy)]
pub(crate) struct SeedanceReferenceLimits {
    pub max_images: usize,
    pub max_videos: usize,
    pub max_audios: usize,
    /// 单个参考视频 / 参考音频的时长下限（秒）。
    pub min_media_seconds: f64,
    /// 单个参考视频 / 参考音频的文档时长上限（秒）。
    pub max_single_seconds: f64,
    /// 所有参考视频合计时长的文档上限（秒）。
    pub max_video_total_seconds: f64,
    /// 所有参考音频合计时长的文档上限（秒）。
    pub max_audio_total_seconds: f64,
    /// 供应商校验允许的容器/帧对齐容差（秒，例如 30.0 → 30.2、15.0 → 15.2）。
    pub max_duration_tolerance_seconds: f64,
}

/// 该模型是否走 Seedance「全模态参考」契约（`content` 数组里的参考图 / 参考视频 /
/// 参考音频），并返回它的素材上限。
///
/// 不套用本表的两类模型：
/// - RD 网关（`rd-seedance-2.5-*`）：顶层字段契约，参考素材走
///   `reference_videos` / `reference_audios`，上限与方舟原生不同；
/// - 按次系列（`sp2.5-*`）：自有契约与档位表。
///
/// 海外 Dreamina Seedance（BytePlus ModelArk 及海外聚合网关）同样走 `content`
/// 全模态参考契约，且实测与文档均按相同上限校验（2.5 合计 ≤ 30.2s，2.0 合计 ≤ 15.2s），
/// 因此纳入本表；其国内专属的任务合同与素材身份透传由
/// [`is_domestic_seedance_reference_model`] 单独区分，不与本表混用。
///
/// 注意**草稿样片不在排除名单里**：`doubao-seedance-2-5-260628` 在魔芋等
/// 网关上既是普通 Seedance 2.5 的模型 ID，也被草稿样片档案复用，而「样片
/// 模式」提交仍然携带参考素材、同样受方舟的时长上限约束。真正不携带参考
/// 素材的是 `draft_task` 晋升请求，那条路径不经过本表的校验点。
pub(crate) fn seedance_reference_limits(model_id: &str) -> Option<SeedanceReferenceLimits> {
    if is_rd_video_model(model_id) || is_sp25_per_use_video_model(model_id) {
        return None;
    }
    if is_seedance_25_video_model(model_id) {
        let flash = is_seedance_25_flash_video_model(model_id)
            || model_id.to_ascii_lowercase().contains("flash");
        let (max_images, max_videos, max_audios) = if flash {
            (10, 5, 5)
        } else {
            (30, 10, 10)
        };
        return Some(SeedanceReferenceLimits {
            max_images,
            max_videos,
            max_audios,
            min_media_seconds: 2.0,
            max_single_seconds: 30.0,
            max_video_total_seconds: 30.0,
            max_audio_total_seconds: 30.0,
            max_duration_tolerance_seconds: 0.2,
        });
    }
    if is_seedance_20_video_model(model_id) {
        return Some(SeedanceReferenceLimits {
            max_images: 9,
            max_videos: 3,
            max_audios: 3,
            min_media_seconds: 2.0,
            max_single_seconds: 15.0,
            max_video_total_seconds: 15.0,
            max_audio_total_seconds: 15.0,
            max_duration_tolerance_seconds: 0.2,
        });
    }
    None
}

/// 国内 Seedance 全模态参考（非海外 Dreamina）：启用国内任务合同
/// （`omni_reference_task_type`）、云素材身份透传与 `@视频N` 提示词规范。
pub(crate) fn is_domestic_seedance_reference_model(model_id: &str) -> bool {
    !is_dreamina_seedance_video_model(model_id) && seedance_reference_limits(model_id).is_some()
}

/// 同名模型在方舟上保留原生能力，只有 OpenAI 兼容网关采用本次草稿样片合同。
/// 普通生成提供 480p/720p/1080p/4k；网关样片转正片使用固定 1080p 的 draft_task。
/// 客户端保留用户显式选择，实际能力由连接对应的服务端判断。
fn apply_seedance_draft_video_dialect(
    schema: &mut Value,
    model_id: &str,
    dialect: RequestDialect,
) -> bool {
    if !is_seedance_draft_video_model(model_id) {
        return false;
    }
    let Some(operation) = operation_object_mut(schema, GenerationOperation::VideoGeneration) else {
        return false;
    };
    let replacement = match dialect {
        RequestDialect::OpenAiCompatible => {
            let mut durations = vec![json!(-1)];
            durations.extend((4..=30).map(Value::from));
            json!({
                "resultType": "video",
                "requestProfileId": GatewayProfile::SeedanceDraft.profile_id(),
                "profileVersion": 1,
                "request": {
                    "path": GATEWAY_VIDEO_PATH,
                    "observePath": "/v1/video/generations/{task_id}",
                    "encoding": "json",
                    "parameterContainer": "metadata",
                    "contentContainer": "metadata"
                },
                "parameters": {
                    "ratio": {
                        "type": "string", "label": "画幅", "default": "adaptive",
                        "enum": ["16:9", "4:3", "1:1", "3:4", "9:16", "21:9", "adaptive"]
                    },
                    "resolution": {
                        "type": "string", "label": "分辨率", "default": "720p",
                        "enum": ["720p", "480p", "1080p", "4k"]
                    },
                    "duration": {
                        "type": "integer", "label": "时长", "default": 5, "enum": durations
                    },
                    "generate_audio": {
                        "type": "boolean", "label": "生成音频", "default": true
                    },
                    "draft": {
                        "type": "boolean", "label": "生成草稿样片", "default": false
                    },
                    "omni_reference_task_type": {
                        "type": "string", "label": "任务类型", "default": "auto",
                        "enum": ["auto", "reference", "edit", "extend"]
                    },
                    "output_format": {
                        "type": "string", "label": "输出格式", "default": "mp4", "enum": ["mp4", "mov"]
                    }
                }
            })
        }
        RequestDialect::VolcengineArk
            if operation.get("requestProfileId").and_then(Value::as_str)
                == Some(GatewayProfile::SeedanceDraft.profile_id()) =>
        {
            // default_operation_schema 按名称提供通用国内 Seedance 档案；端点随后
            // 仍由本连接的方言统一改写，恢复方舟档案不改变其他模型或适配器。
            default_operation_schema(model_id, GenerationOperation::VideoGeneration)
        }
        _ => return false,
    };
    let mut replacement = replacement.as_object().cloned().unwrap_or_default();
    for (key, value) in operation.iter() {
        if !matches!(
            key.as_str(),
            "parameters" | "request" | "requestProfileId" | "profileVersion" | "resultType"
        ) {
            replacement.insert(key.clone(), value.clone());
        }
    }
    if *operation == replacement {
        return false;
    }
    *operation = replacement;
    true
}

pub(crate) fn is_dreamina_seedance_video_model(model_id: &str) -> bool {
    model_id.to_ascii_lowercase().contains("dreamina-seedance")
}

/// Veo 系列（Google Veo）：`veo-3`、`veo-3-fast`、`veo-3.1`、`veo-3.1-fast`。
/// 按「非字母数字分隔的完整 ASCII 标记」匹配，避免把 `video` 等相近词误判。
fn is_veo_video_model(model_id: &str) -> bool {
    let identity = model_id.to_ascii_lowercase();
    contains_identity_token(&identity, "veo")
}

/// Vidu 系列（魔芋 AI 聚合平台）：`vidu2.0` / `viduq1` / `viduq3-pro` /
/// `viduq3-turbo`。四个模型走同一套 Vidu 端点与请求契约，差异仅在分辨率白名单
/// 与能力（`viduq3-pro` 不支持 ≥3 张参考图生视频）。
/// 按「非字母数字分隔的完整 ASCII 标记」匹配，避免把 `video` 等相近词误判。
fn is_vidu_video_model(model_id: &str) -> bool {
    let identity = model_id.to_ascii_lowercase();
    contains_identity_token(&identity, "vidu")
        || identity.contains("vidu2.0")
        || identity.contains("viduq1")
        || identity.contains("viduq3")
}

/// MiniMax-H3（魔芋平台新一代视频生成模型）：`MiniMax-H3`。
/// 走独立的 MiniMax-H3 请求契约：`resolution` 取 `768P`/`2K`，媒体通过
/// `metadata.first_frame_image` / `last_frame_image` / `reference_images` /
/// `reference_videos` / `reference_audios` 传入，`metadata.task_type` 区分
/// 文生/图生/参考生成（generation）与 768P→2K 再生成（regeneration）。
fn is_minimax_h3_video_model(model_id: &str) -> bool {
    let identity = model_id.to_ascii_lowercase();
    identity.contains("minimax-h3")
        || identity.contains("minimax_h3")
        || identity.contains("minimax h3")
}

fn minimax_h3_uses_standard_resolution(model_id: &str) -> bool {
    ["minimax-h3-fast", "minimax-h3-max"]
        .iter()
        .any(|id| model_id.eq_ignore_ascii_case(id))
}

/// 按次系列只接受文档列出的八个完整 ID；相近名称或后缀版本不能套用此契约。
pub(crate) fn sp25_per_use_limits(model_id: &str) -> Option<(u32, u32, u32, u32)> {
    match model_id {
        "sp2.5-720p-4-15s" => Some((4, 15, 10, 0)),
        "sp2.5-720p-16-30s" => Some((16, 30, 10, 0)),
        "sp2.5-720p-30s-ch1" => Some((30, 30, 30, 0)),
        "sp2.5-720p-30s-ch2" => Some((30, 30, 9, 0)),
        "sp2.5-720p-30s-ch3" => Some((30, 30, 30, 0)),
        "sp2.5-720p-30s-ch4" => Some((30, 30, 9, 0)),
        "sp2.5-720p-30s-ch5" => Some((30, 30, 10, 10)),
        "sp2.5-720p-30s-ch6" => Some((30, 30, 30, 10)),
        _ => None,
    }
}

pub(crate) fn is_sp25_per_use_video_model(model_id: &str) -> bool {
    sp25_per_use_limits(model_id).is_some()
}

fn sp25_per_use_video_operation_schema(model_id: &str) -> Option<Value> {
    let (minimum_duration, maximum_duration, max_images, max_audios) =
        sp25_per_use_limits(model_id)?;
    let durations = (minimum_duration..=maximum_duration)
        .map(Value::from)
        .collect::<Vec<_>>();
    let mut parameters = json!({
        "ratio": {
            "type": "string",
            "label": "画幅",
            "default": "16:9",
            "enum": ["16:9", "9:16", "1:1", "4:3", "3:4", "21:9"],
            "requestField": "ratio",
            "order": 0
        }
    });
    // 固定 30 秒型号由模型 ID 锁定时长，默认省略；文档也接受显式传 30。
    if minimum_duration != maximum_duration {
        parameters["duration"] = json!({
            "type": "integer",
            "label": "时长",
            "default": minimum_duration,
            "enum": durations,
            "requestField": "duration",
            "order": 1
        });
    } else {
        parameters["duration"] = json!({
            "type": "integer",
            "label": "时长",
            "optional": true,
            "enum": [30],
            "requestField": "duration",
            "order": 1
        });
    }
    // 分辨率同样由模型 ID 锁定；默认省略，但允许文档声明的显式 720P。
    parameters["resolution"] = json!({
        "type": "string",
        "label": "分辨率",
        "optional": true,
        "enum": ["720P"],
        "requestField": "resolution",
        "order": 2
    });
    Some(json!({
        "resultType": "video",
        "requestProfileId": GatewayProfile::Sp25PerUse.profile_id(),
        "profileVersion": 1,
        "request": {
            "path": "/v1/video/generations",
            "encoding": "json",
            "parameterContainer": "root",
            "mediaEncoding": "sp25_per_use_urls",
            "mediaField": "images",
            "audioField": "reference_audios",
            "maxImages": max_images,
            "maxAudios": max_audios,
            "maxVideos": 0
        },
        "parameters": parameters
    }))
}

/// Seedance 2.5 RD 网关的按档位能力表。文档声明“本系列所有模型共用这套契约，
/// 只有价格、时长范围和参考素材上限不同”，因此这里按完整模型 ID 建表（与按次
/// 系列同一原则：相近名称或后缀版本不能套用此契约），未来新增档位只需扩表。
///
/// - `rd-seedance-2.5-480p/720p/1080p`：4–30 秒，30 图 + 10 视频 + 10 音频，
///   分辨率由模型 ID 锁定（`resolution` 可省略，传了必须与档位一致）。
#[derive(Clone, Copy)]
pub(crate) struct RdVideoLimits {
    /// 模型档位对应的显式分辨率值（文档示例为大写 `720P`）。
    pub resolution: &'static str,
    pub minimum_duration: u32,
    pub maximum_duration: u32,
    pub max_images: u32,
    pub max_videos: u32,
    pub max_audios: u32,
}

pub(crate) fn rd_video_limits(model_id: &str) -> Option<RdVideoLimits> {
    let resolution = match model_id {
        "rd-seedance-2.5-480p" => "480P",
        "rd-seedance-2.5-720p" => "720P",
        "rd-seedance-2.5-1080p" => "1080P",
        _ => return None,
    };
    Some(RdVideoLimits {
        resolution,
        minimum_duration: 4,
        maximum_duration: 30,
        max_images: 30,
        max_videos: 10,
        max_audios: 10,
    })
}

pub(crate) fn is_rd_video_model(model_id: &str) -> bool {
    rd_video_limits(model_id).is_some()
}

/// Seedance 2.5 RD 网关的视频操作 Schema。
///
/// 该网关（new-api 内核）与魔芋 Seedance 契约（`metadata.content` + `metadata.*`）
/// 不同：`model`/`prompt`/`duration`/`ratio`/`resolution`/`generate_audio` 以及媒体
/// 数组 `images`/`reference_videos`/`reference_audios`/`start_frame`/`end_frame` 全部
/// 是顶层字段。模型 ID 含 `seedance-2.5` 子串，必须排在通用 Seedance 分支之前，
/// 否则会被误判为魔芋契约。
///
/// 媒体上传沿用按次系列的 `POST /v1/assets/uploads`（免费），本地素材先上传取回
/// 公网 URL 再提交；该网关没有素材库浏览接口，素材库侧按主机排除。
fn rd_video_operation_schema(model_id: &str) -> Option<Value> {
    let limits = rd_video_limits(model_id)?;
    let durations = (limits.minimum_duration..=limits.maximum_duration)
        .map(Value::from)
        .collect::<Vec<_>>();
    let parameters = json!({
        "duration": {
            "type": "integer",
            "label": "时长",
            "default": 5,
            "enum": durations,
            "requestField": "duration",
            "order": 0
        },
        "ratio": {
            "type": "string",
            "label": "画幅",
            "default": "16:9",
            "enum": ["16:9", "9:16", "1:1", "4:3", "3:4", "21:9"],
            "requestField": "ratio",
            "order": 1
        },
        "resolution": {
            "type": "string",
            "label": "分辨率",
            "optional": true,
            "enum": [limits.resolution],
            "requestField": "resolution",
            "order": 2
        },
        "generate_audio": {
            "type": "boolean",
            "label": "生成音频",
            "default": true,
            "requestField": "generate_audio",
            "order": 3
        }
    });
    Some(json!({
        "resultType": "video",
        "requestProfileId": GatewayProfile::RdVideo.profile_id(),
        "profileVersion": 1,
        "request": {
            "path": "/v1/video/generations",
            "encoding": "json",
            "parameterContainer": "root",
            "mediaEncoding": "rd_video_urls",
            "mediaField": "images",
            "videoField": "reference_videos",
            "audioField": "reference_audios",
            "maxImages": limits.max_images,
            "maxVideos": limits.max_videos,
            "maxAudios": limits.max_audios
        },
        "parameters": parameters
    }))
}

/// 已知视频生成家族与常见生成方向缩写。这里不使用宽泛的厂商品牌名，避免把
/// 同一厂商的文本模型误判为视频；供应商显式声明的 operations 永远拥有更高优先级。
fn is_video_model_identity(identity: &str) -> bool {
    const VIDEO_FRAGMENTS: [&str; 23] = [
        "seedance",
        "wan3.0-video",
        "wan3-0-video",
        "minimax-video",
        "minimax-h3",
        "minimax_h3",
        "hunyuan-video",
        "cogvideo",
        "ltx-video",
        "text-to-video",
        "image-to-video",
        "video-generation",
        "video-gen",
        "pixverse",
        "hailuo",
        "runway-gen",
        "luma-ray",
        "ray-2",
        "ray2",
        "vidu",
        "magi-2",
        "视频生成",
        "视频模型",
    ];
    const VIDEO_TOKENS: [&str; 7] = ["sora", "veo", "kling", "vidu", "pika", "t2v", "i2v"];

    VIDEO_FRAGMENTS
        .iter()
        .any(|fragment| identity.contains(fragment))
        || VIDEO_TOKENS
            .iter()
            .any(|token| contains_identity_token(identity, token))
}

/// 已知图片生成家族。`image` 本身不作为通用标记，以免把图片理解、Embedding
/// 等非生成模型误选为图片模型；品牌与 image 的组合则足够明确。
fn is_image_model_identity(identity: &str) -> bool {
    const IMAGE_FRAGMENTS: [&str; 17] = [
        "seedream",
        "stable-diffusion",
        "stable diffusion",
        "stable-image",
        "qwen-image",
        "image-generation",
        "image-gen",
        "text-to-image",
        "image-to-image",
        "midjourney",
        "ideogram",
        "recraft",
        "cogview",
        "kolors",
        "nano-banana",
        "图片生成",
        "图片模型",
    ];
    const IMAGE_TOKENS: [&str; 4] = ["flux", "sdxl", "imagen", "photon"];

    IMAGE_FRAGMENTS
        .iter()
        .any(|fragment| identity.contains(fragment))
        || IMAGE_TOKENS
            .iter()
            .any(|token| contains_identity_token(identity, token))
        || ((identity.contains("gemini") || identity.contains("qwen"))
            && contains_identity_token(identity, "image"))
}

/// Gemini 图片生成家族。旧型号使用 OpenAI Images 比例参数；Nano Banana 2.1
/// 使用独立原生档案传递分辨率和思考配置。多张由业务侧拆分调用。
fn is_gemini_image_model(model_id: &str) -> bool {
    let identity = model_id.to_ascii_lowercase();
    is_nano_banana_21_model(&identity)
        || (identity.contains("gemini") && contains_identity_token(&identity, "image"))
}

pub(crate) const NANO_BANANA_21_PROFILE: &str = "gemini_native_image_v1";
pub(crate) const NANO_BANANA_21_RATIOS: &[&str] = &["1:1", "16:9", "9:16", "4:3", "3:4", "3:2", "2:3", "4:5", "5:4", "21:9", "1:4", "4:1", "1:8", "8:1"];

pub(crate) fn is_nano_banana_21_model(model_id: &str) -> bool {
    model_id.eq_ignore_ascii_case("gemini-nano-banana-2.1")
}

fn nano_banana_21_operation_schema() -> Value {
    json!({
        "resultType": "image", "requestProfileId": NANO_BANANA_21_PROFILE, "profileVersion": 1,
        "request": {"path": "/v1beta/models/gemini-nano-banana-2.1:generateContent", "encoding": "json", "parameterContainer": "root", "mediaEncoding": "gemini_native_parts"},
        "parameters": {
            "aspect_ratio": {"type": "string", "label": "画幅", "default": "1:1", "enum": NANO_BANANA_21_RATIOS, "order": 0},
            "resolution": {"type": "string", "label": "分辨率", "default": "1K", "enum": ["1K", "2K", "4K"], "order": 1},
            "thinking_level": {"type": "string", "label": "思考强度", "default": "medium", "enum": ["minimal", "medium", "high"], "description": "快速模式延迟更低；深入模式投入更多推理，耗时与费用可能增加。", "order": 2}
        }
    })
}

/// Doubao Seedream 图片生成模型（如 `doubao-seedream-5-0-260128`（moyu 文档
/// 推荐）、`doubao-seedream-4-5-251128`、`doubao-seedream-5-0-pro-260628`）。
/// moyu 聚合平台走 OpenAI Images API（`POST /v1/images/generations`），但契约与
/// dall-e/gpt-image 不同：普通版本沿用网关 2K 基础参数；5.0 Pro 独立支持
/// 1K/1.5K/2K 及自定义像素尺寸，不能套用普通版本的最低像素限制。
/// 并支持 `watermark`、`response_format`（url/b64_json）、组图模式
/// （`sequential_image_generation`）与输出格式（`output_format`：jpg/png/webp）
/// 等 Seedream 专属参数。与视频模型 seedance 名称不同（`seedream` 不含
/// `seedance` 子串），互不干扰。
pub(crate) fn is_seedream_image_model(model_id: &str) -> bool {
    model_id.to_ascii_lowercase().contains("seedream")
}

/// Seedream 图片模型的能力版本：按模型 ID 中的版本标记识别高级参数支持范围。
/// - `5.0`：moyu 文档推荐的标准 Seedream 5.0（如 `doubao-seedream-5-0-260128`），
///   支持组图、输出格式
/// - `5.0-pro`：图层拆分、提示词优化、输出格式、透明背景（仅图生图）
/// - `5.0-lite`：组图、提示词优化、联网搜索、输出格式
/// - `4.5` / `4.0`：组图
/// - `generic`：其他 Seedream 变体按 4.x 通用契约处理（只含基础参数）
fn seedream_image_version(model_id: &str) -> Option<&'static str> {
    let identity = model_id.to_ascii_lowercase();
    if !identity.contains("seedream") {
        return None;
    }
    if identity.contains("seedream-5-5") || identity.contains("seedream-5.5") {
        Some("5.5")
    } else if identity.contains("seedream-5-0-pro") || identity.contains("seedream-5.0-pro") {
        Some("5.0-pro")
    } else if identity.contains("seedream-5-0-lite") || identity.contains("seedream-5.0-lite") {
        Some("5.0-lite")
    } else if identity.contains("seedream-5-0") || identity.contains("seedream-5.0") {
        Some("5.0")
    } else if identity.contains("seedream-4-5") || identity.contains("seedream-4.5") {
        Some("4.5")
    } else if identity.contains("seedream-4-0") || identity.contains("seedream-4.0") {
        Some("4.0")
    } else {
        Some("generic")
    }
}

/// 聚合网关（如 x6.ai）发布的模型 ID 可能带 `厂商/` 命名空间前缀
/// （例如 `google/gemini-4-neon-default`）；家族识别同时检查完整身份与去掉前缀的裸模型名。
fn bare_model_name(identity: &str) -> &str {
    identity.rsplit('/').next().unwrap_or(identity)
}

/// 按模型 ID / 显示名特征识别文本（对话）模型。
/// 供应商（moyu、x6.ai 等聚合平台）的 `/v1/models` 不返回模型能力分类，只能按命名约定推断；
/// 视频模型（seedance）与图片模型（gpt-image / dall-e）已在调用方先行排除。
fn is_text_model_identity(identity: &str) -> bool {
    const TEXT_MODEL_PREFIXES: [&str; 15] = [
        "gpt-", "gpt", "chatgpt", "o1", "o3", "o4", "claude", "gemini", "deepseek", "qwen", "glm",
        "kimi", "doubao", "ernie", "hunyuan",
    ];
    const TEXT_MODEL_CONTAINS: [&str; 8] = [
        "moonshot", "llama", "mistral", "mixtral", "minimax", "step-", "-chat", "chat-",
    ];
    let model_token = identity.split_whitespace().next().unwrap_or(identity);
    let bare = bare_model_name(model_token);
    // 精确前缀（如 gpt-4o、o3-mini、glm-4）。
    if TEXT_MODEL_PREFIXES
        .iter()
        .any(|prefix| identity.starts_with(prefix) || bare.starts_with(prefix))
    {
        return true;
    }
    TEXT_MODEL_CONTAINS
        .iter()
        .any(|fragment| identity.contains(fragment) || bare.contains(fragment))
}

/// 按模型 ID 推断文本接口的请求档案（request profile）。
/// moyu 等聚合平台同时代理 OpenAI 兼容、Anthropic Messages、Gemini generateContent
/// 三种文本接口，运行时按该档案自动适配请求与响应格式。
/// 带厂商命名空间前缀的型号（如 `google/gemini-4-neon-default`、`anthropic/claude-*`）
/// 属于统一 OpenAI 兼容网关（如 x6.ai），走 `/v1/chat/completions`，避免命中聚合网关
/// 不稳定的 `/v1beta` 兼容层导致响应头长时间挂起。
pub fn text_request_profile(model_id: &str) -> &'static str {
    let identity = model_id.to_ascii_lowercase();
    if identity.starts_with("claude") {
        "anthropic_messages_v1"
    } else if identity.starts_with("gemini") {
        "gemini_generate_content_v1"
    } else {
        "openai_chat_v1"
    }
}

/// 语音合成的请求档案同样按模型家族落定：`seed-tts-*` 只在豆包语音 OpenSpeech
/// 上有 SSE 接口，`seed-audio-*` 只在 OpenAI 兼容网关上有 `/v1/tts/create`。
/// 两个家族互斥，因此这里不需要连接方言参与。
pub fn is_doubao_voice_tts_model(model_id: &str) -> bool {
    model_id.trim().to_ascii_lowercase().starts_with("seed-tts")
}

pub fn is_gateway_tts_model(model_id: &str) -> bool {
    model_id
        .trim()
        .to_ascii_lowercase()
        .starts_with("seed-audio")
}

fn speech_request_profile(model_id: &str) -> &'static str {
    if is_doubao_voice_tts_model(model_id) {
        DOUBAO_TTS_REQUEST_PROFILE
    } else {
        GATEWAY_TTS_REQUEST_PROFILE
    }
}

/// 语音操作 Schema。两个消费方共用这一份契约：
/// - `synthesize_speech` 命令（配音工作流）：参数由命令体直接给出；
/// - 画布音频节点的生成任务：参数由前端随任务提交（`format` / `sample_rate` /
///   `voice_setting_*` / `speaker`）。
///
/// 因此这里**不**把参数声明成节点表单字段，避免生成一排没有消费者的控件；
/// 任务参数也不是白名单——`normalize_parameters` 以调用方给的键为基底，只补
/// Schema 里声明过的缺省值，因此前端自带的键会原样进入请求体。
fn speech_operation_schema(model_id: &str) -> Value {
    if let Some(contract) = super::provider::canvas_audio::contract(model_id) {
        return json!({
            "resultType": "audio",
            "audioTool": contract.tool,
            "requestProfileId": contract.profile,
            "profileVersion": 1,
            "request": { "path": contract.path, "encoding": "json", "parameterContainer": "root" },
            "parameters": {}
        });
    }
    let (profile, path) = match speech_request_profile(model_id) {
        DOUBAO_TTS_REQUEST_PROFILE => (DOUBAO_TTS_REQUEST_PROFILE, DOUBAO_TTS_PATH),
        _ => (GATEWAY_TTS_REQUEST_PROFILE, GATEWAY_TTS_PATH),
    };
    json!({
        "resultType": "audio",
        "requestProfileId": profile,
        "profileVersion": 1,
        "request": {
            "path": path,
            "encoding": "json",
            "parameterContainer": "root"
        },
        "parameters": {}
    })
}

pub fn schema_for_enabled_operations(
    discovered: &Value,
    model_id: &str,
    operations: &[GenerationOperation],
    dialect: RequestDialect,
) -> Value {
    let discovered = discovered.as_object();
    let mut schema = Map::new();
    for operation in operations {
        let key = operation.as_str();
        // 以规范 Schema 为基底，保证每个操作条目都带有校验依赖的字段
        // （`parameters`、`resultType`、请求档案）。历史遗留的畸形条目
        // （例如只含 `{ resultType: "video" }`、缺失 `parameters`）会被这里补齐；
        // 服务商下发的字段再叠加到基底之上，自定义参数不会丢失。
        let mut definition = default_operation_schema(model_id, *operation)
            .as_object()
            .cloned()
            .unwrap_or_default();
        if let Some(provided) = discovered
            .and_then(|schema| schema.get(key))
            .and_then(Value::as_object)
        {
            for (field, value) in provided {
                definition.insert(field.clone(), value.clone());
            }
        }
        // 保证每个操作条目都带合法的 `parameters` 对象，这是
        // `validate_schema_for_operations` 的硬性要求。历史畸形条目（只含 `resultType`）
        // 缺该字段，补一个空对象即可通过校验；若服务商下发过参数，base 中已包含。
        // `resultType` 由操作键（video_generation / text_to_image …）本身决定，沿用
        // `default_operation_schema` 的规范值；一旦不匹配，仍由校验层报错，不在此静默覆盖。
        if !definition.get("parameters").is_some_and(Value::is_object) {
            definition.insert("parameters".into(), Value::Object(Map::new()));
        }
        schema.insert(key.to_string(), Value::Object(definition));
    }
    let mut schema = Value::Object(schema);
    refresh_wan_30_video_defaults(&mut schema, model_id);
    refresh_dreamina_seedance_video_defaults(&mut schema, model_id);
    refresh_seedance_20_video_defaults(&mut schema, model_id);
    refresh_seedance_25_video_defaults(&mut schema, model_id);
    refresh_veo_video_defaults(&mut schema, model_id);
    refresh_vidu_video_defaults(&mut schema, model_id);
    refresh_minimax_h3_video_defaults(&mut schema, model_id);
    refresh_sp25_per_use_video_defaults(&mut schema, model_id);
    refresh_rd_video_defaults(&mut schema, model_id);
    refresh_moyu_kling_v4_defaults(&mut schema, model_id);
    refresh_seedream_image_parameter_defaults(&mut schema, model_id);
    refresh_async_image_task_defaults(&mut schema, model_id);
    // 端点属于供应商连接：上面按模型名推导出的契约（以及供应商下发的自定义契约）
    // 统一改写到本连接的方言上。方舟连接因此保留原生路径，网关连接一定拿到
    // `/v1/...` 端点。
    apply_request_dialect(&mut schema, model_id, dialect);
    schema
}

pub fn default_model_schema(model_id: &str, operations: &[GenerationOperation]) -> Value {
    let mut schema = Map::new();
    for operation in operations {
        schema.insert(
            operation.as_str().to_string(),
            default_operation_schema(model_id, *operation),
        );
    }
    Value::Object(schema)
}

pub fn normalize_parameters(operation_schema: &Value, supplied: &Value) -> BackendResult<Value> {
    let supplied = supplied.as_object().ok_or_else(|| {
        BackendError::validation(
            "generation parameters must be a JSON object",
            json!({ "parameters": supplied }),
        )
    })?;
    let definitions = operation_schema
        .get("parameters")
        .and_then(Value::as_object)
        .cloned()
        .unwrap_or_default();

    // 本地 Schema 用于显示参数和补充缺省值，不是服务端能力白名单。
    // 已保存的档案可能滞后于渠道，显式字段和值完整保留，由真实服务端判定。
    let mut normalized = supplied.clone();
    for (key, definition) in &definitions {
        let definition = definition.as_object().ok_or_else(|| {
            BackendError::validation(
                "model parameter definition must be an object",
                json!({ "parameter": key, "definition": definition }),
            )
        })?;
        if !normalized.contains_key(key)
            && let Some(value) = definition.get("default")
        {
            normalized.insert(key.clone(), value.clone());
        }
    }
    if definitions.get("size").and_then(|value| value.get("format")).and_then(Value::as_str)
        == Some("seedream_pro_size")
    {
        normalize_seedream_pro_parameters(&mut normalized)?;
        if operation_schema.pointer("/request/path").and_then(Value::as_str) == Some(ARK_IMAGE_PATH) {
            normalized.remove("quality");
        }
    }
    Ok(Value::Object(normalized))
}

pub fn validate_schema_for_operations(
    schema: &Value,
    operations: &[GenerationOperation],
) -> BackendResult<()> {
    for operation in operations {
        let definition = schema
            .get(operation.as_str())
            .and_then(Value::as_object)
            .ok_or_else(|| {
                BackendError::validation(
                    "enabled model operation requires an operation schema object",
                    json!({ "operation": operation, "schema": schema }),
                )
            })?;
        let parameters = definition
            .get("parameters")
            .and_then(Value::as_object)
            .ok_or_else(|| {
                BackendError::validation(
                    "model operation parameters must be a JSON object",
                    json!({ "operation": operation, "definition": definition }),
                )
            })?;
        let expected_result_type = match operation {
            GenerationOperation::TextToImage | GenerationOperation::ImageToImage => "image",
            GenerationOperation::VideoGeneration => "video",
            GenerationOperation::TextGeneration => "text",
            GenerationOperation::SpeechGeneration => "audio",
        };
        if definition.get("resultType").and_then(Value::as_str) != Some(expected_result_type) {
            return Err(BackendError::validation(
                "model operation result type does not match its generation category",
                json!({
                    "operation": operation,
                    "expectedResultType": expected_result_type,
                    "actualResultType": definition.get("resultType")
                }),
            ));
        }
        for (key, parameter) in parameters {
            let parameter = parameter.as_object().ok_or_else(|| {
                BackendError::validation(
                    "model parameter definition must be a JSON object",
                    json!({ "operation": operation, "parameter": key }),
                )
            })?;
            match parameter.get("type").and_then(Value::as_str) {
                Some("string" | "integer" | "number" | "boolean") => {}
                other => {
                    return Err(BackendError::validation(
                        "model parameter definition has an unsupported type",
                        json!({ "operation": operation, "parameter": key, "type": other }),
                    ));
                }
            }
            if let Some(default) = parameter.get("default") {
                validate_parameter_value(key, parameter, default)?;
            }
        }
    }
    Ok(())
}

fn advertised_schema(item: &Value) -> Option<&Value> {
    [
        "/operations",
        "/operation_schema",
        "/operationSchema",
        "/capabilities",
        "/capabilities/operations",
        "/metadata/capabilities",
        "/metadata/operations",
    ]
    .iter()
    .filter_map(|pointer| item.pointer(pointer))
    .find(|value| {
        value.as_object().is_some_and(|object| {
            OPERATION_KEYS
                .iter()
                .any(|(key, _)| object.get(*key).is_some_and(Value::is_object))
        })
    })
}

fn advertised_operation_names(item: &Value) -> Vec<GenerationOperation> {
    [
        "/operations",
        "/supported_operations",
        "/supportedOperations",
        "/capabilities/operations",
        "/capabilities/supported_operations",
        "/capabilities/supportedOperations",
        "/capabilities",
        "/inference_metadata/response_modality",
    ]
    .iter()
    .filter_map(|pointer| item.pointer(pointer).and_then(Value::as_array))
    .flatten()
    .filter_map(Value::as_str)
    .filter_map(parse_operation_alias)
    .fold(Vec::new(), |mut operations, operation| {
        if !operations.contains(&operation) {
            operations.push(operation);
        }
        operations
    })
}

fn parse_operation_alias(value: &str) -> Option<GenerationOperation> {
    match value.trim().to_ascii_lowercase().as_str() {
        "text_to_image" | "text-to-image" | "image_generation" | "image-generation" | "ig"
        | "image" => Some(GenerationOperation::TextToImage),
        "image_to_image" | "image-to-image" | "image_edit" | "image-edit" => {
            Some(GenerationOperation::ImageToImage)
        }
        "video_generation" | "video-generation" | "text_to_video" | "text-to-video" | "vg"
        | "video" => Some(GenerationOperation::VideoGeneration),
        "text_generation" | "text-generation" | "chat" | "chat_completion" | "chat-completion"
        | "llm" | "text" | "tg" => Some(GenerationOperation::TextGeneration),
        "speech_generation" | "speech-generation" | "text_to_speech" | "text-to-speech" | "tts" => {
            Some(GenerationOperation::SpeechGeneration)
        }
        _ => None,
    }
}

fn complete_advertised_schema(schema: &Value, model_id: &str) -> Value {
    let Some(advertised) = schema.as_object() else {
        return Value::Object(Map::new());
    };
    let mut complete = Map::new();
    for (key, operation) in OPERATION_KEYS {
        let Some(definition) = advertised.get(key).and_then(Value::as_object) else {
            continue;
        };
        let mut merged = default_operation_schema(model_id, operation)
            .as_object()
            .cloned()
            .unwrap_or_default();
        for (field, value) in definition {
            merged.insert(field.clone(), value.clone());
        }
        if !definition.contains_key("parameters") {
            let parameters = definition
                .get("parameter_schema")
                .or_else(|| definition.get("parameterSchema"))
                .filter(|value| value.is_object())
                .cloned()
                .unwrap_or_else(|| Value::Object(Map::new()));
            merged.insert("parameters".into(), parameters);
        }
        complete.insert(key.to_string(), Value::Object(merged));
    }
    let mut complete = Value::Object(complete);
    refresh_wan_30_video_defaults(&mut complete, model_id);
    refresh_dreamina_seedance_video_defaults(&mut complete, model_id);
    refresh_seedance_20_video_defaults(&mut complete, model_id);
    refresh_seedance_25_video_defaults(&mut complete, model_id);
    refresh_veo_video_defaults(&mut complete, model_id);
    refresh_vidu_video_defaults(&mut complete, model_id);
    refresh_minimax_h3_video_defaults(&mut complete, model_id);
    refresh_sp25_per_use_video_defaults(&mut complete, model_id);
    refresh_pixverse_video_defaults(&mut complete, model_id);
    refresh_moyu_kling_v4_defaults(&mut complete, model_id);
    refresh_gpt_image_25_defaults(&mut complete, model_id);
    complete
}

/// 普通 Seedream 文生图基础参数（Pro 使用独立参数表）：`size` 走 2K 契约（`2K`/`2048x2048`/`2848x1600`，
/// 低于 3686400 像素会被上游拒绝）、`quality` 仅 `standard`/`hd`、`watermark`
/// 控制水印（应用侧默认无水印；文档 API 默认值为 true）、`response_format`
/// 控制返回链接或 Base64。
/// 版本附加参数由 `seedream_append_version_parameters` 按能力追加。
///
/// `response_format` 默认 `b64_json`：返回链接时客户端必须再直连供应商的存储域名
/// 下载一次，而该域名常与可连通的 API 域名不同（上游存储/CDN、境外或被代理软件
/// fake-ip 劫持），会把「生成成功」变成「保存失败」。内联 Base64 只需生成这一条
/// 通道即可拿到结果，是唯一不依赖第二次连接的返回方式。
fn seedream_text_to_image_parameters() -> Value {
    json!({
        "size": {
            "type": "string",
            "label": "尺寸",
            "default": "2K",
            "enum": ["2K", "2048x2048", "2848x1600"],
            "order": 0
        },
        "quality": {
            "type": "string",
            "label": "质量",
            "default": "standard",
            "enum": ["standard", "hd"],
            "order": 1
        },
        "watermark": {
            "type": "boolean",
            "label": "添加水印",
            "default": false,
            "order": 2
        },
        "response_format": {
            "type": "string",
            "label": "返回格式",
            "default": "b64_json",
            "enum": ["url", "b64_json"],
            "order": 9
        }
    })
}

fn seedream_pro_image_parameters(image_to_image: bool) -> Value {
    let mut parameters = seedream_text_to_image_parameters();
    let fields = parameters.as_object_mut().expect("Seedream parameter object");
    seedream_append_version_parameters(fields, Some("5.0-pro"), image_to_image);
    fields.remove("watermark");
    fields.insert("size".into(), json!({
        "type": "string", "label": "尺寸", "default": "2K", "format": "seedream_pro_size",
        "description": "支持 1K、1.5K、2K 或宽×高像素；总像素 921,600～4,624,220，宽高比 1:16～16:1。", "order": 0
    }));
    fields.insert("quality".into(), json!({
        "type": "string", "label": "网关质量", "optional": true, "enum": ["standard", "hd"],
        "description": "魔芋网关扩展；留空沿用供应商默认质量。", "order": 10
    }));
    fields.insert("optimize_prompt_mode".into(), json!({
        "type": "string", "label": "提示词优化", "default": "standard", "enum": ["standard", "fast"],
        "description": "标准模式质量更高；快速模式耗时更短，效果略低。",
        "requestField": "optimize_prompt_options", "transform": "optimize_prompt_mode_object", "order": 5
    }));
    fields.insert("output_format".into(), json!({
        "type": "string", "label": "输出格式", "default": "jpeg", "enum": ["jpeg", "png"],
        "description": "Pro 支持 JPEG、PNG；透明背景必须使用 PNG。", "order": 6
    }));
    if image_to_image {
        fields["layer_decomposition"]["description"] = json!("仅支持一张参考图；输出一张底图及最多 16 个透明 PNG 图层，画幅沿用原图。");
        fields["background"]["description"] = json!("透明背景仅支持一张带透明通道的 PNG 参考图，且输出格式必须为 PNG。");
    }
    parameters
}

fn seedream_55_image_parameters(image_to_image: bool) -> Value {
    let mut fields = json!({
        "size": {"type":"string","label":"尺寸","default":"2K","description":"1K、1.5K、2K 或宽×高像素","order":0},
        "output_format": {"type":"string","label":"输出格式","default":"png","enum":["png","jpeg"],"order":1},
        "background": {"type":"string","label":"背景","default":"auto","enum":["auto","transparent","opaque"],"order":2},
        "response_format": {"type":"string","label":"返回格式","default":"url","enum":["url","b64_json"],"order":8},
        "watermark": {"type":"boolean","label":"添加水印","default":false,"order":9}
    });
    if image_to_image {
        fields["layer_decomposition"] = json!({"type":"boolean","label":"图层拆分","default":false,"order":3});
        fields["layer_max_images"] = json!({"type":"integer","label":"图层产物上限","optional":true,"minimum":2,"maximum":100,"order":4});
        fields["layer_text_recognition"] = json!({"type":"boolean","label":"识别图层文字","default":false,"order":5});
    }
    fields
}

fn normalize_seedream_pro_parameters(parameters: &mut Map<String, Value>) -> BackendResult<()> {
    // The product always generates without a watermark, including old saved choices.
    parameters.insert("watermark".into(), json!(false));
    let size = parameters.get("size").and_then(Value::as_str).unwrap_or("2K");
    let layers = parameters.get("layer_decomposition").and_then(Value::as_bool) == Some(true);
    let tier = matches!(size, "1K" | "1.5K" | "2K");
    let issue = if layers && !tier && size != "auto" {
        Some("图层拆分请选择自动、1K、1.5K 或 2K，输出画幅沿用原图。")
    } else if !layers && !tier {
        let dimensions = size.split_once('x').and_then(|(w, h)| Some((w.parse::<u64>().ok()?, h.parse::<u64>().ok()?)));
        match dimensions {
            Some((w, h)) if w.checked_mul(h).is_some_and(|pixels| (921_600..=4_624_220).contains(&pixels))
                && h > 0 && (1.0 / 16.0..=16.0).contains(&(w as f64 / h as f64)) => None,
            _ => Some("图片总像素须在 921,600～4,624,220 之间，宽高比须在 1:16～16:1 之间。"),
        }
    } else { None };
    if let Some(issue) = issue {
        return Err(BackendError::validation(issue, json!({ "size": size })));
    }
    if parameters.get("output_format").and_then(Value::as_str) == Some("jpg") {
        parameters.insert("output_format".into(), json!("jpeg"));
    }
    if !matches!(parameters.get("output_format").and_then(Value::as_str), Some("jpeg" | "png")) {
        return Err(BackendError::validation("Seedream 5.0 Pro 仅支持 JPEG 或 PNG 输出。", json!({ "parameter": "output_format" })));
    }
    if parameters.get("background").and_then(Value::as_str) == Some("transparent")
        && parameters.get("output_format").and_then(Value::as_str) != Some("png")
    {
        return Err(BackendError::validation("透明背景请使用 PNG 输出。", json!({ "parameter": "output_format" })));
    }
    if parameters.get("quality").and_then(Value::as_str) == Some("") { parameters.remove("quality"); }
    Ok(())
}

pub(crate) fn validate_seedream_pro_references(model_id: Option<&str>, parameters: &Value, image_count: usize) -> BackendResult<()> {
    if model_id.and_then(seedream_image_version) != Some("5.0-pro") { return Ok(()); }
    let layers = parameters.get("layer_decomposition").and_then(Value::as_bool) == Some(true);
    let transparent = parameters.get("background").and_then(Value::as_str) == Some("transparent");
    if (layers || transparent) && image_count != 1 {
        return Err(BackendError::validation(
            if layers { "图层拆分需要且仅支持一张参考图。" } else { "透明背景需要且仅支持一张带透明通道的 PNG 参考图。" },
            json!({ "imageCount": image_count }),
        ));
    }
    Ok(())
}

/// 按 Seedream 能力版本向参数表追加高级参数（moyu 文档参数表）：
/// - 组图模式 `sequential_image_generation`（auto/disabled）与组图数量
///   `max_images`（1~15，仅 auto 时发送）：Seedream 5.0 / 5.0 lite / 4.5 / 4.0
/// - 提示词优化 `optimize_prompt_mode`（fast/standard）：Seedream 5.0 pro / lite
/// - 输出格式 `output_format`（jpg/png/webp，文档默认 jpg）：Seedream 5.0 /
///   5.0 pro / 5.0 lite
/// - 联网搜索 `web_search`（tools 转换，仅文生图、无媒体输入）：Seedream 5.0 lite
/// - 背景通道 `background`（opaque/transparent）与图层拆分
///   `layer_decomposition`（仅图生图）：Seedream 5.0 pro
fn seedream_append_version_parameters(
    parameters: &mut Map<String, Value>,
    version: Option<&str>,
    image_to_image: bool,
) {
    if matches!(version, Some("5.0" | "5.0-lite" | "4.5" | "4.0")) {
        parameters.insert(
            "sequential_image_generation".into(),
            json!({
                "type": "string",
                "label": "组图模式",
                "default": "disabled",
                "enum": ["disabled", "auto"],
                "order": 3
            }),
        );
        parameters.insert(
            "max_images".into(),
            json!({
                "type": "integer",
                "label": "组图数量",
                "optional": true,
                "default": 4,
                "minimum": 1,
                "maximum": 15,
                "requestField": "sequential_image_generation_options",
                "transform": "max_images_object",
                "order": 4
            }),
        );
    }
    if matches!(version, Some("5.0-pro" | "5.0-lite")) {
        parameters.insert(
            "optimize_prompt_mode".into(),
            json!({
                "type": "string",
                "label": "提示词优化",
                "default": "fast",
                "enum": ["fast", "standard"],
                "requestField": "optimize_prompt_options",
                "transform": "optimize_prompt_mode_object",
                "order": 5
            }),
        );
    }
    if matches!(version, Some("5.0" | "5.0-pro" | "5.0-lite")) {
        parameters.insert(
            "output_format".into(),
            json!({
                "type": "string",
                "label": "输出格式",
                "default": "jpg",
                "enum": ["jpg", "png", "webp"],
                "order": 6
            }),
        );
    }
    if matches!(version, Some("5.0-lite")) && !image_to_image {
        parameters.insert(
            "web_search".into(),
            json!({
                "type": "boolean",
                "label": "联网搜索",
                "default": false,
                "requiresNoMedia": true,
                "requestField": "tools",
                "transform": "web_search_tool",
                "order": 7
            }),
        );
    }
    if matches!(version, Some("5.0-pro")) && image_to_image {
        parameters.insert(
            "background".into(),
            json!({
                "type": "string",
                "label": "背景通道",
                "default": "opaque",
                "enum": ["opaque", "transparent"],
                "order": 7
            }),
        );
        parameters.insert(
            "layer_decomposition".into(),
            json!({
                "type": "boolean",
                "label": "图层拆分",
                "default": false,
                "order": 8
            }),
        );
    }
}

pub(crate) const GPT_IMAGE_25_PROFILE: &str = "openai_gpt25_images_v1";

fn is_gpt_image_25_model(model_id: &str) -> bool {
    let identity = model_id.to_ascii_lowercase();
    ["gpt-image-2.5-sunburst", "gpt-image-2.5-flare"].iter().any(|name| {
        identity == *name || identity.strip_prefix(&format!("{name}-")).is_some_and(|date| {
            date.len() == 10 && date.bytes().enumerate().all(|(i, b)| if i == 4 || i == 7 { b == b'-' } else { b.is_ascii_digit() })
        })
    })
}

fn gpt_image_25_operation_schema(operation: GenerationOperation) -> Value {
    let editing = operation == GenerationOperation::ImageToImage;
    json!({
        "resultType": "image", "requestProfileId": GPT_IMAGE_25_PROFILE, "profileVersion": 1,
        "request": {
            "path": if editing { "/v1/images/edits" } else { "/v1/images/generations" },
            "encoding": if editing { "multipart" } else { "json" },
            "parameterContainer": if editing { "multipart" } else { "root" },
            "imageField": "image[]"
        },
        "parameters": {
            "size": {"type": "string", "label": "尺寸", "default": "auto", "order": 1},
            "quality": {"type": "string", "label": "质量", "default": "auto", "enum": ["auto", "low", "medium", "high", "xhigh", "max"], "order": 2},
            "background": {"type": "string", "label": "背景", "default": "auto", "enum": ["auto", "opaque", "transparent"], "order": 3},
            "output_format": {"type": "string", "label": "输出格式", "default": "png", "enum": ["png", "jpeg"], "order": 4},
            "output_compression": {"type": "integer", "label": "JPEG 质量", "description": "仅对 JPEG 生效；数值越高，保留细节越多，文件通常越大。", "default": 100, "minimum": 0, "maximum": 100, "step": 1, "order": 5},
            "moderation": {"type": "string", "label": "内容审核", "default": "auto", "enum": ["auto", "low"], "optional": true, "order": 6},
            "n": {"type": "integer", "label": "生成数量", "default": 1, "minimum": 1, "maximum": 10, "order": 7}
        }
    })
}

/// Other gateway aliases retain their task contract. The two official 2.5
/// models use native Images JSON / multipart (Konjac verified 2026-11-05).
fn is_async_image_task_model(model_id: &str) -> bool {
    let identity = model_id.to_ascii_lowercase();
    !is_gpt_image_25_model(model_id) && (identity.contains("gpt-image-2.5") || identity.contains("gpt-image-2-5"))
}

fn async_image_task_parameters() -> Value {
    json!({
        "aspect_ratio": {
            "type": "string",
            "label": "画幅",
            "default": "1:1",
            "enum": ["1:1", "16:9", "9:16", "4:3", "3:4", "3:2", "2:3", "21:9"],
            "order": 1
        },
        "resolution": {
            "type": "string",
            "label": "分辨率",
            "default": "2k",
            "enum": ["1k", "2k", "4k"],
            "order": 2
        }
    })
}

pub(crate) const FZY_IMAGE_PROFILE: &str = "fzy_image_tasks_v1";
pub(crate) const FZY_IMAGE_OBSERVE_TEMPLATE: &str = "/v1/images/tasks/{task_id}";

/// https://fzy-ai.pages.dev/api-docs/video-generations
/// 顶层参数与公网素材 URL 合同覆盖该连接中的全部视频型号。
fn apply_fzy_video_dialect(schema: &mut Value) -> bool {
    let Some(slot) = schema.get_mut("video_generation") else {
        return false;
    };
    let replacement = json!({
        "resultType": "video",
        "requestProfileId": GatewayProfile::FzyVideo.profile_id(),
        "profileVersion": 1,
        "request": {
            "path": GATEWAY_VIDEO_PATH,
            "encoding": "json",
            "parameterContainer": "root",
            "observePath": "/v1/video/generations/{task_id}",
            "mediaEncoding": "fzy_video_urls",
            "mediaField": "images",
            "videoField": "reference_videos",
            "audioField": "reference_audios"
        },
        "parameters": {
            "duration": {
                "type": "integer", "label": "时长", "default": 5, "order": 0
            },
            "ratio": {
                "type": "string", "label": "画幅", "default": "16:9",
                "enum": ["16:9", "9:16", "1:1", "4:3", "3:4", "21:9"], "order": 1
            },
            "resolution": {
                "type": "string", "label": "分辨率（由模型档位决定）", "optional": true, "order": 2
            },
            "generate_audio": {
                "type": "boolean", "label": "生成音频", "optional": true, "order": 3
            }
        }
    });
    if *slot == replacement {
        return false;
    }
    *slot = replacement;
    true
}

/// https://fzy-ai.pages.dev/api-docs/images-generations
/// 同一连接的所有图片模型均使用 JSON + images 数组，不沿用同名模型的原生协议。
fn apply_fzy_image_dialect(schema: &mut Value) -> bool {
    let mut changed = false;
    for operation in [
        GenerationOperation::TextToImage,
        GenerationOperation::ImageToImage,
    ] {
        let Some(slot) = schema.get_mut(operation.as_str()) else {
            continue;
        };
        let mut parameters = async_image_task_parameters();
        let fields = parameters.as_object_mut().expect("image parameters");
        fields.insert(
            "quality".into(),
            json!({
                "type": "string", "label": "质量", "default": "auto",
                "enum": ["auto", "low", "medium", "high"], "order": 3
            }),
        );
        fields.insert("background".into(), json!({
            "type": "string", "label": "背景（透明填 transparent）", "optional": true, "order": 4
        }));
        fields.insert(
            "mask".into(),
            json!({
                "type": "string", "label": "蒙版链接（HTTPS）", "optional": true, "order": 5
            }),
        );
        // 不声明批量 n：接口每次只接收一张，多张沿用应用的独立任务拆分。
        // 显式参数仍由 normalize_parameters 保留并交给服务端验证。
        let replacement = json!({
            "resultType": "image",
            "requestProfileId": FZY_IMAGE_PROFILE,
            "profileVersion": 1,
            "request": {
                "path": GATEWAY_IMAGE_PATH,
                "encoding": "json",
                "parameterContainer": "root",
                "observePath": FZY_IMAGE_OBSERVE_TEMPLATE,
                "mediaEncoding": "fzy_image_inputs",
                "mediaField": "images"
            },
            "parameters": parameters
        });
        if *slot != replacement {
            *slot = replacement;
            changed = true;
        }
    }
    changed
}

/// Grsai 图片生成 API（gpt-image-2 系列）契约（文档
/// https://qmy27nhsd9.apifox.cn/452409160e0.md 与
/// https://qmy27nhsd9.apifox.cn/452409577e0.md）：
/// `POST /v1/api/generate` 提交（`replyType: async` 换任务号），
/// `GET /v1/api/result?id={task_id}` 轮询。同一批模型名在聚合网关上走
/// `/v1/images/generations`，契约必须按连接方言区分，不能按模型名全局推断。
pub const GRSAI_IMAGE_PROFILE: &str = "grsai_image_v1";
const GRSAI_GENERATE_PATH: &str = "/v1/api/generate";
/// 轮询模板带查询串：观察路径校验允许恰好一个 `?`，`endpoint` 会把它落成 URL 查询。
const GRSAI_RESULT_OBSERVE_PATH: &str = "/v1/api/result?id={task_id}";

/// Grsai 的 vip 系（`-vip` / `-flare` / `-sunburst`）：`aspectRatio` 只接受像素值，
/// 传比例字符串会被上游拒绝；`gpt-image-2` / `gpt-image-2.5` 则直接接受比例。
pub fn is_grsai_pixel_image_model(model_id: &str) -> bool {
    let identity = model_id.to_ascii_lowercase();
    if !identity.contains("gpt-image") {
        return false;
    }
    identity.contains("-vip") || identity.contains("-flare") || identity.contains("-sunburst")
}

/// vip 系「比例 × 分辨率档位 → 文档像素值」参考表。1:3 与 3:1 没有第三档
/// （4K 档会超出文档声明的 3840px 最大边长约束）；`auto` 不查表、直接透传。
pub fn grsai_pixel_dimensions(aspect_ratio: &str, resolution: &str) -> Option<&'static str> {
    let (one_k, two_k, four_k) = match aspect_ratio {
        "1:1" => ("1024x1024", "2048x2048", "2880x2880"),
        "16:9" => ("1280x720", "2048x1152", "3840x2160"),
        "9:16" => ("720x1280", "1152x2048", "2160x3840"),
        "4:3" => ("1152x864", "2304x1728", "3264x2448"),
        "3:4" => ("864x1152", "1728x2304", "2448x3264"),
        "3:2" => ("1536x1024", "2048x1360", "3504x2336"),
        "2:3" => ("1024x1536", "1360x2048", "2336x3504"),
        "5:4" => ("1120x896", "2240x1792", "3200x2560"),
        "4:5" => ("896x1120", "1792x2240", "2560x3200"),
        "21:9" => ("1456x624", "2912x1248", "3840x1648"),
        "9:21" => ("624x1456", "1248x2912", "1648x3840"),
        "1:3" => ("688x2048", "1280x3840", ""),
        "3:1" => ("2048x688", "3840x1280", ""),
        "2:1" => ("1536x768", "3072x1536", "3840x1920"),
        "1:2" => ("768x1536", "1536x3072", "1920x3840"),
        _ => return None,
    };
    let pixel = match resolution {
        "1k" => one_k,
        "2k" => two_k,
        "4k" => four_k,
        _ => return None,
    };
    (!pixel.is_empty()).then_some(pixel)
}

/// Grsai 契约参数：非 vip 系只声明画幅（`aspectRatio` 收比例字符串；文档的
/// gpt-image-2 比例参考没有 1:3 与 3:1）。vip 系声明画幅 + 分辨率 + 质量 +
/// 透明背景：质量在 vip 上只接受 medium（唯一取值不再声明）、flare 上
/// low/medium/high、sunburst 上另有 xhigh/max；`background` 仅这三款支持
/// `transparent`，客户端按布尔勾选、只在勾选时发送。
fn grsai_image_parameters(model_id: &str) -> Value {
    if !is_grsai_pixel_image_model(model_id) {
        return json!({
            "aspect_ratio": {
                "type": "string",
                "label": "画幅",
                "default": "1:1",
                "enum": [
                    "auto", "1:1", "16:9", "9:16", "4:3", "3:4",
                    "3:2", "2:3", "5:4", "4:5", "21:9", "9:21", "1:2", "2:1"
                ],
                "requestField": "aspectRatio",
                "order": 1
            }
        });
    }
    let identity = model_id.to_ascii_lowercase();
    let mut parameters = Map::new();
    parameters.insert(
        "aspect_ratio".into(),
        json!({
            "type": "string",
            "label": "画幅",
            "default": "1:1",
            "enum": [
                "auto", "1:1", "16:9", "9:16", "4:3", "3:4", "3:2", "2:3",
                "5:4", "4:5", "21:9", "9:21", "1:3", "3:1", "2:1", "1:2"
            ],
            "requestField": "aspectRatio",
            "order": 1
        }),
    );
    parameters.insert(
        "resolution".into(),
        json!({
            "type": "string",
            "label": "分辨率",
            "default": "2k",
            "enum": ["1k", "2k", "4k"],
            "order": 2
        }),
    );
    if identity.contains("-flare") {
        parameters.insert(
            "quality".into(),
            json!({
                "type": "string",
                "label": "质量",
                "default": "medium",
                "enum": ["low", "medium", "high"],
                "order": 3
            }),
        );
    } else if identity.contains("-sunburst") {
        parameters.insert(
            "quality".into(),
            json!({
                "type": "string",
                "label": "质量",
                "default": "medium",
                "enum": ["low", "medium", "high", "xhigh", "max"],
                "order": 3
            }),
        );
    }
    parameters.insert(
        "background".into(),
        json!({
            "type": "boolean",
            "label": "透明背景",
            "default": false,
            "order": 4
        }),
    );
    Value::Object(parameters)
}

fn grsai_image_operation_schema(model_id: &str, operation: GenerationOperation) -> Value {
    let mut request = Map::new();
    request.insert("path".into(), json!(GRSAI_GENERATE_PATH));
    request.insert("encoding".into(), json!("json"));
    request.insert("parameterContainer".into(), json!("root"));
    request.insert("observePath".into(), json!(GRSAI_RESULT_OBSERVE_PATH));
    if operation == GenerationOperation::ImageToImage {
        // 参考图走顶层 `images` 数组：公网 URL 原样透传，本地图片编码为
        // data URI（文档声明 base64 与 URL 均可）。
        request.insert("mediaEncoding".into(), json!("grsai_image_inputs"));
        request.insert("mediaField".into(), json!("images"));
    }
    json!({
        "resultType": "image",
        "requestProfileId": GRSAI_IMAGE_PROFILE,
        "profileVersion": 1,
        "request": request,
        "parameters": grsai_image_parameters(model_id)
    })
}

/// Grsai 连接上的 gpt-image 系模型整条改写成 Grsai 契约（端点、轮询、参数）。
/// 生成结果与当前条目一致时不写入，保证重复应用是幂等的。
fn apply_grsai_image_dialect(schema: &mut Value, identity: &str) -> bool {
    if !identity.contains("gpt-image") {
        return false;
    }
    let mut changed = false;
    for operation in [
        GenerationOperation::TextToImage,
        GenerationOperation::ImageToImage,
    ] {
        let Some(slot) = schema.get_mut(operation.as_str()) else {
            continue;
        };
        let replacement = grsai_image_operation_schema(identity, operation);
        if *slot != replacement {
            *slot = replacement;
            changed = true;
        }
    }
    changed
}

/// Atlas Cloud 图片生成 API 契约：
///
/// - 提交 `POST /api/v1/model/generateImage`，请求体是平台通用形态
///   （`model` / `prompt` / `image_urls` / `num_images` / `aspect_ratio` /
///   `resolution` / `quality` / `enable_base64_output`）；
/// - 轮询 `GET /api/v1/model/prediction/{task_id}`；
/// - 平台所有回答套一层 `data` 信封：`data.id` 是 prediction id、`data.status`
///   是任务状态、`data.outputs` 是结果链接数组。
///
/// 契约文档见 `docs/integrations/atlascloud-image-api.md`。
pub const ATLASCLOUD_IMAGE_PROFILE: &str = "atlascloud_image_v1";
pub const ATLASCLOUD_SEEDREAM55_TEXT: &str = "bytedance/seedream-v5.5/text-to-image";
pub const ATLASCLOUD_SEEDREAM55_EDIT: &str = "bytedance/seedream-v5.5/edit";

pub fn atlascloud_seedream55_operation(model: &str) -> Option<GenerationOperation> {
    match model {
        ATLASCLOUD_SEEDREAM55_TEXT => Some(GenerationOperation::TextToImage),
        ATLASCLOUD_SEEDREAM55_EDIT => Some(GenerationOperation::ImageToImage),
        _ => None,
    }
}

fn atlascloud_seedream55_schema() -> Value {
    let sizes: std::collections::BTreeMap<String, std::collections::BTreeMap<String, String>> =
        serde_json::from_str(include_str!("../../../shared/atlas-seedream55-sizes.json"))
            .expect("bundled Atlas Seedream 5.5 sizes");
    let presets: Vec<_> = sizes.values().flat_map(|tier| tier.values()).collect();
    json!({
        "profileVersion": 1, "requestProfileId": ATLASCLOUD_IMAGE_PROFILE, "resultType": "image",
        "request": { "encoding": "json", "path": ATLASCLOUD_GENERATE_PATH,
            "observePath": ATLASCLOUD_PREDICTION_OBSERVE_PATH,
            "mediaEncoding": "atlascloud_seedream55", "mediaField": "reference_images",
            "parameterContainer": "root" },
        "parameters": {
            "size": { "type": "string", "label": "尺寸", "default": "2048*2048", "enum": presets, "order": 1 },
            "background": { "type": "string", "label": "背景", "default": "auto", "enum": ["auto", "opaque", "transparent"], "order": 2 },
            "output_format": { "type": "string", "label": "输出格式", "default": "png", "enum": ["png", "jpeg"], "order": 3 }
        }
    })
}
pub const ATLASCLOUD_UPSCALER_MODEL: &str = "atlascloud/image-upscaler";
pub const ATLASCLOUD_REGION_EDIT_BINDING: &str = "atlascloud/masked-image-edit";
pub const ATLASCLOUD_REGION_EDIT_MODEL: &str = "black-forest-labs/flux-dev";

pub fn atlascloud_region_edit_schema() -> Value {
    json!({
        "profileVersion": 1, "requestProfileId": ATLASCLOUD_IMAGE_PROFILE, "resultType": "image",
        "request": { "encoding": "json", "path": ATLASCLOUD_GENERATE_PATH, "observePath": ATLASCLOUD_PREDICTION_OBSERVE_PATH,
            "mediaEncoding": "atlascloud_masked_image", "mediaField": "image", "parameterContainer": "root" },
        "parameters": {
            "num_images": { "type": "integer", "label": "生成数量", "min": 1, "max": 4, "default": 1, "order": 1 }
        }
    })
}

pub fn atlascloud_upscaler_schema() -> Value {
    json!({
        "profileVersion": 1, "requestProfileId": ATLASCLOUD_IMAGE_PROFILE, "resultType": "image",
        "request": { "encoding": "json", "path": "/api/v1/model/generateImage", "observePath": "/api/v1/model/prediction/{task_id}",
            "mediaEncoding": "atlascloud_upscale_image", "mediaField": "image", "parameterContainer": "root" },
        "parameters": {
            "outscale": { "type": "number", "label": "放大倍数", "enum": [2,4], "default": 2, "order": 1 },
            "output_format": { "type": "string", "label": "输出格式", "enum": ["png","jpeg","webp"], "default": "png", "order": 2 }
        }
    })
}
const ATLASCLOUD_GENERATE_PATH: &str = "/api/v1/model/generateImage";
const ATLASCLOUD_PREDICTION_OBSERVE_PATH: &str = "/api/v1/model/prediction/{task_id}";
/// 平台目录里 Grok Imagine Image 2.0 家族的模型 id 前缀：文生图与参考图编辑
/// 两个成员共享前缀，后半段分别是 `…/text-to-image` 与 `…-developer/edit`。
pub const ATLASCLOUD_GROK_IMAGE_PREFIX: &str = "xai/grok-imagine-image-2.0";
/// 参考图编辑成员：必须带 1–3 张参考图，不能文生图。
pub const ATLASCLOUD_GROK_IMAGE_EDIT_MODEL: &str = "xai/grok-imagine-image-2.0-developer/edit";
/// 文生图成员：只吃提示词，不接受参考图。
pub const ATLASCLOUD_GROK_IMAGE_TEXT_MODEL: &str = "xai/grok-imagine-image-2.0/text-to-image";
/// 文档给出的画幅枚举（编辑成员 14 个取值，含 `auto`）。
const ATLASCLOUD_ASPECT_RATIOS: [&str; 14] = [
    "auto", "1:1", "3:4", "4:3", "9:16", "16:9", "2:3", "3:2", "9:19.5", "19.5:9", "9:20", "20:9",
    "1:2", "2:1",
];

/// 平台目录里 Midjourney V8.2 家族的模型 id 前缀。平台目前只开放图生图成员
/// （`midjourney/v8.2/image-to-image`），前缀命中但未登记的成员同样按「派发前
/// 明确拒绝」处理，不套用别的成员的请求体。
pub const ATLASCLOUD_MIDJOURNEY_IMAGE_PREFIX: &str = "midjourney/v8.2/";
/// Midjourney V8.2 图生图成员：必须带 1 张参考图，没有文生图形态。
pub const ATLASCLOUD_MIDJOURNEY_IMAGE_MODEL: &str = "midjourney/v8.2/image-to-image";
/// Midjourney V8.2 文档给出的画幅枚举（9 个取值，**不含** `auto`）。
const ATLASCLOUD_MIDJOURNEY_ASPECT_RATIOS: [&str; 9] = [
    "1:1", "9:16", "16:9", "4:3", "3:4", "2:3", "3:2", "9:21", "21:9",
];

/// 平台目录里 FLUX 3 家族的模型 id 前缀。平台目前只开放编辑成员
/// （`black-forest-labs/flux-3/edit`）：局部改图 + 多参考图合成，没有文生图形态。
pub const ATLASCLOUD_FLUX3_IMAGE_PREFIX: &str = "black-forest-labs/flux-3/";
/// FLUX 3 编辑成员：必须带 1–10 张参考图（顶层 `reference_images` 数组）。
pub const ATLASCLOUD_FLUX3_IMAGE_MODEL: &str = "black-forest-labs/flux-3/edit";
/// FLUX 3 文档给出的画幅枚举（15 个取值，含 `auto`）。
const ATLASCLOUD_FLUX3_ASPECT_RATIOS: [&str; 15] = [
    "auto", "21:9", "2:1", "16:9", "3:2", "7:5", "4:3", "5:4", "1:1", "4:5", "3:4", "5:7", "2:3", "9:16", "1:2",
];
/// FLUX 3 的分辨率档位（文档 4 档；`768sq` 是方图专用档，与其它家族不同）。
const ATLASCLOUD_FLUX3_RESOLUTIONS: [&str; 4] = ["768sq", "1k", "2k", "4k"];

/// 平台目录里 Qwen Image 3.0 家族的模型 id 前缀。
///
/// 文档给了两个写法：标题与示例用 `qwen-image-3.0-pro/edit`（Pro 编辑成员），
/// `model` 参数的默认值写的是 `qwen-image-3.0/edit`。两者共享前缀
/// `qwen-image-3.0`——前缀取**家族级**而不是 `qwen-image-3.0-pro/`，这样
/// `qwen-image-3.0/edit` 也落在家族里：它没登记请求体时按「派发前明确拒绝」
/// 处理，而不是漏到通用形态盲发。
pub const ATLASCLOUD_QWEN_IMAGE_PREFIX: &str = "qwen-image-3.0";
/// Qwen Image 3.0 Pro 编辑成员：必须带 1–3 张参考图，没有文生图形态。
pub const ATLASCLOUD_QWEN_IMAGE_MODEL: &str = "qwen-image-3.0-pro/edit";

/// 该模型是不是 Atlas 目录里的 Grok Imagine Image 2.0 家族成员。
pub fn is_atlascloud_grok_image_model(model_id: &str) -> bool {
    model_id
        .to_ascii_lowercase()
        .starts_with(ATLASCLOUD_GROK_IMAGE_PREFIX)
}

/// 该模型是不是 Atlas 目录里的 Midjourney V8.2 家族成员。
pub fn is_atlascloud_midjourney_image_model(model_id: &str) -> bool {
    model_id
        .to_ascii_lowercase()
        .starts_with(ATLASCLOUD_MIDJOURNEY_IMAGE_PREFIX)
}

/// 该模型是不是 Atlas 目录里的 FLUX 3 家族成员。
pub fn is_atlascloud_flux3_image_model(model_id: &str) -> bool {
    model_id
        .to_ascii_lowercase()
        .starts_with(ATLASCLOUD_FLUX3_IMAGE_PREFIX)
}

/// 该模型是不是 Atlas 目录里的 Qwen Image 3.0 家族成员。
pub fn is_atlascloud_qwen_image_model(model_id: &str) -> bool {
    model_id
        .to_ascii_lowercase()
        .starts_with(ATLASCLOUD_QWEN_IMAGE_PREFIX)
}

/// 该模型是不是本站**已登记** Atlas 契约的成员（Grok 两个成员 + Midjourney 一个成员
/// + FLUX 3 一个成员 + Qwen Image 3.0 Pro 一个成员）。
///
/// 家族前缀命中但没有登记请求体的成员：不套用其它成员的请求体，也不退回通用
/// 形态盲发——派发前明确拒绝。
pub fn is_atlascloud_registered_image_model(model_id: &str) -> bool {
    let identity = model_id.to_ascii_lowercase();
    is_atlascloud_gpt26_image_model(&identity) || identity == ATLASCLOUD_GROK_IMAGE_EDIT_MODEL
        || identity == ATLASCLOUD_GROK_IMAGE_TEXT_MODEL
        || identity == ATLASCLOUD_MIDJOURNEY_IMAGE_MODEL
        || identity == ATLASCLOUD_FLUX3_IMAGE_MODEL
        || identity == ATLASCLOUD_QWEN_IMAGE_MODEL
}

pub fn is_atlascloud_gpt26_image_model(model_id: &str) -> bool {
    matches!(model_id.to_ascii_lowercase().as_str(), "openai/gpt-image-2.6-flare/edit" | "openai/gpt-image-2.6-sunburst/edit"
        | "openai/gpt-image-2.6-flare/text-to-image" | "openai/gpt-image-2.6-sunburst/text-to-image")
}

fn atlascloud_gpt26_image_schema() -> Value {
    json!({ "profileVersion":1, "requestProfileId":ATLASCLOUD_IMAGE_PROFILE, "resultType":"image",
        "request":{"encoding":"json","path":ATLASCLOUD_GENERATE_PATH,"observePath":ATLASCLOUD_PREDICTION_OBSERVE_PATH,
            "mediaEncoding":"atlascloud_gpt26_image","mediaField":"images","parameterContainer":"root"},
        "parameters":{
            "size":{"type":"string","label":"尺寸","default":"auto","order":1},
            "quality":{"type":"string","label":"质量","enum":["auto","low","medium","high","xhigh","max"],"default":"medium","order":2},
            "complexity":{"type":"string","label":"复杂度","enum":["low","medium","high"],"default":"low","order":3},
            "n":{"type":"integer","label":"生成数量","minimum":1,"maximum":10,"default":1,"order":4},
            "background":{"type":"string","label":"背景","enum":["auto","opaque","transparent"],"default":"auto","order":5},
            "output_format":{"type":"string","label":"格式","enum":["png","jpeg","webp"],"default":"png","order":6}
        }
    })
}

/// Midjourney V8.2 图生图成员的契约参数。
///
/// 与 Grok 家族**完全不同**：没有 `resolution`（原生 2K 由 `hd` 开关控制）、
/// 没有 `num_images`（平台每次任务固定返回 4 张图）；多出 `hd` / `stylize` /
/// `chaos` / `weird` / `seed` 五个数值开关与一个 `sref` 风格参考图地址。
///
/// `sref` 只接受**公网可达的 https 图片地址**（文档明确要求），因此声明为
/// 可选字符串且不给默认值——没填就不出现在请求体里。
fn atlascloud_midjourney_image_parameters() -> Value {
    json!({
        "aspect_ratio": {
            "type": "string",
            "label": "画幅",
            "description": "输出画面的宽高比。可选 1:1 / 2:3 / 3:2 / 3:4 / 4:3 / 9:16 / 16:9 / 21:9 / 4:5。",
            "default": "1:1",
            "enum": ATLASCLOUD_MIDJOURNEY_ASPECT_RATIOS,
            "order": 1
        },
        "hd": {
            "type": "boolean",
            "label": "原生 2K（1.5 倍）",
            "description": "开启后按原生 2K 输出，费用为 1.5 倍。关闭时按模型默认分辨率出图。",
            "default": false,
            "order": 2
        },
        "quality": {
            "type": "integer",
            "label": "细节质量",
            "description": "1 为标准，4 为高细节。高细节更耗时更贵，但角色保真与禁止项遵守都明显更好。",
            "default": 1,
            "enum": [1, 4],
            "order": 3
        },
        "stylize": {
            "type": "integer",
            "label": "风格化强度",
            "description": "0 到 1000。这是模型自身审美的权重，不是画质档位：调高让成片更漂亮、更\"成品\"，同时降低对提示词的服从度（画面会偏离你写的风格要求）。想让画面更听提示词就调低。",
            "default": 0,
            "minimum": 0,
            "maximum": 1000,
            "order": 4
        },
        "chaos": {
            "type": "integer",
            "label": "多样性（Chaos）",
            "description": "0 到 100。调高让四张候选图之间的差异更大、更出人意料；保持 0 则四张更一致。",
            "default": 0,
            "minimum": 0,
            "maximum": 100,
            "order": 5
        },
        "weird": {
            "type": "integer",
            "label": "奇异性（Weird）",
            "description": "0 到 3000。调高会引入非常规、不合常理的构图与元素；保持 0 更稳妥。数值过高容易出怪图。",
            "default": 0,
            "minimum": 0,
            "maximum": 3000,
            "order": 6
        },
        "seed": {
            "type": "integer",
            "label": "随机种子",
            "description": "留空则每次生成都不一样。填一个整数可以复现同一张图，便于微调提示词时做对照。",
            "optional": true,
            "minimum": -1,
            "maximum": 4294967295i64,
            "order": 7
        },
        "sref": {
            "type": "string",
            "label": "风格参考图 URL（https）",
            "description": "风格参考图的公网 https 地址。模型只从这张图取**画风**，不取人物设定；但画风里的具体元素（例如发色、服饰）仍可能一并渗进结果。",
            "optional": true,
            "order": 8
        }
    })
}

/// Midjourney V8.2 图生图的契约：端点与轮询与 Grok 家族相同，但参考图走**顶层
/// 单值 `image` 字段**（不是 `image_urls` 数组），且提示词上限只有 1024 字符。
fn atlascloud_midjourney_image_operation_schema() -> Value {
    let mut request = Map::new();
    request.insert("path".into(), json!(ATLASCLOUD_GENERATE_PATH));
    request.insert("encoding".into(), json!("json"));
    request.insert("parameterContainer".into(), json!("root"));
    request.insert("observePath".into(), json!(ATLASCLOUD_PREDICTION_OBSERVE_PATH));
    // 参考图走顶层 `image` 单值字段：公网 URL 原样透传，本地图片编码为
    // data URI（文档声明 base64 与 URL 均可）。
    request.insert("mediaEncoding".into(), json!("atlascloud_midjourney_image_inputs"));
    request.insert("mediaField".into(), json!("image"));
    json!({
        "resultType": "image",
        "requestProfileId": ATLASCLOUD_IMAGE_PROFILE,
        "profileVersion": 1,
        "request": request,
        "parameters": atlascloud_midjourney_image_parameters()
    })
}

/// FLUX 3 编辑成员的契约参数。
///
/// 与同平台的 Grok 家族、Midjourney 家族**都不同**（都来自平台文档，不是推测）：
///
/// - 多出 `enable_prompt_expansion`（布尔：是否让模型把提示词改写得更明确，并
///   说清每张参考图的职责）与 `output_format`（`jpeg` / `png`）；
/// - 多出 `safety_tolerance`（整数 0–4，0 最严、4 最松）；
/// - **没有** `quality`（Grok 有 `low`/`medium` 字符串档，Midjourney 有 1/4 数字档）；
/// - `resolution` 多一档 `768sq`（方图专用），并支持 `4k`。
fn atlascloud_flux3_image_parameters() -> Value {
    json!({
        "aspect_ratio": {
            "type": "string",
            "label": "画幅",
            "default": "auto",
            "enum": ATLASCLOUD_FLUX3_ASPECT_RATIOS,
            "order": 1
        },
        "resolution": {
            "type": "string",
            "label": "分辨率",
            "default": "1k",
            "enum": ATLASCLOUD_FLUX3_RESOLUTIONS,
            "order": 2
        },
        "enable_prompt_expansion": {
            "type": "boolean",
            "label": "提示词扩写",
            "default": false,
            "order": 3
        },
        "output_format": {
            "type": "string",
            "label": "输出格式",
            "default": "jpeg",
            "enum": ["jpeg", "png"],
            "order": 4
        },
        "safety_tolerance": {
            "type": "integer",
            "label": "安全容忍度",
            "default": 2,
            "minimum": 0,
            "maximum": 4,
            "order": 5
        }
    })
}

/// FLUX 3 编辑成员的契约：端点与轮询与 Grok / Midjourney 家族相同，但参考图走
/// **顶层 `reference_images` 数组**（1–10 张，顺序即「图 1 … 图 10」，提示词里按
/// 这个序号指代），不是 Grok 的 `image_urls`、也不是 Midjourney 的单值 `image`。
fn atlascloud_flux3_image_operation_schema() -> Value {
    let mut request = Map::new();
    request.insert("path".into(), json!(ATLASCLOUD_GENERATE_PATH));
    request.insert("encoding".into(), json!("json"));
    request.insert("parameterContainer".into(), json!("root"));
    request.insert("observePath".into(), json!(ATLASCLOUD_PREDICTION_OBSERVE_PATH));
    // 参考图走顶层 `reference_images` 数组：公网 URL 原样透传，本地图片编码为
    // data URI（文档声明 base64 与 URL 均可）。
    request.insert("mediaEncoding".into(), json!("atlascloud_flux3_image_inputs"));
    request.insert("mediaField".into(), json!("reference_images"));
    json!({
        "resultType": "image",
        "requestProfileId": ATLASCLOUD_IMAGE_PROFILE,
        "profileVersion": 1,
        "request": request,
        "parameters": atlascloud_flux3_image_parameters()
    })
}

/// Qwen Image 3.0 Pro 编辑成员的契约参数。
///
/// 与同平台另三个家族**完全不同**（都来自平台文档，不是推测）：
///
/// - **没有** `aspect_ratio` / `resolution` / `quality`：画幅与像素合成一个
///   `size` 字符串（`宽*高`，例如 `1280*720`），有效范围 512*512–1440*1440；
///   **留空 = 让模型自选分辨率**（文档原文：omit to let the model pick）；
/// - **没有** `enable_base64_output`：文档的入参表里没有这个字段，只发契约声明
///   的参数；
/// - 多出 `negative_prompt` / `seed` / `prompt_extend` / `prompt_extend_mode`；
/// - `n` 是**单请求出图张数**（1–4），不是「每请求固定 1 张」：平台按张计费，
///   一次请求 n 张与拆成 n 个请求 n 张同价。
///
/// `size` / `negative_prompt` / `seed` 都是**可选**且不给默认值：留空表示
/// 「用户没填」，组包时这个键**不进**请求体（上游收到空串会直接拒绝）。
fn atlascloud_qwen_image_parameters() -> Value {
    json!({
        "size": {
            "type": "string",
            "label": "输出尺寸",
            "description": "输出分辨率，格式为 宽*高（例如 1280*720），宽与高各 512–1440。留空则由模型自选分辨率。",
            "optional": true,
            "order": 1
        },
        "n": {
            "type": "integer",
            "label": "生成数量",
            "description": "一次请求生成的图片张数，1–4 张。平台按张计费，一次出多张与拆成多次请求同价。",
            "default": 1,
            "minimum": 1,
            "maximum": 4,
            "order": 2
        },
        "negative_prompt": {
            "type": "string",
            "label": "反向提示词",
            "description": "描述**不应该**出现在成图里的内容（例如「多余的水印、文字、马赛克」）。留空则不发送。",
            "optional": true,
            "order": 3
        },
        "seed": {
            "type": "integer",
            "label": "随机种子",
            "description": "留空则每次生成都不一样。填一个整数可以复现同一张图，便于微调提示词时做对照。",
            "optional": true,
            "minimum": 0,
            "maximum": 2147483647i64,
            "order": 4
        },
        "prompt_extend": {
            "type": "boolean",
            "label": "智能改写",
            "description": "开启后模型先把编辑指令改写得更明确再执行（文档默认开启）。",
            "default": true,
            "order": 5
        },
        "prompt_extend_mode": {
            "type": "string",
            "label": "改写方式",
            "description": "提示词改写策略。direct 是单遍改写（DPE）；文档只开放这一个取值。",
            "default": "direct",
            "enum": ["direct"],
            "order": 6
        }
    })
}

/// Qwen Image 3.0 Pro 编辑成员的契约：端点与轮询与其它 Atlas 家族相同，但参考图
/// 走**顶层 `reference_image_urls` 数组**（1–3 张）——既不是 Grok 的 `image_urls`，
/// 也不是 Midjourney 的单值 `image`，也不是 FLUX 3 的 `reference_images`（字段名
/// 与张数上限都不同）。
fn atlascloud_qwen_image_operation_schema() -> Value {
    let mut request = Map::new();
    request.insert("path".into(), json!(ATLASCLOUD_GENERATE_PATH));
    request.insert("encoding".into(), json!("json"));
    request.insert("parameterContainer".into(), json!("root"));
    request.insert("observePath".into(), json!(ATLASCLOUD_PREDICTION_OBSERVE_PATH));
    // 参考图走顶层 `reference_image_urls` 数组：公网 URL 原样透传，本地图片编码为
    // data URI（文档声明 base64 与 URL 均可）。
    request.insert("mediaEncoding".into(), json!("atlascloud_qwen_image_inputs"));
    request.insert("mediaField".into(), json!("reference_image_urls"));
    json!({
        "resultType": "image",
        "requestProfileId": ATLASCLOUD_IMAGE_PROFILE,
        "profileVersion": 1,
        "request": request,
        "parameters": atlascloud_qwen_image_parameters()
    })
}

/// Atlas 家族的契约参数：画幅 / 分辨率 / 质量。
///
/// 文生图成员默认 `1:1`，编辑成员默认 `auto`（沿用第一张参考图的比例）。
fn atlascloud_image_parameters(default_aspect_ratio: &str) -> Value {
    json!({
        "aspect_ratio": {
            "type": "string",
            "label": "画幅",
            "default": default_aspect_ratio,
            "enum": ATLASCLOUD_ASPECT_RATIOS,
            "order": 1
        },
        "resolution": {
            "type": "string",
            "label": "分辨率",
            "default": "1k",
            "enum": ["1k", "2k"],
            "order": 2
        },
        "quality": {
            "type": "string",
            "label": "质量",
            "default": "medium",
            "enum": ["low", "medium"],
            "order": 3
        }
    })
}

fn atlascloud_image_operation_schema(
    operation: GenerationOperation,
    default_aspect_ratio: &str,
) -> Value {
    let mut request = Map::new();
    request.insert("path".into(), json!(ATLASCLOUD_GENERATE_PATH));
    request.insert("encoding".into(), json!("json"));
    request.insert("parameterContainer".into(), json!("root"));
    request.insert("observePath".into(), json!(ATLASCLOUD_PREDICTION_OBSERVE_PATH));
    if operation == GenerationOperation::ImageToImage {
        // 参考图走顶层 `image_urls` 数组：公网 URL 原样透传，本地图片编码为
        // data URI（文档声明 base64 与 URL 均可）。
        request.insert("mediaEncoding".into(), json!("atlascloud_image_inputs"));
        request.insert("mediaField".into(), json!("image_urls"));
    }
    json!({
        "resultType": "image",
        "requestProfileId": ATLASCLOUD_IMAGE_PROFILE,
        "profileVersion": 1,
        "request": request,
        "parameters": atlascloud_image_parameters(default_aspect_ratio)
    })
}

/// Atlas Cloud 连接上按**请求的操作**给出的图片契约。
///
/// 与 [`apply_atlascloud_image_dialect`]（按模型成员改写整份 Schema）不同，这里
/// 按请求的操作直接给契约：编辑成员被误用在文生图上时，档案仍然是 Atlas 的，
/// 组包层因此能给出「该模型只支持参考图编辑」的明确提示，而不是退回通用形态，
/// 把请求发到 Atlas 上并不存在的 `/v1/images/*` 端点。
pub fn atlascloud_image_operation_schema_for(
    model_id: &str,
    operation: GenerationOperation,
) -> Option<Value> {
    if atlascloud_seedream55_operation(model_id).is_some() {
        return Some(atlascloud_seedream55_schema());
    }
    if is_atlascloud_gpt26_image_model(model_id) { return Some(atlascloud_gpt26_image_schema()); }
    if model_id == ATLASCLOUD_UPSCALER_MODEL { return Some(atlascloud_upscaler_schema()); }
    if model_id == ATLASCLOUD_REGION_EDIT_BINDING && operation == GenerationOperation::ImageToImage {
        return Some(atlascloud_region_edit_schema());
    }
    if is_atlascloud_midjourney_image_model(model_id) {
        // Midjourney 家族只有一个图生图成员。**文生图也返回同一份档案**：这样
        // 组包层能给出「该模型必须带 1 张参考图」的明确提示，而不是退回通用形态，
        // 把请求发到 Atlas 上并不存在的 `/v1/images/*` 端点。
        return Some(atlascloud_midjourney_image_operation_schema());
    }
    if is_atlascloud_flux3_image_model(model_id) {
        // FLUX 3 家族同样只有编辑成员。**文生图也返回同一份档案**：组包层据此
        // 给出「该模型必须带 1–10 张参考图」的明确提示，而不是退回通用形态。
        return Some(atlascloud_flux3_image_operation_schema());
    }
    if is_atlascloud_qwen_image_model(model_id) {
        // Qwen Image 3.0 家族同样只有编辑成员。**文生图也返回同一份档案**：组包层
        // 据此给出「该模型必须带 1–3 张参考图」的明确提示，而不是退回通用形态。
        return Some(atlascloud_qwen_image_operation_schema());
    }
    if !is_atlascloud_grok_image_model(model_id) {
        return None;
    }
    let identity = model_id.to_ascii_lowercase();
    let default_aspect_ratio = if identity == ATLASCLOUD_GROK_IMAGE_EDIT_MODEL {
        "auto"
    } else {
        "1:1"
    };
    Some(atlascloud_image_operation_schema(
        operation,
        default_aspect_ratio,
    ))
}

/// Atlas Cloud 连接上的 Grok Imagine Image 2.0 家族整条改写成 Atlas 契约。
///
/// 家族的两个成员能力不同，契约**按成员登记**而不是共用一份：
///
/// - `xai/grok-imagine-image-2.0/text-to-image`：只文生图（`text_to_image`）；
/// - `xai/grok-imagine-image-2.0-developer/edit`：只参考图编辑（`image_to_image`，
///   必须带 1–3 张参考图）。
///
/// 编辑成员的文生图槽位会被移除：留着它等于给用户留一个必然被上游拒绝的
/// 付费入口（该模型没有文生图形态）。
fn apply_atlascloud_image_dialect(schema: &mut Value, identity: &str) -> bool {
    if let Some(operation) = atlascloud_seedream55_operation(identity) {
        let unsupported = match operation {
            GenerationOperation::ImageToImage => "text_to_image",
            _ => "image_to_image",
        };
        let Some(slots) = schema.as_object_mut() else { return false };
        let removed = slots.remove(unsupported).is_some();
        let Some(slot) = slots.get_mut(operation.as_str()) else { return removed };
        let replacement = atlascloud_seedream55_schema();
        let changed = *slot != replacement;
        *slot = replacement;
        return removed || changed;
    }
    if is_atlascloud_gpt26_image_model(identity) {
        let operation = if identity.ends_with("/edit") { "image_to_image" } else { "text_to_image" };
        let unsupported = if operation == "image_to_image" { "text_to_image" } else { "image_to_image" };
        let mut changed = false;
        if let Some(map) = schema.as_object_mut() {
            changed |= map.remove(unsupported).is_some();
            if let Some(slot) = map.get_mut(operation) {
                let replacement = atlascloud_gpt26_image_schema();
                if *slot != replacement { *slot = replacement; changed = true; }
            }
        }
        return changed;
    }
    if identity == ATLASCLOUD_UPSCALER_MODEL {
        let replacement = atlascloud_upscaler_schema();
        let mut changed = false;
        if let Some(map) = schema.as_object_mut() {
            changed |= map.remove("text_to_image").is_some();
            if let Some(slot) = map.get_mut("image_to_image") {
                if *slot != replacement { *slot = replacement; changed = true; }
            }
        }
        return changed;
    }
    if is_atlascloud_midjourney_image_model(identity) {
        return apply_atlascloud_midjourney_image_dialect(schema, identity);
    }
    if is_atlascloud_flux3_image_model(identity) {
        return apply_atlascloud_flux3_image_dialect(schema, identity);
    }
    if is_atlascloud_qwen_image_model(identity) {
        return apply_atlascloud_qwen_image_dialect(schema, identity);
    }
    if !is_atlascloud_grok_image_model(identity) {
        return false;
    }
    let mut changed = false;
    let (operation, default_aspect_ratio) = if identity == ATLASCLOUD_GROK_IMAGE_EDIT_MODEL {
        (GenerationOperation::ImageToImage, "auto")
    } else if identity == ATLASCLOUD_GROK_IMAGE_TEXT_MODEL {
        (GenerationOperation::TextToImage, "1:1")
    } else {
        // 家族前缀命中但本站没有登记契约的成员：不套用其它成员的请求体，
        // 也不退回通用形态盲发。
        return false;
    };
    // 该成员不支持的另一个图片操作：整条移除，避免留下一份指向
    // `/v1/images/generations` 的通用契约（Atlas 上不存在这个端点）。
    let unsupported = match operation {
        GenerationOperation::ImageToImage => GenerationOperation::TextToImage,
        _ => GenerationOperation::ImageToImage,
    };
    let Some(slot) = schema.get_mut(operation.as_str()) else {
        /*
         * 存档里没有该成员自己的形态（用户在设置界面把另一种能力留下了，例如
         * 给「编辑成员」只勾文生图）：**另一个图片形态必须整条删掉**。
         *
         * 留着它 = 留下一份指向 `/v1/images/generations` 的通用契约，而 Atlas
         * 上根本没有这个端点——那会把付费请求发到不存在的路径上（契约文档
         * 「不要退回通用形态」原则）。删掉之后绑定会按最终契约把那个操作一起
         * 去掉，界面也会明说「该模型不支持，已按模型能力保存」。
         */
        let mut changed = false;
        if let Some(map) = schema.as_object_mut()
            && map.remove(unsupported.as_str()).is_some()
        {
            changed = true;
        }
        return changed;
    };
    let replacement = atlascloud_image_operation_schema(operation, default_aspect_ratio);
    if *slot != replacement {
        *slot = replacement;
        changed = true;
    }
    if let Some(map) = schema.as_object_mut()
        && map.remove(unsupported.as_str()).is_some()
    {
        changed = true;
    }
    changed
}

/// Midjourney V8.2 家族整条改写成 Atlas 契约。
///
/// 平台当前只登记了图生图成员 `midjourney/v8.2/image-to-image`：
///
/// - 契约参数与 Grok 家族**不同**（画幅 9 选 1、`hd` / `stylize` / `chaos` /
///   `weird` / `seed` / `sref`，没有 `resolution`）；
/// - 参考图走顶层单值 `image` 字段（不是 `image_urls` 数组），且**只能 1 张**；
/// - 没有文生图形态：文生图槽位整条移除（留着它等于给用户留一个必然被上游
///   拒绝的付费入口）。
///
/// 家族前缀命中但本站没有登记契约的成员：不套用图生图成员的请求体，也不退回
/// 通用形态盲发。
fn apply_atlascloud_midjourney_image_dialect(schema: &mut Value, identity: &str) -> bool {
    if identity != ATLASCLOUD_MIDJOURNEY_IMAGE_MODEL {
        return false;
    }
    let mut changed = false;
    let replacement = atlascloud_midjourney_image_operation_schema();
    if let Some(slot) = schema.get_mut(GenerationOperation::ImageToImage.as_str()) {
        if *slot != replacement {
            *slot = replacement;
            changed = true;
        }
    }
    // 该成员没有文生图形态：整条移除，避免留下一份指向
    // `/v1/images/generations` 的通用契约（Atlas 上不存在这个端点）。
    //
    // **图生图槽位不存在时也要移除**（用户在设置界面把参考生成关掉、只留了
    // 文生图）：留着通用契约就是把付费请求发到不存在的路径上。删掉之后绑定
    // 会按最终契约把文生图一起去掉，界面也会明说「该模型不支持」。
    if let Some(map) = schema.as_object_mut()
        && map.remove(GenerationOperation::TextToImage.as_str()).is_some()
    {
        changed = true;
    }
    changed
}

/// FLUX 3 家族整条改写成 Atlas 契约。
///
/// 平台当前只登记了编辑成员 `black-forest-labs/flux-3/edit`：
///
/// - 契约参数与 Grok / Midjourney 家族**都不同**（画幅 15 选 1、`768sq`/`1k`/
///   `2k`/`4k` 四档分辨率、`enable_prompt_expansion` / `output_format` /
///   `safety_tolerance`，没有 `quality`）；
/// - 参考图走顶层 `reference_images` **数组**（1–10 张，顺序即提示词里的「图 1 …
///   图 10」），既不是 Grok 的 `image_urls` 字段名，也不是 Midjourney 的单值
///   `image`；
/// - 没有文生图形态：文生图槽位整条移除（留着它等于给用户留一个必然被上游
///   拒绝的付费入口）。
///
/// 家族前缀命中但本站没有登记契约的成员：不套用编辑成员的请求体，也不退回
/// 通用形态盲发。
fn apply_atlascloud_flux3_image_dialect(schema: &mut Value, identity: &str) -> bool {
    if identity != ATLASCLOUD_FLUX3_IMAGE_MODEL {
        return false;
    }
    let mut changed = false;
    let replacement = atlascloud_flux3_image_operation_schema();
    if let Some(slot) = schema.get_mut(GenerationOperation::ImageToImage.as_str()) {
        if *slot != replacement {
            *slot = replacement;
            changed = true;
        }
    }
    // 该成员没有文生图形态：整条移除，避免留下一份指向
    // `/v1/images/generations` 的通用契约（Atlas 上不存在这个端点）。
    //
    // **图生图槽位不存在时也要移除**（用户在设置界面把参考生成关掉、只留了
    // 文生图）：留着通用契约就是把付费请求发到不存在的路径上。删掉之后绑定
    // 会按最终契约把文生图一起去掉，界面也会明说「该模型不支持」。
    if let Some(map) = schema.as_object_mut()
        && map.remove(GenerationOperation::TextToImage.as_str()).is_some()
    {
        changed = true;
    }
    changed
}

/// Qwen Image 3.0 家族整条改写成 Atlas 契约。
///
/// 平台当前只登记了编辑成员 `qwen-image-3.0-pro/edit`：
///
/// - 契约参数与 Grok / Midjourney / FLUX 3 三个家族**都不同**（`size` / `n` /
///   `negative_prompt` / `seed` / `prompt_extend` / `prompt_extend_mode`，没有
///   `aspect_ratio` / `resolution` / `quality`）；
/// - 参考图走顶层 `reference_image_urls` **数组**（1–3 张），既不是 Grok 的
///   `image_urls`、也不是 Midjourney 的单值 `image`、也不是 FLUX 3 的
///   `reference_images`；
/// - 没有文生图形态：文生图槽位整条移除（留着它等于给用户留一个必然被上游
///   拒绝的付费入口）。
///
/// 家族前缀命中但本站没有登记契约的成员（例如文档默认值 `qwen-image-3.0/edit`）：
/// 不套用 Pro 成员的请求体，也不退回通用形态盲发。
fn apply_atlascloud_qwen_image_dialect(schema: &mut Value, identity: &str) -> bool {
    if identity != ATLASCLOUD_QWEN_IMAGE_MODEL {
        return false;
    }
    let mut changed = false;
    let replacement = atlascloud_qwen_image_operation_schema();
    if let Some(slot) = schema.get_mut(GenerationOperation::ImageToImage.as_str()) {
        if *slot != replacement {
            *slot = replacement;
            changed = true;
        }
    }
    // 该成员没有文生图形态：整条移除，避免留下一份指向
    // `/v1/images/generations` 的通用契约（Atlas 上不存在这个端点）。
    //
    // **图生图槽位不存在时也要移除**（用户在设置界面把参考生成关掉、只留了
    // 文生图）：留着通用契约就是把付费请求发到不存在的路径上。删掉之后绑定
    // 会按最终契约把文生图一起去掉，界面也会明说「该模型不支持」。
    if let Some(map) = schema.as_object_mut()
        && map.remove(GenerationOperation::TextToImage.as_str()).is_some()
    {
        changed = true;
    }
    changed
}

// ---------------------------------------------------------------------------
// Atlas Cloud 视频生成 API（Vidu Q4 家族）
// ---------------------------------------------------------------------------

/// Atlas Cloud 视频生成 API（Vidu Q4 参考图生视频）：提交
/// `POST /api/v1/model/generateVideo`，轮询 `GET /api/v1/model/prediction/{id}`；
/// 与同平台的图片家族共用同一层 `data` 信封，但**端点、参数表与媒体字段都不同**，
/// 因此单列一个请求档案（`atlascloud_video_v1`），不与 `atlascloud_image_v1` 混用。
pub const ATLASCLOUD_VIDEO_PROFILE: &str = "atlascloud_video_v1";
const ATLASCLOUD_GENERATE_VIDEO_PATH: &str = "/api/v1/model/generateVideo";
/// 平台目录里 Vidu Q4 家族的模型 id 前缀。本次只登记 `…/reference-to-video`
/// 一个成员（文档的 `model` 字段只列了这一个取值）。
pub const ATLASCLOUD_VIDU_VIDEO_PREFIX: &str = "vidu/q4-preview/";
/// 参考图生视频成员：必须带 1–15 张参考图，没有纯文生视频形态。
pub const ATLASCLOUD_VIDU_VIDEO_MODEL: &str = "vidu/q4-preview/reference-to-video";
/// 平台目录里 Vidu Q4 家族允许的画幅（文档 `aspect_ratio` 的枚举）。
const ATLASCLOUD_VIDU_VIDEO_ASPECT_RATIOS: [&str; 5] = ["16:9", "9:16", "1:1", "4:3", "3:4"];
/// 平台目录里 Vidu Q4 家族允许的分辨率档位（文档 `resolution` 的枚举）。
const ATLASCLOUD_VIDU_VIDEO_RESOLUTIONS: [&str; 5] = ["540p", "720p", "1080p", "2k", "4k"];

/// 该模型是不是 Atlas 目录里的 Vidu Q4 家族成员。
///
/// 注意：这个 id 里含 `vidu` 标记，**魔芋平台的 Vidu 视频契约**（`/v1/video/generations`
/// + 顶层 `images` 数组）也会按模型名命中。两条协议的判定必须按**连接方言**分开：
/// 同一个模型名落在 Atlas 连接上走 Atlas 协议，落在兼容网关连接上才走魔芋协议。
pub fn is_atlascloud_vidu_video_model(model_id: &str) -> bool {
    model_id
        .to_ascii_lowercase()
        .starts_with(ATLASCLOUD_VIDU_VIDEO_PREFIX)
}

/// Vidu Q4 参考图生视频成员的契约参数。
///
/// 全部取自平台文档的输入参数表（不是推测）：
///
/// - `duration`：3–16 秒，默认 5；
/// - `aspect_ratio`：`16:9` / `9:16` / `1:1` / `4:3` / `3:4`，默认 `16:9`；
/// - `resolution`：`540p` / `720p` / `1080p` / `2k` / `4k`，默认 `720p`
///   （平台按秒按档位计费，档位直接决定成本）；
/// - `generate_audio`：是否生成同步音频，默认 `true`（平台的原生音频能力）；
/// - `seed`：随机种子，默认 `-1`（随机）。`-1` 是文档的默认值，因此这里给默认值
///   而不是留空——留空会变成「键不进请求体」，上游随即按自己的默认随机种子走，
///   用户以为复现了种子其实没有。
fn atlascloud_vidu_video_parameters() -> Value {
    json!({
        "duration": {
            "type": "integer",
            "label": "时长（秒）",
            "description": "生成视频的长度，3 到 16 秒。",
            "default": 5,
            "minimum": 3,
            "maximum": 16,
            "order": 1
        },
        "aspect_ratio": {
            "type": "string",
            "label": "画幅",
            "description": "输出视频的宽高比。",
            "default": "16:9",
            "enum": ATLASCLOUD_VIDU_VIDEO_ASPECT_RATIOS,
            "order": 2
        },
        "resolution": {
            "type": "string",
            "label": "分辨率",
            "description": "输出分辨率，按秒按档位计费。",
            "default": "720p",
            "enum": ATLASCLOUD_VIDU_VIDEO_RESOLUTIONS,
            "order": 3
        },
        "generate_audio": {
            "type": "boolean",
            "label": "生成音频",
            "description": "是否与画面一起生成同步音频（对白、音效、环境声）。",
            "default": true,
            "order": 4
        },
        "seed": {
            "type": "integer",
            "label": "种子",
            "description": "随机种子。-1 表示随机；固定取值可复现同一结果。",
            "default": -1,
            "order": 5
        }
    })
}

/// Vidu Q4 参考图生视频成员的契约（`POST /api/v1/model/generateVideo`）。
///
/// 与同平台图片家族的四点**契约级**差异（都来自平台文档，不是推测）：
///
/// 1. 提交端点是 `/api/v1/model/generateVideo`，不是 `generateImage`；
/// 2. 参考图走顶层 `reference_images` **数组**（1–15 张，顺序即提示词里的「图 1 …
///    图 15」），不是 Grok 的 `image_urls`、也不是 Midjourney 的单值 `image`；
/// 3. 多出 `reference_audios` 数组（0–3 段参考音频），图片家族没有这个入参；
/// 4. 参数表换成 `duration` / `aspect_ratio` / `resolution` / `generate_audio` /
///    `seed`，没有 `num_images`、没有 `quality`、没有 `enable_base64_output`。
///
/// 轮询端点与图片家族相同：`GET /api/v1/model/prediction/{id}`。
fn atlascloud_vidu_video_operation_schema() -> Value {
    let mut request = Map::new();
    request.insert("path".into(), json!(ATLASCLOUD_GENERATE_VIDEO_PATH));
    request.insert("encoding".into(), json!("json"));
    request.insert("parameterContainer".into(), json!("root"));
    request.insert("observePath".into(), json!(ATLASCLOUD_PREDICTION_OBSERVE_PATH));
    // 参考图走顶层 `reference_images` 数组：公网 URL 原样透传，本地图片编码为
    // data URI（文档声明 base64 与 URL 均可）。参考音频走 `reference_audios`。
    request.insert("mediaEncoding".into(), json!("atlascloud_vidu_video_inputs"));
    request.insert("mediaField".into(), json!("reference_images"));
    request.insert("audioField".into(), json!("reference_audios"));
    json!({
        "resultType": "video",
        "requestProfileId": ATLASCLOUD_VIDEO_PROFILE,
        "profileVersion": 1,
        "request": request,
        "parameters": atlascloud_vidu_video_parameters()
    })
}

// ---------------------------------------------------------------------------
// Atlas Cloud 视频：Kling 4.0 Omni 参考生视频
// ---------------------------------------------------------------------------

/// 平台目录里 Kling 4.0 家族的模型 id 前缀。文档的 `model` 字段只列了
/// `…/reference-to-video` 一个取值。
pub const ATLASCLOUD_KLING_VIDEO_PREFIX: &str = "kwaivgi/kling-v4.0/";
/// 参考生视频成员：把图、视频、主体与音色组合成一段 3–30 秒的一致视频。
pub const ATLASCLOUD_KLING_VIDEO_MODEL: &str = "kwaivgi/kling-v4.0/reference-to-video";
/// 文档给出的画幅枚举（5 个取值，含 `auto`——跟随参考素材自动选择）。
const ATLASCLOUD_KLING_VIDEO_ASPECT_RATIOS: [&str; 5] = ["auto", "16:9", "9:16", "1:1", "21:9"];
/// 文档给出的分辨率档位：`720p` / `1080p` 是原生档；`1080p-esr` / `2k-esr` / `4k-esr`
/// 是在 1080p 源片上做的腾讯 ESR 超分（按「源片时长 + 增强时长」计费）。
const ATLASCLOUD_KLING_VIDEO_RESOLUTIONS: [&str; 5] = ["720p", "1080p", "1080p-esr", "2k-esr", "4k-esr"];
/// 文档给出的图片素材总张数上限（参考图 + 首尾关键帧合计 10 张）。
pub const ATLASCLOUD_KLING_VIDEO_MAX_IMAGES: usize = 10;
/// 文档给出的参考视频条数上限。
pub const ATLASCLOUD_KLING_VIDEO_MAX_VIDEOS: usize = 5;
/// 文档给出的提示词长度上限（英文）。
pub const ATLASCLOUD_KLING_VIDEO_MAX_PROMPT_CHARS: usize = 26_000;
/// 文档给出的提示词长度上限（非英文）。
pub const ATLASCLOUD_KLING_VIDEO_MAX_PROMPT_CHARS_NON_ASCII: usize = 11_000;

/// 该模型是不是 Atlas 目录里的 Kling 4.0 家族成员。
///
/// 与 Vidu Q4 家族一样，这条判定只回答「是不是 Atlas 目录里的 Kling 成员」；
/// 真正走不走 Atlas 协议由**连接方言**裁决——同一个模型名落在兼容网关连接上
/// 仍走网关自己的契约。
pub fn is_atlascloud_kling_video_model(model_id: &str) -> bool {
    model_id
        .to_ascii_lowercase()
        .starts_with(ATLASCLOUD_KLING_VIDEO_PREFIX)
}

pub fn is_moyu_kling_v4_model(model_id: &str) -> bool {
    model_id.eq_ignore_ascii_case("kling-v4") || is_moyu_kling_45_model(model_id)
}

pub fn is_moyu_kling_45_model(model_id: &str) -> bool {
    // 魔芋当前发布的是 `kling-v4.5-preview`；同时接纳去掉 preview 的家族名，
    // 请求体仍按实际远端模型 ID 透传。
    matches!(
        model_id.trim().to_ascii_lowercase().as_str(),
        "kling-v4.5-preview" | "kling-v4.5" | "kling-4.5-preview" | "kling-4.5"
    )
}

/// https://doc.moyu.info/9606564m0.md; 21:9 verified separately against the gateway.
fn moyu_kling_v4_operation_schema(model_id: &str) -> Value {
    let mut schema = json!({
        "resultType": "video", "requestProfileId": "moyu_video_metadata_v1", "profileVersion": 2,
        "request": {
            "path": "/v1/video/generations", "encoding": "json", "parameterContainer": "root",
            "mediaEncoding": "kling_v4_inputs", "observePath": "/v1/videos/{task_id}"
        },
        "parameters": {
            "aspect_ratio": {"type": "string", "label": "画幅", "default": "auto", "enum": ["auto", "16:9", "9:16", "1:1", "21:9"], "order": 0,
                "description": "自动时跟随首帧或上游判断；纯文生默认横屏。"},
            "resolution": {"type": "string", "label": "分辨率", "default": "1080p", "enum": ["720p", "1080p"], "order": 1},
            "duration": {"type": "integer", "label": "时长", "default": 10, "minimum": 3, "maximum": 30, "step": 1, "order": 2},
            "element_ids": {"type": "string", "label": "主体 ID", "optional": true, "order": 4,
                "description": "引用可灵已创建的主体，最多 7 个，以逗号或换行分隔；须同时提供参考图、视频或音色。"},
            "voice_ids": {"type": "string", "label": "音色 ID", "optional": true, "order": 5,
                "description": "引用可灵已创建的音色，最多 3 个，以逗号或换行分隔；不是本地音频文件。"}
        }
    });
    if is_moyu_kling_45_model(model_id) {
        // https://doc.moyu.info/9824916m0.md — /v1/video/generations/{task_id} keeps outputs[].id (draft_id).
        schema["request"]["mediaEncoding"] = json!("kling_v45_inputs");
        schema["request"]["observePath"] = json!("/v1/video/generations/{task_id}");
        schema["parameters"] = serde_json::from_str(include_str!("../../../shared/kling-v45-parameters.json"))
            .expect("Kling 4.5 parameters");
    }
    schema
}

fn refresh_moyu_kling_v4_defaults(schema: &mut Value, model_id: &str) -> bool {
    if !is_moyu_kling_v4_model(model_id) { return false; }
    let Some(operation) = schema.get_mut("video_generation").and_then(Value::as_object_mut) else { return false; };
    let profile = operation.get("requestProfileId").and_then(Value::as_str);
    if profile.is_some_and(|profile| profile != "moyu_video_metadata_v1") { return false; }
    let current = operation.get("request").and_then(Value::as_object);
    if current.and_then(|request| request.get("path")).and_then(Value::as_str)
        .is_some_and(|path| path != "/v1/video/generations") { return false; }
    let (encoding, observe_path) = if is_moyu_kling_45_model(model_id) {
        ("kling_v45_inputs", "/v1/video/generations/{task_id}")
    } else {
        ("kling_v4_inputs", "/v1/videos/{task_id}")
    };
    if current.and_then(|request| request.get("mediaEncoding")).and_then(Value::as_str) == Some(encoding)
        && current.and_then(|request| request.get("observePath")).and_then(Value::as_str) == Some(observe_path)
        && operation.get("profileVersion").and_then(Value::as_u64) == Some(2)
        && operation.get("parameters").and_then(Value::as_object).is_some_and(|parameters| !parameters.is_empty()) { return false; }
    let replacement = moyu_kling_v4_operation_schema(model_id);
    for (key, value) in replacement.as_object().expect("Kling schema object") { operation.insert(key.clone(), value.clone()); }
    true
}

/// Kling 4.0 参考生视频成员的契约参数。
///
/// 全部取自平台文档的输入参数表（不是推测）：
///
/// - `duration`：3–30 秒，默认 5；
/// - `aspect_ratio`：`auto` / `16:9` / `9:16` / `1:1` / `21:9`，默认 `auto`
///   （跟随参考素材自动选择）；
/// - `resolution`：`720p` / `1080p` / `1080p-esr` / `2k-esr` / `4k-esr`，默认
///   `1080p`（`720p` / `1080p` 是原生档，后三档是 1080p 源片的 ESR 超分，
///   按「源片时长 + 增强时长」计费）。
///
/// 文档里的 `elements`（Kling 主体）、`voice_ids`（Kling 音色 ID）、`middle_images`
/// （中间关键帧）在本画布上**没有对应的输入形态**，因此不登记为参数：主体需要
/// Kling 元素库、音色是供应商侧的音色 ID 而非音频文件、中间关键帧要求画布节点
/// 支持第三种关键帧槽位。画布上的音频素材会在派发前被明确拒绝（见
/// `build_atlascloud_kling_video_body`），而不是被静默丢掉。
fn atlascloud_kling_video_parameters() -> Value {
    json!({
        "duration": {
            "type": "integer",
            "label": "时长（秒）",
            "description": "生成视频的长度，3 到 30 秒。",
            "default": 5,
            "minimum": 3,
            "maximum": 30,
            "order": 1
        },
        "aspect_ratio": {
            "type": "string",
            "label": "画幅",
            "description": "输出视频的宽高比。auto 会跟随参考素材自动选择。",
            "default": "auto",
            "enum": ATLASCLOUD_KLING_VIDEO_ASPECT_RATIOS,
            "order": 2
        },
        "resolution": {
            "type": "string",
            "label": "分辨率",
            "description": "720p / 1080p 是原生输出；1080p-esr / 2k-esr / 4k-esr 是在 1080p 源片上做的超分增强（按源片时长 + 增强时长计费）。",
            "default": "1080p",
            "enum": ATLASCLOUD_KLING_VIDEO_RESOLUTIONS,
            "order": 3
        }
    })
}

/// Kling 4.0 参考生视频成员的契约（`POST /api/v1/model/generateVideo`）。
///
/// 与同平台其它视频家族（Vidu Q4）的**契约级**差异（都来自平台文档，不是推测）：
///
/// 1. 媒体槽位不同：参考图走顶层 `reference_images`（≤10 张，含首尾关键帧）、
///    参考视频走顶层 `reference_videos`（≤5 条）、首帧走单值 `image`、尾帧走单值
///    `last_image`；**没有** `reference_audios`（Kling 的语音位是音色 ID，不是音频
///    文件）；
/// 2. 参数表换成 `duration` / `aspect_ratio` / `resolution` 三项，没有
///    `generate_audio`、没有 `seed`；
/// 3. 提示词里的素材指代是 `@image_N` / `@video_N`（Vidu 用的是「图 N」这类自然
///    语言指代）。
///
/// 提交端点与轮询端点与 Vidu Q4 相同（`/api/v1/model/generateVideo` +
/// `GET /api/v1/model/prediction/{id}`），因此共用同一个请求档案
/// （`atlascloud_video_v1`）。
fn atlascloud_kling_video_operation_schema() -> Value {
    let mut request = Map::new();
    request.insert("path".into(), json!(ATLASCLOUD_GENERATE_VIDEO_PATH));
    request.insert("encoding".into(), json!("json"));
    request.insert("parameterContainer".into(), json!("root"));
    request.insert("observePath".into(), json!(ATLASCLOUD_PREDICTION_OBSERVE_PATH));
    // 参考图走顶层 `reference_images` 数组，参考视频走 `reference_videos`；
    // 本地参考图编码为 data URI，本地参考视频使用上传返回的 HTTPS URL。
    request.insert("mediaEncoding".into(), json!("atlascloud_kling_video_inputs"));
    request.insert("mediaField".into(), json!("reference_images"));
    request.insert("videoField".into(), json!("reference_videos"));
    json!({
        "resultType": "video",
        "requestProfileId": ATLASCLOUD_VIDEO_PROFILE,
        "profileVersion": 1,
        "request": request,
        "parameters": atlascloud_kling_video_parameters()
    })
}

/// Atlas Cloud 连接上的视频家族整条改写成 Atlas 视频契约。
///
/// 平台上的视频家族**各自一份契约**（提交端点相同，参数表与媒体字段不同），
/// 因此这里按成员分发，而不是共用一份请求体：
///
/// - `vidu/q4-preview/reference-to-video`（Vidu Q4）：`reference_images` +
///   `reference_audios`，参数是 `duration` / `aspect_ratio` / `resolution` /
///   `generate_audio` / `seed`；
/// - `kwaivgi/kling-v4.0/reference-to-video`（Kling 4.0）：`reference_images` +
///   `reference_videos` + 首帧 `image` + 尾帧 `last_image`，参数是 `duration` /
///   `aspect_ratio` / `resolution`。
///
/// 家族前缀命中但本站没有登记契约的成员：视频槽位整条移除——留着它就是一份
/// 指向 `/v1/video/generations` 的通用契约（Atlas 上没有这个端点），会把
/// 付费请求发到不存在的路径上。删掉之后绑定会按最终契约把视频能力一起去掉，
/// 界面也会明说「该模型不支持」。
///
/// **非 Atlas 视频家族的模型不动**：Atlas 连接上的图片成员由
/// `apply_image_dialect` 单独改写，这里不能越权删它们的图片槽位。
fn apply_atlascloud_video_dialect(schema: &mut Value, identity: &str) -> bool {
    let replacement = if identity == ATLASCLOUD_KLING_VIDEO_MODEL {
        Some(atlascloud_kling_video_operation_schema())
    } else if identity == ATLASCLOUD_VIDU_VIDEO_MODEL {
        Some(atlascloud_vidu_video_operation_schema())
    } else {
        None
    };
    let Some(replacement) = replacement else {
        if !identity.starts_with(ATLASCLOUD_VIDU_VIDEO_PREFIX)
            && !identity.starts_with(ATLASCLOUD_KLING_VIDEO_PREFIX)
        {
            return false;
        }
        return schema
            .as_object_mut()
            .and_then(|map| map.remove(GenerationOperation::VideoGeneration.as_str()))
            .is_some();
    };
    let mut changed = false;
    if let Some(slot) = schema.get_mut(GenerationOperation::VideoGeneration.as_str()) {
        if *slot != replacement {
            *slot = replacement;
            changed = true;
        }
    }
    // 该成员没有图片形态：文生图与图生图槽位整条移除，避免留下一份指向
    // `/v1/images/generations` 的通用契约（Atlas 上不存在这个端点）。
    //
    // **视频槽位不存在时也要移除图片槽位**（用户在设置界面把视频生成关掉、只留了
    // 图片能力）：留着通用契约就是把付费请求发到不存在的路径上。删掉之后绑定会按
    // 最终契约把图片能力一起去掉，界面也会明说「该模型不支持」。
    if let Some(map) = schema.as_object_mut() {
        for operation in [
            GenerationOperation::TextToImage,
            GenerationOperation::ImageToImage,
        ] {
            if map.remove(operation.as_str()).is_some() {
                changed = true;
            }
        }
    }
    changed
}

/// 旧版 GPT Image 使用的尺寸预设，支持自定义尺寸的线路也保留这些快捷值。
fn gpt_image_size_parameter() -> Value {
    json!({
        "type": "string",
        "label": "尺寸",
        "default": "auto",
        "enum": ["auto", "1024x1024", "1536x1024", "1024x1536"]
    })
}

/// GPT-Image 契约的质量参数：接口文档规定只接受 `auto/high/medium/low`。
fn gpt_image_quality_parameter() -> Value {
    json!({
        "type": "string",
        "label": "质量",
        "default": "auto",
        "enum": ["auto", "high", "medium", "low"]
    })
}

/// GPT-Image 契约的生成数量参数：图片生成与图片编辑接口均声明 `n`，取值范围 1~10，默认 1。
fn gpt_image_count_parameter() -> Value {
    json!({
        "type": "integer",
        "label": "生成数量",
        "default": 1,
        "minimum": 1,
        "maximum": 10
    })
}

/// dall-e 系 OpenAI Images 契约（`/v1/images/generations`）的返回格式参数：`url` 返回
/// 可下载的链接，`b64_json` 把图片内联在响应里。
///
/// 默认 `b64_json`：`url` 需要客户端再对供应商返回的存储地址发第二次请求，而该地址
/// 与生成接口的域名往往不同（上游自有存储/CDN）。当这台机器连得上生成接口却连不上
/// 那个存储域名时，生成成功但结果永远保存不下来；内联 Base64 不引入第二次连接。
/// 兼容性由「下载失败回退 Base64」与用户可改的「返回格式」参数共同兜底：供应商若
/// 忽略该字段仍返回链接，保存阶段会照旧下载。
///
/// **只属于 dall-e 契约**：gpt-image 系列不接受该键（见文生图默认契约里的注释），
/// Seedream 有自己从文档抄来的同名字段（`seedream_text_to_image_parameters`）。
fn openai_image_response_format_parameter() -> Value {
    json!({
        "type": "string",
        "label": "返回格式",
        "default": "b64_json",
        "enum": ["url", "b64_json"],
        "order": 3
    })
}

/// Gemini 图片生成契约的尺寸参数：接口只接受画幅比例（非像素尺寸），默认 `1:1`。
fn gemini_image_size_parameter() -> Value {
    json!({
        "type": "string",
        "label": "尺寸",
        "default": "1:1",
        "enum": ["1:1", "16:9", "9:16", "4:3", "3:4", "3:2", "2:3"]
    })
}

/// 尚未加入 `n` 参数的早期 GPT Image 文生图默认参数（加入 `n` 前的形状），
/// 用于识别需要迁移到当前契约的已保存定义。
fn gpt_image_text_to_image_parameters_before_n() -> Value {
    json!({
        "size": gpt_image_size_parameter(),
        "quality": gpt_image_quality_parameter()
    })
}

/// 曾把「返回格式」声明为默认 `b64_json` 的 GPT Image 文生图默认参数（本次修正前的
/// 形状），用于识别需要剔除 `response_format` 键的已保存定义。
///
/// 2026-09-15 真机实测：moyu 网关对 `gpt-image-2` 回
/// HTTP 400 `Unknown parameter: 'response_format'`（`code=unknown_parameter`）。
/// `response_format` 只属于 dall-e 系列契约，gpt-image 系列不接受该键，且其结果恒为
/// 内联 Base64，因此当前契约不再声明它。
fn gpt_image_text_to_image_parameters_with_response_format() -> Value {
    json!({
        "size": gpt_image_size_parameter(),
        "quality": gpt_image_quality_parameter(),
        "n": gpt_image_count_parameter(),
        "response_format": openai_image_response_format_parameter()
    })
}

fn default_operation_schema(model_id: &str, operation: GenerationOperation) -> Value {
    if is_gpt_image_25_model(model_id) && matches!(operation, GenerationOperation::TextToImage | GenerationOperation::ImageToImage) {
        return gpt_image_25_operation_schema(operation);
    }
    if is_nano_banana_21_model(model_id) && matches!(operation, GenerationOperation::TextToImage | GenerationOperation::ImageToImage) {
        return nano_banana_21_operation_schema();
    }
    match operation {
        GenerationOperation::SpeechGeneration => speech_operation_schema(model_id),
        GenerationOperation::TextGeneration => {
            let profile = text_request_profile(model_id);
            // 对话端点按 OpenAI 兼容网关声明；方舟连接由 `apply_request_dialect`
            // 改写成原生 `/chat/completions`（两条路径在方舟的 `/api/v3` Base URL 上
            // 也归一到同一地址）。
            let (path, parameter_container) = match profile {
                "anthropic_messages_v1" => ("/v1/messages", "root"),
                "gemini_generate_content_v1" => ("/v1beta/models/{model}:generateContent", "root"),
                _ => ("/v1/chat/completions", "root"),
            };
            json!({
                "resultType": "text",
                "requestProfileId": profile,
                "profileVersion": 1,
                "request": {
                    "path": path,
                    "encoding": "json",
                    "parameterContainer": parameter_container
                },
                "parameters": {}
            })
        }
        GenerationOperation::TextToImage => {
            if is_async_image_task_model(model_id) {
                return json!({
                    "resultType": "image",
                    "requestProfileId": "openai_image_tasks_v1",
                    "profileVersion": 1,
                    "request": {
                        "path": "/v1/images/generations",
                        "encoding": "json",
                        "parameterContainer": "root",
                        "observePath": "/v1/images/tasks/{task_id}"
                    },
                    "parameters": async_image_task_parameters()
                });
            }
            // Doubao Seedream 契约按版本生成：Pro 支持 1K/1.5K/2K 和自定义尺寸；
            // 其他版本保留现有网关基础参数，
            // 并支持 watermark 与按版本区分的组图/提示词优化/联网搜索/输出格式参数。
            if is_seedream_image_model(model_id) {
                let version = seedream_image_version(model_id);
                let mut parameters = match version { Some("5.5") => seedream_55_image_parameters(false), Some("5.0-pro") => seedream_pro_image_parameters(false), _ => seedream_text_to_image_parameters() };
                if !matches!(version, Some("5.5" | "5.0-pro")) && let Some(parameters_object) = parameters.as_object_mut() {
                    seedream_append_version_parameters(parameters_object, version, false);
                }
                // 文生图端点按 OpenAI 兼容网关声明；方舟连接由
                // `apply_request_dialect` 改写成原生 `/images/generations`。
                return json!({
                    "resultType": "image",
                    "requestProfileId": "moyu_seedream_image_v1",
                    "profileVersion": 1,
                    "request": {
                        "path": "/v1/images/generations",
                        "encoding": "json",
                        "parameterContainer": "root"
                    },
                    "parameters": parameters
                });
            }
            // Gemini 图片生成契约：`size` 只接受画幅比例（1:1/16:9/…），不声明
            // `quality`；上游忽略 `n`（一次只返回一张），因此不声明生成数量参数。
            if is_gemini_image_model(model_id) {
                let mut parameters = Map::new();
                parameters.insert("size".into(), gemini_image_size_parameter());
                return json!({
                    "resultType": "image",
                    "requestProfileId": "openai_images_v1",
                    "profileVersion": 1,
                    "request": {
                        "path": "/v1/images/generations",
                        "encoding": "json",
                        "parameterContainer": "root"
                    },
                    "parameters": parameters
                });
            }
            // gpt-image 系列（gpt-image-1/1.5/2 …）遵循 GPT Image 契约：
            // quality 只接受 auto/high/medium/low，size 只接受 auto 与三种标准尺寸；
            // 其余模型沿用 dall-e 时代的通用契约（standard/hd）。
            let gpt_image = model_id.to_ascii_lowercase().contains("gpt-image");
            let (size_default, size_enum) = if gpt_image {
                (
                    "auto",
                    json!(["auto", "1024x1024", "1536x1024", "1024x1536"]),
                )
            } else {
                (
                    "1024x1024",
                    json!([
                        "256x256",
                        "512x512",
                        "1024x1024",
                        "1536x1024",
                        "1024x1536",
                        "1792x1024",
                        "1024x1792"
                    ]),
                )
            };
            let (quality_default, quality_enum) = if gpt_image {
                ("auto", json!(["auto", "high", "medium", "low"]))
            } else {
                ("standard", json!(["hd", "standard"]))
            };
            let mut parameters = Map::new();
            parameters.insert(
                "size".into(),
                json!({
                    "type": "string",
                    "label": "尺寸",
                    "default": size_default,
                    "enum": size_enum
                }),
            );
            parameters.insert(
                "quality".into(),
                json!({
                    "type": "string",
                    "label": "质量",
                    "default": quality_default,
                    "enum": quality_enum
                }),
            );
            // GPT Image 契约的图片生成接口还声明生成数量 `n`（1~10，默认 1）。
            if gpt_image {
                parameters.insert("n".into(), gpt_image_count_parameter());
            } else {
                // 返回格式只属于 dall-e 系列：gpt-image 系列既不接受该键（供应商以
                // HTTP 400 unknown_parameter 拒绝），结果也恒为内联 Base64，声明它
                // 只会让整次生成失败，因此不给 gpt-image 声明。
                parameters.insert(
                    "response_format".into(),
                    openai_image_response_format_parameter(),
                );
            }
            json!({
                "resultType": "image",
                "requestProfileId": "openai_images_v1",
                "profileVersion": 1,
                "request": {
                    "path": "/v1/images/generations",
                    "encoding": "json",
                    "parameterContainer": "root"
                },
                "parameters": parameters
            })
        }
        GenerationOperation::ImageToImage => {
            // Seedream 图生图契约（moyu 聚合平台）：不走 multipart edits 接口，
            // 而是 JSON `POST /v1/images/generations`，参考图通过顶层 `image`
            // 字段传 URL（文档示例 `"image":"https://…"`）；参数容器为 root。
            // 基础参数与文生图一致，5.0 pro 额外支持透明背景与图层拆分。
            if is_seedream_image_model(model_id) {
                let version = seedream_image_version(model_id);
                let mut parameters = match version { Some("5.5") => seedream_55_image_parameters(true), Some("5.0-pro") => seedream_pro_image_parameters(true), _ => seedream_text_to_image_parameters() };
                if !matches!(version, Some("5.5" | "5.0-pro")) && let Some(parameters_object) = parameters.as_object_mut() {
                    seedream_append_version_parameters(parameters_object, version, true);
                }
                return json!({
                    "resultType": "image",
                    "requestProfileId": "moyu_seedream_image_v1",
                    "profileVersion": 1,
                    "request": {
                        "path": "/v1/images/generations",
                        "encoding": "json",
                        "parameterContainer": "root",
                        "mediaEncoding": "seedream_image_urls",
                        "mediaField": "image"
                    },
                    "parameters": parameters
                });
            }
            // Gemini 图生图契约（https://doc.moyu.info/9280683m0.md）：与文生图
            // 一致走 OpenAI Images API JSON `POST /v1/images/generations`，参考图
            // 通过顶层 `image` 字段传 data URI（`data:<mime>;base64,<DATA>`，带前缀；
            // 文档示例单张为字符串，多张保持输入顺序为数组），不走 multipart edits
            // 接口。参数容器为 root；`size` 使用画幅比例（与 Gemini 原生格式的
            // `imageConfig.aspectRatio` 同义），不声明 `quality`，且接口忽略 `n`
            // （一次只返回一张，多张由业务侧拆分任务）。
            if is_gemini_image_model(model_id) {
                let mut parameters = Map::new();
                parameters.insert("size".into(), gemini_image_size_parameter());
                return json!({
                    "resultType": "image",
                    "requestProfileId": "openai_images_v1",
                    "profileVersion": 1,
                    "request": {
                        "path": "/v1/images/generations",
                        "encoding": "json",
                        "parameterContainer": "root",
                        "mediaEncoding": "gemini_image_data_uri",
                        "mediaField": "image"
                    },
                    "parameters": parameters
                });
            }
            // GPT-Image 契约的图片编辑接口（multipart）同样声明 `n`/`size`/`quality`；
            // 其余模型沿用旧契约（只有 model/image[]/prompt）。
            let gpt_image = model_id.to_ascii_lowercase().contains("gpt-image");
            let mut parameters = Map::new();
            if gpt_image {
                parameters.insert("size".into(), gpt_image_size_parameter());
                parameters.insert("quality".into(), gpt_image_quality_parameter());
                parameters.insert("n".into(), gpt_image_count_parameter());
            }
            json!({
                "resultType": "image",
                "requestProfileId": "openai_image_edits_v1",
                "profileVersion": 1,
                "request": {
                    "path": "/v1/images/edits",
                    "encoding": "multipart",
                    "parameterContainer": "multipart"
                },
                "parameters": parameters
            })
        }
        GenerationOperation::VideoGeneration => {
            let identity = model_id.to_ascii_lowercase();
            if is_moyu_kling_v4_model(model_id) {
                return moyu_kling_v4_operation_schema(model_id);
            }
            if let Some(schema) = pixverse_video_operation_schema(model_id) {
                return schema;
            }
            if let Some(schema) = sp25_per_use_video_operation_schema(model_id) {
                return schema;
            }
            // Seedance 2.5 RD 网关：顶层 `duration`/`ratio`/`resolution` 与顶层媒体数组。
            // 模型 ID 含 `seedance-2.5` 子串，必须排在通用 Seedance 2.5 分支之前，
            // 否则会被当成魔芋 metadata 契约。
            if let Some(schema) = rd_video_operation_schema(model_id) {
                return schema;
            }
            let vidu = is_vidu_video_model(&identity);
            if vidu {
                // Vidu 系列（魔芋AI 聚合平台）：请求体为顶层字段，`model`/`prompt`/
                // `resolution`/`aspect_ratio`/`duration`/`seed`/`watermark` 均放顶层，
                // `images` 为图生/首尾帧/参考图输入 URL/Base64 数组（1 张=图生、
                // 2 张=首尾帧、≥3 张=参考图，数量自动判定生成模式），
                // `movement_amplitude`/`style`/`audio`/`audio_type`/`off_peak`/`bgm`
                // 等高级参数放入 `metadata` 对象透传。
                // 分辨率受模型白名单前置校验：vidu2.0=360p/720p/1080p、
                // viduq1=仅 1080p、viduq3-pro/viduq3-turbo=540p/720p/1080p。
                // 轮询结果使用 `/v1/videos/{task_id}`（observePath）。
                let default_resolution = if identity.contains("viduq1") {
                    "1080p"
                } else {
                    "720p"
                };
                let resolutions = if identity.contains("vidu2.0") {
                    json!(["360p", "720p", "1080p"])
                } else if identity.contains("viduq1") {
                    json!(["1080p"])
                } else {
                    // viduq3-pro / viduq3-turbo
                    json!(["540p", "720p", "1080p"])
                };
                let durations = (1..=16).map(Value::from).collect::<Vec<_>>();
                return json!({
                    "resultType": "video",
                    "requestProfileId": "moyu_vidu_video_v1",
                    "profileVersion": 1,
                    "request": {
                        "path": "/v1/video/generations",
                        "encoding": "json",
                        "parameterContainer": "root",
                        "mediaEncoding": "vidu_image_urls",
                        "mediaField": "images",
                        "metadataField": "metadata",
                        "observePath": "/v1/videos/{task_id}"
                    },
                    "parameters": {
                        "resolution": {
                            "type": "string",
                            "label": "分辨率",
                            "default": default_resolution,
                            "enum": resolutions,
                            "order": 0
                        },
                        "aspect_ratio": {
                            "type": "string",
                            "label": "画幅",
                            "default": "16:9",
                            "enum": ["16:9", "9:16", "1:1", "3:4", "4:3"],
                            "order": 1
                        },
                        "duration": {
                            "type": "integer",
                            "label": "时长",
                            "default": 5,
                            "enum": durations,
                            "order": 2
                        },
                        "seed": {
                            "type": "integer",
                            "label": "随机种子",
                            "optional": true,
                            "minimum": -1,
                            "maximum": 4294967295i64,
                            "order": 3
                        },
                        "watermark": {
                            "type": "boolean",
                            "label": "添加水印",
                            "default": false,
                            "order": 4
                        },
                        "movement_amplitude": {
                            "type": "string",
                            "label": "运动幅度",
                            "default": "auto",
                            "enum": ["auto", "small", "medium", "large"],
                            "requestLocation": "metadata",
                            "order": 5
                        },
                        "style": {
                            "type": "string",
                            "label": "风格",
                            "default": "general",
                            "enum": ["general", "anime"],
                            "requestLocation": "metadata",
                            "order": 6
                        },
                        "audio": {
                            "type": "boolean",
                            "label": "生成音频",
                            "default": true,
                            "requestLocation": "metadata",
                            "order": 7
                        },
                        "audio_type": {
                            "type": "string",
                            "label": "音频类型",
                            "optional": true,
                            "requestLocation": "metadata",
                            "order": 8
                        },
                        "off_peak": {
                            "type": "boolean",
                            "label": "闲时模式",
                            "default": false,
                            "requestLocation": "metadata",
                            "order": 9
                        },
                        "bgm": {
                            "type": "boolean",
                            "label": "背景音乐",
                            "default": false,
                            "requestLocation": "metadata",
                            "order": 10
                        }
                    }
                });
            }
            if is_minimax_h3_video_model(&identity) {
                let standard_resolution = minimax_h3_uses_standard_resolution(&identity);
                // MiniMax-H3（魔芋平台新一代视频生成模型）：请求体为顶层字段，
                // `model`/`prompt`/`duration`/`resolution`/`ratio`/`aigc_watermark`
                // 均放顶层；媒体通过 `metadata` 传入：`first_frame_image`（首帧，
                // ≤1）、`last_frame_image`（尾帧，≤1）、`reference_images`（参考图
                // 数组，≤9）、`reference_videos`（参考视频数组，≤3）、
                // `reference_audios`（参考音频数组，≤3）。
                // `metadata.task_type` 区分任务类型：generation（文生/图生/参考
                // 生成，默认）、regeneration（768P→2K 再生成，连接的源视频作为
                // `base_video_url`，输出时长由源视频决定，不发送 duration）。
                // 轮询使用默认 `GET /v1/video/generations/{task_id}`。
                return json!({
                    "resultType": "video",
                    "requestProfileId": "moyu_minimax_h3_video_v1",
                    "profileVersion": 1,
                    "request": {
                        "path": "/v1/video/generations",
                        "encoding": "json",
                        "parameterContainer": "root",
                        "mediaEncoding": "minimax_h3_media",
                        "metadataField": "metadata"
                    },
                    "parameters": {
                        "task_type": {
                            "type": "string",
                            "label": "任务类型",
                            "default": "generation",
                            "enum": ["generation", "regeneration", "h3_context_ir"],
                            "requestLocation": "metadata",
                            "order": 0
                        },
                        "resolution": {
                            "type": "string",
                            "label": "分辨率",
                            "default": if standard_resolution { "768P" } else { "2K" },
                            "enum": if standard_resolution { ["480P", "768P"] } else { ["768P", "2K"] },
                            "order": 1
                        },
                        "ratio": {
                            "type": "string",
                            "label": "画幅",
                            "default": "adaptive",
                            "enum": ["adaptive", "21:9", "16:9", "4:3", "1:1", "3:4", "9:16"],
                            "order": 2
                        },
                        "duration": {
                            "type": "integer",
                            "label": "时长",
                            "default": 5,
                            "enum": (4..=15).map(Value::from).collect::<Vec<_>>(),
                            "order": 3
                        },
                        "aigc_watermark": {
                            "type": "boolean",
                            "label": "AIGC水印",
                            "default": false,
                            "order": 4
                        }
                    }
                });
            }
            let veo = is_veo_video_model(&identity);
            if veo {
                // Veo（Google Veo，魔芋AI 代理）：请求体为顶层字段，`resolution`
                // 必填（720p/1080p），1080p 要求 duration 必须为 8；`images` 为图生
                // 视频参考图 URL 数组（只支持公网 http/https URL，不支持 base64）；
                // 其余可选项（negativePrompt/sampleCount/enhancePrompt/seed）放入
                // `metadata` 对象。
                return json!({
                    "resultType": "video",
                    "requestProfileId": "moyu_veo_video_v1",
                    "profileVersion": 1,
                    "request": {
                        "path": "/v1/video/generations",
                        "encoding": "json",
                        "parameterContainer": "root",
                        "mediaEncoding": "veo_image_urls",
                        "mediaField": "images",
                        "metadataField": "metadata"
                    },
                    "parameters": {
                        "resolution": {
                            "type": "string",
                            "label": "分辨率",
                            "default": "720p",
                            "enum": ["720p", "1080p"],
                            "order": 0
                        },
                        "aspect_ratio": {
                            "type": "string",
                            "label": "画幅",
                            "default": "16:9",
                            "enum": ["16:9", "9:16"],
                            "order": 1
                        },
                        "duration": {
                            "type": "integer",
                            "label": "时长",
                            "default": 8,
                            "enum": [4, 6, 8],
                            "order": 2
                        },
                        "negativePrompt": {
                            "type": "string",
                            "label": "反向提示词",
                            "optional": true,
                            "requestLocation": "metadata",
                            "order": 3
                        },
                        "sampleCount": {
                            "type": "integer",
                            "label": "单次生成数",
                            "default": 1,
                            "minimum": 1,
                            "maximum": 4,
                            "requestLocation": "metadata",
                            "order": 4
                        },
                        "enhancePrompt": {
                            "type": "boolean",
                            "label": "提示词优化",
                            "default": true,
                            "requestLocation": "metadata",
                            "order": 5
                        },
                        "seed": {
                            "type": "integer",
                            "label": "随机种子",
                            "optional": true,
                            "minimum": 0,
                            "maximum": 4294967295i64,
                            "requestLocation": "metadata",
                            "order": 6
                        }
                    }
                });
            }
            let wan_30 = is_wan_30_video_model(&identity);
            if wan_30 {
                let mut durations = vec![json!(-1)];
                durations.extend((2..=30).map(Value::from));
                return json!({
                    "resultType": "video",
                    "requestProfileId": "moyu_wan3_video_v1",
                    "profileVersion": 1,
                    "request": {
                        "path": "/v1/video/generations",
                        "encoding": "json",
                        "parameterContainer": "root",
                        "mediaEncoding": "wan_media_array",
                        "mediaField": "media",
                        "promptMode": "prompt_or_media"
                    },
                    "parameters": {
                        "resolution": {
                            "type": "string",
                            "label": "分辨率",
                            "default": "1080P",
                            "enum": ["480P", "720P", "1080P"],
                            "order": 0
                        },
                        "ratio": {
                            "type": "string",
                            "label": "画幅",
                            "default": "adaptive",
                            "enum": ["adaptive", "16:9", "4:3", "1:1", "3:4", "9:16"],
                            "order": 1
                        },
                        "duration": {
                            "type": "integer",
                            "label": "时长",
                            "default": 5,
                            "enum": durations,
                            "order": 2
                        },
                        "seed": {
                            "type": "integer",
                            "label": "随机种子",
                            "optional": true,
                            "minimum": 0,
                            "maximum": 2147483647,
                            "order": 3
                        },
                        "watermark": {
                            "type": "boolean",
                            "label": "添加水印",
                            "default": false,
                            "order": 4
                        }
                    }
                });
            }
            let seedance_25 = is_seedance_25_video_model(&identity);
            let seedance_20 = is_seedance_20_video_model(&identity);
            let dreamina = is_dreamina_seedance_video_model(&identity);
            let fast_or_mini = identity.contains("fast") || identity.contains("mini") || identity.contains("flash");
            let durations = if seedance_25 {
                let mut values = vec![json!(-1)];
                values.extend((4..=30).map(Value::from));
                Value::Array(values)
            } else if seedance_20 {
                let mut values = vec![json!(-1)];
                values.extend((4..=15).map(Value::from));
                Value::Array(values)
            } else {
                Value::Array(Vec::new())
            };
            // Seedance 2.6：标准版 720p/1080p/4k，Flash 480p/720p/1080p。
            // 2.6 必须先于通用的 Flash/Dreamina 分支判定，否则会被压成两档。
            let resolutions = if is_seedance_26_video_model(&identity) {
                if fast_or_mini {
                    json!(["480p", "720p", "1080p"])
                } else {
                    json!(["720p", "1080p", "4k"])
                }
            } else if dreamina || (seedance_25 && fast_or_mini) {
                json!(["720p", "480p"])
            } else if is_seedance_draft_video_model(model_id) {
                json!(["720p", "480p", "1080p", "4k"])
            } else if seedance_25 {
                json!(["720p", "480p", "1080p"])
            } else if seedance_20 {
                if fast_or_mini { json!(["720p", "480p"]) } else { json!(["720p", "480p", "1080p", "4k"]) }
            } else {
                Value::Array(Vec::new())
            };
            let mut parameters = Map::new();
            if seedance_20 || seedance_25 {
                parameters.insert(
                    "ratio".into(),
                    json!({
                        "type": "string",
                        "label": "画幅",
                        "default": "adaptive",
                        "enum": ["16:9", "4:3", "1:1", "3:4", "9:16", "21:9", "adaptive"]
                    }),
                );
                parameters.insert(
                    "resolution".into(),
                    json!({ "type": "string", "label": "分辨率", "default": "720p", "enum": resolutions }),
                );
                parameters.insert(
                    "duration".into(),
                    json!({ "type": "integer", "label": "时长", "default": if seedance_25 { -1 } else { 5 }, "enum": durations }),
                );
                parameters.insert(
                    "generate_audio".into(),
                    json!({ "type": "boolean", "label": "生成音频", "default": true }),
                );
            }
            // 联网搜索：Seedance 2.0 标准版，以及全部 Seedance 2.5（国内与海外）均支持，
            // 仅在无媒体输入的文生视频场景启用。
            if seedance_20 || seedance_25 {
                parameters.insert(
                    "web_search".into(),
                    json!({
                        "type": "boolean",
                        "label": "联网搜索",
                        "default": false,
                        "requiresNoMedia": true,
                        "requestField": "tools",
                        "transform": "web_search_tool"
                    }),
                );
            }
            if seedance_25 {
                parameters.insert(
                    "output_format".into(),
                    json!({ "type": "string", "label": "输出格式", "default": "mp4", "enum": ["mp4", "mov"] }),
                );
                if dreamina {
                    parameters.insert(
                        "priority".into(),
                        json!({
                            "type": "integer",
                            "label": "执行优先级",
                            "default": 0,
                            "minimum": 0,
                            "maximum": 9
                        }),
                    );
                } else {
                    parameters.insert(
                        "omni_reference_task_type".into(),
                        json!({
                            "type": "string",
                            "label": "任务类型",
                            "default": "auto",
                            "enum": ["auto", "reference", "edit", "extend"]
                        }),
                    );
                }
            }
            if is_seedance_26_video_model(&identity) {
                parameters.insert(
                    "return_last_frame".into(),
                    json!({ "type": "boolean", "label": "返回尾帧", "default": false }),
                );
            }
            // 视频提交端点按 OpenAI 兼容网关声明（`/v1/video/generations` +
            // `metadata` 容器）；方舟连接由 `apply_request_dialect` 改写成原生
            // `/contents/generations/tasks`（参数平铺在根级）。端点属于供应商连接，
            // 不随模型名变化。
            json!({
                "resultType": "video",
                "requestProfileId": "moyu_video_metadata_v1",
                "profileVersion": 1,
                "request": {
                    "path": "/v1/video/generations",
                    "encoding": "json",
                    "parameterContainer": "metadata"
                },
                "parameters": parameters
            })
        }
    }
}

/// 把早期 PixVerse 通用 metadata/content 视频合同刷新为明确的顶层参数与
/// 图片 URL/img_id 数组合同。保留扩展参数定义与供应商标记；已经具备当前档案
/// 时保持原样，避免覆盖保存后的自定义参数与端点。
pub fn refresh_pixverse_video_defaults(schema: &mut Value, model_id: &str) -> bool {
    let Some(mut replacement) = pixverse_video_operation_schema(model_id) else {
        return false;
    };
    let Some(operation) = operation_object_mut(schema, GenerationOperation::VideoGeneration) else {
        return false;
    };
    let has_current_profile = operation.get("requestProfileId").and_then(Value::as_str)
        == Some(GatewayProfile::PixVerse.profile_id())
        && operation
            .get("request")
            .and_then(|request| request.get("mediaEncoding"))
            .and_then(Value::as_str)
            == Some("pixverse_image_inputs");
    if has_current_profile {
        // 当前档案允许供应商调整已有参数；补齐目录只声明扩展参数时缺失的
        // 基础能力即可，不覆盖当前档案的参数定义和自定义请求路径。
        let Some(canonical_parameters) = replacement.get("parameters").and_then(Value::as_object)
        else {
            return false;
        };
        let Some(parameters) = operation
            .get_mut("parameters")
            .and_then(Value::as_object_mut)
        else {
            operation.insert("parameters".into(), json!(canonical_parameters));
            return true;
        };
        let mut changed = false;
        for (key, value) in canonical_parameters {
            if !parameters.contains_key(key) {
                parameters.insert(key.clone(), value.clone());
                changed = true;
            }
        }
        // Expand only our old built-in action list; keep actual provider customizations.
        if let Some(action) = parameters.get_mut("action").and_then(Value::as_object_mut)
            && action.get("enum") == Some(&json!(["text", "img", "fusion"]))
        {
            action.insert(
                "enum".into(),
                canonical_parameters["action"]["enum"].clone(),
            );
            changed = true;
        }
        if let Some(options) = parameters.get_mut("action").and_then(|action| action.get_mut("enum")).and_then(Value::as_array_mut) {
            let count = options.len();
            options.retain(|action| action.as_str().is_some_and(|action|
                super::canvas_model_capabilities::pixverse_action_restriction(model_id, action).is_none()));
            changed |= options.len() != count;
        }
        return changed;
    }
    if let Some(provided_parameters) = operation.get("parameters").and_then(Value::as_object)
        && let Some(target_parameters) = replacement
            .get_mut("parameters")
            .and_then(Value::as_object_mut)
    {
        for (key, value) in provided_parameters {
            target_parameters
                .entry(key.clone())
                .or_insert_with(|| value.clone());
        }
    }
    let mut replacement = replacement.as_object().cloned().unwrap_or_default();
    for (key, value) in operation.iter() {
        if !matches!(
            key.as_str(),
            "parameters" | "request" | "requestProfileId" | "profileVersion" | "resultType"
        ) {
            replacement.insert(key.clone(), value.clone());
        }
    }
    if *operation == replacement {
        return false;
    }
    *operation = replacement;
    true
}

/// 按次系列只允许其文档列出的请求字段。旧的通用 Seedance 档案即使带有非空
/// 参数也必须替换，否则会把 `metadata`、首尾帧或生成音频等无效字段带入请求。
fn refresh_sp25_per_use_video_defaults(schema: &mut Value, model_id: &str) -> bool {
    let Some(replacement) = sp25_per_use_video_operation_schema(model_id) else {
        return false;
    };
    let Some(operation) = schema.get_mut(GenerationOperation::VideoGeneration.as_str()) else {
        return false;
    };
    if *operation == replacement {
        return false;
    }
    *operation = replacement;
    true
}

/// 把早期版本已经保存的 Wan 3.0 通用视频档案升级为 Wan 专用协议。
///
/// 旧档案把 `parameters: {}` 当成供应商的权威声明，因而覆盖了后来新增的
/// Wan 默认参数；同时仍使用 Seedance 的 `metadata.content` 请求协议。这里只对
/// 明确的 Wan 3.0 模型身份执行升级，其他模型显式声明的空参数仍保持权威。
pub fn refresh_wan_30_video_defaults(schema: &mut Value, model_id: &str) -> bool {
    if !is_wan_30_video_model(model_id) {
        return false;
    }
    let Some(operation) = schema
        .get_mut(GenerationOperation::VideoGeneration.as_str())
        .and_then(Value::as_object_mut)
    else {
        return false;
    };
    let parameters_are_empty = operation
        .get("parameters")
        .and_then(Value::as_object)
        .is_none_or(Map::is_empty);
    let request = operation.get("request").and_then(Value::as_object);
    let has_wan_profile = operation.get("requestProfileId").and_then(Value::as_str)
        == Some("moyu_wan3_video_v1")
        && request
            .and_then(|request| request.get("mediaEncoding"))
            .and_then(Value::as_str)
            == Some("wan_media_array")
        && request
            .and_then(|request| request.get("parameterContainer"))
            .and_then(Value::as_str)
            == Some("root");
    if !parameters_are_empty && has_wan_profile {
        return false;
    }

    let mut replacement = default_operation_schema(model_id, GenerationOperation::VideoGeneration)
        .as_object()
        .cloned()
        .unwrap_or_default();
    // 若供应商曾声明非空的扩展参数，保留它们；Wan 的五个规范参数和请求协议
    // 仍由当前版本档案提供。
    if let Some(provided_parameters) = operation.get("parameters").and_then(Value::as_object)
        && !provided_parameters.is_empty()
        && let Some(target_parameters) = replacement
            .get_mut("parameters")
            .and_then(Value::as_object_mut)
    {
        for (key, value) in provided_parameters {
            target_parameters
                .entry(key.clone())
                .or_insert_with(|| value.clone());
        }
    }
    for (key, value) in operation.iter() {
        if !matches!(
            key.as_str(),
            "parameters" | "request" | "requestProfileId" | "profileVersion" | "resultType"
        ) {
            replacement.insert(key.clone(), value.clone());
        }
    }
    *operation = replacement;
    true
}

/// 把旧版本为海外 Dreamina Seedance 模型保存的空视频参数档案升级为当前协议。
///
/// 海外模型 ID 使用 `seedance-2.0` / `seedance-2.5` 点号版本；旧版本只识别
/// 国内模型的 `seedance-2-0` / `seedance-2-5` 连字符版本，因此虽然能判断为
/// 视频模型，却会把 `parameters: {}` 持久化。只修复明确的 Dreamina 模型和空参数，
/// 避免覆盖供应商下发的非空自定义字段。
pub fn refresh_dreamina_seedance_video_defaults(schema: &mut Value, model_id: &str) -> bool {
    if !is_dreamina_seedance_video_model(model_id)
        || (!is_seedance_20_video_model(model_id) && !is_seedance_25_video_model(model_id))
    {
        return false;
    }
    let Some(operation) = schema
        .get_mut(GenerationOperation::VideoGeneration.as_str())
        .and_then(Value::as_object_mut)
    else {
        return false;
    };
    if !operation
        .get("parameters")
        .and_then(Value::as_object)
        .is_none_or(Map::is_empty)
    {
        return false;
    }

    let mut replacement = default_operation_schema(model_id, GenerationOperation::VideoGeneration)
        .as_object()
        .cloned()
        .unwrap_or_default();
    for (key, value) in operation.iter() {
        if !matches!(
            key.as_str(),
            "parameters" | "request" | "requestProfileId" | "profileVersion" | "resultType"
        ) {
            replacement.insert(key.clone(), value.clone());
        }
    }
    *operation = replacement;
    true
}

/// 把历史版本为 Seedance 2.0 系列保存的视频参数档案补上 `duration=-1`（智能时长）。
///
/// Seedance 系列文档将 `duration=-1` 作为通用取值，由模型在有效范围内自主选择
/// 时长；早期版本只对 2.5 暴露了该选项，2.0 已保存的档案需要原位补齐 `-1`，
/// 避免覆盖服务商下发的非空自定义参数。
pub fn refresh_seedance_20_video_defaults(schema: &mut Value, model_id: &str) -> bool {
    if !is_seedance_20_video_model(model_id) {
        return false;
    }
    let Some(operation) = schema
        .get_mut(GenerationOperation::VideoGeneration.as_str())
        .and_then(Value::as_object_mut)
    else {
        return false;
    };
    if !operation
        .get("parameters")
        .and_then(Value::as_object)
        .is_none_or(Map::is_empty)
    {
        let Some(parameters) = operation
            .get_mut("parameters")
            .and_then(Value::as_object_mut)
        else {
            return false;
        };
        let Some(duration) = parameters
            .get_mut("duration")
            .and_then(Value::as_object_mut)
        else {
            return false;
        };
        let Some(values) = duration.get_mut("enum").and_then(Value::as_array_mut) else {
            return false;
        };
        if !values.iter().any(|value| value.as_i64() == Some(-1)) {
            values.insert(0, json!(-1));
            return true;
        }
        return false;
    }

    let mut replacement = default_operation_schema(model_id, GenerationOperation::VideoGeneration)
        .as_object()
        .cloned()
        .unwrap_or_default();
    for (key, value) in operation.iter() {
        if !matches!(
            key.as_str(),
            "parameters" | "request" | "requestProfileId" | "profileVersion" | "resultType"
        ) {
            replacement.insert(key.clone(), value.clone());
        }
    }
    *operation = replacement;
    true
}

/// 把历史版本为国内 Seedance 2.5 模型保存的视频参数档案刷新到当前能力。
///
/// 早期版本因官方文档对 `1080p` 与联网搜索支持前后矛盾，把国内
/// `doubao-seedance-2-5-...` 的分辨率限制为 `480p/720p` 且不提供
/// `web_search`。用户确认该模型在所有官方平台均支持联网搜索与 1080p：
/// - 空参数档案：整体替换为当前默认（与 Wan / Dreamina 的升级一致）；
/// - 非空档案：原位补齐缺失的 `1080p` 分辨率与 `web_search` 定义，
///   不覆盖服务商下发的自定义参数。
pub fn refresh_seedance_25_video_defaults(schema: &mut Value, model_id: &str) -> bool {
    if is_seedance_20_video_model(model_id) && !is_dreamina_seedance_video_model(model_id) {
        let defaults = default_operation_schema(model_id, GenerationOperation::VideoGeneration);
        let Some(parameters) = schema.pointer_mut("/video_generation/parameters").and_then(Value::as_object_mut) else { return false; };
        let mut changed = false;
        // Upgrade known official controls without discarding provider-specific parameters.
        for key in ["resolution", "web_search"] {
            if let Some(definition) = defaults.pointer(&format!("/parameters/{key}"))
                && parameters.get(key) != Some(definition) {
                parameters.insert(key.to_string(), definition.clone());
                changed = true;
            }
        }
        return changed;
    }
    if is_seedance_draft_video_model(model_id)
        && schema
            .pointer("/video_generation/requestProfileId")
            .and_then(Value::as_str)
            == Some(GatewayProfile::SeedanceDraft.profile_id())
    {
        // 该档案由连接方言统一维护（包含直出 1080p），不再走旧国内档案的
        // 额外参数补齐，避免每次打开都产生无意义的重复写入。
        return false;
    }
    // RD 网关模型 ID 含 `seedance-2.5` 子串，但契约完全不同；
    // 其档案由 `refresh_rd_video_defaults` 负责刷新，这里不能把 1080p/联网搜索
    // 等魔芋能力塞进 RD 顶层契约。
    if is_rd_video_model(model_id) {
        return false;
    }
    if !is_seedance_25_video_model(model_id) || is_dreamina_seedance_video_model(model_id) {
        return false;
    }
    let Some(operation) = schema
        .get_mut(GenerationOperation::VideoGeneration.as_str())
        .and_then(Value::as_object_mut)
    else {
        return false;
    };
    if !operation
        .get("parameters")
        .and_then(Value::as_object)
        .is_none_or(Map::is_empty)
    {
        let Some(parameters) = operation
            .get_mut("parameters")
            .and_then(Value::as_object_mut)
        else {
            return false;
        };
        let mut changed = false;
        if is_seedance_26_video_model(model_id) {
            // 2.6 的分辨率档位与 2.5 不同（标准版无 480p、Flash 无 4k），
            // 旧绑定必须换成 2.6 自身档位，不能继续沿用 2.5 的枚举。
            let defaults = default_operation_schema(model_id, GenerationOperation::VideoGeneration);
            for key in ["resolution", "return_last_frame"] {
                if let Some(definition) = defaults.pointer(&format!("/parameters/{key}"))
                    && parameters.get(key) != Some(definition)
                {
                    parameters.insert(key.into(), definition.clone());
                    changed = true;
                }
            }
        } else if is_seedance_25_flash_video_model(model_id) {
            let defaults = default_operation_schema(model_id, GenerationOperation::VideoGeneration);
            let resolution = &defaults["parameters"]["resolution"];
            if parameters.get("resolution") != Some(resolution) {
                parameters.insert("resolution".into(), resolution.clone());
                changed = true;
            }
        } else if let Some(resolution) = parameters
            .get_mut("resolution")
            .and_then(Value::as_object_mut)
            && let Some(values) = resolution.get_mut("enum").and_then(Value::as_array_mut)
            && !model_id.to_ascii_lowercase().contains("flash")
            && !values.iter().any(|value| value == "1080p")
        {
            values.push(json!("1080p"));
            changed = true;
        }
        if !parameters.contains_key("web_search") {
            parameters.insert(
                "web_search".into(),
                json!({
                    "type": "boolean",
                    "label": "联网搜索",
                    "default": false,
                    "requiresNoMedia": true,
                    "requestField": "tools",
                    "transform": "web_search_tool"
                }),
            );
            changed = true;
        }
        return changed;
    }

    let mut replacement = default_operation_schema(model_id, GenerationOperation::VideoGeneration)
        .as_object()
        .cloned()
        .unwrap_or_default();
    for (key, value) in operation.iter() {
        if !matches!(
            key.as_str(),
            "parameters" | "request" | "requestProfileId" | "profileVersion" | "resultType"
        ) {
            replacement.insert(key.clone(), value.clone());
        }
    }
    *operation = replacement;
    true
}

/// 把 RD 网关模型保存的旧视频档案刷新为当前顶层契约。
///
/// RD 模型 ID 含 `seedance-2.5` 子串：在本档案分支存在之前保存的绑定会被
/// 推断成魔芋 metadata 契约，提交时会因字段容器错位被网关拒绝。只要视频
/// 档案不是当前 `rd_video_v1` 档案，就整体替换为按当前档位表生成的规范
/// Schema（与按次系列的档案升级同一原则）。
pub fn refresh_rd_video_defaults(schema: &mut Value, model_id: &str) -> bool {
    if !is_rd_video_model(model_id) {
        return false;
    }
    let Some(operation) = schema
        .get_mut(GenerationOperation::VideoGeneration.as_str())
        .and_then(Value::as_object_mut)
    else {
        return false;
    };
    if operation.get("requestProfileId").and_then(Value::as_str)
        == Some(GatewayProfile::RdVideo.profile_id())
    {
        return false;
    }
    let mut replacement = default_operation_schema(model_id, GenerationOperation::VideoGeneration)
        .as_object()
        .cloned()
        .unwrap_or_default();
    for (key, value) in operation.iter() {
        if !matches!(
            key.as_str(),
            "parameters" | "request" | "requestProfileId" | "profileVersion" | "resultType"
        ) {
            replacement.insert(key.clone(), value.clone());
        }
    }
    *operation = replacement;
    true
}

/// 把旧版本为 Veo 模型保存的空视频参数档案刷新为当前协议。
///
/// Veo 是新增模型家族；若供应商下发或历史档案里出现空 `parameters: {}`，会覆盖
/// 当前版本的顶层参数（resolution/aspect_ratio/duration）与 metadata 可选参数，
/// 导致请求缺少必填的 `resolution` 而被平台拒绝。只修复明确的 Veo 模型与空参数，
/// 避免覆盖供应商下发的非空自定义字段。
pub fn refresh_veo_video_defaults(schema: &mut Value, model_id: &str) -> bool {
    if !is_veo_video_model(model_id) {
        return false;
    }
    let Some(operation) = schema
        .get_mut(GenerationOperation::VideoGeneration.as_str())
        .and_then(Value::as_object_mut)
    else {
        return false;
    };
    if !operation
        .get("parameters")
        .and_then(Value::as_object)
        .is_none_or(Map::is_empty)
    {
        return false;
    }

    let mut replacement = default_operation_schema(model_id, GenerationOperation::VideoGeneration)
        .as_object()
        .cloned()
        .unwrap_or_default();
    for (key, value) in operation.iter() {
        if !matches!(
            key.as_str(),
            "parameters" | "request" | "requestProfileId" | "profileVersion" | "resultType"
        ) {
            replacement.insert(key.clone(), value.clone());
        }
    }
    *operation = replacement;
    true
}

/// 把旧版本为 Vidu 模型保存的空视频参数档案刷新为当前协议。
///
/// Vidu 是新增模型家族；若供应商下发或历史档案里出现空 `parameters: {}`，会覆盖
/// 当前版本的顶层参数（resolution/aspect_ratio/duration/seed/watermark）与
/// metadata 高级参数，导致请求缺少模型能力白名单而可能被平台拒绝。只修复明确的
/// Vidu 模型与空参数，避免覆盖供应商下发的非空自定义字段。
pub fn refresh_vidu_video_defaults(schema: &mut Value, model_id: &str) -> bool {
    if !is_vidu_video_model(model_id) {
        return false;
    }
    let Some(operation) = schema
        .get_mut(GenerationOperation::VideoGeneration.as_str())
        .and_then(Value::as_object_mut)
    else {
        return false;
    };
    if !operation
        .get("parameters")
        .and_then(Value::as_object)
        .is_none_or(Map::is_empty)
    {
        return false;
    }

    let mut replacement = default_operation_schema(model_id, GenerationOperation::VideoGeneration)
        .as_object()
        .cloned()
        .unwrap_or_default();
    for (key, value) in operation.iter() {
        if !matches!(
            key.as_str(),
            "parameters" | "request" | "requestProfileId" | "profileVersion" | "resultType"
        ) {
            replacement.insert(key.clone(), value.clone());
        }
    }
    *operation = replacement;
    true
}

/// 把旧版本为 MiniMax-H3 保存的视频参数档案刷新为当前 MiniMax-H3 契约。
///
/// MiniMax-H3 是新增模型家族；若供应商下发或历史档案里出现空 `parameters: {}`
/// （旧版本只按通用视频模型处理），会覆盖当前版本的分辨率/画幅/时长等顶层参数与
/// `minimax_h3_media` 请求档案，导致请求缺少能力白名单而可能被平台拒绝。只修复
/// 明确的 MiniMax-H3 模型。Fast 版同步修正旧档案中的分辨率，保留其余扩展参数。
pub fn refresh_minimax_h3_video_defaults(schema: &mut Value, model_id: &str) -> bool {
    if !is_minimax_h3_video_model(model_id) {
        return false;
    }
    let Some(operation) = schema
        .get_mut(GenerationOperation::VideoGeneration.as_str())
        .and_then(Value::as_object_mut)
    else {
        return false;
    };
    let parameters_are_empty = operation
        .get("parameters")
        .and_then(Value::as_object)
        .is_none_or(Map::is_empty);
    let request = operation.get("request").and_then(Value::as_object);
    let has_minimax_profile = operation.get("requestProfileId").and_then(Value::as_str)
        == Some("moyu_minimax_h3_video_v1")
        && request
            .and_then(|request| request.get("mediaEncoding"))
            .and_then(Value::as_str)
            == Some("minimax_h3_media");
    if !parameters_are_empty && has_minimax_profile {
        if minimax_h3_uses_standard_resolution(model_id) {
            let resolution = json!({"type":"string","label":"分辨率","default":"768P","enum":["480P","768P"],"order":1});
            let parameters = operation.get_mut("parameters").and_then(Value::as_object_mut);
            if let Some(parameters) = parameters
                && parameters.get("resolution") != Some(&resolution)
            {
                parameters.insert("resolution".into(), resolution);
                return true;
            }
        }
        return false;
    }

    let mut replacement = default_operation_schema(model_id, GenerationOperation::VideoGeneration)
        .as_object()
        .cloned()
        .unwrap_or_default();
    // 若供应商曾声明非空的扩展参数，保留它们；MiniMax-H3 的规范参数和请求协议
    // 仍由当前版本档案提供。
    if let Some(provided_parameters) = operation.get("parameters").and_then(Value::as_object)
        && !provided_parameters.is_empty()
        && let Some(target_parameters) = replacement
            .get_mut("parameters")
            .and_then(Value::as_object_mut)
    {
        for (key, value) in provided_parameters {
            target_parameters
                .entry(key.clone())
                .or_insert_with(|| value.clone());
        }
    }
    for (key, value) in operation.iter() {
        if !matches!(
            key.as_str(),
            "parameters" | "request" | "requestProfileId" | "profileVersion" | "resultType"
        ) {
            replacement.insert(key.clone(), value.clone());
        }
    }
    *operation = replacement;
    true
}
/// 已保存的 gpt-image-2.5 若仍是上一代 `size` / `quality` 契约，改写成异步任务契约。
/// 供应商另外声明的参数保留；`size` / `quality` / `n` / `response_format` 不再发送。
fn refresh_async_image_task_defaults(schema: &mut Value, model_id: &str) -> bool {
    if is_gpt_image_25_model(model_id) {
        return refresh_gpt_image_25_defaults(schema, model_id);
    }
    if !is_async_image_task_model(model_id) {
        return false;
    }
    let Some(operation) = schema
        .get_mut("text_to_image")
        .and_then(Value::as_object_mut)
    else {
        return false;
    };
    let profile = operation.get("requestProfileId").and_then(Value::as_str);
    let observe = operation
        .get("request")
        .and_then(|request| request.get("observePath"))
        .and_then(Value::as_str);
    let parameters = operation.get("parameters");
    let ready = profile == Some("openai_image_tasks_v1")
        && observe == Some("/v1/images/tasks/{task_id}")
        && parameters
            .and_then(|parameters| parameters.get("aspect_ratio"))
            .is_some()
        && parameters
            .and_then(|parameters| parameters.get("resolution"))
            .is_some();
    if ready {
        return false;
    }
    if !matches!(
        profile,
        None | Some("openai_images_v1") | Some("openai_image_tasks_v1")
    ) {
        return false;
    }

    let mut replacement = default_operation_schema(model_id, GenerationOperation::TextToImage)
        .as_object()
        .cloned()
        .unwrap_or_default();
    if let Some(provided_parameters) = operation.get("parameters").and_then(Value::as_object)
        && let Some(target_parameters) = replacement
            .get_mut("parameters")
            .and_then(Value::as_object_mut)
    {
        for (key, value) in provided_parameters {
            if matches!(key.as_str(), "size" | "quality" | "n" | "response_format") {
                continue;
            }
            target_parameters
                .entry(key.clone())
                .or_insert_with(|| value.clone());
        }
    }
    for (key, value) in operation.iter() {
        if !matches!(
            key.as_str(),
            "parameters" | "request" | "requestProfileId" | "profileVersion" | "resultType"
        ) {
            replacement.insert(key.clone(), value.clone());
        }
    }
    *operation = replacement;
    true
}

/// 历史版本写入的文生图默认参数（dall-e 契约）。gpt-image 系列的供应商会以
/// HTTP 400 拒绝其中的 `standard`/`hd` 质量与 dall-e 尺寸，需要迁移。
fn legacy_text_to_image_parameters() -> Value {
    json!({
        "size": {
            "type": "string",
            "label": "尺寸",
            "default": "1024x1024",
            "enum": ["256x256", "512x512", "1024x1024", "1536x1024", "1024x1536", "1792x1024", "1024x1792"]
        },
        "quality": {
            "type": "string",
            "label": "质量",
            "default": "standard",
            "enum": ["hd", "standard"]
        }
    })
}

/// 历史版本把 dall-e 契约当作所有文生图模型的默认参数持久化进了
/// `model_definitions`。若参数仍是历史默认值（说明并非服务商下发的自定义参数），
/// 则原位替换为当前默认值；其余情况一律不动。
///
/// 迁移的三类历史形状：
/// - dall-e 旧契约（`1024x1024` + `standard`）——gpt-image 供应商会以 HTTP 400 拒绝；
/// - 尚未加入 `n` 的早期 GPT Image 契约；
/// - 曾声明返回格式 `response_format` 的 GPT Image 契约（上游以 HTTP 400
///   `unknown_parameter` 拒绝该键，因此当前契约剔除它）。
///
/// Gemini 与 Seedream 各有自己的契约刷新（`refresh_gemini_image_parameter_defaults`、
/// `refresh_seedream_image_parameter_defaults`），这里显式让出，避免互相覆盖。
/// 也把 gpt-image 图生图的历史空参数（旧契约不支持 size/quality/n）刷新为当前契约。
/// 返回是否发生了替换。
fn refresh_gpt_image_25_defaults(schema: &mut Value, model_id: &str) -> bool {
    if !is_gpt_image_25_model(model_id) { return false; }
    let mut changed = false;
    for (key, operation) in [("text_to_image", GenerationOperation::TextToImage), ("image_to_image", GenerationOperation::ImageToImage)] {
        let Some(definition) = schema.get_mut(key).and_then(Value::as_object_mut) else { continue; };
        let profile = definition.get("requestProfileId").and_then(Value::as_str);
        if !matches!(profile, None | Some("openai_images_v1" | "openai_image_edits_v1" | "openai_image_tasks_v1" | GPT_IMAGE_25_PROFILE)) { continue; }
        let replacement = gpt_image_25_operation_schema(operation).as_object().expect("GPT Image schema").clone();
        if *definition != replacement { *definition = replacement; changed = true; }
    }
    changed
}

pub fn refresh_legacy_image_parameter_defaults(schema: &mut Value, model_id: &str) -> bool {
    if is_gpt_image_25_model(model_id) {
        return refresh_gpt_image_25_defaults(schema, model_id);
    }
    if is_gemini_image_model(model_id) || is_seedream_image_model(model_id) {
        return false;
    }
    let gpt_image = model_id.to_ascii_lowercase().contains("gpt-image");
    let mut changed = false;
    // 文生图：dall-e 旧契约、早期 GPT Image 契约或带返回格式的旧契约 → 刷新为当前契约。
    if let Some(definition) = schema
        .get_mut("text_to_image")
        .and_then(Value::as_object_mut)
    {
        let legacy = legacy_text_to_image_parameters();
        let before_n = gpt_image_text_to_image_parameters_before_n();
        let with_response_format = gpt_image_text_to_image_parameters_with_response_format();
        if definition.get("parameters") == Some(&legacy)
            || definition.get("parameters") == Some(&before_n)
            || definition.get("parameters") == Some(&with_response_format)
        {
            if let Some(parameters) =
                default_operation_schema(model_id, GenerationOperation::TextToImage)
                    .get("parameters")
                    .cloned()
            {
                definition.insert("parameters".into(), parameters);
                changed = true;
            }
        }
    }
    // 图生图：历史契约（旧接口不支持 size/quality/n）持久化为空参数 → 刷新为当前契约。
    // 仅对 gpt-image 生效：其他模型（如通用 dall-e 契约）的图生图当前默认本就是空参数。
    if gpt_image
        && let Some(definition) = schema
            .get_mut("image_to_image")
            .and_then(Value::as_object_mut)
    {
        let parameters_empty = definition
            .get("parameters")
            .and_then(Value::as_object)
            .is_none_or(Map::is_empty);
        if parameters_empty {
            if let Some(parameters) =
                default_operation_schema(model_id, GenerationOperation::ImageToImage)
                    .get("parameters")
                    .cloned()
            {
                definition.insert("parameters".into(), parameters);
                changed = true;
            }
        }
    }
    changed
}

/// Gemini 图片模型的文生图契约变更：历史版本按 dall-e 通用契约把像素尺寸
/// （`1024x1024` 等）与 `quality`（`standard`/`hd`）持久化进了 `model_definitions`，
/// 而 Gemini 图片生成接口只接受画幅比例 `size`（`1:1`/`16:9`/…）且忽略 `n`。
/// 若参数仍是旧默认形状（说明并非服务商下发的自定义参数），则原位替换为当前契约。
///
/// 图生图契约变更：历史版本按通用 multipart edits 契约（`POST /v1/images/edits`、
/// `image[]` 文件 part、无参数）保存，而 Gemini 图生图走 JSON
/// `POST /v1/images/generations`（顶层 `image` data URI + `size` 参数）。若参数
/// 为空或请求编码仍是 multipart（说明并非服务商下发的自定义 JSON 契约），则把
/// request 与 parameters 一并刷新为当前契约。
/// 返回是否发生了替换。
pub fn refresh_gemini_image_parameter_defaults(schema: &mut Value, model_id: &str) -> bool {
    if !is_gemini_image_model(model_id) {
        return false;
    }
    if is_nano_banana_21_model(model_id) {
        let mut changed = false;
        let generic = default_operation_schema("legacy-unknown-image", GenerationOperation::TextToImage)["parameters"].clone();
        let old_gemini = json!({"size": gemini_image_size_parameter()});
        let legacy = legacy_text_to_image_parameters();
        for key in ["text_to_image", "image_to_image"] {
            let Some(definition) = schema.get_mut(key).and_then(Value::as_object_mut) else { continue; };
            let parameters = definition.get("parameters");
            let known_default = parameters == Some(&generic) || parameters == Some(&legacy) || parameters == Some(&old_gemini)
                || parameters.and_then(Value::as_object).is_none_or(Map::is_empty);
            let known_profile = matches!(definition.get("requestProfileId").and_then(Value::as_str), None | Some("openai_images_v1" | "openai_image_edits_v1"));
            if known_default && known_profile {
                *definition = nano_banana_21_operation_schema().as_object().expect("Nano Banana operation").clone();
                changed = true;
            }
        }
        return changed;
    }
    let mut changed = false;
    let legacy = legacy_text_to_image_parameters();
    if let Some(definition) = schema
        .get_mut("text_to_image")
        .and_then(Value::as_object_mut)
    {
        if definition.get("parameters") == Some(&legacy) {
            if let Some(parameters) =
                default_operation_schema(model_id, GenerationOperation::TextToImage)
                    .get("parameters")
                    .cloned()
            {
                definition.insert("parameters".into(), parameters);
                changed = true;
            }
        }
    }
    // 图生图：历史 multipart edits 契约（空参数 / 非 JSON 编码）→ 刷新为 JSON 图生图契约。
    if let Some(definition) = schema
        .get_mut("image_to_image")
        .and_then(Value::as_object_mut)
    {
        let parameters_empty = definition
            .get("parameters")
            .and_then(Value::as_object)
            .is_none_or(Map::is_empty);
        let encoding = definition
            .get("request")
            .and_then(Value::as_object)
            .and_then(|request| request.get("encoding"))
            .and_then(Value::as_str)
            .unwrap_or("multipart");
        if parameters_empty || encoding != "json" {
            let current = default_operation_schema(model_id, GenerationOperation::ImageToImage);
            if let Some(request) = current.get("request").cloned() {
                definition.insert("request".into(), request);
                changed = true;
            }
            if let Some(parameters) = current.get("parameters").cloned() {
                definition.insert("parameters".into(), parameters);
                changed = true;
            }
        }
    }
    changed
}

/// 上一版 Seedream 默认参数形状（本次文档契约变更前的生成器输出：`watermark`
/// 默认 `false`、无 `response_format`、`output_format` 为 `jpeg`/`png`）。用于把
/// 历史保存的默认参数原位刷新为当前文档契约；服务商下发的自定义参数形状
/// （含额外键或不同默认值）不会被匹配，避免覆盖第三方配置。
fn previous_seedream_image_parameters(version: Option<&str>, image_to_image: bool) -> Value {
    let mut parameters = Map::new();
    parameters.insert(
        "size".into(),
        json!({
            "type": "string",
            "label": "尺寸",
            "default": "2K",
            "enum": ["2K", "2048x2048", "2848x1600"],
            "order": 0
        }),
    );
    parameters.insert(
        "quality".into(),
        json!({
            "type": "string",
            "label": "质量",
            "default": "standard",
            "enum": ["standard", "hd"],
            "order": 1
        }),
    );
    parameters.insert(
        "watermark".into(),
        json!({
            "type": "boolean",
            "label": "添加水印",
            "default": false,
            "order": 2
        }),
    );
    if matches!(version, Some("5.0-lite" | "4.5" | "4.0")) {
        parameters.insert(
            "sequential_image_generation".into(),
            json!({
                "type": "string",
                "label": "组图模式",
                "default": "disabled",
                "enum": ["disabled", "auto"],
                "order": 3
            }),
        );
        parameters.insert(
            "max_images".into(),
            json!({
                "type": "integer",
                "label": "组图数量",
                "optional": true,
                "default": 4,
                "minimum": 1,
                "maximum": 15,
                "requestField": "sequential_image_generation_options",
                "transform": "max_images_object",
                "order": 4
            }),
        );
    }
    if matches!(version, Some("5.0-pro" | "5.0-lite")) {
        parameters.insert(
            "optimize_prompt_mode".into(),
            json!({
                "type": "string",
                "label": "提示词优化",
                "default": "fast",
                "enum": ["fast", "standard"],
                "requestField": "optimize_prompt_options",
                "transform": "optimize_prompt_mode_object",
                "order": 5
            }),
        );
        parameters.insert(
            "output_format".into(),
            json!({
                "type": "string",
                "label": "输出格式",
                "default": "jpeg",
                "enum": ["jpeg", "png"],
                "order": 6
            }),
        );
    }
    if matches!(version, Some("5.0-lite")) && !image_to_image {
        parameters.insert(
            "web_search".into(),
            json!({
                "type": "boolean",
                "label": "联网搜索",
                "default": false,
                "requiresNoMedia": true,
                "requestField": "tools",
                "transform": "web_search_tool",
                "order": 7
            }),
        );
    }
    if matches!(version, Some("5.0-pro")) && image_to_image {
        parameters.insert(
            "background".into(),
            json!({
                "type": "string",
                "label": "背景通道",
                "default": "opaque",
                "enum": ["opaque", "transparent"],
                "order": 7
            }),
        );
        parameters.insert(
            "layer_decomposition".into(),
            json!({
                "type": "boolean",
                "label": "图层拆分",
                "default": false,
                "order": 8
            }),
        );
    }
    Value::Object(parameters)
}

fn legacy_seedream_pro_parameters(image_to_image: bool) -> Value {
    let mut parameters = seedream_text_to_image_parameters();
    if let Some(fields) = parameters.as_object_mut() {
        seedream_append_version_parameters(fields, Some("5.0-pro"), image_to_image);
    }
    parameters
}

/// Seedream 图片模型的契约变更：历史版本按 dall-e 通用契约把像素尺寸
/// （`1024x1024` 等）与 `quality`（`standard`/`hd`）持久化进了 `model_definitions`，
/// 而 moyu 的 Seedream 图片接口只接受 2K 及以上的尺寸（`2K`/`2048x2048`/
/// `2848x1600`），并支持 watermark、返回格式与组图等专属参数。
/// 若参数仍是旧默认形状（dall-e 旧契约、上一版 Seedream 默认形状，说明并非
/// 服务商下发的自定义参数），则原位替换为当前契约；图生图的历史空参数
/// （旧契约不支持 size/quality 等）同样刷新。
/// 返回是否发生了替换。
pub fn refresh_seedream_image_parameter_defaults(schema: &mut Value, model_id: &str) -> bool {
    if !is_seedream_image_model(model_id) {
        return false;
    }
    let mut changed = false;
    let version = seedream_image_version(model_id);
    let current_parameters = |operation: GenerationOperation| -> Option<Value> {
        default_operation_schema(model_id, operation)
            .get("parameters")
            .cloned()
    };
    // 文生图：dall-e 旧契约 / 上一版 Seedream 默认 → 刷新为当前文档契约。
    if let Some(definition) = schema
        .get_mut("text_to_image")
        .and_then(Value::as_object_mut)
    {
        let legacy = legacy_text_to_image_parameters();
        let previous = previous_seedream_image_parameters(version, false);
        let parameters_empty = definition
            .get("parameters")
            .and_then(Value::as_object)
            .is_none_or(Map::is_empty);
        if definition.get("parameters") == Some(&legacy)
            || definition.get("parameters") == Some(&previous)
            || (version == Some("5.5") && definition.get("parameters") == Some(&seedream_text_to_image_parameters()))
            || (version == Some("5.0-pro") && definition.get("parameters") == Some(&legacy_seedream_pro_parameters(false)))
            || parameters_empty
        {
            if let Some(parameters) = current_parameters(GenerationOperation::TextToImage) {
                definition.insert("parameters".into(), parameters);
                changed = true;
            }
        }
    }
    // 图生图：历史契约（旧接口按 multipart 空参数保存）→ 刷新为 Seedream JSON 契约。
    if let Some(definition) = schema
        .get_mut("image_to_image")
        .and_then(Value::as_object_mut)
    {
        let previous = previous_seedream_image_parameters(version, true);
        let parameters_empty = definition
            .get("parameters")
            .and_then(Value::as_object)
            .is_none_or(Map::is_empty);
        if definition.get("parameters") == Some(&previous)
            || (version == Some("5.5") && definition.get("parameters") == Some(&seedream_text_to_image_parameters()))
            || (version == Some("5.0-pro") && definition.get("parameters") == Some(&legacy_seedream_pro_parameters(true)))
            || parameters_empty {
            if let Some(parameters) = current_parameters(GenerationOperation::ImageToImage) {
                definition.insert("parameters".into(), parameters);
                changed = true;
            }
        }
    }
    changed
}

fn validate_parameter_value(
    key: &str,
    definition: &Map<String, Value>,
    value: &Value,
) -> BackendResult<()> {
    let valid_type = match definition.get("type").and_then(Value::as_str) {
        Some("boolean") => value.is_boolean(),
        Some("integer") => value.as_i64().is_some() || value.as_u64().is_some(),
        Some("number") => value.is_number(),
        Some("string") | None => value.is_string(),
        Some(unsupported) => {
            return Err(BackendError::validation(
                "model parameter schema uses an unsupported type",
                json!({ "parameter": key, "type": unsupported }),
            ));
        }
    };
    if !valid_type {
        return Err(BackendError::validation(
            "model parameter has the wrong JSON type",
            json!({ "parameter": key, "value": value, "expected": definition.get("type") }),
        ));
    }
    let options = definition
        .get("enum")
        .and_then(Value::as_array)
        .or_else(|| definition.get("options").and_then(Value::as_array));
    if let Some(options) = options {
        // 和前端参数选择器一样，带标签的选项取 value，保留实际 JSON 类型。
        let allowed_values = options
            .iter()
            .map(|option| option.get("value").unwrap_or(option))
            .filter(|value| value.is_string() || value.is_number() || value.is_boolean())
            .collect::<Vec<_>>();
        if !allowed_values.contains(&value) {
            let label = definition
                .get("label")
                .and_then(Value::as_str)
                .filter(|label| !label.trim().is_empty())
                .unwrap_or(key);
            return Err(BackendError::validation(
                format!("模型配置中「{label}」的默认值不在允许范围内。"),
                json!({ "parameter": key, "value": value, "allowed": allowed_values }),
            ));
        }
    }
    if let Some(number) = value.as_f64() {
        if let Some(minimum) = definition.get("minimum").and_then(Value::as_f64)
            && number < minimum
        {
            return Err(BackendError::validation(
                "model parameter is below its minimum",
                json!({ "parameter": key, "value": number, "minimum": minimum }),
            ));
        }
        if let Some(maximum) = definition.get("maximum").and_then(Value::as_f64)
            && number > maximum
        {
            return Err(BackendError::validation(
                "model parameter is above its maximum",
                json!({ "parameter": key, "value": number, "maximum": maximum }),
            ));
        }
    }
    Ok(())
}
