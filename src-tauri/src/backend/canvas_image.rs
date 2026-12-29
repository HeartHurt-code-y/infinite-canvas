//! 图片意图编译：公开样图风格参考、专用超分、预设与翻译。
use std::sync::Mutex;

use serde::Deserialize;
use serde_json::Value;

use super::{
    error::{BackendError, BackendResult},
    types::{GenerationOperation, MediaReferenceTarget, MediaType, PromptSegment, StartGenerationCommand},
};

#[derive(Debug, Clone, Copy, Default, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum CanvasImageMode {
    #[default]
    Auto,
    ImageToImage,
    Upscale,
    MaskedEdit,
    ElementEdit,
}

pub const TOPAZ_IMAGE_MODEL: &str = "topaz-image-upscaler";
pub const TOPAZ_IMAGE_PROFILE: &str = "topaz_image_upscale_v1";
pub const TOPAZ_IMAGE_SUBMIT_PATH: &str = "/image/v1/enhance/async";
pub const TOPAZ_IMAGE_OBSERVE_TEMPLATE: &str = "/image/v1/status/{task_id}";
pub const UPSCALE_MAX_PIXELS: u64 = 96_000_000;
pub const TOPAZ_MAX_OUTPUT_SIDE: u32 = 32_000;

#[derive(Debug, Clone, Copy, Default, PartialEq, Eq, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum ImageUpscaleModel {
    #[default]
    General,
    LowResolution,
    Cgi,
    HighFidelity,
    Text,
}

impl ImageUpscaleModel {
    const ALL: [Self; 5] = [Self::General, Self::LowResolution, Self::Cgi, Self::HighFidelity, Self::Text];

    fn topaz_name(self) -> &'static str {
        match self {
            Self::General => "Standard V2",
            Self::LowResolution => "Low Resolution V2",
            Self::Cgi => "CGI",
            Self::HighFidelity => "High Fidelity V2",
            Self::Text => "Text Refine",
        }
    }
}

pub fn topaz_image_upscaler_schema() -> Value {
    serde_json::json!({
        "profileVersion": 1, "requestProfileId": TOPAZ_IMAGE_PROFILE, "resultType": "image",
        "request": { "encoding": "multipart", "path": TOPAZ_IMAGE_SUBMIT_PATH,
            "observePath": TOPAZ_IMAGE_OBSERVE_TEMPLATE, "mediaEncoding": TOPAZ_IMAGE_PROFILE },
        "parameters": {
            "outscale": { "type": "integer", "label": "放大倍数", "enum": [2, 4, 6], "default": 2 },
            "upscale_model": { "type": "string", "label": "模型",
                "enum": ImageUpscaleModel::ALL.map(ImageUpscaleModel::topaz_name), "default": ImageUpscaleModel::General.topaz_name() },
        }
    })
}

pub fn topaz_image_model_name(value: &Value) -> BackendResult<&'static str> {
    let name = value.as_str().unwrap_or_default();
    ImageUpscaleModel::ALL.into_iter().map(ImageUpscaleModel::topaz_name)
        .find(|model| *model == name)
        .ok_or_else(|| BackendError::validation("请选择可用的 Topaz 图片高清模型。", Value::Null))
}

#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct StartCanvasImageCommand {
    pub generation: StartGenerationCommand,
    #[serde(default)]
    pub mode: CanvasImageMode,
    pub style_reference: Option<super::image_style_market::ImageStyleReference>,
    pub upscale_scale: Option<u32>,
    pub upscale_model: Option<ImageUpscaleModel>,
    pub preset: Option<super::image_presets::ImagePresetSelection>,
    pub camera_control: Option<super::camera_control::CanvasCameraControl>,
    pub multi_angle: Option<super::multi_angle::MultiAngleSettings>,
    pub relight: Option<super::image_relight::RelightSettings>,
    #[serde(default)]
    pub panorama: bool,
}

#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct StartImageTranslationCommand {
    pub task_id: String,
    pub generation: StartGenerationCommand,
}

pub static TRANSLATION_START_LOCK: Mutex<()> = Mutex::new(());

#[derive(Deserialize)]
struct TranslationInput {
    language: String,
    items: Vec<TranslationItem>,
}

#[derive(Deserialize)]
struct TranslationItem {
    index: usize,
    text: String,
}

pub fn validate_translation(generation: &StartGenerationCommand) -> BackendResult<()> {
    if generation.operation != GenerationOperation::TextGeneration || !generation.explicit_media.is_empty()
        || generation.generation_count != 1 || generation.prompt.len() != 1 {
        return Err(BackendError::validation("提示词翻译只接受一份文字输入", Value::Null));
    }
    let Some(PromptSegment::Text { text }) = generation.prompt.first() else {
        return Err(BackendError::validation("提示词翻译不能上传媒体", Value::Null));
    };
    if text.len() > 300_000 {
        return Err(BackendError::validation("翻译内容过长，请减少文字后重试", Value::Null));
    }
    let input: TranslationInput = serde_json::from_str(text)
        .map_err(|_| BackendError::validation("翻译文字条目无效", Value::Null))?;
    let mut indices = std::collections::HashSet::new();
    if !matches!(input.language.as_str(), "English" | "Chinese") || input.items.is_empty()
        || input.items.len() > 2000 || input.items.iter().map(|item| item.text.chars().count()).sum::<usize>() > 40000
        || input.items.iter().any(|item| item.text.trim().is_empty() || !indices.insert(item.index)) {
        return Err(BackendError::validation("请选择中文或英语，并提供不重复的文字条目（总计不超过 40000 字）", Value::Null));
    }
    Ok(())
}

pub fn compile(command: StartCanvasImageCommand, topaz_upscale: bool) -> BackendResult<StartGenerationCommand> {
    let mut generation = command.generation;
    // 新提交的快照仅由本地编译器生成，不能接受调用方伪造的历史记录。
    generation.image_preset_snapshot = None;
    generation.camera_control_snapshot = None;
    generation.multi_angle_snapshot = None;
    generation.relight_snapshot = None;
    if let Some(settings) = command.relight {
        super::image_relight::compile(settings, &mut generation)?;
        return Ok(generation);
    }
    if matches!(command.mode, CanvasImageMode::Upscale) {
        let scale = command.upscale_scale.unwrap_or(2);
        let model = command.upscale_model.unwrap_or_default();
        if !matches!(scale, 2 | 4 | 6) {
            return Err(BackendError::validation("请选择 2 倍、4 倍或 6 倍放大。", Value::Null));
        }
        if !topaz_upscale && (scale == 6 || model != ImageUpscaleModel::General) {
            return Err(BackendError::validation("Atlas Cloud 支持通用模型的 2 倍和 4 倍放大。此设置需要 Topaz Labs 连接。", Value::Null));
        }
        generation.operation = GenerationOperation::ImageToImage;
        generation.parameters = if topaz_upscale {
            serde_json::json!({ "outscale": scale, "upscale_model": model.topaz_name() })
        } else {
            serde_json::json!({ "outscale": scale, "output_format": "png" })
        };
        generation.generation_count = 1;
        return Ok(generation);
    }
    if let Some(settings) = command.multi_angle {
        super::multi_angle::compile(settings, &mut generation)?;
        return Ok(generation);
    }
    if matches!(command.mode, CanvasImageMode::ElementEdit) {
        let inputs = &generation.explicit_media;
        if generation.operation != GenerationOperation::ImageToImage ||
            inputs.iter().filter(|input| input.role == "markup").count() != 1 ||
            inputs.iter().any(|input| input.role == "mask" || input.target.media_type() != MediaType::Image) ||
            !(2..=17).contains(&inputs.len()) || generation.prompt.is_empty() {
            return Err(BackendError::validation("元素编辑需要原图、透明标注层和编辑指令，最多添加 15 张参考图。", Value::Null));
        }
        return Ok(generation);
    }
    if !matches!(generation.operation, GenerationOperation::TextToImage | GenerationOperation::ImageToImage) {
        return Err(BackendError::validation("图片节点只能提交图片任务", Value::Null));
    }
    if matches!(command.mode, CanvasImageMode::MaskedEdit) {
        let media = &generation.explicit_media;
        let valid_media = media.len() == 2 && ["image", "mask"].into_iter().all(|role|
            media.iter().filter(|item| item.role == role && matches!(item.target,
                MediaReferenceTarget::LocalFile { media_type: MediaType::Image, .. })).count() == 1
        );
        if !valid_media || !matches!(generation.prompt.as_slice(), [PromptSegment::Text { text }] if !text.trim().is_empty()) {
            return Err(BackendError::validation("扩图和重绘需要一张底图、一张蒙版和一份文字描述。", Value::Null));
        }
        generation.operation = GenerationOperation::ImageToImage;
        return Ok(generation);
    }
    if let Some(style) = command.style_reference {
        super::image_style_market::validate_reference(&style)?;
        let next_position = generation.explicit_media.iter().filter_map(|item| item.type_position)
            .chain(generation.prompt.iter().filter_map(|item| match item { PromptSegment::MediaReference { type_position, .. } => *type_position, _ => None })).max().unwrap_or(0) + 1;
        let next_index = generation.explicit_media.iter().filter_map(|item| item.content_index)
            .chain(generation.prompt.iter().filter_map(|item| match item { PromptSegment::MediaReference { content_index, .. } => *content_index, _ => None })).max().unwrap_or(0) + 1;
        generation.prompt.push(PromptSegment::Text { text: format!("\n风格参考（{}）：", style.name) });
        let style_target = match style.local_asset_id {
            Some(asset_id) => MediaReferenceTarget::LocalBase64Asset { asset_id, media_type: MediaType::Image, canvas_node_key: None },
            None => MediaReferenceTarget::Url { url: style.image_url, media_type: MediaType::Image, canvas_node_key: None },
        };
        generation.prompt.push(PromptSegment::MediaReference {
            mention_id: format!("style-reference:{}", style.id),
            target: style_target,
            display_name_snapshot: format!("风格参考：{}", style.name),
            type_position: Some(next_position), content_index: Some(next_index),
        });
        generation.prompt.push(PromptSegment::Text { text: "。只参考这张样图的画风、色彩与质感，主体内容遵循用户描述；不要复制样图里的文字、水印和排版。".into() });
    }
    let has_image = generation.explicit_media.iter().any(|input| input.target.media_type() == MediaType::Image)
        || generation.prompt.iter().any(|segment| matches!(segment, PromptSegment::MediaReference { target, .. } if target.media_type() == MediaType::Image));
    if matches!(command.mode, CanvasImageMode::ImageToImage) && !has_image {
        return Err(BackendError::validation("请通过上传或画布参考连接一张图片，再生成", Value::Null));
    }
    if has_image { generation.operation = GenerationOperation::ImageToImage; }
    let camera_locked = command.panorama || command.preset.as_ref().is_some_and(|preset| preset.scene == "720_panoramic");
    if let Some(preset) = command.preset {
        super::image_presets::compile(preset, &mut generation, has_image)?;
    }
    if !camera_locked && let Some(camera_control) = command.camera_control {
        super::camera_control::compile(camera_control, &mut generation)?;
    }
    Ok(generation)
}
