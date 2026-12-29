//! Dedicated video HD contracts. Parameters are measured and frozen before submission.
use serde_json::{Value, json};
use tauri::State;
use super::{BackendState, error::{BackendError, BackendResult, CommandResult, IntoCommandResult as _},
    types::{GenerationOperation, MediaType, StartGenerationCommand}};

pub const MODEL: &str = "volcano-video-upscaler";
pub const TOPAZ_MODEL: &str = "topaz-video-upscaler";
pub const PROFILE: &str = "mediakit_video_upscale_v1";
pub const TOPAZ_PROFILE: &str = "topaz_video_upscale_v1";
pub const SUBMIT_PATH: &str = "/api/v1/tools/enhance-video";

pub fn schema(topaz: bool) -> Value {
    json!({
        "profileVersion":1,"requestProfileId":if topaz { TOPAZ_PROFILE } else { PROFILE },"resultType":"video",
        "request":{"encoding":"json","path":if topaz { "/video/express" } else { SUBMIT_PATH },
            "observePath":if topaz { "/video/{task_id}/status" } else { "/api/v1/tasks/{task_id}" },
            "mediaEncoding":if topaz { TOPAZ_PROFILE } else { PROFILE },
            "parameterContainer":"root","promptMode":"prompt_or_media"},
        "parameters":{
            "resolution":{"type":"string","enum":["720p","1080p","2k","4k"]},
            "fps":{"type":"number"},"specifiedModel":{"type":"string"},"slowmo":{"type":"number"},
            "tool_version":{"type":"string"},"scene":{"type":"string"},"enhance_style":{"type":"string"},
            "source_width":{"type":"number"},"source_height":{"type":"number"},"source_fps":{"type":"number"}
        }
    })
}

pub fn resolution_long_side(value: &str) -> BackendResult<u32> {
    match value { "720p" => Ok(1280), "1080p" => Ok(1920), "2k" => Ok(2560), "4k" => Ok(3840),
        _ => Err(BackendError::validation("请选择有效的高清分辨率。", Value::Null)) }
}

#[tauri::command]
pub async fn start_canvas_video_upscale(state: State<'_, BackendState>, mut generation: StartGenerationCommand) -> CommandResult<String> {
    async {
        // Read-only progress/restore never calls this entry point. The saved UUID is stable.
        if generation.operation != GenerationOperation::VideoGeneration || generation.generation_count != 1 ||
            !matches!(generation.explicit_media.as_slice(), [input] if input.target.media_type() == MediaType::Video) || !generation.prompt.is_empty() {
            return Err(BackendError::validation("请选择一段视频进行高清处理。", Value::Null));
        }
        let topaz = match generation.parameters["model"].as_str() {
            Some("topaz") => true, Some("volcano") => false,
            _ => return Err(BackendError::validation("请选择视频高清模型。", Value::Null)),
        };
        let resolution = generation.parameters["resolution"].as_str().unwrap_or_default().to_string();
        let long_side = resolution_long_side(&resolution)?;
        if topaz && resolution == "720p" { return Err(BackendError::validation("Topaz 高清支持 1080P、2K 和 4K。", Value::Null)); }
        let adapter = if topaz { super::provider_adapter::TOPAZ_ADAPTER_ID } else { super::provider_adapter::MEDIAKIT_ADAPTER_ID };
        let provider = state.storage.get_provider_connection(&generation.provider_connection_id)?;
        if !provider.enabled || provider.paused || provider.adapter_id != adapter {
            return Err(BackendError::validation("请配置并启用所选高清模型对应的服务连接。", Value::Null));
        }
        let probe = state.video_preparation.probe(generation.explicit_media[0].target.clone()).await?;
        if probe.width.max(probe.height) > long_side {
            return Err(BackendError::validation(format!("当前视频不支持 {} 分辨率", resolution.to_uppercase()), Value::Null));
        }
        if !topaz && (probe.width.max(probe.height) > 2560 || probe.width.min(probe.height) > 1440) {
            return Err(BackendError::validation("视频分辨率超过 2K，暂不支持超分", Value::Null));
        }
        let default_fps = if topaz { 30.0 } else { probe.fps.round().clamp(15.0, 120.0) };
        let fps = generation.parameters["fps"].as_f64().unwrap_or(default_fps);
        if !fps.is_finite() || fps.fract() != 0.0 || !(15.0..=120.0).contains(&fps) {
            return Err(BackendError::validation("当前高清服务支持 15–120fps。", Value::Null));
        }
        let parameters = if topaz {
            let specified = generation.parameters["specifiedModel"].as_str().unwrap_or_default();
            let slowmo = generation.parameters["slowmo"].as_u64().unwrap_or(0);
            if !matches!(specified, "prob-4" | "apo-8") || ![1,2,3,5].contains(&slowmo) ||
                (specified == "prob-4" && slowmo != 1) || (specified == "apo-8" && ![24.0,30.0,60.0,90.0,120.0].contains(&fps)) {
                return Err(BackendError::validation("请选择有效的补帧模式、帧率和慢放倍数。", Value::Null));
            }
            json!({"resolution":resolution,"specifiedModel":specified,"fps":fps,"slowmo":slowmo,
                "source_width":probe.width,"source_height":probe.height,"source_fps":probe.fps})
        } else {
            json!({"resolution":resolution,"fps":fps,"tool_version":"standard","scene":"aigc","enhance_style":"hd"})
        };
        generation.parameters = parameters;
        generation.model_definition_id = state.storage.ensure_canvas_media_tool(&generation.provider_connection_id,
            if topaz { TOPAZ_MODEL } else { MODEL }, "视频高清", GenerationOperation::VideoGeneration, schema(topaz))?;
        state.tasks.start(generation)
    }.await.command()
}
