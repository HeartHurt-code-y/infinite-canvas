//! Dedicated portrait matting; keep the alpha-bearing WebM returned by MediaKit.
use serde_json::{Value, json};
use tauri::State;
use super::{BackendState, error::{BackendError, CommandResult, IntoCommandResult as _},
    types::{GenerationOperation, MediaType, StartGenerationCommand}};

pub const MODEL: &str = "volcano-portrait-matting";
pub const PROFILE: &str = "mediakit_portrait_matting_v1";
pub const SUBMIT_PATH: &str = "/api/v1/tools/matte-portrait-video";

pub fn schema() -> Value {
    json!({
        "profileVersion":1,"requestProfileId":PROFILE,"resultType":"video",
        "request":{"encoding":"json","path":SUBMIT_PATH,
            "observePath":"/api/v1/tasks/{task_id}","mediaEncoding":PROFILE,
            "parameterContainer":"root","promptMode":"prompt_or_media"},
        "parameters":{"format":{"type":"string","enum":["WEBM"],"default":"WEBM"}}
    })
}

#[tauri::command]
pub async fn start_canvas_video_matting(state: State<'_, BackendState>, mut generation: StartGenerationCommand) -> CommandResult<String> {
    (|| {
        if generation.operation != GenerationOperation::VideoGeneration || generation.generation_count != 1 ||
            !matches!(generation.explicit_media.as_slice(), [input] if input.target.media_type() == MediaType::Video) ||
            !generation.prompt.is_empty() || generation.parameters.get("format").and_then(Value::as_str) != Some("WEBM") {
            return Err(BackendError::validation("智能抠像需要一段视频，输出格式为透明 WebM。", Value::Null));
        }
        // The tool owns its contract. Never forward unrelated generation parameters.
        generation.parameters = json!({"format":"WEBM"});
        generation.model_definition_id = state.storage.ensure_canvas_media_tool(
            &generation.provider_connection_id, MODEL, "智能抠像", GenerationOperation::VideoGeneration, schema())?;
        state.tasks.start(generation)
    })().command()
}
