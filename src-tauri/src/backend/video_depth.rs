//! Local Video Depth Anything jobs. Durable receipts, one GPU worker, no cloud upload.
use std::{collections::HashMap, path::{Path, PathBuf}, process::Stdio, sync::{Arc, Mutex}, time::Duration};
use futures_util::StreamExt as _;
use serde::{Deserialize, Serialize};
use serde_json::Value;
use sha2::{Digest, Sha256};
use tauri::State;
use tokio::{io::{AsyncBufReadExt, AsyncReadExt, BufReader}, sync::Semaphore};
use tokio_util::sync::CancellationToken;
use super::{BackendState, composer::VideoCompositionService, error::{BackendError, BackendResult, CommandResult, IntoCommandResult as _},
    media_source::source_signature, process_tree::ProcessTree, types::{MediaReferenceTarget, MediaType},
    video_edit_source::VideoEditSourceService, video_preparation::{VideoPreparationOutput, probe_path}};

#[derive(Clone, Debug, Serialize, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct DepthCommand {
    pub job_id: String,
    pub source: MediaReferenceTarget,
    pub resolution: u32,
}
#[derive(Clone, Debug, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct DepthJob {
    #[serde(flatten)]
    pub command: DepthCommand,
    pub attempt: u32,
    pub status: String,
    pub stage: String,
    pub progress: f64,
    pub message: String,
    pub source_identity: Option<String>,
    pub output: Option<VideoPreparationOutput>,
    pub error: Option<String>,
    pub updated_at: i64,
}
fn active(job: &DepthJob) -> bool { job.status == "queued" || job.status == "processing" }
fn invalid(message: impl Into<String>) -> BackendError { BackendError::validation(message, Value::Null) }

struct Inner {
    root: PathBuf,
    resources: PathBuf,
    output: PathBuf,
    jobs: Mutex<HashMap<String, DepthJob>>,
    cancellations: Mutex<HashMap<String, CancellationToken>>,
    worker: Semaphore,
    composer: VideoCompositionService,
    sources: VideoEditSourceService,
}
#[derive(Clone)]
pub struct VideoDepthService(Arc<Inner>);

impl VideoDepthService {
    pub fn new(root: PathBuf, resources: PathBuf, output: PathBuf, composer: VideoCompositionService, sources: VideoEditSourceService) -> BackendResult<Self> {
        std::fs::create_dir_all(root.join("jobs"))?;
        std::fs::create_dir_all(&output)?;
        let mut jobs = HashMap::new();
        for entry in std::fs::read_dir(root.join("jobs"))?.flatten() {
            if entry.path().extension().is_none_or(|v| v != "json") { continue; }
            let Ok(bytes) = std::fs::read(entry.path()) else { continue; };
            let Ok(mut job) = serde_json::from_slice::<DepthJob>(&bytes) else { continue; };
            if active(&job) {
                job.status = "interrupted".into();
                job.message = "上次处理已中断，可以重新提取。".into();
                job.error = Some(job.message.clone());
            }
            jobs.insert(job.command.job_id.clone(), job);
        }
        Ok(Self(Arc::new(Inner { root, resources, output, jobs: Mutex::new(jobs), cancellations: Mutex::new(HashMap::new()),
            worker: Semaphore::new(1), composer, sources })))
    }
    fn save(&self, job: &DepthJob) -> BackendResult<()> {
        let target = self.0.root.join("jobs").join(format!("{}.json", job.command.job_id));
        let temporary = target.with_extension("json.tmp");
        std::fs::write(&temporary, serde_json::to_vec(job)?)?;
        std::fs::rename(temporary, target)?;
        Ok(())
    }
    pub fn get(&self, id: &str) -> BackendResult<Option<DepthJob>> {
        Ok(self.0.jobs.lock().map_err(|_| invalid("深度任务状态不可用。"))?.get(id).cloned())
    }
    pub fn start(&self, command: DepthCommand, retry: bool) -> BackendResult<DepthJob> {
        uuid::Uuid::parse_str(&command.job_id).map_err(|_| invalid("深度任务身份无效。"))?;
        if command.source.media_type() != MediaType::Video || ![480, 720].contains(&command.resolution) {
            return Err(invalid("请选择视频和 480 P / 720 P 清晰度。"));
        }
        let mut jobs = self.0.jobs.lock().map_err(|_| invalid("深度任务状态不可用。"))?;
        let existing = jobs.get(&command.job_id);
        if let Some(job) = existing {
            if job.command != command { return Err(invalid("任务参数已变化，请重新创建深度动作捕捉节点。")); }
            if active(job) || job.status == "succeeded" || !retry { return Ok(job.clone()); }
        }
        let job = DepthJob { attempt: existing.map_or(1, |j| j.attempt + 1), command, status: "queued".into(), stage: "queued".into(),
            progress: 0., message: "等待本机 GPU…".into(), source_identity: None, output: None, error: None, updated_at: chrono::Utc::now().timestamp_millis() };
        self.save(&job)?;
        jobs.insert(job.command.job_id.clone(), job.clone());
        let cancel = CancellationToken::new();
        self.0.cancellations.lock().map_err(|_| invalid("深度任务队列不可用。"))?.insert(job.command.job_id.clone(), cancel.clone());
        let service = self.clone();
        let background = job.clone();
        tauri::async_runtime::spawn(async move { service.run(background, cancel).await; });
        Ok(job)
    }
    pub fn cancel(&self, id: &str) -> BackendResult<DepthJob> {
        let mut jobs = self.0.jobs.lock().map_err(|_| invalid("深度任务状态不可用。"))?;
        let job = jobs.get_mut(id).ok_or_else(|| invalid("深度任务不存在。"))?;
        if active(job) {
            job.status = "cancelled".into(); job.message = "已取消提取".into();
            job.updated_at = chrono::Utc::now().timestamp_millis();
            self.save(job)?;
            if let Some(cancel) = self.0.cancellations.lock().map_err(|_| invalid("深度任务队列不可用。"))?.get(id) { cancel.cancel(); }
        }
        Ok(job.clone())
    }
    fn update(&self, id: &str, attempt: u32, change: impl FnOnce(&mut DepthJob)) -> BackendResult<()> {
        let mut jobs = self.0.jobs.lock().map_err(|_| invalid("深度任务状态不可用。"))?;
        let previous = jobs.get(id).ok_or_else(|| invalid("深度任务不存在。"))?;
        if previous.attempt != attempt || !active(previous) { return Err(invalid("深度任务已停止。")); }
        let mut job = previous.clone();
        change(&mut job); job.updated_at = chrono::Utc::now().timestamp_millis(); self.save(&job)?;
        jobs.insert(id.into(), job); Ok(())
    }
    async fn run(&self, job: DepthJob, cancel: CancellationToken) {
        let id = &job.command.job_id;
        let partial = self.0.output.join(format!("{id}-{}.partial.mp4", job.attempt));
        let output = self.0.output.join(format!("{id}-{}.mp4", job.attempt));
        let result = async {
            let _permit = tokio::select! { p = self.0.worker.acquire() => p.map_err(|_| invalid("GPU 队列已关闭。"))?, () = cancel.cancelled() => return Err(invalid("已取消提取")) };
            self.update(id, job.attempt, |j| { j.status = "processing".into(); j.stage = "preparing".into(); j.message = "正在准备视频…".into(); })?;
            let preview = self.0.sources.prepare(&job.command.source).await?;
            let result = async {
                let signature = source_signature(&preview.path).await?;
                self.update(id, job.attempt, |j| j.source_identity = Some(signature.clone()))?;
                let ffmpeg = self.0.composer.ensure_ffmpeg().await?;
                let probe = probe_path(&ffmpeg, &preview.path).await?;
                if probe.width == 0 || probe.height == 0 { return Err(invalid("视频没有可读取的画面。")); }
                // The local model has no LibTV cloud duration quota. Never truncate input.
                let python = self.environment(&job, &cancel).await?;
                let args = vec![self.0.resources.join("runner.py").to_string_lossy().into_owned(),
                    "--source".into(), preview.path.clone(), "--output".into(), partial.to_string_lossy().into_owned(),
                    "--models".into(), self.0.root.join("models").to_string_lossy().into_owned(),
                    "--resolution".into(), job.command.resolution.to_string(), "--ffmpeg".into(), ffmpeg.to_string_lossy().into_owned()];
                self.process(&python, &args, &job, &cancel).await?;
                if cancel.is_cancelled() { return Err(invalid("已取消提取")); }
                if source_signature(&preview.path).await? != signature { return Err(invalid("源视频已变化，请重新选择后提取。")); }
                let measured = probe_path(&ffmpeg, &partial.to_string_lossy()).await?;
                if measured.width == 0 || measured.height == 0 || (measured.duration_seconds - probe.duration_seconds).abs() > (2. / probe.fps.max(1.)).max(0.3) {
                    return Err(invalid("深度视频时长或画面校验失败，未发布结果。"));
                }
                tokio::fs::rename(&partial, &output).await?;
                Ok(VideoPreparationOutput { kind: "video".into(), path: output.to_string_lossy().into_owned(), name: "深度动作捕捉.mp4".into(), mime_type: "video/mp4".into(),
                    duration_seconds: measured.duration_seconds, width: Some(measured.width), height: Some(measured.height) })
            }.await;
            let _ = self.0.sources.release(&preview.preview_id).await;
            result
        }.await;
        let committed = match result {
            Ok(media) => self.update(id, job.attempt, |j| { j.status = "succeeded".into(); j.stage = "completed".into(); j.progress = 100.; j.message = "提取完成".into(); j.output = Some(media); }),
            Err(error) => {
                tauri_plugin_log::log::error!("[video-depth] 深度提取失败: jobId={id}, error={error}");
                self.update(id, job.attempt, |j| { j.status = "failed".into(); j.message = "深度提取失败".into(); j.error = Some(error.to_string()); })
            }
        };
        let _ = tokio::fs::remove_file(&partial).await;
        // The worker owns this UUID/attempt-specific directory, including when
        // cancellation terminates Python before its context managers can run.
        let work = partial.with_extension("work");
        if work.parent() == Some(self.0.output.as_path()) {
            // Windows can retain a just-terminated process's mapped file briefly.
            for attempt in 0..30 {
                match tokio::fs::remove_dir_all(&work).await {
                    Ok(()) => break,
                    Err(error) if error.kind() == std::io::ErrorKind::NotFound => break,
                    Err(error) => {
                        if attempt == 0 || attempt == 29 { tauri_plugin_log::log::warn!("[video-depth] 临时目录清理失败（第 {} 次）：{}: {error}", attempt + 1, work.display()); }
                        tokio::time::sleep(Duration::from_millis(200)).await;
                    }
                }
            }
        }
        if committed.is_err() { let _ = tokio::fs::remove_file(&output).await; }
        if let Ok(jobs) = self.0.jobs.lock() {
            if jobs.get(id).is_some_and(|j| j.attempt == job.attempt) {
                if let Ok(mut slots) = self.0.cancellations.lock() { slots.remove(id); }
            }
        }
    }
    async fn environment(&self, job: &DepthJob, cancel: &CancellationToken) -> BackendResult<PathBuf> {
        let env = self.0.root.join("runtime-v1");
        let python = env.join(if cfg!(windows) { "Scripts/python.exe" } else { "bin/python" });
        if env.join("ready-v1").is_file() && python.is_file() { return Ok(python); }
        self.update(&job.command.job_id, job.attempt, |j| { j.stage = "installing".into(); j.message = "首次使用，正在准备 GPU 环境（可能需要几分钟）…".into(); })?;
        let uv = self.ensure_uv().await?;
        if !python.is_file() {
            self.process(&uv, &["venv".into(), "--python".into(), "3.12".into(), "--managed-python".into(), env.to_string_lossy().into_owned()], job, cancel).await?;
        }
        let mut torch = vec!["pip".into(), "install".into(), "--python".into(), python.to_string_lossy().into_owned(), "torch==2.9.1".into(), "torchvision==0.24.1".into()];
        if !cfg!(target_os = "macos") { torch.extend(["--index-url".into(), "https://download.pytorch.org/whl/cu128".into()]); }
        self.process(&uv, &torch, job, cancel).await?;
        self.process(&uv, &["pip".into(), "install".into(), "--python".into(), python.to_string_lossy().into_owned(), "-r".into(), self.0.resources.join("requirements.txt").to_string_lossy().into_owned()], job, cancel).await?;
        tokio::fs::write(env.join("ready-v1"), b"torch2.9.1-vda-small-v1").await?;
        Ok(python)
    }
    async fn process(&self, binary: &Path, args: &[String], job: &DepthJob, cancel: &CancellationToken) -> BackendResult<()> {
        if cancel.is_cancelled() { return Err(invalid("已取消提取")); }
        let mut command = tokio::process::Command::new(binary);
        command.args(args).current_dir(&self.0.resources).env("PYTHONUNBUFFERED", "1").env("PYTHONUTF8", "1")
            .env("HF_HUB_DISABLE_TELEMETRY", "1").stdin(Stdio::null()).stdout(Stdio::piped()).stderr(Stdio::piped()).kill_on_drop(true);
        #[cfg(windows)] command.creation_flags(0x0800_0000);
        ProcessTree::configure(&mut command);
        let mut child = command.spawn()?;
        let tree = ProcessTree::attach(&child)?;
        let mut lines = BufReader::new(child.stdout.take().ok_or_else(|| invalid("无法读取提取进度。"))?).lines();
        let stderr = child.stderr.take().ok_or_else(|| invalid("无法读取提取日志。"))?;
        let errors = tauri::async_runtime::spawn(async move {
            let mut reader = BufReader::new(stderr); let mut tail = Vec::new(); let mut buffer = [0u8;4096];
            while let Ok(n) = reader.read(&mut buffer).await { if n == 0 { break; } tail.extend_from_slice(&buffer[..n]); if tail.len() > 8192 { tail.drain(..tail.len()-8192); } } tail
        });
        let operation = async {
            while let Some(line) = lines.next_line().await? {
                if let Ok(value) = serde_json::from_str::<Value>(&line) {
                    self.update(&job.command.job_id, job.attempt, |j| {
                        if let Some(v) = value["stage"].as_str() { j.stage = v.into(); }
                        if let Some(v) = value["message"].as_str() { j.message = v.into(); }
                        if let Some(v) = value["progress"].as_f64() { j.progress = v.clamp(0.,99.); }
                    })?;
                }
            }
            let status = child.wait().await?;
            if !status.success() {
                let log = errors.await.map_err(|e| invalid(e.to_string()))?;
                return Err(invalid(format!("本机深度处理失败：{}", String::from_utf8_lossy(&log))));
            }
            Ok(())
        };
        let result = tokio::select! {
            result = tokio::time::timeout(Duration::from_secs(7200), operation) => result.map_err(|_| invalid("深度处理超时，请缩短视频后重试。"))?,
            () = cancel.cancelled() => Err(invalid("已取消提取")),
        };
        if result.is_err() { let _ = child.kill().await; let _ = child.wait().await; }
        drop(tree);
        result
    }
    async fn ensure_uv(&self) -> BackendResult<PathBuf> {
        let name = if cfg!(windows) { "uv.exe" } else { "uv" };
        if let Some(home) = std::env::var_os(if cfg!(windows) { "USERPROFILE" } else { "HOME" }) {
            let path = PathBuf::from(home).join(".local/bin").join(name); if path.is_file() { return Ok(path); }
        }
        if let Some(paths) = std::env::var_os("PATH") { for p in std::env::split_paths(&paths) { let p = p.join(name); if p.is_file() { return Ok(p); } } }
        let installed = self.0.root.join("bootstrap").join(name); if installed.is_file() { return Ok(installed); }
        let (archive, hash) = if cfg!(windows) { ("uv-x86_64-pc-windows-msvc.zip", "eb02fd95d8e0eed462b4a67ecdd320d865b38c560bffcda9a0b87ec944bdf036") }
            else if cfg!(all(target_os="macos",target_arch="aarch64")) { ("uv-aarch64-apple-darwin.tar.gz", "fcf0a9ea6599c6ae28a4c854ac6da76f2c889354d7c36ce136ef071f7ab9721f") }
            else if cfg!(target_os="macos") { ("uv-x86_64-apple-darwin.tar.gz", "171eb8c518313e157c5b4cec7b4f743bc6bab1bd23e09b646679a02d096a047f") }
            else { ("uv-x86_64-unknown-linux-gnu.tar.gz", "30ccbf0a66dc8727a02b0e245c583ee970bdafecf3a443c1686e1b30ec4939e8") };
        let url = format!("https://github.com/astral-sh/uv/releases/download/0.9.26/{archive}");
        let fallback = reqwest::Client::builder().timeout(Duration::from_secs(180)).build()?;
        let client = super::staging::fake_ip_aware_client(&url, fallback).await;
        let response = client.get(url).send().await?.error_for_status()?;
        let mut bytes = Vec::new(); let mut stream = response.bytes_stream();
        while let Some(part) = stream.next().await { bytes.extend_from_slice(&part?); if bytes.len()>80*1024*1024 { return Err(invalid("运行环境下载大小异常。")); } }
        if hex::encode(Sha256::digest(&bytes)) != hash { return Err(invalid("运行环境校验失败，请重试。")); }
        let destination = installed.clone();
        tokio::task::spawn_blocking(move || -> BackendResult<()> {
            let data = if archive.ends_with(".zip") {
                let mut zip = zip::ZipArchive::new(std::io::Cursor::new(bytes)).map_err(|e| invalid(e.to_string()))?;
                let mut file = zip.by_name(name).map_err(|e| invalid(e.to_string()))?; let mut data = Vec::new(); std::io::Read::read_to_end(&mut file, &mut data)?; data
            } else {
                let mut tar = tar::Archive::new(flate2::read::GzDecoder::new(std::io::Cursor::new(bytes))); let mut data = Vec::new();
                for item in tar.entries()? { let mut item = item?; if item.path()?.file_name().is_some_and(|v| v==name) { std::io::Read::read_to_end(&mut item,&mut data)?; break; } } data
            };
            if data.is_empty() { return Err(invalid("运行环境压缩包不完整。")); }
            std::fs::create_dir_all(destination.parent().ok_or_else(|| invalid("环境路径无效。"))?)?;
            std::fs::write(&destination, data)?;
            #[cfg(unix)] { use std::os::unix::fs::PermissionsExt; std::fs::set_permissions(&destination,std::fs::Permissions::from_mode(0o755))?; }
            Ok(())
        }).await.map_err(|e| invalid(e.to_string()))??;
        Ok(installed)
    }
}

#[tauri::command]
pub async fn start_video_depth(state: State<'_, BackendState>, command: DepthCommand, retry: Option<bool>) -> CommandResult<DepthJob> { state.video_depth.start(command, retry.unwrap_or(false)).command() }
#[tauri::command]
pub async fn get_video_depth(state: State<'_, BackendState>, job_id: String) -> CommandResult<Option<DepthJob>> { state.video_depth.get(&job_id).command() }
#[tauri::command]
pub async fn cancel_video_depth(state: State<'_, BackendState>, job_id: String) -> CommandResult<DepthJob> { state.video_depth.cancel(&job_id).command() }
