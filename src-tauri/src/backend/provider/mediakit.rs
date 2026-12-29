use super::*;
use crate::backend::{short_drama_video_depth, subtitle_erase, video_matting};

pub(super) fn is_task(task: &TaskExecutionRecord) -> bool {
    task.adapter_id_snapshot == subtitle_erase::ADAPTER &&
        matches!(task.remote_model_id_snapshot.as_deref(), Some(subtitle_erase::MODEL | video_matting::MODEL
            | super::super::video_upscale::MODEL | short_drama_video_depth::MODEL))
}

fn payload(response: &CapturedHttpResponse) -> BackendResult<Value> {
    let value: Value = serde_json::from_str(&response.body).map_err(|_| BackendError::protocol(
        "AI MediaKit 返回了无效响应", json!({"httpStatus":response.status,"rawResponse":response.body})))?;
    if !response.is_success() || value["success"] == false {
        return Err(BackendError::protocol(value.pointer("/error/message").and_then(Value::as_str)
            .unwrap_or("AI MediaKit 请求失败"), json!({"httpStatus":response.status,"response":value,"retryable":false})));
    }
    Ok(value)
}

impl ProviderRuntime {
    pub(super) async fn submit_mediakit_video_tool(&self, task: &TaskExecutionRecord, attempt_id: &str,
        resolved: &ResolvedGeneration) -> BackendResult<(GenerationSubmission, CapturedHttpResponse)> {
        let context = self.resolve_frozen(task)?;
        let [video] = resolved.videos.as_slice() else {
            return Err(BackendError::validation("媒体处理需要一段视频。", Value::Null));
        };
        let video_url = if let Some(bytes) = &video.bytes {
            let receipt = self.captured_json(task, attempt_id, &context, CapturedJsonRequest {
                phase:"media_upload_authorize",method:Method::POST,
                path:"/api/v1/tools-sync/request-media-upload-url",body:&json!({}),
            }).await?;
            let upload = payload(&receipt)?;
            let upload = upload.get("result").ok_or_else(|| BackendError::protocol("AI MediaKit 未返回上传凭证", Value::Null))?;
            let url = upload["upload_url"].as_str().ok_or_else(|| BackendError::protocol("AI MediaKit 未返回上传地址", Value::Null))?;
            let id = upload["file_id"].as_str().filter(|v| !v.is_empty())
                .ok_or_else(|| BackendError::protocol("AI MediaKit 未返回文件身份", Value::Null))?;
            if upload["method"].as_str() != Some("PUT") {
                return Err(BackendError::protocol("AI MediaKit 返回了未知上传方法", Value::Null));
            }
            let parsed = Url::parse(url)?;
            if !matches!(parsed.scheme(), "http" | "https") {
                return Err(BackendError::protocol("AI MediaKit 返回了无效上传地址", Value::Null));
            }
            // The presigned target gets only its supplied upload headers, never the API key.
            let mut request = self.client().put(url).timeout(std::time::Duration::from_secs(600)).body(bytes.clone());
            let mut content_type = false;
            if let Some(headers) = upload["upload_headers"].as_array() {
                for header in headers {
                    let key = header["key"].as_str().ok_or_else(|| BackendError::protocol("上传请求头缺少名称", Value::Null))?;
                    let value = header["value"].as_str().ok_or_else(|| BackendError::protocol("上传请求头缺少值", Value::Null))?;
                    content_type |= key.eq_ignore_ascii_case("content-type");
                    request = request.header(key, value);
                }
            }
            if !content_type { request = request.header("Content-Type", &video.mime_type); }
            let response = self.http.send_asset(url, request).await?;
            if !response.status().is_success() {
                return Err(BackendError::protocol("AI MediaKit 视频上传失败", json!({"httpStatus":response.status().as_u16(),"retryable":false})));
            }
            if id.starts_with("mediakit://") { id.to_string() } else { format!("mediakit://{id}") }
        } else {
            video.remote_reference.clone().ok_or_else(|| BackendError::validation("视频缺少可读取来源", video.archive()))?
        };
        let mut body = resolved.parameters.clone();
        body["video_url"] = json!(video_url);
        let path = match task.remote_model_id_snapshot.as_deref() {
            Some(video_matting::MODEL) => video_matting::SUBMIT_PATH,
            Some(super::super::video_upscale::MODEL) => super::super::video_upscale::SUBMIT_PATH,
            Some(short_drama_video_depth::MODEL) => {
                body["client_token"] = json!(task.id);
                short_drama_video_depth::SUBMIT_PATH
            }
            _ => subtitle_erase::SUBMIT_PATH,
        };
        let response = self.captured_json(task, attempt_id, &context, CapturedJsonRequest {
            phase:"submit",method:Method::POST,path,body:&body,
        }).await.map_err(|e| ambiguous_paid_submission(&task.id, e))?;
        let task_id = submission_id(&response).map_err(|error| ambiguous_paid_submission(&task.id, error))?;
        Ok((GenerationSubmission::RemoteVideoTask { task_id }, response))
    }
}

pub(super) fn submission_id(response: &CapturedHttpResponse) -> BackendResult<String> {
    let value = payload(response)?;
    value["task_id"].as_str().filter(|id| valid_sp25_task_id(id)).map(str::to_owned).ok_or_else(||
        BackendError::protocol("媒体处理提交回执缺少任务号，请先核对任务，避免重复提交。", json!({"response":value})))
}

pub(super) fn observe(response: &CapturedHttpResponse, remote_id: &str) -> BackendResult<GenerationObservation> {
    let value = payload(response)?;
    if value["task_id"].as_str() != Some(remote_id) {
        return Err(BackendError::protocol("AI MediaKit 返回的任务身份不匹配", json!({"response":value})));
    }
    let status = value["status"].as_str().unwrap_or_default();
    let url = value.pointer("/result/video_url").and_then(Value::as_str).filter(|s| !s.is_empty()).map(ToOwned::to_owned);
    if status == "completed" && url.is_none() {
        return Err(BackendError::protocol("媒体处理任务已完成，但未返回视频地址", json!({"response":value})));
    }
    Ok(GenerationObservation {
        remote_status:match status { "completed"=>"succeeded", "failed"=>"failed", "running"=>"running", other=>other }.to_string(),
        progress:None,video_url:url,audio_url:None,text_content:None,images:vec![],
        failure:(status == "failed").then(|| value["error"].clone()),
    })
}
