use std::path::{Path, PathBuf};
use std::process::Stdio;
use std::time::Duration;

use serde_json::{Value, json};
use tauri::{AppHandle, Manager as _, State};
use tokio::process::Command;

use super::canvas_mcp::CanvasMcpInfo;

const PLUGIN_ID: &str = "infinite-canvas@infinite-canvas-local";
const MARKET: &str = "infinite-canvas-local";

// 只分发明确列出的文件。旧版开发目录中可能还有其他用户的 mcp.json。
macro_rules! asset {
    ($path:literal) => {
        ($path, include_bytes!(concat!("../../../", $path)).as_slice())
    };
}

#[cfg(windows)]
fn codex_pkg_version(name: &str) -> Vec<u64> {
    name.strip_prefix("OpenAI.Codex_")
        .and_then(|rest| rest.split('_').next())
        .map(|ver| ver.split('.').filter_map(|part| part.parse::<u64>().ok()).collect())
        .unwrap_or_default()
}

#[cfg(windows)]
async fn codex_path() -> Result<PathBuf, String> {
    // 优先查 Appx 安装目录，避免依赖独立 Codex CLI 或 PATH。
    let mut cmd = Command::new("powershell.exe");
    cmd.args([
        "-NoProfile",
        "-NonInteractive",
        "-Command",
        "(Get-AppxPackage -Name 'OpenAI.Codex' | Sort-Object Version -Descending | Select-Object -First 1).InstallLocation",
    ])
    .stdin(Stdio::null())
    .stderr(Stdio::null())
    .kill_on_drop(true)
    .creation_flags(0x0800_0000);
    if let Ok(Ok(output)) = tokio::time::timeout(Duration::from_secs(5), cmd.output()).await {
        if output.status.success() {
            let dir = String::from_utf8_lossy(&output.stdout).trim().to_string();
            if !dir.is_empty() {
                let candidate = Path::new(&dir).join("app").join("resources").join("codex.exe");
                if candidate.is_file() {
                    return Ok(candidate);
                }
            }
        }
    }
    if let Some(program_files) = std::env::var_os("ProgramFiles") {
        if let Ok(entries) = std::fs::read_dir(Path::new(&program_files).join("WindowsApps")) {
            let mut candidates: Vec<(Vec<u64>, PathBuf)> = entries
                .flatten()
                .filter_map(|entry| {
                    let name = entry.file_name().to_string_lossy().into_owned();
                    if !name.starts_with("OpenAI.Codex_") {
                        return None;
                    }
                    let path = entry.path().join("app").join("resources").join("codex.exe");
                    path.is_file().then_some((codex_pkg_version(&name), path))
                })
                .collect();
            candidates.sort_by(|a, b| b.0.cmp(&a.0));
            if let Some((_, path)) = candidates.into_iter().next() {
                return Ok(path);
            }
        }
    }
    if let Some(profile) = std::env::var_os("USERPROFILE") {
        let candidate = Path::new(&profile)
            .join(".codex")
            .join("plugins")
            .join(".plugin-appserver")
            .join("codex.exe");
        if candidate.is_file() {
            return Ok(candidate);
        }
    }
    Err("找不到 Codex 桌面端。请先安装 Codex 桌面应用后再试。".into())
}

#[cfg(target_os = "macos")]
async fn codex_path() -> Result<PathBuf, String> {
    let mut candidates = vec![PathBuf::from("/Applications/Codex.app/Contents/Resources/codex")];
    if let Some(home) = std::env::var_os("HOME") {
        candidates.push(Path::new(&home).join("Applications/Codex.app/Contents/Resources/codex"));
    }
    candidates
        .into_iter()
        .find(|path| path.is_file())
        .ok_or_else(|| "找不到 Codex 桌面端。请先将 Codex.app 安装到「应用程序」目录后再试。".into())
}

#[cfg(not(any(windows, target_os = "macos")))]
async fn codex_path() -> Result<PathBuf, String> {
    Err("暂不支持自动定位当前平台的 Codex 桌面端。".into())
}

async fn run_codex(exe: &Path, root: &Path, args: &[&str]) -> Result<Value, String> {
    let mut command = Command::new(exe);
    command.current_dir(root).args(args).arg("--json").stdin(Stdio::null()).kill_on_drop(true);
    #[cfg(windows)]
    command.creation_flags(0x0800_0000);
    let step = args.join(" ");
    let output = tokio::time::timeout(Duration::from_secs(30), command.output())
        .await
        .map_err(|_| format!("codex {step} 超时，请检查 Codex 后重试。"))?
        .map_err(|error| format!("无法执行 codex {step}：{error}"))?;
    if !output.status.success() {
        let detail = String::from_utf8_lossy(&output.stderr);
        return Err(format!("codex {step} 失败：{}", detail.trim()));
    }
    serde_json::from_slice(&output.stdout)
        .map_err(|_| format!("无法解析 codex {step} 的结果，请更新 Codex 桌面端。"))
}

async fn register_marketplace(exe: &Path, root: &Path) -> Result<(), String> {
    let add = ["plugin", "marketplace", "add", "."];
    let Err(error) = run_codex(exe, root, &add).await else {
        return Ok(());
    };
    // 源码目录仍存在时 Codex 拒绝直接换源。仅迁移本项目旧安装器注册的市场。
    if !error.contains("already added from a different source") {
        return Err(error);
    }
    let list = run_codex(exe, root, &["plugin", "marketplace", "list"]).await?;
    let old = list["marketplaces"].as_array()
        .and_then(|items| items.iter().find(|item| item["name"] == MARKET))
        .and_then(|item| item["root"].as_str())
        .map(Path::new)
        .filter(|path| path.join("scripts/install-codex-plugin.mjs").is_file());
    let Some(old) = old else { return Err(error) };
    let (manifest, bundled) = asset!(".agents/plugins/marketplace.json");
    let matches = std::fs::read(old.join(manifest))
        .ok()
        .and_then(|bytes| serde_json::from_slice::<Value>(&bytes).ok())
        .is_some_and(|old| serde_json::from_slice::<Value>(bundled).is_ok_and(|new| old == new));
    if !matches {
        return Err(error);
    }
    run_codex(exe, root, &["plugin", "marketplace", "remove", MARKET]).await?;
    if let Err(failure) = run_codex(exe, root, &add).await {
        run_codex(exe, old, &add).await.map_err(|e| format!("{failure}；恢复旧市场失败：{e}"))?;
        return Err(failure);
    }
    Ok(())
}

#[tauri::command]
pub async fn install_canvas_codex_plugin(
    app: AppHandle,
    info: State<'_, CanvasMcpInfo>,
) -> Result<(), String> {
    let url = info.url.as_deref().ok_or("请先启动画布 MCP 服务。")?;
    let exe = codex_path().await?;
    let root = app.path().app_local_data_dir().map_err(|e| e.to_string())?.join("codex-marketplace");
    let mcp = json!({
        "$schema": "https://agent-plugins.org/schemas/1.0.0/mcp.schema.json",
        "mcpServers": { "infinite-canvas": { "type": "streamable-http", "url": url } }
    }).to_string();
    for (relative, bytes) in [
        asset!(".agents/plugins/marketplace.json"),
        asset!("plugins/infinite-canvas/plugin.json"),
        asset!("plugins/infinite-canvas/assets/icon.png"),
        asset!("plugins/infinite-canvas/skills/infinite-canvas/SKILL.md"),
        ("plugins/infinite-canvas/mcp.json", mcp.as_bytes()),
    ] {
        let path = root.join(relative);
        let mut options = std::fs::OpenOptions::new();
        options.create(true).write(true).truncate(true);
        #[cfg(unix)]
        std::os::unix::fs::OpenOptionsExt::mode(&mut options, 0o600);
        std::fs::create_dir_all(path.parent().unwrap())
            .and_then(|_| options.open(&path))
            .and_then(|mut file| std::io::Write::write_all(&mut file, bytes))
            .map_err(|e| format!("写入插件文件 {relative} 失败：{e}"))?;
    }
    register_marketplace(&exe, &root).await?;
    run_codex(&exe, &root, &["plugin", "add", PLUGIN_ID]).await?;
    // 限定到当前本地市场，避免远程市场拉取导致超时。
    let list = run_codex(&exe, &root, &["plugin", "list", "--marketplace", MARKET]).await?;
    if !list["installed"].as_array().is_some_and(|items| {
        items.iter().any(|item| item["pluginId"] == PLUGIN_ID && item["enabled"] == true)
    }) {
        return Err("未检测到已启用的无限画布插件，请在 Codex 的插件设置中检查。".into());
    }
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;
    use proptest::prelude::*;

    #[cfg(windows)]
    proptest! {
        #![proptest_config(ProptestConfig::with_cases(128))]

        #[test]
        fn codex_pkg_version_parses_and_orders_numerically(
            a in (0_u64..100, 0_u64..2000, 0_u64..20000, 0_u64..100),
            b in (0_u64..100, 0_u64..2000, 0_u64..20000, 0_u64..100),
            arch in prop_oneof!["x64", "arm64"],
        ) {
            let name_a = format!("OpenAI.Codex_{}.{}.{}.{}_{arch}__2p2nqsd0c76g0", a.0, a.1, a.2, a.3);
            let name_b = format!("OpenAI.Codex_{}.{}.{}.{}_{arch}__2p2nqsd0c76g0", b.0, b.1, b.2, b.3);
            let va = codex_pkg_version(&name_a);
            let vb = codex_pkg_version(&name_b);
            prop_assert_eq!(&va, &vec![a.0, a.1, a.2, a.3]);
            prop_assert_eq!(&vb, &vec![b.0, b.1, b.2, b.3]);
            prop_assert_eq!(va.cmp(&vb), a.cmp(&b));
        }

        #[test]
        fn codex_pkg_version_never_panics_on_arbitrary_names(name in ".{0,64}") {
            let parsed = codex_pkg_version(&name);
            if !name.starts_with("OpenAI.Codex_") {
                prop_assert!(parsed.is_empty());
            }
        }
    }

    #[cfg(windows)]
    #[test]
    fn codex_pkg_version_handles_multidigit_segments() {
        assert!(
            codex_pkg_version("OpenAI.Codex_26.1218.10000.0_x64__2p2nqsd0c76g0")
                > codex_pkg_version("OpenAI.Codex_26.1218.9999.0_x64__2p2nqsd0c76g0")
        );
    }

    #[test]
    fn bundled_codex_plugin_assets_are_valid_and_consistent() {
        let (_, marketplace_bytes) = asset!(".agents/plugins/marketplace.json");
        let marketplace: Value =
            serde_json::from_slice(marketplace_bytes).expect("parse marketplace.json");
        assert_eq!(marketplace["name"].as_str(), Some(MARKET));
        let plugins = marketplace["plugins"].as_array().expect("plugins array");
        assert!(plugins.iter().any(|p| p["name"].as_str() == Some("infinite-canvas")));

        let (_, plugin_bytes) = asset!("plugins/infinite-canvas/plugin.json");
        let plugin: Value = serde_json::from_slice(plugin_bytes).expect("parse plugin.json");
        assert_eq!(plugin["name"].as_str(), Some("infinite-canvas"));
    }
}
