//! Durable segment reshoots. Read/restore never dispatches a paid child.
use std::{collections::HashMap, path::{Path, PathBuf}, process::Stdio, sync::{Arc, Mutex, atomic::{AtomicBool, Ordering}}, time::Duration};
use serde::{Deserialize, Serialize};
use serde_json::{Value, json};
use tauri::State;
use uuid::Uuid;
use super::{BackendState, composer::VideoCompositionService, error::{BackendError, BackendResult, CommandResult, IntoCommandResult as _},
    tasks::{FrozenGenerationProfile, GenerationTaskService}, types::{GenerationOperation, GenerationTaskStatus, MediaReferenceTarget, MediaType, PromptSegment, SaveStatus, StartGenerationCommand},
    video_edit_source::VideoEditSourceService, video_preparation::{VideoPreparationProbe, probe_path}};

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct RetakeRange { pub id: String, pub start: f64, pub end: f64, pub prompt: Vec<PromptSegment> }
#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct StartVideoRetake {
    pub id: String, pub source: MediaReferenceTarget, pub source_identity: String, pub source_duration: f64,
    pub generation: StartGenerationCommand, pub ranges: Vec<RetakeRange>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub verified_source: Option<MediaReferenceTarget>,
}
#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct VideoRetakeJob {
    pub id: String, pub canvas_id: String, pub source_node_id: String, pub name: String,
    pub status: String, pub progress: f64, pub child_task_ids: Vec<String>, pub output_path: Option<String>,
    pub width: u32, pub height: u32, pub duration: f64, pub error: Option<String>, pub updated_at: u64,
}
#[derive(Serialize, Deserialize)]
struct Record {
    command: StartVideoRetake,
    profile: FrozenGenerationProfile,
    job: VideoRetakeJob,
    probe: VideoPreparationProbe,
    // Existing job records retain their original assignments on resume.
    #[serde(default)]
    timestamped: bool,
}
#[derive(Clone)]
pub struct VideoRetakeService { inner: Arc<Inner> }
struct Inner {
    directory: PathBuf, output: PathBuf, sources: VideoEditSourceService, engine: VideoCompositionService, tasks: GenerationTaskService,
    records: Mutex<()>, dispatch: Mutex<()>, starts: tokio::sync::Mutex<()>, running: Mutex<HashMap<String, Arc<AtomicBool>>>,
}
fn invalid(message: impl Into<String>) -> BackendError { BackendError::validation(message, Value::Null) }
fn stamp() -> u64 { std::time::SystemTime::now().duration_since(std::time::UNIX_EPOCH).unwrap_or_default().as_millis() as u64 }
fn active(status: &str) -> bool { matches!(status, "preparing" | "generating" | "assembling") }
fn check_cancel(cancel: &AtomicBool) -> BackendResult<()> { if cancel.load(Ordering::SeqCst) { Err(invalid("片段重拍已停止；已受理的远端任务可能继续执行并计费。")) } else { Ok(()) } }

fn timestamped_prompt(command: &StartVideoRetake) -> Vec<PromptSegment> {
    let mut prompt = vec![PromptSegment::Text { text: "以".into() }];
    prompt.push(PromptSegment::MediaReference {
        mention_id: format!("retake-{}", command.id),
        target: command.source.clone(),
        display_name_snapshot: "原视频".into(),
        type_position: None,
        content_index: None,
    });
    prompt.push(PromptSegment::Text {
        text: "为原片，保持原时间线、镜头节奏和总时长，只按以下时间区间修改画面。其他时段保持原样。".into(),
    });
    for range in &command.ranges {
        prompt.push(PromptSegment::Text {
            text: format!("\n[{:.3}s–{:.3}s] ", range.start, range.end),
        });
        if range.prompt.iter().any(|part| matches!(part, PromptSegment::Text { text } if !text.trim().is_empty())) {
            prompt.extend(range.prompt.iter().cloned());
        } else {
            prompt.push(PromptSegment::Text { text: "保持该段原样。".into() });
        }
    }
    prompt
}

impl VideoRetakeService {
    pub fn new(directory: PathBuf, output: PathBuf, sources: VideoEditSourceService, engine: VideoCompositionService, tasks: GenerationTaskService) -> BackendResult<Self> {
        std::fs::create_dir_all(&directory)?;
        let service = Self { inner: Arc::new(Inner { directory, output, sources, engine, tasks, records: Mutex::new(()), dispatch: Mutex::new(()), starts: tokio::sync::Mutex::new(()), running: Mutex::new(HashMap::new()) }) };
        // Startup marks interrupted local work; the user explicitly chooses whether to continue.
        for entry in std::fs::read_dir(&service.inner.directory)? {
            let entry = entry?; let path = entry.path();
            if path.extension().is_some_and(|ext| ext == "json") {
                let mut record: Record = serde_json::from_slice(&std::fs::read(&path)?)?;
                if active(&record.job.status) { record.job.status = "interrupted".into(); record.job.updated_at = stamp(); service.write(&record)?; }
            }
        }
        Ok(service)
    }
    fn id(id: &str) -> BackendResult<String> { Uuid::parse_str(id).map(|id| id.to_string()).map_err(|_| invalid("重拍任务身份无效")) }
    fn path(&self, id: &str) -> BackendResult<PathBuf> { Ok(self.inner.directory.join(format!("{}.json", Self::id(id)?))) }
    fn work(&self, id: &str) -> BackendResult<PathBuf> { Ok(self.inner.directory.join(Self::id(id)?)) }
    fn read(&self, id: &str) -> BackendResult<Record> { Ok(serde_json::from_slice(&std::fs::read(self.path(id)?)?)?) }
    fn write(&self, record: &Record) -> BackendResult<()> {
        let path = self.path(&record.job.id)?; let temporary = path.with_extension("pending");
        std::fs::write(&temporary, serde_json::to_vec(record)?)?;
        std::fs::rename(temporary, path)?; Ok(())
    }
    fn update(&self, id: &str, update: impl FnOnce(&mut Record)) -> BackendResult<VideoRetakeJob> {
        let _guard = self.inner.records.lock().map_err(|_| invalid("重拍记录暂不可用"))?;
        let mut record = self.read(id)?; update(&mut record); record.job.updated_at = stamp(); self.write(&record)?; Ok(record.job)
    }
    pub fn get(&self, id: &str) -> BackendResult<Option<VideoRetakeJob>> {
        let _guard = self.inner.records.lock().map_err(|_| invalid("重拍记录暂不可用"))?;
        if !self.path(id)?.exists() { return Ok(None); } Ok(Some(self.read(id)?.job))
    }
    pub async fn start(&self, mut command: StartVideoRetake) -> BackendResult<VideoRetakeJob> {
        let _start = self.inner.starts.lock().await;
        command.id = Self::id(&command.id)?;
        if let Some(job) = self.get(&command.id)? {
            if serde_json::to_value(&self.read(&command.id)?.command)? != serde_json::to_value(&command)? { return Err(invalid("同一重拍身份的参数已变化，请新建一次生成。")); }
            return Ok(job);
        }
        let generation = command.generation.clone();
        if generation.operation != GenerationOperation::VideoGeneration || generation.generation_count != 1 || command.source.media_type() != MediaType::Video ||
            generation.canvas_id.trim().is_empty() || generation.source_node_id.trim().is_empty() || command.ranges.len() > 5 {
            return Err(invalid("请选择一段视频，并最多选择 5 个重拍片段。"));
        }
        let profile = self.inner.tasks.freeze_profile(&generation.provider_connection_id, &generation.model_definition_id, GenerationOperation::VideoGeneration)?;
        if !super::model_schema::is_seedance_25_video_model(&profile.remote_model_id) { return Err(invalid("片段重拍需要支持视频编辑的 Seedance 2.5 模型。")); }
        if !generation.explicit_media.iter().any(|input| input.target == command.source) { return Err(invalid("源视频未连接，请重新选择。")); }
        if command.verified_source.as_ref().is_some_and(|target| !matches!(target, MediaReferenceTarget::Asset { media_type: MediaType::Video, .. })) {
            return Err(invalid("源视频校验回执无效，请重新校验。"));
        }
        // Seal the exact measured source before creating any paid task.
        let source = self.inner.sources.prepare(&command.source).await?;
        let result = async {
            let binary = self.inner.engine.ensure_ffmpeg().await?;
            let identity = super::media_source::source_signature(&source.path).await?;
            if identity != command.source_identity { return Err(invalid("源视频已改变，请重新打开片段重拍。")); }
            let probe = probe_path(&binary, &source.path).await?;
            if probe.width == 0 || probe.height == 0 || probe.duration_seconds < 4.0 || (probe.duration_seconds - command.source_duration).abs() > 0.1 { return Err(invalid("源视频时长已变化，或不足 4 秒，请重新选择。")); }
            command.ranges.sort_by(|a, b| a.start.total_cmp(&b.start));
            let mut previous = 0.0; let mut ids = std::collections::HashSet::new();
            for range in &command.ranges {
                if !range.start.is_finite() || !range.end.is_finite() || range.start < previous - 1e-6 || range.end > probe.duration_seconds + 0.01 || range.end - range.start < 4.0 - 1e-6 || range.end - range.start > 30.0 + 1e-6 || !ids.insert(&range.id) { return Err(invalid("重拍片段须互不重叠，且每段为 4–30 秒。")); }
                previous = range.end;
            }
            // Public Seedance connections retain their own real reference-duration limits.
            let limits = super::model_schema::seedance_reference_limits(&profile.remote_model_id);
            if let Some(limits) = limits {
                let longest = if command.ranges.is_empty() { probe.duration_seconds } else { command.ranges.iter().map(|r| r.end-r.start).fold(0.0_f64, f64::max) };
                if longest > limits.max_single_seconds + 0.01 { return Err(invalid(format!("当前 Seedance 服务单段参考视频最长 {} 秒，请缩短重拍选区。", limits.max_single_seconds))); }
            }
            let timestamped = command.ranges.len() > 1 && limits.is_some_and(|limits| probe.duration_seconds <= limits.max_single_seconds + 0.01)
                && matches!(profile.provider.adapter_id.as_str(), super::provider_adapter::ARK_ADAPTER_ID | super::provider_adapter::MOYU_ADAPTER_ID);
            let work = self.work(&command.id)?; std::fs::create_dir_all(&work)?;
            tokio::fs::copy(&source.path, work.join("source.mp4")).await?;
            if identity != super::media_source::source_signature(&source.path).await? { return Err(invalid("源视频在读取期间发生变化，请重试。")); }
            let job = VideoRetakeJob { id: command.id.clone(), canvas_id: generation.canvas_id.clone(), source_node_id: generation.source_node_id.clone(),
                name: generation.output_name.clone().unwrap_or_else(|| "片段重拍".into()), status: "preparing".into(), progress: 0.0,
                child_task_ids: (0..if timestamped { 1 } else { command.ranges.len().max(1) }).map(|_| Uuid::new_v4().to_string()).collect(), output_path: None,
                width: probe.width, height: probe.height, duration: probe.duration_seconds, error: None, updated_at: stamp() };
            { let _guard = self.inner.records.lock().map_err(|_| invalid("重拍记录暂不可用"))?;
                self.write(&Record { command: command.clone(), profile, job: job.clone(), probe, timestamped })?; }
            self.spawn(&job.id)?; Ok(job)
        }.await;
        let released = self.inner.sources.release(&source.preview_id).await;
        if let Err(error) = released { tauri_plugin_log::log::warn!("重拍预览清理失败：{error}"); } result
    }
    fn spawn(&self, id: &str) -> BackendResult<()> {
        let mut running = self.inner.running.lock().map_err(|_| invalid("重拍调度暂不可用"))?;
        if running.contains_key(id) { return Ok(()); }
        let cancel = Arc::new(AtomicBool::new(false)); running.insert(id.into(), cancel.clone()); drop(running);
        let service = self.clone(); let id = id.to_string();
        tauri::async_runtime::spawn(async move {
            if let Err(error) = service.run(&id, &cancel).await {
                let _ = service.update(&id, |record| { if record.job.status != "completed" { record.job.status = if cancel.load(Ordering::SeqCst) { "cancelled" } else { "failed" }.into(); record.job.error = Some(serde_json::to_string(&error.payload()).unwrap_or_else(|_| error.to_string())); } });
            }
            if let Ok(mut running) = service.inner.running.lock() { running.remove(&id); }
        }); Ok(())
    }
    pub fn resume(&self, id: &str) -> BackendResult<VideoRetakeJob> {
        let _dispatch = self.inner.dispatch.lock().map_err(|_| invalid("重拍调度暂不可用"))?;
        let job = self.get(id)?.ok_or_else(|| invalid("重拍任务不存在"))?;
        if !matches!(job.status.as_str(), "interrupted" | "failed") { return Err(invalid("只有中断或失败的重拍可以继续。")); }
        if self.inner.running.lock().map_err(|_| invalid("重拍调度暂不可用"))?.contains_key(id) { return Err(invalid("原任务正在收尾，请稍后继续。")); }
        let job = self.update(id, |r| { r.job.status = "preparing".into(); r.job.error = None; })?;
        self.spawn(id)?; Ok(job)
    }
    pub fn cancel(&self, id: &str) -> BackendResult<VideoRetakeJob> {
        let _dispatch = self.inner.dispatch.lock().map_err(|_| invalid("重拍调度暂不可用"))?;
        let job = self.get(id)?.ok_or_else(|| invalid("重拍任务不存在"))?;
        if !active(&job.status) { return Ok(job); }
        if let Some(cancel) = self.inner.running.lock().map_err(|_| invalid("重拍调度暂不可用"))?.get(id) { cancel.store(true, Ordering::SeqCst); }
        for task in &job.child_task_ids { if let Ok(progress) = self.inner.tasks.get_progress(task) { if !progress.summary.status.is_terminal() { self.inner.tasks.stop_locally(task)?; } } }
        self.update(id, |r| r.job.status = "cancelled".into())
    }
    async fn run(&self, id: &str, cancel: &AtomicBool) -> BackendResult<()> {
        let record = self.read(id)?; let work = self.work(id)?; let source = work.join("source.mp4");
        let binary = self.inner.engine.ensure_ffmpeg().await?;
        let whole = record.command.ranges.is_empty() || record.timestamped;
        let ranges = if whole {
            vec![RetakeRange { id: "whole".into(), start: 0.0, end: record.probe.duration_seconds,
                prompt: if record.timestamped { timestamped_prompt(&record.command) } else { record.command.generation.prompt.clone() } }]
        } else { record.command.ranges.clone() };
        let mut replacements = Vec::new();
        for (index, range) in ranges.iter().enumerate() {
            check_cancel(cancel)?;
            let target = match record.command.verified_source.as_ref().filter(|_| whole) {
                Some(target) => target.clone(),
                None => {
                    let clip = work.join(format!("input-{index}.mp4"));
                    if !clip.exists() {
                        self.normalize(&binary, &source, &source, range.start, range.end-range.start,
                            1.0, range.start, &record.probe, &record.probe, &clip, cancel).await?;
                    }
                    MediaReferenceTarget::LocalFile { path: clip.to_string_lossy().into_owned(), media_type: MediaType::Video, canvas_node_key: None }
                }
            };
            let mut generation = record.command.generation.clone();
            generation.client_task_id = Some(record.job.child_task_ids[index].clone());
            if !whole { generation.output_name = Some(format!("{} · 片段 {}", record.job.name, index+1)); }
            generation.generation_count = 1; generation.parameters["duration"] = json!(-1); generation.parameters["ratio"] = json!("adaptive");
            generation.video_task_type = Some(super::types::VideoTaskType::Edit);
            generation.prompt = range.prompt.clone();
            for part in &mut generation.prompt { if let PromptSegment::MediaReference { target: media, .. } = part { if *media == record.command.source { *media = target.clone(); } } }
            if !generation.prompt.iter().any(|part| matches!(part, PromptSegment::Text { text } if !text.trim().is_empty())) { generation.prompt.push(PromptSegment::Text { text: "原样重拍该视频，保持人物、场景、构图、动作与镜头节奏。".into() }); }
            for input in &mut generation.explicit_media { if input.target == record.command.source { input.target = target.clone(); } }
            self.update(id, |r| { r.job.status = "generating".into(); r.job.progress = 5.0 + index as f64/ranges.len() as f64*75.0; })?;
            { let _dispatch = self.inner.dispatch.lock().map_err(|_| invalid("重拍调度暂不可用"))?; check_cancel(cancel)?;
                if self.inner.tasks.prepare_frozen_child(&record.job.child_task_ids[index], generation, &record.profile)? { self.inner.tasks.dispatch_frozen_child(&record.job.child_task_ids[index]); } }
            let deadline = tokio::time::Instant::now() + Duration::from_secs(7200);
            let mut awaiting_result_record = None;
            let result = loop {
                check_cancel(cancel)?;
                let progress = self.inner.tasks.get_progress(&record.job.child_task_ids[index])?;
                if let Some(path) = progress.results.iter().filter(|r| r.media_type == MediaType::Video && r.save_status == SaveStatus::Succeeded).find_map(|r| r.final_path.as_ref()) { break PathBuf::from(path); }
                // Remote success precedes local download. Keep the same child slot while
                // its result is pending/writing; a reader must never submit another task.
                let saving = progress.summary.status == GenerationTaskStatus::Succeeded &&
                    (progress.results.is_empty() || progress.results.iter().any(|r| matches!(r.save_status, SaveStatus::Pending | SaveStatus::Writing)));
                if progress.summary.status == GenerationTaskStatus::Succeeded && progress.results.is_empty() {
                    let since = awaiting_result_record.get_or_insert_with(tokio::time::Instant::now);
                    if since.elapsed() > Duration::from_secs(30) { return Err(invalid("生成已完成但没有结果记录，请到生成历史检查原任务；应用不会自动重发。")); }
                }
                if progress.summary.status.is_terminal() && !saving { return Err(invalid(format!("片段 {} 未得到已保存的视频。请查看原生成任务 {}；继续处理不会重新提交该任务。", index+1, record.job.child_task_ids[index]))); }
                if tokio::time::Instant::now() > deadline { return Err(invalid("等待重拍结果超时，请先在生成历史核对原任务，再继续处理。")); }
                tokio::time::sleep(Duration::from_secs(1)).await;
            };
            if record.timestamped {
                replacements.extend(record.command.ranges.iter().cloned().map(|range| (range, result.clone())));
            } else {
                replacements.push((range.clone(), result));
            }
        }
        self.update(id, |r| { r.job.status = "assembling".into(); r.job.progress = 85.0; })?;
        let fps = if record.probe.fps.is_finite() && record.probe.fps > 0.0 { record.probe.fps.min(120.0) } else { 24.0 };
        let half_frame = 0.5 / fps;
        let mut parts = Vec::new(); let mut cursor = 0.0;
        for (index, (range, result)) in replacements.iter().enumerate() {
            // Fold sub-frame gaps into a replacement. FFmpeg can encode their audio
            // without producing a video frame, making the final segment invalid.
            let start = if range.start - cursor < half_frame { cursor } else { range.start };
            let end = if index + 1 == replacements.len() && record.probe.duration_seconds - range.end < half_frame {
                record.probe.duration_seconds
            } else { range.end };
            if start > cursor {
                let out = work.join(format!("keep-{index}.mp4"));
                let duration = start - cursor;
                self.normalize(&binary, &source, &source, cursor, duration, 1.0, cursor, &record.probe, &record.probe, &out, cancel).await?;
                parts.push((out, duration));
            }
            let probe = probe_path(&binary, &result.to_string_lossy()).await?;
            let out = work.join(format!("retake-{index}.mp4"));
            let duration = end - start;
            // A multi-range result follows the source timeline, so only selected
            // windows are read from it. Unselected windows still come from source.
            let (generated_start, speed) = if record.timestamped {
                let speed = record.probe.duration_seconds / probe.duration_seconds;
                (start / speed, speed)
            } else { (0.0, duration / probe.duration_seconds) };
            self.normalize(&binary, result, &source, generated_start, duration, speed, start, &probe, &record.probe, &out, cancel).await?;
            parts.push((out, duration));
            cursor = end;
        }
        if record.probe.duration_seconds > cursor + 0.001 {
            let out = work.join("keep-last.mp4");
            let duration = record.probe.duration_seconds - cursor;
            self.normalize(&binary, &source, &source, cursor, duration, 1.0, cursor, &record.probe, &record.probe, &out, cancel).await?;
            parts.push((out, duration));
        }
        // Anchor each cut to the edit timeline rather than the segment container's
        // reported length, which can include codec padding.
        let mut concat = String::from("ffconcat version 1.0\n");
        for (part, duration) in &parts {
            let name = part.file_name().unwrap().to_string_lossy();
            concat.push_str(&format!("file '{name}'\nduration {duration:.6}\n"));
        }
        tokio::fs::write(work.join("parts.txt"), concat).await?;
        std::fs::create_dir_all(&self.inner.output)?;
        let temporary = work.join("assembled.mp4"); let final_path = self.inner.output.join(format!("retake-{id}.mp4"));
        // AAC encoder preroll has a negative timestamp. Let audio discard its
        // preroll without shifting the zero-based video timeline by a frame.
        self.ffmpeg(&binary, &work, vec!["-copyts".into(),"-f".into(),"concat".into(),"-safe".into(),"1".into(),"-i".into(),"parts.txt".into(),"-t".into(),record.probe.duration_seconds.to_string(),"-vf".into(),format!("fps={fps}:start_time=0"),"-af".into(),"aresample=async=1:first_pts=0".into(),"-fps_mode".into(),"cfr".into(),"-c:v".into(),"libx264".into(),"-preset".into(),"fast".into(),"-crf".into(),"18".into(),"-c:a".into(),"aac".into(),"-ar".into(),"48000".into(),"-movflags".into(),"+faststart".into(),temporary.to_string_lossy().into_owned()], cancel).await?;
        let probe = probe_path(&binary, &temporary.to_string_lossy()).await?;
        if (probe.duration_seconds - record.probe.duration_seconds).abs() > 0.2 + ranges.len() as f64 / record.probe.fps.max(1.0) || probe.width != record.probe.width || probe.height != record.probe.height { return Err(invalid("重拍成片的时长或画幅校验未通过，原生成结果仍保留在任务历史。")); }
        check_cancel(cancel)?; tokio::fs::copy(&temporary, &final_path).await?; check_cancel(cancel)?;
        self.update(id, |r| { r.job.status = "completed".into(); r.job.progress = 100.0; r.job.output_path = Some(final_path.to_string_lossy().into_owned()); })?; Ok(())
    }
        async fn normalize(&self, binary: &Path, input: &Path, original: &Path, start: f64, duration: f64, speed: f64, audio_start: f64, probe: &VideoPreparationProbe, canvas: &VideoPreparationProbe, output: &Path, cancel: &AtomicBool) -> BackendResult<()> {
        if !speed.is_finite() || speed <= 0.0 { return Err(invalid("生成片段时长无效")); }
        let mut args = vec!["-ss".into(),start.to_string(),"-i".into(),input.to_string_lossy().into_owned()];
        let has_audio = !probe.audio_streams.is_empty();
        if !has_audio {
            if canvas.audio_streams.is_empty() { args.extend(["-f".into(),"lavfi".into(),"-i".into(),"anullsrc=r=48000:cl=stereo".into()]); }
            else { args.extend(["-ss".into(),audio_start.to_string(),"-i".into(),original.to_string_lossy().into_owned()]); }
        }
        let mut tempo = 1.0/speed; let mut filters = Vec::new();
        if has_audio { while tempo < 0.5 { filters.push("atempo=0.5".to_string()); tempo /= 0.5; } while tempo > 2.0 { filters.push("atempo=2".to_string()); tempo /= 2.0; } filters.push(format!("atempo={tempo}")); }
        filters.push(format!("aresample=48000,aformat=channel_layouts=stereo,asetpts=PTS-STARTPTS,apad,atrim=duration={duration}"));
        let fps = if canvas.fps.is_finite() && canvas.fps > 0.0 { canvas.fps.min(120.0) } else { 24.0 };
        let vf = format!("setpts={speed}*(PTS-STARTPTS),scale={}:{}:force_original_aspect_ratio=decrease,pad={}:{}:(ow-iw)/2:(oh-ih)/2,setsar=1,fps={fps},tpad=stop_mode=clone:stop_duration={duration}",canvas.width,canvas.height,canvas.width,canvas.height);
        args.extend(["-t".into(),duration.to_string(),"-map".into(),"0:v:0".into(),"-map".into(),if has_audio { "0:a:0" } else { "1:a:0" }.into(),"-vf".into(),vf,"-af".into(),filters.join(","),"-c:v".into(),"libx264".into(),"-preset".into(),"fast".into(),"-crf".into(),"18".into(),"-pix_fmt".into(),"yuv420p".into(),"-c:a".into(),"aac".into(),"-ar".into(),"48000".into(),output.to_string_lossy().into_owned()]);
        let temporary = output.with_extension("partial.mp4");
        if let Some(last) = args.last_mut() { *last = temporary.to_string_lossy().into_owned(); }
        self.ffmpeg(binary, output.parent().unwrap(), args, cancel).await?;
        let verified = probe_path(binary, &temporary.to_string_lossy()).await?;
        if (verified.duration_seconds - duration).abs() > 0.15 || verified.width != canvas.width || verified.height != canvas.height { return Err(invalid("视频片段校验失败，未提交下一次生成。")); }
        tokio::fs::rename(&temporary, output).await?; Ok(())
    }
    async fn ffmpeg(&self, binary: &Path, directory: &Path, args: Vec<String>, cancel: &AtomicBool) -> BackendResult<()> {
        check_cancel(cancel)?;
        let mut command = super::video_preparation::command(binary);
        command.args(["-nostdin","-hide_banner","-loglevel","error","-y"]).args(args).current_dir(directory).stdin(Stdio::null()).stdout(Stdio::null()).stderr(Stdio::piped()).kill_on_drop(true);
        let mut child = command.spawn()?; let stderr = child.stderr.take();
        let diagnostic = tokio::spawn(async move { use tokio::io::AsyncReadExt as _; let mut tail=Vec::new(); if let Some(mut stderr)=stderr { let mut buffer=[0;4096]; loop { let n=stderr.read(&mut buffer).await?; if n==0 { break; } tail.extend_from_slice(&buffer[..n]); if tail.len()>16000 { tail.drain(..tail.len()-16000); } } } Ok::<_,std::io::Error>(tail) });
        let status = loop { if cancel.load(Ordering::SeqCst) { child.kill().await?; child.wait().await?; let _=diagnostic.await; return check_cancel(cancel); }
            if let Some(status)=child.try_wait()? { break status; } tokio::time::sleep(Duration::from_millis(150)).await; };
        let tail=diagnostic.await.map_err(|e| invalid(e.to_string()))??;
        if !status.success() { return Err(invalid(format!("重拍视频处理失败：{}",String::from_utf8_lossy(&tail)))); } Ok(())
    }
}

#[tauri::command]
pub async fn start_canvas_video_retake(state: State<'_, BackendState>, command: StartVideoRetake) -> CommandResult<VideoRetakeJob> { state.video_retake.start(command).await.command() }
#[tauri::command]
pub fn get_canvas_video_retake(state: State<'_, BackendState>, id: String) -> CommandResult<Option<VideoRetakeJob>> { state.video_retake.get(&id).command() }
#[tauri::command]
pub fn resume_canvas_video_retake(state: State<'_, BackendState>, id: String) -> CommandResult<VideoRetakeJob> { state.video_retake.resume(&id).command() }
#[tauri::command]
pub fn cancel_canvas_video_retake(state: State<'_, BackendState>, id: String) -> CommandResult<VideoRetakeJob> { state.video_retake.cancel(&id).command() }
