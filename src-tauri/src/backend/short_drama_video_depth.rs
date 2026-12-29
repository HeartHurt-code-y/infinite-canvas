use serde_json::{Value, json};
use tauri::State;

use super::{
    BackendState,
    error::{BackendError, CommandResult, IntoCommandResult as _},
    provider_adapter::MEDIAKIT_ADAPTER_ID,
    types::{GenerationOperation, MediaType, StartGenerationCommand},
};

pub const MODEL: &str = "volcano-video-depth";
pub const PROFILE: &str = "mediakit_video_depth_v1";
pub const SUBMIT_PATH: &str = "/api/v1/tools/video-depth";
pub const NAME: &str = "深度动作捕捉（AI MediaKit）";

pub fn schema() -> Value {
    json!({
        "profileVersion": 1, "requestProfileId": PROFILE, "resultType": "video",
        "request": {
            "encoding": "json", "path": SUBMIT_PATH, "observePath": "/api/v1/tasks/{task_id}",
            "mediaEncoding": PROFILE, "parameterContainer": "root", "promptMode": "prompt_or_media"
        },
        "parameters": { "model": { "type": "string", "enum": ["standard"], "default": "standard" } }
    })
}

#[tauri::command]
pub fn start_short_drama_video_depth(state: State<'_, BackendState>, mut generation: StartGenerationCommand) -> CommandResult<String> {
    (|| {
        if generation.operation != GenerationOperation::VideoGeneration || generation.generation_count != 1
            || !matches!(generation.explicit_media.as_slice(), [input] if input.target.media_type() == MediaType::Video)
            || !generation.prompt.is_empty()
        {
            return Err(BackendError::validation("深度动捕需要一段原片视频。", Value::Null));
        }
        let provider = state.storage.get_provider_connection(&generation.provider_connection_id)?;
        if !provider.enabled || provider.paused || provider.adapter_id != MEDIAKIT_ADAPTER_ID {
            return Err(BackendError::validation("请选择已启用的火山 AI MediaKit 连接。", Value::Null));
        }
        generation.parameters = json!({ "model": "standard" });
        generation.model_definition_id = state.storage.ensure_canvas_media_tool(
            &generation.provider_connection_id, MODEL, NAME, GenerationOperation::VideoGeneration, schema())?;
        state.tasks.start(generation)
    })().command()
}
