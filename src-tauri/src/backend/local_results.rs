use std::{
    collections::{HashMap, VecDeque},
    io::Cursor,
    path::{Path, PathBuf},
    sync::{Arc, Mutex},
    time::Duration,
};

use base64::{Engine as _, engine::general_purpose::STANDARD};
use rand::Rng as _;
use serde_json::{Value, json};
use sha2::{Digest, Sha256};
use tauri_plugin_log::log::{error, info, warn};
use tokio::io::AsyncWriteExt;
use uuid::Uuid;

use super::{
    error::{BackendError, BackendResult},
    gateway_profile::GatewayProfile,
    provider::{GenerationSubmission, ImageSource, ProviderRuntime, ResultDownloadAuth, parse_task_image_observation, parse_task_image_submission, redact_url_string},
    provider_adapter::{MOYU_ADAPTER_ID, is_dreamina_video_gateway},
    provider_http::ProviderHttp,
    result_transfer::{
        TransferPolicy, TransferProgress, download_result, is_retryable_transfer,
        production_policy,
    },
    staging::fake_ip_aware_streaming_download_client,
    storage::{GenerationLifecycleFact, GenerationTaskLifecycle, Storage, now_ms},
    types::{GenerationResultRecord, MediaType, SaveStatus},
};

/// 把图片来源序列化为结果记录的 `source` 归档字段。Seedream 图层拆分场景下，
/// 图层元数据（zIndex/name/description/boundingBox）一并写入，供前端把每个图层
/// 单独落为可编辑对象。
fn source_archive(source: &ImageSource) -> Value {
    match source {
        ImageSource::Url { url, layer } => {
            let mut archive = json!({ "kind": "url", "url": url });
            if let Some(layer) = layer {
                archive["layer"] = json!({
                    "zIndex": layer.z_index,
                    "name": layer.name,
                    "description": layer.description,
                    "boundingBox": layer.bounding_box,
                });
            }
            archive
        }
        ImageSource::Base64 { layer, .. } => {
            let mut archive = json!({ "kind": "base64", "storedInRawProviderResponse": true });
            if let Some(layer) = layer {
                archive["layer"] = json!({
                    "zIndex": layer.z_index,
                    "name": layer.name,
                    "description": layer.description,
                    "boundingBox": layer.bounding_box,
                });
            }
            archive
        }
    }
}

fn image_size_adjustment(logical_request: &Value, bytes: &[u8]) -> Option<Value> {
    let requested = super::model_schema::explicit_gpt_image_size(logical_request)?;
    let (width, height) = requested.split_once('x')?;
    let expected = (width.parse::<u32>().ok()?, height.parse::<u32>().ok()?);
    let actual = image::ImageReader::new(Cursor::new(bytes)).with_guessed_format().ok()?.into_dimensions().ok()?;
    (expected != actual).then(|| json!({
        "requested": requested,
        "actual": format!("{}x{}", actual.0, actual.1),
    }))
}

/// 从供应商的原始响应正文里取出指定结果索引的 `b64_json`。
///
/// `result_index` 是 1 起的业务索引，对应 `data[]` 中的 `result_index - 1` 项；
/// 空字符串与缺失字段都视为「没有可用的 Base64」，由调用方决定是报错还是保留原始错误。
fn base64_from_provider_response(raw: &str, result_index: u32) -> Option<String> {
    let value: Value = serde_json::from_str(raw).ok()?;
    value
        .get("data")
        .and_then(Value::as_array)
        .and_then(|items| items.get(result_index.saturating_sub(1) as usize))
        .and_then(|item| item.get("b64_json"))
        .and_then(Value::as_str)
        .filter(|value| !value.is_empty())
        .map(ToOwned::to_owned)
}

fn signed_video_url_expired(error: &BackendError) -> bool {
    matches!(error, BackendError::Protocol { details, .. } if details
        .get("httpStatus")
        .and_then(Value::as_u64)
        .is_some_and(|status| matches!(status, 401 | 403 | 410)))
}

fn video_result_transfer_policy(remote_model_id: Option<&str>) -> TransferPolicy {
    let mut policy = production_policy();
    // Fetch one complete representation instead of probing and splitting this
    // model's result proxy, which could select a different rendition for Range.
    if remote_model_id
        .is_some_and(|model| model.trim().eq_ignore_ascii_case("dreamina-seedance-2.5"))
    {
        policy.max_parts = 1;
    }
    policy
}

/// One reservation corresponds to one GET, including a resumed Range GET.
/// Clones of the service share this limiter across concurrent saves.
struct PerUseDownloadLimiter {
    requests: tokio::sync::Mutex<HashMap<String, VecDeque<tokio::time::Instant>>>,
    limit: usize,
    window: Duration,
}

impl PerUseDownloadLimiter {
    fn new(limit: usize, window: Duration) -> Self {
        Self {
            requests: tokio::sync::Mutex::new(HashMap::new()),
            limit,
            window,
        }
    }

    async fn acquire(&self, source: &str) {
        loop {
            let wait = {
                let mut all_requests = self.requests.lock().await;
                let requests = all_requests.entry(source.to_string()).or_default();
                let now = tokio::time::Instant::now();
                while requests
                    .front()
                    .is_some_and(|oldest| now.duration_since(*oldest) >= self.window)
                {
                    requests.pop_front();
                }
                if requests.len() < self.limit {
                    requests.push_back(now);
                    return;
                }
                requests
                    .front()
                    .copied()
                    .expect("full window has an oldest request")
                    + self.window
                    - now
            };
            tokio::time::sleep(wait).await;
        }
    }
}

#[derive(Clone)]
pub struct LocalResultService {
    storage: Arc<Storage>,
    lifecycle: GenerationTaskLifecycle,
    client: ProviderHttp,
    downloads_directory: PathBuf,
    /// 普通结果直链下载复用生成请求的身份；按次系列使用无 Key 的签名直链。
    /// 这里持有供应商运行时，以便按冻结任务身份续签过期直链。
    providers: ProviderRuntime,
    sp25_download_limiter: Arc<PerUseDownloadLimiter>,
}

impl LocalResultService {
    pub(super) fn new(
        storage: Arc<Storage>,
        lifecycle: GenerationTaskLifecycle,
        client: ProviderHttp,
        downloads_directory: PathBuf,
        providers: ProviderRuntime,
    ) -> Self {
        Self {
            storage,
            lifecycle,
            client,
            downloads_directory,
            providers,
            sp25_download_limiter: Arc::new(PerUseDownloadLimiter::new(
                10,
                Duration::from_secs(60),
            )),
        }
    }

    /// 按任务冻结的连接快照解析下载鉴权上下文。
    ///
    /// 这是尽力而为的增强：任务记录缺失、供应商连接已删除或凭据已撤销时返回空上下文，
    /// 下载退回原来的裸 GET，不因为拿不到身份而让保存失败。
    fn download_auth(&self, task_id: &str) -> ResultDownloadAuth {
        let Ok(task) = self.storage.get_task_execution(task_id) else {
            return ResultDownloadAuth::default();
        };
        if task.operation == super::types::GenerationOperation::SpeechGeneration {
            return if task.adapter_id_snapshot == super::provider_adapter::ATLASCLOUD_ADAPTER_ID {
                ResultDownloadAuth::public_audio()
            } else {
                // Mureka returns a CDN URL. The gateway credential stays on the API host.
                ResultDownloadAuth::default()
            };
        }
        Some(task)
            // Topaz returns a signed storage URL. Its API key is only for the API host.
            .filter(|task| !(task.adapter_id_snapshot == super::provider_adapter::TOPAZ_ADAPTER_ID
                && task.remote_model_id_snapshot.as_deref() == Some(super::canvas_image::TOPAZ_IMAGE_MODEL)))
            .and_then(|task| self.providers.resolve_frozen(&task).ok())
            .map(|context| ResultDownloadAuth::from_context(&context))
            .unwrap_or_default()
    }

    fn is_sp25_video_result(&self, task_id: &str) -> BackendResult<bool> {
        // 已注册网关家族（按次系列、RD、PixVerse、草稿样片、饭众烟）的产物是带
        // 签名的直链，保存时重查原任务续签。
        //
        // **不是「登记了家族档案」就等于签名直链**：Atlas Cloud 的视频产物是公开
        // 托管链接，续签端点（`/v1/video/generations/{id}`）在 Atlas 上不存在，
        // 误判会让一次成功的生成在下载阶段 404 失败。
        let task = self.storage.get_task_execution(task_id)?;
        Ok(GatewayProfile::from_task(&task).is_some_and(GatewayProfile::uses_signed_result_url))
    }

    fn sp25_download_source(&self, task_id: &str) -> BackendResult<String> {
        let task = self.storage.get_task_execution(task_id)?;
        Ok(url::Url::parse(&task.base_url_snapshot)
            .map(|url| url.origin().ascii_serialization())
            .unwrap_or(task.provider_connection_id))
    }

    async fn refresh_sp25_result_url(
        &self,
        record: &mut GenerationResultRecord,
    ) -> BackendResult<String> {
        if record.source.get("kind").and_then(Value::as_str) != Some("url") {
            return Err(BackendError::validation(
                "按次视频结果缺少可续签的 URL 来源",
                json!({ "taskId": record.task_id, "resultIndex": record.result_index }),
            ));
        }
        let task = self.storage.get_task_execution(&record.task_id)?;
        let fresh_url = self.providers.refresh_sp25_video_url(&task).await?;
        record.source["url"] = Value::String(fresh_url.clone());
        self.persist_result(record).await?;
        Ok(fresh_url)
    }

    async fn persist_result(&self, result: &GenerationResultRecord) -> BackendResult<()> {
        self.lifecycle.commit_waiting_for_database(
            &result.task_id,
            GenerationLifecycleFact::ResultChanged {
                result: result.clone(),
            },
        ).await?;
        Ok(())
    }

    pub fn pending_image_results(
        &self,
        task_id: &str,
        call_id: &str,
        sources: &[ImageSource],
    ) -> Vec<GenerationResultRecord> {
        sources
            .iter()
            .enumerate()
            .map(|(offset, source)| GenerationResultRecord {
                display_name: None,
                task_id: task_id.to_string(),
                result_index: (offset + 1) as u32,
                media_type: MediaType::Image,
                remote_task_id: None,
                source: {
                    let mut archive = source_archive(source);
                    archive["providerCallId"] = json!(call_id);
                    archive
                },
                save_status: SaveStatus::Pending,
                final_path: None,
                relative_path: None,
                byte_size: None,
                mime_type: None,
                sha256: None,
                saved_at: None,
                error: None,
            })
            .collect()
    }

    /// 语音合成的待写记录：音频字节由供应商同步返回，没有可再下载的直链，
    /// `source` 记成二进制来源。
    pub fn pending_audio_result(
        &self,
        task_id: &str,
        call_id: Option<&str>,
        mime_type: &str,
        byte_size: u64,
    ) -> GenerationResultRecord {
        GenerationResultRecord {
            display_name: None,
            task_id: task_id.to_string(),
            result_index: 1,
            media_type: MediaType::Audio,
            remote_task_id: None,
            source: json!({
                "kind": "binary",
                "providerCallId": call_id,
                "mimeType": mime_type,
                "byteSize": byte_size,
            }),
            save_status: SaveStatus::Pending,
            final_path: None,
            relative_path: None,
            byte_size: Some(byte_size),
            mime_type: Some(mime_type.to_string()),
            sha256: None,
            saved_at: None,
            error: None,
        }
    }

    pub fn pending_remote_audio_result(
        &self, task_id: &str, remote_task_id: &str, url: &str,
    ) -> GenerationResultRecord {
        let mut result = self.pending_audio_result(task_id, None, "audio/mpeg", 0);
        result.remote_task_id = Some(remote_task_id.to_owned());
        result.byte_size = None;
        result.source = json!({ "kind": "url", "url": url });
        result
    }

    pub fn pending_video_result(
        &self,
        task_id: &str,
        remote_task_id: &str,
        video_url: &str,
    ) -> GenerationResultRecord {
        GenerationResultRecord {
            display_name: None,
            task_id: task_id.to_string(),
            result_index: 1,
            media_type: MediaType::Video,
            remote_task_id: Some(remote_task_id.to_string()),
            source: json!({ "kind": "url", "url": video_url }),
            save_status: SaveStatus::Pending,
            final_path: None,
            relative_path: None,
            byte_size: None,
            mime_type: None,
            sha256: None,
            saved_at: None,
            error: None,
        }
    }

    pub fn pending_video_content_result(
        &self,
        task_id: &str,
        remote_task_id: &str,
    ) -> GenerationResultRecord {
        GenerationResultRecord {
            display_name: None,
            task_id: task_id.to_string(),
            result_index: 1,
            media_type: MediaType::Video,
            remote_task_id: Some(remote_task_id.to_string()),
            source: json!({ "kind": "content", "remoteTaskId": remote_task_id }),
            save_status: SaveStatus::Pending,
            final_path: None,
            relative_path: None,
            byte_size: None,
            mime_type: None,
            sha256: None,
            saved_at: None,
            error: None,
        }
    }

    pub async fn save_images<F, P>(
        &self,
        task_id: &str,
        sources: Vec<ImageSource>,
        mut on_ready: F,
        on_progress: P,
    ) -> BackendResult<Vec<GenerationResultRecord>>
    where
        F: FnMut(&GenerationResultRecord, Option<String>) + Send,
        P: FnMut(u32, TransferProgress) + Send + 'static,
    {
        let total = sources.len();
        info!("[save] 开始保存图片结果: taskId={task_id}, 共 {total} 个结果待处理");
        // 先把所有结果登记为 writing 并通知前端。这样多结果响应可以同时显示，
        // 不会因为第一个文件下载较慢而延迟后续结果的预览。
        let mut pending = Vec::with_capacity(sources.len());
        for (offset, source) in sources.into_iter().enumerate() {
            let result_index = (offset + 1) as u32;
            info!(
                "[save] 处理图片结果 {}/{}: taskId={}, resultIndex={}, 来源={}",
                offset + 1,
                total,
                task_id,
                result_index,
                match &source {
                    ImageSource::Url { url, .. } => format!("url（{}）", redact_url_string(url)),
                    ImageSource::Base64 { .. } => "base64".to_string(),
                }
            );
            let mut record = self.storage.get_result(task_id, result_index)?;
            record.save_status = SaveStatus::Writing;
            self.persist_result(&record).await?;
            on_ready(&record, preview_source(&source, MediaType::Image));
            pending.push((source, record));
        }

        let mut records = Vec::with_capacity(pending.len());
        // 下载鉴权按任务解析一次：同一个任务的全部结果共用同一份冻结连接身份。
        let auth = self.download_auth(task_id);
        let on_progress = Arc::new(Mutex::new(on_progress));
        for (source, mut record) in pending {
            let result_index = record.result_index;
            let result = match source {
                ImageSource::Url { url, .. } => {
                    let progress = Arc::clone(&on_progress);
                    match self
                        .download_with_retry(
                            &url,
                            &auth,
                            &self.download_part_path(task_id, result_index),
                            {
                                move |progress_update| {
                                    (progress
                                        .lock()
                                        .unwrap_or_else(|poisoned| poisoned.into_inner()))(
                                        result_index,
                                        progress_update,
                                    );
                                }
                            },
                        )
                        .await
                    {
                        Ok(bytes) => Ok(bytes),
                        Err(error) => self.fallback_to_base64(task_id, result_index, &url, error),
                    }
                }
                ImageSource::Base64 { data, .. } => decode_base64_image(&data),
            }
            .and_then(|bytes| self.prepare_bytes(bytes, MediaType::Image));

            match result {
                Ok(prepared) => match self
                    .commit_prepared(task_id, result_index, None, MediaType::Image, prepared, false)
                    .await
                {
                    Ok(saved) => record = saved,
                    Err(error) => {
                        record.save_status = match error {
                            BackendError::Conflict(_) => SaveStatus::Conflict,
                            _ => SaveStatus::Failed,
                        };
                        record.error = Some(error.runtime_record());
                        error!(
                            "[save] 图片结果提交写入失败: taskId={}, resultIndex={}, 保存状态={}, 错误: {}",
                            task_id,
                            result_index,
                            record.save_status.as_str(),
                            record
                                .error
                                .as_ref()
                                .map(|error| error.to_string())
                                .unwrap_or_default()
                        );
                        self.persist_result(&record).await?;
                    }
                },
                Err(error) => {
                    record.save_status = SaveStatus::Failed;
                    record.error = Some(error.runtime_record());
                    error!(
                        "[save] 图片结果下载或解码失败: taskId={}, resultIndex={}, 保存状态=failed, 错误: {}",
                        task_id,
                        result_index,
                        record
                            .error
                            .as_ref()
                            .map(|error| error.to_string())
                            .unwrap_or_default()
                    );
                    self.persist_result(&record).await?;
                }
            }
            records.push(record);
        }
        Ok(records)
    }

    /// 直接落盘音频字节（语音合成：供应商同步返回音频二进制，没有直链可下载）。
    ///
    /// 记录先由生命周期事实登记为 pending，这里接着写文件；保存失败按既有口径
    /// 落 `failed` / `conflict`，不把「已计费但没落盘」写成成功。
    pub async fn save_audio(
        &self,
        task_id: &str,
        bytes: Vec<u8>,
        mime_type: &str,
        extension: &str,
        mut on_ready: impl FnMut(&GenerationResultRecord, Option<String>) + Send,
    ) -> BackendResult<GenerationResultRecord> {
        info!(
            "[save] 开始保存音频结果: taskId={task_id}, MIME={mime_type}, 扩展名={extension}, 字节 {}",
            bytes.len()
        );
        let mut record = self.storage.get_result(task_id, 1)?;
        record.save_status = SaveStatus::Writing;
        self.persist_result(&record).await?;
        // 音频已经是本地字节，没有可即时预览的 URL：预览由最终落盘路径承担。
        on_ready(&record, None);

        let result = self.prepare_bytes(bytes, MediaType::Audio);
        match result {
            Ok(prepared) => match self
                .commit_prepared(task_id, 1, None, MediaType::Audio, prepared, false)
                .await
            {
                Ok(saved) => {
                    if let Some(call_id) = saved.source["providerCallId"].as_str() {
                        self.lifecycle.discard_audio_receipt(call_id);
                    }
                    Ok(saved)
                }
                Err(error) => {
                    record.save_status = match error {
                        BackendError::Conflict(_) => SaveStatus::Conflict,
                        _ => SaveStatus::Failed,
                    };
                    record.error = Some(error.runtime_record());
                    error!(
                        "[save] 音频结果提交写入失败: taskId={}, 保存状态={}, 错误: {}",
                        task_id,
                        record.save_status.as_str(),
                        record
                            .error
                            .as_ref()
                            .map(|error| error.to_string())
                            .unwrap_or_default()
                    );
                    self.persist_result(&record).await?;
                    Ok(record)
                }
            },
            Err(error) => {
                record.save_status = SaveStatus::Failed;
                record.error = Some(error.runtime_record());
                error!(
                    "[save] 音频结果校验失败: taskId={}, 保存状态=failed, 错误: {}",
                    task_id,
                    record
                        .error
                        .as_ref()
                        .map(|error| error.to_string())
                        .unwrap_or_default()
                );
                self.persist_result(&record).await?;
                Ok(record)
            }
        }
    }

    pub async fn save_video(
        &self,
        task_id: &str,
        remote_task_id: &str,
        video_url: &str,
        mut on_ready: impl FnMut(&GenerationResultRecord, Option<String>) + Send,
        on_progress: impl FnMut(TransferProgress) + Send + 'static,
    ) -> BackendResult<GenerationResultRecord> {
        info!(
            "[save] 开始保存视频结果: taskId={}, remoteTaskId={}, url={}",
            task_id,
            remote_task_id,
            redact_url_string(video_url)
        );
        let mut record = GenerationResultRecord {
            display_name: None,
            task_id: task_id.to_string(),
            result_index: 1,
            media_type: MediaType::Video,
            remote_task_id: Some(remote_task_id.to_string()),
            source: json!({ "kind": "url", "url": video_url }),
            save_status: SaveStatus::Pending,
            final_path: None,
            relative_path: None,
            byte_size: None,
            mime_type: None,
            sha256: None,
            saved_at: None,
            error: None,
        };
        self.persist_result(&record).await?;
        record.save_status = SaveStatus::Writing;
        self.persist_result(&record).await?;
        on_ready(&record, Some(video_url.to_string()));

        let task = self.storage.get_task_execution(task_id)?;
        let result = if is_dreamina_video_gateway(&task.adapter_id_snapshot, task.remote_model_id_snapshot.as_deref()) {
            self.prepare_gateway_video(&record, &task, Some(video_url), on_progress).await
        } else {
            let downloaded = if GatewayProfile::from_task(&task).is_some_and(GatewayProfile::uses_signed_result_url) {
                self.download_sp25_video_with_refresh(&mut record, video_url, false, on_progress)
                    .await
            } else {
                self.download_video_with_retry(
                    task_id,
                    video_url,
                    &self.download_auth(task_id),
                    &self.download_part_path(task_id, 1),
                    on_progress,
                )
                .await
            };
            downloaded.and_then(|bytes| self.prepare_bytes(bytes, MediaType::Video))
        };
        match result {
            Ok(prepared) => match self
                .commit_prepared(task_id, 1, Some(remote_task_id), MediaType::Video, prepared, false)
                .await
            {
                Ok(saved) => Ok(saved),
                Err(error) => {
                    record.save_status = match error {
                        BackendError::Conflict(_) => SaveStatus::Conflict,
                        _ => SaveStatus::Failed,
                    };
                    record.error = Some(error.runtime_record());
                    error!(
                        "[save] 视频结果提交写入失败: taskId={}, remoteTaskId={}, 保存状态={}, 错误: {}",
                        task_id,
                        remote_task_id,
                        record.save_status.as_str(),
                        record
                            .error
                            .as_ref()
                            .map(|error| error.to_string())
                            .unwrap_or_default()
                    );
                    self.persist_result(&record).await?;
                    Ok(record)
                }
            },
            Err(error) => {
                record.save_status = SaveStatus::Failed;
                record.error = Some(error.runtime_record());
                error!(
                    "[save] 视频结果下载或校验失败: taskId={}, remoteTaskId={}, 保存状态=failed, 错误: {}",
                    task_id,
                    remote_task_id,
                    record
                        .error
                        .as_ref()
                        .map(|error| error.to_string())
                        .unwrap_or_default()
                );
                self.persist_result(&record).await?;
                Ok(record)
            }
        }
    }

    /// 直接落盘视频字节（海外平台 content 接口 fallback 场景：视频成功但观察
    /// 响应缺失 `result_url`/`video_url` 时，已由 provider 通过
    /// `GET /v1/videos/{task_id}/content` 下载到原始字节）。
    pub async fn save_video_bytes(
        &self,
        task_id: &str,
        remote_task_id: &str,
        bytes: Vec<u8>,
        mut on_ready: impl FnMut(&GenerationResultRecord, Option<String>) + Send,
    ) -> BackendResult<GenerationResultRecord> {
        info!(
            "[save] 开始保存视频结果（content 字节直存）: taskId={}, remoteTaskId={}, 字节 {}",
            task_id,
            remote_task_id,
            bytes.len()
        );
        let mut record = GenerationResultRecord {
            display_name: None,
            task_id: task_id.to_string(),
            result_index: 1,
            media_type: MediaType::Video,
            remote_task_id: Some(remote_task_id.to_string()),
            source: json!({ "kind": "content", "remoteTaskId": remote_task_id }),
            save_status: SaveStatus::Pending,
            final_path: None,
            relative_path: None,
            byte_size: None,
            mime_type: None,
            sha256: None,
            saved_at: None,
            error: None,
        };
        self.persist_result(&record).await?;
        record.save_status = SaveStatus::Writing;
        self.persist_result(&record).await?;
        on_ready(&record, None);

        let result = self.prepare_bytes(bytes, MediaType::Video);
        match result {
            Ok(prepared) => match self
                .commit_prepared(task_id, 1, Some(remote_task_id), MediaType::Video, prepared, false)
                .await
            {
                Ok(saved) => Ok(saved),
                Err(error) => {
                    record.save_status = match error {
                        BackendError::Conflict(_) => SaveStatus::Conflict,
                        _ => SaveStatus::Failed,
                    };
                    record.error = Some(error.runtime_record());
                    error!(
                        "[save] 视频字节提交写入失败: taskId={}, remoteTaskId={}, 保存状态={}, 错误: {}",
                        task_id,
                        remote_task_id,
                        record.save_status.as_str(),
                        record
                            .error
                            .as_ref()
                            .map(|error| error.to_string())
                            .unwrap_or_default()
                    );
                    self.persist_result(&record).await?;
                    Ok(record)
                }
            },
            Err(error) => {
                record.save_status = SaveStatus::Failed;
                record.error = Some(error.runtime_record());
                error!(
                    "[save] 视频字节校验失败: taskId={}, remoteTaskId={}, 保存状态=failed, 错误: {}",
                    task_id,
                    remote_task_id,
                    record
                        .error
                        .as_ref()
                        .map(|error| error.to_string())
                        .unwrap_or_default()
                );
                self.persist_result(&record).await?;
                Ok(record)
            }
        }
    }

    /// 登记 Context-IR 文本结果的待写记录（扩写文本内联在 `source.text` 中，
    /// 前端无需读取文件即可展示）。
    pub fn pending_text_result(
        &self,
        task_id: &str,
        remote_task_id: &str,
        text: &str,
    ) -> GenerationResultRecord {
        GenerationResultRecord {
            display_name: None,
            task_id: task_id.to_string(),
            result_index: 1,
            media_type: MediaType::Text,
            remote_task_id: Some(remote_task_id.to_string()),
            source: json!({ "kind": "text", "text": text }),
            save_status: SaveStatus::Pending,
            final_path: None,
            relative_path: None,
            byte_size: None,
            mime_type: Some("text/plain".into()),
            sha256: Some(sha256_bytes(text.as_bytes())),
            saved_at: None,
            error: None,
        }
    }

    /// 将 Context-IR 扩写文本保存为 `.txt` 文件并返回已落盘的记录。
    pub async fn save_text(
        &self,
        task_id: &str,
        remote_task_id: &str,
        text: &str,
        mut on_ready: impl FnMut(&GenerationResultRecord, Option<String>) + Send,
    ) -> BackendResult<GenerationResultRecord> {
        if text.trim().is_empty() {
            return Err(BackendError::protocol(
                "Context-IR text result is empty",
                json!({ "taskId": task_id, "remoteTaskId": remote_task_id }),
            ));
        }
        let mut record = self.pending_text_result(task_id, remote_task_id, text);
        self.persist_result(&record).await?;
        record.save_status = SaveStatus::Writing;
        self.persist_result(&record).await?;
        // 文本无需下载/校验，没有可即时预览的媒体地址，直接交回生命周期。
        on_ready(&record, None);

        let directory = self.downloads_directory.join("无限画布");
        tokio::fs::create_dir_all(&directory).await?;
        let stem = safe_file_stem(remote_task_id);
        let file_name = format!("{stem}.txt");
        let final_path = directory.join(&file_name);
        let relative_path = Path::new("无限画布").join(&file_name);
        let bytes = text.as_bytes();

        // 与 save_video 保持一致：文件写入冲突/失败不向上抛错，落回记录状态，
        // 由任务结果事件把 failed/conflict 状态带给前端。
        let write_outcome = (async {
            if tokio::fs::try_exists(&final_path).await? {
                let existing = tokio::fs::read(&final_path).await?;
                if existing != bytes {
                    return Err(BackendError::Conflict(format!(
                        "target text file already exists with different content: {}",
                        final_path.display()
                    )));
                }
                info!(
                    "[save] 文本结果目标文件已存在且内容一致，直接复用: taskId={}, 路径={}",
                    task_id,
                    final_path.display()
                );
            } else {
                let part_path = directory.join(format!(".{file_name}.{}.part", Uuid::new_v4()));
                let mut file = tokio::fs::OpenOptions::new()
                    .write(true)
                    .create_new(true)
                    .open(&part_path)
                    .await?;
                file.write_all(bytes).await?;
                file.sync_all().await?;
                drop(file);
                tokio::fs::rename(&part_path, &final_path).await?;
                info!(
                    "[save] 文本结果原子重命名完成: taskId={}, 临时文件={:?} -> 最终文件={}",
                    task_id,
                    part_path,
                    final_path.display()
                );
            }
            Ok(())
        })
        .await;

        let saved = match write_outcome {
            Ok(()) => GenerationResultRecord {
                display_name: None,
                task_id: task_id.to_string(),
                result_index: 1,
                media_type: MediaType::Text,
                remote_task_id: Some(remote_task_id.to_string()),
                source: record.source.clone(),
                save_status: SaveStatus::Succeeded,
                final_path: Some(final_path.to_string_lossy().into_owned()),
                relative_path: Some(relative_path.to_string_lossy().into_owned()),
                byte_size: Some(bytes.len() as u64),
                mime_type: Some("text/plain".into()),
                sha256: Some(sha256_bytes(bytes)),
                saved_at: Some(
                    std::time::SystemTime::now()
                        .duration_since(std::time::UNIX_EPOCH)
                        .map(|duration| duration.as_secs() as i64)
                        .unwrap_or_default(),
                ),
                error: None,
            },
            Err(error) => {
                let status = match &error {
                    BackendError::Conflict(_) => SaveStatus::Conflict,
                    _ => SaveStatus::Failed,
                };
                error!(
                    "[save] 文本结果写入失败: taskId={}, remoteTaskId={}, 保存状态={}, 错误: {}",
                    task_id,
                    remote_task_id,
                    status.as_str(),
                    error
                );
                GenerationResultRecord {
                    display_name: None,
                    task_id: task_id.to_string(),
                    result_index: 1,
                    media_type: MediaType::Text,
                    remote_task_id: Some(remote_task_id.to_string()),
                    source: record.source.clone(),
                    save_status: status,
                    final_path: None,
                    relative_path: None,
                    byte_size: None,
                    mime_type: Some("text/plain".into()),
                    sha256: Some(sha256_bytes(bytes)),
                    saved_at: None,
                    error: Some(error.runtime_record()),
                }
            }
        };
        self.persist_result(&saved).await?;
        Ok(saved)
    }

    pub async fn resume_interrupted_result(
        &self,
        mut record: GenerationResultRecord,
        on_progress: impl FnMut(TransferProgress) + Send + 'static,
    ) -> BackendResult<GenerationResultRecord> {
        info!(
            "[save] 恢复中断的本地保存: taskId={}, resultIndex={}, mediaType={}, 来源={}",
            record.task_id,
            record.result_index,
            record.media_type.as_str(),
            record
                .source
                .get("kind")
                .and_then(|value| value.as_str())
                .unwrap_or("<未知>")
        );
        let preserve_existing = record.media_type == MediaType::Video && record.final_path.is_some();
        self.lifecycle.commit_waiting_for_database(&record.task_id, GenerationLifecycleFact::ResultRecoveryStarted {
            result: record.clone(),
        }).await?;
        record.save_status = SaveStatus::Writing;
        record.error = None;

        if record.media_type == MediaType::Audio && record.source["kind"] == "binary"
            && let Some(call_id) = record.source["providerCallId"].as_str()
        {
            let lifecycle = self.lifecycle.clone();
            let task_id = record.task_id.clone();
            let call_id = call_id.to_owned();
            let audio = tauri::async_runtime::spawn_blocking(move || lifecycle.load_audio_receipt(&task_id, &call_id))
                .await.map_err(|error| std::io::Error::other(error.to_string()))?;
            return match audio {
                Ok(audio) => self.save_audio(&record.task_id, audio.bytes, &audio.mime_type, &audio.extension, |_, _| {}).await,
                Err(error) => self.finish_resumed_result_failure(record, error).await,
            };
        }

        // Context-IR 文本结果：扩写文本内联在 source.text，无需下载，直接重新落盘。
        if record.media_type == MediaType::Text {
            let text = record
                .source
                .get("text")
                .and_then(serde_json::Value::as_str)
                .filter(|value| !value.trim().is_empty())
                .ok_or_else(|| {
                    BackendError::protocol(
                        "interrupted text result has no inline text source",
                        json!({ "result": record }),
                    )
                })?
                .to_owned();
            let remote_task_id = record.remote_task_id.clone().unwrap_or_default();
            return self
                .save_text(&record.task_id, &remote_task_id, &text, |_, _| {})
                .await
                .map(|mut saved| {
                    saved.result_index = record.result_index;
                    saved
                });
        }

        let source_kind = record.source.get("kind").and_then(Value::as_str);
        if record.media_type == MediaType::Video
            && matches!(source_kind, Some("url" | "content"))
            && let Ok(task) = self.storage.get_task_execution(&record.task_id)
            && (is_dreamina_video_gateway(&task.adapter_id_snapshot, task.remote_model_id_snapshot.as_deref())
                || (task.adapter_id_snapshot == MOYU_ADAPTER_ID && task.logical_request["importedRemoteVideo"] == true))
        {
            let former_url = record.source["url"].as_str();
            let prepared = self.prepare_gateway_video(&record, &task, former_url, on_progress).await;
            let saved = match prepared {
                Ok(prepared) => self.commit_prepared(
                    &record.task_id, record.result_index, record.remote_task_id.as_deref(), MediaType::Video,
                    prepared, preserve_existing,
                ).await,
                Err(error) => Err(error),
            };
            return match saved {
                Ok(saved) => Ok(saved),
                Err(error) => self.finish_resumed_result_failure(record, error).await,
            };
        }

        let source = match source_kind {
            Some("url") => record
                .source
                .get("url")
                .and_then(|value| value.as_str())
                .filter(|value| !value.is_empty())
                .map(|value| ImageSource::Url {
                    url: value.to_string(),
                    layer: None,
                })
                .ok_or_else(|| {
                    BackendError::protocol(
                        "interrupted URL result has no source URL",
                        json!({ "result": record }),
                    )
                }),
            Some("base64") if record.media_type == MediaType::Image => self
                .recover_base64_source(&record.task_id, record.result_index)
                .map(|data| ImageSource::Base64 { data, layer: None }),
            kind => Err(BackendError::protocol(
                "interrupted result has an unsupported recovery source",
                json!({ "sourceKind": kind, "result": record }),
            )),
        };

        // 恢复同样按任务解析下载身份：断点续跑不能因为少了请求头而再次失败。
        let auth = self.download_auth(&record.task_id);
        let media_type = record.media_type;
        let outcome = match source {
            Ok(ImageSource::Url { url, .. }) => {
                let sp25_video = if media_type == MediaType::Video {
                    self.is_sp25_video_result(&record.task_id)
                } else {
                    Ok(false)
                };
                let downloaded = if sp25_video.as_ref().is_ok_and(|value| *value) {
                    // The archived URL is a short-lived signed link. Re-observe the
                    // existing paid task before an interrupted save, then persist the
                    // fresh link so another restart can recover the same result.
                    self.download_sp25_video_with_refresh(&mut record, &url, true, on_progress)
                        .await
                } else if let Err(error) = sp25_video {
                    Err(error)
                } else if media_type == MediaType::Video {
                    self.download_video_with_retry(
                        &record.task_id,
                        &url,
                        &auth,
                        &self.download_part_path(&record.task_id, record.result_index),
                        on_progress,
                    )
                    .await
                } else {
                    self.download_with_retry(
                        &url,
                        &auth,
                        &self.download_part_path(&record.task_id, record.result_index),
                        on_progress,
                    )
                    .await
                };
                match downloaded {
                    Ok(bytes) => Ok(bytes),
                    // 只有图片结果才有内联 Base64 兜底（视频接口不返回 Base64）。
                    Err(error) if media_type == MediaType::Image => {
                        self.fallback_to_base64(&record.task_id, record.result_index, &url, error)
                    }
                    Err(error) => Err(error),
                }
                .and_then(|bytes| self.prepare_bytes(bytes, media_type))
            }
            Ok(ImageSource::Base64 { data, .. }) => decode_base64_image(&data)
                .and_then(|bytes| self.prepare_bytes(bytes, MediaType::Image)),
            Err(error) => Err(error),
        };
        let saved = match outcome {
            Ok(prepared) => self
                .commit_prepared(
                    &record.task_id,
                    record.result_index,
                    record.remote_task_id.as_deref(),
                    media_type,
                    prepared,
                    preserve_existing,
                )
                .await,
            Err(error) => Err(error),
        };
        match saved {
            Ok(saved) => Ok(saved),
            Err(error) => self.finish_resumed_result_failure(record, error).await,
        }
    }

    async fn prepare_gateway_video(
        &self,
        record: &GenerationResultRecord,
        task: &super::storage::TaskExecutionRecord,
        original_url: Option<&str>,
        on_progress: impl FnMut(TransferProgress) + Send + 'static,
    ) -> BackendResult<PreparedMedia> {
        let progress = Arc::new(Mutex::new(on_progress));
        let auth = self.download_auth(&record.task_id);
        let public = ResultDownloadAuth::default();
        let provider_origin = url::Url::parse(&task.base_url_snapshot).ok().map(|url| url.origin());
        let part = self.download_part_path(&record.task_id, record.result_index);
        let policy = TransferPolicy { max_parts: 1, ..production_policy() };
        let download = |url: url::Url| {
            let progress = Arc::clone(&progress);
            let part = &part;
            let auth = if provider_origin.as_ref() == Some(&url.origin()) { &auth } else { &public };
            async move {
                let bytes = self.download_with_retry_policy(
                    url.as_str(), auth, part, policy,
                    None, move |update| (progress.lock().unwrap_or_else(|err| err.into_inner()))(update),
                ).await?;
                self.prepare_bytes(bytes, MediaType::Video)
            }
        };
        let original = original_url.and_then(|url| url::Url::parse(url).ok());
        let mut failure = None;
        if let Some(url) = &original {
            match download(url.clone()).await {
                Ok(media) => return Ok(media),
                Err(error) => failure = Some(error),
            }
        }
        for url in self.providers.gateway_result_download_urls(task).await? {
            if Some(&url) != original.as_ref() {
                match download(url).await {
                    Ok(media) => return Ok(media),
                    Err(error) => failure = Some(error),
                }
            }
        }
        Err(failure.unwrap_or_else(|| BackendError::protocol(
            "原视频任务没有可下载的产物", json!({ "taskId": record.task_id }),
        )))
    }

    /// 从已持久化的供应商原始响应里取出指定结果索引的 `b64_json`。
    ///
    /// 两个场景复用同一份数据：恢复中断的保存（`source` 归档只记了 `kind`，正文从
    /// 原始响应回读），以及 URL 直链下载失败后的兜底（供应商同时返回链接与 Base64 时
    /// 仍有第二条路可取）。
    fn recover_base64_source(&self, task_id: &str, result_index: u32) -> BackendResult<String> {
        let result = self.storage.get_result(task_id, result_index)?;
        let (phase, response) = self.storage.image_result_response(task_id, result.source["providerCallId"].as_str())?;
        if let Some(data) = base64_from_provider_response(&response.body, result_index) {
            return Ok(data);
        }
        let task = self.storage.get_task_execution(task_id)?;
        let sources = if phase == "observe" {
            parse_task_image_observation(&task, &response).map(|observation| observation.images)
        } else {
            parse_task_image_submission(&task, &response).map(|submission| match submission {
                GenerationSubmission::Images(sources) => sources,
                _ => Vec::new(),
            })
        };
        if let Ok(sources) = sources
            && let Some(ImageSource::Base64 { data, .. }) = sources.into_iter().nth(result_index.saturating_sub(1) as usize)
        {
            return Ok(data);
        }
        Err(BackendError::protocol(
            "persisted provider response has no Base64 value for the result",
            json!({ "taskId": task_id, "resultIndex": result_index, "callId": response.call_id }),
        ))
    }

    /// URL 直链下载失败后的兜底：改用同一份供应商响应里的内联 Base64。
    ///
    /// 默认返回 Base64 的供应商本来就不需要这一跳；返回链接的供应商只要响应里同时
    /// 带了 Base64（文档允许二者同时存在），结果仍能保存成功，不再因为「生成成功但
    /// 直链所在域名连不上」而整张图丢失。
    ///
    /// 兜底不可用时返回**原来的下载错误**——那是用户唯一能据此排查网络/代理问题的信息。
    fn fallback_to_base64(
        &self,
        task_id: &str,
        result_index: u32,
        url: &str,
        cause: BackendError,
    ) -> BackendResult<Vec<u8>> {
        match self.recover_base64_source(task_id, result_index) {
            Ok(data) => {
                warn!(
                    "[save] 结果直链下载失败，改用同一响应中的内联 Base64 保存: taskId={task_id}, resultIndex={result_index}, url={}",
                    redact_url_string(url)
                );
                decode_base64_image(&data)
            }
            Err(absent) => {
                info!(
                    "[save] 结果直链下载失败，响应中没有可用的内联 Base64，保留原始下载错误: taskId={task_id}, resultIndex={result_index}, 兜底不可用原因={}",
                    absent.payload().message
                );
                Err(cause)
            }
        }
    }

    async fn finish_resumed_result_failure(
        &self,
        mut record: GenerationResultRecord,
        error: BackendError,
    ) -> BackendResult<GenerationResultRecord> {
        record.save_status = match &error {
            BackendError::Conflict(_) => SaveStatus::Conflict,
            _ => SaveStatus::Failed,
        };
        record.error = Some(error.runtime_record());
        warn!(
            "[save] 恢复中断的保存最终失败: taskId={}, resultIndex={}, 保存状态={}, 错误: {}",
            record.task_id,
            record.result_index,
            record.save_status.as_str(),
            error.payload().message
        );
        self.persist_result(&record).await?;
        Ok(record)
    }

    /// 按次视频的签名 URL 无需 API Key；一次传输只发一条流，避免触发下载次数限制。
    /// 首次保存使用刚从轮询得到的 URL。中断恢复时先查询原任务获取新 URL；若下载
    /// 仍返回过期类状态，只再查询一次。查询只读取原任务，不会重新提交生成。
    async fn download_sp25_video_with_refresh(
        &self,
        record: &mut GenerationResultRecord,
        initial_url: &str,
        refresh_before_first: bool,
        on_progress: impl FnMut(TransferProgress) + Send + 'static,
    ) -> BackendResult<Vec<u8>> {
        let progress = Arc::new(Mutex::new(on_progress));
        let part_path = self.download_part_path(&record.task_id, record.result_index);
        let auth = ResultDownloadAuth::default();
        let policy = TransferPolicy {
            max_parts: 1,
            ..production_policy()
        };
        let download_source = self.sp25_download_source(&record.task_id)?;
        let mut url = if refresh_before_first {
            self.refresh_sp25_result_url(record).await?
        } else {
            initial_url.to_string()
        };
        for retry in 0..=1 {
            let current_progress = Arc::clone(&progress);
            let result = self
                .download_with_retry_policy(
                    &url,
                    &auth,
                    &part_path,
                    policy,
                    Some(&download_source),
                    move |update| {
                        (current_progress
                            .lock()
                            .unwrap_or_else(|poisoned| poisoned.into_inner()))(
                            update
                        );
                    },
                )
                .await;
            match result {
                Err(error) if retry == 0 && signed_video_url_expired(&error) => {
                    warn!(
                        "[save] 按次视频签名直链失效，查询原任务获取新链接: taskId={}, resultIndex={}",
                        record.task_id, record.result_index
                    );
                    url = self.refresh_sp25_result_url(record).await?;
                }
                other => return other,
            }
        }
        unreachable!("signed video URL renewal has a bounded retry")
    }

    /// 下载远程结果字节：卡住才失败、临时文件断点续传、大文件多路 Range。
    ///
    /// 重试策略：共 6 次尝试（1 次首次 + 5 次重试），仅对传输层错误、卡住、
    /// 可重试协议错误和 5xx HTTP 错误重试；退避节奏：第 1/2/3/4/5 次重试前约等待
    /// 2s / 4s / 8s / 16s / 32s（含 ±20% 随机抖动）。已写入的临时文件会保留，
    /// 下次从已有字节接着传，不再把慢直链下到一半的数据丢掉。
    async fn download_with_retry(
        &self,
        url: &str,
        auth: &ResultDownloadAuth,
        part_path: &Path,
        on_progress: impl FnMut(TransferProgress) + Send + 'static,
    ) -> BackendResult<Vec<u8>> {
        self.download_with_retry_policy(
            url,
            auth,
            part_path,
            production_policy(),
            None,
            on_progress,
        )
        .await
    }

    async fn download_video_with_retry(
        &self,
        task_id: &str,
        url: &str,
        auth: &ResultDownloadAuth,
        part_path: &Path,
        on_progress: impl FnMut(TransferProgress) + Send + 'static,
    ) -> BackendResult<Vec<u8>> {
        let task = self.storage.get_task_execution(task_id)?;
        self.download_with_retry_policy(
            url,
            auth,
            part_path,
            video_result_transfer_policy(task.remote_model_id_snapshot.as_deref()),
            None,
            on_progress,
        )
        .await
    }

    async fn download_with_retry_policy(
        &self,
        url: &str,
        auth: &ResultDownloadAuth,
        part_path: &Path,
        policy: TransferPolicy,
        per_use_source: Option<&str>,
        on_progress: impl FnMut(TransferProgress) + Send + 'static,
    ) -> BackendResult<Vec<u8>> {
        let redacted_url = redact_url_string(url);
        let on_progress = Arc::new(Mutex::new(on_progress));
        let existing = tokio::fs::metadata(part_path)
            .await
            .ok()
            .map(|meta| meta.len())
            .unwrap_or(0);
        (on_progress
            .lock()
            .unwrap_or_else(|poisoned| poisoned.into_inner()))(TransferProgress {
            received: existing,
            total: None,
            bytes_per_sec: 0.0,
        });
        let mut last_error = None;
        const MAX_ATTEMPTS: u32 = 6;
        for attempt in 0..MAX_ATTEMPTS {
            if attempt > 0 {
                let nominal = 2_000_u64 * 2_u64.pow(attempt - 1);
                let jitter = rand::rng().random_range(0..=(nominal / 5));
                tokio::time::sleep(std::time::Duration::from_millis(nominal + jitter)).await;
            }
            let progress = Arc::clone(&on_progress);
            let mut client = self.client.clone();
            client.direct = fake_ip_aware_streaming_download_client(url, client.direct).await;
            if let Some(source) = per_use_source {
                self.sp25_download_limiter.acquire(source).await;
            }
            match download_result(client, url, auth, part_path, policy, move |update| {
                (progress
                    .lock()
                    .unwrap_or_else(|poisoned| poisoned.into_inner()))(update);
            })
            .await
            {
                Ok(bytes) => {
                    if attempt > 0 {
                        info!(
                            "[save] 结果下载在第 {} 次尝试成功: url={redacted_url}",
                            attempt + 1
                        );
                    }
                    let _ = tokio::fs::remove_file(part_path).await;
                    return Ok(bytes);
                }
                Err(error) => {
                    let retryable = is_retryable_transfer(&error);
                    let is_last_attempt = attempt == MAX_ATTEMPTS - 1;
                    if !retryable || is_last_attempt {
                        error!(
                            "[save] 结果下载最终失败: 共尝试 {} 次, 可重试错误={retryable}, url={redacted_url}, 错误: {}",
                            attempt + 1,
                            error.payload().message
                        );
                        return Err(error);
                    }
                    warn!(
                        "[save] 结果下载失败，将从已下载字节续传: 第 {} 次尝试失败, 下次退避约 {}ms, url={redacted_url}, 错误: {}",
                        attempt + 1,
                        2_000_u64 * 2_u64.pow(attempt),
                        error.payload().message
                    );
                    last_error = Some(error);
                }
            }
        }
        Err(last_error.unwrap_or_else(|| {
            BackendError::protocol(
                "download retry loop exited without a result",
                // 直链是带签名的短期凭据：写进 error_json（落 SQLite）并经
                // 「复制报错」进剪贴板，必须脱敏。本文件其余几处都用了
                // redact_url_string，这里不能漏。
                json!({ "url": redact_url_string(url) }),
            )
        }))
    }

    fn download_part_path(&self, task_id: &str, result_index: u32) -> PathBuf {
        self.downloads_directory.join("无限画布").join(format!(
            ".{}.r{result_index}.download",
            safe_file_stem(task_id)
        ))
    }

    fn prepare_bytes(&self, bytes: Vec<u8>, expected: MediaType) -> BackendResult<PreparedMedia> {
        if bytes.is_empty() {
            return Err(BackendError::protocol(
                "generated media is empty",
                json!({ "expectedMediaType": expected }),
            ));
        }
        let inferred = infer::get(&bytes).ok_or_else(|| {
            BackendError::protocol(
                "generated media type could not be identified from file signature",
                json!({ "expectedMediaType": expected, "byteSize": bytes.len() }),
            )
        })?;
        let mime_type = inferred.mime_type().to_string();
        let valid = match expected {
            MediaType::Image => mime_type.starts_with("image/"),
            MediaType::Video => mime_type.starts_with("video/"),
            MediaType::Audio => mime_type.starts_with("audio/"),
            MediaType::Text => mime_type.starts_with("text/"),
        };
        if !valid {
            return Err(BackendError::protocol(
                "generated media type does not match the expected result type",
                json!({
                    "expectedMediaType": expected,
                    "detectedMimeType": mime_type,
                    "byteSize": bytes.len()
                }),
            ));
        }
        let sha256 = sha256_bytes(&bytes);
        info!(
            "[save] 媒体字节校验通过: 预期类型={}, 检测到 MIME={}, 大小 {} 字节, sha256={sha256}",
            expected.as_str(),
            mime_type,
            bytes.len()
        );
        Ok(PreparedMedia {
            bytes,
            mime_type,
            extension: inferred.extension().to_ascii_lowercase(),
            sha256,
        })
    }

    async fn commit_prepared(
        &self,
        task_id: &str,
        result_index: u32,
        remote_task_id: Option<&str>,
        media_type: MediaType,
        prepared: PreparedMedia,
        preserve_existing: bool,
    ) -> BackendResult<GenerationResultRecord> {
        let task = self.storage.get_task_execution(task_id)?;
        let (relative_directory, stem) =
            result_location(task_id, result_index, remote_task_id, &task.logical_request);
        let directory = self.downloads_directory.join(&relative_directory);
        tokio::fs::create_dir_all(&directory).await?;
        let mut file_name = format!("{stem}.{}", prepared.extension);
        let mut final_path = directory.join(&file_name);
        if preserve_existing && tokio::fs::try_exists(&final_path).await?
            && !tokio::fs::read(&final_path).await.is_ok_and(|bytes| sha256_bytes(&bytes) == prepared.sha256)
        {
            // Keep the old file when a verified result is recovered with different bytes.
            file_name = format!(
                "recovered-{}-r{result_index}-{}.{}",
                safe_file_stem(task_id), &prepared.sha256[..16], prepared.extension,
            );
            final_path = directory.join(&file_name);
        }
        let relative_path = relative_directory.join(&file_name);
        info!(
            "[save] 准备写入结果文件: taskId={}, resultIndex={}, 目标路径={}, 大小 {} 字节",
            task_id,
            result_index,
            final_path.display(),
            prepared.bytes.len()
        );

        if tokio::fs::try_exists(&final_path).await? {
            let existing = tokio::fs::read(&final_path).await?;
            if sha256_bytes(&existing) != prepared.sha256 {
                error!(
                    "[save] 目标文件已存在且内容不同，进入 conflict（不覆盖）: taskId={}, 路径={}",
                    task_id,
                    final_path.display()
                );
                return Err(BackendError::Conflict(format!(
                    "target file already exists with different content: {}",
                    final_path.display()
                )));
            }
            info!(
                "[save] 目标文件已存在且内容哈希一致，直接复用: taskId={}, 路径={}",
                task_id,
                final_path.display()
            );
        } else {
            let part_path = directory.join(format!(".{file_name}.{}.part", Uuid::new_v4()));
            let mut file = tokio::fs::OpenOptions::new()
                .write(true)
                .create_new(true)
                .open(&part_path)
                .await?;
            file.write_all(&prepared.bytes).await?;
            file.sync_all().await?;
            drop(file);

            if tokio::fs::try_exists(&final_path).await? {
                let existing = tokio::fs::read(&final_path).await?;
                if sha256_bytes(&existing) != prepared.sha256 {
                    error!(
                        "[save] 写入期间目标文件被其他进程创建且内容不同，进入 conflict: taskId={}, 路径={}",
                        task_id,
                        final_path.display()
                    );
                    return Err(BackendError::Conflict(format!(
                        "target file appeared with different content while saving: {}",
                        final_path.display()
                    )));
                }
                let _ = tokio::fs::remove_file(&part_path).await;
                info!(
                    "[save] 写入期间目标文件已被同内容创建，复用并清理临时文件: taskId={}, 路径={}",
                    task_id,
                    final_path.display()
                );
            } else {
                tokio::fs::rename(&part_path, &final_path).await?;
                info!(
                    "[save] 临时文件原子重命名完成: taskId={}, 临时文件={:?} -> 最终文件={}",
                    task_id,
                    part_path,
                    final_path.display()
                );
            }
        }

        let mut source = self.storage.get_result(task_id, result_index)?.source;
        if media_type == MediaType::Image
            && let Some(source) = source.as_object_mut()
            && let Some(adjustment) = image_size_adjustment(&task.logical_request, &prepared.bytes)
        {
            source.insert("sizeAdjustment".into(), adjustment);
        }
        let record = GenerationResultRecord {
            display_name: None,
            task_id: task_id.to_string(),
            result_index,
            media_type,
            remote_task_id: remote_task_id.map(ToOwned::to_owned),
            source,
            save_status: SaveStatus::Succeeded,
            final_path: Some(final_path.to_string_lossy().into_owned()),
            relative_path: Some(relative_path.to_string_lossy().into_owned()),
            byte_size: Some(prepared.bytes.len() as u64),
            mime_type: Some(prepared.mime_type.clone()),
            sha256: Some(prepared.sha256.clone()),
            saved_at: Some(now_ms()),
            error: None,
        };
        self.persist_result(&record).await?;
        info!(
            "[save] 结果保存成功（已落盘并写入保存记录）: taskId={}, resultIndex={}, 路径={}, 大小 {} 字节, mime={}, sha256={}",
            task_id,
            result_index,
            record.final_path.as_deref().unwrap_or("<无路径>"),
            prepared.bytes.len(),
            prepared.mime_type,
            prepared.sha256
        );
        Ok(record)
    }

    pub async fn verify_local_result(
        &self,
        task_id: &str,
        result_index: u32,
    ) -> BackendResult<GenerationResultRecord> {
        let mut record = self.storage.get_result(task_id, result_index)?;
        if record.save_status != SaveStatus::Succeeded {
            return Ok(record);
        }
        let path = record.final_path.as_deref().unwrap_or_default();
        let missing = if path.is_empty() {
            true
        } else {
            match tokio::fs::metadata(path).await {
                Ok(metadata) => !metadata.is_file() || metadata.len() == 0,
                Err(error) if error.kind() == std::io::ErrorKind::NotFound => true,
                Err(error) => return Err(error.into()),
            }
        };
        if missing {
            warn!(
                "[save] 校验发现本地结果文件已缺失，标记 local_missing: taskId={}, resultIndex={}, 路径={path}",
                task_id, result_index
            );
            record.save_status = SaveStatus::LocalMissing;
            record.error = Some(json!({
                "kind": "local_missing",
                "message": "saved local result no longer exists",
                "path": path
            }));
            self.persist_result(&record).await?;
            return Ok(record);
        }
        let Some(expected_hash) = record.sha256.as_deref().filter(|hash| !hash.is_empty()) else {
            return Ok(record);
        };
        let actual_hash = sha256_bytes(&tokio::fs::read(path).await?);
        if expected_hash != actual_hash {
            warn!(
                "[save] 校验发现本地结果内容与保存记录不一致，标记 conflict: taskId={}, resultIndex={}, 路径={path}",
                task_id, result_index
            );
            record.save_status = SaveStatus::Conflict;
            record.error = Some(json!({
                "kind": "content_hash_mismatch",
                "message": "saved local result content no longer matches its task record",
                "path": path,
                "expectedSha256": record.sha256,
                "actualSha256": actual_hash
            }));
            self.persist_result(&record).await?;
        }
        Ok(record)
    }
}

struct PreparedMedia {
    bytes: Vec<u8>,
    mime_type: String,
    extension: String,
    sha256: String,
}

fn decode_base64_image(value: &str) -> BackendResult<Vec<u8>> {
    let encoded = value
        .split_once(',')
        .filter(|(prefix, _)| prefix.starts_with("data:"))
        .map(|(_, encoded)| encoded)
        .unwrap_or(value);
    STANDARD.decode(encoded).map_err(|error| {
        BackendError::protocol(
            "generated image Base64 could not be decoded",
            json!({ "source": error.to_string() }),
        )
    })
}

/// 返回仅用于当前会话即时预览的媒体地址。该地址不会写入画布文档；
/// 本地结果仍以 Downloads 中的最终文件为长期引用。
pub fn preview_source(source: &ImageSource, expected: MediaType) -> Option<String> {
    match source {
        ImageSource::Url { url, .. } if !url.is_empty() => Some(url.clone()),
        ImageSource::Url { .. } => None,
        ImageSource::Base64 { data, .. } => {
            let bytes = decode_base64_image(data).ok()?;
            let inferred = infer::get(&bytes)?;
            let mime_type = inferred.mime_type();
            let valid = match expected {
                MediaType::Image => mime_type.starts_with("image/"),
                MediaType::Video => mime_type.starts_with("video/"),
                MediaType::Audio => mime_type.starts_with("audio/"),
                MediaType::Text => mime_type.starts_with("text/"),
            };
            if !valid {
                return None;
            }
            Some(format!(
                "data:{mime_type};base64,{}",
                STANDARD.encode(bytes)
            ))
        }
    }
}

pub fn sha256_bytes(bytes: &[u8]) -> String {
    hex::encode(Sha256::digest(bytes))
}

pub(crate) fn format_bytes_per_sec(bytes: usize, elapsed: std::time::Duration) -> String {
    let seconds = elapsed.as_secs_f64();
    if seconds <= 0.0 || bytes == 0 {
        return "N/A".to_string();
    }
    let per_second = bytes as f64 / seconds;
    if per_second >= 1024.0 * 1024.0 {
        format!("{:.2} MB", per_second / (1024.0 * 1024.0))
    } else if per_second >= 1024.0 {
        format!("{:.2} KB", per_second / 1024.0)
    } else {
        format!("{per_second:.0} B")
    }
}

pub fn safe_file_stem(value: &str) -> String {
    let mut stem = value
        .chars()
        .map(|character| {
            if character.is_control()
                || matches!(
                    character,
                    '<' | '>' | ':' | '"' | '/' | '\\' | '|' | '?' | '*'
                )
            {
                '_'
            } else {
                character
            }
        })
        .collect::<String>();
    while stem.ends_with([' ', '.']) {
        stem.pop();
    }
    if stem.is_empty()
        || matches!(
            stem.split('.')
                .next()
                .unwrap_or("")
                .to_ascii_uppercase()
                .as_str(),
            "CON"
                | "PRN"
                | "AUX"
                | "NUL"
                | "COM1"
                | "COM2"
                | "COM3"
                | "COM4"
                | "COM5"
                | "COM6"
                | "COM7"
                | "COM8"
                | "COM9"
                | "LPT1"
                | "LPT2"
                | "LPT3"
                | "LPT4"
                | "LPT5"
                | "LPT6"
                | "LPT7"
                | "LPT8"
                | "LPT9"
        )
    {
        stem.insert(0, '_');
    }
    stem
}

/// Per-task directories preserve an exact human filename without collisions between takes.
fn result_location(
    task_id: &str,
    result_index: u32,
    remote_task_id: Option<&str>,
    request: &Value,
) -> (PathBuf, String) {
    let directory = Path::new("无限画布");
    if let Some(name) = request
        .get("outputName")
        .and_then(Value::as_str)
        .map(str::trim)
        .filter(|name| !name.is_empty())
    {
        let base = name.rsplit_once('.').filter(|(_, extension)| {
            matches!(
                extension.to_ascii_lowercase().as_str(),
                "png" | "jpg" | "jpeg" | "webp" | "gif" | "avif" | "mp4" | "mov" | "webm"
                    | "mp3" | "wav" | "ogg" | "flac" | "m4a" | "aac" | "opus"
            )
        });
        let mut name = safe_file_stem(base.map_or(name, |(stem, _)| stem));
        while name.len() > 240 {
            name.pop();
        }
        name = safe_file_stem(&name);
        let batch = request
            .pointer("/parameters/n")
            .and_then(Value::as_u64)
            .unwrap_or(1)
            > 1;
        let stem = if batch || result_index > 1 {
            format!("{name}_{result_index:02}")
        } else {
            name
        };
        (directory.join(safe_file_stem(task_id)), stem)
    } else {
        let stem = remote_task_id
            .map(safe_file_stem)
            .unwrap_or_else(|| format!("{}-{result_index}", safe_file_stem(task_id)));
        (directory.to_path_buf(), stem)
    }
}
