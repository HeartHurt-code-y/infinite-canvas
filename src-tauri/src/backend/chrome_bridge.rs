//! 自有 Chrome/Edge 标签页级 CDP 桥接：
//! - 支持附加到已开启远程调试的浏览器（环境变量 INFINITE_CANVAS_CDP_ENDPOINT / 9222 端口）；
//! - 或启动由应用托管的隔离 profile 浏览器并在重启后通过 DevToolsActivePort 复用；
//! - 提供标签页列表/新建/激活/关闭，以及页面导航、脚本求值、截图、点击、输入与按键。
//! - 优先通过随应用分发的本地桥接扩展（Native Messaging）控制已登录默认 Chrome/Edge；
//!   扩展未连接时回退 CDP 端点/托管隔离 profile 浏览器。

use std::path::{Path, PathBuf};
use std::time::Duration;

use base64::Engine as _;
use serde_json::{Value, json};
use tauri::Manager as _;
use tokio::io::{AsyncReadExt, AsyncWriteExt};
use tokio::net::TcpStream;

use super::error::{BackendError, BackendResult, CommandResult, IntoCommandResult as _};

static LAUNCH_LOCK: tokio::sync::Mutex<()> = tokio::sync::Mutex::const_new(());
const CHROME_NATIVE_HOST_NAME: &str = "com.infinite_canvas.chrome_bridge";
pub const CHROME_EXTENSION_ID: &str = "hklgaoancbjgelpbhjkkdmgeljepbcab";
const EXTENSION_MANIFEST: &str = include_str!("../../resources/chrome-bridge-extension/manifest.json");
const EXTENSION_BACKGROUND: &str = include_str!("../../resources/chrome-bridge-extension/background.js");

pub fn broker_discovery_path() -> Option<PathBuf> {
    dirs::data_local_dir().map(|dir| dir.join("infinite-canvas").join("chrome-bridge-broker.json"))
}

pub fn write_broker_discovery(endpoint: &str) {
    let Some(path) = broker_discovery_path() else {
        return;
    };
    if let Some(parent) = path.parent() {
        let _ = std::fs::create_dir_all(parent);
    }
    let body = json!({
        "endpoint": endpoint,
        "pid": std::process::id(),
        "updatedAt": chrono::Utc::now().timestamp_millis(),
    });
    let _ = std::fs::write(path, body.to_string());
}

fn read_broker_endpoint() -> Option<String> {
    let path = broker_discovery_path()?;
    let raw = std::fs::read_to_string(path).ok()?;
    let value: Value = serde_json::from_str(&raw).ok()?;
    value.get("endpoint").and_then(Value::as_str).map(str::to_string)
}

async fn extension_available() -> Option<String> {
    let endpoint = read_broker_endpoint()?;
    let client = reqwest::Client::builder()
        .timeout(Duration::from_millis(900))
        .build()
        .ok()?;
    let response = client
        .get(format!("{endpoint}/chrome-bridge/status"))
        .send()
        .await
        .ok()?;
    if !response.status().is_success() {
        return None;
    }
    let value: Value = response.json().await.ok()?;
    if value.get("connected").and_then(Value::as_bool) == Some(true) {
        Some(endpoint)
    } else {
        None
    }
}

async fn extension_call(action: &str, args: &Value) -> BackendResult<Value> {
    let endpoint = read_broker_endpoint().ok_or_else(|| {
        BackendError::protocol("Chrome 桥接 broker 未就绪", Value::Null)
    })?;
    let client = reqwest::Client::builder()
        .timeout(Duration::from_secs(8))
        .build()?;
    let id = uuid::Uuid::new_v4().simple().to_string();
    let response = client
        .post(format!("{endpoint}/chrome-bridge/command"))
        .json(&json!({ "id": id, "action": action, "args": args }))
        .send()
        .await?;
    if !response.status().is_success() {
        return Err(BackendError::protocol(
            "Chrome 扩展桥接命令入队失败",
            json!({ "action": action }),
        ));
    }
    let started = std::time::Instant::now();
    loop {
        if started.elapsed() > Duration::from_secs(35) {
            return Err(BackendError::protocol(
                "Chrome 扩展桥接响应超时",
                json!({ "action": action }),
            ));
        }
        if let Ok(response) = client
            .post(format!("{endpoint}/chrome-bridge/result"))
            .json(&json!({ "id": id }))
            .send()
            .await
        {
            if response.status().is_success() {
                if let Ok(value) = response.json::<Value>().await {
                    if value.get("done").and_then(Value::as_bool) == Some(true) {
                        let result = value.get("result").cloned().unwrap_or(Value::Null);
                        if result.get("ok").and_then(Value::as_bool) == Some(false) {
                            let message = result
                                .get("error")
                                .and_then(Value::as_str)
                                .unwrap_or("Chrome 扩展执行失败")
                                .to_string();
                            return Err(BackendError::protocol(message, json!({ "action": action })));
                        }
                        return Ok(result);
                    }
                }
            }
        }
        tokio::time::sleep(Duration::from_millis(120)).await;
    }
}

async fn extension_screenshot_path(root: &Path, result: &Value) -> BackendResult<Value> {
    let Some(data_url) = result.get("dataUrl").and_then(Value::as_str) else {
        return Ok(result.clone());
    };
    let encoded = data_url
        .split_once(',')
        .map(|(_, rest)| rest)
        .unwrap_or(data_url);
    let bytes = base64::engine::general_purpose::STANDARD
        .decode(encoded)
        .map_err(|error| BackendError::protocol(format!("扩展截图解码失败：{error}"), Value::Null))?;
    let dir = root.join("shots");
    tokio::fs::create_dir_all(&dir).await.map_err(BackendError::from)?;
    let path = dir.join(format!("tab-ext-{}.png", uuid::Uuid::new_v4().simple()));
    tokio::fs::write(&path, &bytes).await.map_err(BackendError::from)?;
    let id = result.get("id").cloned().unwrap_or(Value::Null);
    Ok(json!({
        "ok": true,
        "id": id,
        "path": path.to_string_lossy(),
        "bytes": bytes.len(),
    }))
}
const MAX_EVALUATE_CHARS: usize = 50_000;
const MAX_TYPE_CHARS: usize = 20_000;
const MAX_WS_FRAME: usize = 16 * 1024 * 1024;

struct CdpEndpoint {
    port: u16,
    owned: bool,
}

async fn cdp_http(port: u16, method: reqwest::Method, path: &str) -> BackendResult<String> {
    let client = reqwest::Client::builder()
        .timeout(Duration::from_secs(6))
        .build()?;
    let response = client
        .request(method, format!("http://127.0.0.1:{port}{path}"))
        .send()
        .await?;
    if !response.status().is_success() {
        return Err(BackendError::protocol(
            format!("浏览器调试端点返回 HTTP {}", response.status().as_u16()),
            json!({ "path": path }),
        ));
    }
    Ok(response.text().await?)
}

async fn cdp_json(port: u16, method: reqwest::Method, path: &str) -> BackendResult<Value> {
    let text = cdp_http(port, method, path).await?;
    serde_json::from_str(&text).map_err(|error| {
        BackendError::protocol(
            format!("浏览器调试端点返回无效 JSON：{error}"),
            json!({ "path": path }),
        )
    })
}

async fn probe_version(port: u16) -> BackendResult<Value> {
    cdp_json(port, reqwest::Method::GET, "/json/version").await
}

async fn list_tabs(port: u16) -> BackendResult<Value> {
    let list = cdp_json(port, reqwest::Method::GET, "/json/list").await?;
    let tabs = list
        .as_array()
        .cloned()
        .unwrap_or_default()
        .into_iter()
        .filter(|item| item.get("type").and_then(Value::as_str) == Some("page"))
        .map(|item| {
            json!({
                "id": item.get("id").cloned().unwrap_or(Value::Null),
                "title": item.get("title").cloned().unwrap_or(Value::String(String::new())),
                "url": item.get("url").cloned().unwrap_or(Value::String(String::new())),
            })
        })
        .collect::<Vec<_>>();
    Ok(Value::Array(tabs))
}

fn env_cdp_port() -> Option<u16> {
    for key in ["INFINITE_CANVAS_CDP_ENDPOINT", "CHROME_REMOTE_DEBUGGING_URL"] {
        let Ok(raw) = std::env::var(key) else {
            continue;
        };
        let trimmed = raw.trim();
        if let Ok(port) = trimmed.parse::<u16>() {
            return Some(port);
        }
        if let Ok(parsed) = url::Url::parse(trimmed) {
            if let Some(port) = parsed.port() {
                return Some(port);
            }
            if parsed.scheme() == "http" || parsed.scheme() == "ws" {
                return Some(80);
            }
        }
    }
    None
}

fn read_devtools_port(profile: &Path) -> Option<u16> {
    let raw = std::fs::read_to_string(profile.join("DevToolsActivePort")).ok()?;
    raw.lines().next()?.trim().parse::<u16>().ok()
}

fn browser_candidates() -> Vec<PathBuf> {
    if let Some(explicit) = std::env::var_os("INFINITE_CANVAS_CHROME_PATH") {
        let path = PathBuf::from(explicit);
        if path.is_file() {
            return vec![path];
        }
    }
    let mut candidates = Vec::new();
    #[cfg(windows)]
    {
        for root in [
            std::env::var_os("PROGRAMFILES"),
            std::env::var_os("PROGRAMFILES(X86)"),
            std::env::var_os("LOCALAPPDATA"),
        ]
        .into_iter()
        .flatten()
        {
            let base = PathBuf::from(root);
            for relative in [
                r"Google\Chrome\Application\chrome.exe",
                r"Google\Chrome Beta\Application\chrome.exe",
                r"Microsoft\Edge\Application\msedge.exe",
                r"Chromium\Application\chrome.exe",
            ] {
                candidates.push(base.join(relative));
            }
        }
    }
    #[cfg(target_os = "macos")]
    {
        candidates.push(PathBuf::from("/Applications/Google Chrome.app/Contents/MacOS/Google Chrome"));
        candidates.push(PathBuf::from("/Applications/Microsoft Edge.app/Contents/MacOS/Microsoft Edge"));
        candidates.push(PathBuf::from("/Applications/Chromium.app/Contents/MacOS/Chromium"));
    }
    #[cfg(all(unix, not(target_os = "macos")))]
    {
        if let Some(path_env) = std::env::var_os("PATH") {
            for dir in std::env::split_paths(&path_env) {
                for name in ["google-chrome", "google-chrome-stable", "chromium", "chromium-browser", "microsoft-edge"] {
                    candidates.push(dir.join(name));
                }
            }
        }
    }
    candidates
}

fn find_browser_executable() -> Option<PathBuf> {
    browser_candidates().into_iter().find(|path| path.is_file())
}

async fn ensure_endpoint(root: &Path, allow_launch: bool) -> BackendResult<Option<CdpEndpoint>> {
    if let Some(port) = env_cdp_port() {
        if probe_version(port).await.is_ok() {
            return Ok(Some(CdpEndpoint { port, owned: false }));
        }
    }
    let profile = root.join("profile");
    if let Some(port) = read_devtools_port(&profile) {
        if probe_version(port).await.is_ok() {
            return Ok(Some(CdpEndpoint { port, owned: true }));
        }
    }
    if probe_version(9222).await.is_ok() {
        return Ok(Some(CdpEndpoint { port: 9222, owned: false }));
    }
    if !allow_launch {
        return Ok(None);
    }

    let _guard = LAUNCH_LOCK.lock().await;
    // 锁内再查一次，避免并发启动多个托管浏览器。
    if let Some(port) = read_devtools_port(&profile) {
        if probe_version(port).await.is_ok() {
            return Ok(Some(CdpEndpoint { port, owned: true }));
        }
    }
    let executable = find_browser_executable().ok_or_else(|| {
        BackendError::validation(
            "未检测到 Chrome / Edge / Chromium；请安装浏览器或设置 INFINITE_CANVAS_CHROME_PATH",
            Value::Null,
        )
    })?;
    tokio::fs::create_dir_all(&profile)
        .await
        .map_err(BackendError::from)?;
    let _ = std::fs::remove_file(profile.join("DevToolsActivePort"));

    let mut command = std::process::Command::new(&executable);
    command
        .arg("--remote-debugging-port=0")
        .arg(format!("--user-data-dir={}", profile.display()))
        .arg("--no-first-run")
        .arg("--no-default-browser-check")
        .arg("--disable-background-networking")
        .arg("--disable-sync")
        .arg("--disable-features=Translate")
        .arg("--new-window")
        .arg("about:blank")
        .stdin(std::process::Stdio::null())
        .stdout(std::process::Stdio::null())
        .stderr(std::process::Stdio::null());
    #[cfg(windows)]
    {
        use std::os::windows::process::CommandExt as _;
        command.creation_flags(0x0800_0000);
    }
    command.spawn().map_err(|error| {
        BackendError::validation(
            format!("无法启动浏览器调试实例：{error}"),
            json!({ "executable": executable.display().to_string() }),
        )
    })?;

    for _ in 0..60 {
        if let Some(port) = read_devtools_port(&profile) {
            if probe_version(port).await.is_ok() {
                return Ok(Some(CdpEndpoint { port, owned: true }));
            }
        }
        tokio::time::sleep(Duration::from_millis(250)).await;
    }
    Err(BackendError::protocol(
        "浏览器调试实例启动超时；可通过 INFINITE_CANVAS_CDP_ENDPOINT 指定已开启远程调试的浏览器端点",
        json!({ "executable": executable.display().to_string() }),
    ))
}

struct WsConnection {
    stream: TcpStream,
    buffer: Vec<u8>,
    next_id: u64,
}

impl WsConnection {
    async fn connect(ws_url: &str) -> BackendResult<Self> {
        let parsed = url::Url::parse(ws_url)?;
        if parsed.scheme() != "ws" {
            return Err(BackendError::validation(
                "仅支持 ws:// 调试端点",
                json!({ "url": ws_url }),
            ));
        }
        let host = parsed
            .host_str()
            .ok_or_else(|| BackendError::validation("WebSocket 地址缺少主机名", Value::Null))?;
        let port = parsed.port().unwrap_or(80);
        let path = match parsed.query() {
            Some(query) => format!("{}?{}", parsed.path(), query),
            None => parsed.path().to_string(),
        };
        let mut stream = TcpStream::connect(format!("{host}:{port}")).await?;
        let key_uuid = uuid::Uuid::new_v4();
        let key = base64::engine::general_purpose::STANDARD.encode(&key_uuid.as_bytes()[..16]);
        let request = format!(
            "GET {path} HTTP/1.1\r\nHost: {host}:{port}\r\nUpgrade: websocket\r\nConnection: Upgrade\r\nSec-WebSocket-Key: {key}\r\nSec-WebSocket-Version: 13\r\n\r\n"
        );
        stream.write_all(request.as_bytes()).await?;
        let mut response = Vec::new();
        let mut chunk = [0u8; 1024];
        let header_end = loop {
            let read = tokio::time::timeout(Duration::from_secs(8), stream.read(&mut chunk))
                .await
                .map_err(|_| BackendError::protocol("WebSocket 握手超时", Value::Null))??;
            if read == 0 {
                return Err(BackendError::protocol("WebSocket 握手连接已关闭", Value::Null));
            }
            response.extend_from_slice(&chunk[..read]);
            if let Some(position) = response.windows(4).position(|window| window == b"\r\n\r\n") {
                break position + 4;
            }
            if response.len() > 64 * 1024 {
                return Err(BackendError::protocol("WebSocket 握手响应过大", Value::Null));
            }
        };
        let header_text = String::from_utf8_lossy(&response[..header_end]);
        if !header_text.lines().next().unwrap_or("").contains(" 101 ") {
            return Err(BackendError::protocol(
                format!(
                    "WebSocket 握手失败：{}",
                    header_text.lines().next().unwrap_or("无响应")
                ),
                Value::Null,
            ));
        }
        Ok(Self {
            stream,
            buffer: response[header_end..].to_vec(),
            next_id: 1,
        })
    }

    async fn read_exact_bytes(&mut self, count: usize) -> BackendResult<Vec<u8>> {
        let mut output = Vec::with_capacity(count);
        let from_buffer = count.min(self.buffer.len());
        output.extend_from_slice(&self.buffer[..from_buffer]);
        self.buffer.drain(..from_buffer);
        while output.len() < count {
            let remaining = count - output.len();
            let mut chunk = vec![0u8; remaining];
            let read = self.stream.read(&mut chunk).await?;
            if read == 0 {
                return Err(BackendError::protocol("WebSocket 连接已关闭", Value::Null));
            }
            output.extend_from_slice(&chunk[..read]);
        }
        Ok(output)
    }

    async fn send_frame(&mut self, opcode: u8, payload: &[u8]) -> BackendResult<()> {
        let length = payload.len();
        let mut frame = Vec::with_capacity(length + 14);
        frame.push(0x80 | (opcode & 0x0f));
        if length < 126 {
            frame.push(0x80 | length as u8);
        } else if length <= usize::from(u16::MAX) {
            frame.push(0x80 | 126);
            frame.extend_from_slice(&(length as u16).to_be_bytes());
        } else {
            frame.push(0x80 | 127);
            frame.extend_from_slice(&(length as u64).to_be_bytes());
        }
        let uuid = uuid::Uuid::new_v4();
        let mask = [uuid.as_bytes()[0], uuid.as_bytes()[1], uuid.as_bytes()[2], uuid.as_bytes()[3]];
        frame.extend_from_slice(&mask);
        frame.extend(payload.iter().enumerate().map(|(index, byte)| byte ^ mask[index % 4]));
        self.stream.write_all(&frame).await?;
        self.stream.flush().await?;
        Ok(())
    }

    async fn read_frame(&mut self) -> BackendResult<(bool, u8, Vec<u8>)> {
        let head = self.read_exact_bytes(2).await?;
        let fin = head[0] & 0x80 != 0;
        let opcode = head[0] & 0x0f;
        let masked = head[1] & 0x80 != 0;
        let mut length = usize::from(head[1] & 0x7f);
        if length == 126 {
            let bytes = self.read_exact_bytes(2).await?;
            length = usize::from(u16::from_be_bytes([bytes[0], bytes[1]]));
        } else if length == 127 {
            let bytes = self.read_exact_bytes(8).await?;
            let mut array = [0u8; 8];
            array.copy_from_slice(&bytes);
            length = u64::from_be_bytes(array) as usize;
        }
        if length > MAX_WS_FRAME {
            return Err(BackendError::protocol("WebSocket 帧超出 16 MB 上限", Value::Null));
        }
        let mask = if masked {
            let bytes = self.read_exact_bytes(4).await?;
            Some([bytes[0], bytes[1], bytes[2], bytes[3]])
        } else {
            None
        };
        let mut payload = self.read_exact_bytes(length).await?;
        if let Some(mask) = mask {
            for (index, byte) in payload.iter_mut().enumerate() {
                *byte ^= mask[index % 4];
            }
        }
        Ok((fin, opcode, payload))
    }

    async fn read_text_message(&mut self) -> BackendResult<String> {
        let mut data = Vec::new();
        loop {
            let (fin, opcode, payload) = tokio::time::timeout(Duration::from_secs(30), self.read_frame())
                .await
                .map_err(|_| BackendError::protocol("CDP 响应超时", Value::Null))??;
            match opcode {
                0x9 => {
                    self.send_frame(0xA, &payload).await?;
                }
                0xA => {}
                0x8 => {
                    return Err(BackendError::protocol("CDP WebSocket 已被关闭", Value::Null));
                }
                0x0 | 0x1 | 0x2 => {
                    data.extend_from_slice(&payload);
                    if data.len() > MAX_WS_FRAME {
                        return Err(BackendError::protocol("CDP 响应超出 16 MB 上限", Value::Null));
                    }
                    if fin {
                        return Ok(String::from_utf8_lossy(&data).into_owned());
                    }
                }
                _ => {}
            }
        }
    }

    async fn cdp_call(&mut self, method: &str, params: Value) -> BackendResult<Value> {
        let id = self.next_id;
        self.next_id += 1;
        let message = json!({ "id": id, "method": method, "params": params });
        self.send_frame(0x1, message.to_string().as_bytes()).await?;
        loop {
            let raw = self.read_text_message().await?;
            let value: Value = serde_json::from_str(&raw).map_err(|error| {
                BackendError::protocol(
                    format!("CDP 响应解析失败：{error}"),
                    Value::Null,
                )
            })?;
            if value.get("id").and_then(Value::as_u64) != Some(id) {
                continue;
            }
            if let Some(error) = value.get("error") {
                let message = error
                    .get("message")
                    .and_then(Value::as_str)
                    .unwrap_or("未知错误")
                    .to_string();
                return Err(BackendError::protocol(
                    format!("CDP 调用失败（{method}）：{message}"),
                    error.clone(),
                ));
            }
            return Ok(value.get("result").cloned().unwrap_or(Value::Null));
        }
    }
}

fn validate_browser_url(raw: &str) -> BackendResult<String> {
    let trimmed = raw.trim();
    if trimmed == "about:blank" {
        return Ok(trimmed.to_string());
    }
    let parsed = url::Url::parse(trimmed).map_err(|_| {
        BackendError::validation("URL 格式无效", json!({ "url": trimmed }))
    })?;
    if parsed.scheme() != "http" && parsed.scheme() != "https" {
        return Err(BackendError::validation(
            "仅支持 http / https / about:blank 地址",
            json!({ "url": trimmed }),
        ));
    }
    Ok(trimmed.to_string())
}

async fn target_ws(port: u16, target_id: Option<&str>) -> BackendResult<(String, Value)> {
    let list = cdp_json(port, reqwest::Method::GET, "/json/list").await?;
    let items = list.as_array().cloned().unwrap_or_default();
    let target = items
        .iter()
        .find(|item| {
            if item.get("type").and_then(Value::as_str) != Some("page") {
                return false;
            }
            match target_id {
                Some(id) => item.get("id").and_then(Value::as_str) == Some(id),
                None => true,
            }
        })
        .ok_or_else(|| {
            BackendError::validation(
                "未找到可操作的浏览器标签页",
                json!({ "targetId": target_id }),
            )
        })?;
    let ws_url = target
        .get("webSocketDebuggerUrl")
        .and_then(Value::as_str)
        .ok_or_else(|| BackendError::protocol("标签页缺少 webSocketDebuggerUrl", Value::Null))?
        .to_string();
    let id = target.get("id").cloned().unwrap_or(Value::Null);
    Ok((ws_url, id))
}

fn parse_key_combo(combo: &str) -> BackendResult<(u8, String, String, u32, Option<String>)> {
    let tokens = combo.split('+').map(str::trim).filter(|token| !token.is_empty());
    let mut modifiers: u8 = 0;
    let mut main: Option<String> = None;
    for token in tokens {
        let upper = token.to_ascii_uppercase();
        match upper.as_str() {
            "CTRL" | "CONTROL" => modifiers |= 2,
            "ALT" => modifiers |= 1,
            "SHIFT" => modifiers |= 8,
            "META" | "WIN" | "CMD" | "COMMAND" => modifiers |= 4,
            _ => {
                if main.is_some() {
                    return Err(BackendError::validation(
                        "按键组合只能包含一个主键",
                        json!({ "keys": combo }),
                    ));
                }
                main = Some(upper);
            }
        }
    }
    let main = main.ok_or_else(|| BackendError::validation("缺少主键", json!({ "keys": combo })))?;
    let has_command_modifier = modifiers & (1 | 2 | 4) != 0;
    let result = match main.as_str() {
        "ENTER" | "RETURN" => ("Enter".to_string(), "Enter".to_string(), 13, if has_command_modifier { None } else { Some("\r".to_string()) }),
        "TAB" => ("Tab".to_string(), "Tab".to_string(), 9, None),
        "ESC" | "ESCAPE" => ("Escape".to_string(), "Escape".to_string(), 27, None),
        "BACKSPACE" => ("Backspace".to_string(), "Backspace".to_string(), 8, None),
        "DELETE" | "DEL" => ("Delete".to_string(), "Delete".to_string(), 46, None),
        "SPACE" => (" ".to_string(), "Space".to_string(), 32, if has_command_modifier { None } else { Some(" ".to_string()) }),
        "UP" => ("ArrowUp".to_string(), "ArrowUp".to_string(), 38, None),
        "DOWN" => ("ArrowDown".to_string(), "ArrowDown".to_string(), 40, None),
        "LEFT" => ("ArrowLeft".to_string(), "ArrowLeft".to_string(), 37, None),
        "RIGHT" => ("ArrowRight".to_string(), "ArrowRight".to_string(), 39, None),
        "HOME" => ("Home".to_string(), "Home".to_string(), 36, None),
        "END" => ("End".to_string(), "End".to_string(), 35, None),
        "PGUP" | "PAGEUP" => ("PageUp".to_string(), "PageUp".to_string(), 33, None),
        "PGDN" | "PAGEDOWN" => ("PageDown".to_string(), "PageDown".to_string(), 34, None),
        "INSERT" => ("Insert".to_string(), "Insert".to_string(), 45, None),
        _ => {
            if main.len() == 1 {
                let ch = main.chars().next().unwrap();
                if ch.is_ascii_alphabetic() {
                    let lower = ch.to_ascii_lowercase();
                    (
                        lower.to_string(),
                        format!("Key{}", ch),
                        ch as u32,
                        if has_command_modifier { None } else { Some(lower.to_string()) },
                    )
                } else if ch.is_ascii_digit() {
                    (
                        ch.to_string(),
                        format!("Digit{ch}"),
                        ch as u32,
                        if has_command_modifier { None } else { Some(ch.to_string()) },
                    )
                } else {
                    return Err(BackendError::validation(
                        "不支持的按键",
                        json!({ "keys": combo }),
                    ));
                }
            } else if let Some(number) = main.strip_prefix('F') {
                let index: u32 = number.parse().map_err(|_| {
                    BackendError::validation("不支持的 F 功能键", json!({ "keys": combo }))
                })?;
                if !(1..=12).contains(&index) {
                    return Err(BackendError::validation("仅支持 F1-F12", json!({ "keys": combo })));
                }
                let vk = 111 + index;
                (format!("F{index}"), format!("F{index}"), vk, None)
            } else {
                let (key, code, vk) = match main.as_str() {
                    "COMMA" => (",", "Comma", 188),
                    "PERIOD" => (".", "Period", 190),
                    "SLASH" => ("/", "Slash", 191),
                    "SEMICOLON" => (";", "Semicolon", 186),
                    "APOSTROPHE" => ("'", "Quote", 222),
                    "LBRACKET" => ("[", "BracketLeft", 219),
                    "RBRACKET" => ("]", "BracketRight", 221),
                    "BACKSLASH" => ("\\", "Backslash", 220),
                    "GRAVE" => ("`", "Backquote", 192),
                    "MINUS" => ("-", "Minus", 189),
                    "EQUALS" => ("=", "Equal", 187),
                    "PLUS" => ("+", "NumpadAdd", 107),
                    _ => {
                        return Err(BackendError::validation(
                            "不支持的按键",
                            json!({ "keys": combo }),
                        ));
                    }
                };
                (
                    key.to_string(),
                    code.to_string(),
                    vk,
                    if has_command_modifier { None } else { Some(key.to_string()) },
                )
            }
        }
    };
    Ok((modifiers, result.0, result.1, result.2, result.3))
}

fn args_str<'a>(args: &'a Value, key: &str) -> Option<&'a str> {
    args.get(key).and_then(Value::as_str)
}

fn args_i64(args: &Value, key: &str) -> Option<i64> {
    args.get(key).and_then(Value::as_i64)
}

async fn run_browser_action(root: &Path, action: &str, args: &Value) -> BackendResult<Value> {
    if action == "status" {
        if extension_available().await.is_some() {
            let result = extension_call("status", &json!({})).await?;
            return Ok(json!({
                "ok": true,
                "available": true,
                "mode": "extension",
                "owned": false,
                "tabCount": result.get("tabCount").cloned().unwrap_or(Value::Null),
            }));
        }
    } else if extension_available().await.is_some() {
        if action == "launch" {
            return Ok(json!({ "ok": true, "available": true, "mode": "extension", "owned": false }));
        }
        let result = extension_call(action, args).await?;
        if action == "screenshot" {
            return extension_screenshot_path(root, &result).await;
        }
        return Ok(result);
    }
    match action {
        "status" => {
            let Some(endpoint) = ensure_endpoint(root, false).await? else {
                let executable = find_browser_executable().map(|path| path.display().to_string());
                return Ok(json!({
                    "ok": true,
                    "available": false,
                    "executable": executable,
                    "hint": "未发现调试端点；可调用 launch 启动托管隔离 profile 浏览器，或设置 INFINITE_CANVAS_CDP_ENDPOINT",
                }));
            };
            let version = probe_version(endpoint.port).await.unwrap_or(Value::Null);
            let tabs = list_tabs(endpoint.port).await.unwrap_or(Value::Array(Vec::new()));
            Ok(json!({
                "ok": true,
                "available": true,
                "owned": endpoint.owned,
                "port": endpoint.port,
                "version": version,
                "tabCount": tabs.as_array().map(Vec::len).unwrap_or(0),
            }))
        }
        "launch" => {
            let endpoint = ensure_endpoint(root, true)
                .await?
                .ok_or_else(|| BackendError::protocol("无法建立浏览器调试端点", Value::Null))?;
            let version = probe_version(endpoint.port).await.unwrap_or(Value::Null);
            let tabs = list_tabs(endpoint.port).await.unwrap_or(Value::Array(Vec::new()));
            Ok(json!({
                "ok": true,
                "available": true,
                "owned": endpoint.owned,
                "port": endpoint.port,
                "version": version,
                "tabs": tabs,
            }))
        }
        "tabs" => {
            let endpoint = ensure_endpoint(root, true)
                .await?
                .ok_or_else(|| BackendError::protocol("无法建立浏览器调试端点", Value::Null))?;
            Ok(json!({ "ok": true, "port": endpoint.port, "owned": endpoint.owned, "tabs": list_tabs(endpoint.port).await? }))
        }
        "open" => {
            let raw_url = args_str(args, "url").unwrap_or("");
            let url = validate_browser_url(raw_url)?;
            let endpoint = ensure_endpoint(root, true)
                .await?
                .ok_or_else(|| BackendError::protocol("无法建立浏览器调试端点", Value::Null))?;
            let encoded: String = url::form_urlencoded::byte_serialize(url.as_bytes()).collect();
            let client = reqwest::Client::builder().timeout(Duration::from_secs(10)).build()?;
            let target_url = format!("http://127.0.0.1:{}/json/new?{encoded}", endpoint.port);
            let mut response = client.put(&target_url).send().await?;
            if !response.status().is_success() {
                response = client.get(&target_url).send().await?;
            }
            if !response.status().is_success() {
                return Err(BackendError::protocol(
                    format!("新建标签页失败：HTTP {}", response.status().as_u16()),
                    json!({ "url": url }),
                ));
            }
            let text = response.text().await?;
            let target: Value = serde_json::from_str(&text).map_err(|error| {
                BackendError::protocol(format!("新建标签页响应无效：{error}"), Value::Null)
            })?;
            Ok(json!({
                "ok": true,
                "target": {
                    "id": target.get("id").cloned().unwrap_or(Value::Null),
                    "url": target.get("url").cloned().unwrap_or(Value::Null),
                    "title": target.get("title").cloned().unwrap_or(Value::Null),
                },
                "tabs": list_tabs(endpoint.port).await?,
            }))
        }
        "activate" | "close" => {
            let id = args_str(args, "id").unwrap_or("").trim();
            if id.is_empty() || !id.chars().all(|ch| ch.is_ascii_alphanumeric() || ch == '-' || ch == '_') {
                return Err(BackendError::validation("需要合法的标签页 id", json!({ "id": id })));
            }
            let endpoint = ensure_endpoint(root, true)
                .await?
                .ok_or_else(|| BackendError::protocol("无法建立浏览器调试端点", Value::Null))?;
            let path = format!("/json/{action}/{id}");
            let text = cdp_http(endpoint.port, reqwest::Method::GET, &path).await?;
            Ok(json!({ "ok": true, "detail": text.trim() }))
        }
        "reload" => {
            let endpoint = require_endpoint(root).await?;
            let (ws_url, id) = target_ws(endpoint.port, args_str(args, "id")).await?;
            let mut ws = WsConnection::connect(&ws_url).await?;
            let result = ws.cdp_call("Page.reload", json!({ "ignoreCache": false })).await?;
            Ok(json!({ "ok": true, "id": id, "result": result }))
        }
        "back" => {
            let endpoint = require_endpoint(root).await?;
            let (ws_url, id) = target_ws(endpoint.port, args_str(args, "id")).await?;
            let mut ws = WsConnection::connect(&ws_url).await?;
            let result = ws.cdp_call("Runtime.evaluate", json!({ "expression": "history.back()", "returnByValue": true })).await?;
            Ok(json!({ "ok": true, "id": id, "result": result }))
        }
        "navigate" => {
            let raw_url = args_str(args, "url").unwrap_or("");
            let url = validate_browser_url(raw_url)?;
            let endpoint = require_endpoint(root).await?;
            let (ws_url, id) = target_ws(endpoint.port, args_str(args, "id")).await?;
            let mut ws = WsConnection::connect(&ws_url).await?;
            let result = ws.cdp_call("Page.navigate", json!({ "url": url })).await?;
            Ok(json!({ "ok": true, "id": id, "result": result }))
        }
        "evaluate" => {
            let expression = args_str(args, "expression").unwrap_or("").trim();
            if expression.is_empty() {
                return Err(BackendError::validation("evaluate 需要非空 expression", Value::Null));
            }
            if expression.chars().count() > MAX_EVALUATE_CHARS {
                return Err(BackendError::validation("expression 超出 50000 字符上限", Value::Null));
            }
            let endpoint = require_endpoint(root).await?;
            let (ws_url, id) = target_ws(endpoint.port, args_str(args, "id")).await?;
            let mut ws = WsConnection::connect(&ws_url).await?;
            let result = ws
                .cdp_call(
                    "Runtime.evaluate",
                    json!({ "expression": expression, "awaitPromise": true, "returnByValue": true }),
                )
                .await?;
            let exception = result.get("exceptionDetails").cloned();
            let value = result
                .get("result")
                .and_then(|entry| entry.get("value"))
                .cloned()
                .unwrap_or(Value::Null);
            let description = result
                .get("result")
                .and_then(|entry| entry.get("description"))
                .cloned()
                .unwrap_or(Value::Null);
            Ok(json!({
                "ok": exception.is_none(),
                "id": id,
                "value": value,
                "description": description,
                "exceptionDetails": exception,
            }))
        }
        "screenshot" => {
            let endpoint = require_endpoint(root).await?;
            let (ws_url, id) = target_ws(endpoint.port, args_str(args, "id")).await?;
            let mut ws = WsConnection::connect(&ws_url).await?;
            let result = ws
                .cdp_call("Page.captureScreenshot", json!({ "format": "png", "captureBeyondViewport": false }))
                .await?;
            let encoded = result
                .get("data")
                .and_then(Value::as_str)
                .ok_or_else(|| BackendError::protocol("截图响应缺少 data", Value::Null))?;
            let bytes = base64::engine::general_purpose::STANDARD
                .decode(encoded)
                .map_err(|error| BackendError::protocol(format!("截图 base64 解码失败：{error}"), Value::Null))?;
            let dir = root.join("shots");
            tokio::fs::create_dir_all(&dir).await.map_err(BackendError::from)?;
            let path = dir.join(format!("tab-{}.png", uuid::Uuid::new_v4().simple()));
            tokio::fs::write(&path, &bytes).await.map_err(BackendError::from)?;
            Ok(json!({ "ok": true, "id": id, "path": path.to_string_lossy(), "bytes": bytes.len() }))
        }
        "click" => {
            let x = args_i64(args, "x").ok_or_else(|| BackendError::validation("click 需要整数 x / y", Value::Null))?;
            let y = args_i64(args, "y").ok_or_else(|| BackendError::validation("click 需要整数 x / y", Value::Null))?;
            let button = match args_str(args, "button").unwrap_or("left") {
                "right" => "right",
                "middle" => "middle",
                _ => "left",
            };
            let count = args_i64(args, "count").unwrap_or(1).clamp(1, 3);
            let endpoint = require_endpoint(root).await?;
            let (ws_url, id) = target_ws(endpoint.port, args_str(args, "id")).await?;
            let mut ws = WsConnection::connect(&ws_url).await?;
            ws.cdp_call("Input.dispatchMouseEvent", json!({ "type": "mouseMoved", "x": x, "y": y })).await?;
            for _ in 0..count {
                ws.cdp_call("Input.dispatchMouseEvent", json!({ "type": "mousePressed", "x": x, "y": y, "button": button, "clickCount": 1 })).await?;
                ws.cdp_call("Input.dispatchMouseEvent", json!({ "type": "mouseReleased", "x": x, "y": y, "button": button, "clickCount": 1 })).await?;
            }
            Ok(json!({ "ok": true, "id": id, "x": x, "y": y, "button": button }))
        }
        "type" => {
            let text = args_str(args, "text").unwrap_or("");
            if text.chars().count() > MAX_TYPE_CHARS {
                return Err(BackendError::validation("单次输入超出 20000 字符上限", Value::Null));
            }
            let endpoint = require_endpoint(root).await?;
            let (ws_url, id) = target_ws(endpoint.port, args_str(args, "id")).await?;
            let mut ws = WsConnection::connect(&ws_url).await?;
            ws.cdp_call("Input.insertText", json!({ "text": text })).await?;
            Ok(json!({ "ok": true, "id": id, "typedChars": text.chars().count() }))
        }
        "key" => {
            let keys = args_str(args, "keys").unwrap_or("").trim();
            if keys.is_empty() {
                return Err(BackendError::validation("key 需要非空 keys（如 CTRL+S）", Value::Null));
            }
            let (modifiers, key, code, vk, text) = parse_key_combo(keys)?;
            let endpoint = require_endpoint(root).await?;
            let (ws_url, id) = target_ws(endpoint.port, args_str(args, "id")).await?;
            let mut ws = WsConnection::connect(&ws_url).await?;
            let mut down = json!({
                "type": "keyDown",
                "modifiers": modifiers,
                "key": key,
                "code": code,
                "windowsVirtualKeyCode": vk,
                "nativeVirtualKeyCode": vk,
            });
            if let Some(text) = &text {
                down["text"] = Value::String(text.clone());
            }
            ws.cdp_call("Input.dispatchKeyEvent", down).await?;
            ws.cdp_call(
                "Input.dispatchKeyEvent",
                json!({
                    "type": "keyUp",
                    "modifiers": modifiers,
                    "key": key,
                    "code": code,
                    "windowsVirtualKeyCode": vk,
                    "nativeVirtualKeyCode": vk,
                }),
            )
            .await?;
            Ok(json!({ "ok": true, "id": id, "keys": keys }))
        }
        _ => Err(BackendError::validation(
            format!("不支持的浏览器桥接操作：{action}"),
            json!({ "action": action }),
        )),
    }
}

async fn require_endpoint(root: &Path) -> BackendResult<CdpEndpoint> {
    ensure_endpoint(root, true)
        .await?
        .ok_or_else(|| BackendError::protocol("无法建立浏览器调试端点", Value::Null))
}

/// 统一 Chrome/Edge 标签页级桥接入口。
#[tauri::command]
pub async fn desktop_chrome_bridge(
    app: tauri::AppHandle,
    action: String,
    args: Option<Value>,
) -> CommandResult<Value> {
    if !super::general_settings::is_computer_use_enabled()
        || !super::general_settings::is_computer_browser_allowed()
    {
        return Err(BackendError::validation(
            "已在「设置 → 操作电脑」中关闭「操作电脑」或「浏览器」权限",
            Value::Null,
        ))
        .command();
    }
    let root = app
        .path()
        .app_local_data_dir()
        .map_err(|error| BackendError::Conflict(error.to_string()))
        .map(|dir| dir.join("desktop-agent").join("chrome-bridge"))
        .command()?;
    let action = action.trim().to_ascii_lowercase();
    let args = args.unwrap_or(Value::Null);
    run_browser_action(&root, &action, &args).await.command()
}

fn read_broker_endpoint_value() -> Option<String> {
    let endpoint = read_broker_endpoint();
    if endpoint.is_none() {
        // 兼容 kernel 尚未写入发现文件的短暂窗口。
        let _ = std::fs::metadata(broker_discovery_path()?);
    }
    endpoint
}

/// Chrome Native Messaging 宿主模式：在扩展与本地 kernel broker 之间转发指令/响应。
pub fn run_native_host_cli() {
    use std::io::{Read as _, Write as _};
    let (sender, mut receiver) = tokio::sync::mpsc::unbounded_channel::<Value>();
    std::thread::spawn(move || {
        let mut stdin = std::io::stdin();
        loop {
            let mut length_bytes = [0u8; 4];
            if stdin.read_exact(&mut length_bytes).is_err() {
                std::process::exit(0);
            }
            let length = u32::from_le_bytes(length_bytes) as usize;
            if length == 0 || length > 4 * 1024 * 1024 {
                std::process::exit(0);
            }
            let mut body = vec![0u8; length];
            if stdin.read_exact(&mut body).is_err() {
                std::process::exit(0);
            }
            if let Ok(value) = serde_json::from_slice::<Value>(&body) {
                let _ = sender.send(value);
            }
        }
    });
    let Ok(runtime) = tokio::runtime::Builder::new_current_thread().enable_all().build() else {
        return;
    };
    runtime.block_on(async move {
        let Ok(client) = reqwest::Client::builder()
            .timeout(Duration::from_secs(5))
            .build()
        else {
            return;
        };
        let mut endpoint = read_broker_endpoint_value();
        let mut stdout = std::io::stdout();
        loop {
            while let Ok(message) = receiver.try_recv() {
                if let Some(base) = endpoint.as_deref() {
                    let id = message.get("id").cloned().unwrap_or(Value::Null);
                    let result = message.get("result").cloned().unwrap_or(Value::Null);
                    let _ = client
                        .post(format!("{base}/chrome-bridge/respond"))
                        .json(&json!({ "id": id, "result": result }))
                        .send()
                        .await;
                }
            }
            if endpoint.is_none() {
                endpoint = read_broker_endpoint_value();
            }
            let mut clear_endpoint = false;
            if let Some(base) = endpoint.as_deref() {
                let poll_url = format!("{base}/chrome-bridge/poll");
                match client.post(poll_url).json(&json!({})).send().await {
                    Ok(response) if response.status().is_success() => {
                        if let Ok(value) = response.json::<Value>().await {
                            let command = value.get("command").cloned().unwrap_or(Value::Null);
                            if !command.is_null() {
                                let body = serde_json::to_vec(&command).unwrap_or_default();
                                let mut frame = Vec::with_capacity(body.len() + 4);
                                frame.extend_from_slice(&(body.len() as u32).to_le_bytes());
                                frame.extend_from_slice(&body);
                                if stdout.write_all(&frame).and_then(|_| stdout.flush()).is_err() {
                                    std::process::exit(0);
                                }
                            }
                        }
                    }
                    _ => {
                        clear_endpoint = true;
                    }
                }
            }
            if clear_endpoint {
                endpoint = None;
            }
            tokio::time::sleep(Duration::from_millis(200)).await;
        }
    });
}

/// 安装本地 Chrome/Edge 桥接扩展文件并注册 Native Messaging Host。
#[tauri::command]
pub async fn desktop_chrome_extension_install(app: tauri::AppHandle) -> CommandResult<Value> {
    let root = app
        .path()
        .app_local_data_dir()
        .map_err(|error| BackendError::Conflict(error.to_string()))
        .map(|dir| dir.join("desktop-agent").join("chrome-bridge"))
        .command()?;
    let extension_dir = root.join("extension");
    let shots_dir = root.join("shots");
    tokio::fs::create_dir_all(&extension_dir)
        .await
        .map_err(BackendError::from)
        .command()?;
    tokio::fs::create_dir_all(&shots_dir)
        .await
        .map_err(BackendError::from)
        .command()?;
    tokio::fs::write(extension_dir.join("manifest.json"), EXTENSION_MANIFEST)
        .await
        .map_err(BackendError::from)
        .command()?;
    tokio::fs::write(extension_dir.join("background.js"), EXTENSION_BACKGROUND)
        .await
        .map_err(BackendError::from)
        .command()?;
    let executable = std::env::current_exe()
        .map_err(|error| BackendError::Conflict(error.to_string()))
        .command()?;
    let launcher_path: PathBuf;
    #[cfg(windows)]
    {
        launcher_path = root.join("native-host.bat");
        let content = format!(
            "@echo off\r\n\"{}\" --chrome-native-host %*\r\n",
            executable.display()
        );
        tokio::fs::write(&launcher_path, content).await.map_err(BackendError::from).command()?;
    }
    #[cfg(not(windows))]
    {
        launcher_path = root.join("native-host.sh");
        let content = format!(
            "#!/bin/sh\nexec \"{}\" --chrome-native-host \"$@\"\n",
            executable.display()
        );
        tokio::fs::write(&launcher_path, content).await.map_err(BackendError::from).command()?;
        #[cfg(unix)]
        {
            use std::os::unix::fs::PermissionsExt as _;
            let _ = std::fs::set_permissions(&launcher_path, std::fs::Permissions::from_mode(0o755));
        }
    }
    let manifest_path = root.join("native-host-manifest.json");
    let host_manifest = json!({
        "name": CHROME_NATIVE_HOST_NAME,
        "description": "Infinite Canvas Chrome Bridge Native Host",
        "path": launcher_path.to_string_lossy(),
        "type": "stdio",
        "allowed_origins": [format!("chrome-extension://{CHROME_EXTENSION_ID}/")],
    });
    tokio::fs::write(
        &manifest_path,
        serde_json::to_vec_pretty(&host_manifest)
            .map_err(BackendError::from)
            .command()?,
    )
    .await
    .map_err(BackendError::from)
    .command()?;

    let mut registered: Vec<String> = Vec::new();
    #[cfg(windows)]
    {
        for key in [
            "Software\\Google\\Chrome\\NativeMessagingHosts\\com.infinite_canvas.chrome_bridge",
            "Software\\Microsoft\\Edge\\NativeMessagingHosts\\com.infinite_canvas.chrome_bridge",
            "Software\\Chromium\\NativeMessagingHosts\\com.infinite_canvas.chrome_bridge",
        ] {
            let hive_key = format!("HKCU\\{key}");
            let manifest_text = manifest_path.to_string_lossy().into_owned();
            let output = std::process::Command::new("reg")
                .args([
                    "add",
                    hive_key.as_str(),
                    "/ve",
                    "/t",
                    "REG_SZ",
                    "/d",
                    manifest_text.as_str(),
                    "/f",
                ])
                .stdin(std::process::Stdio::null())
                .stdout(std::process::Stdio::null())
                .stderr(std::process::Stdio::null())
                .output();
            if matches!(output, Ok(result) if result.status.success()) {
                registered.push(key.to_string());
            }
        }
    }
    #[cfg(target_os = "macos")]
    {
        if let Some(home) = dirs::home_dir() {
            for relative in [
                "Library/Application Support/Google/Chrome/NativeMessagingHosts",
                "Library/Application Support/Microsoft Edge/NativeMessagingHosts",
                "Library/Application Support/Chromium/NativeMessagingHosts",
            ] {
                let dir = home.join(relative);
                if std::fs::create_dir_all(&dir).is_ok() {
                    let target = dir.join("com.infinite_canvas.chrome_bridge.json");
                    if std::fs::copy(&manifest_path, &target).is_ok() {
                        registered.push(target.to_string_lossy().into_owned());
                    }
                }
            }
        }
    }
    #[cfg(all(unix, not(target_os = "macos")))]
    {
        if let Some(config) = dirs::config_dir() {
            for relative in [
                "google-chrome/NativeMessagingHosts",
                "microsoft-edge/NativeMessagingHosts",
                "chromium/NativeMessagingHosts",
            ] {
                let dir = config.join(relative);
                if std::fs::create_dir_all(&dir).is_ok() {
                    let target = dir.join("com.infinite_canvas.chrome_bridge.json");
                    if std::fs::copy(&manifest_path, &target).is_ok() {
                        registered.push(target.to_string_lossy().into_owned());
                    }
                }
            }
        }
    }

    Ok(json!({
        "ok": true,
        "extensionId": CHROME_EXTENSION_ID,
        "extensionPath": extension_dir.to_string_lossy(),
        "manifestPath": manifest_path.to_string_lossy(),
        "launcherPath": launcher_path.to_string_lossy(),
        "registered": registered,
        "instructions": "在 Chrome 打开 chrome://extensions（Edge 打开 edge://extensions），开启「开发者模式」，点击「加载已解压的扩展程序」并选择 extensionPath；加载后扩展会通过 Native Messaging 自动连接。",
    }))
    .command()
}
