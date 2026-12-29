//! 桌面 Agent 本地工具执行后端：
//! - 本机软件与插件环境检测（FFmpeg / 飞书 lark-cli / Blender / DaVinci / After Effects / ComfyUI / GitHub / OpenCLI）
//! - 本地文件夹扫描与剧本/文档读取（复用 `canvas_resource_documents` 解析 Word/PDF/Excel/PPT/RTF）
//! - 公共图源灵感参考图检索与本地验证下载（不绕过验证码或反爬门禁）
//! - 内置 FFmpeg / FFprobe 真实探测与批量视频剪辑处理
//! - 用户二次确认后的受控本地命令执行与外链/应用启动

use std::collections::HashSet;
use std::path::{Path, PathBuf};
use std::process::Stdio;
use std::sync::LazyLock;
use std::time::Duration;

use futures_util::stream::{self, StreamExt as _};
use regex::Regex;
use serde::{Deserialize, Serialize};
use serde_json::{Value, json};
use tauri::{AppHandle, Manager as _, State};
use tokio::process::Command;
use uuid::Uuid;

use super::{
    BackendState,
    composer::VideoComposerEngineState,
    error::{BackendError, BackendResult, CommandResult, IntoCommandResult as _},
    system_ffmpeg,
};

#[cfg(windows)]
const CREATE_NO_WINDOW: u32 = 0x0800_0000;

const MAX_PASTED_BYTES: usize = 40 * 1024 * 1024;
const MAX_READ_CHARS: usize = 80_000;
const DEFAULT_READ_CHARS: usize = 24_000;
const MAX_IMAGE_BYTES: usize = 12 * 1024 * 1024;
const MAX_COMFY_OUTPUT_BYTES: usize = 80 * 1024 * 1024;
const MAX_COMMAND_OUTPUT_BYTES: usize = 16 * 1024;
const DEFAULT_COMFYUI_BASE_URL: &str = "http://127.0.0.1:8188";
const DEFAULT_COMFYUI_CANDIDATE_URLS: &[&str] = &[
    DEFAULT_COMFYUI_BASE_URL,
    "http://127.0.0.1:8000",
    "http://127.0.0.1:8189",
];

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct DesktopPluginDetection {
    pub selector: String,
    pub available: bool,
    pub detail: String,
    pub executable_path: Option<String>,
    pub version: Option<String>,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct LocalDirectoryEntry {
    pub name: String,
    pub path: String,
    pub relative_path: String,
    pub is_dir: bool,
    pub byte_size: u64,
    pub extension: String,
    pub category: String,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct DirectoryListing {
    pub root_path: String,
    pub total_found: usize,
    pub truncated: bool,
    pub entries: Vec<LocalDirectoryEntry>,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct LocalFileContent {
    pub path: String,
    pub file_name: String,
    pub extension: String,
    pub total_chars: usize,
    pub offset_chars: usize,
    pub truncated: bool,
    pub content: String,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct DownloadedInspirationImage {
    pub title: String,
    pub source_url: String,
    pub image_url: String,
    pub local_path: String,
    pub width: u32,
    pub height: u32,
    pub mime_type: String,
    pub byte_size: usize,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct InspirationImageSearchResult {
    pub query: String,
    pub provider: String,
    pub output_dir: String,
    pub total_candidates: usize,
    pub images: Vec<DownloadedInspirationImage>,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ProbedMediaFile {
    pub path: String,
    pub file_name: String,
    pub ok: bool,
    pub error: Option<String>,
    pub duration_sec: Option<f64>,
    pub width: Option<u32>,
    pub height: Option<u32>,
    pub fps: Option<f64>,
    pub video_codec: Option<String>,
    pub audio_codec: Option<String>,
    pub has_audio: bool,
    pub bitrate_kbps: Option<u64>,
    pub byte_size: Option<u64>,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct FfmpegRunResult {
    pub ok: bool,
    pub exit_code: i32,
    pub output_dir: String,
    pub resolved_args: Vec<String>,
    pub output_paths: Vec<String>,
    pub probed_outputs: Vec<ProbedMediaFile>,
    pub stderr_tail: String,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct LocalCommandResult {
    pub ok: bool,
    pub exit_code: i32,
    pub stdout: String,
    pub stderr: String,
    pub timed_out: bool,
}

fn configure_command_no_window(command: &mut Command) {
    command.stdin(Stdio::null());
    #[cfg(windows)]
    command.creation_flags(CREATE_NO_WINDOW);
}

fn truncate_utf8_tail(bytes: &[u8], limit: usize) -> String {
    let text = String::from_utf8_lossy(bytes);
    if text.len() <= limit {
        return text.into_owned();
    }
    let start = text
        .char_indices()
        .rev()
        .find(|(idx, _)| text.len() - *idx >= limit)
        .map(|(idx, _)| idx)
        .unwrap_or(0);
    format!("…(已截断前文)\n{}", &text[start..])
}

fn truncate_utf8_head(bytes: &[u8], limit: usize) -> String {
    let text = String::from_utf8_lossy(bytes);
    if text.len() <= limit {
        return text.into_owned();
    }
    let end = text
        .char_indices()
        .find(|(idx, _)| *idx >= limit)
        .map(|(idx, _)| idx)
        .unwrap_or(text.len());
    format!("{}\n…(输出已截断)", &text[..end])
}

fn find_program_in_path(program: &str) -> Option<PathBuf> {
    let path_var = std::env::var_os("PATH")?;
    #[cfg(windows)]
    let candidates = [
        program.to_string(),
        format!("{program}.exe"),
        format!("{program}.cmd"),
        format!("{program}.bat"),
    ];
    #[cfg(not(windows))]
    let candidates = [program.to_string()];
    for dir in std::env::split_paths(&path_var) {
        for name in &candidates {
            let candidate = dir.join(name);
            if candidate.is_file() {
                return Some(candidate);
            }
        }
    }
    None
}

/// 补充探测未写入系统 PATH 的用户级 / 默认安装目录（如 bdpan、npm 全局目录、gh 默认目录、Homebrew）。
fn find_user_local_cli(name: &str) -> Option<PathBuf> {
    let mut dirs_to_check: Vec<PathBuf> = Vec::new();
    if let Some(home) = dirs::home_dir() {
        dirs_to_check.push(home.join(".local").join("bin"));
        #[cfg(windows)]
        dirs_to_check.push(home.join("scoop").join("shims"));
    }
    #[cfg(windows)]
    {
        if let Some(data_dir) = dirs::data_dir() {
            dirs_to_check.push(data_dir.join("npm"));
        }
        if name.eq_ignore_ascii_case("gh") {
            dirs_to_check.push(PathBuf::from(r"C:\Program Files\GitHub CLI"));
            if let Some(local_data) = dirs::data_local_dir() {
                dirs_to_check.push(local_data.join("Programs").join("GitHub CLI"));
            }
        }
    }
    #[cfg(target_os = "macos")]
    {
        dirs_to_check.push(PathBuf::from("/opt/homebrew/bin"));
        dirs_to_check.push(PathBuf::from("/usr/local/bin"));
    }
    #[cfg(windows)]
    let candidates = [
        format!("{name}.exe"),
        format!("{name}.cmd"),
        format!("{name}.bat"),
        name.to_string(),
    ];
    #[cfg(not(windows))]
    let candidates = [name.to_string()];
    for dir in dirs_to_check {
        for entry in &candidates {
            let path = dir.join(entry);
            if path.is_file() {
                return Some(path);
            }
        }
    }
    None
}

async fn run_cli_version_probe(program: &str, args: &[&str]) -> Option<(String, Option<String>)> {
    let local = find_program_in_path(program)
        .is_none()
        .then(|| find_user_local_cli(program))
        .flatten();
    let mut command = if let Some(ref path) = local {
        let is_cmd_shim = cfg!(windows)
            && path
                .extension()
                .and_then(|ext| ext.to_str())
                .is_some_and(|ext| ext.eq_ignore_ascii_case("cmd") || ext.eq_ignore_ascii_case("bat"));
        if is_cmd_shim {
            let mut cmd = Command::new("cmd");
            cmd.arg("/C").arg(path).args(args);
            cmd
        } else {
            let mut cmd = Command::new(path);
            cmd.args(args);
            cmd
        }
    } else if cfg!(windows) {
        let mut cmd = Command::new("cmd");
        cmd.arg("/C").arg(program).args(args);
        cmd
    } else {
        let mut cmd = Command::new(program);
        cmd.args(args);
        cmd
    };
    configure_command_no_window(&mut command);
    let output = tokio::time::timeout(Duration::from_secs(3), command.output())
        .await
        .ok()?
        .ok()?;
    if !output.status.success() {
        return None;
    }
    let combined = format!(
        "{}\n{}",
        String::from_utf8_lossy(&output.stdout),
        String::from_utf8_lossy(&output.stderr)
    );
    let first_line = combined
        .lines()
        .map(str::trim)
        .find(|line| !line.is_empty())
        .unwrap_or("")
        // 截掉 bdpan 附带的 ` | ⚠️ Skill 版本提示…` 尾部噪声，保留纯净版本号。
        .split(" | ")
        .next()
        .unwrap_or("")
        .trim()
        .chars()
        .take(64)
        .collect::<String>();
    let resolved = local
        .map(|path| path.display().to_string())
        .unwrap_or_else(|| program.to_string());
    Some((resolved, (!first_line.is_empty()).then_some(first_line)))
}

fn find_windows_glob_executable(base: &str, prefix: &str, relative_exe: &str) -> Option<PathBuf> {
    let entries = std::fs::read_dir(base).ok()?;
    let mut matches: Vec<PathBuf> = entries
        .flatten()
        .filter_map(|entry| {
            let name = entry.file_name().to_string_lossy().into_owned();
            if name.to_ascii_lowercase().starts_with(&prefix.to_ascii_lowercase()) {
                let candidate = entry.path().join(relative_exe);
                if candidate.is_file() {
                    return Some(candidate);
                }
            }
            None
        })
        .collect();
    matches.sort();
    matches.pop()
}

fn parse_steam_library_paths(vdf: &str) -> Vec<PathBuf> {
    static PATH_RE: LazyLock<Regex> =
        LazyLock::new(|| Regex::new(r#""path"\s+"([^"]+)""#).expect("valid steam path regex"));
    PATH_RE
        .captures_iter(vdf)
        .map(|cap| PathBuf::from(cap[1].replace(r"\\", r"\")))
        .collect()
}

#[cfg(windows)]
fn run_reg_query(args: &[&str]) -> Option<String> {
    use std::os::windows::process::CommandExt as _;
    let output = std::process::Command::new("reg")
        .arg("query")
        .args(args)
        .stdin(Stdio::null())
        .creation_flags(CREATE_NO_WINDOW)
        .output()
        .ok()?;
    output
        .status
        .success()
        .then(|| String::from_utf8_lossy(&output.stdout).into_owned())
}

#[cfg(windows)]
fn parse_reg_value(output: &str, value_name: &str) -> Option<String> {
    let target = value_name.to_ascii_lowercase();
    for line in output.lines() {
        let trimmed = line.trim();
        let mut parts = trimmed.splitn(3, |ch: char| ch == ' ' || ch == '\t');
        let name = parts.next()?.trim();
        if name.to_ascii_lowercase() != target {
            continue;
        }
        let rest = parts.collect::<Vec<_>>().join(" ");
        let value = rest
            .split_once("REG_")
            .and_then(|(_, after)| after.split_once(char::is_whitespace))
            .map(|(_, data)| data.trim())?;
        if !value.is_empty() {
            return Some(value.to_string());
        }
    }
    None
}

#[cfg(windows)]
fn find_blender_store_executable() -> Option<PathBuf> {
    if let Some(local_data) = dirs::data_local_dir() {
        // 商店版执行别名在 WindowsApps 下，用 exists() 兼容重解析点。
        let alias = local_data.join(r"Microsoft\WindowsApps\blender.exe");
        if alias.exists() {
            return Some(alias);
        }
    }
    let packages_key = r"HKCU\Software\Classes\Local Settings\Software\Microsoft\Windows\CurrentVersion\AppModel\Repository\Packages";
    let listing = run_reg_query(&[packages_key, "/k", "/f", "BlenderFoundation.Blender"])?;
    let mut keys: Vec<String> = listing
        .lines()
        .map(str::trim)
        .filter(|line| line.starts_with(r"HKEY_CURRENT_USER\"))
        .map(ToString::to_string)
        .collect();
    keys.sort();
    for key in keys.into_iter().rev() {
        let Some(detail) = run_reg_query(&[&key, "/v", "PackageRootFolder"]) else {
            continue;
        };
        let Some(root) = parse_reg_value(&detail, "PackageRootFolder") else {
            continue;
        };
        for rel in [r"Blender\blender.exe", "blender.exe"] {
            let candidate = Path::new(&root).join(rel);
            if candidate.is_file() {
                return Some(candidate);
            }
        }
    }
    None
}

#[cfg(windows)]
fn find_blender_steam_executable() -> Option<PathBuf> {
    let mut roots = Vec::new();
    if let Some(out) = run_reg_query(&[r"HKCU\Software\Valve\Steam", "/v", "SteamPath"])
        && let Some(path) = parse_reg_value(&out, "SteamPath")
    {
        roots.push(PathBuf::from(path.replace('/', r"\")));
    }
    roots.push(PathBuf::from(r"C:\Program Files (x86)\Steam"));
    roots.push(PathBuf::from(r"C:\Program Files\Steam"));

    let mut libraries = Vec::new();
    let mut seen = HashSet::new();
    for root in roots {
        if seen.insert(root.to_string_lossy().to_ascii_lowercase()) {
            libraries.push(root.clone());
        }
        let vdf_path = root.join(r"steamapps\libraryfolders.vdf");
        if let Ok(content) = std::fs::read_to_string(&vdf_path) {
            for lib in parse_steam_library_paths(&content) {
                if seen.insert(lib.to_string_lossy().to_ascii_lowercase()) {
                    libraries.push(lib);
                }
            }
        }
    }
    for drive in ['C', 'D', 'E', 'F'] {
        let extra = PathBuf::from(format!(r"{drive}:\SteamLibrary"));
        if seen.insert(extra.to_string_lossy().to_ascii_lowercase()) {
            libraries.push(extra);
        }
    }
    libraries
        .into_iter()
        .map(|lib| lib.join(r"steamapps\common\Blender\blender.exe"))
        .find(|exe| exe.is_file())
}

fn find_blender_executable() -> Option<(PathBuf, &'static str)> {
    if let Ok(custom) = std::env::var("BLENDER_PATH") {
        let path = PathBuf::from(custom.trim());
        if path.is_file() {
            return Some((path, "BLENDER_PATH"));
        }
        #[cfg(windows)]
        let nested = path.join("blender.exe");
        #[cfg(not(windows))]
        let nested = path.join("blender");
        if nested.is_file() {
            return Some((nested, "BLENDER_PATH"));
        }
    }
    #[cfg(windows)]
    {
        if let Some(found) = find_windows_glob_executable(
            r"C:\Program Files\Blender Foundation",
            "Blender",
            "blender.exe",
        ) {
            return Some((found, "官方安装包"));
        }
        if let Some(found) = find_blender_store_executable() {
            return Some((found, "Microsoft Store"));
        }
        if let Some(found) = find_blender_steam_executable() {
            return Some((found, "Steam"));
        }
        let mut portable_bases = Vec::new();
        if let Some(local_data) = dirs::data_local_dir() {
            portable_bases.push(local_data.join(r"Programs\Blender Foundation"));
            portable_bases.push(local_data.join("Blender Foundation"));
            portable_bases.push(local_data.join("Programs"));
        }
        if let Some(home) = dirs::home_dir() {
            for sub in ["Tools", "Apps", "Desktop", "Downloads"] {
                portable_bases.push(home.join(sub));
            }
        }
        for drive in ['C', 'D', 'E', 'F'] {
            portable_bases.push(PathBuf::from(format!(r"{drive}:\")));
        }
        for base in portable_bases {
            if let Some(base_str) = base.to_str()
                && let Some(found) = find_windows_glob_executable(base_str, "blender", "blender.exe")
            {
                return Some((found, "便携/自定义目录"));
            }
        }
    }
    #[cfg(target_os = "macos")]
    {
        let system_app = PathBuf::from("/Applications/Blender.app/Contents/MacOS/Blender");
        if system_app.is_file() {
            return Some((system_app, "官方安装包"));
        }
        if let Some(home) = dirs::home_dir() {
            let user_app = home.join("Applications/Blender.app/Contents/MacOS/Blender");
            if user_app.is_file() {
                return Some((user_app, "便携/用户目录"));
            }
            let steam_app = home.join("Library/Application Support/Steam/steamapps/common/Blender/Blender.app/Contents/MacOS/Blender");
            if steam_app.is_file() {
                return Some((steam_app, "Steam"));
            }
        }
    }
    None
}

fn find_davinci_executable() -> Option<PathBuf> {
    #[cfg(windows)]
    {
        let p = PathBuf::from(r"C:\Program Files\Blackmagic Design\DaVinci Resolve\Resolve.exe");
        if p.is_file() {
            return Some(p);
        }
    }
    #[cfg(target_os = "macos")]
    {
        let p = PathBuf::from("/Applications/DaVinci Resolve/DaVinci Resolve.app");
        if p.exists() {
            return Some(p);
        }
    }
    None
}

fn find_after_effects_executable() -> Option<PathBuf> {
    #[cfg(windows)]
    {
        if let Some(found) = find_windows_glob_executable(
            r"C:\Program Files\Adobe",
            "Adobe After Effects",
            r"Support Files\AfterFX.exe",
        ) {
            return Some(found);
        }
    }
    None
}

fn find_local_app_by_candidates(candidates: &[PathBuf]) -> Option<PathBuf> {
    candidates.iter().find(|path| path.is_file()).cloned()
}

fn resolve_comfyui_base_url(raw: Option<&str>) -> BackendResult<reqwest::Url> {
    let candidate = raw
        .map(str::trim)
        .filter(|value| !value.is_empty())
        .unwrap_or(DEFAULT_COMFYUI_BASE_URL);
    let mut parsed = reqwest::Url::parse(candidate).map_err(|error| {
        BackendError::validation(format!("ComfyUI 地址格式无效：{error}"), json!({ "url": candidate }))
    })?;
    if !matches!(parsed.scheme(), "http" | "https") {
        return Err(BackendError::validation(
            "ComfyUI 地址仅支持 http:// 或 https://",
            json!({ "url": candidate }),
        ));
    }
    if parsed.host_str().is_none_or(str::is_empty)
        || !parsed.username().is_empty()
        || parsed.password().is_some()
        || parsed.query().is_some()
        || parsed.fragment().is_some()
    {
        return Err(BackendError::validation(
            "ComfyUI 地址不能包含凭据、查询参数或片段",
            json!({ "url": candidate }),
        ));
    }
    let normalized_path = parsed.path().trim_end_matches('/').to_string();
    parsed.set_path(&normalized_path);
    Ok(parsed)
}

fn comfyui_endpoint(base: &reqwest::Url, segments: &[&str]) -> BackendResult<reqwest::Url> {
    let mut url = base.clone();
    url.path_segments_mut()
        .map_err(|_| BackendError::validation("ComfyUI 地址不支持路径拼接", Value::Null))?
        .pop_if_empty()
        .extend(segments);
    Ok(url)
}

async fn probe_comfyui_stats(
    client: &reqwest::Client,
    base: &reqwest::Url,
    timeout: Duration,
) -> Option<Option<String>> {
    let stats_url = comfyui_endpoint(base, &["system_stats"]).ok()?;
    let resp = tokio::time::timeout(timeout, client.get(stats_url).send())
        .await
        .ok()?
        .ok()?;
    if !resp.status().is_success() {
        return None;
    }
    let body = resp.json::<Value>().await.ok()?;
    // 要求响应包含 system 对象，避免把 8000 等常见端口上的其他 HTTP 服务误判为 ComfyUI。
    if !body.get("system").is_some_and(Value::is_object) {
        return None;
    }
    let version = body
        .pointer("/system/comfyui_version")
        .and_then(Value::as_str)
        .map(|v| format!("ComfyUI {v}"));
    Some(version)
}

async fn discover_local_comfyui(client: &reqwest::Client) -> Option<(reqwest::Url, Option<String>)> {
    let timeout = Duration::from_millis(1200);
    let url0 = reqwest::Url::parse(DEFAULT_COMFYUI_CANDIDATE_URLS[0]).ok()?;
    let url1 = reqwest::Url::parse(DEFAULT_COMFYUI_CANDIDATE_URLS[1]).ok()?;
    let url2 = reqwest::Url::parse(DEFAULT_COMFYUI_CANDIDATE_URLS[2]).ok()?;
    let (r0, r1, r2) = tokio::join!(
        probe_comfyui_stats(client, &url0, timeout),
        probe_comfyui_stats(client, &url1, timeout),
        probe_comfyui_stats(client, &url2, timeout),
    );
    [(url0, r0), (url1, r1), (url2, r2)]
        .into_iter()
        .find_map(|(url, res)| res.map(|version| (url, version)))
}

fn sanitize_single_segment<'a>(raw: &'a str, label: &str) -> BackendResult<&'a str> {
    let trimmed = raw.trim();
    if trimmed.is_empty()
        || trimmed == "."
        || trimmed == ".."
        || trimmed.contains(['/', '\\', '?', '#'])
        || trimmed.chars().any(char::is_control)
    {
        return Err(BackendError::validation(
            format!("{label} 含非法字符"),
            json!({ "value": raw }),
        ));
    }
    Ok(trimmed)
}

fn sanitize_subfolder(raw: &str) -> BackendResult<String> {
    let normalized = raw.trim().replace('\\', "/");
    if normalized.is_empty() {
        return Ok(String::new());
    }
    if normalized.starts_with('/') || normalized.contains(':') || normalized.chars().any(char::is_control) {
        return Err(BackendError::validation("subfolder 必须是相对子目录", json!({ "subfolder": raw })));
    }
    let mut clean = Vec::new();
    for seg in normalized.split('/') {
        if seg.is_empty() || seg == "." {
            continue;
        }
        if seg == ".." {
            return Err(BackendError::validation("subfolder 不允许包含 ..", json!({ "subfolder": raw })));
        }
        clean.push(seg);
    }
    Ok(clean.join("/"))
}

fn truncate_json_preview(value: Value, max_chars: usize) -> Value {
    let serialized = serde_json::to_string(&value).unwrap_or_default();
    if serialized.chars().count() <= max_chars {
        return value;
    }
    let preview: String = serialized.chars().take(max_chars).collect();
    json!({ "truncated": true, "totalChars": serialized.chars().count(), "preview": preview })
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase", rename_all_fields = "camelCase", tag = "action")]
pub enum ComfyUiAction {
    Status,
    QueueState,
    ObjectInfo {
        node_class: Option<String>,
    },
    SubmitPrompt {
        workflow: Value,
        client_id: Option<String>,
    },
    History {
        prompt_id: Option<String>,
    },
    Interrupt,
    DownloadOutput {
        filename: String,
        subfolder: Option<String>,
        file_type: Option<String>,
    },
}

#[tauri::command]
pub async fn desktop_agent_comfyui_request(
    app: AppHandle,
    state: State<'_, BackendState>,
    base_url: Option<String>,
    request: ComfyUiAction,
) -> CommandResult<Value> {
    let client = state.providers.client().clone();
    let has_manual_url = base_url.as_deref().is_some_and(|raw| !raw.trim().is_empty());
    let base = if has_manual_url {
        resolve_comfyui_base_url(base_url.as_deref()).command()?
    } else if let Some((discovered, _)) = discover_local_comfyui(&client).await {
        discovered
    } else {
        resolve_comfyui_base_url(None).command()?
    };
    let base_str = base.as_str().trim_end_matches('/').to_string();

    let send_json = |req: reqwest::RequestBuilder, label: &str| {
        let label = label.to_string();
        async move {
            let resp = tokio::time::timeout(Duration::from_secs(20), req.send())
                .await
                .map_err(|_| BackendError::protocol(format!("ComfyUI {label} 请求超时"), Value::Null))?
                .map_err(|error| BackendError::protocol(format!("连接 ComfyUI 失败：{error}"), Value::Null))?;
            let status = resp.status();
            let text = resp.text().await.unwrap_or_default();
            if !status.is_success() {
                let snippet: String = text.chars().take(400).collect();
                return Err(BackendError::protocol(
                    format!("ComfyUI {label} 返回 HTTP {}：{snippet}", status.as_u16()),
                    Value::Null,
                ));
            }
            if text.trim().is_empty() {
                return Ok(Value::Null);
            }
            serde_json::from_str::<Value>(&text).map_err(|error| {
                BackendError::protocol(format!("ComfyUI {label} 响应不是合法 JSON：{error}"), Value::Null)
            })
        }
    };

    let result: BackendResult<Value> = async {
        match request {
            ComfyUiAction::Status => {
                let url = comfyui_endpoint(&base, &["system_stats"])?;
                let status = send_json(client.get(url), "system_stats").await?;
                Ok(json!({ "ok": true, "baseUrl": base_str, "status": status }))
            }
            ComfyUiAction::QueueState => {
                let url = comfyui_endpoint(&base, &["queue"])?;
                let queue = send_json(client.get(url), "queue").await?;
                Ok(json!({ "ok": true, "baseUrl": base_str, "queue": queue }))
            }
            ComfyUiAction::ObjectInfo { node_class } => {
                if let Some(raw_cls) = node_class.as_deref().map(str::trim).filter(|s| !s.is_empty()) {
                    let cls = sanitize_single_segment(raw_cls, "nodeClass")?;
                    let url = comfyui_endpoint(&base, &["object_info", cls])?;
                    let info = send_json(client.get(url), "object_info").await?;
                    Ok(json!({ "ok": true, "baseUrl": base_str, "nodeClass": cls, "info": truncate_json_preview(info, 24_000) }))
                } else {
                    let url = comfyui_endpoint(&base, &["object_info"])?;
                    let all = send_json(client.get(url), "object_info").await?;
                    let mut names: Vec<String> = all
                        .as_object()
                        .map(|map| map.keys().cloned().collect())
                        .unwrap_or_default();
                    names.sort();
                    let total = names.len();
                    names.truncate(400);
                    Ok(json!({ "ok": true, "baseUrl": base_str, "nodeCount": total, "nodeNames": names, "truncated": total > names.len() }))
                }
            }
            ComfyUiAction::SubmitPrompt { workflow, client_id } => {
                if !workflow.as_object().is_some_and(|map| !map.is_empty()) {
                    return Err(BackendError::validation("ComfyUI workflow 必须是非空 JSON 对象", Value::Null));
                }
                let url = comfyui_endpoint(&base, &["prompt"])?;
                let body = json!({
                    "prompt": workflow,
                    "client_id": client_id.as_deref().map(str::trim).filter(|s| !s.is_empty()).unwrap_or("infinite-canvas"),
                });
                let response = send_json(client.post(url).json(&body), "prompt").await?;
                Ok(json!({ "ok": true, "baseUrl": base_str, "response": response }))
            }
            ComfyUiAction::History { prompt_id } => {
                let url = if let Some(raw_id) = prompt_id.as_deref().map(str::trim).filter(|s| !s.is_empty()) {
                    let id = sanitize_single_segment(raw_id, "promptId")?;
                    comfyui_endpoint(&base, &["history", id])?
                } else {
                    comfyui_endpoint(&base, &["history"])?
                };
                let history = send_json(client.get(url), "history").await?;
                Ok(json!({ "ok": true, "baseUrl": base_str, "history": truncate_json_preview(history, 24_000) }))
            }
            ComfyUiAction::Interrupt => {
                let url = comfyui_endpoint(&base, &["interrupt"])?;
                let resp = tokio::time::timeout(Duration::from_secs(10), client.post(url).send())
                    .await
                    .map_err(|_| BackendError::protocol("ComfyUI interrupt 请求超时", Value::Null))?
                    .map_err(|error| BackendError::protocol(format!("连接 ComfyUI 失败：{error}"), Value::Null))?;
                if !resp.status().is_success() {
                    return Err(BackendError::protocol(
                        format!("ComfyUI interrupt 返回 HTTP {}", resp.status().as_u16()),
                        Value::Null,
                    ));
                }
                Ok(json!({ "ok": true, "baseUrl": base_str, "statusCode": resp.status().as_u16() }))
            }
            ComfyUiAction::DownloadOutput { filename, subfolder, file_type } => {
                let clean_name = sanitize_single_segment(&filename, "filename")?;
                let clean_sub = sanitize_subfolder(subfolder.as_deref().unwrap_or(""))?;
                let clean_type = match file_type.as_deref().map(str::trim).filter(|s| !s.is_empty()).unwrap_or("output") {
                    allowed @ ("output" | "input" | "temp") => allowed,
                    other => {
                        return Err(BackendError::validation(
                            format!("不支持的 fileType：{other}（仅允许 output / input / temp）"),
                            Value::Null,
                        ));
                    }
                };
                let mut url = comfyui_endpoint(&base, &["view"])?;
                url.query_pairs_mut()
                    .append_pair("filename", clean_name)
                    .append_pair("subfolder", &clean_sub)
                    .append_pair("type", clean_type);
                let resp = tokio::time::timeout(Duration::from_secs(30), client.get(url).send())
                    .await
                    .map_err(|_| BackendError::protocol("下载 ComfyUI 产物超时", Value::Null))?
                    .map_err(|error| BackendError::protocol(format!("连接 ComfyUI 失败：{error}"), Value::Null))?;
                if !resp.status().is_success() {
                    return Err(BackendError::protocol(
                        format!("ComfyUI /view 返回 HTTP {}", resp.status().as_u16()),
                        Value::Null,
                    ));
                }
                let bytes = tokio::time::timeout(Duration::from_secs(60), resp.bytes())
                    .await
                    .map_err(|_| BackendError::protocol("读取 ComfyUI 产物超时", Value::Null))?
                    .map_err(|error| BackendError::protocol(format!("读取 ComfyUI 产物失败：{error}"), Value::Null))?;
                if bytes.is_empty() || bytes.len() > MAX_COMFY_OUTPUT_BYTES {
                    return Err(BackendError::validation(
                        "ComfyUI 产物为空或超出 80 MB 上限",
                        json!({ "byteSize": bytes.len() }),
                    ));
                }
                let detected_mime = infer::get(&bytes).map(|kind| kind.mime_type().to_string());
                let ext = Path::new(clean_name)
                    .extension()
                    .and_then(|v| v.to_str())
                    .unwrap_or("")
                    .to_ascii_lowercase();
                let allowed_mime = detected_mime.as_deref().is_some_and(|mime| {
                    mime.starts_with("image/") || mime.starts_with("video/") || mime.starts_with("audio/")
                });
                let allowed_ext = matches!(
                    ext.as_str(),
                    "png" | "jpg" | "jpeg" | "webp" | "gif" | "mp4" | "mov" | "webm" | "wav" | "mp3" | "flac"
                );
                if !allowed_mime && !allowed_ext {
                    return Err(BackendError::validation(
                        "ComfyUI 返回的文件不是受支持的媒体格式",
                        json!({ "filename": clean_name, "mimeType": detected_mime }),
                    ));
                }
                let data_dir = app
                    .path()
                    .app_local_data_dir()
                    .map_err(|error| BackendError::Conflict(error.to_string()))?;
                let out_dir = data_dir.join("desktop-agent").join("comfyui");
                let target = out_dir.join(format!("{}-{clean_name}", Uuid::new_v4().simple()));
                let byte_size = bytes.len();
                let raw = bytes.to_vec();
                let local_path = tauri::async_runtime::spawn_blocking(move || -> BackendResult<String> {
                    std::fs::create_dir_all(&out_dir)?;
                    std::fs::write(&target, &raw)?;
                    Ok(target.to_string_lossy().into_owned())
                })
                .await
                .map_err(|error| BackendError::Conflict(error.to_string()))??;
                Ok(json!({
                    "ok": true,
                    "baseUrl": base_str,
                    "localPath": local_path,
                    "fileName": clean_name,
                    "mimeType": detected_mime.unwrap_or_else(|| "application/octet-stream".to_string()),
                    "byteSize": byte_size,
                }))
            }
        }
    }
    .await;
    result.command()
}

#[tauri::command]
pub async fn desktop_agent_detect_plugins(
    state: State<'_, BackendState>,
    comfyui_url: Option<String>,
) -> CommandResult<Vec<DesktopPluginDetection>> {
    let mut results = Vec::new();

    // 1. 操作电脑（内置桌面 Agent 能力）
    let computer_enabled = super::general_settings::is_computer_use_enabled();
    let computer_detail = if !computer_enabled {
        "已在「设置 → 操作电脑」中关闭，开启后可恢复本机协同能力".to_string()
    } else {
        let mut caps = Vec::new();
        if super::general_settings::is_computer_local_files_allowed() {
            caps.push("本地文件");
        }
        if super::general_settings::is_computer_shell_command_allowed() {
            caps.push("受控命令行");
        }
        if super::general_settings::is_computer_open_external_allowed() {
            caps.push("外部应用");
        }
        if caps.is_empty() {
            "总开关已开启，但所有分项权限均已关闭".to_string()
        } else {
            format!("已开启：{}", caps.join("、"))
        }
    };
    results.push(DesktopPluginDetection {
        selector: "unified-computer-use@builtin".to_string(),
        available: true,
        detail: computer_detail,
        executable_path: None,
        version: Some(if computer_enabled { "已开启" } else { "已关闭" }.to_string()),
    });

    // 2. FFmpeg（应用内置引擎优先，其次系统 FFmpeg）
    let engine = state.composer.engine_status();
    if engine.state == VideoComposerEngineState::Ready {
        results.push(DesktopPluginDetection {
            selector: "ffmpeg@hidden".to_string(),
            available: true,
            detail: "已检测到应用内置 FFmpeg / FFprobe 引擎".to_string(),
            executable_path: engine.binary_path,
            version: engine.version.or_else(|| Some("内置引擎".to_string())),
        });
    } else if let Some(sys) = system_ffmpeg::resolve().await {
        results.push(DesktopPluginDetection {
            selector: "ffmpeg@hidden".to_string(),
            available: true,
            detail: "已检测到系统 FFmpeg".to_string(),
            executable_path: Some(sys.path.display().to_string()),
            version: Some("系统 FFmpeg".to_string()),
        });
    } else {
        results.push(DesktopPluginDetection {
            selector: "ffmpeg@hidden".to_string(),
            available: false,
            detail: "首次执行视频剪辑时将自动下载并初始化内置 FFmpeg 引擎".to_string(),
            executable_path: None,
            version: None,
        });
    }

    // 3. CLI 类插件并行探测（飞书 lark-cli / npm / 百度网盘 bdpan / GitHub gh / OpenCLI / Notion / Blender CLI / ComfyUI 服务）
    let http_client = state.providers.client().clone();
    let manual_comfy_url = comfyui_url
        .as_deref()
        .map(str::trim)
        .filter(|value| !value.is_empty());
    let (feishu, npm, bdpan, github, opencli, notion, blender_cli, blender_exe, comfy_detection) = tokio::join!(
        run_cli_version_probe("lark-cli", &["--version"]),
        run_cli_version_probe("npm", &["--version"]),
        run_cli_version_probe("bdpan", &["--version", "--no-check-update"]),
        run_cli_version_probe("gh", &["--version"]),
        run_cli_version_probe("opencli", &["--version"]),
        run_cli_version_probe("notion", &["--version"]),
        run_cli_version_probe("blender", &["--version"]),
        async {
            tokio::task::spawn_blocking(find_blender_executable)
                .await
                .ok()
                .flatten()
        },
        async {
            if let Some(raw) = manual_comfy_url {
                return match resolve_comfyui_base_url(Some(raw)) {
                    Ok(base) => {
                        let base_str = base.as_str().trim_end_matches('/').to_string();
                        let probed = probe_comfyui_stats(&http_client, &base, Duration::from_millis(1500)).await;
                        match probed {
                            Some(version) => DesktopPluginDetection {
                                selector: "comfyui@public".to_string(),
                                available: true,
                                detail: format!("已检测到 ComfyUI 服务运行在 {base_str}"),
                                executable_path: Some(base_str.clone()),
                                version: Some(version.unwrap_or(base_str)),
                            },
                            None => DesktopPluginDetection {
                                selector: "comfyui@public".to_string(),
                                available: false,
                                detail: format!("未检测到运行中的 ComfyUI 服务（{base_str}）"),
                                executable_path: Some(base_str),
                                version: None,
                            },
                        }
                    }
                    Err(error) => DesktopPluginDetection {
                        selector: "comfyui@public".to_string(),
                        available: false,
                        detail: format!("ComfyUI 地址无效：{error}"),
                        executable_path: None,
                        version: None,
                    },
                };
            }
            match discover_local_comfyui(&http_client).await {
                Some((base, version)) => {
                    let base_str = base.as_str().trim_end_matches('/').to_string();
                    DesktopPluginDetection {
                        selector: "comfyui@public".to_string(),
                        available: true,
                        detail: format!("已自动检测到 ComfyUI 服务运行在 {base_str}"),
                        executable_path: Some(base_str.clone()),
                        version: Some(version.unwrap_or(base_str)),
                    }
                }
                None => DesktopPluginDetection {
                    selector: "comfyui@public".to_string(),
                    available: false,
                    detail: "未在常见本机端口（8188 / 8000 / 8189）检测到 ComfyUI 服务".to_string(),
                    executable_path: None,
                    version: None,
                },
            }
        }
    );

    results.push(match feishu {
        Some((exe, ver)) => DesktopPluginDetection {
            selector: "feishu@public".to_string(),
            available: true,
            detail: "已检测到飞书官方 CLI（lark-cli），可读取飞书多维表格与文档分镜表".to_string(),
            executable_path: Some(exe),
            version: ver,
        },
        None => DesktopPluginDetection {
            selector: "feishu@public".to_string(),
            available: false,
            detail: if npm.is_some() {
                "未检测到 lark-cli，可在对话中授权安装（npm install -g @larksuite/cli）".to_string()
            } else {
                "未检测到 lark-cli，且本机未检测到 npm，请先安装 Node.js 或手动安装 @larksuite/cli".to_string()
            },
            executable_path: None,
            version: None,
        },
    });

    results.push(if let Some((exe, ver)) = blender_cli {
        DesktopPluginDetection {
            selector: "blender@public".to_string(),
            available: true,
            detail: "已检测到 Blender 命令行与可执行程序".to_string(),
            executable_path: Some(
                blender_exe
                    .map(|(p, _)| p.display().to_string())
                    .unwrap_or(exe),
            ),
            version: ver,
        }
    } else if let Some((path, source)) = blender_exe {
        DesktopPluginDetection {
            selector: "blender@public".to_string(),
            available: true,
            detail: format!("已检测到本机安装（{source}）：{}", path.display()),
            executable_path: Some(path.display().to_string()),
            version: Some(source.to_string()),
        }
    } else {
        DesktopPluginDetection {
            selector: "blender@public".to_string(),
            available: false,
            detail: "未在 PATH、官方目录、Microsoft Store、Steam 或便携目录检测到 Blender".to_string(),
            executable_path: None,
            version: None,
        }
    });

    let davinci_exe = find_davinci_executable();
    results.push(DesktopPluginDetection {
        selector: "davinci-resolve@hidden".to_string(),
        available: davinci_exe.is_some(),
        detail: davinci_exe
            .as_ref()
            .map(|p| format!("已检测到本机安装：{}", p.display()))
            .unwrap_or_else(|| "需在本机安装 DaVinci Resolve".to_string()),
        executable_path: davinci_exe.map(|p| p.display().to_string()),
        version: None,
    });

    let ae_exe = find_after_effects_executable();
    results.push(DesktopPluginDetection {
        selector: "after-effects@hidden".to_string(),
        available: ae_exe.is_some(),
        detail: ae_exe
            .as_ref()
            .map(|p| format!("已检测到本机安装：{}", p.display()))
            .unwrap_or_else(|| "需在本机安装 Adobe After Effects".to_string()),
        executable_path: ae_exe.map(|p| p.display().to_string()),
        version: None,
    });

    results.push(comfy_detection);

    results.push(match github {
        Some((exe, ver)) => DesktopPluginDetection {
            selector: "github@public".to_string(),
            available: true,
            detail: "已检测到 GitHub CLI (gh)".to_string(),
            executable_path: Some(exe),
            version: ver,
        },
        None => DesktopPluginDetection {
            selector: "github@public".to_string(),
            available: false,
            detail: "未检测到 GitHub CLI (gh)，可通过 winget/brew 安装".to_string(),
            executable_path: None,
            version: None,
        },
    });

    let app_data = dirs::data_dir().unwrap_or_default();
    let baidu_exe = find_local_app_by_candidates(&[
        app_data.join(r"baidu\BaiduNetdisk\BaiduNetdisk.exe"),
        PathBuf::from(r"C:\Program Files (x86)\Baidu\BaiduNetdisk\BaiduNetdisk.exe"),
    ]);
    results.push(if let Some((exe, ver)) = bdpan {
        DesktopPluginDetection {
            selector: "baidu-drive@public".to_string(),
            available: true,
            detail: "已检测到百度网盘官方 CLI（bdpan），可操作网盘应用目录".to_string(),
            executable_path: Some(exe),
            version: ver,
        }
    } else if let Some(path) = baidu_exe {
        DesktopPluginDetection {
            selector: "baidu-drive@public".to_string(),
            available: true,
            detail: format!("已检测到百度网盘客户端：{}", path.display()),
            executable_path: Some(path.display().to_string()),
            version: None,
        }
    } else {
        DesktopPluginDetection {
            selector: "baidu-drive@public".to_string(),
            available: false,
            detail: "未检测到 bdpan CLI 或百度网盘客户端，可在对话中提供本地同步目录".to_string(),
            executable_path: None,
            version: None,
        }
    });

    results.push(match opencli {
        Some((exe, ver)) => DesktopPluginDetection {
            selector: "opencli@public".to_string(),
            available: true,
            detail: "已检测到 OpenCLI 命令行工具".to_string(),
            executable_path: Some(exe),
            version: ver,
        },
        None => DesktopPluginDetection {
            selector: "opencli@public".to_string(),
            available: false,
            detail: "未检测到 opencli，可在授权后通过自定义 CLI 工具链执行".to_string(),
            executable_path: None,
            version: None,
        },
    });

    results.push(match notion {
        Some((exe, ver)) => DesktopPluginDetection {
            selector: "notion@public".to_string(),
            available: true,
            detail: "已检测到 Notion 命令行工具，可在授权后读取页面与数据库".to_string(),
            executable_path: Some(exe),
            version: ver,
        },
        None => DesktopPluginDetection {
            selector: "notion@public".to_string(),
            available: false,
            detail: "未检测到 Notion 命令行工具；可在本机接入 Notion 官方 MCP 或导出 Markdown/CSV 后上传".to_string(),
            executable_path: None,
            version: None,
        },
    });

    Ok(results)
}

#[tauri::command]
pub async fn desktop_agent_save_pasted_file(
    app: AppHandle,
    file_name: String,
    bytes: Vec<u8>,
) -> CommandResult<String> {
    if bytes.is_empty() || bytes.len() > MAX_PASTED_BYTES {
        return Err(BackendError::validation(
            "粘贴文件为空或超出 40 MB 上限",
            json!({ "byteSize": bytes.len() }),
        ))
        .command();
    }
    let data_dir = app
        .path()
        .app_local_data_dir()
        .map_err(|error| BackendError::Conflict(error.to_string()))
        .command()?;
    let pasted_dir = data_dir.join("desktop-agent").join("pasted");
    let clean_name: String = Path::new(&file_name)
        .file_name()
        .and_then(|value| value.to_str())
        .unwrap_or("pasted.bin")
        .chars()
        .map(|ch| {
            if ch.is_ascii_alphanumeric() || matches!(ch, '.' | '-' | '_') || !ch.is_ascii() {
                ch
            } else {
                '_'
            }
        })
        .take(80)
        .collect();
    let target = pasted_dir.join(format!("{}-{}", Uuid::new_v4().simple(), clean_name));
    tauri::async_runtime::spawn_blocking(move || -> BackendResult<String> {
        std::fs::create_dir_all(&pasted_dir)?;
        std::fs::write(&target, &bytes)?;
        Ok(target.to_string_lossy().into_owned())
    })
    .await
    .map_err(|error| BackendError::Conflict(error.to_string()))
    .and_then(|res| res)
    .command()
}

fn classify_extension(ext: &str) -> &'static str {
    match ext {
        "txt" | "md" | "markdown" | "docx" | "doc" | "pdf" | "rtf" | "xlsx" | "xls" | "csv"
        | "tsv" | "srt" | "vtt" | "ass" | "json" | "fountain" | "fdx" | "pptx" | "ppt" => "script",
        "mp4" | "mov" | "mkv" | "webm" | "avi" | "m4v" | "flv" | "ts" => "video",
        "png" | "jpg" | "jpeg" | "webp" | "gif" | "bmp" | "tiff" | "tif" => "image",
        "mp3" | "wav" | "m4a" | "aac" | "ogg" | "flac" => "audio",
        _ => "other",
    }
}

fn ensure_computer_capability(allowed: bool, label: &str) -> BackendResult<()> {
    if !super::general_settings::is_computer_use_enabled() {
        return Err(BackendError::validation(
            "已在「设置 → 操作电脑」中关闭「操作电脑」，当前禁止执行该操作。",
            json!({ "capability": label }),
        ));
    }
    if !allowed {
        return Err(BackendError::validation(
            format!("已在「设置 → 操作电脑」中关闭「{label}」权限。"),
            json!({ "capability": label }),
        ));
    }
    Ok(())
}

#[tauri::command]
pub async fn desktop_agent_list_directory(
    path: String,
    max_depth: Option<u32>,
    max_entries: Option<usize>,
) -> CommandResult<DirectoryListing> {
    ensure_computer_capability(
        super::general_settings::is_computer_local_files_allowed(),
        "读取本地文件与目录",
    )
    .command()?;
    let trimmed = path.trim().to_string();
    if trimmed.is_empty() {
        return Err(BackendError::validation("文件夹路径不能为空", Value::Null)).command();
    }
    let depth_limit = max_depth.unwrap_or(2).clamp(1, 4);
    let entry_limit = max_entries.unwrap_or(120).clamp(1, 300);

    tauri::async_runtime::spawn_blocking(move || -> BackendResult<DirectoryListing> {
        let root = dunce::canonicalize(&trimmed).map_err(|error| {
            BackendError::validation(
                format!("无法访问目录：{error}"),
                json!({ "path": trimmed }),
            )
        })?;
        if !root.is_dir() {
            return Err(BackendError::validation(
                "指定路径不是文件夹",
                json!({ "path": root.display().to_string() }),
            ));
        }

        let mut entries = Vec::new();
        let mut total_found = 0usize;
        let mut truncated = false;
        let mut stack: Vec<(PathBuf, u32)> = vec![(root.clone(), 0)];

        while let Some((dir, depth)) = stack.pop() {
            let Ok(read_dir) = std::fs::read_dir(&dir) else {
                continue;
            };
            let mut children: Vec<_> = read_dir.flatten().collect();
            children.sort_by_key(|entry| entry.file_name());

            for entry in children {
                let name = entry.file_name().to_string_lossy().into_owned();
                if name.starts_with('.')
                    || matches!(
                        name.as_str(),
                        "node_modules" | "target" | ".git" | "__pycache__" | "$RECYCLE.BIN"
                    )
                {
                    continue;
                }
                let full_path = entry.path();
                let Ok(metadata) = entry.metadata() else {
                    continue;
                };
                let is_dir = metadata.is_dir();
                total_found += 1;

                if entries.len() < entry_limit {
                    let rel = full_path
                        .strip_prefix(&root)
                        .unwrap_or(&full_path)
                        .to_string_lossy()
                        .replace('\\', "/");
                    let ext = if is_dir {
                        String::new()
                    } else {
                        full_path
                            .extension()
                            .and_then(|v| v.to_str())
                            .unwrap_or("")
                            .to_ascii_lowercase()
                    };
                    let category = if is_dir { "dir" } else { classify_extension(&ext) };
                    entries.push(LocalDirectoryEntry {
                        name,
                        path: full_path.to_string_lossy().into_owned(),
                        relative_path: rel,
                        is_dir,
                        byte_size: if is_dir { 0 } else { metadata.len() },
                        extension: ext,
                        category: category.to_string(),
                    });
                } else {
                    truncated = true;
                }

                if is_dir && depth + 1 < depth_limit {
                    stack.push((full_path, depth + 1));
                }
            }
        }

        Ok(DirectoryListing {
            root_path: root.to_string_lossy().into_owned(),
            total_found,
            truncated,
            entries,
        })
    })
    .await
    .map_err(|error| BackendError::Conflict(error.to_string()))
    .and_then(|res| res)
    .command()
}

fn decode_text_bytes(bytes: &[u8]) -> String {
    if bytes.starts_with(&[0xFF, 0xFE]) {
        let units: Vec<u16> = bytes[2..]
            .chunks_exact(2)
            .map(|pair| u16::from_le_bytes([pair[0], pair[1]]))
            .collect();
        return String::from_utf16_lossy(&units);
    }
    if bytes.starts_with(&[0xFE, 0xFF]) {
        let units: Vec<u16> = bytes[2..]
            .chunks_exact(2)
            .map(|pair| u16::from_be_bytes([pair[0], pair[1]]))
            .collect();
        return String::from_utf16_lossy(&units);
    }
    let stripped = bytes.strip_prefix(&[0xEF, 0xBB, 0xBF]).unwrap_or(bytes);
    String::from_utf8_lossy(stripped).into_owned()
}

#[tauri::command]
pub async fn desktop_agent_read_file(
    path: String,
    max_chars: Option<usize>,
    offset_chars: Option<usize>,
) -> CommandResult<LocalFileContent> {
    ensure_computer_capability(
        super::general_settings::is_computer_local_files_allowed(),
        "读取本地文件与目录",
    )
    .command()?;
    let trimmed = path.trim().to_string();
    if trimmed.is_empty() {
        return Err(BackendError::validation("文件路径不能为空", Value::Null)).command();
    }
    let limit = max_chars.unwrap_or(DEFAULT_READ_CHARS).clamp(500, MAX_READ_CHARS);
    let offset = offset_chars.unwrap_or(0);

    tauri::async_runtime::spawn_blocking(move || -> BackendResult<LocalFileContent> {
        let canonical = dunce::canonicalize(&trimmed).map_err(|error| {
            BackendError::validation(
                format!("无法打开文件：{error}"),
                json!({ "path": trimmed }),
            )
        })?;
        if !canonical.is_file() {
            return Err(BackendError::validation(
                "指定路径不是文件",
                json!({ "path": canonical.display().to_string() }),
            ));
        }
        let metadata = std::fs::metadata(&canonical)?;
        if metadata.len() as usize > super::canvas_resource_documents::MAX_BYTES {
            return Err(BackendError::validation(
                "文件超过 25 MB 读取上限",
                json!({ "path": canonical.display().to_string(), "byteSize": metadata.len() }),
            ));
        }
        let bytes = std::fs::read(&canonical)?;
        let extension = canonical
            .extension()
            .and_then(|value| value.to_str())
            .unwrap_or("")
            .to_ascii_lowercase();
        let file_name = canonical
            .file_name()
            .and_then(|value| value.to_str())
            .unwrap_or("file")
            .to_string();

        let full_text = match extension.as_str() {
            "doc" | "docx" | "xls" | "xlsx" | "ppt" | "pptx" | "pdf" | "rtf" => {
                super::canvas_resource_documents::extract(&bytes, &extension)?
            }
            _ => decode_text_bytes(&bytes),
        };

        let chars: Vec<char> = full_text.chars().collect();
        let total_chars = chars.len();
        let start = offset.min(total_chars);
        let end = (start + limit).min(total_chars);
        let content: String = chars[start..end].iter().collect();

        Ok(LocalFileContent {
            path: canonical.to_string_lossy().into_owned(),
            file_name,
            extension,
            total_chars,
            offset_chars: start,
            truncated: end < total_chars,
            content,
        })
    })
    .await
    .map_err(|error| BackendError::Conflict(error.to_string()))
    .and_then(|res| res)
    .command()
}

#[derive(Debug, Clone)]
struct CandidateImage {
    title: String,
    source_url: String,
    image_url: String,
    fallback_url: Option<String>,
}

fn decode_html_entities(input: &str) -> String {
    input
        .replace("&quot;", "\"")
        .replace("&amp;", "&")
        .replace("&lt;", "<")
        .replace("&gt;", ">")
        .replace("&#39;", "'")
        .replace("&apos;", "'")
}

async fn query_bing_images(
    client: &reqwest::Client,
    query: &str,
    want: usize,
) -> BackendResult<Vec<CandidateImage>> {
    static M_ATTR_RE: LazyLock<Regex> =
        LazyLock::new(|| Regex::new(r#"m="(\{[^"]+\})""#).expect("valid bing m regex"));

    let url = reqwest::Url::parse_with_params(
        "https://www.bing.com/images/async",
        &[
            ("q", query),
            ("first", "1"),
            ("count", &want.max(24).to_string()),
            ("mmasync", "1"),
        ],
    )
    .map_err(|error| BackendError::validation(error.to_string(), Value::Null))?;

    let resp = tokio::time::timeout(
        Duration::from_secs(15),
        client
            .get(url)
            .header(
                reqwest::header::USER_AGENT,
                "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/134.0.0.0 Safari/537.36",
            )
            .header(reqwest::header::ACCEPT_LANGUAGE, "zh-CN,zh;q=0.9,en;q=0.8")
            .send(),
    )
    .await
    .map_err(|_| BackendError::protocol("请求 Bing 图片检索超时", Value::Null))??;

    if !resp.status().is_success() {
        return Err(BackendError::protocol(
            format!("图片检索返回 HTTP {}", resp.status().as_u16()),
            Value::Null,
        ));
    }

    let html = resp.text().await?;
    let mut seen = HashSet::new();
    let mut candidates = Vec::new();
    for cap in M_ATTR_RE.captures_iter(&html) {
        let decoded = decode_html_entities(&cap[1]);
        let Ok(parsed) = serde_json::from_str::<Value>(&decoded) else {
            continue;
        };
        let Some(murl) = parsed.get("murl").and_then(Value::as_str) else {
            continue;
        };
        if !murl.starts_with("http://") && !murl.starts_with("https://") {
            continue;
        }
        if !seen.insert(murl.to_string()) {
            continue;
        }
        let title = parsed
            .get("t")
            .and_then(Value::as_str)
            .unwrap_or("灵感参考图")
            .trim()
            .to_string();
        let source_url = parsed
            .get("purl")
            .and_then(Value::as_str)
            .unwrap_or(murl)
            .to_string();
        let fallback_url = parsed
            .get("turl")
            .and_then(Value::as_str)
            .filter(|s| s.starts_with("http://") || s.starts_with("https://"))
            .map(ToString::to_string);
        candidates.push(CandidateImage {
            title: if title.is_empty() { "灵感参考图".to_string() } else { title },
            source_url,
            image_url: murl.to_string(),
            fallback_url,
        });
    }
    Ok(candidates)
}

async fn query_wikimedia_images(
    client: &reqwest::Client,
    query: &str,
    want: usize,
) -> BackendResult<Vec<CandidateImage>> {
    let url = reqwest::Url::parse_with_params(
        "https://commons.wikimedia.org/w/api.php",
        &[
            ("action", "query"),
            ("generator", "search"),
            ("gsrnamespace", "6"),
            ("gsrlimit", &want.max(20).to_string()),
            ("gsrsearch", query),
            ("prop", "imageinfo"),
            ("iiprop", "url|size|mime"),
            ("iiurlwidth", "1280"),
            ("format", "json"),
        ],
    )
    .map_err(|error| BackendError::validation(error.to_string(), Value::Null))?;

    let resp = tokio::time::timeout(
        Duration::from_secs(15),
        client
            .get(url)
            .header(reqwest::header::USER_AGENT, "InfiniteCanvasDesktop/2.6 (InspirationSearch)")
            .send(),
    )
    .await
    .map_err(|_| BackendError::protocol("请求 Wikimedia 图库超时", Value::Null))??;

    if !resp.status().is_success() {
        return Err(BackendError::protocol(
            format!("Wikimedia 图库返回 HTTP {}", resp.status().as_u16()),
            Value::Null,
        ));
    }

    let payload: Value = resp.json().await?;
    let mut candidates = Vec::new();
    if let Some(pages) = payload.pointer("/query/pages").and_then(Value::as_object) {
        for page in pages.values() {
            let title = page
                .get("title")
                .and_then(Value::as_str)
                .unwrap_or("灵感参考图")
                .trim_start_matches("File:")
                .to_string();
            let Some(info) = page.pointer("/imageinfo/0") else {
                continue;
            };
            let mime = info.get("mime").and_then(Value::as_str).unwrap_or("");
            if !matches!(mime, "image/jpeg" | "image/png" | "image/webp") {
                continue;
            }
            let image_url = info
                .get("thumburl")
                .or_else(|| info.get("url"))
                .and_then(Value::as_str)
                .unwrap_or("");
            if image_url.is_empty() {
                continue;
            }
            let source_url = info
                .get("descriptionurl")
                .and_then(Value::as_str)
                .unwrap_or(image_url)
                .to_string();
            candidates.push(CandidateImage {
                title,
                source_url,
                image_url: image_url.to_string(),
                fallback_url: info.get("url").and_then(Value::as_str).map(ToString::to_string),
            });
        }
    }
    Ok(candidates)
}

async fn download_valid_image_bytes(
    client: &reqwest::Client,
    url: &str,
) -> Option<(Vec<u8>, String, u32, u32)> {
    let resp = tokio::time::timeout(
        Duration::from_secs(10),
        client
            .get(url)
            .header(
                reqwest::header::USER_AGENT,
                "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/134.0.0.0 Safari/537.36",
            )
            .header(reqwest::header::ACCEPT, "image/avif,image/webp,image/apng,image/*,*/*;q=0.8")
            .send(),
    )
    .await
    .ok()?
    .ok()?;
    if !resp.status().is_success() {
        return None;
    }
    let bytes = tokio::time::timeout(Duration::from_secs(10), resp.bytes())
        .await
        .ok()?
        .ok()?;
    if bytes.is_empty() || bytes.len() > MAX_IMAGE_BYTES {
        return None;
    }
    let slice = bytes.to_vec();
    let detected = infer::get(&slice)?;
    let mime = detected.mime_type();
    if !matches!(mime, "image/jpeg" | "image/png" | "image/webp") {
        return None;
    }
    let img = image::load_from_memory(&slice).ok()?;
    let width = img.width();
    let height = img.height();
    if width < 220 || height < 160 {
        return None;
    }
    Some((slice, mime.to_string(), width, height))
}

#[tauri::command]
pub async fn desktop_agent_search_images(
    app: AppHandle,
    state: State<'_, BackendState>,
    query: String,
    count: Option<usize>,
) -> CommandResult<InspirationImageSearchResult> {
    if !super::general_settings::is_computer_browser_allowed() {
        return Err(BackendError::validation(
            "已在「设置 → 操作电脑」中关闭「浏览器」权限，当前禁止联网检索参考图。",
            json!({ "capability": "browser" }),
        ))
        .command();
    }
    let trimmed = query.trim().to_string();
    if trimmed.is_empty() {
        return Err(BackendError::validation("搜索关键词不能为空", Value::Null)).command();
    }
    let want = count.unwrap_or(10).clamp(1, 12);
    let client = state.providers.client().clone();

    let mut provider = "Bing 图片".to_string();
    let mut candidates = match query_bing_images(&client, &trimmed, want * 3).await {
        Ok(list) if !list.is_empty() => list,
        _ => {
            provider = "Wikimedia Commons".to_string();
            query_wikimedia_images(&client, &trimmed, want * 3)
                .await
                .unwrap_or_default()
        }
    };

    if candidates.len() < want && provider != "Wikimedia Commons" {
        if let Ok(extra) = query_wikimedia_images(&client, &trimmed, want * 2).await {
            candidates.extend(extra);
        }
    }

    if candidates.is_empty() {
        return Err(BackendError::protocol(
            "未能从公共图源检索到可用参考图，请更换关键词或检查网络代理",
            json!({ "query": trimmed }),
        ))
        .command();
    }

    let data_dir = app
        .path()
        .app_local_data_dir()
        .map_err(|error| BackendError::Conflict(error.to_string()))
        .command()?;
    let batch_dir = data_dir
        .join("desktop-agent")
        .join("inspiration")
        .join(Uuid::new_v4().simple().to_string());
    std::fs::create_dir_all(&batch_dir)
        .map_err(BackendError::from)
        .command()?;

    let total_candidates = candidates.len();
    let attempt_list: Vec<CandidateImage> = candidates.into_iter().take(want * 3).collect();

    let downloaded: Vec<Option<(CandidateImage, Vec<u8>, String, u32, u32)>> =
        stream::iter(attempt_list.into_iter().map(|candidate| {
            let client = client.clone();
            async move {
                if let Some((bytes, mime, w, h)) =
                    download_valid_image_bytes(&client, &candidate.image_url).await
                {
                    return Some((candidate, bytes, mime, w, h));
                }
                if let Some(fallback) = candidate.fallback_url.as_deref()
                    && let Some((bytes, mime, w, h)) =
                        download_valid_image_bytes(&client, fallback).await
                {
                    return Some((candidate, bytes, mime, w, h));
                }
                None
            }
        }))
        .buffer_unordered(6)
        .collect()
        .await;

    let mut images = Vec::new();
    for item in downloaded.into_iter().flatten() {
        if images.len() >= want {
            break;
        }
        let (candidate, bytes, mime_type, width, height) = item;
        let ext = match mime_type.as_str() {
            "image/png" => "png",
            "image/webp" => "webp",
            _ => "jpg",
        };
        let index = images.len() + 1;
        let file_path = batch_dir.join(format!("inspiration-{index:02}.{ext}"));
        if std::fs::write(&file_path, &bytes).is_err() {
            continue;
        }
        images.push(DownloadedInspirationImage {
            title: candidate.title,
            source_url: candidate.source_url,
            image_url: candidate.image_url,
            local_path: file_path.to_string_lossy().into_owned(),
            width,
            height,
            mime_type,
            byte_size: bytes.len(),
        });
    }

    if images.is_empty() {
        return Err(BackendError::protocol(
            "检索到了候选图片链接，但下载校验均未通过（可能受防盗链或网络限制）",
            json!({ "query": trimmed, "totalCandidates": total_candidates }),
        ))
        .command();
    }

    Ok(InspirationImageSearchResult {
        query: trimmed,
        provider,
        output_dir: batch_dir.to_string_lossy().into_owned(),
        total_candidates,
        images,
    })
}

fn parse_fps(rate: &str) -> Option<f64> {
    if let Some((num, den)) = rate.split_once('/') {
        let n: f64 = num.parse().ok()?;
        let d: f64 = den.parse().ok()?;
        if d > 0.0 && n > 0.0 {
            return Some((n / d * 100.0).round() / 100.0);
        }
        return None;
    }
    rate.parse::<f64>().ok().filter(|v| *v > 0.0)
}

async fn resolve_ffmpeg_and_ffprobe(state: &BackendState) -> BackendResult<(PathBuf, Option<PathBuf>)> {
    let ffmpeg = state.composer.ensure_ffmpeg().await?;
    let probe_name = if cfg!(windows) { "ffprobe.exe" } else { "ffprobe" };
    let sibling = ffmpeg.with_file_name(probe_name);
    let ffprobe = if sibling.is_file() { Some(sibling) } else { None };
    Ok((ffmpeg, ffprobe))
}

async fn probe_single_media_file(
    ffmpeg: &Path,
    ffprobe: Option<&Path>,
    raw_path: &str,
) -> ProbedMediaFile {
    let path_buf = PathBuf::from(raw_path);
    let file_name = path_buf
        .file_name()
        .and_then(|v| v.to_str())
        .unwrap_or(raw_path)
        .to_string();
    let byte_size = std::fs::metadata(&path_buf).ok().map(|m| m.len());
    if !path_buf.is_file() {
        return ProbedMediaFile {
            path: raw_path.to_string(),
            file_name,
            ok: false,
            error: Some("文件不存在".to_string()),
            duration_sec: None,
            width: None,
            height: None,
            fps: None,
            video_codec: None,
            audio_codec: None,
            has_audio: false,
            bitrate_kbps: None,
            byte_size,
        };
    }

    if let Some(probe_bin) = ffprobe {
        let mut command = Command::new(probe_bin);
        command.args([
            "-v",
            "quiet",
            "-print_format",
            "json",
            "-show_format",
            "-show_streams",
            raw_path,
        ]);
        configure_command_no_window(&mut command);
        if let Ok(Ok(output)) = tokio::time::timeout(Duration::from_secs(20), command.output()).await
            && output.status.success()
            && let Ok(parsed) = serde_json::from_slice::<Value>(&output.stdout)
        {
            let duration_sec = parsed
                .pointer("/format/duration")
                .and_then(Value::as_str)
                .and_then(|s| s.parse::<f64>().ok());
            let bitrate_kbps = parsed
                .pointer("/format/bit_rate")
                .and_then(Value::as_str)
                .and_then(|s| s.parse::<u64>().ok())
                .map(|bps| bps / 1000);
            let streams = parsed
                .get("streams")
                .and_then(Value::as_array)
                .cloned()
                .unwrap_or_default();
            let video = streams
                .iter()
                .find(|s| s.get("codec_type").and_then(Value::as_str) == Some("video"));
            let audio = streams
                .iter()
                .find(|s| s.get("codec_type").and_then(Value::as_str) == Some("audio"));
            let width = video
                .and_then(|s| s.get("width"))
                .and_then(Value::as_u64)
                .map(|v| v as u32);
            let height = video
                .and_then(|s| s.get("height"))
                .and_then(Value::as_u64)
                .map(|v| v as u32);
            let fps = video
                .and_then(|s| s.get("avg_frame_rate").or_else(|| s.get("r_frame_rate")))
                .and_then(Value::as_str)
                .and_then(parse_fps);
            let video_codec = video
                .and_then(|s| s.get("codec_name"))
                .and_then(Value::as_str)
                .map(ToString::to_string);
            let audio_codec = audio
                .and_then(|s| s.get("codec_name"))
                .and_then(Value::as_str)
                .map(ToString::to_string);

            return ProbedMediaFile {
                path: raw_path.to_string(),
                file_name,
                ok: true,
                error: None,
                duration_sec,
                width,
                height,
                fps,
                video_codec,
                audio_codec,
                has_audio: audio.is_some(),
                bitrate_kbps,
                byte_size,
            };
        }
    }

    // Fallback: `ffmpeg -i <path>`
    let mut command = Command::new(ffmpeg);
    command.args(["-hide_banner", "-i", raw_path]);
    configure_command_no_window(&mut command);
    match tokio::time::timeout(Duration::from_secs(20), command.output()).await {
        Ok(Ok(output)) => {
            let stderr = String::from_utf8_lossy(&output.stderr);
            static DUR_RE: LazyLock<Regex> = LazyLock::new(|| {
                Regex::new(r"Duration:\s*(\d+):(\d+):(\d+(?:\.\d+)?)").expect("valid dur regex")
            });
            static DIM_RE: LazyLock<Regex> =
                LazyLock::new(|| Regex::new(r"Video:.*?,\s*(\d{2,5})x(\d{2,5})").expect("valid dim regex"));
            let duration_sec = DUR_RE.captures(&stderr).and_then(|c| {
                let h: f64 = c[1].parse().ok()?;
                let m: f64 = c[2].parse().ok()?;
                let s: f64 = c[3].parse().ok()?;
                Some(h * 3600.0 + m * 60.0 + s)
            });
            let (width, height) = DIM_RE
                .captures(&stderr)
                .and_then(|c| Some((c[1].parse::<u32>().ok()?, c[2].parse::<u32>().ok()?)))
                .map(|(w, h)| (Some(w), Some(h)))
                .unwrap_or((None, None));
            let has_audio = stderr.contains("Audio:");
            ProbedMediaFile {
                path: raw_path.to_string(),
                file_name,
                ok: duration_sec.is_some() || width.is_some() || has_audio,
                error: None,
                duration_sec,
                width,
                height,
                fps: None,
                video_codec: None,
                audio_codec: None,
                has_audio,
                bitrate_kbps: None,
                byte_size,
            }
        }
        _ => ProbedMediaFile {
            path: raw_path.to_string(),
            file_name,
            ok: false,
            error: Some("FFmpeg 探测超时或失败".to_string()),
            duration_sec: None,
            width: None,
            height: None,
            fps: None,
            video_codec: None,
            audio_codec: None,
            has_audio: false,
            bitrate_kbps: None,
            byte_size,
        },
    }
}

#[tauri::command]
pub async fn desktop_agent_probe_media(
    state: State<'_, BackendState>,
    paths: Vec<String>,
) -> CommandResult<Vec<ProbedMediaFile>> {
    ensure_computer_capability(
        super::general_settings::is_computer_local_files_allowed(),
        "读取本地文件与目录",
    )
    .command()?;
    if paths.is_empty() {
        return Ok(Vec::new());
    }
    let (ffmpeg, ffprobe) = resolve_ffmpeg_and_ffprobe(&state).await.command()?;
    let mut probed = Vec::with_capacity(paths.len());
    for path in paths.into_iter().take(24) {
        probed.push(probe_single_media_file(&ffmpeg, ffprobe.as_deref(), path.trim()).await);
    }
    Ok(probed)
}

#[tauri::command]
pub async fn desktop_agent_run_ffmpeg(
    app: AppHandle,
    state: State<'_, BackendState>,
    args: Vec<String>,
    output_paths: Vec<String>,
) -> CommandResult<FfmpegRunResult> {
    ensure_computer_capability(
        super::general_settings::is_computer_local_files_allowed(),
        "读取本地文件与目录",
    )
    .command()?;
    if args.is_empty() {
        return Err(BackendError::validation("FFmpeg 参数列表不能为空", Value::Null)).command();
    }
    let (ffmpeg, ffprobe) = resolve_ffmpeg_and_ffprobe(&state).await.command()?;

    let base_downloads = app
        .path()
        .download_dir()
        .or_else(|_| app.path().app_local_data_dir())
        .map_err(|error| BackendError::Conflict(error.to_string()))
        .command()?;
    let stamp = chrono::Local::now().format("%Y%m%d-%H%M%S").to_string();
    let output_dir = base_downloads
        .join("无限画布")
        .join("Agent剪辑")
        .join(format!("{stamp}-{}", &Uuid::new_v4().simple().to_string()[..6]));
    std::fs::create_dir_all(&output_dir)
        .map_err(BackendError::from)
        .command()?;
    let output_dir_str = output_dir.to_string_lossy().into_owned();

    let replace_vars = |raw: &str| raw.replace("{outputDir}", &output_dir_str);
    let mut resolved_args: Vec<String> = args.into_iter().map(|arg| replace_vars(&arg)).collect();
    if !resolved_args.iter().any(|arg| arg == "-y" || arg == "-n") {
        resolved_args.insert(0, "-y".to_string());
    }

    let mut resolved_outputs: Vec<String> = output_paths
        .into_iter()
        .map(|p| {
            let expanded = replace_vars(p.trim());
            let path = PathBuf::from(&expanded);
            if path.is_absolute() {
                expanded
            } else {
                output_dir.join(path).to_string_lossy().into_owned()
            }
        })
        .collect();

    // Ensure parent directories exist for declared outputs
    for out in &resolved_outputs {
        if let Some(parent) = Path::new(out).parent() {
            let _ = std::fs::create_dir_all(parent);
        }
    }

    let mut command = Command::new(&ffmpeg);
    command.args(&resolved_args);
    configure_command_no_window(&mut command);

    let output = tokio::time::timeout(Duration::from_secs(300), command.output())
        .await
        .map_err(|_| BackendError::protocol("FFmpeg 处理超时（超过 300 秒）", Value::Null))
        .command()?
        .map_err(BackendError::from)
        .command()?;

    let exit_code = output.status.code().unwrap_or(-1);
    let stderr_tail = truncate_utf8_tail(&output.stderr, 4096);

    // If caller didn't explicitly declare output_paths, discover created files inside output_dir
    if resolved_outputs.is_empty()
        && let Ok(read_dir) = std::fs::read_dir(&output_dir)
    {
        for entry in read_dir.flatten() {
            if entry.path().is_file() {
                resolved_outputs.push(entry.path().to_string_lossy().into_owned());
            }
        }
    }

    let existing_outputs: Vec<String> = resolved_outputs
        .into_iter()
        .filter(|path| Path::new(path).is_file())
        .collect();

    let mut probed_outputs = Vec::with_capacity(existing_outputs.len());
    for out in &existing_outputs {
        probed_outputs.push(probe_single_media_file(&ffmpeg, ffprobe.as_deref(), out).await);
    }

    Ok(FfmpegRunResult {
        ok: output.status.success(),
        exit_code,
        output_dir: output_dir_str,
        resolved_args,
        output_paths: existing_outputs,
        probed_outputs,
        stderr_tail,
    })
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct RunLocalCommandRequest {
    pub program: String,
    #[serde(default)]
    pub args: Vec<String>,
    pub cwd: Option<String>,
    pub timeout_sec: Option<u64>,
}

#[tauri::command]
pub async fn desktop_agent_run_command(
    request: RunLocalCommandRequest,
) -> CommandResult<LocalCommandResult> {
    ensure_computer_capability(
        super::general_settings::is_computer_shell_command_allowed(),
        "执行本机命令行",
    )
    .command()?;
    let program = request.program.trim();
    if program.is_empty() {
        return Err(BackendError::validation("命令程序名不能为空", Value::Null)).command();
    }
    let timeout = Duration::from_secs(request.timeout_sec.unwrap_or(60).clamp(5, 180));

    let fallback_local = (!Path::new(program).is_absolute()
        && find_program_in_path(program).is_none())
        .then(|| {
            find_user_local_cli(program).or_else(|| {
                program
                    .eq_ignore_ascii_case("blender")
                    .then(|| find_blender_executable().map(|(path, _)| path))
                    .flatten()
            })
        })
        .flatten();
    let mut command = if let Some(ref resolved) = fallback_local {
        let mut cmd = Command::new(resolved);
        cmd.args(&request.args);
        cmd
    } else if cfg!(windows) {
        let lower = program.to_ascii_lowercase();
        let needs_cmd_shim = !Path::new(program).is_absolute()
            && !lower.ends_with(".exe")
            && matches!(
                lower.as_str(),
                "npm" | "npx" | "pnpm" | "yarn" | "lark-cli" | "gh" | "opencli" | "bun" | "node" | "python" | "where"
            );
        if needs_cmd_shim {
            let mut cmd = Command::new("cmd");
            cmd.arg("/C").arg(program).args(&request.args);
            cmd
        } else {
            let mut cmd = Command::new(program);
            cmd.args(&request.args);
            cmd
        }
    } else {
        let mut cmd = Command::new(program);
        cmd.args(&request.args);
        cmd
    };

    if let Some(cwd) = request.cwd.as_deref().map(str::trim).filter(|s| !s.is_empty()) {
        command.current_dir(cwd);
    }
    configure_command_no_window(&mut command);

    match tokio::time::timeout(timeout, command.output()).await {
        Ok(Ok(output)) => {
            let exit_code = output.status.code().unwrap_or(-1);
            if !output.status.success() {
                tauri_plugin_log::log::warn!(
                    "[desktop-agent] 本机命令非零退出: program={program}, exit_code={exit_code}"
                );
            }
            Ok(LocalCommandResult {
                ok: output.status.success(),
                exit_code,
                stdout: truncate_utf8_head(&output.stdout, MAX_COMMAND_OUTPUT_BYTES),
                stderr: truncate_utf8_head(&output.stderr, MAX_COMMAND_OUTPUT_BYTES),
                timed_out: false,
            })
        }
        Ok(Err(error)) => {
            tauri_plugin_log::log::warn!(
                "[desktop-agent] 启动本机命令失败: program={program}, error={error}"
            );
            Err(BackendError::protocol(
                format!("无法启动命令「{program}」：{error}"),
                json!({ "program": program }),
            ))
            .command()
        }
        Err(_) => {
            tauri_plugin_log::log::warn!(
                "[desktop-agent] 本机命令执行超时: program={program}, timeout={}s",
                timeout.as_secs()
            );
            Ok(LocalCommandResult {
                ok: false,
                exit_code: -1,
                stdout: String::new(),
                stderr: format!("命令执行超时（超过 {} 秒）", timeout.as_secs()),
                timed_out: true,
            })
        }
    }
}

#[tauri::command]
pub async fn desktop_agent_install_cli(selector: String) -> CommandResult<LocalCommandResult> {
    let build_command = || -> BackendResult<Command> {
        let resolve_npm = || {
            find_program_in_path("npm")
                .or_else(|| find_user_local_cli("npm"))
                .ok_or_else(|| {
                    BackendError::validation(
                        "本机未检测到 npm，请先安装 Node.js（LTS）后再点击安装",
                        json!({ "selector": selector }),
                    )
                })
        };
        let make_npm_cmd = |pkg: &str| -> BackendResult<Command> {
            let npm_path = resolve_npm()?;
            if cfg!(windows) {
                let mut cmd = Command::new("cmd");
                cmd.arg("/C").arg(npm_path).args(["install", "-g", pkg]);
                Ok(cmd)
            } else {
                let mut cmd = Command::new(npm_path);
                cmd.args(["install", "-g", pkg]);
                Ok(cmd)
            }
        };
        match selector.trim() {
            "github@public" => {
                #[cfg(windows)]
                {
                    let winget = find_program_in_path("winget").ok_or_else(|| {
                        BackendError::validation(
                            "本机未检测到 winget，请点击「官网下载」手动安装 GitHub CLI",
                            json!({ "selector": selector }),
                        )
                    })?;
                    let mut cmd = Command::new(winget);
                    cmd.args([
                        "install",
                        "--id",
                        "GitHub.cli",
                        "-e",
                        "--accept-source-agreements",
                        "--accept-package-agreements",
                    ]);
                    Ok(cmd)
                }
                #[cfg(target_os = "macos")]
                {
                    let brew = find_program_in_path("brew")
                        .or_else(|| find_user_local_cli("brew"))
                        .ok_or_else(|| {
                            BackendError::validation(
                                "本机未检测到 Homebrew，请点击「官网下载」手动安装 GitHub CLI",
                                json!({ "selector": selector }),
                            )
                        })?;
                    let mut cmd = Command::new(brew);
                    cmd.args(["install", "gh"]);
                    Ok(cmd)
                }
                #[cfg(not(any(windows, target_os = "macos")))]
                {
                    Err(BackendError::validation(
                        "当前系统请点击「官网下载」或使用系统包管理器安装 GitHub CLI",
                        json!({ "selector": selector }),
                    ))
                }
            }
            "feishu@public" => make_npm_cmd("@larksuite/cli"),
            "opencli@public" => make_npm_cmd("@jackwener/opencli"),
            _ => Err(BackendError::validation(
                "该插件暂不支持一键命令行安装，请点击官方链接手动安装",
                json!({ "selector": selector }),
            )),
        }
    };

    let mut command = build_command().command()?;
    configure_command_no_window(&mut command);
    let timeout = Duration::from_secs(180);
    match tokio::time::timeout(timeout, command.output()).await {
        Ok(Ok(output)) => Ok(LocalCommandResult {
            ok: output.status.success(),
            exit_code: output.status.code().unwrap_or(-1),
            stdout: truncate_utf8_head(&output.stdout, MAX_COMMAND_OUTPUT_BYTES),
            stderr: truncate_utf8_head(&output.stderr, MAX_COMMAND_OUTPUT_BYTES),
            timed_out: false,
        }),
        Ok(Err(error)) => Err(BackendError::protocol(
            format!("无法启动安装命令：{error}"),
            json!({ "selector": selector }),
        ))
        .command(),
        Err(_) => Ok(LocalCommandResult {
            ok: false,
            exit_code: -1,
            stdout: String::new(),
            stderr: format!("安装超时（超过 {} 秒），请检查网络或手动执行安装命令", timeout.as_secs()),
            timed_out: true,
        }),
    }
}

#[tauri::command]
pub async fn desktop_agent_open_external(
    app: AppHandle,
    target: String,
    agent_initiated: Option<bool>,
) -> CommandResult<String> {
    let trimmed = target.trim();
    if trimmed.is_empty() {
        return Err(BackendError::validation("目标地址或路径不能为空", Value::Null)).command();
    }
    let is_http = trimmed.starts_with("http://") || trimmed.starts_with("https://");
    let is_local = Path::new(trimmed).exists();
    // Agent 发起的外部打开或任何本地程序/路径打开，都受「操作电脑」权限开关约束；
    // 用户在界面手动点击官网文档链接（agent_initiated != Some(true) 且为 http(s)）保持放行。
    if agent_initiated.unwrap_or(false) && is_http && !super::general_settings::is_computer_browser_allowed() {
        return Err(BackendError::validation(
            "已在「设置 → 操作电脑」中关闭「浏览器」权限，当前禁止打开外部网页。",
            json!({ "capability": "browser" }),
        ))
        .command();
    }
    if agent_initiated.unwrap_or(false) || !is_http {
        ensure_computer_capability(
            super::general_settings::is_computer_open_external_allowed(),
            "启动外部应用与链接",
        )
        .command()?;
    }
    if !is_http && !is_local {
        return Err(BackendError::validation(
            "只允许打开有效的 http(s) 链接或已存在的本地文件/程序",
            json!({ "target": trimmed }),
        ))
        .command();
    }
    use tauri_plugin_opener::OpenerExt as _;
    if is_http {
        app.opener()
            .open_url(trimmed, None::<&str>)
            .map_err(|error| BackendError::protocol(format!("打开链接失败：{error}"), Value::Null))
            .command()?;
    } else {
        app.opener()
            .open_path(trimmed, None::<&str>)
            .map_err(|error| BackendError::protocol(format!("打开本地目标失败：{error}"), Value::Null))
            .command()?;
    }
    Ok(trimmed.to_string())
}

// ============================================================================
// 扩展本地工具（对齐 LibTV libtv-desktop-local 14 工具与 SQLite 7 表内核）
// ============================================================================

#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ApplyPatchHunk {
    pub target: String,
    pub replacement: String,
    pub replace_all: Option<bool>,
}

#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ApplyPatchRequest {
    pub path: String,
    pub mode: Option<String>,
    pub content: Option<String>,
    pub hunks: Option<Vec<ApplyPatchHunk>>,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ApplyPatchResult {
    pub path: String,
    pub bytes_written: usize,
    pub applied_hunks: usize,
    pub sha256: String,
}

#[tauri::command]
pub async fn desktop_agent_apply_patch(
    request: ApplyPatchRequest,
) -> CommandResult<ApplyPatchResult> {
    ensure_computer_capability(
        super::general_settings::is_computer_local_files_allowed(),
        "写入或修补本地文件",
    )
    .command()?;

    let raw_path = request.path.trim();
    if raw_path.is_empty() {
        return Err(BackendError::validation("目标文件路径不能为空", Value::Null)).command();
    }
    let path = PathBuf::from(raw_path);
    if !path.is_absolute() {
        return Err(BackendError::validation(
            "apply_patch 必须使用绝对文件路径",
            json!({ "path": raw_path }),
        ))
        .command();
    }
    let normalized_lower = raw_path.replace('\\', "/").to_lowercase();
    for forbidden in ["/windows/system32", "c:/windows/", "/system/", "/etc/", "/usr/bin"] {
        if normalized_lower.contains(forbidden) {
            return Err(BackendError::validation(
                "禁止修改系统核心目录中的文件",
                json!({ "path": raw_path }),
            ))
            .command();
        }
    }

    let mode = request.mode.as_deref().unwrap_or("patch");
    let (next_content, applied_hunks) = match mode {
        "create" | "overwrite" => {
            if mode == "create" && path.exists() {
                return Err(BackendError::Conflict(format!("文件已存在：{raw_path}"))).command();
            }
            let content = request.content.unwrap_or_default();
            (content, 1usize)
        }
        _ => {
            let existing = std::fs::read_to_string(&path)
                .map_err(|error| {
                    BackendError::validation(
                        format!("读取待修补文件失败：{error}"),
                        json!({ "path": raw_path }),
                    )
                })
                .command()?;
            let hunks = request.hunks.unwrap_or_default();
            if hunks.is_empty() {
                return Err(BackendError::validation("patch 模式至少需要 1 个替换块", Value::Null))
                    .command();
            }
            let mut updated = existing;
            let mut count = 0usize;
            for hunk in hunks {
                if hunk.target.is_empty() || !updated.contains(&hunk.target) {
                    return Err(BackendError::Conflict(format!(
                        "目标文本未在文件中匹配：{}",
                        hunk.target.chars().take(80).collect::<String>()
                    )))
                    .command();
                }
                if hunk.replace_all.unwrap_or(false) {
                    updated = updated.replace(&hunk.target, &hunk.replacement);
                } else {
                    updated = updated.replacen(&hunk.target, &hunk.replacement, 1);
                }
                count += 1;
            }
            (updated, count)
        }
    };

    if let Some(parent) = path.parent() {
        std::fs::create_dir_all(parent)
            .map_err(BackendError::from)
            .command()?;
    }
    let tmp_path = path.with_extension(format!("tmp-{}", &Uuid::new_v4().simple().to_string()[..8]));
    std::fs::write(&tmp_path, next_content.as_bytes())
        .map_err(BackendError::from)
        .command()?;
    std::fs::rename(&tmp_path, &path)
        .or_else(|_| {
            let res = std::fs::write(&path, next_content.as_bytes());
            let _ = std::fs::remove_file(&tmp_path);
            res
        })
        .map_err(BackendError::from)
        .command()?;

    use sha2::{Digest as _, Sha256};
    let mut hasher = Sha256::new();
    hasher.update(next_content.as_bytes());
    let digest = hex::encode(hasher.finalize());

    Ok(ApplyPatchResult {
        path: path.to_string_lossy().into_owned(),
        bytes_written: next_content.len(),
        applied_hunks,
        sha256: digest,
    })
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct DetectedSceneCut {
    pub index: usize,
    pub timestamp_sec: f64,
    pub frame_path: String,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct DetectScenesResult {
    pub video_path: String,
    pub output_dir: String,
    pub threshold: f64,
    pub scenes: Vec<DetectedSceneCut>,
}

#[tauri::command]
pub async fn desktop_agent_detect_scenes(
    app: AppHandle,
    state: State<'_, BackendState>,
    video_path: String,
    threshold: Option<f64>,
    max_frames: Option<usize>,
) -> CommandResult<DetectScenesResult> {
    ensure_computer_capability(
        super::general_settings::is_computer_local_files_allowed(),
        "分析本地视频镜头",
    )
    .command()?;

    let trimmed = video_path.trim();
    if trimmed.is_empty() || !Path::new(trimmed).is_file() {
        return Err(BackendError::validation("视频文件不存在", json!({ "videoPath": trimmed })))
            .command();
    }
    let (ffmpeg, _) = resolve_ffmpeg_and_ffprobe(&state).await.command()?;
    let scene_threshold = threshold.unwrap_or(0.32).clamp(0.05, 0.95);
    let limit = max_frames.unwrap_or(16).clamp(1, 48);

    let base_dir = app
        .path()
        .app_local_data_dir()
        .or_else(|_| app.path().download_dir())
        .map_err(|error| BackendError::Conflict(error.to_string()))
        .command()?;
    let output_dir = base_dir
        .join("agent-scenes")
        .join(format!("scene-{}", &Uuid::new_v4().simple().to_string()[..8]));
    std::fs::create_dir_all(&output_dir)
        .map_err(BackendError::from)
        .command()?;

    let pattern = output_dir.join("scene_%03d.jpg");
    let filter = format!("select='eq(n,0)+gt(scene,{scene_threshold:.3})',showinfo");
    let mut command = Command::new(&ffmpeg);
    command.args([
        "-hide_banner",
        "-y",
        "-i",
        trimmed,
        "-vf",
        &filter,
        "-vsync",
        "vfr",
        "-frames:v",
        &limit.to_string(),
        "-q:v",
        "3",
        &pattern.to_string_lossy(),
    ]);
    configure_command_no_window(&mut command);

    let output = tokio::time::timeout(Duration::from_secs(180), command.output())
        .await
        .map_err(|_| BackendError::protocol("视频镜头检测超时（超过 180 秒）", Value::Null))
        .command()?
        .map_err(|error| BackendError::protocol(format!("启动 FFmpeg 镜头检测失败：{error}"), Value::Null))
        .command()?;

    let stderr = String::from_utf8_lossy(&output.stderr);
    static PTS_TIME_RE: LazyLock<Regex> =
        LazyLock::new(|| Regex::new(r"pts_time:([0-9]+(?:\.[0-9]+)?)").expect("valid pts regex"));
    let timestamps: Vec<f64> = PTS_TIME_RE
        .captures_iter(&stderr)
        .filter_map(|cap| cap.get(1)?.as_str().parse::<f64>().ok())
        .collect();

    let mut frames: Vec<PathBuf> = std::fs::read_dir(&output_dir)
        .map_err(BackendError::from)
        .command()?
        .filter_map(|entry| entry.ok().map(|e| e.path()))
        .filter(|p| p.is_file())
        .collect();
    frames.sort();

    let scenes = frames
        .into_iter()
        .enumerate()
        .map(|(idx, frame)| DetectedSceneCut {
            index: idx + 1,
            timestamp_sec: timestamps.get(idx).copied().unwrap_or(0.0),
            frame_path: frame.to_string_lossy().into_owned(),
        })
        .collect();

    Ok(DetectScenesResult {
        video_path: trimmed.to_string(),
        output_dir: output_dir.to_string_lossy().into_owned(),
        threshold: scene_threshold,
        scenes,
    })
}

#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct SubtitleCueInput {
    pub start_sec: f64,
    pub end_sec: f64,
    pub text: String,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct AddSubtitleResult {
    pub output_path: String,
    pub srt_path: String,
    pub cue_count: usize,
}

fn format_srt_timestamp(sec: f64) -> String {
    let clamped = sec.max(0.0);
    let total_ms = (clamped * 1000.0).round() as u64;
    let ms = total_ms % 1000;
    let total_sec = total_ms / 1000;
    let s = total_sec % 60;
    let m = (total_sec / 60) % 60;
    let h = total_sec / 3600;
    format!("{h:02}:{m:02}:{s:02},{ms:03}")
}

#[tauri::command]
pub async fn desktop_agent_add_subtitle(
    app: AppHandle,
    state: State<'_, BackendState>,
    video_path: String,
    cues: Vec<SubtitleCueInput>,
    srt_path: Option<String>,
) -> CommandResult<AddSubtitleResult> {
    ensure_computer_capability(
        super::general_settings::is_computer_local_files_allowed(),
        "为本地视频叠加字幕",
    )
    .command()?;

    let trimmed = video_path.trim();
    if trimmed.is_empty() || !Path::new(trimmed).is_file() {
        return Err(BackendError::validation("源视频文件不存在", json!({ "videoPath": trimmed })))
            .command();
    }
    let (ffmpeg, _) = resolve_ffmpeg_and_ffprobe(&state).await.command()?;
    let base_downloads = app
        .path()
        .download_dir()
        .or_else(|_| app.path().app_local_data_dir())
        .map_err(|error| BackendError::Conflict(error.to_string()))
        .command()?;
    let stamp = chrono::Local::now().format("%Y%m%d-%H%M%S").to_string();
    let out_dir = base_downloads
        .join("无限画布")
        .join("Agent字幕")
        .join(format!("{stamp}-{}", &Uuid::new_v4().simple().to_string()[..6]));
    std::fs::create_dir_all(&out_dir)
        .map_err(BackendError::from)
        .command()?;

    let (resolved_srt, cue_count) = if let Some(existing) = srt_path.as_deref().map(str::trim).filter(|s| !s.is_empty()) {
        if !Path::new(existing).is_file() {
            return Err(BackendError::validation("字幕文件不存在", json!({ "srtPath": existing })))
                .command();
        }
        (PathBuf::from(existing), cues.len())
    } else {
        if cues.is_empty() {
            return Err(BackendError::validation("字幕条目与 srtPath 不能同时为空", Value::Null))
                .command();
        }
        let mut srt_body = String::new();
        for (index, cue) in cues.iter().enumerate() {
            srt_body.push_str(&format!(
                "{}\n{} --> {}\n{}\n\n",
                index + 1,
                format_srt_timestamp(cue.start_sec),
                format_srt_timestamp(cue.end_sec.max(cue.start_sec + 0.2)),
                cue.text.trim()
            ));
        }
        let generated_srt = out_dir.join("subtitles.srt");
        std::fs::write(&generated_srt, srt_body.as_bytes())
            .map_err(BackendError::from)
            .command()?;
        (generated_srt, cues.len())
    };

    let output_path = out_dir.join("subtitled.mp4");
    let escaped_srt = resolved_srt
        .to_string_lossy()
        .replace('\\', "/")
        .replace(':', "\\:")
        .replace('\'', "\\'");
    let vf = format!("subtitles='{escaped_srt}':force_style='FontSize=20,Outline=1'");

    let mut command = Command::new(&ffmpeg);
    command.args([
        "-hide_banner",
        "-y",
        "-i",
        trimmed,
        "-vf",
        &vf,
        "-c:a",
        "copy",
        &output_path.to_string_lossy(),
    ]);
    configure_command_no_window(&mut command);
    let output = tokio::time::timeout(Duration::from_secs(300), command.output())
        .await
        .map_err(|_| BackendError::protocol("字幕烧录超时（超过 300 秒）", Value::Null))
        .command()?
        .map_err(|error| BackendError::protocol(format!("启动 FFmpeg 字幕烧录失败：{error}"), Value::Null))
        .command()?;
    if !output.status.success() {
        return Err(BackendError::protocol(
            format!("FFmpeg 字幕烧录失败：{}", truncate_utf8_tail(&output.stderr, 1200)),
            Value::Null,
        ))
        .command();
    }

    Ok(AddSubtitleResult {
        output_path: output_path.to_string_lossy().into_owned(),
        srt_path: resolved_srt.to_string_lossy().into_owned(),
        cue_count,
    })
}

#[tauri::command]
pub async fn desktop_agent_session_list(
    state: State<'_, BackendState>,
    canvas_id: String,
) -> CommandResult<Vec<super::storage::AgentSessionRecord>> {
    state.storage.list_agent_sessions(&canvas_id).command()
}

#[tauri::command]
pub async fn desktop_agent_session_upsert(
    state: State<'_, BackendState>,
    input: super::storage::AgentSessionUpsertInput,
) -> CommandResult<super::storage::AgentSessionRecord> {
    state.storage.upsert_agent_session(input).command()
}

#[tauri::command]
pub async fn desktop_agent_session_delete(
    state: State<'_, BackendState>,
    session_id: String,
) -> CommandResult<bool> {
    state.storage.delete_agent_session(&session_id).command()
}

#[tauri::command]
pub async fn desktop_agent_message_append(
    state: State<'_, BackendState>,
    input: super::storage::AgentMessageAppendInput,
) -> CommandResult<super::storage::AgentMessageRecord> {
    state.storage.append_agent_message(input).command()
}

#[tauri::command]
pub async fn desktop_agent_message_list(
    state: State<'_, BackendState>,
    session_id: String,
    after_seq: Option<i64>,
) -> CommandResult<Vec<super::storage::AgentMessageRecord>> {
    state.storage.list_agent_messages(&session_id, after_seq).command()
}

#[tauri::command]
pub async fn desktop_agent_queue_list(
    state: State<'_, BackendState>,
    session_id: String,
) -> CommandResult<Vec<super::storage::AgentQueuedCommandRecord>> {
    state.storage.list_agent_command_queue(&session_id).command()
}

#[tauri::command]
pub async fn desktop_agent_queue_stage(
    state: State<'_, BackendState>,
    input: super::storage::AgentQueueStageInput,
) -> CommandResult<super::storage::AgentQueuedCommandRecord> {
    state.storage.stage_agent_queued_command(input).command()
}

#[tauri::command]
pub async fn desktop_agent_queue_operate(
    state: State<'_, BackendState>,
    input: super::storage::AgentQueueOperateInput,
) -> CommandResult<bool> {
    state.storage.operate_agent_queued_command(input).command()
}

#[tauri::command]
pub async fn desktop_agent_session_compact(
    state: State<'_, BackendState>,
    session_id: String,
    canvas_id: Option<String>,
    summary_text: String,
    keep_recent: Option<usize>,
) -> CommandResult<super::storage::AgentCompactionResult> {
    state
        .storage
        .compact_agent_session(&session_id, canvas_id.as_deref(), &summary_text, keep_recent.unwrap_or(6))
        .command()
}

#[tauri::command]
pub async fn desktop_agent_permission_get(
    state: State<'_, BackendState>,
    canvas_id: String,
) -> CommandResult<super::storage::AgentProjectPermissionRecord> {
    state.storage.get_agent_project_permission(&canvas_id).command()
}

#[tauri::command]
pub async fn desktop_agent_permission_set(
    state: State<'_, BackendState>,
    input: super::storage::AgentProjectPermissionUpdate,
) -> CommandResult<super::storage::AgentProjectPermissionRecord> {
    state.storage.set_agent_project_permission(input).command()
}

#[tauri::command]
pub async fn desktop_agent_acp_append(
    state: State<'_, BackendState>,
    input: super::storage::AgentAcpEventInput,
) -> CommandResult<super::storage::AgentAcpEventRecord> {
    state.storage.record_agent_acp_event(input).command()
}
