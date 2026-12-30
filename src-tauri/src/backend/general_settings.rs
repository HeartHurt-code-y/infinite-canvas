use std::{
    fs,
    path::{Path, PathBuf},
    sync::{
        Arc, OnceLock,
        atomic::{AtomicBool, Ordering},
    },
    time::SystemTime,
};

use serde::{Deserialize, Serialize};
use serde_json::json;
use tauri::{AppHandle, Manager as _, State};

use super::{
    BackendState,
    error::{BackendError, BackendResult, CommandResult, IntoCommandResult as _},
    media_proxy,
    thumbnail,
};

pub const GENERAL_SETTINGS_KEY: &str = "general_settings";
pub const MIN_CACHE_LIMIT_MB: u64 = 128;
pub const MAX_CACHE_LIMIT_MB: u64 = 102_400;
pub const DEFAULT_CACHE_LIMIT_MB: u64 = 1024;
const BYTES_PER_MB: u64 = 1024 * 1024;
const TRAY_ID: &str = "main-tray";
const TRAY_MENU_SHOW_ID: &str = "tray_show";
const TRAY_MENU_QUIT_ID: &str = "tray_quit";

#[cfg(any(target_os = "windows", target_os = "macos", target_os = "linux"))]
const AUTOSTART_ID: &str = "InfiniteCanvas";
#[cfg(any(target_os = "macos", target_os = "linux"))]
const AUTOSTART_BUNDLE_ID: &str = "com.infinitecanvas.desktop";

static SHOW_IN_TRAY: AtomicBool = AtomicBool::new(true);
static NOTIFY_GENERATION: AtomicBool = AtomicBool::new(true);
static NOTIFY_EXPORT: AtomicBool = AtomicBool::new(true);
static NOTIFY_DOWNLOAD: AtomicBool = AtomicBool::new(true);
static NOTIFY_AGENT_SYSTEM: AtomicBool = AtomicBool::new(false);
static COMPUTER_USE_ENABLED: AtomicBool = AtomicBool::new(true);
static COMPUTER_ALLOW_LOCAL_FILES: AtomicBool = AtomicBool::new(true);
static COMPUTER_ALLOW_SHELL_COMMAND: AtomicBool = AtomicBool::new(true);
static COMPUTER_ALLOW_OPEN_EXTERNAL: AtomicBool = AtomicBool::new(true);
static COMPUTER_BROWSER_ENABLED: AtomicBool = AtomicBool::new(true);
static COMPUTER_BROWSER_ALLOW_ALL_SITES: AtomicBool = AtomicBool::new(false);
static TRAY_READY: AtomicBool = AtomicBool::new(false);
static QUIT_REQUESTED: AtomicBool = AtomicBool::new(false);

#[derive(Debug, Clone, Copy, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub enum NotificationTaskKind {
    Generation,
    Export,
    Download,
    Agent,
}

#[derive(Debug, Clone, Copy, Serialize, Deserialize, PartialEq, Eq, Default)]
#[serde(rename_all = "camelCase")]
pub enum AgentCompletionNotification {
    #[default]
    InApp,
    System,
    Off,
}

fn default_true() -> bool {
    true
}

fn default_cache_limit_mb() -> u64 {
    DEFAULT_CACHE_LIMIT_MB
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct AuthorizedComputerApp {
    pub id: String,
    pub name: String,
    pub target: String,
    #[serde(default)]
    pub authorized_at: String,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct GeneralSettings {
    #[serde(default = "default_true")]
    pub show_in_tray: bool,
    #[serde(default)]
    pub launch_at_login: bool,
    #[serde(default)]
    pub keep_awake: bool,
    #[serde(default = "default_true")]
    pub auto_download_updates: bool,
    #[serde(default = "default_true")]
    pub notify_generation: bool,
    #[serde(default = "default_true")]
    pub notify_export: bool,
    #[serde(default = "default_true")]
    pub notify_download: bool,
    #[serde(default = "default_true")]
    pub high_performance_canvas: bool,
    #[serde(default)]
    pub agent_auto_generate: bool,
    #[serde(default)]
    pub agent_completion_notification: AgentCompletionNotification,
    #[serde(default = "default_true")]
    pub computer_use_enabled: bool,
    #[serde(default = "default_true")]
    pub computer_allow_local_files: bool,
    #[serde(default = "default_true")]
    pub computer_allow_shell_command: bool,
    #[serde(default = "default_true")]
    pub computer_allow_open_external: bool,
    #[serde(default = "default_true")]
    pub computer_confirm_before_run: bool,
    #[serde(default)]
    pub computer_allow_any_app: bool,
    #[serde(default = "default_true")]
    pub computer_browser_enabled: bool,
    #[serde(default)]
    pub computer_browser_allow_all_sites: bool,
    #[serde(default)]
    pub computer_browser_allowed_sites: Vec<String>,
    #[serde(default)]
    pub computer_browser_blocked_sites: Vec<String>,
    #[serde(default)]
    pub computer_authorized_apps: Vec<AuthorizedComputerApp>,
    #[serde(default = "default_cache_limit_mb")]
    pub cache_limit_mb: u64,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub cache_directory: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub default_project_root: Option<String>,
    #[serde(default)]
    pub previous_project_roots: Vec<String>,
}

impl Default for GeneralSettings {
    fn default() -> Self {
        Self {
            show_in_tray: true,
            launch_at_login: false,
            keep_awake: false,
            auto_download_updates: true,
            notify_generation: true,
            notify_export: true,
            notify_download: true,
            high_performance_canvas: true,
            agent_auto_generate: false,
            agent_completion_notification: AgentCompletionNotification::InApp,
            computer_use_enabled: true,
            computer_allow_local_files: true,
            computer_allow_shell_command: true,
            computer_allow_open_external: true,
            computer_confirm_before_run: true,
            computer_allow_any_app: false,
            computer_browser_enabled: true,
            computer_browser_allow_all_sites: false,
            computer_browser_allowed_sites: Vec::new(),
            computer_browser_blocked_sites: Vec::new(),
            computer_authorized_apps: Vec::new(),
            cache_limit_mb: DEFAULT_CACHE_LIMIT_MB,
            cache_directory: None,
            default_project_root: None,
            previous_project_roots: Vec::new(),
        }
    }
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct ProjectCacheEntry {
    pub canvas_id: String,
    pub title: String,
    pub used_bytes: u64,
    pub file_count: u64,
    pub updated_at: String,
    pub busy: bool,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct CacheStatus {
    pub used_bytes: u64,
    pub preview_cache_bytes: u64,
    pub thumbnail_cache_bytes: u64,
    pub file_count: u64,
    pub active_directory: String,
    pub default_directory: String,
    pub custom_directory: Option<String>,
    pub limit_mb: u64,
    #[serde(default = "default_true")]
    pub directory_available: bool,
    #[serde(default)]
    pub project_caches: Vec<ProjectCacheEntry>,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct SaveGeneralSettingsPatch {
    pub show_in_tray: Option<bool>,
    pub launch_at_login: Option<bool>,
    pub keep_awake: Option<bool>,
    pub auto_download_updates: Option<bool>,
    pub notify_generation: Option<bool>,
    pub notify_export: Option<bool>,
    pub notify_download: Option<bool>,
    pub high_performance_canvas: Option<bool>,
    pub agent_auto_generate: Option<bool>,
    pub agent_completion_notification: Option<AgentCompletionNotification>,
    pub computer_use_enabled: Option<bool>,
    pub computer_allow_local_files: Option<bool>,
    pub computer_allow_shell_command: Option<bool>,
    pub computer_allow_open_external: Option<bool>,
    pub computer_confirm_before_run: Option<bool>,
    pub computer_allow_any_app: Option<bool>,
    pub computer_browser_enabled: Option<bool>,
    pub computer_browser_allow_all_sites: Option<bool>,
    pub computer_browser_allowed_sites: Option<Vec<String>>,
    pub computer_browser_blocked_sites: Option<Vec<String>>,
    pub computer_authorized_apps: Option<Vec<AuthorizedComputerApp>>,
    pub cache_limit_mb: Option<u64>,
    /// 外层 `Some(Some(path))` 设为自定义目录；`Some(None)` 恢复默认目录；`None` 保持不变。
    #[serde(
        default,
        skip_serializing_if = "Option::is_none",
        deserialize_with = "deserialize_double_option"
    )]
    pub cache_directory: Option<Option<String>>,
    /// 外层 `Some(Some(path))` 设为自定义默认项目素材根目录；`Some(None)` 恢复默认。
    #[serde(
        default,
        skip_serializing_if = "Option::is_none",
        deserialize_with = "deserialize_double_option"
    )]
    pub default_project_root: Option<Option<String>>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub previous_project_roots: Option<Vec<String>>,
}

fn deserialize_double_option<'de, D>(deserializer: D) -> Result<Option<Option<String>>, D::Error>
where
    D: serde::Deserializer<'de>,
{
    Ok(Some(Option::<String>::deserialize(deserializer)?))
}

pub fn should_hide_to_tray() -> bool {
    SHOW_IN_TRAY.load(Ordering::SeqCst)
        && TRAY_READY.load(Ordering::SeqCst)
        && !QUIT_REQUESTED.load(Ordering::SeqCst)
}

pub fn is_quit_requested() -> bool {
    QUIT_REQUESTED.load(Ordering::SeqCst)
}

pub fn mark_quit_requested() {
    QUIT_REQUESTED.store(true, Ordering::SeqCst);
}

pub fn clear_quit_requested() {
    QUIT_REQUESTED.store(false, Ordering::SeqCst);
}

fn sync_notification_flags(settings: &GeneralSettings) {
    NOTIFY_GENERATION.store(settings.notify_generation, Ordering::SeqCst);
    NOTIFY_EXPORT.store(settings.notify_export, Ordering::SeqCst);
    NOTIFY_DOWNLOAD.store(settings.notify_download, Ordering::SeqCst);
    NOTIFY_AGENT_SYSTEM.store(
        settings.agent_completion_notification == AgentCompletionNotification::System,
        Ordering::SeqCst,
    );
}

fn sync_computer_use_flags(settings: &GeneralSettings) {
    COMPUTER_USE_ENABLED.store(settings.computer_use_enabled, Ordering::SeqCst);
    COMPUTER_ALLOW_LOCAL_FILES.store(settings.computer_allow_local_files, Ordering::SeqCst);
    COMPUTER_ALLOW_SHELL_COMMAND.store(settings.computer_allow_shell_command, Ordering::SeqCst);
    COMPUTER_ALLOW_OPEN_EXTERNAL.store(settings.computer_allow_open_external, Ordering::SeqCst);
    COMPUTER_BROWSER_ENABLED.store(settings.computer_browser_enabled, Ordering::SeqCst);
    COMPUTER_BROWSER_ALLOW_ALL_SITES
        .store(settings.computer_browser_allow_all_sites, Ordering::SeqCst);
}

pub fn is_computer_use_enabled() -> bool {
    COMPUTER_USE_ENABLED.load(Ordering::SeqCst)
}

pub fn is_computer_browser_allowed() -> bool {
    COMPUTER_BROWSER_ENABLED.load(Ordering::SeqCst)
}

pub fn is_computer_browser_allow_all_sites() -> bool {
    COMPUTER_BROWSER_ALLOW_ALL_SITES.load(Ordering::SeqCst)
}

pub fn is_computer_local_files_allowed() -> bool {
    COMPUTER_USE_ENABLED.load(Ordering::SeqCst) && COMPUTER_ALLOW_LOCAL_FILES.load(Ordering::SeqCst)
}

pub fn is_computer_shell_command_allowed() -> bool {
    COMPUTER_USE_ENABLED.load(Ordering::SeqCst)
        && COMPUTER_ALLOW_SHELL_COMMAND.load(Ordering::SeqCst)
}

pub fn is_computer_open_external_allowed() -> bool {
    COMPUTER_USE_ENABLED.load(Ordering::SeqCst)
        && COMPUTER_ALLOW_OPEN_EXTERNAL.load(Ordering::SeqCst)
}

pub fn is_notification_enabled(kind: NotificationTaskKind) -> bool {
    match kind {
        NotificationTaskKind::Generation => NOTIFY_GENERATION.load(Ordering::SeqCst),
        NotificationTaskKind::Export => NOTIFY_EXPORT.load(Ordering::SeqCst),
        NotificationTaskKind::Download => NOTIFY_DOWNLOAD.load(Ordering::SeqCst),
        NotificationTaskKind::Agent => NOTIFY_AGENT_SYSTEM.load(Ordering::SeqCst),
    }
}

pub fn notify_if_enabled(
    app: &AppHandle,
    kind: NotificationTaskKind,
    title: impl Into<String>,
    body: impl Into<String>,
) {
    if !is_notification_enabled(kind) {
        return;
    }
    use tauri_plugin_notification::NotificationExt as _;
    if let Err(error) = app.notification().builder().title(title).body(body).show() {
        tauri_plugin_log::log::warn!("[notification] 发送系统通知失败: {error}");
    }
}

pub fn load_stored(state: &BackendState) -> BackendResult<GeneralSettings> {
    let mut settings = match state.storage.get_application_setting(GENERAL_SETTINGS_KEY)? {
        Some(raw) => serde_json::from_str::<GeneralSettings>(&raw).unwrap_or_default(),
        None => GeneralSettings::default(),
    };
    settings.cache_limit_mb = settings
        .cache_limit_mb
        .clamp(MIN_CACHE_LIMIT_MB, MAX_CACHE_LIMIT_MB);
    if let Some(dir) = settings.cache_directory.as_deref() {
        let trimmed = dir.trim();
        settings.cache_directory = (!trimmed.is_empty()).then(|| trimmed.to_string());
    }
    Ok(settings)
}

fn save_stored(state: &BackendState, settings: &GeneralSettings) -> BackendResult<()> {
    let serialized = serde_json::to_string(settings)?;
    state
        .storage
        .set_application_setting(GENERAL_SETTINGS_KEY, &serialized)
}

fn default_cache_root(app: &AppHandle) -> BackendResult<PathBuf> {
    Ok(dunce::simplified(&app.path().app_local_data_dir()?).to_path_buf())
}

fn normalize_optional_directory(raw: Option<&str>) -> Option<String> {
    raw.map(str::trim)
        .filter(|value| !value.is_empty())
        .map(str::to_string)
}

fn validate_custom_cache_directory(app: &AppHandle, raw: &str) -> BackendResult<Option<String>> {
    let trimmed = raw.trim();
    if trimmed.is_empty() {
        return Ok(None);
    }
    let path = PathBuf::from(trimmed);
    if !path.is_absolute() {
        return Err(BackendError::validation(
            "缓存位置必须是绝对路径。",
            json!({ "path": trimmed }),
        ));
    }
    let default_root = default_cache_root(app)?;
    let simplified = dunce::simplified(&path).to_path_buf();
    if simplified == default_root {
        return Ok(None);
    }
    let preview_dir = media_proxy::preview_cache_directory(&simplified);
    let thumb_dir = simplified.join("media-thumbnails");
    fs::create_dir_all(&preview_dir).map_err(|error| {
        BackendError::validation(
            "无法创建缓存目录，请检查磁盘空间或权限。",
            json!({ "path": trimmed, "source": error.to_string() }),
        )
    })?;
    fs::create_dir_all(&thumb_dir).map_err(|error| {
        BackendError::validation(
            "无法创建缩略图缓存目录，请检查磁盘空间或权限。",
            json!({ "path": trimmed, "source": error.to_string() }),
        )
    })?;
    let probe = tempfile::NamedTempFile::new_in(&preview_dir).map_err(|error| {
        BackendError::validation(
            "所选缓存目录不可写，请选择其他位置。",
            json!({ "path": trimmed, "source": error.to_string() }),
        )
    })?;
    drop(probe);
    Ok(Some(simplified.to_string_lossy().into_owned()))
}

fn active_cache_root(app: &AppHandle, settings: &GeneralSettings) -> BackendResult<PathBuf> {
    if let Some(custom) = normalize_optional_directory(settings.cache_directory.as_deref()) {
        let path = PathBuf::from(&custom);
        if path.is_absolute() {
            return Ok(dunce::simplified(&path).to_path_buf());
        }
    }
    default_cache_root(app)
}

pub fn apply_cache_runtime(app: &AppHandle, settings: &GeneralSettings) -> BackendResult<PathBuf> {
    let root = active_cache_root(app, settings)?;
    let limit_bytes = settings.cache_limit_mb.saturating_mul(BYTES_PER_MB);
    media_proxy::configure_preview_cache_directory(media_proxy::preview_cache_directory(&root));
    media_proxy::configure_preview_cache_limits(limit_bytes);
    thumbnail::configure_thumbnail_cache_directory(root.join("media-thumbnails"));
    Ok(root)
}

/// 启动时把持久化设置落到系统托盘、防睡眠、缓存目录与上限。
pub fn apply_on_startup(app: &AppHandle, state: &BackendState) {
    let settings = match load_stored(state) {
        Ok(settings) => settings,
        Err(error) => {
            tauri_plugin_log::log::warn!("[general-settings] 读取设置失败，使用默认值: {error}");
            GeneralSettings::default()
        }
    };
    SHOW_IN_TRAY.store(settings.show_in_tray, Ordering::SeqCst);
    sync_notification_flags(&settings);
    sync_computer_use_flags(&settings);
    if settings.show_in_tray {
        if let Err(error) = ensure_tray_icon(app, true) {
            tauri_plugin_log::log::warn!("[general-settings] 初始化系统托盘失败: {error}");
        }
    }
    if let Err(error) = set_keep_awake(settings.keep_awake) {
        tauri_plugin_log::log::warn!("[general-settings] 应用保持电脑唤醒失败: {error}");
    }
    match apply_cache_runtime(app, &settings) {
        Ok(root) => {
            let limit_bytes = settings.cache_limit_mb.saturating_mul(BYTES_PER_MB);
            tauri::async_runtime::spawn_blocking(move || {
                prune_cache_root(&root, limit_bytes);
            });
        }
        Err(error) => {
            tauri_plugin_log::log::warn!("[general-settings] 应用缓存设置失败: {error}");
        }
    }
}

pub fn cleanup_on_exit() {
    if let Err(error) = set_keep_awake(false) {
        tauri_plugin_log::log::warn!("[general-settings] 退出时释放保持唤醒失败: {error}");
    }
}

fn ensure_tray_icon(app: &AppHandle, visible: bool) -> BackendResult<()> {
    use tauri::menu::{MenuBuilder, MenuItemBuilder};
    use tauri::tray::{MouseButton, MouseButtonState, TrayIconBuilder, TrayIconEvent};

    if let Some(existing) = app.tray_by_id(TRAY_ID) {
        existing.set_visible(visible)?;
        TRAY_READY.store(true, Ordering::SeqCst);
        return Ok(());
    }
    if !visible {
        TRAY_READY.store(false, Ordering::SeqCst);
        return Ok(());
    }
    let show_item = MenuItemBuilder::with_id(TRAY_MENU_SHOW_ID, "显示主窗口").build(app)?;
    let quit_item = MenuItemBuilder::with_id(TRAY_MENU_QUIT_ID, "退出无限画布").build(app)?;
    let menu = MenuBuilder::new(app)
        .item(&show_item)
        .separator()
        .item(&quit_item)
        .build()?;

    let mut builder = TrayIconBuilder::with_id(TRAY_ID)
        .menu(&menu)
        .tooltip("无限画布");
    #[cfg(not(target_os = "macos"))]
    {
        builder = builder.show_menu_on_left_click(false);
    }
    if let Some(icon) = app.default_window_icon() {
        builder = builder.icon(icon.clone());
    }
    let _tray = builder
        .on_menu_event(|app, event| match event.id().as_ref() {
            TRAY_MENU_SHOW_ID => {
                let handle = app.clone();
                tauri::async_runtime::spawn(async move {
                    if let Err(error) = crate::focus_main_window(handle).await {
                        tauri_plugin_log::log::warn!("[tray] 显示主窗口失败: {error}");
                    }
                });
            }
            TRAY_MENU_QUIT_ID => {
                request_app_quit(app);
            }
            _ => {}
        })
        .on_tray_icon_event(|tray, event| {
            #[cfg(not(target_os = "macos"))]
            if matches!(
                event,
                TrayIconEvent::Click {
                    button: MouseButton::Left,
                    button_state: MouseButtonState::Up,
                    ..
                } | TrayIconEvent::DoubleClick {
                    button: MouseButton::Left,
                    ..
                }
            ) {
                let handle = tray.app_handle().clone();
                tauri::async_runtime::spawn(async move {
                    if let Err(error) = crate::focus_main_window(handle).await {
                        tauri_plugin_log::log::warn!("[tray] 点击托盘恢复主窗口失败: {error}");
                    }
                });
            }
            #[cfg(target_os = "macos")]
            let _ = (tray, event);
        })
        .build(app)?;
    TRAY_READY.store(true, Ordering::SeqCst);
    Ok(())
}

fn request_app_quit(app: &AppHandle) {
    mark_quit_requested();
    if let Some(window) = app.get_webview_window(crate::MAIN_WINDOW_LABEL) {
        if let Err(error) = window.close() {
            tauri_plugin_log::log::warn!("[tray] 请求主窗口关闭失败，直接退出: {error}");
            cleanup_on_exit();
            app.exit(0);
        }
    } else {
        cleanup_on_exit();
        app.exit(0);
    }
}

async fn apply_tray_visibility(app: &AppHandle, enabled: bool) -> BackendResult<()> {
    let handle = app.clone();
    crate::run_window_action(app, "系统托盘", move || {
        ensure_tray_icon(&handle, enabled).map_err(|error| error.to_string())
    })
    .await
    .map_err(|message| BackendError::protocol(message, json!({ "enabled": enabled })))?;
    SHOW_IN_TRAY.store(enabled, Ordering::SeqCst);
    Ok(())
}

// ---------- 开机自启动 ----------

#[cfg(target_os = "windows")]
mod autostart {
    use super::AUTOSTART_ID;
    use std::ffi::c_void;
    use std::ptr;

    const HKEY_CURRENT_USER: isize = 0x8000_0001_u32 as i32 as isize;
    const KEY_READ: u32 = 0x0002_0019;
    const KEY_SET_VALUE: u32 = 0x0002;
    const REG_OPTION_NON_VOLATILE: u32 = 0;
    const REG_SZ: u32 = 1;
    const ERROR_SUCCESS: i32 = 0;
    const ERROR_FILE_NOT_FOUND: i32 = 2;
    const RUN_SUBKEY: &str = "Software\\Microsoft\\Windows\\CurrentVersion\\Run";

    #[link(name = "advapi32")]
    unsafe extern "system" {
        fn RegOpenKeyExW(
            hkey: isize,
            sub_key: *const u16,
            options: u32,
            sam_desired: u32,
            result: *mut isize,
        ) -> i32;
        fn RegCreateKeyExW(
            hkey: isize,
            sub_key: *const u16,
            reserved: u32,
            class: *const u16,
            options: u32,
            sam_desired: u32,
            security_attributes: *const c_void,
            result: *mut isize,
            disposition: *mut u32,
        ) -> i32;
        fn RegQueryValueExW(
            hkey: isize,
            value_name: *const u16,
            reserved: *mut u32,
            value_type: *mut u32,
            data: *mut u8,
            data_len: *mut u32,
        ) -> i32;
        fn RegSetValueExW(
            hkey: isize,
            value_name: *const u16,
            reserved: u32,
            value_type: u32,
            data: *const u8,
            data_len: u32,
        ) -> i32;
        fn RegDeleteValueW(hkey: isize, value_name: *const u16) -> i32;
        fn RegCloseKey(hkey: isize) -> i32;
    }

    struct RegKey(isize);
    impl Drop for RegKey {
        fn drop(&mut self) {
            // SAFETY: RegKey only wraps a valid key returned by RegOpenKeyExW / RegCreateKeyExW.
            unsafe {
                let _ = RegCloseKey(self.0);
            }
        }
    }

    fn to_wide_null(text: &str) -> Vec<u16> {
        text.encode_utf16().chain(std::iter::once(0)).collect()
    }

    pub fn is_enabled() -> Result<bool, String> {
        let subkey = to_wide_null(RUN_SUBKEY);
        let value_name = to_wide_null(AUTOSTART_ID);
        let mut hkey: isize = 0;
        // SAFETY: pointers stay valid for the duration of the call.
        let status = unsafe { RegOpenKeyExW(HKEY_CURRENT_USER, subkey.as_ptr(), 0, KEY_READ, &mut hkey) };
        if status == ERROR_FILE_NOT_FOUND {
            return Ok(false);
        }
        if status != ERROR_SUCCESS {
            return Err(format!("读取开机自启注册表失败（错误码 {status}）"));
        }
        let _guard = RegKey(hkey);
        let mut value_type: u32 = 0;
        let mut size: u32 = 0;
        // SAFETY: querying required byte length with null data pointer.
        let query = unsafe {
            RegQueryValueExW(
                hkey,
                value_name.as_ptr(),
                ptr::null_mut(),
                &mut value_type,
                ptr::null_mut(),
                &mut size,
            )
        };
        if query == ERROR_FILE_NOT_FOUND {
            return Ok(false);
        }
        if query != ERROR_SUCCESS {
            return Err(format!("读取开机自启键值失败（错误码 {query}）"));
        }
        // Only a non-empty REG_SZ (more than trailing UTF-16 null) counts as enabled.
        Ok(value_type == REG_SZ && size > 2)
    }

    pub fn set_enabled(enabled: bool) -> Result<(), String> {
        let subkey = to_wide_null(RUN_SUBKEY);
        let value_name = to_wide_null(AUTOSTART_ID);
        if enabled {
            let exe = std::env::current_exe().map_err(|error| format!("获取应用路径失败: {error}"))?;
            let command = format!("\"{}\"", dunce::simplified(&exe).to_string_lossy());
            let data = to_wide_null(&command);
            let mut hkey: isize = 0;
            let mut disposition: u32 = 0;
            // SAFETY: pointers remain valid for the duration of the call.
            let status = unsafe {
                RegCreateKeyExW(
                    HKEY_CURRENT_USER,
                    subkey.as_ptr(),
                    0,
                    ptr::null(),
                    REG_OPTION_NON_VOLATILE,
                    KEY_SET_VALUE,
                    ptr::null(),
                    &mut hkey,
                    &mut disposition,
                )
            };
            if status != ERROR_SUCCESS {
                return Err(format!("打开开机自启注册表失败（错误码 {status}）"));
            }
            let _guard = RegKey(hkey);
            let byte_len = u32::try_from(data.len() * 2)
                .map_err(|_| "应用路径过长，无法写入开机自启。".to_string())?;
            // SAFETY: data buffer is valid UTF-16 null-terminated with exact byte length.
            let write = unsafe {
                RegSetValueExW(
                    hkey,
                    value_name.as_ptr(),
                    0,
                    REG_SZ,
                    data.as_ptr().cast::<u8>(),
                    byte_len,
                )
            };
            if write != ERROR_SUCCESS {
                return Err(format!("写入开机自启失败（错误码 {write}）"));
            }
            Ok(())
        } else {
            let mut hkey: isize = 0;
            // SAFETY: pointers remain valid for the duration of the call.
            let status =
                unsafe { RegOpenKeyExW(HKEY_CURRENT_USER, subkey.as_ptr(), 0, KEY_SET_VALUE, &mut hkey) };
            if status == ERROR_FILE_NOT_FOUND {
                return Ok(());
            }
            if status != ERROR_SUCCESS {
                return Err(format!("打开开机自启注册表失败（错误码 {status}）"));
            }
            let _guard = RegKey(hkey);
            // SAFETY: value_name is valid null-terminated UTF-16.
            let delete = unsafe { RegDeleteValueW(hkey, value_name.as_ptr()) };
            if delete == ERROR_SUCCESS || delete == ERROR_FILE_NOT_FOUND {
                Ok(())
            } else {
                Err(format!("移除开机自启失败（错误码 {delete}）"))
            }
        }
    }
}

#[cfg(target_os = "macos")]
mod autostart {
    use super::AUTOSTART_BUNDLE_ID;
    use std::{fs, path::PathBuf};

    fn plist_path() -> Result<PathBuf, String> {
        let home = dirs::home_dir().ok_or_else(|| "无法定位用户主目录。".to_string())?;
        Ok(home
            .join("Library")
            .join("LaunchAgents")
            .join(format!("{AUTOSTART_BUNDLE_ID}.plist")))
    }

    pub fn is_enabled() -> Result<bool, String> {
        Ok(plist_path()?.is_file())
    }

    pub fn set_enabled(enabled: bool) -> Result<(), String> {
        let path = plist_path()?;
        if !enabled {
            match fs::remove_file(&path) {
                Ok(()) => return Ok(()),
                Err(error) if error.kind() == std::io::ErrorKind::NotFound => return Ok(()),
                Err(error) => return Err(format!("移除开机自启配置失败: {error}")),
            }
        }
        let exe = std::env::current_exe().map_err(|error| format!("获取应用路径失败: {error}"))?;
        let escaped = exe
            .to_string_lossy()
            .replace('&', "&amp;")
            .replace('<', "&lt;")
            .replace('>', "&gt;");
        let plist = format!(
            "<?xml version=\"1.0\" encoding=\"UTF-8\"?>\n\
<!DOCTYPE plist PUBLIC \"-//Apple//DTD PLIST 1.0//EN\" \"http://www.apple.com/DTDs/PropertyList-1.0.dtd\">\n\
<plist version=\"1.0\">\n<dict>\n\
  <key>Label</key><string>{AUTOSTART_BUNDLE_ID}</string>\n\
  <key>ProgramArguments</key><array><string>{escaped}</string></array>\n\
  <key>RunAtLoad</key><true/>\n\
</dict>\n</plist>\n"
        );
        if let Some(parent) = path.parent() {
            fs::create_dir_all(parent).map_err(|error| format!("创建 LaunchAgents 目录失败: {error}"))?;
        }
        fs::write(&path, plist).map_err(|error| format!("写入开机自启配置失败: {error}"))
    }
}

#[cfg(target_os = "linux")]
mod autostart {
    use super::{AUTOSTART_BUNDLE_ID, AUTOSTART_ID};
    use std::{fs, path::PathBuf};

    fn desktop_path() -> Result<PathBuf, String> {
        let config = dirs::config_dir().ok_or_else(|| "无法定位配置目录。".to_string())?;
        Ok(config
            .join("autostart")
            .join(format!("{AUTOSTART_BUNDLE_ID}.desktop")))
    }

    pub fn is_enabled() -> Result<bool, String> {
        Ok(desktop_path()?.is_file())
    }

    pub fn set_enabled(enabled: bool) -> Result<(), String> {
        let path = desktop_path()?;
        if !enabled {
            match fs::remove_file(&path) {
                Ok(()) => return Ok(()),
                Err(error) if error.kind() == std::io::ErrorKind::NotFound => return Ok(()),
                Err(error) => return Err(format!("移除开机自启配置失败: {error}")),
            }
        }
        let exe = std::env::current_exe().map_err(|error| format!("获取应用路径失败: {error}"))?;
        let escaped = exe.to_string_lossy().replace('"', "\\\"");
        let content = format!(
            "[Desktop Entry]\nType=Application\nName={AUTOSTART_ID}\nExec=\"{escaped}\"\nX-GNOME-Autostart-enabled=true\n"
        );
        if let Some(parent) = path.parent() {
            fs::create_dir_all(parent).map_err(|error| format!("创建 autostart 目录失败: {error}"))?;
        }
        fs::write(&path, content).map_err(|error| format!("写入开机自启配置失败: {error}"))
    }
}

#[cfg(not(any(target_os = "windows", target_os = "macos", target_os = "linux")))]
mod autostart {
    pub fn is_enabled() -> Result<bool, String> {
        Ok(false)
    }
    pub fn set_enabled(_enabled: bool) -> Result<(), String> {
        Err("当前系统暂不支持开机自启动。".to_string())
    }
}

// ---------- 保持电脑唤醒 ----------

#[cfg(target_os = "windows")]
fn set_keep_awake(enabled: bool) -> Result<(), String> {
    use std::sync::mpsc;

    const ES_CONTINUOUS: u32 = 0x8000_0000;
    const ES_SYSTEM_REQUIRED: u32 = 0x0000_0001;

    #[link(name = "kernel32")]
    unsafe extern "system" {
        fn SetThreadExecutionState(es_flags: u32) -> u32;
    }

    type Request = (bool, mpsc::SyncSender<Result<(), String>>);
    static WORKER: OnceLock<mpsc::SyncSender<Request>> = OnceLock::new();

    // SetThreadExecutionState 是线程级状态：固定在一条常驻线程上更新，避免切线程后丢失。
    let sender = WORKER.get_or_init(|| {
        let (tx, rx) = mpsc::sync_channel::<Request>(8);
        std::thread::Builder::new()
            .name("keep-awake".to_string())
            .spawn(move || {
                while let Ok((want_awake, reply)) = rx.recv() {
                    let flags = if want_awake {
                        ES_CONTINUOUS | ES_SYSTEM_REQUIRED
                    } else {
                        ES_CONTINUOUS
                    };
                    // SAFETY: pure Win32 call with documented flag bitmask.
                    let prev = unsafe { SetThreadExecutionState(flags) };
                    let outcome = if prev == 0 {
                        Err("系统拒绝了保持电脑唤醒请求。".to_string())
                    } else {
                        Ok(())
                    };
                    let _ = reply.send(outcome);
                }
            })
            .expect("spawn keep-awake thread");
        tx
    });

    let (reply_tx, reply_rx) = mpsc::sync_channel(1);
    sender
        .send((enabled, reply_tx))
        .map_err(|_| "保持电脑唤醒线程不可用。".to_string())?;
    reply_rx
        .recv()
        .map_err(|_| "保持电脑唤醒未返回结果。".to_string())?
}

#[cfg(target_os = "macos")]
fn set_keep_awake(enabled: bool) -> Result<(), String> {
    use std::process::{Child, Command};
    use std::sync::Mutex;

    static CAFFEINATE: OnceLock<Mutex<Option<Child>>> = OnceLock::new();
    let slot = CAFFEINATE.get_or_init(|| Mutex::new(None));
    let mut guard = slot.lock().unwrap_or_else(|poisoned| poisoned.into_inner());
    if let Some(mut child) = guard.take() {
        let _ = child.kill();
        let _ = child.wait();
    }
    if enabled {
        let pid = std::process::id().to_string();
        let child = Command::new("/usr/bin/caffeinate")
            .args(["-i", "-w", &pid])
            .spawn()
            .map_err(|error| format!("启动 caffeinate 失败: {error}"))?;
        *guard = Some(child);
    }
    Ok(())
}

#[cfg(not(any(target_os = "windows", target_os = "macos")))]
fn set_keep_awake(enabled: bool) -> Result<(), String> {
    if !enabled {
        return Ok(());
    }
    Err("当前系统暂不支持保持电脑唤醒。".to_string())
}

// ---------- 缓存统计 / 清理 / 容量淘汰 ----------

fn scan_directory_bytes(directory: &Path) -> (u64, u64) {
    let Ok(entries) = fs::read_dir(directory) else {
        return (0, 0);
    };
    let mut bytes = 0u64;
    let mut files = 0u64;
    for entry in entries.flatten() {
        let Ok(file_type) = entry.file_type() else {
            continue;
        };
        if !file_type.is_file() {
            continue;
        }
        if let Ok(metadata) = entry.metadata() {
            bytes = bytes.saturating_add(metadata.len());
            files = files.saturating_add(1);
        }
    }
    (bytes, files)
}

fn clear_directory_files(directory: &Path) {
    let Ok(entries) = fs::read_dir(directory) else {
        return;
    };
    for entry in entries.flatten() {
        let Ok(file_type) = entry.file_type() else {
            continue;
        };
        if !file_type.is_file() {
            continue;
        }
        let path = entry.path();
        if let Err(error) = fs::remove_file(&path) {
            if error.kind() != std::io::ErrorKind::NotFound {
                tauri_plugin_log::log::warn!(
                    "[cache] 清理缓存文件失败 {}: {error}",
                    path.display()
                );
            }
        }
    }
}

struct PruneItem {
    paths: Vec<PathBuf>,
    size: u64,
    modified: SystemTime,
}

fn prune_cache_root(root: &Path, limit_bytes: u64) {
    let preview_dir = media_proxy::preview_cache_directory(root);
    let thumb_dir = root.join("media-thumbnails");
    let mut items: Vec<PruneItem> = Vec::new();
    let mut total = 0u64;

    if let Ok(entries) = fs::read_dir(&preview_dir) {
        let mut bins = std::collections::HashMap::<String, (PathBuf, u64, SystemTime)>::new();
        let mut metas = std::collections::HashMap::<String, (PathBuf, u64)>::new();
        for entry in entries.flatten() {
            if !entry.file_type().is_ok_and(|kind| kind.is_file()) {
                continue;
            }
            let path = entry.path();
            let Ok(meta) = entry.metadata() else {
                continue;
            };
            let Some(stem) = path.file_stem().and_then(|value| value.to_str()) else {
                continue;
            };
            let ext = path.extension().and_then(|value| value.to_str());
            match ext {
                Some("bin") => {
                    let modified = meta.modified().unwrap_or(SystemTime::UNIX_EPOCH);
                    bins.insert(stem.to_string(), (path, meta.len(), modified));
                }
                Some("json") => {
                    metas.insert(stem.to_string(), (path, meta.len()));
                }
                _ => {
                    let modified = meta.modified().unwrap_or(SystemTime::UNIX_EPOCH);
                    total = total.saturating_add(meta.len());
                    items.push(PruneItem {
                        paths: vec![path],
                        size: meta.len(),
                        modified,
                    });
                }
            }
        }
        for (digest, (bin_path, bin_size, modified)) in bins {
            let mut paths = vec![bin_path];
            let mut size = bin_size;
            if let Some((meta_path, meta_size)) = metas.remove(&digest) {
                paths.push(meta_path);
                size = size.saturating_add(meta_size);
            }
            total = total.saturating_add(size);
            items.push(PruneItem {
                paths,
                size,
                modified,
            });
        }
        // 没有对应 .bin 的孤立 .json 直接回收。
        for (_, (meta_path, _)) in metas {
            let _ = fs::remove_file(meta_path);
        }
    }

    if let Ok(entries) = fs::read_dir(&thumb_dir) {
        for entry in entries.flatten() {
            if !entry.file_type().is_ok_and(|kind| kind.is_file()) {
                continue;
            }
            let path = entry.path();
            if path
                .file_name()
                .and_then(|name| name.to_str())
                .is_some_and(|name| name.starts_with(".tmp"))
            {
                continue;
            }
            let Ok(meta) = entry.metadata() else {
                continue;
            };
            let modified = meta.modified().unwrap_or(SystemTime::UNIX_EPOCH);
            total = total.saturating_add(meta.len());
            items.push(PruneItem {
                paths: vec![path],
                size: meta.len(),
                modified,
            });
        }
    }

    // 达到容量上限 90% 时按 LRU 清理至 70%（与 LibTV 桌面缓存水位一致）
    let trigger_bytes = limit_bytes
        .saturating_mul(9)
        .checked_div(10)
        .filter(|value| *value > 0)
        .unwrap_or(limit_bytes);
    let target_bytes = limit_bytes.saturating_mul(7).checked_div(10).unwrap_or(0);
    if total <= trigger_bytes {
        return;
    }
    items.sort_by_key(|item| item.modified);
    for item in items {
        if total <= target_bytes {
            break;
        }
        let mut removed = false;
        for path in item.paths {
            if fs::remove_file(&path).is_ok() {
                removed = true;
            }
        }
        if removed {
            total = total.saturating_sub(item.size);
        }
    }
}

fn project_cache_dir(active_root: &Path, canvas_id: &str) -> PathBuf {
    let safe_id: String = canvas_id
        .chars()
        .map(|ch| if ch.is_ascii_alphanumeric() || ch == '-' || ch == '_' { ch } else { '_' })
        .collect();
    active_root.join("project-cache").join(safe_id)
}

fn collect_project_caches(
    active_root: &Path,
    storage: Option<&Arc<super::storage::Storage>>,
) -> Vec<ProjectCacheEntry> {
    let Some(storage) = storage else {
        return Vec::new();
    };
    let Ok(canvases) = storage.list_canvas_documents() else {
        return Vec::new();
    };
    let mut entries = Vec::with_capacity(canvases.len());
    for canvas in canvases {
        let dir = project_cache_dir(active_root, &canvas.id);
        let (used_bytes, file_count) = scan_directory_bytes(&dir);
        let busy = storage
            .list_nonterminal_task_ids_for_canvas(&canvas.id)
            .map(|ids| !ids.is_empty())
            .unwrap_or(false);
        entries.push(ProjectCacheEntry {
            canvas_id: canvas.id,
            title: canvas.title,
            used_bytes,
            file_count,
            updated_at: canvas.updated_at.to_string(),
            busy,
        });
    }
    entries.sort_by(|a, b| b.used_bytes.cmp(&a.used_bytes).then_with(|| b.updated_at.cmp(&a.updated_at)));
    entries
}

fn collect_cache_status(
    default_root: PathBuf,
    active_root: PathBuf,
    settings: &GeneralSettings,
    storage: Option<&Arc<super::storage::Storage>>,
) -> CacheStatus {
    let directory_available = active_root.exists()
        || active_root.parent().is_some_and(Path::exists);
    let preview_dir = media_proxy::preview_cache_directory(&active_root);
    let thumb_dir = active_root.join("media-thumbnails");
    let (preview_cache_bytes, preview_files) = scan_directory_bytes(&preview_dir);
    let (thumbnail_cache_bytes, thumb_files) = scan_directory_bytes(&thumb_dir);
    let project_caches = collect_project_caches(&active_root, storage);
    let project_bytes: u64 = project_caches.iter().map(|entry| entry.used_bytes).sum();
    let project_files: u64 = project_caches.iter().map(|entry| entry.file_count).sum();
    CacheStatus {
        used_bytes: preview_cache_bytes
            .saturating_add(thumbnail_cache_bytes)
            .saturating_add(project_bytes),
        preview_cache_bytes,
        thumbnail_cache_bytes,
        file_count: preview_files
            .saturating_add(thumb_files)
            .saturating_add(project_files),
        active_directory: active_root.to_string_lossy().into_owned(),
        default_directory: default_root.to_string_lossy().into_owned(),
        custom_directory: settings.cache_directory.clone(),
        limit_mb: settings.cache_limit_mb,
        directory_available,
        project_caches,
    }
}

// ---------- Tauri 命令 ----------

#[tauri::command]
pub fn get_general_settings(state: State<'_, BackendState>) -> CommandResult<GeneralSettings> {
    let mut settings = load_stored(&state).command()?;
    if let Ok(actual_autostart) = autostart::is_enabled() {
        settings.launch_at_login = actual_autostart;
    }
    Ok(settings)
}

fn apply_computer_patch(next: &mut GeneralSettings, patch: &SaveGeneralSettingsPatch) {
    if let Some(enabled) = patch.computer_use_enabled {
        next.computer_use_enabled = enabled;
    }
    if let Some(enabled) = patch.computer_allow_local_files {
        next.computer_allow_local_files = enabled;
    }
    if let Some(enabled) = patch.computer_allow_shell_command {
        next.computer_allow_shell_command = enabled;
    }
    if let Some(enabled) = patch.computer_allow_open_external {
        next.computer_allow_open_external = enabled;
    }
    if let Some(enabled) = patch.computer_confirm_before_run {
        next.computer_confirm_before_run = enabled;
    }
    if let Some(enabled) = patch.computer_allow_any_app {
        next.computer_allow_any_app = enabled;
        next.computer_confirm_before_run = !enabled;
    }
    if let Some(enabled) = patch.computer_browser_enabled {
        next.computer_browser_enabled = enabled;
    }
    if let Some(allow_all) = patch.computer_browser_allow_all_sites {
        next.computer_browser_allow_all_sites = allow_all;
    }
    if let Some(sites) = &patch.computer_browser_allowed_sites {
        let mut deduped = Vec::with_capacity(sites.len());
        for site in sites {
            let normalized = site.trim().to_ascii_lowercase();
            if !normalized.is_empty() && !deduped.contains(&normalized) {
                deduped.push(normalized);
            }
        }
        next.computer_browser_allowed_sites = deduped;
    }
    if let Some(sites) = &patch.computer_browser_blocked_sites {
        let mut deduped = Vec::with_capacity(sites.len());
        for site in sites {
            let normalized = site.trim().to_ascii_lowercase();
            if !normalized.is_empty() && !deduped.contains(&normalized) {
                deduped.push(normalized);
            }
        }
        next.computer_browser_blocked_sites = deduped;
    }
    if let Some(apps) = &patch.computer_authorized_apps {
        next.computer_authorized_apps = apps
            .iter()
            .filter(|app| !app.id.trim().is_empty() && !app.name.trim().is_empty())
            .cloned()
            .collect();
    }
}

#[tauri::command]
pub async fn save_general_settings(
    app: AppHandle,
    state: State<'_, BackendState>,
    patch: SaveGeneralSettingsPatch,
) -> CommandResult<GeneralSettings> {
    let mut next = load_stored(&state).command()?;

    if let Some(enabled) = patch.show_in_tray {
        apply_tray_visibility(&app, enabled).await.command()?;
        next.show_in_tray = enabled;
    }

    if let Some(enabled) = patch.launch_at_login {
        autostart::set_enabled(enabled)
            .map_err(|message| BackendError::protocol(message, json!({ "enabled": enabled })).payload())?;
        next.launch_at_login = enabled;
    }

    if let Some(enabled) = patch.keep_awake {
        set_keep_awake(enabled)
            .map_err(|message| BackendError::protocol(message, json!({ "enabled": enabled })).payload())?;
        next.keep_awake = enabled;
    }

    if let Some(enabled) = patch.auto_download_updates {
        next.auto_download_updates = enabled;
    }

    if let Some(enabled) = patch.notify_generation {
        next.notify_generation = enabled;
    }

    if let Some(enabled) = patch.notify_export {
        next.notify_export = enabled;
    }

    if let Some(enabled) = patch.notify_download {
        next.notify_download = enabled;
    }

    if let Some(enabled) = patch.high_performance_canvas {
        next.high_performance_canvas = enabled;
    }

    if let Some(enabled) = patch.agent_auto_generate {
        next.agent_auto_generate = enabled;
    }

    if let Some(mode) = patch.agent_completion_notification {
        next.agent_completion_notification = mode;
    }

    apply_computer_patch(&mut next, &patch);

    let mut should_prune = false;
    if let Some(limit_mb) = patch.cache_limit_mb {
        if !(MIN_CACHE_LIMIT_MB..=MAX_CACHE_LIMIT_MB).contains(&limit_mb) {
            return Err(BackendError::validation(
                format!("缓存阈值必须在 {MIN_CACHE_LIMIT_MB} MB 到 {MAX_CACHE_LIMIT_MB} MB 之间。"),
                json!({ "cacheLimitMb": limit_mb }),
            )
            .payload());
        }
        next.cache_limit_mb = limit_mb;
        should_prune = true;
    }

    if let Some(next_dir) = patch.cache_directory {
        next.cache_directory = match next_dir {
            Some(path) => validate_custom_cache_directory(&app, &path).command()?,
            None => None,
        };
        should_prune = true;
    }

    if let Some(next_project_root) = patch.default_project_root {
        let normalized = next_project_root.and_then(|value| normalize_optional_directory(Some(&value)));
        if next.default_project_root != normalized {
            if let Some(prev) = next.default_project_root.take() {
                if !next.previous_project_roots.iter().any(|item| item.eq_ignore_ascii_case(&prev)) {
                    next.previous_project_roots.insert(0, prev);
                }
            }
            if let Some(ref target) = normalized {
                next.previous_project_roots.retain(|item| !item.eq_ignore_ascii_case(target));
            }
            next.previous_project_roots.truncate(12);
            next.default_project_root = normalized;
        }
    }

    if let Some(history) = patch.previous_project_roots {
        let mut cleaned = Vec::new();
        for item in history {
            if let Some(path) = normalize_optional_directory(Some(&item)) {
                let is_current = next
                    .default_project_root
                    .as_deref()
                    .is_some_and(|cur| cur.eq_ignore_ascii_case(&path));
                if !is_current && !cleaned.iter().any(|existing: &String| existing.eq_ignore_ascii_case(&path)) {
                    cleaned.push(path);
                }
            }
        }
        cleaned.truncate(12);
        next.previous_project_roots = cleaned;
    }

    let active_root = apply_cache_runtime(&app, &next).command()?;
    save_stored(&state, &next).command()?;
    sync_notification_flags(&next);
    sync_computer_use_flags(&next);

    if should_prune {
        let limit_bytes = next.cache_limit_mb.saturating_mul(BYTES_PER_MB);
        let _ = tauri::async_runtime::spawn_blocking(move || {
            prune_cache_root(&active_root, limit_bytes);
        })
        .await;
    }

    if let Ok(actual_autostart) = autostart::is_enabled() {
        next.launch_at_login = actual_autostart;
    }
    Ok(next)
}

#[tauri::command]
pub async fn get_cache_status(
    app: AppHandle,
    state: State<'_, BackendState>,
) -> CommandResult<CacheStatus> {
    let settings = load_stored(&state).command()?;
    let default_root = default_cache_root(&app).command()?;
    let active_root = active_cache_root(&app, &settings).command()?;
    let storage = Arc::clone(&state.storage);
    tauri::async_runtime::spawn_blocking(move || {
        collect_cache_status(default_root, active_root, &settings, Some(&storage))
    })
    .await
    .map_err(|error| {
        BackendError::protocol("读取缓存状态失败。", json!({ "source": error.to_string() })).payload()
    })
}

#[tauri::command]
pub async fn clear_app_cache(
    app: AppHandle,
    state: State<'_, BackendState>,
) -> CommandResult<CacheStatus> {
    let settings = load_stored(&state).command()?;
    let default_root = default_cache_root(&app).command()?;
    let active_root = active_cache_root(&app, &settings).command()?;
    let storage = Arc::clone(&state.storage);
    tauri::async_runtime::spawn_blocking(move || {
        clear_directory_files(&media_proxy::preview_cache_directory(&active_root));
        clear_directory_files(&active_root.join("media-thumbnails"));
        // 按项目清理：自动跳过当前仍有进行中任务的繁忙项目
        for entry in collect_project_caches(&active_root, Some(&storage)) {
            if !entry.busy {
                clear_directory_files(&project_cache_dir(&active_root, &entry.canvas_id));
            }
        }
        collect_cache_status(default_root, active_root, &settings, Some(&storage))
    })
    .await
    .map_err(|error| {
        BackendError::protocol("清理缓存失败。", json!({ "source": error.to_string() })).payload()
    })
}

#[tauri::command]
pub async fn clear_project_cache(
    app: AppHandle,
    state: State<'_, BackendState>,
    canvas_id: String,
) -> CommandResult<CacheStatus> {
    let trimmed = canvas_id.trim().to_string();
    if trimmed.is_empty() {
        return Err(BackendError::validation("项目 ID 不能为空。", json!({})).payload());
    }
    let busy = state
        .storage
        .list_nonterminal_task_ids_for_canvas(&trimmed)
        .command()?
        .is_empty()
        == false;
    if busy {
        return Err(BackendError::validation(
            "该项目当前有任务正在执行，请等待完成后再清理缓存。",
            json!({ "canvasId": trimmed }),
        )
        .payload());
    }
    let settings = load_stored(&state).command()?;
    let default_root = default_cache_root(&app).command()?;
    let active_root = active_cache_root(&app, &settings).command()?;
    let storage = Arc::clone(&state.storage);
    tauri::async_runtime::spawn_blocking(move || {
        clear_directory_files(&project_cache_dir(&active_root, &trimmed));
        collect_cache_status(default_root, active_root, &settings, Some(&storage))
    })
    .await
    .map_err(|error| {
        BackendError::protocol("清理项目缓存失败。", json!({ "source": error.to_string() })).payload()
    })
}

#[tauri::command]
pub fn send_task_notification(
    app: AppHandle,
    kind: NotificationTaskKind,
    title: String,
    body: String,
) {
    notify_if_enabled(&app, kind, title, body);
}

#[tauri::command]
pub fn open_system_notification_settings(app: AppHandle) -> CommandResult<()> {
    #[cfg(target_os = "windows")]
    {
        use tauri_plugin_opener::OpenerExt as _;
        app.opener()
            .open_url("ms-settings:notifications", None::<&str>)
            .map_err(|error| {
                BackendError::protocol(
                    format!("打开 Windows 通知设置失败：{error}"),
                    json!({ "target": "ms-settings:notifications" }),
                )
                .payload()
            })?;
        return Ok(());
    }
    #[cfg(target_os = "macos")]
    {
        use tauri_plugin_opener::OpenerExt as _;
        let primary = "x-apple.systempreferences:com.apple.Notifications-Settings.extension";
        if app.opener().open_url(primary, None::<&str>).is_ok() {
            return Ok(());
        }
        let legacy = "x-apple.systempreferences:com.apple.preference.notifications";
        app.opener().open_url(legacy, None::<&str>).map_err(|error| {
            BackendError::protocol(
                format!("打开系统通知设置失败：{error}"),
                json!({ "target": legacy }),
            )
            .payload()
        })?;
        return Ok(());
    }
    #[cfg(target_os = "linux")]
    {
        let _ = app;
        std::process::Command::new("gnome-control-center")
            .arg("notifications")
            .spawn()
            .map_err(|error| {
                BackendError::protocol(
                    format!("无法打开系统通知设置，请在系统设置中手动管理通知权限：{error}"),
                    json!({}),
                )
                .payload()
            })?;
        return Ok(());
    }
    #[cfg(not(any(target_os = "windows", target_os = "macos", target_os = "linux")))]
    {
        let _ = app;
        Err(BackendError::validation("当前系统不支持直接打开通知设置。", json!({})).payload())
    }
}

#[tauri::command]
pub fn open_system_computer_permissions(app: AppHandle) -> CommandResult<()> {
    #[cfg(target_os = "windows")]
    {
        use tauri_plugin_opener::OpenerExt as _;
        app.opener()
            .open_url("ms-settings:privacy", None::<&str>)
            .map_err(|error| {
                BackendError::protocol(
                    format!("打开 Windows 隐私与权限设置失败：{error}"),
                    json!({ "target": "ms-settings:privacy" }),
                )
                .payload()
            })?;
        return Ok(());
    }
    #[cfg(target_os = "macos")]
    {
        use tauri_plugin_opener::OpenerExt as _;
        let primary = "x-apple.systempreferences:com.apple.preference.security?Privacy_Accessibility";
        if app.opener().open_url(primary, None::<&str>).is_ok() {
            return Ok(());
        }
        let fallback = "x-apple.systempreferences:com.apple.preference.security?Privacy";
        app.opener().open_url(fallback, None::<&str>).map_err(|error| {
            BackendError::protocol(
                format!("打开系统隐私与权限设置失败：{error}"),
                json!({ "target": fallback }),
            )
            .payload()
        })?;
        return Ok(());
    }
    #[cfg(target_os = "linux")]
    {
        let _ = app;
        std::process::Command::new("gnome-control-center")
            .arg("privacy")
            .spawn()
            .map_err(|error| {
                BackendError::protocol(
                    format!("无法打开系统隐私设置，请在系统设置中手动管理权限：{error}"),
                    json!({}),
                )
                .payload()
            })?;
        return Ok(());
    }
    #[cfg(not(any(target_os = "windows", target_os = "macos", target_os = "linux")))]
    {
        let _ = app;
        Err(BackendError::validation("当前系统不支持直接打开系统隐私与权限设置。", json!({})).payload())
    }
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct DiagnosticExportResult {
    pub path: String,
    pub file_count: usize,
    pub total_bytes: u64,
}

#[tauri::command]
pub fn open_log_directory(app: AppHandle) -> CommandResult<String> {
    use tauri_plugin_opener::OpenerExt as _;
    let log_dir = app.path().app_log_dir().map_err(|error| {
        BackendError::protocol(
            "无法定位应用日志目录。",
            json!({ "source": error.to_string() }),
        )
        .payload()
    })?;
    fs::create_dir_all(&log_dir).map_err(|error| {
        BackendError::protocol(
            "无法创建应用日志目录。",
            json!({ "path": log_dir.display().to_string(), "source": error.to_string() }),
        )
        .payload()
    })?;
    let display = log_dir.to_string_lossy().into_owned();
    app.opener()
        .open_path(display.as_str(), None::<&str>)
        .map_err(|error| {
            BackendError::protocol(
                format!("打开日志目录失败：{error}"),
                json!({ "path": display }),
            )
            .payload()
        })?;
    tauri_plugin_log::log::info!("[diagnostics] 已打开日志目录: {display}");
    Ok(display)
}

#[tauri::command]
pub async fn export_diagnostic_logs(
    app: AppHandle,
    destination_path: String,
) -> CommandResult<DiagnosticExportResult> {
    let trimmed = destination_path.trim().to_string();
    if trimmed.is_empty() {
        return Err(BackendError::validation("请选择诊断包保存路径。", json!({})).payload());
    }
    let destination = PathBuf::from(&trimmed);
    if !destination.is_absolute() {
        return Err(BackendError::validation(
            "诊断包保存路径必须是绝对路径。",
            json!({ "path": trimmed }),
        )
        .payload());
    }
    let log_dir = app.path().app_log_dir().map_err(|error| {
        BackendError::protocol(
            "无法定位应用日志目录。",
            json!({ "source": error.to_string() }),
        )
        .payload()
    })?;
    let version = app.package_info().version.to_string();
    let edition = if super::canvas_license::REQUIRED {
        "partner"
    } else {
        "standard"
    };
    let isolated_dev = crate::is_isolated_development();
    let session = crate::session_id().to_string();

    tauri::async_runtime::spawn_blocking(move || -> BackendResult<DiagnosticExportResult> {
        use std::io::Write as _;
        use zip::{CompressionMethod, ZipWriter, write::SimpleFileOptions};

        let parent = destination.parent().ok_or_else(|| {
            BackendError::validation("诊断包保存路径缺少父目录。", json!({ "path": trimmed }))
        })?;
        fs::create_dir_all(parent)?;

        let mut log_files: Vec<(String, PathBuf)> = Vec::new();
        if log_dir.is_dir() {
            for entry in fs::read_dir(&log_dir)? {
                let entry = match entry {
                    Ok(item) => item,
                    Err(_) => continue,
                };
                let path = entry.path();
                if !path.is_file() {
                    continue;
                }
                let Some(name) = path.file_name().and_then(|n| n.to_str()) else {
                    continue;
                };
                log_files.push((name.to_string(), path));
            }
            log_files.sort_by(|a, b| a.0.cmp(&b.0));
        }

        let mut temporary = tempfile::NamedTempFile::new_in(parent)?;
        let options = SimpleFileOptions::default().compression_method(CompressionMethod::Deflated);
        let mut exported_names: Vec<String> = Vec::with_capacity(log_files.len());
        {
            let mut archive = ZipWriter::new(temporary.as_file_mut());
            for (name, path) in &log_files {
                let Ok(mut file) = fs::File::open(path) else {
                    continue;
                };
                archive
                    .start_file(format!("logs/{name}"), options)
                    .map_err(|error| {
                        BackendError::protocol(
                            "写入诊断压缩包失败。",
                            json!({ "file": name, "source": error.to_string() }),
                        )
                    })?;
                std::io::copy(&mut file, &mut archive)?;
                exported_names.push(name.clone());
            }

            let env_summary = json!({
                "version": version,
                "os": std::env::consts::OS,
                "arch": std::env::consts::ARCH,
                "edition": edition,
                "isolatedDev": isolated_dev,
                "sessionId": session,
                "exportedAt": chrono::Local::now().to_rfc3339(),
                "logDirectory": log_dir.display().to_string(),
                "logFiles": exported_names,
            });
            let env_bytes = serde_json::to_vec_pretty(&env_summary)?;
            archive
                .start_file("environment.json", options)
                .map_err(|error| {
                    BackendError::protocol(
                        "写入诊断环境信息失败。",
                        json!({ "source": error.to_string() }),
                    )
                })?;
            archive.write_all(&env_bytes)?;
            archive.finish().map_err(|error| {
                BackendError::protocol(
                    "完成诊断压缩包写入失败。",
                    json!({ "source": error.to_string() }),
                )
            })?;
        }

        temporary.persist(&destination).map_err(|error| {
            BackendError::protocol(
                "保存诊断压缩包失败，请检查目标目录写入权限。",
                json!({ "path": destination.display().to_string(), "source": error.error.to_string() }),
            )
        })?;
        let total_bytes = fs::metadata(&destination).map(|m| m.len()).unwrap_or(0);
        let file_count = exported_names.len() + 1;
        let path_text = destination.to_string_lossy().into_owned();
        tauri_plugin_log::log::info!(
            "[diagnostics] 已导出诊断包: path={path_text}, files={file_count}, bytes={total_bytes}"
        );
        Ok(DiagnosticExportResult {
            path: path_text,
            file_count,
            total_bytes,
        })
    })
    .await
    .map_err(|error| {
        BackendError::protocol("导出诊断包失败。", json!({ "source": error.to_string() })).payload()
    })?
    .command()
}

#[cfg(test)]
mod tests {
    use super::*;
    use proptest::prelude::*;

    fn arb_authorized_app() -> impl Strategy<Value = AuthorizedComputerApp> {
        (
            "[a-zA-Z0-9._:/\\\\ -]{0,24}",
            "[a-zA-Z0-9._\\u{4e00}-\\u{9fa5} -]{0,20}",
            "[a-zA-Z0-9._:/\\\\ -]{0,32}",
            "[0-9T:Z.-]{0,24}",
        )
            .prop_map(|(id, name, target, authorized_at)| AuthorizedComputerApp {
                id,
                name,
                target,
                authorized_at,
            })
    }

    fn arb_general_settings() -> impl Strategy<Value = GeneralSettings> {
        (
            (any::<bool>(), any::<bool>(), any::<bool>(), any::<bool>()),
            (any::<bool>(), any::<bool>(), any::<bool>(), any::<bool>()),
            (any::<bool>(), any::<bool>(), any::<bool>(), any::<bool>()),
            (any::<bool>(), any::<bool>(), any::<bool>(), any::<bool>()),
            MIN_CACHE_LIMIT_MB..=MAX_CACHE_LIMIT_MB,
            proptest::collection::vec("[a-zA-Z0-9.-]{1,24}", 0..8),
            proptest::collection::vec("[a-zA-Z0-9.-]{1,24}", 0..8),
            proptest::collection::vec(arb_authorized_app(), 0..6),
        )
            .prop_map(
                |(
                    (show_in_tray, launch_at_login, keep_awake, auto_download_updates),
                    (notify_generation, notify_export, notify_download, high_performance_canvas),
                    (agent_auto_generate, computer_use_enabled, computer_allow_local_files, computer_allow_shell_command),
                    (computer_allow_open_external, computer_allow_any_app, computer_browser_enabled, computer_browser_allow_all_sites),
                    cache_limit_mb,
                    computer_browser_allowed_sites,
                    computer_browser_blocked_sites,
                    computer_authorized_apps,
                )| GeneralSettings {
                    show_in_tray,
                    launch_at_login,
                    keep_awake,
                    auto_download_updates,
                    notify_generation,
                    notify_export,
                    notify_download,
                    high_performance_canvas,
                    agent_auto_generate,
                    agent_completion_notification: AgentCompletionNotification::InApp,
                    computer_use_enabled,
                    computer_allow_local_files,
                    computer_allow_shell_command,
                    computer_allow_open_external,
                    computer_confirm_before_run: !computer_allow_any_app,
                    computer_allow_any_app,
                    computer_browser_enabled,
                    computer_browser_allow_all_sites,
                    computer_browser_allowed_sites,
                    computer_browser_blocked_sites,
                    computer_authorized_apps,
                    cache_limit_mb,
                    cache_directory: None,
                    default_project_root: None,
                    previous_project_roots: Vec::new(),
                },
            )
    }

    proptest! {
        #![proptest_config(ProptestConfig::with_cases(128))]

        #[test]
        fn general_settings_serde_roundtrip_and_camel_case_contract(settings in arb_general_settings()) {
            let encoded = serde_json::to_string(&settings).expect("serialize GeneralSettings");
            let value: serde_json::Value = serde_json::from_str(&encoded).expect("parse JSON value");
            let obj = value.as_object().expect("JSON object");
            // 跨端 IPC camelCase 契约键名必须全部存在
            for key in [
                "computerUseEnabled",
                "computerAllowLocalFiles",
                "computerAllowShellCommand",
                "computerAllowOpenExternal",
                "computerConfirmBeforeRun",
                "computerAllowAnyApp",
                "computerBrowserEnabled",
                "computerBrowserAllowAllSites",
                "computerBrowserAllowedSites",
                "computerBrowserBlockedSites",
                "computerAuthorizedApps",
            ] {
                prop_assert!(obj.contains_key(key), "missing camelCase key: {key}");
            }
            let decoded: GeneralSettings = serde_json::from_str(&encoded).expect("deserialize GeneralSettings");
            prop_assert_eq!(decoded, settings);
        }

        #[test]
        fn computer_patch_preserves_invariants(
            mut base in arb_general_settings(),
            allow_any_app in proptest::option::of(any::<bool>()),
            browser_enabled in proptest::option::of(any::<bool>()),
            browser_allow_all in proptest::option::of(any::<bool>()),
            allowed_sites in proptest::option::of(proptest::collection::vec("[ \\tA-Za-z0-9.-]{0,20}", 0..8)),
            blocked_sites in proptest::option::of(proptest::collection::vec("[ \\tA-Za-z0-9.-]{0,20}", 0..8)),
            apps in proptest::option::of(proptest::collection::vec(arb_authorized_app(), 0..8)),
        ) {
            let patch = SaveGeneralSettingsPatch {
                show_in_tray: None,
                launch_at_login: None,
                keep_awake: None,
                auto_download_updates: None,
                notify_generation: None,
                notify_export: None,
                notify_download: None,
                high_performance_canvas: None,
                agent_auto_generate: None,
                agent_completion_notification: None,
                computer_use_enabled: None,
                computer_allow_local_files: None,
                computer_allow_shell_command: None,
                computer_allow_open_external: None,
                computer_confirm_before_run: None,
                computer_allow_any_app: allow_any_app,
                computer_browser_enabled: browser_enabled,
                computer_browser_allow_all_sites: browser_allow_all,
                computer_browser_allowed_sites: allowed_sites.clone(),
                computer_browser_blocked_sites: blocked_sites.clone(),
                computer_authorized_apps: apps.clone(),
                cache_limit_mb: None,
                cache_directory: None,
                default_project_root: None,
                previous_project_roots: None,
            };

            // 验证前端发送的 camelCase JSON patch 可被 Rust 准确解码
            let patch_json = serde_json::to_string(&patch).expect("serialize patch");
            let decoded_patch: SaveGeneralSettingsPatch =
                serde_json::from_str(&patch_json).expect("deserialize patch");
            prop_assert_eq!(&decoded_patch, &patch);

            apply_computer_patch(&mut base, &decoded_patch);

            if let Some(any_app) = allow_any_app {
                prop_assert_eq!(base.computer_allow_any_app, any_app);
                prop_assert_eq!(base.computer_confirm_before_run, !any_app);
            }
            if let Some(enabled) = browser_enabled {
                prop_assert_eq!(base.computer_browser_enabled, enabled);
            }
            if let Some(allow_all) = browser_allow_all {
                prop_assert_eq!(base.computer_browser_allow_all_sites, allow_all);
            }
            if allowed_sites.is_some() {
                let mut seen = std::collections::HashSet::new();
                for site in &base.computer_browser_allowed_sites {
                    prop_assert!(!site.is_empty());
                    prop_assert_eq!(site, site.trim());
                    prop_assert_eq!(site, &site.to_ascii_lowercase());
                    prop_assert!(seen.insert(site.as_str()));
                }
            }
            if blocked_sites.is_some() {
                for site in &base.computer_browser_blocked_sites {
                    prop_assert!(!site.is_empty());
                    prop_assert_eq!(site, site.trim());
                    prop_assert_eq!(site, &site.to_ascii_lowercase());
                }
            }
            if apps.is_some() {
                for app in &base.computer_authorized_apps {
                    prop_assert!(!app.id.trim().is_empty());
                    prop_assert!(!app.name.trim().is_empty());
                }
            }
        }

        #[test]
        fn computer_runtime_flags_match_boolean_algebra(
            master in any::<bool>(),
            local_files in any::<bool>(),
            shell_cmd in any::<bool>(),
            open_ext in any::<bool>(),
            browser in any::<bool>(),
            browser_allow_all in any::<bool>(),
        ) {
            let mut settings = GeneralSettings::default();
            settings.computer_use_enabled = master;
            settings.computer_allow_local_files = local_files;
            settings.computer_allow_shell_command = shell_cmd;
            settings.computer_allow_open_external = open_ext;
            settings.computer_browser_enabled = browser;
            settings.computer_browser_allow_all_sites = browser_allow_all;

            sync_computer_use_flags(&settings);

            prop_assert_eq!(is_computer_use_enabled(), master);
            prop_assert_eq!(is_computer_local_files_allowed(), master && local_files);
            prop_assert_eq!(is_computer_shell_command_allowed(), master && shell_cmd);
            prop_assert_eq!(is_computer_open_external_allowed(), master && open_ext);
            prop_assert_eq!(is_computer_browser_allowed(), browser);
            prop_assert_eq!(is_computer_browser_allow_all_sites(), browser_allow_all);

            // 还原默认值，避免串扰其他测试
            sync_computer_use_flags(&GeneralSettings::default());
        }
    }

    #[test]
    fn legacy_json_without_computer_fields_deserializes_to_safe_defaults() {
        let legacy = r#"{
            "showInTray": true,
            "launchAtLogin": false,
            "keepAwake": false,
            "autoDownloadUpdates": true,
            "cacheLimitMb": 1024
        }"#;
        let parsed: GeneralSettings = serde_json::from_str(legacy).expect("parse legacy json");
        assert!(parsed.computer_use_enabled);
        assert!(parsed.computer_allow_local_files);
        assert!(parsed.computer_allow_shell_command);
        assert!(parsed.computer_allow_open_external);
        assert!(parsed.computer_confirm_before_run);
        assert!(!parsed.computer_allow_any_app);
        assert!(parsed.computer_browser_enabled);
        assert!(!parsed.computer_browser_allow_all_sites);
        assert!(parsed.computer_browser_allowed_sites.is_empty());
        assert!(parsed.computer_browser_blocked_sites.is_empty());
        assert!(parsed.computer_authorized_apps.is_empty());
    }
}
