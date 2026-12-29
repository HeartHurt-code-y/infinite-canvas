//! 统一媒体文件导出与格式转换（图片 PNG / JPG / GIF 互转，以及视频导出高质量调色板 GIF）。

use std::{
    fs::File,
    io::{self, BufWriter, Write as _},
    path::{Path, PathBuf},
    time::Duration,
};

use image::{
    DynamicImage, ImageDecoder as _, ImageFormat, ImageReader, Limits, Rgb, RgbImage,
    codecs::jpeg::JpegEncoder,
};
use serde::{Deserialize, Serialize};
use serde_json::{Value, json};
use tauri::{AppHandle, State};
use uuid::Uuid;

use super::{
    BackendState,
    error::{BackendError, BackendResult, CommandResult, IntoCommandResult as _},
    video_preparation::command as ffmpeg_command,
};

const JPEG_EXPORT_QUALITY: u8 = 92;
const DEFAULT_VIDEO_GIF_FPS: u32 = 15;
const DEFAULT_VIDEO_GIF_MAX_WIDTH: u32 = 480;
const MAX_GIF_FPS: u32 = 30;
const MIN_GIF_WIDTH: u32 = 120;
const MAX_GIF_WIDTH: u32 = 1920;
const IMAGE_FFMPEG_TIMEOUT: Duration = Duration::from_secs(90);
const VIDEO_GIF_TIMEOUT: Duration = Duration::from_secs(180);

#[derive(Debug, Clone, Copy, PartialEq, Eq, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum ExportMediaFormat {
    Original,
    Png,
    Jpg,
    Gif,
}

#[derive(Debug, Clone, Copy, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct GifExportOptions {
    pub fps: Option<u32>,
    pub max_width: Option<u32>,
}

#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ExportMediaArtifactCommand {
    pub source_path: String,
    pub target_path: String,
    pub format: Option<ExportMediaFormat>,
    pub gif_options: Option<GifExportOptions>,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ExportMediaArtifactResult {
    pub target_path: String,
    pub format: String,
    pub size_bytes: u64,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
enum SourceKind {
    Image,
    Video,
    Other,
}

struct TempPathGuard {
    path: PathBuf,
    armed: bool,
}

impl TempPathGuard {
    fn new(directory: &Path, extension: &str) -> Self {
        let suffix = extension.trim_start_matches('.');
        let file_name = if suffix.is_empty() {
            format!(".infinite-canvas-export-{}", Uuid::new_v4())
        } else {
            format!(".infinite-canvas-export-{}.{suffix}", Uuid::new_v4())
        };
        Self {
            path: directory.join(file_name),
            armed: true,
        }
    }

    fn path(&self) -> &Path {
        &self.path
    }

    fn commit(mut self, target: &Path) -> BackendResult<u64> {
        let metadata = std::fs::metadata(&self.path).map_err(|error| {
            BackendError::protocol(
                "导出文件写入后无法校验，请重试。",
                json!({ "error": error.to_string() }),
            )
        })?;
        if !metadata.is_file() || metadata.len() == 0 {
            return Err(BackendError::protocol(
                "导出的文件为空，请重试或换一个格式。",
                Value::Null,
            ));
        }
        std::fs::rename(&self.path, target).map_err(|error| {
            BackendError::protocol(
                format!("无法保存到目标位置：{}", error),
                json!({ "target": target, "error": error.to_string() }),
            )
        })?;
        self.armed = false;
        Ok(metadata.len())
    }
}

impl Drop for TempPathGuard {
    fn drop(&mut self) {
        if self.armed {
            let _ = std::fs::remove_file(&self.path);
        }
    }
}

fn invalid(message: impl Into<String>) -> BackendError {
    BackendError::validation(message.into(), Value::Null)
}

fn lowercase_extension(path: &Path) -> String {
    path.extension()
        .and_then(|ext| ext.to_str())
        .map(|ext| ext.to_ascii_lowercase())
        .unwrap_or_default()
}

fn infer_format_from_path(path: &Path) -> ExportMediaFormat {
    match lowercase_extension(path).as_str() {
        "png" => ExportMediaFormat::Png,
        "jpg" | "jpeg" => ExportMediaFormat::Jpg,
        "gif" => ExportMediaFormat::Gif,
        _ => ExportMediaFormat::Original,
    }
}

fn detect_source_mime_and_kind(source: &Path) -> (Option<&'static str>, SourceKind) {
    let detected = infer::get_from_path(source)
        .ok()
        .flatten()
        .map(|kind| kind.mime_type());
    if let Some(mime) = detected {
        if mime.starts_with("image/") {
            return (Some(mime), SourceKind::Image);
        }
        if mime.starts_with("video/") {
            return (Some(mime), SourceKind::Video);
        }
    }
    let ext = lowercase_extension(source);
    let kind = match ext.as_str() {
        "png" | "jpg" | "jpeg" | "gif" | "webp" | "bmp" | "tif" | "tiff" | "avif" | "ico" => {
            SourceKind::Image
        }
        "mp4" | "mov" | "webm" | "mkv" | "avi" | "m4v" | "flv" | "ts" | "mpeg" | "mpg" => {
            SourceKind::Video
        }
        _ => SourceKind::Other,
    };
    (detected, kind)
}

fn source_matches_target_format(mime: Option<&str>, format: ExportMediaFormat) -> bool {
    match (mime, format) {
        (Some("image/png"), ExportMediaFormat::Png) => true,
        (Some("image/jpeg"), ExportMediaFormat::Jpg) => true,
        (Some("image/gif"), ExportMediaFormat::Gif) => true,
        _ => false,
    }
}

fn decode_limits() -> Limits {
    let mut limits = Limits::no_limits();
    limits.max_image_width = Some(24_000);
    limits.max_image_height = Some(24_000);
    limits.max_alloc = Some(1024 * 1024 * 1024);
    limits
}

fn decode_image_with_crate(source: &Path) -> Result<DynamicImage, String> {
    let mut reader = ImageReader::open(source)
        .map_err(|error| error.to_string())?
        .with_guessed_format()
        .map_err(|error| error.to_string())?;
    reader.limits(decode_limits());
    let mut decoder = reader.into_decoder().map_err(|error| error.to_string())?;
    let orientation = decoder
        .orientation()
        .unwrap_or(image::metadata::Orientation::NoTransforms);
    let mut decoded = DynamicImage::from_decoder(decoder).map_err(|error| error.to_string())?;
    decoded.apply_orientation(orientation);
    Ok(decoded)
}

fn flatten_to_rgb_white(image: DynamicImage) -> RgbImage {
    if !image.color().has_alpha() {
        return image.into_rgb8();
    }
    let rgba = image.into_rgba8();
    let (width, height) = rgba.dimensions();
    let mut rgb = RgbImage::new(width, height);
    for (x, y, pixel) in rgba.enumerate_pixels() {
        let alpha = u16::from(pixel[3]);
        let inv = 255 - alpha;
        let r = ((u16::from(pixel[0]) * alpha + 255 * inv + 127) / 255) as u8;
        let g = ((u16::from(pixel[1]) * alpha + 255 * inv + 127) / 255) as u8;
        let b = ((u16::from(pixel[2]) * alpha + 255 * inv + 127) / 255) as u8;
        rgb.put_pixel(x, y, Rgb([r, g, b]));
    }
    rgb
}

fn encode_dynamic_image(
    decoded: DynamicImage,
    target_path: &Path,
    format: ExportMediaFormat,
) -> BackendResult<()> {
    let file = File::create(target_path).map_err(|error| {
        BackendError::protocol(
            format!("无法创建导出文件：{}", error),
            json!({ "error": error.to_string() }),
        )
    })?;
    let mut writer = BufWriter::new(file);
    match format {
        ExportMediaFormat::Png => {
            decoded.write_to(&mut writer, ImageFormat::Png).map_err(|error| {
                BackendError::protocol(
                    "PNG 编码失败，请重试。",
                    json!({ "error": error.to_string() }),
                )
            })?;
        }
        ExportMediaFormat::Jpg => {
            let rgb = flatten_to_rgb_white(decoded);
            let encoder = JpegEncoder::new_with_quality(&mut writer, JPEG_EXPORT_QUALITY);
            rgb.write_with_encoder(encoder).map_err(|error| {
                BackendError::protocol(
                    "JPG 编码失败，请重试。",
                    json!({ "error": error.to_string() }),
                )
            })?;
        }
        ExportMediaFormat::Original | ExportMediaFormat::Gif => {
            return Err(invalid("不支持使用静态图片编码器处理该目标格式。"));
        }
    }
    writer.flush().map_err(|error| {
        BackendError::protocol(
            format!("写入导出文件失败：{}", error),
            json!({ "error": error.to_string() }),
        )
    })?;
    writer
        .into_inner()
        .map_err(|error| {
            BackendError::protocol(
                format!("刷新导出文件缓冲区失败：{}", error.error()),
                Value::Null,
            )
        })?
        .sync_all()
        .map_err(|error| {
            BackendError::protocol(
                format!("落盘导出文件失败：{}", error),
                json!({ "error": error.to_string() }),
            )
        })?;
    Ok(())
}

fn copy_file_atomic(source: &Path, target: &Path, directory: &Path) -> BackendResult<u64> {
    let ext = lowercase_extension(target);
    let guard = TempPathGuard::new(directory, &ext);
    let mut input = File::open(source).map_err(|error| {
        BackendError::protocol(
            format!("无法读取源文件：{}", error),
            json!({ "error": error.to_string() }),
        )
    })?;
    let mut output = File::create(guard.path()).map_err(|error| {
        BackendError::protocol(
            format!("无法创建导出文件：{}", error),
            json!({ "error": error.to_string() }),
        )
    })?;
    io::copy(&mut input, &mut output).map_err(|error| {
        BackendError::protocol(
            format!("复制导出文件失败：{}", error),
            json!({ "error": error.to_string() }),
        )
    })?;
    output.sync_all().map_err(|error| {
        BackendError::protocol(
            format!("落盘导出文件失败：{}", error),
            json!({ "error": error.to_string() }),
        )
    })?;
    drop(output);
    guard.commit(target)
}

fn summarize_ffmpeg_stderr(stderr: &[u8]) -> String {
    let text = String::from_utf8_lossy(stderr);
    let trimmed = text.trim();
    if trimmed.len() <= 800 {
        trimmed.to_string()
    } else {
        let start = trimmed
            .char_indices()
            .rev()
            .nth(800)
            .map_or(0, |(index, _)| index);
        trimmed[start..].to_string()
    }
}

async fn decode_first_frame_with_ffmpeg(ffmpeg: &Path, source: &Path) -> BackendResult<DynamicImage> {
    let source_str = source.to_string_lossy().into_owned();
    let output = tokio::time::timeout(
        IMAGE_FFMPEG_TIMEOUT,
        ffmpeg_command(ffmpeg)
            .args([
                "-hide_banner",
                "-nostdin",
                "-v",
                "error",
                "-i",
                &source_str,
                "-frames:v",
                "1",
                "-f",
                "image2pipe",
                "-vcodec",
                "png",
                "pipe:1",
            ])
            .output(),
    )
    .await
    .map_err(|_| BackendError::protocol("解析源图片超时，请重试。", Value::Null))?
    .map_err(|error| {
        BackendError::protocol(
            format!("启动媒体转码组件失败：{}", error),
            json!({ "error": error.to_string() }),
        )
    })?;
    if !output.status.success() || output.stdout.is_empty() {
        return Err(BackendError::protocol(
            "无法解析该图片格式，请确认源文件未损坏。",
            json!({ "stderr": summarize_ffmpeg_stderr(&output.stderr) }),
        ));
    }
    let bytes = output.stdout;
    tokio::task::spawn_blocking(move || {
        image::load_from_memory_with_format(&bytes, ImageFormat::Png).map_err(|error| {
            BackendError::protocol(
                "解码转换后的图片帧失败。",
                json!({ "error": error.to_string() }),
            )
        })
    })
    .await
    .map_err(|error| BackendError::protocol("图片解码任务异常中止。", json!({ "error": error.to_string() })))?
}

async fn export_image_as_png_or_jpg(
    state: &BackendState,
    source: PathBuf,
    target: PathBuf,
    directory: PathBuf,
    format: ExportMediaFormat,
) -> BackendResult<u64> {
    let direct_source = source.clone();
    let decoded = match tokio::task::spawn_blocking(move || decode_image_with_crate(&direct_source))
        .await
        .map_err(|error| {
            BackendError::protocol("图片解码任务异常中止。", json!({ "error": error.to_string() }))
        })? {
        Ok(image) => image,
        Err(_) => {
            let ffmpeg = state.composer.ensure_ffmpeg().await?;
            decode_first_frame_with_ffmpeg(&ffmpeg, &source).await?
        }
    };

    tokio::task::spawn_blocking(move || {
        let ext = match format {
            ExportMediaFormat::Png => "png",
            ExportMediaFormat::Jpg => "jpg",
            _ => "",
        };
        let guard = TempPathGuard::new(&directory, ext);
        encode_dynamic_image(decoded, guard.path(), format)?;
        guard.commit(&target)
    })
    .await
    .map_err(|error| BackendError::protocol("图片保存任务异常中止。", json!({ "error": error.to_string() })))?
}

async fn export_image_as_gif(
    state: &BackendState,
    source: &Path,
    target: &Path,
    directory: &Path,
    options: Option<GifExportOptions>,
) -> BackendResult<u64> {
    let ffmpeg = state.composer.ensure_ffmpeg().await?;
    let guard = TempPathGuard::new(directory, "gif");
    let source_str = source.to_string_lossy().into_owned();
    let temp_str = guard.path().to_string_lossy().into_owned();
    let scale = options
        .and_then(|item| item.max_width)
        .map(|width| format!("scale='min(iw,{width})':-1:flags=lanczos,"))
        .unwrap_or_default();
    let filter = format!(
        "[0:v]{scale}split[s0][s1];[s0]palettegen=reserve_transparent=on:transparency_color=ffffff[p];[s1][p]paletteuse=alpha_threshold=128"
    );
    let output = tokio::time::timeout(
        IMAGE_FFMPEG_TIMEOUT,
        ffmpeg_command(&ffmpeg)
            .args([
                "-hide_banner",
                "-nostdin",
                "-v",
                "error",
                "-y",
                "-i",
                &source_str,
                "-filter_complex",
                &filter,
                "-f",
                "gif",
                &temp_str,
            ])
            .output(),
    )
    .await
    .map_err(|_| BackendError::protocol("图片导出为 GIF 超时，请重试。", Value::Null))?
    .map_err(|error| {
        BackendError::protocol(
            format!("启动 FFmpeg 失败：{}", error),
            json!({ "error": error.to_string() }),
        )
    })?;
    if !output.status.success() {
        return Err(BackendError::protocol(
            "图片转换为 GIF 失败，请确认源文件可正常读取。",
            json!({ "stderr": summarize_ffmpeg_stderr(&output.stderr) }),
        ));
    }
    guard.commit(target)
}

async fn export_video_as_gif(
    state: &BackendState,
    source: &Path,
    target: &Path,
    directory: &Path,
    options: Option<GifExportOptions>,
) -> BackendResult<u64> {
    let fps = options
        .and_then(|item| item.fps)
        .unwrap_or(DEFAULT_VIDEO_GIF_FPS);
    let max_width = match options {
        Some(item) => item.max_width.unwrap_or(MAX_GIF_WIDTH),
        None => DEFAULT_VIDEO_GIF_MAX_WIDTH,
    };
    let ffmpeg = state.composer.ensure_ffmpeg().await?;
    let guard = TempPathGuard::new(directory, "gif");
    let source_str = source.to_string_lossy().into_owned();
    let temp_str = guard.path().to_string_lossy().into_owned();
    let filter = format!(
        "[0:v]fps={fps},scale='min(iw,{max_width})':-2:flags=lanczos,split[s0][s1];[s0]palettegen=stats_mode=diff[p];[s1][p]paletteuse=dither=bayer:bayer_scale=5:diff_mode=rectangle"
    );
    let output = tokio::time::timeout(
        VIDEO_GIF_TIMEOUT,
        ffmpeg_command(&ffmpeg)
            .args([
                "-hide_banner",
                "-nostdin",
                "-v",
                "error",
                "-y",
                "-i",
                &source_str,
                "-an",
                "-sn",
                "-dn",
                "-filter_complex",
                &filter,
                "-loop",
                "0",
                "-f",
                "gif",
                &temp_str,
            ])
            .output(),
    )
    .await
    .map_err(|_| {
        BackendError::protocol(
            "视频导出为 GIF 超时，可尝试调低宽度或帧率后重试。",
            Value::Null,
        )
    })?
    .map_err(|error| {
        BackendError::protocol(
            format!("启动 FFmpeg 失败：{}", error),
            json!({ "error": error.to_string() }),
        )
    })?;
    if !output.status.success() {
        return Err(BackendError::protocol(
            "视频转换为 GIF 失败，请确认源视频文件完整。",
            json!({ "stderr": summarize_ffmpeg_stderr(&output.stderr) }),
        ));
    }
    guard.commit(target)
}

fn validate_gif_options(options: Option<GifExportOptions>) -> BackendResult<()> {
    let Some(options) = options else {
        return Ok(());
    };
    if let Some(fps) = options.fps
        && !(1..=MAX_GIF_FPS).contains(&fps)
    {
        return Err(invalid(format!("GIF 帧率需在 1–{MAX_GIF_FPS} fps 之间。")));
    }
    if let Some(width) = options.max_width
        && !(MIN_GIF_WIDTH..=MAX_GIF_WIDTH).contains(&width)
    {
        return Err(invalid(format!(
            "GIF 最大宽度需在 {MIN_GIF_WIDTH}–{MAX_GIF_WIDTH} 像素之间。"
        )));
    }
    Ok(())
}

async fn export_media_artifact_inner(
    state: &BackendState,
    command: ExportMediaArtifactCommand,
) -> BackendResult<ExportMediaArtifactResult> {
    validate_gif_options(command.gif_options)?;
    let source = PathBuf::from(command.source_path.trim());
    let target = PathBuf::from(command.target_path.trim());
    if !source.is_absolute() || !source.is_file() {
        return Err(invalid("源文件不存在或无法读取，请确认产物已保存到本机。"));
    }
    let directory = target
        .parent()
        .filter(|dir| target.is_absolute() && dir.is_dir())
        .map(Path::to_path_buf)
        .ok_or_else(|| invalid("请选择有效的保存位置。"))?;

    let source_canonical = source.canonicalize().map_err(|error| {
        BackendError::protocol(
            "无法访问源文件，请重试。",
            json!({ "error": error.to_string() }),
        )
    })?;
    if let Ok(target_canonical) = target.canonicalize()
        && source_canonical == target_canonical
    {
        return Err(invalid("导出路径不能与源文件相同，请选择其他文件名或位置。"));
    }

    let (source_mime, source_kind) = detect_source_mime_and_kind(&source_canonical);
    let requested = command
        .format
        .unwrap_or_else(|| infer_format_from_path(&target));

    let (resolved_format_label, size_bytes) = match (source_kind, requested) {
        (_, ExportMediaFormat::Original) => {
            let src = source_canonical.clone();
            let dst = target.clone();
            let dir = directory.clone();
            let bytes = tokio::task::spawn_blocking(move || copy_file_atomic(&src, &dst, &dir))
                .await
                .map_err(|error| {
                    BackendError::protocol("文件导出任务异常中止。", json!({ "error": error.to_string() }))
                })??;
            let ext = lowercase_extension(&target);
            (if ext.is_empty() { "original".to_string() } else { ext }, bytes)
        }
        (SourceKind::Image, target_fmt @ (ExportMediaFormat::Png | ExportMediaFormat::Jpg)) => {
            let label = if target_fmt == ExportMediaFormat::Png { "png" } else { "jpg" };
            let bytes = if source_matches_target_format(source_mime, target_fmt) {
                let src = source_canonical.clone();
                let dst = target.clone();
                let dir = directory.clone();
                tokio::task::spawn_blocking(move || copy_file_atomic(&src, &dst, &dir))
                    .await
                    .map_err(|error| {
                        BackendError::protocol("图片保存任务异常中止。", json!({ "error": error.to_string() }))
                    })??
            } else {
                export_image_as_png_or_jpg(state, source_canonical, target.clone(), directory, target_fmt)
                    .await?
            };
            (label.to_string(), bytes)
        }
        (SourceKind::Image, ExportMediaFormat::Gif) => {
            let bytes = if source_matches_target_format(source_mime, ExportMediaFormat::Gif)
                && command.gif_options.and_then(|item| item.max_width).is_none()
            {
                let src = source_canonical.clone();
                let dst = target.clone();
                let dir = directory.clone();
                tokio::task::spawn_blocking(move || copy_file_atomic(&src, &dst, &dir))
                    .await
                    .map_err(|error| {
                        BackendError::protocol("GIF 保存任务异常中止。", json!({ "error": error.to_string() }))
                    })??
            } else {
                export_image_as_gif(state, &source_canonical, &target, &directory, command.gif_options)
                    .await?
            };
            ("gif".to_string(), bytes)
        }
        (SourceKind::Video, ExportMediaFormat::Gif) => {
            let bytes = export_video_as_gif(
                state,
                &source_canonical,
                &target,
                &directory,
                command.gif_options,
            )
            .await?;
            ("gif".to_string(), bytes)
        }
        (SourceKind::Video, ExportMediaFormat::Png | ExportMediaFormat::Jpg) => {
            return Err(invalid("视频仅支持保存原视频或导出为 GIF，如需单帧图片请使用截帧功能。"));
        }
        (SourceKind::Other, _) => {
            return Err(invalid("当前文件类型不支持转换为该格式，请使用原格式保存。"));
        }
    };

    Ok(ExportMediaArtifactResult {
        target_path: target.to_string_lossy().into_owned(),
        format: resolved_format_label,
        size_bytes,
    })
}

#[tauri::command]
pub async fn export_media_artifact(
    app: AppHandle,
    state: State<'_, BackendState>,
    command: ExportMediaArtifactCommand,
) -> CommandResult<ExportMediaArtifactResult> {
    let result = export_media_artifact_inner(&state, command).await.command()?;
    let file_name = Path::new(&result.target_path)
        .file_name()
        .and_then(|name| name.to_str())
        .unwrap_or("文件");
    super::general_settings::notify_if_enabled(
        &app,
        super::general_settings::NotificationTaskKind::Export,
        "导出完成",
        format!("已导出 {file_name}"),
    );
    Ok(result)
}
