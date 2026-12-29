use super::*;
use crate::backend::canvas_image::{TOPAZ_IMAGE_MODEL, TOPAZ_IMAGE_SUBMIT_PATH, topaz_image_model_name};
use crate::backend::video_upscale;
use std::io::Cursor;

pub(super) fn is_task(task: &TaskExecutionRecord) -> bool {
    task.adapter_id_snapshot == super::super::provider_adapter::TOPAZ_ADAPTER_ID &&
        task.remote_model_id_snapshot.as_deref() == Some(video_upscale::TOPAZ_MODEL)
}

pub(super) fn is_image_task(task: &TaskExecutionRecord) -> bool {
    task.adapter_id_snapshot == super::super::provider_adapter::TOPAZ_ADAPTER_ID
        && task.remote_model_id_snapshot.as_deref() == Some(TOPAZ_IMAGE_MODEL)
}

fn payload(response: &CapturedHttpResponse) -> BackendResult<Value> {
    let value: Value = serde_json::from_str(&response.body).map_err(|_| BackendError::protocol(
        "Topaz Labs 返回了无效响应", json!({"httpStatus":response.status,"rawResponse":response.body})))?;
    if !response.is_success() {
        return Err(BackendError::protocol(value["message"].as_str().unwrap_or("Topaz Labs 请求失败"),
            json!({"httpStatus":response.status,"response":value,"retryable":false})));
    }
    Ok(value)
}

impl ProviderRuntime {
    pub(super) async fn submit_topaz_image(
        &self,
        task: &TaskExecutionRecord,
        attempt_id: &str,
        resolved: &ResolvedGeneration,
    ) -> BackendResult<(GenerationSubmission, CapturedHttpResponse)> {
        let image = super::image_upscale::upscale_image_input(resolved)?;
        let bytes = image.bytes.as_deref().ok_or_else(|| {
            BackendError::validation("未能读取高清原图，请重新选择图片。", Value::Null)
        })?;
        let model = topaz_image_model_name(&resolved.parameters["upscale_model"])?;
        let scale = match resolved.parameters["outscale"].as_u64() {
            Some(scale @ (2 | 4 | 6)) => scale as u32,
            _ => return Err(BackendError::validation("请选择 2 倍、4 倍或 6 倍放大。", Value::Null)),
        };
        let (width, height) = super::image_upscale::upscale_output_dimensions(bytes, scale)?;
        let (bytes, file_name, mime) = match image.mime_type.as_str() {
            "image/jpeg" | "image/png" | "image/tiff" => (bytes.to_vec(), image.file_name.clone(), image.mime_type.as_str()),
            _ => {
                let decoded = image::load_from_memory(bytes).map_err(|_| {
                    BackendError::validation("无法转换高清原图，请换用 JPEG 或 PNG 图片。", Value::Null)
                })?;
                let mut png = Cursor::new(Vec::new());
                decoded.write_to(&mut png, image::ImageFormat::Png).map_err(|_| {
                    BackendError::validation("无法将高清原图转换为 PNG。", Value::Null)
                })?;
                (png.into_inner(), "source.png".into(), "image/png")
            }
        };
        let context = self.resolve_frozen(task)?;
        let url = endpoint(&context.base_url, TOPAZ_IMAGE_SUBMIT_PATH)?;
        let fields = json!({ "model": model, "output_width": width, "output_height": height, "output_format": "png" });
        let file = multipart::Part::bytes(bytes).file_name(file_name.clone()).mime_str(mime)?;
        let form = multipart::Form::new().part("image", file).text("model", model)
            .text("output_width", width.to_string()).text("output_height", height.to_string()).text("output_format", "png");
        let call_id = Uuid::new_v4().to_string();
        self.lifecycle.commit(&task.id, GenerationLifecycleFact::ProviderCallPrepared {
            call_id: call_id.clone(), attempt_id: attempt_id.into(), phase: "submit".into(),
            request: json!({ "providerConnectionId": context.provider_connection_id, "adapterId": context.adapter_id,
                "method": "POST", "url": sanitize_url(&url), "bodyType": "multipart", "fields": fields,
                "file": { "field": "image", "fileName": file_name, "mimeType": mime, "source": image.archive() } }),
        })?;
        let request = self.client().post(url).header("X-API-Key", &context.api_key).multipart(form);
        let response = self.send_captured(task, &call_id, "Topaz 图片高清提交", request, "submit").await
            .map_err(|error| ambiguous_paid_submission(&task.id, error))?;
        if !response.is_success() {
            require_success(&response).map_err(|error| ambiguous_paid_submission(&task.id, error))?;
        }
        let task_id = image_submission_id(&response).ok_or_else(|| accepted_without_remote_id_error(
            "Topaz 已受理但未返回可查询的任务号，请到供应商后台核对后再决定是否重试。",
            json!({ "httpStatus": response.status, "rawResponse": response.body }),
        ))?;
        Ok((GenerationSubmission::RemoteImageTask { task_id }, response))
    }

    pub(super) async fn observe_topaz_image(
        &self,
        task: &TaskExecutionRecord,
        attempt_id: &str,
        context: &ResolvedProviderContext,
        response: &CapturedHttpResponse,
    ) -> BackendResult<GenerationObservation> {
        let value = payload(response)?;
        let status = value["status"].as_str().unwrap_or_default().to_ascii_lowercase();
        let mut images = Vec::new();
        let remote_status = match status.as_str() {
            "completed" => {
                let id = task.remote_task_id.as_deref().unwrap_or_default();
                let path = checked_observe_path(render_observe_template("/image/v1/download/{task_id}", id))?;
                let download = self.captured_json(task, attempt_id, context, CapturedJsonRequest {
                    phase: "download_url", method: Method::GET, path: &path, body: &Value::Null,
                }).await?;
                let download = payload(&download)?;
                let url = download["download_url"].as_str()
                    .filter(|url| Url::parse(url).is_ok_and(|url| url.scheme() == "https"))
                    .ok_or_else(|| BackendError::protocol("Topaz 任务已完成，但未返回可下载的图片地址。", redact_request_value(&download)))?;
                images.push(ImageSource::Url { url: url.to_owned(), layer: None });
                "succeeded"
            }
            "failed" | "canceled" | "cancelled" => "failed",
            "processing" | "running" => "running",
            "pending" | "queued" | "initializing" => "queued",
            _ => return Err(BackendError::protocol("Topaz 未返回有效的图片任务状态。", redact_request_value(&value))),
        };
        Ok(GenerationObservation {
            remote_status: remote_status.into(),
            progress: value.get("progress").and_then(parse_progress),
            video_url: None, audio_url: None, text_content: None, images,
            failure: (remote_status == "failed").then(|| json!({
                "failReason": value["error"].as_str().or_else(|| value["message"].as_str()).unwrap_or("Topaz 图片高清处理失败。"),
            })),
        })
    }

    pub(super) async fn submit_topaz_video(&self, task: &TaskExecutionRecord, attempt_id: &str,
        resolved: &ResolvedGeneration) -> BackendResult<(GenerationSubmission, CapturedHttpResponse)> {
        let context = self.resolve_frozen(task)?;
        let [video] = resolved.videos.as_slice() else { return Err(BackendError::validation("视频高清需要一段视频。", Value::Null)); };
        let bytes = video.bytes.as_ref().ok_or_else(|| BackendError::validation("未能读取高清原视频。", Value::Null))?;
        let params = &resolved.parameters;
        let width = params["source_width"].as_f64().unwrap_or(0.0);
        let height = params["source_height"].as_f64().unwrap_or(0.0);
        if width <= 0.0 || height <= 0.0 { return Err(BackendError::validation("未能读取原视频尺寸。", Value::Null)); }
        let long = video_upscale::resolution_long_side(params["resolution"].as_str().unwrap_or_default())? as f64;
        let scale = long / width.max(height);
        let round4 = |v: f64| ((v * scale / 4.0).ceil() as u32) * 4;
        let extension = std::path::Path::new(&video.file_name).extension().and_then(|s| s.to_str()).unwrap_or("mp4").to_ascii_lowercase();
        let allowed = ["3gp","avi","dv","flv","m1v","m2t","m2ts","m2v","m4v","mkv","mov","mp4","mpeg","mpg","mts","mxf","ser","ts","vob","webm","wmv"];
        if !allowed.contains(&extension.as_str()) { return Err(BackendError::validation("Topaz Labs 不支持此视频封装格式。", Value::Null)); }
        let interpolate = params["specifiedModel"] == "apo-8";
        let mut filters = vec![json!({"model":"prob-4","auto":"Auto"})];
        if interpolate { filters.push(json!({"model":"apo-8","fps":params["fps"],"slowmo":params["slowmo"]})); }
        let body = json!({"source":{"container":extension},"filters":filters,
            "output":{"resolution":{"width":round4(width),"height":round4(height)},
                "frameRate":if interpolate { params["fps"].clone() } else { params["source_fps"].clone() },
                "audioTransfer":if params["slowmo"].as_u64().unwrap_or(1)>1 { "None" } else { "Copy" },
                "audioCodec":"AAC","videoEncoder":"H264","container":"mp4"}});
        let receipt = self.captured_json(task, attempt_id, &context, CapturedJsonRequest {
            phase:"submit",method:Method::POST,path:"/video/express",body:&body,
        }).await.map_err(|e| ambiguous_paid_submission(&task.id,e))?;
        let value = payload(&receipt).map_err(|e| ambiguous_paid_submission(&task.id,e))?;
        let id = value["requestId"].as_str().filter(|s| Uuid::parse_str(s).is_ok()).ok_or_else(||
            ambiguous_paid_submission(&task.id,BackendError::protocol("Topaz 回执缺少任务号，请先核对任务，避免重复提交。",json!({"response":value}))))?;
        let upload = async {
            let urls = value["uploadUrls"].as_array().ok_or_else(|| BackendError::protocol("Topaz 未返回视频上传地址。",Value::Null))?;
            let [url] = urls.as_slice() else { return Err(BackendError::protocol("Topaz Express 返回了异常的上传地址数量。",Value::Null)); };
            let url = url.as_str().ok_or_else(|| BackendError::protocol("Topaz 上传地址无效。",Value::Null))?;
            if Url::parse(url)?.scheme() != "https" { return Err(BackendError::protocol("Topaz 未返回 HTTPS 上传地址。",Value::Null)); }
            // The single presigned PUT starts processing. Never send the Topaz API key to storage.
            let request = self.client().put(url).timeout(std::time::Duration::from_secs(600))
                .header("Content-Type", &video.mime_type).body(bytes.clone());
            let response = self.http.send_asset(url, request).await?;
            if !response.status().is_success() { return Err(BackendError::protocol("Topaz 视频上传失败。",json!({"httpStatus":response.status().as_u16()}))); }
            Ok::<_,BackendError>(())
        }.await;
        if let Err(failure) = upload {
            return Err(ambiguous_paid_submission(&task.id,BackendError::protocol(
                "Topaz 已创建任务，但上传回执异常，请先核对远程任务，避免重复提交。",
                json!({"remoteTaskId":id,"cause":failure.to_string(),"retryable":false}))));
        }
        Ok((GenerationSubmission::RemoteVideoTask { task_id:id.to_string() },receipt))
    }
}

pub(super) fn image_submission_id(response: &CapturedHttpResponse) -> Option<String> {
    let value: Value = serde_json::from_str(&response.body).ok()?;
    value["process_id"].as_str().filter(|id| Uuid::parse_str(id).is_ok()).map(str::to_owned)
}

pub(super) fn observe(response: &CapturedHttpResponse) -> BackendResult<GenerationObservation> {
    let value = payload(response)?;
    let status = value["status"].as_str().unwrap_or_default();
    let url = value.pointer("/download/url").and_then(Value::as_str).filter(|s| !s.is_empty()).map(ToOwned::to_owned);
    if status == "complete" && url.is_none() { return Err(BackendError::protocol("Topaz 任务已完成，但未返回成片地址。",json!({"response":value}))); }
    Ok(GenerationObservation { remote_status:match status {
        "complete"=>"succeeded","failed"|"canceled"|"cancelled"=>"failed","processing"|"preprocessing"|"postprocessing"|"initializing"=>"running",_=>"queued",
    }.into(),progress:value["progress"].as_f64().map(|p|p.clamp(0.0,100.0)),video_url:url,audio_url:None,text_content:None,images:vec![],
        failure:matches!(status,"failed"|"canceled"|"cancelled").then(||json!({"message":value["message"],"code":value["errorCode"]})) })
}
