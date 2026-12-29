//! 桌面首页的本地能力（自有实现，替代原版云端审核与私有网关）：
//! - 聊天文档暂存：扩展名白名单 + 20 MB 上限 + 本地魔数审核 + SHA-256 内容寻址落盘
//! - 出站上传授权：全局 / 项目两档持久化授权状态
//! - 首页预设：读取用户可编辑的 `agent-presets.json` 覆盖配置

use std::path::{Path, PathBuf};
use std::sync::{LazyLock, Mutex};

use regex::Regex;
use serde::{Deserialize, Serialize};
use serde_json::json;
use sha2::{Digest as _, Sha256};
use tauri::{AppHandle, Manager as _};

use super::error::{BackendError, BackendResult, CommandResult, IntoCommandResult as _};

const MAX_DOCUMENT_BYTES: usize = 20 * 1024 * 1024;
const MAX_PRESETS_BYTES: u64 = 256 * 1024;
const DOCUMENT_EXTENSIONS: &[&str] = &["pdf", "docx", "doc", "md", "markdown", "txt", "rtf"];

static DOCUMENT_ID: LazyLock<Regex> = LazyLock::new(|| {
    Regex::new(r"^(pdf|docx|doc|md|markdown|txt|rtf)-[0-9a-f]{64}$").expect("文档 ID 正则合法")
});
static CONSENT_LOCK: Mutex<()> = Mutex::new(());

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct StagedChatDocument {
    pub document_id: String,
    pub file_name: String,
    pub mime_type: String,
    pub byte_size: u64,
    pub path: String,
}

#[derive(Debug, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
struct DocumentMeta {
    file_name: String,
    mime_type: String,
    byte_size: u64,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct UploadConsentStatus {
    pub allowed: bool,
    /// `none` | `project` | `global`
    pub scope: &'static str,
    pub project_count: u32,
}

#[derive(Debug, Default, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", default)]
struct UploadConsentFile {
    global: bool,
    projects: Vec<String>,
}

fn data_root(app: &AppHandle) -> BackendResult<PathBuf> {
    app.path()
        .app_local_data_dir()
        .map(|dir| dir.join("desktop-agent"))
        .map_err(|error| BackendError::Conflict(error.to_string()))
}

fn io_error(error: impl std::fmt::Display) -> BackendError {
    BackendError::Conflict(error.to_string())
}

fn document_mime(ext: &str) -> &'static str {
    match ext {
        "pdf" => "application/pdf",
        "docx" => "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
        "doc" => "application/msword",
        "md" | "markdown" => "text/markdown",
        "rtf" => "application/rtf",
        _ => "text/plain",
    }
}

/// 本地内容审核：校验文件头魔数与文本编码，拒绝改扩展名伪装与空文件。
fn audit_document(ext: &str, bytes: &[u8]) -> Result<(), &'static str> {
    if bytes.is_empty() {
        return Err("文档为空");
    }
    let header_ok = match ext {
        "pdf" => bytes.starts_with(b"%PDF-"),
        "docx" => bytes.starts_with(b"PK\x03\x04"),
        "doc" => bytes.starts_with(&[0xD0, 0xCF, 0x11, 0xE0, 0xA1, 0xB1, 0x1A, 0xE1]),
        "rtf" => bytes.starts_with(b"{\\rtf"),
        _ => {
            let text = bytes.strip_prefix(&[0xEF, 0xBB, 0xBF]).unwrap_or(bytes);
            !text.contains(&0) && std::str::from_utf8(text).is_ok()
        }
    };
    if header_ok {
        Ok(())
    } else {
        Err("文档内容与扩展名不符或编码无法识别")
    }
}

fn stage_document_blocking(
    root: PathBuf,
    file_name: String,
    bytes: Vec<u8>,
) -> BackendResult<StagedChatDocument> {
    let ext = Path::new(&file_name)
        .extension()
        .and_then(|value| value.to_str())
        .map(str::to_ascii_lowercase)
        .unwrap_or_default();
    if !DOCUMENT_EXTENSIONS.contains(&ext.as_str()) {
        return Err(BackendError::validation(
            "仅支持 pdf / docx / doc / md / markdown / txt / rtf 文档",
            json!({ "extension": ext }),
        ));
    }
    if bytes.len() > MAX_DOCUMENT_BYTES {
        return Err(BackendError::validation(
            "文档超出 20 MB 上限",
            json!({ "byteSize": bytes.len() }),
        ));
    }
    audit_document(&ext, &bytes)
        .map_err(|reason| BackendError::validation(reason, json!({ "fileName": file_name })))?;

    let document_id = format!("{ext}-{}", hex::encode(Sha256::digest(&bytes)));
    let dir = root.join("chat-documents");
    std::fs::create_dir_all(&dir).map_err(io_error)?;
    let target = dir.join(format!("{document_id}.{ext}"));
    let meta_path = dir.join(format!("{document_id}.json"));
    let mime_type = document_mime(&ext).to_string();
    if !target.exists() {
        std::fs::write(&target, &bytes).map_err(io_error)?;
    }
    let display_name = Path::new(&file_name)
        .file_name()
        .and_then(|value| value.to_str())
        .unwrap_or("document")
        .to_string();
    let meta = DocumentMeta {
        file_name: display_name.clone(),
        mime_type: mime_type.clone(),
        byte_size: bytes.len() as u64,
    };
    std::fs::write(&meta_path, serde_json::to_vec(&meta).map_err(io_error)?).map_err(io_error)?;
    Ok(StagedChatDocument {
        document_id,
        file_name: display_name,
        mime_type,
        byte_size: bytes.len() as u64,
        path: target.to_string_lossy().into_owned(),
    })
}

#[tauri::command]
pub async fn desktop_chat_document_stage(
    app: AppHandle,
    file_name: String,
    bytes: Vec<u8>,
) -> CommandResult<StagedChatDocument> {
    let root = data_root(&app).command()?;
    tauri::async_runtime::spawn_blocking(move || stage_document_blocking(root, file_name, bytes))
        .await
        .map_err(io_error)
        .and_then(|result| result)
        .command()
}

#[tauri::command]
pub async fn desktop_chat_document_resolve(
    app: AppHandle,
    document_id: String,
) -> CommandResult<StagedChatDocument> {
    if !DOCUMENT_ID.is_match(&document_id) {
        return Err(BackendError::validation("文档标识不合法", json!({ "documentId": document_id })))
            .command();
    }
    let dir = data_root(&app).command()?.join("chat-documents");
    tauri::async_runtime::spawn_blocking(move || -> BackendResult<StagedChatDocument> {
        let ext = document_id.split('-').next().unwrap_or_default();
        let target = dir.join(format!("{document_id}.{ext}"));
        let meta: DocumentMeta = serde_json::from_slice(
            &std::fs::read(dir.join(format!("{document_id}.json"))).map_err(io_error)?,
        )
        .map_err(io_error)?;
        if !target.is_file() {
            return Err(BackendError::validation("暂存文档已被清理", json!({ "documentId": document_id })));
        }
        Ok(StagedChatDocument {
            document_id,
            file_name: meta.file_name,
            mime_type: meta.mime_type,
            byte_size: meta.byte_size,
            path: target.to_string_lossy().into_owned(),
        })
    })
    .await
    .map_err(io_error)
    .and_then(|result| result)
    .command()
}

/// 读取用户自定义的首页预设；文件不存在返回 `None`，由前端回退内置预设。
#[tauri::command]
pub async fn desktop_agent_presets_read(app: AppHandle) -> CommandResult<Option<String>> {
    let path = data_root(&app).command()?.join("agent-presets.json");
    tauri::async_runtime::spawn_blocking(move || -> BackendResult<Option<String>> {
        let Ok(meta) = std::fs::metadata(&path) else {
            return Ok(None);
        };
        if !meta.is_file() || meta.len() > MAX_PRESETS_BYTES {
            return Ok(None);
        }
        Ok(Some(std::fs::read_to_string(&path).map_err(io_error)?))
    })
    .await
    .map_err(io_error)
    .and_then(|result| result)
    .command()
}

fn consent_path(app: &AppHandle) -> BackendResult<PathBuf> {
    Ok(data_root(app)?.join("upload-consent.json"))
}

fn read_consent(path: &Path) -> UploadConsentFile {
    std::fs::read(path)
        .ok()
        .and_then(|raw| serde_json::from_slice(&raw).ok())
        .unwrap_or_default()
}

#[tauri::command]
pub async fn desktop_upload_consent_status(
    app: AppHandle,
    project_id: Option<String>,
) -> CommandResult<UploadConsentStatus> {
    let path = consent_path(&app).command()?;
    tauri::async_runtime::spawn_blocking(move || {
        let _guard = CONSENT_LOCK.lock().unwrap_or_else(|poison| poison.into_inner());
        let file = read_consent(&path);
        let scope = if file.global {
            "global"
        } else if project_id.is_some_and(|id| file.projects.contains(&id)) {
            "project"
        } else {
            "none"
        };
        UploadConsentStatus {
            allowed: scope != "none",
            scope,
            project_count: file.projects.len() as u32,
        }
    })
    .await
    .map_err(io_error)
    .command()
}

/// `scope`：`global` 或 `project`（需 `project_id`）；`granted=false` 表示撤销。
#[tauri::command]
pub async fn desktop_upload_consent_set(
    app: AppHandle,
    scope: String,
    project_id: Option<String>,
    granted: bool,
) -> CommandResult<UploadConsentStatus> {
    let path = consent_path(&app).command()?;
    let project = match (scope.as_str(), project_id) {
        ("global", _) => None,
        ("project", Some(id)) if !id.trim().is_empty() => Some(id),
        _ => {
            return Err(BackendError::validation(
                "授权档位无效：project 档位必须提供项目 ID",
                json!({ "scope": scope }),
            ))
            .command();
        }
    };
    tauri::async_runtime::spawn_blocking(move || -> BackendResult<UploadConsentStatus> {
        let _guard = CONSENT_LOCK.lock().unwrap_or_else(|poison| poison.into_inner());
        let mut file = read_consent(&path);
        match &project {
            None => file.global = granted,
            Some(id) => {
                file.projects.retain(|existing| existing != id);
                if granted {
                    file.projects.push(id.clone());
                }
            }
        }
        if let Some(parent) = path.parent() {
            std::fs::create_dir_all(parent).map_err(io_error)?;
        }
        std::fs::write(&path, serde_json::to_vec_pretty(&file).map_err(io_error)?).map_err(io_error)?;
        let scope = if file.global {
            "global"
        } else if project.is_some_and(|id| file.projects.contains(&id)) {
            "project"
        } else {
            "none"
        };
        Ok(UploadConsentStatus {
            allowed: scope != "none",
            scope,
            project_count: file.projects.len() as u32,
        })
    })
    .await
    .map_err(io_error)
    .and_then(|result| result)
    .command()
}

/// 清除所有项目级上传授权，保留全局档位。
#[tauri::command]
pub async fn desktop_upload_consent_clear_projects(
    app: AppHandle,
) -> CommandResult<UploadConsentStatus> {
    let path = consent_path(&app).command()?;
    tauri::async_runtime::spawn_blocking(move || -> BackendResult<UploadConsentStatus> {
        let _guard = CONSENT_LOCK.lock().unwrap_or_else(|poison| poison.into_inner());
        let mut file = read_consent(&path);
        file.projects.clear();
        if let Some(parent) = path.parent() {
            std::fs::create_dir_all(parent).map_err(io_error)?;
        }
        std::fs::write(&path, serde_json::to_vec_pretty(&file).map_err(io_error)?).map_err(io_error)?;
        let scope = if file.global { "global" } else { "none" };
        Ok(UploadConsentStatus {
            allowed: file.global,
            scope,
            project_count: 0,
        })
    })
    .await
    .map_err(io_error)
    .and_then(|result| result)
    .command()
}
