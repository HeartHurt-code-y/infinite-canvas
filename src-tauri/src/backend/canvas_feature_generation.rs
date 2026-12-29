use serde::Deserialize;
use serde_json::{Value, json};
use tauri::State;

use super::{
    BackendState,
    error::{BackendError, CommandResult, IntoCommandResult as _},
    model_schema::{ATLASCLOUD_IMAGE_PROFILE, ATLASCLOUD_VIDEO_PROFILE, default_model_schema},
    types::{GenerationOperation, MediaType, StartGenerationCommand},
};

pub const VIDEO_UPSCALER: &str = "atlascloud/video-upscaler";
pub const IMAGE_BACKGROUND: &str = "youchuan/v8.1/remove-background";
pub const IMAGE_LAYERS: &str = "bytedance/seedream-v5.0-pro/layer-decomposition";
pub const DIGITAL_HUMAN: &str = "bytedance/avatar-omni-human-v1.5";
pub const DIGITAL_HUMAN_BASIC: &str = "kwaivgi/kling-v2.6-std/avatar";
pub const ACTION_COPY: &str = "alibaba/wan-2.2/animate-move";
pub const ACTION_COPY_MASTER: &str = "kwaivgi/kling-v3.0-pro/motion-control";
pub const ACTION_COPY_FAST: &str = "kwaivgi/kling-v2.6-std/motion-control";
pub const VIDEO_LIP_SYNC: &str = "veed/lipsync";

#[derive(Clone, Copy, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum CanvasFeatureGeneration {
    VideoUpscale,
    ImageBackground,
    ImageLayers,
    DigitalHuman,
    DigitalHumanBasic,
    ActionCopy,
    ActionCopyMaster,
    ActionCopyFast,
    CreateSeedAudio,
    CreateMiniMaxMusic,
    VideoLipSync,
}

impl CanvasFeatureGeneration {
    fn spec(self) -> (GenerationOperation, MediaType, &'static str, &'static str, Value) {
        match self {
            Self::VideoUpscale => (
                GenerationOperation::VideoGeneration, MediaType::Video, VIDEO_UPSCALER, "视频高清",
                json!({"target_resolution":{"type":"string","enum":["1080p","2k"],"default":"1080p"}}),
            ),
            Self::ImageBackground => (
                GenerationOperation::ImageToImage, MediaType::Image, IMAGE_BACKGROUND, "抠图", json!({}),
            ),
            Self::ImageLayers => (
                GenerationOperation::ImageToImage, MediaType::Image, IMAGE_LAYERS, "图层分离",
                json!({"size":{"type":"string","enum":["auto","1K","1.5K","2K"],"default":"auto"}}),
            ),
            Self::DigitalHuman => (
                GenerationOperation::VideoGeneration, MediaType::Video, DIGITAL_HUMAN, "数字人 · OmniHuman 1.5",
                json!({"output_resolution":{"type":"integer","enum":[720,1080],"default":720}}),
            ),
            Self::DigitalHumanBasic => (
                GenerationOperation::VideoGeneration, MediaType::Video, DIGITAL_HUMAN_BASIC, "数字人 · Kling 2.6 Avatar", json!({}),
            ),
            Self::ActionCopy => (
                GenerationOperation::VideoGeneration, MediaType::Video, ACTION_COPY, "动作模仿 · Wan 2.2 Animate", json!({}),
            ),
            Self::ActionCopyMaster => (
                GenerationOperation::VideoGeneration, MediaType::Video, ACTION_COPY_MASTER, "动作模仿 · Kling 3.0 Pro", json!({}),
            ),
            Self::ActionCopyFast => (
                GenerationOperation::VideoGeneration, MediaType::Video, ACTION_COPY_FAST, "动作模仿 · Kling 2.6 Standard", json!({}),
            ),
            Self::CreateSeedAudio => (
                GenerationOperation::SpeechGeneration, MediaType::Audio, "bytedance/seed-audio-1.0", "SeedAudio 1.0", json!({}),
            ),
            Self::CreateMiniMaxMusic => (
                GenerationOperation::SpeechGeneration, MediaType::Audio, "minimax/music-3.0", "MiniMax Music 3.0", json!({}),
            ),
            Self::VideoLipSync => (
                GenerationOperation::VideoGeneration, MediaType::Video, VIDEO_LIP_SYNC, "重新配音", json!({}),
            ),
        }
    }
}

#[tauri::command]
pub fn start_canvas_feature_generation(
    state: State<'_, BackendState>,
    tool: CanvasFeatureGeneration,
    mut generation: StartGenerationCommand,
) -> CommandResult<String> {
    let (operation, media, model, label, parameters) = tool.spec();
    let result = (|| {
        let valid_media = match tool {
            CanvasFeatureGeneration::DigitalHuman | CanvasFeatureGeneration::DigitalHumanBasic => matches!(generation.explicit_media.as_slice(), [image, audio]
                if image.target.media_type() == MediaType::Image && audio.target.media_type() == MediaType::Audio),
            CanvasFeatureGeneration::ActionCopy | CanvasFeatureGeneration::ActionCopyMaster | CanvasFeatureGeneration::ActionCopyFast =>
                matches!(generation.explicit_media.as_slice(), [image, video]
                    if image.target.media_type() == MediaType::Image && video.target.media_type() == MediaType::Video),
            CanvasFeatureGeneration::CreateSeedAudio => generation.explicit_media.iter().all(|item| item.target.media_type() == MediaType::Audio),
            CanvasFeatureGeneration::CreateMiniMaxMusic => generation.explicit_media.is_empty(),
            CanvasFeatureGeneration::VideoLipSync => matches!(generation.explicit_media.as_slice(), [video, audio]
                if video.target.media_type() == MediaType::Video && audio.target.media_type() == MediaType::Audio),
            _ => matches!(generation.explicit_media.as_slice(), [input] if input.target.media_type() == media),
        };
        if generation.operation != operation || generation.generation_count != 1 ||
            !valid_media ||
            (media != MediaType::Audio && generation.prompt.iter().any(|segment| !matches!(segment, super::types::PromptSegment::Text { .. }))) {
            let message = match tool {
                CanvasFeatureGeneration::DigitalHuman | CanvasFeatureGeneration::DigitalHumanBasic => "数字人需要一张人物图片和一段驱动音频。",
                CanvasFeatureGeneration::ActionCopy | CanvasFeatureGeneration::ActionCopyMaster | CanvasFeatureGeneration::ActionCopyFast => "动作模仿需要一张角色图片和一段动作视频。",
                _ => "请检查当前创作类型的提示词和素材。",
            };
            return Err(BackendError::validation(message, Value::Null));
        }
        let video = media == MediaType::Video;
        let schema = if operation == GenerationOperation::SpeechGeneration {
            default_model_schema(model, &[operation])[operation.as_str()].clone()
        } else { json!({
            "profileVersion":1,
            "requestProfileId":if video { ATLASCLOUD_VIDEO_PROFILE } else { ATLASCLOUD_IMAGE_PROFILE },
            "resultType":media.as_str(),
            "request":{
                "encoding":"json",
                "path":if video { "/api/v1/model/generateVideo" } else { "/api/v1/model/generateImage" },
                "observePath":"/api/v1/model/prediction/{task_id}",
                "mediaEncoding":"atlascloud_canvas_media_tool",
                "mediaField":media.as_str(),
                "parameterContainer":"root"
            },
            "parameters":parameters,
        }) };
        generation.model_definition_id = state.storage.ensure_canvas_media_tool(
            &generation.provider_connection_id, model, label, operation, schema,
        )?;
        state.tasks.start(generation)
    })();
    result.command()
}
