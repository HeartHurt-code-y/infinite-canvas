//! 本地媒体源工具：路径校验、内容签名与流时长探测。
//!
//! 语音合成、AI 媒体分离与视频预备共用同一套本地文件身份判定：输入必须是
//! 存在的本地文件；内容签名用于确认素材在任务期间未被替换；流时长用于校验
//! 音轨/视频轨的实际长度。

use std::{
    io::Read,
    path::{Path, PathBuf},
    process::Stdio,
    time::Duration,
};

use serde_json::{Value, json};
use sha2::{Digest, Sha256};

use super::error::{BackendError, BackendResult};

fn invalid(message: &str) -> BackendError {
    BackendError::validation(message, Value::Null)
}

/// 校验来源是存在的本地文件，返回其路径。
pub(crate) fn local_file(source: &str) -> BackendResult<PathBuf> {
    let path = Path::new(source);
    if !path.is_absolute() || !path.is_file() {
        return Err(invalid("媒体必须是存在的本地文件，请重新选择。"));
    }
    Ok(path.to_path_buf())
}

/// 本地文件内容签名（SHA-256）；文件被替换后签名随之改变。
pub(crate) async fn source_signature(source: &str) -> BackendResult<String> {
    let path = local_file(source)?;
    tokio::task::spawn_blocking(move || -> BackendResult<String> {
        let mut file = std::fs::File::open(path)?;
        let mut digest = Sha256::new();
        let mut buffer = [0_u8; 64 * 1024];
        loop {
            let count = file.read(&mut buffer)?;
            if count == 0 {
                break;
            }
            digest.update(&buffer[..count]);
        }
        Ok(hex::encode(digest.finalize()))
    })
    .await
    .map_err(|error| {
        BackendError::protocol("媒体签名读取失败", json!({"detail": error.to_string()}))
    })?
}

fn hidden_command(binary: &Path) -> tokio::process::Command {
    let mut command = tokio::process::Command::new(binary);
    command.stdin(Stdio::null()).kill_on_drop(true);
    #[cfg(windows)]
    command.creation_flags(0x0800_0000);
    command
}

async fn run_output(binary: &Path, args: &[String]) -> BackendResult<std::process::Output> {
    run_output_with_timeout(binary, args, Duration::from_secs(180)).await
}

/// 同 [`run_output`]，但允许调用方指定单次执行的最长等待。
///
/// 探测公网素材时长时必须用短超时：地址不可达时不能让一次生成任务在
/// 这里空等三分钟。
async fn run_output_with_timeout(
    binary: &Path,
    args: &[String],
    timeout: Duration,
) -> BackendResult<std::process::Output> {
    let mut command = hidden_command(binary);
    command.args(args);
    let result = tokio::time::timeout(timeout, command.output())
        .await
        .map_err(|_| invalid("媒体处理超时，请检查本地文件。"))??;
    if !result.status.success() {
        return Err(BackendError::protocol(
            "媒体处理失败",
            json!({"detail": String::from_utf8_lossy(&result.stderr).chars().rev().take(2000).collect::<String>().chars().rev().collect::<String>()}),
        ));
    }
    Ok(result)
}

/// 探测指定流（音频或视频）的时长；ffprobe 不可用时回退到实际解码时长。
pub(crate) async fn stream_duration(
    ffmpeg: &Path,
    source: &str,
    audio: bool,
) -> BackendResult<f64> {
    stream_duration_with_timeout(ffmpeg, source, audio, Duration::from_secs(180)).await
}

fn parse_positive_seconds(value: &Value) -> Option<f64> {
    value
        .as_f64()
        .or_else(|| value.as_str().and_then(|text| text.trim().parse::<f64>().ok()))
        .filter(|seconds| seconds.is_finite() && *seconds > 0.0)
}

fn parse_time_base(value: &Value) -> Option<f64> {
    let text = value.as_str()?.trim();
    if let Some((num, den)) = text.split_once('/') {
        let num = num.parse::<f64>().ok()?;
        let den = den.parse::<f64>().ok()?;
        if num.is_finite() && den.is_finite() && num > 0.0 && den > 0.0 {
            return Some(num / den);
        }
    }
    None
}

fn parse_stream_duration(stream: &Value) -> Option<f64> {
    if let Some(duration) = parse_positive_seconds(&stream["duration"]) {
        return Some(duration);
    }
    let duration_ts = parse_positive_seconds(&stream["duration_ts"])?;
    let time_base = parse_time_base(&stream["time_base"])?;
    let duration = duration_ts * time_base;
    (duration.is_finite() && duration > 0.0).then_some(duration)
}

async fn probe_stream_and_format_duration(
    ffmpeg: &Path,
    source: &str,
    audio: bool,
    timeout: Duration,
    take_max_with_container: bool,
) -> BackendResult<f64> {
    // 公网地址交给 ffprobe 自己取；本地路径必须是真的存在的文件。
    let remote = source.starts_with("http://") || source.starts_with("https://");
    if !remote {
        local_file(source)?;
    }
    let ffprobe = ffmpeg.with_file_name(if cfg!(windows) {
        "ffprobe.exe"
    } else {
        "ffprobe"
    });
    if ffprobe.is_file() {
        let result = run_output_with_timeout(
            &ffprobe,
            &[
                "-v".into(),
                "error".into(),
                "-select_streams".into(),
                if audio { "a:0".into() } else { "v:0".into() },
                "-show_entries".into(),
                "stream=duration,duration_ts,time_base:format=duration".into(),
                "-of".into(),
                "json".into(),
                source.into(),
            ],
            timeout,
        )
        .await?;
        let parsed: Value = serde_json::from_slice(&result.stdout)?;
        let stream = parsed["streams"]
            .as_array()
            .and_then(|streams| streams.first())
            .ok_or_else(|| {
                invalid(if audio {
                    "文件没有可读取的音轨。"
                } else {
                    "文件没有可读取的视频轨。"
                })
            })?;
        let stream_duration = parse_stream_duration(stream);
        let format_duration = parse_positive_seconds(&parsed["format"]["duration"]);
        let resolved = if take_max_with_container {
            match (stream_duration, format_duration) {
                (Some(stream), Some(format)) => Some(stream.max(format)),
                (stream, format) => stream.or(format),
            }
        } else {
            stream_duration.or(format_duration)
        };
        if let Some(duration) = resolved {
            return Ok(duration);
        }
    }
    if remote {
        // 回退路径是「解码整段流」，对公网地址等于把素材完整下载一遍，
        // 代价与风险都不可接受；量不到就交给调用方按「未知时长」处理。
        return Err(invalid("无法读取公网素材的时长。"));
    }
    decoded_stream_duration(ffmpeg, source, audio).await
}

/// 探测指定流（音频或视频）的时长，`timeout` 限制单次探测的最长等待。
///
/// `source` 可以是本地路径，也可以是 ffprobe 能直接读取的 http(s) 地址。
pub(crate) async fn stream_duration_with_timeout(
    ffmpeg: &Path,
    source: &str,
    audio: bool,
    timeout: Duration,
) -> BackendResult<f64> {
    probe_stream_and_format_duration(ffmpeg, source, audio, timeout, false).await
}

/// 探测参考素材时长（取流时长与容器 `format.duration` 的较大值），与上游
/// 视频生成服务按容器/最长轨道统计参考素材总时长的口径一致。
pub(crate) async fn reference_media_duration_with_timeout(
    ffmpeg: &Path,
    source: &str,
    audio: bool,
    timeout: Duration,
) -> BackendResult<f64> {
    probe_stream_and_format_duration(ffmpeg, source, audio, timeout, true).await
}

async fn decoded_stream_duration(ffmpeg: &Path, source: &str, audio: bool) -> BackendResult<f64> {
    let result = run_output(
        ffmpeg,
        &[
            "-hide_banner".into(),
            "-nostdin".into(),
            "-v".into(),
            "error".into(),
            "-i".into(),
            source.into(),
            "-map".into(),
            if audio {
                "0:a:0".into()
            } else {
                "0:v:0".into()
            },
            if audio { "-af".into() } else { "-vf".into() },
            if audio {
                "asetpts=PTS-STARTPTS".into()
            } else {
                "setpts=PTS-STARTPTS".into()
            },
            "-progress".into(),
            "pipe:1".into(),
            "-f".into(),
            "null".into(),
            "-".into(),
        ],
    )
    .await?;
    String::from_utf8_lossy(&result.stdout)
        .lines()
        .filter_map(|line| line.strip_prefix("out_time_us=")?.parse::<f64>().ok())
        .rfind(|value| value.is_finite() && *value > 0.0)
        .map(|value| value / 1_000_000.0)
        .ok_or_else(|| invalid("无法确定实际媒体时长。"))
}
