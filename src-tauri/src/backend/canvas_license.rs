use std::{
    path::Path,
    sync::{Arc, RwLock},
    time::{Duration, Instant},
};

use base64::{Engine as _, engine::general_purpose::URL_SAFE_NO_PAD};
use chrono::Utc;
use ring::signature::{ECDSA_P256_SHA256_FIXED, UnparsedPublicKey};
use serde::{Deserialize, Serialize};
use serde_json::json;
use sha2::{Digest, Sha256};
use tauri::{AppHandle, Emitter as _, State};
use tokio::sync::Mutex;
use url::Url;

use super::{
    BackendState,
    credentials::CredentialStore,
    error::{BackendError, BackendResult, CommandResult, IntoCommandResult as _},
};

const CREDENTIAL_REF: &str = "partner-activation-v1";
const CHANGE_EVENT: &str = "canvas-license-changed";
const REFRESH_INTERVAL: Duration = Duration::from_secs(300);
const MAX_LEASE_SECONDS: i64 = 86_400;

pub const REQUIRED: bool = cfg!(feature = "partner-license");

#[derive(Clone, Copy, Debug, Deserialize, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub enum LicenseMode {
    Unrestricted,
    Checking,
    ActivationRequired,
    Active,
    Disabled,
    Invalid,
    Expired,
}

#[derive(Clone, Copy, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct LicenseStatus {
    mode: LicenseMode,
    expires_at: Option<i64>,
}

#[derive(Clone, Copy, Deserialize, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
enum LicenseDenial {
    Disabled,
    Invalid,
}

#[derive(Clone, Deserialize, Serialize)]
struct StoredActivation {
    code: String,
    lease: Option<String>,
    denial: Option<LicenseDenial>,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct LeaseClaims {
    product: String,
    code_hash: String,
    issued_at: i64,
    expires_at: i64,
}

struct VerifiedLease {
    expires_at: i64,
    valid_until: Instant,
}

impl VerifiedLease {
    fn is_current(&self) -> bool {
        Utc::now().timestamp() < self.expires_at && Instant::now() < self.valid_until
    }
}

struct LocalLicense {
    record: Option<StoredActivation>,
    verified: Option<VerifiedLease>,
    checking: bool,
}

struct PartnerLicense {
    endpoint: Url,
    public_key: Vec<u8>,
    client: reqwest::Client,
    credentials: CredentialStore,
    local: RwLock<LocalLicense>,
    network_lock: Mutex<()>,
}

#[derive(Clone)]
pub struct CanvasLicense(Option<Arc<PartnerLicense>>);

enum LeaseReply {
    Granted(String, VerifiedLease),
    Denied(LicenseDenial),
    Unavailable,
}

fn license_error(message: &str) -> BackendError {
    BackendError::validation(message, json!({ "code": "canvas_license_required" }))
}

pub fn creation_error() -> BackendError {
    license_error("无限画布创作权限不可用。请重新校验授权或联系管理员。")
}

fn valid_code(code: &str) -> bool {
    code.len() == 35
        && code.strip_prefix("ic_").is_some_and(|value| {
            value
                .bytes()
                .all(|byte| byte.is_ascii_alphanumeric() || matches!(byte, b'-' | b'_'))
        })
}

impl CanvasLicense {
    pub fn new(data_directory: &Path) -> BackendResult<Self> {
        if !REQUIRED {
            return Ok(Self(None));
        }
        let origin = Url::parse(env!("IC_LICENSE_ORIGIN"))
            .map_err(|_| license_error("合作版授权服务地址无效。"))?;
        let local_dev = cfg!(debug_assertions)
            && origin.scheme() == "http"
            && matches!(origin.host_str(), Some("127.0.0.1" | "localhost" | "[::1]"));
        if (origin.scheme() != "https" && !local_dev)
            || origin.host_str().is_none()
            || !origin.username().is_empty()
            || origin.password().is_some()
            || origin.path() != "/"
            || origin.query().is_some()
            || origin.fragment().is_some()
        {
            return Err(license_error("合作版授权需要有效的 HTTPS 服务地址。"));
        }
        let endpoint = origin
            .join("api/canvas-license/lease")
            .map_err(|_| license_error("合作版授权服务地址无效。"))?;
        let public_key = URL_SAFE_NO_PAD
            .decode(env!("IC_LICENSE_PUBLIC_KEY"))
            .ok()
            .filter(|key| key.len() == 65 && key[0] == 4)
            .ok_or_else(|| license_error("合作版授权公钥无效。"))?;
        let credentials = CredentialStore::file(data_directory.join("partner-activation.json"));
        let record = credentials
            .get(CREDENTIAL_REF)
            .ok()
            .and_then(|value| serde_json::from_str::<StoredActivation>(&value).ok())
            .filter(|record| valid_code(&record.code));
        let verified = record.as_ref().and_then(|record| {
            record
                .lease
                .as_deref()
                .and_then(|lease| verify_lease(&public_key, &record.code, lease))
        });
        let client = reqwest::Client::builder()
            .timeout(Duration::from_secs(6))
            .redirect(reqwest::redirect::Policy::none())
            .build()?;
        Ok(Self(Some(Arc::new(PartnerLicense {
            endpoint,
            public_key,
            client,
            credentials,
            local: RwLock::new(LocalLicense {
                checking: record.is_some(),
                record,
                verified,
            }),
            network_lock: Mutex::new(()),
        }))))
    }

    pub fn status(&self) -> LicenseStatus {
        let Some(partner) = &self.0 else {
            return LicenseStatus { mode: LicenseMode::Unrestricted, expires_at: None };
        };
        let local = partner.local.read().unwrap_or_else(|error| error.into_inner());
        let mode = if local.checking {
            LicenseMode::Checking
        } else if let Some(record) = &local.record {
            if let Some(denial) = record.denial {
                match denial {
                    LicenseDenial::Disabled => LicenseMode::Disabled,
                    LicenseDenial::Invalid => LicenseMode::Invalid,
                }
            } else if let Some(lease) = local.verified.as_ref().filter(|lease| lease.is_current()) {
                return LicenseStatus { mode: LicenseMode::Active, expires_at: Some(lease.expires_at) };
            } else {
                LicenseMode::Expired
            }
        } else {
            LicenseMode::ActivationRequired
        };
        LicenseStatus { mode, expires_at: None }
    }

    pub fn require_creation(&self) -> BackendResult<()> {
        match self.status().mode {
            LicenseMode::Active | LicenseMode::Unrestricted => Ok(()),
            _ => Err(creation_error()),
        }
    }

    pub fn start_refreshing(&self, app: AppHandle) {
        if self.0.is_none() {
            return;
        }
        let license = self.clone();
        tauri::async_runtime::spawn(async move {
            let mut interval = tokio::time::interval(REFRESH_INTERVAL);
            interval.set_missed_tick_behavior(tokio::time::MissedTickBehavior::Skip);
            loop {
                interval.tick().await;
                let before = license.status();
                license.refresh().await;
                if before != license.status() {
                    let _ = app.emit(CHANGE_EVENT, ());
                }
            }
        });
    }

    async fn refresh(&self) {
        let Some(partner) = &self.0 else { return };
        let _request = partner.network_lock.lock().await;
        let current = {
            let local = partner.local.read().unwrap_or_else(|error| error.into_inner());
            local.record.clone()
        };
        let Some(record) = current else { return };
        if record.denial == Some(LicenseDenial::Invalid) {
            partner.finish_check();
            return;
        }
        match partner.request(&record.code).await {
            LeaseReply::Granted(lease, verified) => {
                let _ = partner.update(
                    StoredActivation { code: record.code, lease: Some(lease), denial: None },
                    Some(verified),
                    false,
                );
            }
            LeaseReply::Denied(mode) => {
                let _ = partner.update(
                    StoredActivation { code: record.code, lease: None, denial: Some(mode) },
                    None,
                    false,
                );
            }
            LeaseReply::Unavailable => partner.finish_check(),
        }
    }

    async fn activate(&self, code: String) -> BackendResult<()> {
        let Some(partner) = &self.0 else { return Ok(()) };
        let code = code.trim().to_owned();
        if !valid_code(&code) {
            return Err(license_error("请输入有效的画布激活码。"));
        }
        let _request = partner.network_lock.lock().await;
        match partner.request(&code).await {
            LeaseReply::Granted(lease, verified) => partner.update(
                StoredActivation { code, lease: Some(lease), denial: None },
                Some(verified),
                true,
            ),
            LeaseReply::Denied(LicenseDenial::Disabled) => {
                Err(license_error("该激活码对应的创作权限已停用。"))
            }
            LeaseReply::Denied(_) => Err(license_error("激活码无效或已换发。")),
            LeaseReply::Unavailable => Err(license_error("暂时无法连接画布授权服务，请联网后重试。")),
        }
    }
}

impl PartnerLicense {
    fn finish_check(&self) {
        self.local.write().unwrap_or_else(|error| error.into_inner()).checking = false;
    }

    fn update(
        &self,
        record: StoredActivation,
        verified: Option<VerifiedLease>,
        require_persistence: bool,
    ) -> BackendResult<()> {
        if let Err(error) = self.credentials.set(CREDENTIAL_REF, &serde_json::to_string(&record)?) {
            if require_persistence {
                return Err(license_error("无法保存画布授权，请检查本地存储权限后重试。"));
            }
            if record.denial.is_some() {
                let _ = self.credentials.delete(CREDENTIAL_REF);
            }
            tauri_plugin_log::log::warn!("Failed to persist canvas license: {}", error.payload().kind);
        }
        *self.local.write().unwrap_or_else(|error| error.into_inner()) = LocalLicense {
            record: Some(record),
            verified,
            checking: false,
        };
        Ok(())
    }

    async fn request(&self, code: &str) -> LeaseReply {
        let Ok(mut response) = self.client.post(self.endpoint.clone()).bearer_auth(code).send().await else {
            return LeaseReply::Unavailable;
        };
        let status = response.status();
        let mut body = Vec::new();
        loop {
            match response.chunk().await {
                Ok(Some(chunk)) if body.len() + chunk.len() <= 4096 => body.extend_from_slice(&chunk),
                Ok(None) => break,
                _ => return LeaseReply::Unavailable,
            }
        }
        let Ok(body) = serde_json::from_slice::<serde_json::Value>(&body) else {
            return LeaseReply::Unavailable;
        };
        if status.is_success() {
            if let Some(lease) = body["lease"].as_str()
                && let Some(verified) = verify_lease(&self.public_key, code, lease)
            {
                return LeaseReply::Granted(lease.to_owned(), verified);
            }
        } else {
            let mode = match (status.as_u16(), body["error"]["code"].as_str()) {
                (401, Some("canvas_license_invalid")) => Some(LicenseDenial::Invalid),
                (403, Some("canvas_license_disabled")) => Some(LicenseDenial::Disabled),
                _ => None,
            };
            if let Some(mode) = mode {
                return LeaseReply::Denied(mode);
            }
        }
        LeaseReply::Unavailable
    }
}

fn verify_lease(public_key: &[u8], code: &str, lease: &str) -> Option<VerifiedLease> {
    let (payload, signature) = lease.split_once('.')?;
    let signature = URL_SAFE_NO_PAD.decode(signature).ok()?;
    UnparsedPublicKey::new(&ECDSA_P256_SHA256_FIXED, public_key)
        .verify(payload.as_bytes(), &signature)
        .ok()?;
    let claims: LeaseClaims = serde_json::from_slice(&URL_SAFE_NO_PAD.decode(payload).ok()?).ok()?;
    let now = Utc::now().timestamp();
    let validity = claims.expires_at.checked_sub(claims.issued_at)?;
    if claims.product != "infinite-canvas"
        || claims.code_hash != hex::encode(Sha256::digest(code.as_bytes()))
        || !(1..=MAX_LEASE_SECONDS).contains(&validity)
        || claims.issued_at > now + 120
        || claims.expires_at <= now
    {
        return None;
    }
    let remaining = (claims.expires_at - now).min(validity) as u64;
    Some(VerifiedLease {
        expires_at: now + remaining as i64,
        valid_until: Instant::now() + Duration::from_secs(remaining),
    })
}

pub fn allowed_without_creation(command: &str) -> bool {
    matches!(
        command,
        "canvas_license_status"
            | "refresh_canvas_license"
            | "activate_canvas_license"
            | "list_canvas_documents"
            | "get_canvas_document"
            | "focus_main_window"
            | "cancel_forced_window_close"
            | "complete_main_window_close"
            | "get_general_settings"
            | "save_general_settings"
            | "get_cache_status"
            | "clear_app_cache"
            | "send_task_notification"
            | "open_system_notification_settings"
    )
}

#[tauri::command]
pub fn canvas_license_status(state: State<'_, BackendState>) -> LicenseStatus {
    state.license.status()
}

#[tauri::command]
pub async fn refresh_canvas_license(
    app: AppHandle,
    state: State<'_, BackendState>,
) -> CommandResult<LicenseStatus> {
    let before = state.license.status();
    state.license.refresh().await;
    let status = state.license.status();
    if before != status {
        let _ = app.emit(CHANGE_EVENT, ());
    }
    Ok(status)
}

#[tauri::command]
pub async fn activate_canvas_license(
    app: AppHandle,
    state: State<'_, BackendState>,
    code: String,
) -> CommandResult<LicenseStatus> {
    state.license.activate(code).await.command()?;
    let _ = app.emit(CHANGE_EVENT, ());
    Ok(state.license.status())
}
