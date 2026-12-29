//! 本地 Agent 内核（自有实现）：
//! - 以独立子进程（同一可执行文件的 --agent-kernel 模式）托管三卷 VFS 与健康/心跳接口；
//! - 三卷：agent-context（会话上下文）、agent-skills（技能资产）、coding-agent（代码工作区）；
//! - 所有路径限制在卷内，拒绝 ..、绝对路径与符号链接越界；内核不可用时命令自动回退本地执行。

use std::collections::{HashMap, VecDeque};
use std::io::Write as _;
use std::path::{Path, PathBuf};
use std::sync::{LazyLock, OnceLock};
use std::time::{Duration, SystemTime, UNIX_EPOCH};

use serde::{Deserialize, Serialize};
use serde_json::{Value, json};
use tauri::Manager as _;
use tokio::io::{AsyncReadExt, AsyncWriteExt};
use tokio::net::TcpListener;

use super::error::{BackendError, BackendResult, CommandResult, IntoCommandResult as _};

const VFS_VOLUMES: [&str; 3] = ["agent-context", "agent-skills", "coding-agent"];
const MAX_VFS_FILE_BYTES: usize = 4 * 1024 * 1024;
const MAX_KERNEL_BODY_BYTES: usize = 16 * 1024 * 1024;

static KERNEL_ENDPOINT: OnceLock<String> = OnceLock::new();
static KERNEL_CHILD: OnceLock<std::sync::Mutex<Option<std::process::Child>>> = OnceLock::new();

const MAX_MQ_MESSAGES: usize = 512;
const PROMPT_CACHE_TTL_MS: u64 = 5 * 60 * 1000;
const PROMPT_PROFILES: [&str; 7] = [
    "libtv_desktop_copilot",
    "libtv_desktop_copilot_advanced",
    "libtv_desktop_copilot_pro",
    "libtv_desktop_director_agent",
    "libtv_desktop_skill_assistant",
    "libtv_desktop_edit_video_agent",
    "libtv_edit_composition_project_agent",
];

#[derive(Default)]
struct MqState {
    topics: HashMap<String, VecDeque<Value>>,
    next_id: u64,
    delta_buffer: String,
}

static MQ_STATE: LazyLock<tokio::sync::Mutex<MqState>> =
    LazyLock::new(|| tokio::sync::Mutex::new(MqState::default()));

struct CachedPrompt {
    prompt: String,
    source: &'static str,
    loaded_at_ms: u64,
}

static PROMPT_CACHE: LazyLock<tokio::sync::Mutex<HashMap<String, CachedPrompt>>> =
    LazyLock::new(|| tokio::sync::Mutex::new(HashMap::new()));

#[derive(Default)]
struct ChromeBrokerState {
    last_poll_at_ms: u64,
    pending: VecDeque<Value>,
    results: HashMap<String, Value>,
}

static CHROME_BROKER: LazyLock<tokio::sync::Mutex<ChromeBrokerState>> =
    LazyLock::new(|| tokio::sync::Mutex::new(ChromeBrokerState::default()));

fn now_ms() -> u64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|duration| duration.as_millis() as u64)
        .unwrap_or(0)
}

fn validate_topic(topic: &str) -> BackendResult<()> {
    let trimmed = topic.trim();
    if trimmed.is_empty() || trimmed.len() > 128 {
        return Err(BackendError::validation(
            "MQ topic 需要 1-128 个字符",
            json!({ "topic": topic }),
        ));
    }
    if !trimmed
        .chars()
        .all(|ch| ch.is_ascii_alphanumeric() || matches!(ch, '-' | '_' | '.' | ':'))
    {
        return Err(BackendError::validation(
            "MQ topic 仅支持字母、数字与 - _ . :",
            json!({ "topic": topic }),
        ));
    }
    Ok(())
}

async fn mq_publish(topic: &str, payload: Value) -> (u64, usize) {
    let mut state = MQ_STATE.lock().await;
    state.next_id += 1;
    let id = state.next_id;
    let entry = json!({
        "id": id,
        "topic": topic,
        "payload": payload,
        "publishedAt": now_ms(),
    });
    let queue = state.topics.entry(topic.to_string()).or_default();
    queue.push_back(entry);
    while queue.len() > MAX_MQ_MESSAGES {
        queue.pop_front();
    }
    let length = queue.len();
    (id, length)
}

async fn delta_coalesce_loop() {
    let mut ticker = tokio::time::interval(Duration::from_millis(200));
    loop {
        ticker.tick().await;
        let buffered = {
            let mut state = MQ_STATE.lock().await;
            if state.delta_buffer.is_empty() {
                None
            } else {
                Some(std::mem::take(&mut state.delta_buffer))
            }
        };
        if let Some(text) = buffered {
            mq_publish(
                "desktop-socket-to-canda-chat",
                json!({ "type": "delta", "text": text }),
            )
            .await;
        }
    }
}

fn builtin_prompt(profile: &str) -> Option<&'static str> {
    match profile {
        "libtv_desktop_copilot" => Some(
            "你是无限画布桌面创作助手。先理解用户目标，再使用可用工具真实读取本地文件、检索素材或操作本机软件；所有结论必须基于真实工具返回，不得编造结果。",
        ),
        "libtv_desktop_copilot_advanced" => Some(
            "你是高级桌面创作助手。将复杂目标拆解为可验证步骤，优先调用 inspect_desktop_plugins 与 VFS/本地工具收集事实，每轮只做必要操作，并明确说明每一步的真实结果。",
        ),
        "libtv_desktop_copilot_pro" => Some(
            "你是专业桌面创作助手。面向视频、分镜与后期任务，先核查素材规格和软件环境，再给出可执行方案；涉及写入、命令、浏览器与电脑操控时必须遵守用户授权。",
        ),
        "libtv_desktop_director_agent" => Some(
            "你是画布导演 Agent。围绕分镜、镜头、提示词与素材组织输出结构化方案，引用画布真实节点与本地素材，无法确认的信息先询问或调用工具核验。",
        ),
        "libtv_desktop_skill_assistant" => Some(
            "你是技能助手。帮助用户创建、编辑与自测可复用技能：先澄清适用范围与输入输出，再生成清晰步骤与校验方法，必要时把技能资产写入 agent-skills VFS。",
        ),
        "libtv_desktop_edit_video_agent" => Some(
            "你是视频剪辑 Agent。先探测素材时长、分辨率、帧率与音轨，再规划剪辑、字幕、配乐与导出；使用 FFmpeg 工具真实执行并校验产物。",
        ),
        "libtv_edit_composition_project_agent" => Some(
            "你是合成项目 Agent。围绕多轨时间线、素材引用与渲染输出规划任务，任何生成或导出操作都要报告真实产物路径与校验结果。",
        ),
        _ => None,
    }
}

fn prompt_file_path(base_root: &Path, profile: &str) -> PathBuf {
    base_root.join("canda").join("prompts").join(format!("{profile}.md"))
}

async fn load_prompt(base_root: &Path, profile: &str) -> BackendResult<Value> {
    if !PROMPT_PROFILES.contains(&profile) {
        return Err(BackendError::validation(
            format!("未知的 Prompt Profile：{profile}"),
            json!({ "profile": profile }),
        ));
    }
    let now = now_ms();
    {
        let cache = PROMPT_CACHE.lock().await;
        if let Some(entry) = cache.get(profile) {
            if now.saturating_sub(entry.loaded_at_ms) < PROMPT_CACHE_TTL_MS {
                return Ok(json!({
                    "ok": true,
                    "profile": profile,
                    "prompt": entry.prompt,
                    "source": entry.source,
                    "cacheTtlMs": PROMPT_CACHE_TTL_MS,
                    "cachedAt": entry.loaded_at_ms,
                }));
            }
        }
    }
    let file_path = prompt_file_path(base_root, profile);
    let (prompt, source) = match std::fs::read_to_string(&file_path) {
        Ok(text) if !text.trim().is_empty() => (text, "local-file"),
        _ => (
            builtin_prompt(profile)
                .unwrap_or("你是无限画布桌面创作助手。")
                .to_string(),
            "builtin",
        ),
    };
    let mut cache = PROMPT_CACHE.lock().await;
    cache.insert(
        profile.to_string(),
        CachedPrompt {
            prompt: prompt.clone(),
            source,
            loaded_at_ms: now,
        },
    );
    Ok(json!({
        "ok": true,
        "profile": profile,
        "prompt": prompt,
        "source": source,
        "cacheTtlMs": PROMPT_CACHE_TTL_MS,
        "cachedAt": now,
    }))
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct VfsEntry {
    pub name: String,
    pub path: String,
    pub is_dir: bool,
    pub byte_size: u64,
    pub modified_at: u64,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct VfsReadResult {
    pub path: String,
    pub text: String,
    pub truncated: bool,
    pub byte_size: u64,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct VfsWriteResult {
    pub path: String,
    pub byte_size: u64,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct VfsDeleteResult {
    pub deleted: bool,
}

fn modified_ms(meta: &std::fs::Metadata) -> u64 {
    meta.modified()
        .ok()
        .and_then(|time| time.duration_since(UNIX_EPOCH).ok())
        .map(|duration| duration.as_millis() as u64)
        .unwrap_or(0)
}

fn vfs_root(base_root: &Path) -> PathBuf {
    base_root.join("canda").join("vfs")
}

fn volume_root(base_root: &Path, volume: &str) -> BackendResult<PathBuf> {
    if !VFS_VOLUMES.contains(&volume) {
        return Err(BackendError::validation(
            format!("未知的 VFS 卷：{volume}"),
            json!({ "volume": volume }),
        ));
    }
    let root = vfs_root(base_root).join(volume);
    std::fs::create_dir_all(&root)?;
    Ok(root)
}

fn clean_relative(raw: &str) -> BackendResult<PathBuf> {
    let normalized = raw.trim().replace('\\', "/");
    if normalized.is_empty() || normalized == "." {
        return Ok(PathBuf::new());
    }
    if normalized.starts_with('/') || normalized.contains(':') || normalized.contains('\0') {
        return Err(BackendError::validation(
            "VFS 路径必须是不含盘符的卷内相对路径",
            json!({ "path": raw }),
        ));
    }
    let mut output = PathBuf::new();
    for part in normalized.split('/') {
        if part.is_empty() || part == "." {
            continue;
        }
        if part == ".." {
            return Err(BackendError::validation(
                "VFS 路径不允许包含 ..",
                json!({ "path": raw }),
            ));
        }
        output.push(part);
    }
    Ok(output)
}

fn normalized_display(relative: &Path) -> String {
    relative
        .components()
        .map(|component| component.as_os_str().to_string_lossy().into_owned())
        .collect::<Vec<_>>()
        .join("/")
}

fn resolve_existing(root: &Path, relative: &str) -> BackendResult<PathBuf> {
    let relative = clean_relative(relative)?;
    let canonical_root = std::fs::canonicalize(root)?;
    let target = if relative.as_os_str().is_empty() {
        canonical_root.clone()
    } else {
        root.join(&relative)
    };
    let canonical_target = std::fs::canonicalize(&target).map_err(|_| {
        BackendError::validation("VFS 路径不存在", json!({ "path": relative.to_string_lossy() }))
    })?;
    if !canonical_target.starts_with(&canonical_root) {
        return Err(BackendError::validation(
            "VFS 路径越界，已拒绝访问",
            json!({ "path": relative.to_string_lossy() }),
        ));
    }
    Ok(canonical_target)
}

fn resolve_for_write(root: &Path, relative: &str) -> BackendResult<PathBuf> {
    let relative = clean_relative(relative)?;
    if relative.as_os_str().is_empty() {
        return Err(BackendError::validation("VFS 写入需要非空文件路径", Value::Null));
    }
    let canonical_root = std::fs::canonicalize(root)?;
    let components = relative
        .components()
        .map(|component| component.as_os_str().to_os_string())
        .collect::<Vec<_>>();
    let mut current = canonical_root.clone();
    for (index, component) in components.iter().enumerate() {
        let next = current.join(component);
        let last = index + 1 == components.len();
        if next.exists() {
            let canonical = std::fs::canonicalize(&next)?;
            if !canonical.starts_with(&canonical_root) {
                return Err(BackendError::validation(
                    "VFS 路径越界，已拒绝访问",
                    json!({ "path": relative.to_string_lossy() }),
                ));
            }
            if last {
                if canonical.is_dir() {
                    return Err(BackendError::validation(
                        "VFS 目标是目录，无法写入",
                        json!({ "path": relative.to_string_lossy() }),
                    ));
                }
                return Ok(canonical);
            }
            if !canonical.is_dir() {
                return Err(BackendError::validation(
                    "VFS 父级路径不是目录",
                    json!({ "path": relative.to_string_lossy() }),
                ));
            }
            current = canonical;
        } else if last {
            return Ok(next);
        } else {
            std::fs::create_dir_all(&next)?;
            let canonical = std::fs::canonicalize(&next)?;
            if !canonical.starts_with(&canonical_root) {
                return Err(BackendError::validation(
                    "VFS 路径越界，已拒绝访问",
                    json!({ "path": relative.to_string_lossy() }),
                ));
            }
            current = canonical;
        }
    }
    Ok(current)
}

pub fn vfs_list(base_root: &Path, volume: &str, relative: &str) -> BackendResult<Vec<VfsEntry>> {
    let root = volume_root(base_root, volume)?;
    let directory = resolve_existing(&root, relative)?;
    if !directory.is_dir() {
        return Err(BackendError::validation(
            "VFS 路径不是目录",
            json!({ "path": relative }),
        ));
    }
    let base_relative = clean_relative(relative)?;
    let canonical_root = std::fs::canonicalize(&root)?;
    let mut entries = Vec::new();
    for entry in std::fs::read_dir(&directory)? {
        let Ok(entry) = entry else {
            continue;
        };
        let name = entry.file_name().to_string_lossy().into_owned();
        let Ok(canonical) = std::fs::canonicalize(entry.path()) else {
            continue;
        };
        if !canonical.starts_with(&canonical_root) {
            continue;
        }
        let Ok(meta) = std::fs::metadata(&canonical) else {
            continue;
        };
        let child_relative = if base_relative.as_os_str().is_empty() {
            PathBuf::from(&name)
        } else {
            base_relative.join(&name)
        };
        entries.push(VfsEntry {
            name,
            path: normalized_display(&child_relative),
            is_dir: meta.is_dir(),
            byte_size: if meta.is_dir() { 0 } else { meta.len() },
            modified_at: modified_ms(&meta),
        });
    }
    entries.sort_by(|left, right| {
        right
            .is_dir
            .cmp(&left.is_dir)
            .then_with(|| left.name.to_lowercase().cmp(&right.name.to_lowercase()))
    });
    Ok(entries)
}

pub fn vfs_read(
    base_root: &Path,
    volume: &str,
    relative: &str,
    offset_chars: Option<usize>,
    max_chars: Option<usize>,
) -> BackendResult<VfsReadResult> {
    let root = volume_root(base_root, volume)?;
    let target = resolve_existing(&root, relative)?;
    let meta = std::fs::metadata(&target)?;
    if !meta.is_file() {
        return Err(BackendError::validation("VFS 路径不是文件", json!({ "path": relative })));
    }
    if meta.len() > MAX_VFS_FILE_BYTES as u64 {
        return Err(BackendError::validation(
            "VFS 文本文件超出 4 MB 上限",
            json!({ "byteSize": meta.len() }),
        ));
    }
    let raw = std::fs::read(&target)?;
    let text = String::from_utf8(raw).map_err(|_| {
        BackendError::validation("VFS 仅支持读取 UTF-8 文本文件", json!({ "path": relative }))
    })?;
    let total_chars = text.chars().count();
    let offset = offset_chars.unwrap_or(0);
    let limit = max_chars.unwrap_or(20_000).clamp(1, 200_000);
    let sliced = text.chars().skip(offset).take(limit).collect::<String>();
    let truncated = offset + sliced.chars().count() < total_chars;
    Ok(VfsReadResult {
        path: normalized_display(&clean_relative(relative)?),
        text: sliced,
        truncated,
        byte_size: meta.len(),
    })
}

pub fn vfs_write(
    base_root: &Path,
    volume: &str,
    relative: &str,
    content: &str,
    append: bool,
) -> BackendResult<VfsWriteResult> {
    if content.len() > MAX_VFS_FILE_BYTES {
        return Err(BackendError::validation(
            "VFS 写入内容超出 4 MB 上限",
            json!({ "byteSize": content.len() }),
        ));
    }
    let root = volume_root(base_root, volume)?;
    let target = resolve_for_write(&root, relative)?;
    if append {
        let mut file = std::fs::OpenOptions::new().create(true).append(true).open(&target)?;
        file.write_all(content.as_bytes())?;
        file.flush()?;
    } else {
        let parent = target
            .parent()
            .ok_or_else(|| BackendError::validation("VFS 目标缺少父目录", Value::Null))?;
        let temp = parent.join(format!(".ic-tmp-{}", uuid::Uuid::new_v4().simple()));
        std::fs::write(&temp, content.as_bytes())?;
        if target.exists() {
            std::fs::remove_file(&target)?;
        }
        if let Err(error) = std::fs::rename(&temp, &target) {
            let _ = std::fs::remove_file(&temp);
            return Err(error.into());
        }
    }
    let byte_size = std::fs::metadata(&target)?.len();
    Ok(VfsWriteResult {
        path: normalized_display(&clean_relative(relative)?),
        byte_size,
    })
}

pub fn vfs_delete(base_root: &Path, volume: &str, relative: &str) -> BackendResult<VfsDeleteResult> {
    let relative_path = clean_relative(relative)?;
    if relative_path.as_os_str().is_empty() {
        return Err(BackendError::validation("VFS 删除需要非空路径", Value::Null));
    }
    let root = volume_root(base_root, volume)?;
    let target = resolve_existing(&root, relative)?;
    let meta = std::fs::metadata(&target)?;
    if meta.is_dir() {
        std::fs::remove_dir(&target)?;
    } else {
        std::fs::remove_file(&target)?;
    }
    Ok(VfsDeleteResult { deleted: true })
}

fn write_heartbeat(base_root: &Path, port: u16) {
    let dir = base_root.join("canda");
    let _ = std::fs::create_dir_all(&dir);
    let body = json!({
        "protocol": "infinite-canvas-agent-kernel",
        "version": 1,
        "pid": std::process::id(),
        "port": port,
        "updatedAt": chrono::Utc::now().timestamp_millis(),
    });
    let _ = std::fs::write(dir.join("kernel-heartbeat.json"), body.to_string());
}

async fn heartbeat_loop(base_root: PathBuf, port: u16) {
    let mut ticker = tokio::time::interval(Duration::from_secs(15));
    loop {
        ticker.tick().await;
        write_heartbeat(&base_root, port);
        mq_publish(
            "desktop-canda-heartbeat",
            json!({ "type": "heartbeat", "pid": std::process::id(), "port": port, "at": now_ms() }),
        )
        .await;
    }
}

async fn read_http_request(stream: &mut tokio::net::TcpStream) -> BackendResult<(String, String, Vec<u8>)> {
    let mut buffer = Vec::new();
    let mut chunk = [0u8; 4096];
    let header_end = loop {
        let read = stream.read(&mut chunk).await?;
        if read == 0 {
            return Err(BackendError::protocol("HTTP 请求连接已关闭", Value::Null));
        }
        buffer.extend_from_slice(&chunk[..read]);
        if let Some(position) = buffer.windows(4).position(|window| window == b"\r\n\r\n") {
            break position + 4;
        }
        if buffer.len() > 16 * 1024 {
            return Err(BackendError::protocol("HTTP 请求头过大", Value::Null));
        }
    };
    let header = String::from_utf8_lossy(&buffer[..header_end]);
    let mut first_line = header.lines().next().unwrap_or("").split_whitespace();
    let method = first_line.next().unwrap_or("").to_ascii_uppercase();
    let path = first_line.next().unwrap_or("").to_string();
    let content_length = header
        .lines()
        .filter_map(|line| {
            let (name, value) = line.split_once(':')?;
            if name.trim().eq_ignore_ascii_case("content-length") {
                value.trim().parse::<usize>().ok()
            } else {
                None
            }
        })
        .next()
        .unwrap_or(0);
    if content_length > MAX_KERNEL_BODY_BYTES {
        return Err(BackendError::validation("HTTP 请求体超出 16 MB 上限", Value::Null));
    }
    let mut body = buffer[header_end..].to_vec();
    while body.len() < content_length {
        let read = stream.read(&mut chunk).await?;
        if read == 0 {
            break;
        }
        body.extend_from_slice(&chunk[..read]);
    }
    body.truncate(content_length);
    Ok((method, path, body))
}

async fn write_json_response(stream: &mut tokio::net::TcpStream, status: u16, value: &Value) -> BackendResult<()> {
    let body = value.to_string();
    let status_text = match status {
        200 => "OK",
        400 => "Bad Request",
        404 => "Not Found",
        _ => "Internal Server Error",
    };
    let response = format!(
        "HTTP/1.1 {status} {status_text}\r\nContent-Type: application/json; charset=utf-8\r\nContent-Length: {}\r\nConnection: close\r\n\r\n{}",
        body.len(),
        body
    );
    stream.write_all(response.as_bytes()).await?;
    stream.flush().await?;
    Ok(())
}

async fn handle_connection(stream: &mut tokio::net::TcpStream, base_root: &Path) -> BackendResult<()> {
    let (method, raw_path, body) = read_http_request(stream).await?;
    let path = raw_path.split('?').next().unwrap_or("").to_string();
    if method == "GET" && path == "/health" {
        let mut mq_counts = serde_json::Map::new();
        {
            let state = MQ_STATE.lock().await;
            for (topic, queue) in &state.topics {
                mq_counts.insert(topic.clone(), Value::from(queue.len()));
            }
        }
        return write_json_response(
            stream,
            200,
            &json!({
                "ok": true,
                "running": true,
                "protocol": "infinite-canvas-agent-kernel",
                "version": 1,
                "pid": std::process::id(),
                "volumes": VFS_VOLUMES,
                "promptProfiles": PROMPT_PROFILES,
                "mq": Value::Object(mq_counts),
            }),
        )
        .await;
    }
    if method == "GET" && path == "/chrome-bridge/status" {
        let state = CHROME_BROKER.lock().await;
        let connected = state.last_poll_at_ms > 0 && now_ms().saturating_sub(state.last_poll_at_ms) < 5000;
        return write_json_response(
            stream,
            200,
            &json!({
                "ok": true,
                "connected": connected,
                "lastPollAt": state.last_poll_at_ms,
                "pending": state.pending.len(),
            }),
        )
        .await;
    }
    if method != "POST" {
        return write_json_response(stream, 404, &json!({ "ok": false, "error": "未知接口" })).await;
    }
    let payload: Value = serde_json::from_slice(&body).unwrap_or(Value::Null);
    let volume = payload.get("volume").and_then(Value::as_str).unwrap_or("");
    let relative = payload.get("path").and_then(Value::as_str).unwrap_or("");
    let result = match path.as_str() {
        "/chrome-bridge/command" => {
            let id = payload.get("id").and_then(Value::as_str).unwrap_or("").trim().to_string();
            let action = payload.get("action").and_then(Value::as_str).unwrap_or("").trim().to_ascii_lowercase();
            if id.is_empty() || action.is_empty() {
                Err(BackendError::validation("command 需要非空 id 与 action", Value::Null))
            } else {
                let args = payload.get("args").cloned().unwrap_or_else(|| json!({}));
                let mut state = CHROME_BROKER.lock().await;
                state.pending.push_back(json!({ "id": id, "action": action, "args": args }));
                while state.pending.len() > 64 {
                    state.pending.pop_front();
                }
                let queued = state.pending.len();
                Ok(json!({ "ok": true, "queued": queued }))
            }
        }
        "/chrome-bridge/poll" => {
            let mut state = CHROME_BROKER.lock().await;
            state.last_poll_at_ms = now_ms();
            let command = state.pending.pop_front().unwrap_or(Value::Null);
            Ok(json!({ "ok": true, "command": command }))
        }
        "/chrome-bridge/respond" => {
            let id = payload.get("id").and_then(Value::as_str).unwrap_or("").trim().to_string();
            if id.is_empty() {
                Err(BackendError::validation("respond 需要非空 id", Value::Null))
            } else {
                let result = payload.get("result").cloned().unwrap_or(Value::Null);
                let mut state = CHROME_BROKER.lock().await;
                if state.results.len() >= 128 {
                    state.results.clear();
                }
                state.results.insert(id, result);
                Ok(json!({ "ok": true }))
            }
        }
        "/chrome-bridge/result" => {
            let id = payload.get("id").and_then(Value::as_str).unwrap_or("").trim().to_string();
            if id.is_empty() {
                Err(BackendError::validation("result 需要非空 id", Value::Null))
            } else {
                let mut state = CHROME_BROKER.lock().await;
                match state.results.remove(&id) {
                    Some(result) => Ok(json!({ "ok": true, "done": true, "result": result })),
                    None => Ok(json!({ "ok": true, "done": false })),
                }
            }
        }
        "/mq/publish" => {
            let topic = payload.get("topic").and_then(Value::as_str).unwrap_or("").trim().to_string();
            match validate_topic(&topic) {
                Ok(()) => {
                    let message = payload.get("payload").cloned().unwrap_or(Value::Null);
                    let (id, size) = mq_publish(&topic, message).await;
                    Ok(json!({ "ok": true, "id": id, "topic": topic, "size": size }))
                }
                Err(error) => Err(error),
            }
        }
        "/mq/poll" | "/mq/peek" => {
            let topic = payload.get("topic").and_then(Value::as_str).unwrap_or("").trim().to_string();
            let max = payload
                .get("max")
                .and_then(Value::as_u64)
                .unwrap_or(50)
                .clamp(1, MAX_MQ_MESSAGES as u64) as usize;
            match validate_topic(&topic) {
                Ok(()) => {
                    let mut state = MQ_STATE.lock().await;
                    let messages = if path == "/mq/poll" {
                        let drain = state.topics.get_mut(&topic).map(|queue| {
                            let take = max.min(queue.len());
                            (0..take).filter_map(|_| queue.pop_front()).collect::<Vec<_>>()
                        });
                        drain.unwrap_or_default()
                    } else {
                        state
                            .topics
                            .get(&topic)
                            .map(|queue| queue.iter().take(max).cloned().collect::<Vec<_>>())
                            .unwrap_or_default()
                    };
                    Ok(json!({ "ok": true, "topic": topic, "messages": messages }))
                }
                Err(error) => Err(error),
            }
        }
        "/mq/delta" => {
            let text = payload.get("text").and_then(Value::as_str).unwrap_or("");
            if text.is_empty() {
                Err(BackendError::validation("delta 需要非空 text", Value::Null))
            } else if text.chars().count() > 100_000 {
                Err(BackendError::validation("单次 delta 超出 100000 字符上限", Value::Null))
            } else {
                let mut state = MQ_STATE.lock().await;
                if state.delta_buffer.chars().count() + text.chars().count() > 200_000 {
                    Err(BackendError::validation("delta 缓冲区超出 200000 字符上限", Value::Null))
                } else {
                    state.delta_buffer.push_str(text);
                    let buffered = state.delta_buffer.chars().count();
                    Ok(json!({ "ok": true, "bufferedChars": buffered, "coalesceMs": 200 }))
                }
            }
        }
        "/prompts/get" => {
            let profile = payload.get("profile").and_then(Value::as_str).unwrap_or("").trim().to_string();
            load_prompt(base_root, &profile).await
        }
        "/prompts/list" => Ok(json!({ "ok": true, "profiles": PROMPT_PROFILES, "cacheTtlMs": PROMPT_CACHE_TTL_MS })),
        "/vfs/list" => vfs_list(base_root, volume, relative).and_then(|entries| -> BackendResult<Value> { Ok(serde_json::to_value(entries)?) }),
        "/vfs/read" => {
            let offset = payload.get("offsetChars").and_then(Value::as_u64).map(|v| v as usize);
            let max = payload.get("maxChars").and_then(Value::as_u64).map(|v| v as usize);
            vfs_read(base_root, volume, relative, offset, max).and_then(|result| -> BackendResult<Value> { Ok(serde_json::to_value(result)?) })
        }
        "/vfs/write" => {
            let content = payload.get("content").and_then(Value::as_str).unwrap_or("");
            let append = payload.get("append").and_then(Value::as_bool).unwrap_or(false);
            vfs_write(base_root, volume, relative, content, append).and_then(|result| -> BackendResult<Value> { Ok(serde_json::to_value(result)?) })
        }
        "/vfs/delete" => vfs_delete(base_root, volume, relative).and_then(|result| -> BackendResult<Value> { Ok(serde_json::to_value(result)?) }),
        _ => {
            return write_json_response(stream, 404, &json!({ "ok": false, "error": "未知接口" })).await;
        }
    };
    match result {
        Ok(value) => write_json_response(stream, 200, &value).await,
        Err(error) => {
            write_json_response(stream, 400, &json!({ "ok": false, "error": error.to_string() })).await
        }
    }
}

async fn serve_kernel(port: u16, base_root: PathBuf) -> BackendResult<()> {
    std::fs::create_dir_all(&base_root)?;
    let listener = TcpListener::bind(("127.0.0.1", port)).await?;
    write_heartbeat(&base_root, port);
    tokio::spawn(heartbeat_loop(base_root.clone(), port));
    tokio::spawn(delta_coalesce_loop());
    loop {
        let (mut stream, _) = listener.accept().await?;
        let root = base_root.clone();
        tokio::spawn(async move {
            if let Err(error) = handle_connection(&mut stream, &root).await {
                let _ = write_json_response(&mut stream, 500, &json!({ "ok": false, "error": error.to_string() })).await;
            }
        });
    }
}

/// --agent-kernel 子进程入口（由 main.rs 在 Tauri 初始化前调用）。
pub fn run_kernel_cli(args: &[String]) {
    let mut port: Option<u16> = None;
    let mut root: Option<PathBuf> = None;
    let mut iterator = args.iter();
    while let Some(arg) = iterator.next() {
        if arg == "--port" {
            port = iterator.next().and_then(|value| value.parse::<u16>().ok());
        } else if arg == "--root" {
            root = iterator.next().map(PathBuf::from);
        }
    }
    let (Some(port), Some(root)) = (port, root) else {
        std::process::exit(2);
    };
    // 父进程退出后 stdin 管道关闭，内核随之退出，避免遗留孤儿进程。
    std::thread::spawn(|| {
        use std::io::Read as _;
        let mut stdin = std::io::stdin();
        let mut buffer = [0u8; 64];
        loop {
            match stdin.read(&mut buffer) {
                Ok(0) | Err(_) => std::process::exit(0),
                Ok(_) => {}
            }
        }
    });
    let runtime = match tokio::runtime::Builder::new_multi_thread().enable_all().build() {
        Ok(runtime) => runtime,
        Err(error) => {
            let _ = std::fs::write(
                root.join("canda").join("kernel-error.log"),
                format!("无法创建内核运行时：{error}"),
            );
            std::process::exit(1);
        }
    };
    runtime.block_on(async move {
        if let Err(error) = serve_kernel(port, root.clone()).await {
            let dir = root.join("canda");
            let _ = std::fs::create_dir_all(&dir);
            let _ = std::fs::write(dir.join("kernel-error.log"), error.to_string());
        }
    });
}

/// 应用启动时拉起独立内核子进程并等待健康检查。
pub async fn start_kernel_process(base_root: PathBuf) {
    if KERNEL_ENDPOINT.get().is_some() {
        return;
    }
    let Ok(executable) = std::env::current_exe() else {
        return;
    };
    let Ok(listener) = std::net::TcpListener::bind(("127.0.0.1", 0)) else {
        return;
    };
    let Ok(address) = listener.local_addr() else {
        return;
    };
    let port = address.port();
    drop(listener);
    let mut command = std::process::Command::new(executable);
    command
        .arg("--agent-kernel")
        .arg("--port")
        .arg(port.to_string())
        .arg("--root")
        .arg(base_root.to_string_lossy().to_string())
        .stdin(std::process::Stdio::piped())
        .stdout(std::process::Stdio::null())
        .stderr(std::process::Stdio::null());
    #[cfg(windows)]
    {
        use std::os::windows::process::CommandExt as _;
        command.creation_flags(0x0800_0000);
    }
    let Ok(child) = command.spawn() else {
        return;
    };
    let slot = KERNEL_CHILD.get_or_init(|| std::sync::Mutex::new(None));
    if let Ok(mut guard) = slot.lock() {
        *guard = Some(child);
    }
    let endpoint = format!("http://127.0.0.1:{port}");
    let Ok(client) = reqwest::Client::builder()
        .timeout(Duration::from_millis(700))
        .build()
    else {
        return;
    };
    for _ in 0..30 {
        if let Ok(response) = client.get(format!("{endpoint}/health")).send().await {
            if response.status().is_success() {
                super::chrome_bridge::write_broker_discovery(&endpoint);
                let _ = KERNEL_ENDPOINT.set(endpoint);
                return;
            }
        }
        tokio::time::sleep(Duration::from_millis(150)).await;
    }
}

async fn kernel_post<T: serde::de::DeserializeOwned>(path: &str, body: Value) -> Result<T, String> {
    let endpoint = KERNEL_ENDPOINT
        .get()
        .ok_or_else(|| "agent kernel 尚未就绪".to_string())?;
    let client = reqwest::Client::builder()
        .timeout(Duration::from_secs(6))
        .build()
        .map_err(|error| error.to_string())?;
    let response = client
        .post(format!("{endpoint}{path}"))
        .json(&body)
        .send()
        .await
        .map_err(|error| error.to_string())?;
    if !response.status().is_success() {
        let text = response.text().await.unwrap_or_default();
        if let Ok(value) = serde_json::from_str::<Value>(&text) {
            if let Some(message) = value.get("error").and_then(Value::as_str) {
                return Err(message.to_string());
            }
        }
        return Err(format!("agent kernel HTTP 错误：{text}"));
    }
    response.json::<T>().await.map_err(|error| error.to_string())
}

fn app_root(app: &tauri::AppHandle) -> BackendResult<PathBuf> {
    app.path()
        .app_local_data_dir()
        .map_err(|error| BackendError::Conflict(error.to_string()))
}

fn ensure_vfs_permission() -> BackendResult<()> {
    if !super::general_settings::is_computer_local_files_allowed() {
        return Err(BackendError::validation(
            "已在「设置 → 操作电脑」中关闭「读取本地文件与目录」权限",
            Value::Null,
        ));
    }
    Ok(())
}

#[tauri::command]
pub async fn desktop_agent_vfs_list(
    app: tauri::AppHandle,
    volume: String,
    path: Option<String>,
) -> CommandResult<Vec<VfsEntry>> {
    ensure_vfs_permission().command()?;
    let root = app_root(&app).command()?;
    let relative = path.unwrap_or_default();
    if KERNEL_ENDPOINT.get().is_some() {
        match kernel_post::<Vec<VfsEntry>>("/vfs/list", json!({ "volume": volume, "path": relative })).await {
            Ok(entries) => return Ok(entries).command(),
            Err(message) => tauri_plugin_log::log::warn!("[agent-kernel] vfs list 失败，回退本地：{message}"),
        }
    }
    vfs_list(&root, &volume, &relative).command()
}

#[tauri::command]
pub async fn desktop_agent_vfs_read(
    app: tauri::AppHandle,
    volume: String,
    path: String,
    offset_chars: Option<usize>,
    max_chars: Option<usize>,
) -> CommandResult<VfsReadResult> {
    ensure_vfs_permission().command()?;
    let root = app_root(&app).command()?;
    if KERNEL_ENDPOINT.get().is_some() {
        match kernel_post::<VfsReadResult>(
            "/vfs/read",
            json!({
                "volume": volume,
                "path": path,
                "offsetChars": offset_chars,
                "maxChars": max_chars,
            }),
        )
        .await
        {
            Ok(result) => return Ok(result).command(),
            Err(message) => tauri_plugin_log::log::warn!("[agent-kernel] vfs read 失败，回退本地：{message}"),
        }
    }
    vfs_read(&root, &volume, &path, offset_chars, max_chars).command()
}

#[tauri::command]
pub async fn desktop_agent_vfs_write(
    app: tauri::AppHandle,
    volume: String,
    path: String,
    content: String,
    append: Option<bool>,
) -> CommandResult<VfsWriteResult> {
    ensure_vfs_permission().command()?;
    let root = app_root(&app).command()?;
    let append = append.unwrap_or(false);
    if KERNEL_ENDPOINT.get().is_some() {
        match kernel_post::<VfsWriteResult>(
            "/vfs/write",
            json!({ "volume": volume, "path": path, "content": content, "append": append }),
        )
        .await
        {
            Ok(result) => return Ok(result).command(),
            Err(message) => tauri_plugin_log::log::warn!("[agent-kernel] vfs write 失败，回退本地：{message}"),
        }
    }
    vfs_write(&root, &volume, &path, &content, append).command()
}

#[tauri::command]
pub async fn desktop_agent_vfs_delete(
    app: tauri::AppHandle,
    volume: String,
    path: String,
) -> CommandResult<VfsDeleteResult> {
    ensure_vfs_permission().command()?;
    let root = app_root(&app).command()?;
    if KERNEL_ENDPOINT.get().is_some() {
        match kernel_post::<VfsDeleteResult>("/vfs/delete", json!({ "volume": volume, "path": path })).await {
            Ok(result) => return Ok(result).command(),
            Err(message) => tauri_plugin_log::log::warn!("[agent-kernel] vfs delete 失败，回退本地：{message}"),
        }
    }
    vfs_delete(&root, &volume, &path).command()
}

#[tauri::command]
pub async fn desktop_agent_kernel_status() -> CommandResult<Value> {
    let Some(endpoint) = KERNEL_ENDPOINT.get() else {
        return Ok(json!({ "ok": false, "running": false, "hint": "agent kernel 尚未启动" })).command();
    };
    let client = reqwest::Client::builder()
        .timeout(Duration::from_millis(1200))
        .build()
        .map_err(|error| BackendError::Conflict(error.to_string()))
        .command()?;
    match client.get(format!("{endpoint}/health")).send().await {
        Ok(response) if response.status().is_success() => {
            let value = response
                .json::<Value>()
                .await
                .unwrap_or_else(|_| json!({ "ok": true, "running": true }));
            Ok(value).command()
        }
        _ => Ok(json!({ "ok": false, "running": false, "hint": "agent kernel 无响应" })).command(),
    }
}

#[tauri::command]
pub async fn desktop_agent_kernel_mq_publish(
    topic: String,
    payload: Value,
) -> CommandResult<Value> {
    kernel_post::<Value>("/mq/publish", json!({ "topic": topic, "payload": payload }))
        .await
        .map_err(|message| BackendError::protocol(message, Value::Null))
        .command()
}

#[tauri::command]
pub async fn desktop_agent_kernel_mq_poll(
    topic: String,
    max: Option<usize>,
) -> CommandResult<Value> {
    kernel_post::<Value>("/mq/poll", json!({ "topic": topic, "max": max }))
        .await
        .map_err(|message| BackendError::protocol(message, Value::Null))
        .command()
}

#[tauri::command]
pub async fn desktop_agent_kernel_prompt(profile: String) -> CommandResult<Value> {
    kernel_post::<Value>("/prompts/get", json!({ "profile": profile }))
        .await
        .map_err(|message| BackendError::protocol(message, Value::Null))
        .command()
}
