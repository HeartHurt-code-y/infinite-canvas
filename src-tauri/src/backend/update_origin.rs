// 更新源安全校验、GitHub Releases 302 重定向白名单与代理/直连自动回退。
use std::time::Duration;
use tokio::time::timeout;
use url::Url;

const GITHUB_RELEASE_DOWNLOAD_PREFIX: &str =
    "https://github.com/HeartHurt-code-y/infinite-canvas/releases/download/";
const GITHUB_RELEASE_PATH_PREFIX: &str =
    "/HeartHurt-code-y/infinite-canvas/releases/download/";
const WORKER_RELEASE_PATH_PREFIX: &str = "/releases/download/";

fn configured_endpoints() -> Result<Vec<Url>, String> {
    let config: serde_json::Value = serde_json::from_str(include_str!("../../tauri.conf.json"))
        .map_err(|_| "读取内置更新配置失败")?;
    let list = config["plugins"]["updater"]["endpoints"]
        .as_array()
        .ok_or("内置更新地址缺失")?;
    let mut urls = Vec::new();
    for entry in list {
        if let Some(raw) = entry.as_str() {
            // 替换 Tauri 模板占位符以便按合法 URL 解析。
            let normalized = raw
                .replace("{{target}}", "target")
                .replace("{{arch}}", "arch");
            if let Ok(url) = Url::parse(&normalized) {
                urls.push(url);
            }
        }
    }
    if urls.is_empty() {
        return Err("内置更新地址无效".into());
    }
    Ok(urls)
}

pub fn same_origin(left: &Url, right: &Url) -> bool {
    left.scheme() == right.scheme()
        && left.host_str() == right.host_str()
        && left.port_or_known_default() == right.port_or_known_default()
}

/// 提取 URL 中 `/releases/download/` 之后的相对路径（如 `resource-objects/` 或 `v2.6.5/manifest.json`）。
/// 兼容 GitHub 官方直链、前置路径代理（如 `https://gh-proxy.org/https://github.com/...`）与自建 Cloudflare Worker。
fn extract_release_relative_path(url: &Url) -> Option<&str> {
    let path = url.path();
    if url.host_str() == Some("github.com") {
        return path.strip_prefix(GITHUB_RELEASE_PATH_PREFIX);
    }
    if let Some((_, rest)) = path.split_once(GITHUB_RELEASE_PATH_PREFIX) {
        return Some(rest);
    }
    if let Some(rest) = path.strip_prefix(WORKER_RELEASE_PATH_PREFIX) {
        return Some(rest);
    }
    None
}

fn is_trusted_origin(url: &Url, endpoints: &[Url]) -> bool {
    if url.scheme() != "https" {
        return false;
    }
    if url.host_str() == Some("github.com") {
        return true;
    }
    endpoints.iter().any(|endpoint| same_origin(url, endpoint))
}

fn is_allowed_redirect_host(url: &Url, endpoints: &[Url]) -> bool {
    if url.scheme() != "https" || !url.username().is_empty() || url.password().is_some() {
        return false;
    }
    if is_trusted_origin(url, endpoints) {
        return true;
    }
    // GitHub Releases 下载会 302 到 *.githubusercontent.com（如 release-assets.githubusercontent.com）。
    url.host_str()
        .is_some_and(|host| host == "githubusercontent.com" || host.ends_with(".githubusercontent.com"))
}

pub fn trusted_release_url(raw: &str, expected_relative: Option<&str>) -> Result<Url, String> {
    let url = Url::parse(raw).map_err(|_| "更新资源地址无效")?;
    let endpoints = configured_endpoints()?;
    if url.scheme() != "https"
        || !is_trusted_origin(&url, &endpoints)
        || !url.username().is_empty()
        || url.password().is_some()
        || url.query().is_some()
        || url.fragment().is_some()
    {
        return Err("更新资源地址不属于可信更新源".into());
    }
    let Some(relative) = extract_release_relative_path(&url) else {
        return Err("更新资源地址路径不在可信发布范围内".into());
    };
    if let Some(expected) = expected_relative {
        if relative != expected {
            return Err("更新资源地址与预期发布路径不匹配".into());
        }
    }
    Ok(url)
}

pub fn updater_http_client(label: &str) -> Result<reqwest::Client, String> {
    let endpoints = configured_endpoints()?;
    let policy = reqwest::redirect::Policy::custom(move |attempt| {
        if attempt.previous().len() >= 5 {
            return attempt.error("重定向次数过多");
        }
        if is_allowed_redirect_host(attempt.url(), &endpoints) {
            attempt.follow()
        } else {
            attempt.error("重定向目标不属于可信下载域名")
        }
    });
    reqwest::Client::builder()
        .redirect(policy)
        .connect_timeout(Duration::from_secs(30))
        .build()
        .map_err(|error| format!("创建{label}下载客户端失败：{error}"))
}

/// 生成「代理加速优先 + GitHub 官方直连兜底」的候选下载列表。
pub fn candidate_download_urls(url: &Url) -> Vec<Url> {
    let mut candidates = Vec::new();
    let Some(relative) = extract_release_relative_path(url) else {
        candidates.push(url.clone());
        return candidates;
    };
    let direct_raw = format!("{GITHUB_RELEASE_DOWNLOAD_PREFIX}{relative}");

    if let Ok(endpoints) = configured_endpoints() {
        for endpoint in endpoints {
            if endpoint.host_str() == Some("github.com") {
                continue;
            }
            let endpoint_str = endpoint.as_str();
            let proxied = if let Some((prefix, _)) = endpoint_str.split_once(GITHUB_RELEASE_DOWNLOAD_PREFIX) {
                Url::parse(&format!("{prefix}{direct_raw}")).ok()
            } else if let Some((prefix, _)) = endpoint_str.split_once(WORKER_RELEASE_PATH_PREFIX) {
                Url::parse(&format!("{prefix}{WORKER_RELEASE_PATH_PREFIX}{relative}")).ok()
            } else {
                None
            };
            if let Some(candidate) = proxied {
                if !candidates.contains(&candidate) {
                    candidates.push(candidate);
                }
            }
        }
    }

    if !candidates.contains(url) {
        candidates.push(url.clone());
    }
    if let Ok(direct) = Url::parse(&direct_raw) {
        if !candidates.contains(&direct) {
            candidates.push(direct);
        }
    }
    candidates
}

pub async fn get_with_fallback(
    client: &reqwest::Client,
    url: &Url,
    idle_timeout: Duration,
    label: &str,
) -> Result<reqwest::Response, String> {
    let candidates = candidate_download_urls(url);
    let mut last_error = format!("下载{label}失败");
    for candidate in candidates {
        match timeout(idle_timeout, client.get(candidate).send()).await {
            Ok(Ok(response)) if response.status().is_success() => return Ok(response),
            Ok(Ok(response)) => {
                last_error = format!("下载{label}失败：HTTP {}", response.status());
            }
            Ok(Err(error)) => {
                last_error = format!("下载{label}失败：{error}");
            }
            Err(_) => {
                last_error = format!("下载{label}等待响应超时");
            }
        }
    }
    Err(last_error)
}
