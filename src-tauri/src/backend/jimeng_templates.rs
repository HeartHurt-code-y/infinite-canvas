use std::time::Duration;

use reqwest::{Client, Response, Url, redirect};
use serde::Serialize;
use serde_json::Value;
use tauri::{AppHandle, Manager};
use uuid::Uuid;

use super::error::{BackendError, BackendResult, CommandResult, IntoCommandResult as _};

const TOOLS: &str = "https://jimeng.jianying.com/ai-tool/tools";
const TEMPLATE_LIST: &str = "https://jimeng.jianying.com/mweb/v1/creation_template/item_list?aid=513695&web_version=7.5.0";
const VIDEO_LIMIT: usize = 96 * 1024 * 1024;
const IMAGE_LIMIT: usize = 16 * 1024 * 1024;

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Template {
    pub id: String,
    pub name: String,
    pub cover: Option<String>,
    pub preview: Option<String>,
    pub reference: Option<String>,
    pub instruction: Option<String>,
    pub ratio: Option<String>,
    pub resolution: Option<String>,
    pub duration: Option<u32>,
    pub variant_label: Option<String>,
    pub variants: Vec<String>,
}

fn unavailable(message: &str) -> BackendError {
    BackendError::protocol(message, Value::Null)
}

fn asset_url(url: &Url, video: bool) -> bool {
    url.scheme() == "https"
        && url.username().is_empty()
        && url.password().is_none()
        && url.port().is_none()
        && url.host_str().is_some_and(|host| {
            if video { host.ends_with("-artist.vlabvod.com") }
            else { host.ends_with("-dreamina-sign.byteimg.com") || host.ends_with("-heycan-hgt-sign.byteimg.com") }
        })
}

fn checked_asset(value: &Value, video: bool) -> Option<String> {
    let url = Url::parse(value.as_str()?).ok()?;
    asset_url(&url, video).then(|| url.into())
}

fn client(asset: Option<bool>) -> BackendResult<Client> {
    Ok(Client::builder()
        .connect_timeout(Duration::from_secs(5))
        .timeout(Duration::from_secs(if asset.is_some() { 60 } else { 15 }))
        .user_agent("Mozilla/5.0")
        .redirect(redirect::Policy::custom(move |attempt| {
            if attempt.previous().len() < 4 && asset.is_some_and(|video| asset_url(attempt.url(), video)) {
                attempt.follow()
            } else {
                attempt.stop()
            }
        }))
        .build()?)
}

async fn bounded_body(mut response: Response, limit: usize) -> BackendResult<Vec<u8>> {
    if !response.status().is_success() {
        return Err(unavailable("即梦模板服务暂时不可用。"));
    }
    if response.content_length().is_some_and(|length| length > limit as u64) {
        return Err(unavailable("即梦模板资源过大。"));
    }
    let mut body = Vec::new();
    while let Some(bytes) = response.chunk().await? {
        if body.len() + bytes.len() > limit {
            return Err(unavailable("即梦模板资源过大。"));
        }
        body.extend_from_slice(&bytes);
    }
    Ok(body)
}

fn text(value: &Value) -> Option<String> {
    let value = value.as_str()?.trim();
    (!value.is_empty()).then(|| value.to_owned())
}

fn catalog_request(tool: &str, mode: &str) -> BackendResult<Value> {
    use serde_json::json;
    if tool == "video_recreate" {
        let category = match mode {
            "subject" => "24012933132300",
            "motion" => "24040404485900",
            "creative" => "24012933133068",
            _ => return Err(BackendError::validation("请选择视频复刻模式。", Value::Null)),
        };
        return Ok(json!({ "scene": "video_recreation_3in1", "category_id": category, "limit": 50 }));
    }
    let (business, media) = match (tool, mode) {
        ("product_photography", "image") => (1, 1),
        ("product_photography", "video") => (1, 2),
        ("product_poster", "image") => (4, 1),
        ("product_poster", "video") => (4, 2),
        ("ad_poster_remake", "image") => (8, 1),
        ("image_remake", "image") => (9, 1),
        ("outfit_swap", "image") => (10, 1),
        _ => return Err(BackendError::validation("该工具没有在线模板。", Value::Null)),
    };
    Ok(json!({ "business_type": business, "media_type": media, "limit": 20 }))
}

fn template(tool: &str, id: String, entry: &Value) -> Option<Template> {
    let item = &entry["creation_template"];
    let name = text(&item["name"])?;
    let video = item["preview_assets"].as_array().into_iter().flatten()
        .find(|asset| asset["media_type"].as_u64() == Some(2));
    let preview = video.and_then(|asset| checked_asset(&asset["video_url"], true));
    let cover = checked_asset(&item["cover"]["image_url"], false)
        .or_else(|| video.and_then(|asset| checked_asset(&asset["cover_url"], false)));
    let reference = match tool {
        "video_recreate" => Some(preview.clone()?),
        "image_remake" | "outfit_swap" | "ad_poster_remake" => Some(cover.clone()?),
        _ => None,
    };
    let rules: Vec<Value> = item["parameter_rules_json"].as_str()
        .and_then(|raw| serde_json::from_str(raw).ok()).unwrap_or_default();
    let default = |key: &str| rules.iter().find(|rule| rule["key"] == key)
        .and_then(|rule| text(&rule["default_value"]));
    let mut variants: Vec<_> = item["prompt_options"].as_array().into_iter().flatten().collect();
    if let Some(index) = variants.iter().position(|option| option["id"] == item["default_prompt_option_id"]) {
        let preferred = variants.remove(index);
        variants.insert(0, preferred);
    }
    Some(Template {
        id, name, cover, preview, reference,
        variants: variants.into_iter().filter_map(|option| text(&option["name"])).collect(),
        instruction: text(&item["description"]),
        ratio: default("ratio"), resolution: default("resolution"),
        duration: default("duration").and_then(|value| value.parse::<u32>().ok()).filter(|value| *value > 0),
        variant_label: text(&item["prompt_options_label"]),
    })
}

async fn catalog(tool: &str, mode: &str) -> BackendResult<Vec<Template>> {
    let mut request = catalog_request(tool, mode)?;
    let client = client(None)?;
    let mut offset = 0;
    let mut templates = Vec::new();
    let mut ids = std::collections::HashSet::new();
    for _ in 0..20 {
        request["offset"] = offset.into();
        let response = client.post(TEMPLATE_LIST).header("Origin", "https://jimeng.jianying.com").header("Referer", TOOLS)
            .json(&request).send().await?;
        let body = bounded_body(response, 1_500_000).await?;
        let catalog: Value = serde_json::from_slice(&body)?;
        let data = &catalog["data"];
        let items = data["items"].as_array().ok_or_else(|| unavailable("即梦未返回模板列表。"))?;
        templates.extend(items.iter().filter_map(|entry| {
            let id = text(&entry["template_id"])?;
            if !ids.insert(id.clone()) { return None; }
            template(tool, id, entry)
        }));
        if data["has_more"].as_bool() != Some(true) {
            return if templates.is_empty() { Err(unavailable("即梦未返回可用模板。")) } else { Ok(templates) };
        }
        let next = data["next_offset"].as_u64().ok_or_else(|| unavailable("即梦模板分页不可用。"))?;
        if next <= offset { return Err(unavailable("即梦模板分页未前进。")); }
        offset = next;
    }
    Err(unavailable("即梦模板目录超过可同步的页数。"))
}

#[tauri::command]
pub async fn refresh_jimeng_templates(tool: String, mode: String) -> CommandResult<Vec<Template>> {
    catalog(&tool, &mode).await.command()
}

#[tauri::command]
pub async fn save_jimeng_template_reference(app: AppHandle, url: String, video: bool) -> CommandResult<String> {
    async {
        let url = Url::parse(&url)?;
        if !asset_url(&url, video) {
            return Err(BackendError::validation("即梦素材地址不可用。", Value::Null));
        }
        let response = client(Some(video))?.get(url).send().await?;
        let mime = response.headers().get(reqwest::header::CONTENT_TYPE)
            .and_then(|value| value.to_str().ok()).unwrap_or("").split(';').next().unwrap_or("");
        let ext = match (video, mime) {
            (true, "video/mp4" | "application/octet-stream") => "mp4",
            (false, "image/webp") => "webp",
            (false, "image/jpeg") => "jpg",
            (false, "image/png") => "png",
            _ => return Err(unavailable("即梦模板素材格式不可用。")),
        };
        let bytes = bounded_body(response, if video { VIDEO_LIMIT } else { IMAGE_LIMIT }).await?;
        if bytes.is_empty() || (video && bytes.get(4..8) != Some(b"ftyp")) {
            return Err(unavailable("即梦模板素材没有返回有效文件。"));
        }
        let directory = app.path().app_data_dir()?.join("create-tool-templates");
        tokio::fs::create_dir_all(&directory).await?;
        let path = directory.join(format!("{}.{ext}", Uuid::new_v4()));
        tokio::fs::write(&path, bytes).await?;
        Ok(path.to_string_lossy().into_owned())
    }.await.command()
}
