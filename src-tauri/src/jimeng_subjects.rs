use std::time::Duration;

use sha2::{Digest, Sha256};
use tauri::Manager as _;

const MAX_IMAGE_BYTES: usize = 16 * 1024 * 1024;

#[tauri::command]
pub async fn cache_jimeng_subject_image(app: tauri::AppHandle, url: String) -> Result<String, String> {
    let url = reqwest::Url::parse(&url).map_err(|_| "即梦主体图片地址无效。")?;
    let approved_host = url.host_str()
        .and_then(|host| host.strip_prefix('p'))
        .and_then(|host| host.strip_suffix("-dreamina-sign.byteimg.com"))
        .is_some_and(|number| !number.is_empty() && number.bytes().all(|byte| byte.is_ascii_digit()));
    if url.scheme() != "https" || url.port().is_some() || !approved_host
        || !url.username().is_empty() || url.password().is_some()
    {
        return Err("仅可下载即梦主体的图片 CDN 地址。".into());
    }
    let client = reqwest::Client::builder()
        .redirect(reqwest::redirect::Policy::none())
        .timeout(Duration::from_secs(35))
        .build()
        .map_err(|_| "无法初始化即梦图片下载。")?;
    let mut response = client.get(url).header(reqwest::header::REFERER, "https://jimeng.jianying.com/")
        .send().await.map_err(|_| "无法连接即梦图片 CDN。")?;
    if !response.status().is_success() {
        return Err(format!("即梦图片下载失败（HTTP {}），请从网页重新同步。", response.status().as_u16()));
    }
    if response.content_length().is_some_and(|length| length > MAX_IMAGE_BYTES as u64) {
        return Err("即梦主体图片超过 16 MB。".into());
    }
    let mut bytes = Vec::new();
    while let Some(chunk) = response.chunk().await.map_err(|_| "即梦主体图片下载中断。")? {
        if bytes.len() + chunk.len() > MAX_IMAGE_BYTES {
            return Err("即梦主体图片超过 16 MB。".into());
        }
        bytes.extend_from_slice(&chunk);
    }
    let ext = match image::guess_format(&bytes) {
        Ok(image::ImageFormat::Png) => "png",
        Ok(image::ImageFormat::Jpeg) => "jpg",
        Ok(image::ImageFormat::WebP) => "webp",
        _ => return Err("即梦主体参考图不是 PNG、JPEG 或 WebP。".into()),
    };
    let dir = app.path().app_data_dir().map_err(|_| "无法读取应用数据目录。")?.join("jimeng-subjects");
    tokio::fs::create_dir_all(&dir).await.map_err(|_| "无法创建即梦主体目录。")?;
    let path = dir.join(format!("{:x}.{ext}", Sha256::digest(&bytes)));
    if !tokio::fs::try_exists(&path).await.unwrap_or(false) {
        let temporary = dir.join(format!("{}.tmp", uuid::Uuid::new_v4()));
        tokio::fs::write(&temporary, &bytes).await.map_err(|_| "无法保存即梦参考图。")?;
        if tokio::fs::rename(&temporary, &path).await.is_err() {
            let _ = tokio::fs::remove_file(&temporary).await;
            if !tokio::fs::try_exists(&path).await.unwrap_or(false) {
                return Err("无法保存即梦参考图。".into());
            }
        }
    }
    path.into_os_string().into_string().map_err(|_| "即梦参考图路径格式无效。".into())
}
