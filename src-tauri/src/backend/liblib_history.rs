use std::{path::Path, sync::OnceLock, time::Duration};

use serde::{Deserialize, Serialize};
use serde_json::{Value, json};
use url::Url;

use super::{
    BackendState,
    error::{BackendError, BackendResult},
    types::{ImportLocalBase64AssetCommand, LocalBase64AssetRecord, MediaType},
};

const GATEWAY: &str = "https://bridge.liblib.art";
const TOKEN_REF: &str = "liblib-history-session";
const TOOLBOX_ORIGIN: &str = "https://api.liblib.tv/api/canvas/workflow";
const MAX_MEDIA_BYTES: u64 = 512 * 1024 * 1024;

#[derive(Clone, Copy, Deserialize)]
#[serde(rename_all = "kebab-case")]
enum Source {
    LibGenerator,
    Webui,
    Comfyui,
    AiApp,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct HistoryQuery {
    source: Source,
    media_type: MediaType,
    page: u32,
    page_size: u32,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
struct HistoryItem {
    id: String,
    name: String,
    media_type: MediaType,
    url: String,
    thumbnail_url: Option<String>,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct HistoryPage {
    items: Vec<HistoryItem>,
    total: u64,
    requires_login: bool,
}

impl HistoryPage {
    fn login() -> Self {
        Self { items: Vec::new(), total: 0, requires_login: true }
    }
}

pub fn set_token(state: &BackendState, token: Option<String>) -> BackendResult<()> {
    let Some(token) = token else { return state.credentials.delete(TOKEN_REF); };
    let token = token.trim();
    if token.is_empty() || token.len() > 8192 || !token.bytes().all(|byte| byte.is_ascii_graphic()) {
        return Err(BackendError::validation("请填写有效的 LiblibAI 会话令牌", Value::Null));
    }
    state.credentials.set(TOKEN_REF, token)
}

pub async fn toolbox_request(
    state: &BackendState,
    operation: &str,
    team_id: Option<u64>,
    workflow_uuid: Option<&str>,
) -> BackendResult<Value> {
    let token = state.credentials.get(TOKEN_REF).map_err(|error| match error {
        BackendError::NotFound(_) => BackendError::validation("请先连接 LibTV 会话。", Value::Null),
        other => other,
    })?;
    let http = client()?;
    let request = match operation {
        "list" => {
            let mut body = json!({ "page": 1, "pageSize": 100, "withPublic": team_id.is_none() });
            if let Some(team_id) = team_id { body["teamId"] = json!(team_id); }
            http.post(format!("{TOOLBOX_ORIGIN}/list")).json(&body)
        }
        "detail" => {
            let uuid = workflow_uuid.filter(|id| !id.is_empty() && id.len() <= 64 && id.bytes().all(|byte| byte.is_ascii_hexdigit() || byte == b'-'))
                .ok_or_else(|| BackendError::validation("工具箱模板标识无效。", Value::Null))?;
            http.get(format!("{TOOLBOX_ORIGIN}/detail")).query(&[("workflowUuid", uuid)])
        }
        _ => return Err(BackendError::validation("不支持的工具箱操作。", Value::Null)),
    };
    let response = request.header("token", token)
        .header("x-client-type", "web")
        .header("x-language", "zh")
        .header(reqwest::header::ORIGIN, "https://www.liblib.tv")
        .header(reqwest::header::REFERER, "https://www.liblib.tv/")
        .send().await?.error_for_status()?;
    let body = response.json::<Value>().await?;
    if !matches!(body.get("code").and_then(Value::as_i64), Some(0 | 200)) {
        let message = body.get("msg").and_then(Value::as_str).unwrap_or("LibTV 未返回工具箱数据");
        return Err(BackendError::protocol(message, Value::Null));
    }
    body.get("data").cloned().ok_or_else(|| BackendError::protocol("LibTV 工具箱响应缺少数据。", Value::Null))
}

fn client() -> BackendResult<&'static reqwest::Client> {
    static CLIENT: OnceLock<reqwest::Client> = OnceLock::new();
    if let Some(client) = CLIENT.get() {
        return Ok(client);
    }
    let client = reqwest::Client::builder()
        .timeout(Duration::from_secs(30))
        .redirect(reqwest::redirect::Policy::none())
        .build()?;
    Ok(CLIENT.get_or_init(|| client))
}

fn media_url(value: &str) -> Option<Url> {
    let url = Url::parse(value).ok()?;
    let host = url.host_str()?;
    if url.scheme() != "https" || url.port().is_some() || !url.username().is_empty()
        || url.password().is_some()
        || !["liblib.art", "liblib.cloud", "liblibai.cloud", "liblib.tv", "shakker.ai"]
            .iter().any(|suffix| host == *suffix || host.ends_with(&format!(".{suffix}")))
    {
        return None;
    }
    Some(url)
}

fn field<'a>(row: &'a Value, fields: &[&str]) -> Option<&'a str> {
    fields.iter().find_map(|field| row.get(field).and_then(Value::as_str).filter(|value| !value.trim().is_empty()))
}

fn url_field(row: &Value, fields: &[&str]) -> Option<Url> {
    fields.iter().find_map(|name| row.get(name).and_then(Value::as_str).and_then(media_url))
}

fn history_item(row: &Value, kind: MediaType) -> Option<HistoryItem> {
    let audio = url_field(row, &["audioUrl", "audioPath", "originalAudioUrl"]);
    let video = url_field(row, &["videoUrl", "originalVideoUrl", "videoPathUrl", "videoPath", "videoId"]);
    let thumbnail = url_field(row, &["coverPathUrl", "coverUrl", "thumbnailUrl", "imageUrl", "imageId"]);
    let (media_type, url) = if kind == MediaType::Image {
        (kind, url_field(row, &["originalImageUrl", "originImageUrl", "imageUrl", "imageId", "url"])?)
    } else if let Some(url) = video {
        (MediaType::Video, url)
    } else if let Some(url) = audio {
        (MediaType::Audio, url)
    } else {
        let url = url_field(row, &["previewPath", "url"])?;
        let extension = Path::new(url.path()).extension()?.to_str()?.to_ascii_lowercase();
        let media_type = match extension.as_str() {
            "wav" | "mp3" | "flac" | "m4a" | "ogg" | "opus" | "aac" => MediaType::Audio,
            "mp4" | "mov" | "webm" | "mkv" | "m4v" | "avi" => MediaType::Video,
            _ => return None,
        };
        (media_type, url)
    };
    let id = ["id", "artifactId", "taskId"].iter().find_map(|field| {
        let value = row.get(field)?;
        value.as_str().map(str::to_owned).or_else(|| value.as_i64().map(|id| id.to_string()))
    }).unwrap_or_else(|| url.path().to_owned());
    let fallback_name = match media_type {
        MediaType::Image => "图片",
        MediaType::Video => "视频",
        MediaType::Audio => "音频",
        MediaType::Text => return None,
    };
    Some(HistoryItem {
        id,
        name: field(row, &["name", "fileName", "title"]).unwrap_or(fallback_name).chars().take(120).collect(),
        media_type,
        url: url.into(),
        thumbnail_url: thumbnail.map(Into::into),
    })
}

pub async fn list(state: &BackendState, query: HistoryQuery) -> BackendResult<HistoryPage> {
    let token = match state.credentials.get(TOKEN_REF) {
        Ok(token) => token,
        Err(BackendError::NotFound(_)) => return Ok(HistoryPage::login()),
        Err(error) => return Err(error),
    };
    let path = match (query.source, query.media_type) {
        (Source::LibGenerator, MediaType::Image) => "editor/img",
        (Source::LibGenerator, MediaType::Video) => "editor/video",
        (Source::Webui, MediaType::Image) => "image",
        (Source::Webui, MediaType::Video) => "video",
        (Source::Comfyui, MediaType::Image) => "comfy/img",
        (Source::Comfyui, MediaType::Video) => "comfy/video",
        (Source::AiApp, MediaType::Image) => "sd3/image",
        (Source::AiApp, MediaType::Video) => "sd3/video",
        _ => return Err(BackendError::validation("历史来源不支持此媒体类型", Value::Null)),
    };
    let date_start = if matches!(query.source, Source::LibGenerator) { "2025-07-01" } else { "2024-01-01" };
    let date_end = chrono::Datelike::year(&chrono::Utc::now()) + 1;
    let response = client()?.post(format!("{GATEWAY}/gateway/sd-api/generate/{path}/history"))
        .header("token", token)
        .header("x-client-type", "web")
        .header("x-language", "zh")
        .header(reqwest::header::ORIGIN, "https://www.liblib.tv")
        .header(reqwest::header::REFERER, "https://www.liblib.tv/")
        .query(&[("timestamp", chrono::Utc::now().timestamp_millis())])
        .json(&json!({
            "pageNo": query.page.max(1), "pageSize": query.page_size.clamp(1, 60),
            "fromTime": format!("{date_start} 00:00:00"), "toTime": format!("{date_end}-01-01 00:00:00")
        })).send().await?;
    if matches!(response.status().as_u16(), 401 | 403) {
        return Ok(HistoryPage::login());
    }
    let status = response.status();
    let body: Value = response.json().await?;
    let code = body.get("code").and_then(Value::as_i64);
    if matches!(code, Some(401 | 403 | 1100000101 | 1100000102)) {
        return Ok(HistoryPage::login());
    }
    if !status.is_success() || code.is_some_and(|code| code != 0) {
        return Err(BackendError::protocol(
            "LiblibAI 历史查询失败，请检查会话是否有效",
            json!({ "status": status.as_u16(), "code": code }),
        ));
    }
    let data = body.get("data").unwrap_or(&body);
    let rows = data.get("list").and_then(Value::as_array)
        .ok_or_else(|| BackendError::protocol("LiblibAI 历史响应缺少列表", Value::Null))?;
    let items = rows.iter().filter_map(|row| history_item(row, query.media_type)).collect();
    let total = data.get("total").and_then(Value::as_u64).unwrap_or(rows.len() as u64);
    Ok(HistoryPage { items, total, requires_login: false })
}

pub async fn import(
    state: &BackendState,
    url: String,
    media_type: MediaType,
    name: String,
    group_id: Option<String>,
) -> BackendResult<LocalBase64AssetRecord> {
    use tokio::io::AsyncWriteExt;

    let url = media_url(&url).ok_or_else(|| BackendError::validation("素材链接不是有效的 LiblibAI 媒体地址", Value::Null))?;
    let mut response = client()?.get(url.clone()).timeout(Duration::from_secs(180)).send().await?.error_for_status()?;
    let mime = response.headers().get(reqwest::header::CONTENT_TYPE).and_then(|value| value.to_str().ok()).unwrap_or("");
    let extension = match (media_type, mime.split(';').next().unwrap_or("").trim()) {
        (MediaType::Image, "image/png") => "png",
        (MediaType::Image, "image/jpeg") => "jpg",
        (MediaType::Image, "image/webp") => "webp",
        (MediaType::Image, "image/gif") => "gif",
        (MediaType::Video, "video/mp4") => "mp4",
        (MediaType::Video, "video/quicktime") => "mov",
        (MediaType::Video, "video/webm") => "webm",
        (MediaType::Audio, "audio/mpeg") => "mp3",
        (MediaType::Audio, "audio/wav" | "audio/x-wav") => "wav",
        (MediaType::Audio, "audio/mp4") => "m4a",
        (MediaType::Audio, "audio/ogg") => "ogg",
        (_, "application/octet-stream" | "text/plain" | "") => match Path::new(url.path()).extension().and_then(|value| value.to_str()) {
            Some("jpg" | "jpeg" | "png" | "webp" | "gif" | "mp4" | "mov" | "webm" | "mp3" | "wav" | "m4a" | "ogg") => {
                Path::new(url.path()).extension().and_then(|value| value.to_str()).unwrap_or_default()
            }
            _ => return Err(BackendError::validation("无法识别历史素材的文件格式", Value::Null)),
        },
        _ => return Err(BackendError::validation("历史素材返回的文件类型不匹配", Value::Null)),
    };
    let temp = tempfile::tempdir()?;
    let path = temp.path().join(format!("material.{extension}"));
    let mut file = tokio::fs::File::create(&path).await?;
    let mut size = 0;
    while let Some(bytes) = response.chunk().await? {
        size += bytes.len() as u64;
        if size > MAX_MEDIA_BYTES {
            return Err(BackendError::validation("历史素材超过 512 MB", Value::Null));
        }
        file.write_all(&bytes).await?;
    }
    file.flush().await?;
    drop(file);
    let library = state.local_base64_assets.clone();
    tauri::async_runtime::spawn_blocking(move || {
        let _keep_temp = temp;
        library.import(ImportLocalBase64AssetCommand {
            local_path: path.to_string_lossy().into_owned(),
            name: Some(name),
            group_id,
        })
    }).await.map_err(|_| BackendError::protocol("历史素材导入失败", Value::Null))?
}
