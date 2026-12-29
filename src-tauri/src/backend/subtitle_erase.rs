//! LibTV's dedicated subtitle eraser, using the public AI MediaKit contract.
use serde_json::{Value, json};
use tauri::State;
use super::{BackendState, error::{BackendError, CommandResult, IntoCommandResult as _},
    types::{GenerationOperation, MediaType, StartGenerationCommand}};

pub const ADAPTER: &str = "volcengine_mediakit_v1";
pub const MODEL: &str = "volcano-subtitle-eraser";
pub const PROFILE: &str = "mediakit_subtitle_erase_v1";
pub const SUBMIT_PATH: &str = "/api/v1/tools/erase-video-subtitle-pro";

pub fn schema() -> Value {
    json!({
        "profileVersion":1,"requestProfileId":PROFILE,"resultType":"video",
        "request":{"encoding":"json","path":SUBMIT_PATH,
            "observePath":"/api/v1/tasks/{task_id}","mediaEncoding":PROFILE,
            "parameterContainer":"root","promptMode":"prompt_or_media"},
        "parameters":{
            "mode":{"type":"string","enum":["Subtitle","Text"],"default":"Subtitle"},
            "erase_ratio_location":{"type":"array"}
        }
    })
}

#[tauri::command]
pub async fn start_canvas_subtitle_erase(state: State<'_, BackendState>, mut generation: StartGenerationCommand) -> CommandResult<String> {
    (|| {
        if generation.operation != GenerationOperation::VideoGeneration || generation.generation_count != 1 ||
            !matches!(generation.explicit_media.as_slice(), [input] if input.target.media_type() == MediaType::Video) ||
            !generation.prompt.is_empty() {
            return Err(BackendError::validation("请选择一段视频进行去字幕。", Value::Null));
        }
        // Validate encoding completeness; vendor capability limits stay with the server.
        match generation.parameters["mode"].as_str() {
            Some("Subtitle") => {},
            Some("Text") if generation.parameters["erase_ratio_location"].as_array().is_some_and(|v| !v.is_empty()) => {},
            _ => return Err(BackendError::validation("请先框选字幕区域。", Value::Null)),
        }
        generation.model_definition_id = state.storage.ensure_canvas_media_tool(
            &generation.provider_connection_id, MODEL, "去字幕", GenerationOperation::VideoGeneration, schema())?;
        state.tasks.start(generation)
    })().command()
}
