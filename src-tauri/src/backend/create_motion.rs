use std::{
    collections::HashMap,
    fs::{self, File},
    io::Write as _,
    path::{Path, PathBuf},
    process::Stdio,
    sync::{
        Arc, Mutex,
        atomic::{AtomicBool, Ordering},
    },
    time::{Duration, Instant},
};

use image::{Rgba, RgbaImage};
use serde::{Deserialize, Serialize};
use serde_json::json;
use sha2::{Digest, Sha256};
use tauri::State;
use tokio::sync::Semaphore;
use uuid::Uuid;

use super::{
    BackendState,
    composer::VideoCompositionService,
    error::{BackendError, BackendResult, CommandResult, IntoCommandResult as _},
    process_tree::ProcessTree,
    types::{MediaReferenceTarget, MediaType},
    video_edit_source::{PreparedVideoEditSource, VideoEditSourceService},
};

#[derive(Debug, Clone, Copy, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
enum LayerKind {
    Circle,
    Rectangle,
    Triangle,
    Line,
    Text,
    Media,
}

#[derive(Debug, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
struct MotionLayer {
    kind: LayerKind,
    color: String,
    x: f64,
    y: f64,
    to_x: f64,
    to_y: f64,
    width: f64,
    height: f64,
    start: f64,
    end: f64,
    move_end: f64,
    fade: f64,
    #[serde(default)]
    text: Option<String>,
    #[serde(default)]
    asset: Option<usize>,
}

#[derive(Debug, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
struct MotionScene {
    background: String,
    layers: Vec<MotionLayer>,
}

#[derive(Debug, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct RenderMotionCommand {
    id: String,
    aspect_ratio: String,
    duration_seconds: u32,
    scene: MotionScene,
    references: Vec<MediaReferenceTarget>,
    soundtrack: Option<usize>,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
enum RenderStatus {
    Queued,
    Rendering,
    Succeeded,
    Failed,
    Cancelled,
    Interrupted,
}

impl RenderStatus {
    fn active(self) -> bool {
        matches!(self, Self::Queued | Self::Rendering)
    }
}

#[derive(Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct MotionRender {
    id: String,
    status: RenderStatus,
    progress: f64,
    output_path: Option<String>,
    error: Option<serde_json::Value>,
}

#[derive(Serialize, Deserialize)]
struct Receipt {
    fingerprint: String,
    job: MotionRender,
}

struct RunningRender {
    job: MotionRender,
    cancel: Arc<AtomicBool>,
}

struct Inner {
    root: PathBuf,
    composer: VideoCompositionService,
    sources: VideoEditSourceService,
    running: Mutex<HashMap<String, RunningRender>>,
    worker: Semaphore,
}

#[derive(Clone)]
pub struct CreateMotionService(Arc<Inner>);

impl CreateMotionService {
    pub fn new(root: PathBuf, composer: VideoCompositionService, sources: VideoEditSourceService) -> Self {
        Self(Arc::new(Inner { root, composer, sources, running: Mutex::default(), worker: Semaphore::new(1) }))
    }

    fn folder(&self, id: &str) -> BackendResult<PathBuf> {
        let id = Uuid::parse_str(id).map_err(|_| invalid("动效任务编号无效"))?;
        Ok(self.0.root.join(id.to_string()))
    }

    fn read_receipt(folder: &Path) -> BackendResult<Option<Receipt>> {
        match fs::read(folder.join("render.json")) {
            Ok(bytes) => Ok(Some(serde_json::from_slice(&bytes)?)),
            Err(error) if error.kind() == std::io::ErrorKind::NotFound => Ok(None),
            Err(error) => Err(error.into()),
        }
    }

    fn save_receipt(folder: &Path, receipt: &Receipt) -> BackendResult<()> {
        let mut temporary = tempfile::NamedTempFile::new_in(folder)?;
        temporary.write_all(&serde_json::to_vec(receipt)?)?;
        temporary.as_file().sync_all()?;
        temporary.persist(folder.join("render.json")).map_err(|error| error.error)?;
        Ok(())
    }

    pub fn get(&self, id: &str) -> BackendResult<Option<MotionRender>> {
        let folder = self.folder(id)?;
        let running = self.0.running.lock().map_err(|_| invalid("动效任务状态暂不可用"))?;
        if let Some(run) = running.get(id) { return Ok(Some(run.job.clone())); }
        let Some(Receipt { mut job, .. }) = Self::read_receipt(&folder)? else { return Ok(None) };
        let output = folder.join("final.mp4");
        if output.is_file() {
            job.status = RenderStatus::Succeeded;
            job.progress = 100.0;
            job.output_path = Some(output.to_string_lossy().into_owned());
            job.error = None;
        } else if job.status.active() || job.status == RenderStatus::Succeeded {
            job.status = RenderStatus::Interrupted;
            job.output_path = None;
            job.error = Some(json!(invalid("上次动效渲染未完成，或成片已移走。可以用原工程重新渲染。").payload()));
        }
        Ok(Some(job))
    }

    pub fn cancel(&self, id: &str) -> BackendResult<()> {
        let _ = self.folder(id)?;
        if let Some(run) = self.0.running.lock().map_err(|_| invalid("动效任务状态暂不可用"))?.get(id) {
            run.cancel.store(true, Ordering::Relaxed);
        }
        Ok(())
    }

    pub fn start(&self, mut command: RenderMotionCommand) -> BackendResult<MotionRender> {
        command.id = Uuid::parse_str(&command.id).map_err(|_| invalid("动效任务编号无效"))?.to_string();
        command.validate()?;
        let folder = self.folder(&command.id)?;
        let fingerprint = hex::encode(Sha256::digest(serde_json::to_vec(&command)?));
        let mut running = self.0.running.lock().map_err(|_| invalid("动效任务状态暂不可用"))?;
        if let Some(existing) = Self::read_receipt(&folder)? {
            if existing.fingerprint != fingerprint {
                return Err(BackendError::Conflict("动效工程内容已修改，请另存为新版本再渲染。".into()));
            }
            if let Some(run) = running.get(&command.id) { return Ok(run.job.clone()); }
            let output = folder.join("final.mp4");
            if output.is_file() {
                return Ok(MotionRender { status: RenderStatus::Succeeded, progress: 100.0,
                    output_path: Some(output.to_string_lossy().into_owned()), error: None, ..existing.job });
            }
        }
        let job = MotionRender { id: command.id.clone(), status: RenderStatus::Queued, progress: 0.0, output_path: None, error: None };
        fs::create_dir_all(&folder)?;
        Self::save_receipt(&folder, &Receipt { fingerprint: fingerprint.clone(), job: job.clone() })?;
        let cancel = Arc::new(AtomicBool::new(false));
        running.insert(command.id.clone(), RunningRender { job: job.clone(), cancel: Arc::clone(&cancel) });
        let service = self.clone();
        tauri::async_runtime::spawn(async move {
            let mut finished = MotionRender { id: command.id.clone(), status: RenderStatus::Succeeded,
                progress: 100.0, output_path: None, error: None };
            match service.render(&command, &folder, &cancel).await {
                Ok(path) => finished.output_path = Some(path.to_string_lossy().into_owned()),
                Err(_) if cancel.load(Ordering::Relaxed) => {
                    finished.status = RenderStatus::Cancelled;
                    finished.progress = 0.0;
                }
                Err(error) => {
                    finished.status = RenderStatus::Failed;
                    finished.progress = 0.0;
                    finished.error = Some(json!(error.payload()));
                }
            }
            if let Ok(mut running) = service.0.running.lock() {
                match Self::save_receipt(&folder, &Receipt { fingerprint, job: finished.clone() }) {
                    Ok(()) => { running.remove(&command.id); }
                    Err(error) => {
                        tauri_plugin_log::log::error!("could not save motion render {}: {error}", command.id);
                        if let Some(run) = running.get_mut(&command.id) { run.job = finished; }
                    }
                }
            }
        });
        Ok(job)
    }

    fn progress(&self, id: &str, progress: f64) {
        if let Ok(mut running) = self.0.running.lock() && let Some(run) = running.get_mut(id) {
            run.job.status = RenderStatus::Rendering;
            run.job.progress = progress;
        }
    }

    async fn render(&self, request: &RenderMotionCommand, folder: &Path, cancel: &AtomicBool) -> BackendResult<PathBuf> {
        let _permit = self.0.worker.acquire().await.map_err(|_| invalid("动效渲染器不可用"))?;
        check_cancel(cancel)?;
        self.progress(&request.id, 1.0);
        let executable = self.0.composer.ensure_ffmpeg().await?;
        let workspace = tempfile::tempdir_in(folder)?;

        let mut sources = HashMap::<usize, PreparedVideoEditSource>::new();
        let outcome = async {
            for asset in request.scene.layers.iter().filter_map(|layer| layer.asset).chain(request.soundtrack) {
                check_cancel(cancel)?;
                if let std::collections::hash_map::Entry::Vacant(entry) = sources.entry(asset) {
                    let source = self.0.sources.prepare_media(&request.references[asset]).await?;
                    entry.insert(source);
                }
            }
            let args = build_ffmpeg(request, &sources, workspace.path())?;
            check_cancel(cancel)?;
            let stderr_path = workspace.path().join("encoder.log");
            let mut encoder = tokio::process::Command::new(executable);
            encoder
                .args(["-nostdin", "-hide_banner", "-loglevel", "error", "-stats_period", "0.25", "-progress", "progress.txt", "-filter_complex_threads", "2"])
                .args(args).current_dir(workspace.path())
                .stdin(Stdio::null()).stdout(Stdio::null()).stderr(File::create(&stderr_path)?)
                .kill_on_drop(true);
            #[cfg(windows)]
            encoder.creation_flags(0x0800_0000);
            ProcessTree::configure(&mut encoder);
            let mut child = encoder.spawn()?;
            let _tree = ProcessTree::attach(&child)?;
            let started = Instant::now();
            let progress_path = workspace.path().join("progress.txt");
            let status = loop {
                check_cancel(cancel)?;
                if let Some(status) = child.try_wait()? { break status; }
                if started.elapsed() > Duration::from_secs(45 * 60) { return Err(invalid("动效编码超时，请缩短时长或减少图层。")); }
                if let Ok(report) = tokio::fs::read_to_string(&progress_path).await {
                    if let Some(elapsed) = report.lines().rev().find_map(|line| line.strip_prefix("out_time_us=")?.parse::<f64>().ok()) {
                        self.progress(&request.id, (100.0 * elapsed / (1_000_000.0 * request.duration_seconds as f64)).clamp(1.0, 99.0));
                    }
                }
                tokio::time::sleep(Duration::from_millis(400)).await;
            };
            if !status.success() {
                let diagnostic = fs::read_to_string(stderr_path).unwrap_or_default();
                return Err(BackendError::protocol("动效编码失败", json!({ "detail": diagnostic.chars().take(3000).collect::<String>() })));
            }
            check_cancel(cancel)?;
            let output = folder.join("final.mp4");
            fs::rename(workspace.path().join("draft.mp4"), &output)?;
            Ok(output)
        }.await;
        for (_, source) in sources { let _ = self.0.sources.release(&source.preview_id).await; }
        outcome
    }
}

fn invalid(message: impl Into<String>) -> BackendError { BackendError::validation(message, json!({})) }

fn check_cancel(cancel: &AtomicBool) -> BackendResult<()> {
    if cancel.load(Ordering::Relaxed) { Err(invalid("动效渲染已停止。")) } else { Ok(()) }
}

fn parse_color(value: &str) -> BackendResult<&str> {
    value.strip_prefix('#').filter(|hex| hex.len() == 6 && hex.bytes().all(|byte| byte.is_ascii_hexdigit()))
        .ok_or_else(|| invalid("动效色值需要使用 #RRGGBB。"))
}

impl RenderMotionCommand {
    fn dimensions(&self) -> BackendResult<(u32, u32)> {
        match self.aspect_ratio.as_str() {
            "21:9" => Ok((1890, 810)),
            "16:9" => Ok((1920, 1080)),
            "4:3" => Ok((1440, 1080)),
            "1:1" => Ok((1080, 1080)),
            "3:4" => Ok((1080, 1440)),
            "9:16" => Ok((1080, 1920)),
            _ => Err(invalid("请选择有效的动效画幅。")),
        }
    }

    fn validate(&self) -> BackendResult<()> {
        self.dimensions()?;
        if !(5..=360).contains(&self.duration_seconds) { return Err(invalid("动效时长须为 5 至 360 秒。")); }
        if self.scene.layers.is_empty() || self.scene.layers.len() > 24 {
            return Err(invalid("动效工程需要 1 至 24 个图层。"));
        }
        parse_color(&self.scene.background)?;
        if let Some(index) = self.soundtrack
            && self.references.get(index).map(|target| target.media_type()) != Some(MediaType::Audio) {
            return Err(invalid("所选配乐需要是音频素材。"));
        }
        for layer in &self.scene.layers {
            parse_color(&layer.color)?;
            let positions = [layer.x, layer.y, layer.to_x, layer.to_y];
            if positions.iter().any(|value| !(-1.0..=2.0).contains(value))
                || [layer.width, layer.height].iter().any(|value| !(0.003..=2.0).contains(value))
                || !(0.0..=1.0).contains(&layer.start)
                || !(layer.start..=1.0).contains(&layer.move_end)
                || !(layer.move_end..=1.0).contains(&layer.end)
                || layer.end <= layer.start
                || !(0.0..=0.5).contains(&layer.fade) {
                return Err(invalid("动效图层的尺寸、坐标或时间范围无效。"));
            }
            match layer.kind {
                LayerKind::Text if layer.text.as_ref().is_none_or(|text| text.trim().is_empty() || text.chars().count() > 280) =>
                    return Err(invalid("文字图层需包含 1 至 280 个字符。")),
                LayerKind::Media if !layer.asset.and_then(|index| self.references.get(index))
                    .is_some_and(|target| matches!(target.media_type(), MediaType::Image | MediaType::Video)) =>
                    return Err(invalid("动效图层引用的图片或视频不存在。")),
                LayerKind::Media => {}
                _ if layer.asset.is_some() => return Err(invalid("只有素材图层可以引用素材。")),
                _ => {}
            }
        }
        Ok(())
    }
}

fn expression(from: f64, to: f64, start: f64, end: f64, axis: u32) -> String {
    let start_value = from * axis as f64;
    let change = (to - from) * axis as f64;
    if change.abs() < 0.001 || end <= start { return format!("{start_value:.6}"); }
    let interval = end - start;
    format!("{start_value:.6}+({change:.6})*clip((t-{start:.6})/{interval:.6},0,1)")
}

fn shape_image(layer: &MotionLayer, path: &Path, w: u32, h: u32, color: &str) -> BackendResult<()> {
    let rgb = u32::from_str_radix(color, 16).map_err(|_| invalid("动效色值无效"))?;
    let pixel = Rgba([(rgb >> 16) as u8, (rgb >> 8) as u8, rgb as u8, 255]);
    let transparent = Rgba([0, 0, 0, 0]);
    let bitmap = RgbaImage::from_fn(w, h, |x, y| {
        let u = 2.0 * (x as f64 + 0.5) / w as f64 - 1.0;
        let v = 2.0 * (y as f64 + 0.5) / h as f64 - 1.0;
        let painted = match layer.kind {
            LayerKind::Circle => u * u + v * v <= 1.0,
            LayerKind::Triangle => u.abs() <= (v + 1.0) * 0.5,
            LayerKind::Line => v.abs() <= 0.23,
            _ => true,
        };
        if painted { pixel } else { transparent }
    });
    bitmap.save(path).map_err(|error| BackendError::protocol("动效图层写入失败", json!({ "detail": error.to_string() })))
}

fn prepare_font(folder: &Path) -> BackendResult<()> {
    #[cfg(windows)]
    let candidates = {
        let directory = std::env::var_os("WINDIR").map(PathBuf::from).unwrap_or_else(|| PathBuf::from(r"C:\Windows")).join("Fonts");
        vec![directory.join("msyh.ttc"), directory.join("simhei.ttf"), directory.join("arial.ttf")]
    };
    #[cfg(target_os = "macos")]
    let candidates: Vec<PathBuf> = ["/System/Library/Fonts/PingFang.ttc", "/System/Library/Fonts/Supplemental/Songti.ttc",
        "/System/Library/Fonts/Supplemental/Arial.ttf"].into_iter().map(PathBuf::from).collect();
    #[cfg(not(any(windows, target_os = "macos")))]
    let candidates: Vec<PathBuf> = ["/usr/share/fonts/opentype/noto/NotoSansCJK-Regular.ttc",
        "/usr/share/fonts/truetype/dejavu/DejaVuSans.ttf"].into_iter().map(PathBuf::from).collect();
    let path = candidates.into_iter().find(|path| path.is_file()).ok_or_else(|| invalid("系统中找不到用于动效文字的字体。"))?;
    fs::copy(path, folder.join("motion-font.ttf"))?;
    Ok(())
}

fn build_ffmpeg(command: &RenderMotionCommand, sources: &HashMap<usize, PreparedVideoEditSource>, work: &Path) -> BackendResult<Vec<String>> {
    let duration = command.duration_seconds as f64;
    let (width, height) = command.dimensions()?;
    let side = width.min(height);
    let color = parse_color(&command.scene.background)?;
    let mut graph = vec![format!("color=c=0x{color}:s={width}x{height}:r=30:d={duration}[base]")];
    let mut args = Vec::new();
    let mut main = "base".to_owned();
    let mut input_index = 0;
    let mut font_loaded = false;

    for (index, layer) in command.scene.layers.iter().enumerate() {
        let color = parse_color(&layer.color)?;
        let start = layer.start * duration;
        let end = layer.end * duration;
        let move_end = layer.move_end * duration;
        let fade = (layer.fade * duration).min((end - start) / 2.0);
        let x = expression(layer.x, layer.to_x, start, move_end, width);
        let y = expression(layer.y, layer.to_y, start, move_end, height);
        let enable = format!("between(t,{start:.6},{end:.6})");
        let next = format!("layer{index}");
        if matches!(layer.kind, LayerKind::Text) {
            if !font_loaded { prepare_font(work)?; font_loaded = true; }
            let name = format!("text-{index}.txt");
            fs::write(work.join(&name), layer.text.as_deref().unwrap_or_default())?;
            let size = (side as f64 * layer.height).round().max(8.0);
            let alpha = if fade > 0.001 { format!("clip(min((t-{start:.6})/{fade:.6},({end:.6}-t)/{fade:.6}),0,1)") } else { "1".into() };
            graph.push(format!("[{main}]drawtext=fontfile=motion-font.ttf:textfile={name}:expansion=none:fontcolor=0x{color}:fontsize={size:.0}:x='{x}-tw/2':y='{y}-th/2':alpha='{alpha}':enable='{enable}'[{next}]"));
        } else {
            let w = (side as f64 * layer.width).round().max(2.0) as u32;
            let h = (side as f64 * layer.height).round().max(2.0) as u32;
            let mut input_filter = "format=rgba".to_owned();
            if let Some(asset) = layer.asset {
                let path = &sources.get(&asset).ok_or_else(|| invalid("未读取到动效素材。"))?.path;
                if command.references[asset].media_type() == MediaType::Image {
                    args.extend(["-loop".into(), "1".into(), "-framerate".into(), "30".into()]);
                } else {
                    args.extend(["-stream_loop".into(), "-1".into()]);
                }
                args.extend(["-protocol_whitelist".into(), "file,pipe".into(), "-i".into(), path.clone()]);
                input_filter = format!("fps=30,scale={w}:{h}:force_original_aspect_ratio=decrease,format=rgba");
            } else {
                let file = format!("shape-{index}.png");
                shape_image(layer, &work.join(&file), w, h, color)?;
                args.extend(["-loop".into(), "1".into(), "-framerate".into(), "30".into(), "-i".into(), file]);
            }
            if fade > 0.001 {
                input_filter.push_str(&format!(",fade=t=in:st={start:.6}:d={fade:.6}:alpha=1,fade=t=out:st={:.6}:d={fade:.6}:alpha=1", end - fade));
            }
            graph.push(format!("[{input_index}:v]{input_filter}[sprite{index}]"));
            graph.push(format!("[{main}][sprite{index}]overlay=x='{x}-w/2':y='{y}-h/2':enable='{enable}'[{next}]"));
            input_index += 1;
        }
        main = next;
    }
    if let Some(asset) = command.soundtrack {
        let path = &sources.get(&asset).ok_or_else(|| invalid("未读取到配乐素材。"))?.path;
        args.extend(["-stream_loop".into(), "-1".into(), "-protocol_whitelist".into(), "file,pipe".into(), "-i".into(), path.clone()]);
        graph.push(format!("[{input_index}:a]atrim=duration={duration:.3},asetpts=PTS-STARTPTS,afade=t=out:st={:.3}:d=0.6[audio]", duration - 0.6));
    }
    args.extend(["-filter_complex".into(), graph.join(";"), "-map".into(), format!("[{main}]")]);
    if command.soundtrack.is_some() {
        args.extend(["-map".into(), "[audio]".into(), "-c:a".into(), "aac".into(), "-ar".into(), "48000".into()]);
    }
    args.extend(["-t".into(), command.duration_seconds.to_string(), "-c:v".into(), "libx264".into(), "-threads".into(), "4".into(),
        "-preset".into(), "veryfast".into(), "-crf".into(), "19".into(), "-pix_fmt".into(), "yuv420p".into(),
        "-movflags".into(), "+faststart".into(), "draft.mp4".into()]);
    Ok(args)
}

#[tauri::command]
pub async fn start_create_motion_render(state: State<'_, BackendState>, command: RenderMotionCommand) -> CommandResult<MotionRender> {
    state.create_motion.start(command).command()
}

#[tauri::command]
pub async fn get_create_motion_render(state: State<'_, BackendState>, id: String) -> CommandResult<Option<MotionRender>> {
    state.create_motion.get(&id).command()
}

#[tauri::command]
pub async fn cancel_create_motion_render(state: State<'_, BackendState>, id: String) -> CommandResult<()> {
    state.create_motion.cancel(&id).command()
}
