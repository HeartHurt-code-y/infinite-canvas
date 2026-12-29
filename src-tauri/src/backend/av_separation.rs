//! Durable canvas AV exports. Reading a receipt never repeats a paid submission.
use std::{collections::HashSet, io::Write as _, path::PathBuf, sync::{LazyLock, Mutex}, time::Duration};
use futures_util::StreamExt as _;
use serde::{Deserialize, Serialize};
use serde_json::{Value, json};
use tauri::{AppHandle, Manager as _, State};
use tokio::io::AsyncWriteExt as _;
use super::{BackendState, error::{BackendError, BackendResult, CommandResult, IntoCommandResult as _},
    provider::{ProviderRuntime, endpoint}, types::MediaReferenceTarget,
    video_edit_source::VideoEditSourceService,
    video_preparation::{VideoPreparationService, VideoPreparationOutput, VideoPreparationOperation as Operation,
        VideoPreparationAudioFormat, VideoPreparationStatus, StartVideoPreparationCommand, probe_path}};

static ACTIVE: LazyLock<Mutex<HashSet<String>>> = LazyLock::new(|| Mutex::new(HashSet::new()));
const ADAPTER: &str = "volcengine_mediakit_v1";
#[derive(Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum SeparationMode { Av, Vocals, Background }

#[derive(Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct SeparationRequest {
    job_id: String, canvas_id: String, source_node_key: String, source: MediaReferenceTarget,
    name: String, mode: SeparationMode, provider_id: Option<String>,
}

#[derive(Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct SeparationJob {
    #[serde(flatten)] request: SeparationRequest,
    status: String, message: String, created_at: i64, source_identity: String,
    base_url: Option<String>, remote_id: Option<String>,
    audio_job_id: Option<String>, silent_job_id: Option<String>,
    outputs: Vec<VideoPreparationOutput>,
    #[serde(default)] delivered: bool,
}

#[derive(Clone)]
struct Worker {
    root: PathBuf, output: PathBuf, providers: ProviderRuntime,
    preparations: VideoPreparationService, sources: VideoEditSourceService,
    composer: super::composer::VideoCompositionService,
}
fn invalid(message: impl Into<String>) -> BackendError { BackendError::validation(message, Value::Null) }
fn valid_id(id: &str) -> bool { !id.is_empty() && id.len() <= 128 && id.bytes().all(|c| c.is_ascii_alphanumeric() || matches!(c, b'-' | b'_')) }
impl Worker {
    fn new(app: &AppHandle, state: &BackendState) -> BackendResult<Self> {
        let root = app.path().app_local_data_dir()?.join("av-separation");
        std::fs::create_dir_all(&root)?;
        Ok(Self { root, output: app.path().download_dir()?.join("无限画布").join("音视频分离"),
            providers: state.providers.clone(), preparations: state.video_preparation.clone(),
            sources: state.video_edit_sources.clone(), composer: state.composer.clone() })
    }
    fn path(&self, id: &str) -> BackendResult<PathBuf> {
        if !valid_id(id) { return Err(invalid("分离任务身份无效。")); }
        Ok(self.root.join(format!("{id}.json")))
    }
    fn save(&self, job: &SeparationJob) -> BackendResult<()> {
        let mut file = tempfile::NamedTempFile::new_in(&self.root)?;
        serde_json::to_writer(&mut file, job)?; file.flush()?; file.as_file().sync_all()?;
        file.persist(self.path(&job.request.job_id)?).map_err(|e| e.error)?;
        Ok(())
    }
    fn read(&self, id: &str) -> BackendResult<SeparationJob> {
        Ok(serde_json::from_slice(&std::fs::read(self.path(id)?)?)?)
    }
    fn launch(&self, mut job: SeparationJob, submit: bool) {
        let id = job.request.job_id.clone();
        if !ACTIVE.lock().unwrap_or_else(|e| e.into_inner()).insert(id.clone()) { return; }
        let worker = self.clone();
        tauri::async_runtime::spawn(async move {
            let result = worker.run(&mut job, submit).await;
            if let Err(error) = result {
                // A POST without a durable remote receipt remains unknown, never retryable by a read.
                let terminal = matches!(&error, BackendError::Protocol { details, .. } if details["terminal"] == true);
                job.status = if job.status == "submitting" { "unknown" }
                    else if job.remote_id.is_some() && !terminal { "interrupted" } else { "failed" }.into();
                job.message = if job.status == "unknown" { "提交回执不明，请先到 AI MediaKit 核对任务，避免重复计费。".into() }
                    else { error.payload().message };
                let _ = worker.save(&job);
            }
            ACTIVE.lock().unwrap_or_else(|e| e.into_inner()).remove(&id);
        });
    }
    async fn local(&self, job: &SeparationJob, operation: Operation) -> BackendResult<String> {
        Ok(self.preparations.start(StartVideoPreparationCommand {
            source: job.request.source.clone(), name: format!("{}_{}", job.request.name,
                if operation == Operation::ExtractAudio { "音轨" } else { "无声" }),
            operation, start_seconds: 0.0, end_seconds: None, audio_stream_index: None,
            format: VideoPreparationAudioFormat::Wav, source_identity: Some(job.source_identity.clone()), crop: None, resize: None,
            target_fps: None, erase_region: None,
        }).await?.job_id)
    }
    async fn collect_local(&self, id: &str) -> BackendResult<VideoPreparationOutput> {
        for _ in 0..1800 {
            let job = self.preparations.get(id)?.ok_or_else(|| invalid("本地分离任务不存在。"))?;
            if let Some(output) = job.output { return Ok(output); }
            if job.status == VideoPreparationStatus::Paused {
                // Only a local FFmpeg export is resumed here; this never submits a cloud request.
                self.preparations.retry(id)?;
                continue;
            }
            if matches!(job.status, VideoPreparationStatus::Failed | VideoPreparationStatus::Cancelled) {
                return Err(invalid(job.error.unwrap_or_else(|| "本地分离任务已中断，请重新操作。".into())));
            }
            tokio::time::sleep(Duration::from_secs(1)).await;
        }
        Err(invalid("本地音视频分离超时。"))
    }
    async fn upload(&self, job: &SeparationJob) -> BackendResult<String> {
        let context = self.providers.resolve_token_group(job.request.provider_id.as_deref().unwrap_or_default(), None)?;
        if context.adapter_id != ADAPTER || job.base_url.as_deref() != Some(&context.base_url) {
            return Err(invalid("请恢复提交时使用的 AI MediaKit 连接。"));
        }
        let preview = self.sources.prepare(&job.request.source).await?;
        let result = async {
            if super::media_source::source_signature(&preview.path).await? != job.source_identity { return Err(invalid("原视频已变化，请重新选择。")); }
            let file = tokio::fs::File::open(&preview.path).await?;
            let size = file.metadata().await?.len();
            let request = self.providers.client().post(endpoint(&context.base_url, "/api/v1/tools-sync/request-media-upload-url")?)
                .bearer_auth(&context.api_key).json(&json!({})).timeout(Duration::from_secs(40));
            let response = self.providers.http.send(request).await?;
            let value = payload(response).await?;
            let upload = &value["result"];
            if upload["method"].as_str() != Some("PUT") { return Err(invalid("AI MediaKit 返回了不支持的上传方式。")); }
            let url = upload["upload_url"].as_str().ok_or_else(|| invalid("AI MediaKit 未返回上传地址。"))?;
            let parsed = url::Url::parse(url)?;
            if parsed.scheme() != "https" { return Err(invalid("AI MediaKit 上传地址必须使用 HTTPS。")); }
            let id = upload["file_id"].as_str().filter(|s| !s.is_empty()).ok_or_else(|| invalid("AI MediaKit 未返回文件身份。"))?;
            // Use a clean client; never attach the service API key to object storage.
            let mut request = self.providers.client().put(parsed).timeout(Duration::from_secs(180))
                .header(reqwest::header::CONTENT_LENGTH, size)
                .body(reqwest::Body::wrap_stream(tokio_util::io::ReaderStream::new(file)));
            if let Some(headers) = upload["headers"].as_array() {
                for header in headers {
                    let name = header["key"].as_str().ok_or_else(|| invalid("上传头无效。"))?;
                    let value = header["value"].as_str().ok_or_else(|| invalid("上传头无效。"))?;
                    request = request.header(name, value);
                }
            }
            if !self.providers.http.send(request).await?.status().is_success() { return Err(invalid("AI MediaKit 视频上传失败。")); }
            if super::media_source::source_signature(&preview.path).await? != job.source_identity { return Err(invalid("原视频已变化，请重新选择。")); }
            Ok(if id.starts_with("mediakit://") { id.into() } else { format!("mediakit://{id}") })
        }.await;
        let _ = self.sources.release(&preview.preview_id).await;
        result
    }
    async fn remote_audio(&self, job: &SeparationJob) -> BackendResult<VideoPreparationOutput> {
        let context = self.providers.resolve_token_group(job.request.provider_id.as_deref().unwrap_or_default(), None)?;
        if context.adapter_id != ADAPTER || job.base_url.as_deref() != Some(&context.base_url) {
            return Err(invalid("请恢复提交时使用的 AI MediaKit 连接。"));
        }
        let id = job.remote_id.as_deref().filter(|s| valid_id(s)).ok_or_else(|| invalid("分离任务缺少远端回执。"))?;
        let mut last_error = None;
        for _ in 0..600 {
            let request = self.providers.client().get(endpoint(&context.base_url, &format!("/api/v1/tasks/{id}"))?)
                .bearer_auth(&context.api_key).timeout(Duration::from_secs(25));
            let response = self.providers.http.send(request).await;
            let value = match response { Ok(r) => payload(r).await, Err(e) => Err(e.into()) };
            if let Ok(value) = value {
                if value["task_id"].as_str() != Some(id) { return Err(invalid("分离任务返回了不匹配的任务身份。")); }
                match value["status"].as_str() {
                    Some("completed") => {
                        let field = if job.request.mode == SeparationMode::Vocals { "voice_audio_url" } else { "background_audio_url" };
                        let url = value["result"][field].as_str().filter(|s| !s.is_empty()).ok_or_else(|| invalid("分离任务完成，但未返回所选音轨。"))?;
                        return self.download_audio(job, url).await;
                    },
                    Some("failed" | "cancelled") => return Err(BackendError::protocol(
                        value.pointer("/error/message").and_then(Value::as_str).unwrap_or("人声背景音分离失败。"), json!({"terminal":true}))),
                    _ => {},
                }
            } else { last_error = value.err(); }
            tokio::time::sleep(Duration::from_secs(3)).await;
        }
        Err(last_error.unwrap_or_else(|| invalid("分离任务仍未完成，请稍后重新读取进度。")))
    }
    async fn download_audio(&self, job: &SeparationJob, url: &str) -> BackendResult<VideoPreparationOutput> {
        let parsed = url::Url::parse(url)?;
        if !matches!(parsed.scheme(), "https" | "http") { return Err(invalid("分离音轨地址无效。")); }
        let directory = self.output.join(&job.request.job_id);
        tokio::fs::create_dir_all(&directory).await?;
        let temporary = directory.join("audio.partial.wav");
        let output = directory.join("audio.wav");
        let result = async {
            let http = super::result_transfer::streaming_client()?;
            let request = http.direct.get(parsed).timeout(Duration::from_secs(180));
            let response = http.send(request).await?.error_for_status()?;
            let mut stream = response.bytes_stream();
            let mut file = tokio::fs::File::create(&temporary).await?;
            let mut size = 0usize;
            while let Some(chunk) = stream.next().await {
                let chunk = chunk?; size += chunk.len();
                if size > 1_073_741_824 { return Err(invalid("分离音轨超过可保存大小。")); }
                file.write_all(&chunk).await?;
            }
            file.flush().await?; file.sync_all().await?; drop(file);
            let ffmpeg = self.composer.ensure_ffmpeg().await?;
            let measured = probe_path(&ffmpeg, &temporary.to_string_lossy()).await?;
            if measured.audio_streams.is_empty() || measured.duration_seconds <= 0.0 { return Err(invalid("分离服务返回了无效音轨。")); }
            tokio::fs::rename(&temporary, &output).await?;
            Ok(VideoPreparationOutput { kind: "audio".into(), path: output.to_string_lossy().into_owned(),
                name: format!("{}_{}", job.request.name, if job.request.mode == SeparationMode::Vocals { "人声" } else { "背景音" }),
                mime_type: "audio/wav".into(), duration_seconds: measured.duration_seconds, width: None, height: None })
        }.await;
        if result.is_err() { let _ = tokio::fs::remove_file(&temporary).await; }
        result
    }
    async fn run(&self, job: &mut SeparationJob, submit: bool) -> BackendResult<()> {
        if submit {
            if job.request.mode == SeparationMode::Av {
                job.audio_job_id = Some(self.local(job, Operation::ExtractAudio).await?); self.save(job)?;
            } else {
                let url = self.upload(job).await?;
                let context = self.providers.resolve_token_group(job.request.provider_id.as_deref().unwrap_or_default(), None)?;
                job.status = "submitting".into(); self.save(job)?;
                let request = self.providers.client().post(endpoint(&context.base_url, "/api/v1/tools/separate-voice")?)
                    .bearer_auth(&context.api_key).timeout(Duration::from_secs(90))
                    .json(&json!({"video_url":url,"scene":"Audio","output_format":"wav"}));
                let response = self.providers.http.send(request).await?;
                let definitive_rejection = matches!(response.status().as_u16(), 400 | 401 | 402 | 403 | 404 | 413 | 422 | 429);
                if definitive_rejection { job.status = "failed".into(); }
                let value = payload(response).await?;
                job.remote_id = Some(value["task_id"].as_str().filter(|s| valid_id(s)).ok_or_else(|| invalid("分离提交回执缺少任务号。"))?.into());
            }
            job.status = "running".into(); self.save(job)?;
        }
        // Reopening an existing receipt can observe the remote task and finish local exports only.
        let audio = if let Some(output) = job.outputs.iter().find(|o| o.kind == "audio" && std::path::Path::new(&o.path).is_file()) {
            Ok(output.clone())
        } else if job.request.mode == SeparationMode::Av {
            self.collect_local(job.audio_job_id.as_deref().ok_or_else(|| invalid("音轨导出任务已中断。"))?).await
        } else { self.remote_audio(job).await };
        if job.request.mode != SeparationMode::Av {
            if let Err(error) = audio.as_ref() {
                if !matches!(error, BackendError::Protocol { details, .. } if details["terminal"] == true) {
                    // Keep a known paid task observable when polling or downloading is interrupted.
                    return Err(audio.err().expect("audio is an error"));
                }
            }
        }
        if let Ok(mut output) = audio.as_ref().cloned() {
            output.name = format!("{}_{}", job.request.name, match job.request.mode { SeparationMode::Av => "音轨", SeparationMode::Vocals => "人声", SeparationMode::Background => "背景音" });
            job.outputs = vec![output]; self.save(job)?;
        }
        if job.silent_job_id.is_none() {
            job.silent_job_id = Some(self.local(job, Operation::SilentVideo).await?); self.save(job)?;
        }
        let silent = self.collect_local(job.silent_job_id.as_deref().unwrap_or_default()).await;
        if let Ok(mut output) = silent.as_ref().cloned() {
            output.name = format!("{}_无声", job.request.name); job.outputs.push(output);
        }
        if job.outputs.is_empty() { return Err(audio.err().or(silent.err()).unwrap_or_else(|| invalid("音视频分离失败。"))); }
        job.status = "completed".into();
        job.message = if audio.is_err() { format!("已创建无声视频，但音轨提取失败：{}", audio.err().unwrap().payload().message) }
            else if silent.is_err() { "已创建音轨，无声视频导出失败。".into() }
            else { match job.request.mode { SeparationMode::Av => "已创建音轨与无声视频节点", SeparationMode::Vocals => "已创建人声音轨与无声视频节点", SeparationMode::Background => "已创建背景音轨与无声视频节点" }.into() };
        self.save(job)
    }
}

#[tauri::command]
pub fn resume_canvas_av_separation(app: AppHandle, state: State<'_, BackendState>, job_id: String, canvas_id: String) -> CommandResult<SeparationJob> {
    (|| {
        let worker = Worker::new(&app, &state)?;
        let mut job = worker.read(&job_id)?;
        if job.request.canvas_id != canvas_id || job.status != "interrupted" || job.remote_id.is_none() {
            return Err(invalid("此任务不能重新读取；提交回执不明时请先核对 AI MediaKit 任务。"));
        }
        job.status = "running".into(); job.message = "正在重新读取原任务进度…".into(); worker.save(&job)?;
        worker.launch(job.clone(), false);
        Ok(job)
    })().command()
}
async fn payload(response: reqwest::Response) -> BackendResult<Value> {
    let status = response.status();
    let value: Value = response.json().await?;
    if !status.is_success() || value["success"] == false {
        return Err(invalid(value.pointer("/error/message").and_then(Value::as_str).unwrap_or("AI MediaKit 请求失败，请检查连接和余额。")));
    }
    Ok(value)
}

#[tauri::command]
pub async fn start_canvas_av_separation(app: AppHandle, state: State<'_, BackendState>, mut request: SeparationRequest) -> CommandResult<SeparationJob> {
    let result = async {
        let worker = Worker::new(&app, &state)?;
        worker.path(&request.job_id)?;
        if request.canvas_id.is_empty() || request.source_node_key.is_empty() || request.source.media_type() != super::types::MediaType::Video {
            return Err(invalid("请选择一段视频进行音视频分离。"));
        }
        if worker.path(&request.job_id)?.exists() {
            let existing = worker.read(&request.job_id)?;
            if existing.request.canvas_id != request.canvas_id || existing.request.source_node_key != request.source_node_key ||
                existing.request.mode != request.mode || serde_json::to_value(&existing.request.source)? != serde_json::to_value(&request.source)? {
                return Err(invalid("分离任务身份已被其他操作使用。"));
            }
            return Ok(existing);
        }
        let probe = worker.preparations.probe(request.source.clone()).await?;
        if probe.audio_streams.is_empty() { return Err(invalid("该视频不含音轨，无法分离音视频。")); }
        let base_url = if request.mode != SeparationMode::Av {
            if probe.duration_seconds > 180.0 { return Err(invalid("人声和背景音提取仅支持 3 分钟以内的视频。")); }
            let context = worker.providers.resolve_token_group(request.provider_id.as_deref().unwrap_or_default(), None)?;
            if context.adapter_id != ADAPTER { return Err(invalid("请先在供应商设置中启用火山 AI MediaKit 连接。")); }
            Some(context.base_url)
        } else { None };
        request.name = request.name.chars().take(100).collect::<String>().trim().to_owned();
        if request.name.is_empty() { request.name = "视频".into(); }
        let job = SeparationJob { request, status: "preparing".into(), message: "正在分离音视频，请稍候…".into(),
            created_at: chrono::Utc::now().timestamp_millis(), source_identity: probe.source_identity,
            base_url, remote_id: None, audio_job_id: None, silent_job_id: None, outputs: vec![], delivered: false };
        // Reserve exactly once, including concurrent invocations using the same client identity.
        match std::fs::OpenOptions::new().create_new(true).write(true).open(worker.path(&job.request.job_id)?) {
            Ok(mut file) => { serde_json::to_writer(&mut file, &job)?; file.flush()?; file.sync_all()?; },
            Err(e) if e.kind() == std::io::ErrorKind::AlreadyExists => return worker.read(&job.request.job_id),
            Err(e) => return Err(e.into()),
        }
        worker.launch(job.clone(), true);
        Ok(job)
    }.await;
    result.command()
}

#[tauri::command]
pub fn list_canvas_av_separations(app: AppHandle, state: State<'_, BackendState>, canvas_id: String) -> CommandResult<Vec<SeparationJob>> {
    (|| {
        let worker = Worker::new(&app, &state)?;
        let mut jobs = vec![];
        for entry in std::fs::read_dir(&worker.root)? {
            let entry = entry?;
            if entry.path().extension().and_then(|s| s.to_str()) != Some("json") { continue; }
            let Ok(mut job) = std::fs::read(entry.path()).ok().and_then(|b| serde_json::from_slice::<SeparationJob>(&b).ok()).ok_or(()) else { continue; };
            if job.request.canvas_id != canvas_id || job.delivered { continue; }
            let active = ACTIVE.lock().unwrap_or_else(|e| e.into_inner()).contains(&job.request.job_id);
            if !active {
                if job.status == "running" { worker.launch(job.clone(), false); }
                else if job.status == "preparing" {
                    job.status = "failed".into(); job.message = "分离准备已中断，请重新操作。".into(); worker.save(&job)?;
                }
                else if job.status == "submitting" {
                    job.status = "unknown".into(); job.message = "分离任务已中断，请核对远端任务后再操作，避免重复计费。".into(); worker.save(&job)?;
                }
            }
            jobs.push(job);
        }
        jobs.sort_by_key(|j| j.created_at);
        Ok(jobs)
    })().command()
}

#[tauri::command]
pub fn acknowledge_canvas_av_separation(app: AppHandle, state: State<'_, BackendState>, job_id: String, canvas_id: String) -> CommandResult<()> {
    (|| {
        let worker = Worker::new(&app, &state)?;
        let mut job = worker.read(&job_id)?;
        if job.request.canvas_id != canvas_id || !matches!(job.status.as_str(), "completed" | "failed") {
            return Err(invalid("分离任务尚不可确认交付。"));
        }
        job.delivered = true;
        worker.save(&job)
    })().command()
}
