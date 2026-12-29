use std::collections::HashSet;
use std::fs::{self, File};
use std::io::{self, Cursor, Read, Write as _};
use std::path::{Path, PathBuf};
use std::time::Duration;

use reqwest::{redirect, Client, Url};
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use tauri::{AppHandle, Manager};
use tauri_plugin_opener::OpenerExt as _;
use tokio::io::AsyncReadExt;
use ts_rs::TS;
use uuid::Uuid;
use zip::{write::SimpleFileOptions, CompressionMethod, ZipArchive, ZipWriter};

use super::error::{BackendError, BackendResult, CommandResult, IntoCommandResult as _};

const PACKAGE_LIMIT: usize = 128 * 1024 * 1024;
const EXTRACTED_LIMIT: u64 = 512 * 1024 * 1024;
const ENTRY_LIMIT: usize = 4096;
const DEFINITION_LIMIT: u64 = 100_000;
const PREVIEW_FILE_LIMIT: u64 = 1024 * 1024;

#[derive(Deserialize)]
#[serde(tag = "kind", rename_all = "snake_case")]
pub enum SkillPackageSource {
    File { path: String },
    Download { url: String },
}

#[derive(Deserialize, Serialize, Debug, Clone, PartialEq, Eq, TS)]
#[serde(rename_all = "camelCase")]
#[ts(rename_all = "camelCase")]
struct SkillPackageFile {
    path: String,
    #[ts(type = "number")]
    size: u64,
}

#[derive(Deserialize, Serialize, Debug, Clone, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
struct SkillPackageManifest {
    definition_path: String,
    files: Vec<SkillPackageFile>,
}

#[derive(Deserialize, Serialize, Debug, Clone, PartialEq, Eq, TS)]
#[serde(rename_all = "camelCase")]
#[ts(rename_all = "camelCase")]
pub struct ImportedSkillPackage {
    #[ts(type = "string")]
    package_id: Uuid,
    file_name: String,
    definition: String,
}

#[derive(Deserialize, Serialize, Debug, Clone, PartialEq, Eq, TS)]
#[serde(rename_all = "camelCase")]
#[ts(rename_all = "camelCase")]
pub struct SkillPackageContents {
    root: String,
    files: Vec<SkillPackageFile>,
}

fn invalid(message: &str) -> BackendError {
    BackendError::validation(message, Value::Null)
}

fn package_root(app: &AppHandle) -> BackendResult<PathBuf> {
    Ok(app.path().app_data_dir()?.join("create-skill-packages"))
}

fn check_download_url(url: &Url) -> bool {
    let loopback = matches!(url.host_str(), Some("localhost" | "127.0.0.1" | "[::1]"));
    (url.scheme() == "https" || url.scheme() == "http" && loopback)
        && url.has_host()
        && url.username().is_empty()
        && url.password().is_none()
}

async fn download_package(address: &str) -> BackendResult<(String, Vec<u8>)> {
    let url = Url::parse(address.trim()).map_err(|_| invalid("技能包链接格式不正确。"))?;
    if !check_download_url(&url) {
        return Err(invalid("请输入 HTTPS 技能包链接，或本机 HTTP 链接。"));
    }
    let client = Client::builder()
        .connect_timeout(Duration::from_secs(10))
        .timeout(Duration::from_secs(120))
        .redirect(redirect::Policy::custom(|attempt| {
            if attempt.previous().len() < 8 && check_download_url(attempt.url())
                && (attempt.url().scheme() == "https"
                    || attempt.previous().iter().all(|url| url.scheme() == "http"))
            {
                attempt.follow()
            } else {
                attempt.stop()
            }
        }))
        .build()?;
    let mut response = client.get(url).send().await.map_err(reqwest::Error::without_url)?;
    if !response.status().is_success() {
        return Err(BackendError::protocol(
            "技能包下载失败，请检查直链是否可访问。",
            json!({ "status": response.status().as_u16() }),
        ));
    }
    let name = response.url().path_segments().and_then(|mut path| path.next_back())
        .filter(|name| !name.is_empty()).unwrap_or("skill-package").to_owned();
    if response.content_length().is_some_and(|length| length > PACKAGE_LIMIT as u64) {
        return Err(invalid("技能包超过 128 MB。"));
    }
    let mut bytes = Vec::new();
    while let Some(chunk) = response.chunk().await.map_err(reqwest::Error::without_url)? {
        if bytes.len() + chunk.len() > PACKAGE_LIMIT {
            return Err(invalid("技能包超过 128 MB。"));
        }
        bytes.extend_from_slice(&chunk);
    }
    Ok((name, bytes))
}

async fn read_package_file(path: &Path) -> BackendResult<(String, Vec<u8>)> {
    let name = path.file_name().and_then(|name| name.to_str()).unwrap_or("skill-package").to_owned();
    let file = tokio::fs::File::open(path).await?;
    if !file.metadata().await?.is_file() {
        return Err(invalid("请选择 Markdown 或 ZIP 技能包。"));
    }
    let mut bytes = Vec::new();
    file.take(PACKAGE_LIMIT as u64 + 1).read_to_end(&mut bytes).await?;
    if bytes.len() > PACKAGE_LIMIT {
        return Err(invalid("技能包超过 128 MB。"));
    }
    Ok((name, bytes))
}

fn portable_segment(segment: &str) -> bool {
    if segment.is_empty() || segment == "." || segment == ".." || segment.ends_with([' ', '.'])
        || segment.chars().any(|ch| ch.is_control() || matches!(ch, '/' | '\\' | ':' | '<' | '>' | '"' | '|' | '?' | '*'))
    {
        return false;
    }
    let stem = segment.split('.').next().unwrap_or("").to_ascii_uppercase();
    !matches!(stem.as_str(), "CON" | "PRN" | "AUX" | "NUL" | "CONIN$" | "CONOUT$")
        && !stem.strip_prefix("COM").or_else(|| stem.strip_prefix("LPT"))
            .is_some_and(|suffix| matches!(suffix, "0" | "1" | "2" | "3" | "4" | "5" | "6" | "7" | "8" | "9" | "¹" | "²" | "³"))
}

fn extract_package(bytes: Vec<u8>, files_root: &Path) -> BackendResult<SkillPackageManifest> {
    let mut archive = ZipArchive::new(Cursor::new(bytes)).map_err(|_| invalid("无法读取 ZIP 技能包。"))?;
    if archive.len() > ENTRY_LIMIT {
        return Err(invalid("技能包的文件数超过 4096。"));
    }
    let mut files = Vec::new();
    let mut definitions = Vec::new();
    let mut paths = HashSet::new();
    let mut total = 0;
    for index in 0..archive.len() {
        let mut entry = archive.by_index(index).map_err(|_| invalid("ZIP 技能包中有无法读取的文件。"))?;
        let name = entry.name().trim_start_matches("./").trim_end_matches('/').to_owned();
        if !name.split('/').all(portable_segment) || entry.enclosed_name().is_none()
            || entry.unix_mode().is_some_and(|mode| !matches!(mode & 0o170000, 0 | 0o040000 | 0o100000))
            || !paths.insert(name.to_lowercase())
        {
            return Err(invalid("ZIP 技能包包含不安全或重复的文件路径。"));
        }
        let destination = files_root.join(&name);
        if entry.is_dir() {
            fs::create_dir_all(destination)?;
            continue;
        }
        if name.rsplit('/').next().is_some_and(|part| part.eq_ignore_ascii_case("SKILL.md")) {
            definitions.push((name.clone(), entry.size()));
        }
        if entry.size() > EXTRACTED_LIMIT - total {
            return Err(invalid("技能包解压后超过 512 MB。"));
        }
        fs::create_dir_all(destination.parent().expect("package entry has a parent"))?;
        let mut file = File::options().write(true).create_new(true).open(destination)?;
        let expected = entry.size();
        let written = io::copy(&mut entry.by_ref().take(expected + 1), &mut file)?;
        if written != expected {
            return Err(invalid("ZIP 技能包的文件大小校验失败。"));
        }
        total += written;
        files.push(SkillPackageFile { path: name, size: written });
    }
    // The root definition owns its nested sub-skills. Unrelated roots are ambiguous.
    definitions.sort_unstable_by_key(|(path, _)| path.bytes().filter(|byte| *byte == b'/').count());
    let mut definitions = definitions.into_iter();
    let (definition_path, size) = definitions.next().ok_or_else(|| invalid("ZIP 技能包需要包含一份可读取的 SKILL.md。"))?;
    let root = Path::new(&definition_path).parent().unwrap_or_else(|| Path::new(""));
    if definitions.any(|(path, _)| !Path::new(&path).starts_with(root)) {
        return Err(invalid("ZIP 技能包包含多个独立的 SKILL.md，请每次导入一份技能包。"));
    }
    if size > DEFINITION_LIMIT {
        return Err(invalid("主技能的 SKILL.md 超过 100 KB。"));
    }
    files.sort_by(|left, right| left.path.cmp(&right.path));
    Ok(SkillPackageManifest { definition_path, files })
}

fn archive_package(root: PathBuf, file_name: String, bytes: Vec<u8>) -> BackendResult<ImportedSkillPackage> {
    fs::create_dir_all(&root)?;
    let staging = tempfile::Builder::new().prefix(".import-").tempdir_in(&root)?;
    let files_root = staging.path().join("files");
    fs::create_dir(&files_root)?;
    let manifest = if bytes.starts_with(b"PK\x03\x04") || bytes.starts_with(b"PK\x05\x06") {
        extract_package(bytes, &files_root)?
    } else {
        if !file_name.to_ascii_lowercase().ends_with(".md") || bytes.len() as u64 > DEFINITION_LIMIT
            || bytes.iter().copied().find(|byte| !byte.is_ascii_whitespace()) == Some(b'<')
        {
            return Err(invalid("链接或文件需要返回 ZIP 技能包或 UTF-8 Markdown 文件。"));
        }
        let path = "SKILL.md".to_owned();
        fs::write(files_root.join(&path), &bytes)?;
        SkillPackageManifest {
            files: vec![SkillPackageFile { path: path.clone(), size: bytes.len() as u64 }],
            definition_path: path,
        }
    };
    let definition = fs::read_to_string(files_root.join(&manifest.definition_path))
        .map_err(|_| invalid("SKILL.md 必须使用 UTF-8 编码。"))?;
    if definition.trim_matches(['\u{feff}', ' ', '\t', '\r', '\n']).is_empty() {
        return Err(invalid("SKILL.md 没有内容。"));
    }
    fs::write(staging.path().join("manifest.json"), serde_json::to_vec(&manifest)?)?;
    let package_id = Uuid::new_v4();
    fs::rename(staging.path(), root.join(package_id.to_string()))?;
    Ok(ImportedSkillPackage { package_id, file_name, definition })
}

#[tauri::command]
pub async fn import_create_skill_package(app: AppHandle, source: SkillPackageSource) -> CommandResult<ImportedSkillPackage> {
    async {
        let root = package_root(&app)?;
        let (name, bytes) = match source {
            SkillPackageSource::File { path } => read_package_file(Path::new(&path)).await?,
            SkillPackageSource::Download { url } => download_package(&url).await?,
        };
        tauri::async_runtime::spawn_blocking(move || archive_package(root, name, bytes))
            .await.map_err(|_| invalid("技能包归档被中断。"))?
    }.await.command()
}

#[tauri::command]
pub async fn read_create_skill_package(app: AppHandle, package_id: Uuid) -> CommandResult<SkillPackageContents> {
    async {
        let package_path = package_root(&app)?.join(package_id.to_string());
        let bytes = tokio::fs::read(package_path.join("manifest.json")).await
            .map_err(|_| invalid("找不到本地技能包，请重新导入。"))?;
        let manifest: SkillPackageManifest = serde_json::from_slice(&bytes)?;
        let files_root = package_path.join("files");
        let definition = Path::new(&manifest.definition_path);
        let folder = definition.parent().unwrap_or_else(|| Path::new(""));
        let files = manifest.files.into_iter().filter_map(|file| {
            let relative = Path::new(&file.path).strip_prefix(folder).ok()?;
            let path = relative.to_str()?;
            if !path.split('/').all(portable_segment) { return None; }
            Some(SkillPackageFile { path: path.to_owned(), size: file.size })
        }).collect();
        Ok(SkillPackageContents { root: files_root.join(folder).to_string_lossy().into_owned(), files })
    }.await.command()
}

fn should_ignore_dir_entry(name: &str) -> bool {
    matches!(name, ".DS_Store" | "Thumbs.db" | "desktop.ini" | ".git")
}

fn copy_directory_into_staging(
    source_root: &Path,
    files_root: &Path,
) -> BackendResult<SkillPackageManifest> {
    let root_meta = fs::symlink_metadata(source_root)
        .map_err(|_| invalid("找不到所选的技能文件夹。"))?;
    if root_meta.file_type().is_symlink() || !root_meta.is_dir() {
        return Err(invalid("请选择普通的本地技能文件夹。"));
    }
    let mut stack = vec![(source_root.to_path_buf(), String::new())];
    let mut files = Vec::new();
    let mut definitions = Vec::new();
    let mut paths = HashSet::new();
    let mut total: u64 = 0;
    let mut entry_count: usize = 0;
    while let Some((dir, rel_prefix)) = stack.pop() {
        for item in fs::read_dir(&dir)? {
            let item = item?;
            let os_name = item.file_name();
            let Some(segment) = os_name.to_str() else {
                return Err(invalid("技能文件夹包含无法识别的文件名。"));
            };
            if should_ignore_dir_entry(segment) {
                continue;
            }
            if !portable_segment(segment) {
                return Err(invalid("技能文件夹包含不安全的文件或目录名。"));
            }
            entry_count += 1;
            if entry_count > ENTRY_LIMIT {
                return Err(invalid("技能包的文件数超过 4096。"));
            }
            let rel_path = if rel_prefix.is_empty() {
                segment.to_owned()
            } else {
                format!("{rel_prefix}/{segment}")
            };
            if !paths.insert(rel_path.to_lowercase()) {
                return Err(invalid("技能文件夹包含重复的大小写路径。"));
            }
            let meta = fs::symlink_metadata(item.path())?;
            if meta.file_type().is_symlink() {
                return Err(invalid("技能文件夹不能包含符号链接。"));
            }
            let destination = files_root.join(&rel_path);
            if meta.is_dir() {
                fs::create_dir_all(&destination)?;
                stack.push((item.path(), rel_path));
                continue;
            }
            if !meta.is_file() {
                continue;
            }
            let size = meta.len();
            if size > EXTRACTED_LIMIT - total {
                return Err(invalid("技能包总大小超过 512 MB。"));
            }
            if segment.eq_ignore_ascii_case("SKILL.md") {
                definitions.push((rel_path.clone(), size));
            }
            fs::create_dir_all(destination.parent().expect("directory entry has a parent"))?;
            let written = fs::copy(item.path(), &destination)?;
            total += written;
            files.push(SkillPackageFile { path: rel_path, size: written });
        }
    }
    definitions.sort_unstable_by_key(|(path, _)| path.bytes().filter(|byte| *byte == b'/').count());
    let mut definitions = definitions.into_iter();
    let (definition_path, size) = definitions
        .next()
        .ok_or_else(|| invalid("所选文件夹需要包含一份可读取的 SKILL.md。"))?;
    let root = Path::new(&definition_path).parent().unwrap_or_else(|| Path::new(""));
    if definitions.any(|(path, _)| !Path::new(&path).starts_with(root)) {
        return Err(invalid("所选文件夹包含多个独立的 SKILL.md，请每次导入一份技能包。"));
    }
    if size > DEFINITION_LIMIT {
        return Err(invalid("主技能的 SKILL.md 超过 100 KB。"));
    }
    files.sort_by(|left, right| left.path.cmp(&right.path));
    Ok(SkillPackageManifest { definition_path, files })
}

fn archive_directory(root: PathBuf, source_dir: PathBuf) -> BackendResult<ImportedSkillPackage> {
    fs::create_dir_all(&root)?;
    let file_name = source_dir
        .file_name()
        .and_then(|name| name.to_str())
        .filter(|name| !name.is_empty())
        .unwrap_or("skill-package")
        .to_owned();
    let staging = tempfile::Builder::new().prefix(".import-").tempdir_in(&root)?;
    let files_root = staging.path().join("files");
    fs::create_dir(&files_root)?;
    let manifest = copy_directory_into_staging(&source_dir, &files_root)?;
    let definition = fs::read_to_string(files_root.join(&manifest.definition_path))
        .map_err(|_| invalid("SKILL.md 必须使用 UTF-8 编码。"))?;
    if definition.trim_matches(['\u{feff}', ' ', '\t', '\r', '\n']).is_empty() {
        return Err(invalid("SKILL.md 没有内容。"));
    }
    fs::write(staging.path().join("manifest.json"), serde_json::to_vec(&manifest)?)?;
    let package_id = Uuid::new_v4();
    fs::rename(staging.path(), root.join(package_id.to_string()))?;
    Ok(ImportedSkillPackage { package_id, file_name, definition })
}

fn load_package_manifest(
    root: &Path,
    package_id: Uuid,
) -> BackendResult<(PathBuf, SkillPackageManifest)> {
    let package_path = root.join(package_id.to_string());
    let bytes = fs::read(package_path.join("manifest.json"))
        .map_err(|_| invalid("找不到本地技能包，请重新导入。"))?;
    let manifest: SkillPackageManifest = serde_json::from_slice(&bytes)?;
    Ok((package_path, manifest))
}

fn has_yaml_frontmatter(text: &str) -> bool {
    let normalized = text.trim_start_matches('\u{feff}').replace("\r\n", "\n").replace('\r', "\n");
    let Some(rest) = normalized
        .strip_prefix("---")
        .and_then(|s| s.trim_start_matches([' ', '\t']).strip_prefix('\n'))
    else {
        return false;
    };
    let mut saw_yaml_key = false;
    for line in rest.lines() {
        let trimmed = line.trim_end_matches([' ', '\t']);
        if trimmed == "---" {
            return saw_yaml_key;
        }
        if let Some((key, _)) = trimmed.split_once(':') {
            let mut chars = key.chars();
            if chars.next().is_some_and(|ch| ch.is_ascii_alphabetic() || ch == '_')
                && chars.all(|ch| ch.is_ascii_alphanumeric() || ch == '_' || ch == '-')
            {
                saw_yaml_key = true;
            }
        }
    }
    false
}

fn build_skill_markdown(name: &str, description: &str, instructions: &str) -> String {
    let normalized = instructions.replace("\r\n", "\n").replace('\r', "\n");
    let trimmed = normalized.trim_start_matches('\u{feff}');
    if has_yaml_frontmatter(trimmed) {
        return trimmed.to_owned();
    }
    let name_json = serde_json::to_string(name.trim()).unwrap_or_else(|_| "\"skill\"".to_owned());
    let desc_json = serde_json::to_string(description.trim()).unwrap_or_else(|_| "\"\"".to_owned());
    format!("---\nname: {name_json}\ndescription: {desc_json}\n---\n\n{}", trimmed.trim())
}

fn read_package_file_text(root: &Path, package_id: Uuid, path: &str) -> BackendResult<String> {
    let normalized = path.trim().replace('\\', "/");
    if normalized.is_empty() || !normalized.split('/').all(portable_segment) {
        return Err(invalid("技能文件路径不正确。"));
    }
    let (package_path, manifest) = load_package_manifest(root, package_id)?;
    let def_path = Path::new(&manifest.definition_path);
    let folder = def_path.parent().unwrap_or_else(|| Path::new(""));
    let matched = manifest
        .files
        .iter()
        .find(|file| {
            Path::new(&file.path)
                .strip_prefix(folder)
                .ok()
                .and_then(|rel| rel.to_str())
                .is_some_and(|rel| rel == normalized)
        })
        .ok_or_else(|| invalid("技能包中不存在该文件。"))?;
    if matched.size > PREVIEW_FILE_LIMIT {
        return Err(invalid("文件超过 1 MB，暂不支持在应用内直接预览。"));
    }
    let disk_path = package_path.join("files").join(&matched.path);
    let bytes = fs::read(disk_path).map_err(|_| invalid("技能文件已不存在或无法读取。"))?;
    let text = String::from_utf8(bytes)
        .map_err(|_| invalid("该文件不是 UTF-8 文本，请打开所在目录查看。"))?;
    if text
        .chars()
        .any(|ch| matches!(ch, '\u{0000}'..='\u{0008}' | '\u{000E}'..='\u{001F}'))
    {
        return Err(invalid("该文件包含二进制控制字符，请打开所在目录查看。"));
    }
    Ok(text)
}

fn export_package_zip(
    root: PathBuf,
    package_id: Option<Uuid>,
    name: String,
    description: String,
    instructions: String,
    target_path: PathBuf,
) -> BackendResult<()> {
    let is_zip = target_path
        .extension()
        .and_then(|ext| ext.to_str())
        .is_some_and(|ext| ext.eq_ignore_ascii_case("zip"));
    if !is_zip {
        return Err(invalid("导出目标必须是 .zip 文件。"));
    }
    let parent = target_path
        .parent()
        .filter(|path| !path.as_os_str().is_empty())
        .ok_or_else(|| invalid("导出路径缺少父目录。"))?;
    fs::create_dir_all(parent)?;
    let skill_md = build_skill_markdown(&name, &description, &instructions);
    let mut temporary = tempfile::NamedTempFile::new_in(parent)?;
    let options = SimpleFileOptions::default().compression_method(CompressionMethod::Deflated);
    {
        let mut archive = ZipWriter::new(temporary.as_file_mut());
        archive
            .start_file("SKILL.md", options)
            .map_err(|error| BackendError::protocol(format!("写入技能包失败：{error}"), Value::Null))?;
        archive.write_all(skill_md.as_bytes())?;
        if let Some(id) = package_id {
            if let Ok((package_path, manifest)) = load_package_manifest(&root, id) {
                let files_root = package_path.join("files");
                let def_path = Path::new(&manifest.definition_path);
                let folder = def_path.parent().unwrap_or_else(|| Path::new(""));
                for file in manifest.files {
                    let Ok(relative) = Path::new(&file.path).strip_prefix(folder) else {
                        continue;
                    };
                    let Some(rel_str) = relative.to_str() else {
                        continue;
                    };
                    if rel_str.eq_ignore_ascii_case("SKILL.md")
                        || !rel_str.split('/').all(portable_segment)
                    {
                        continue;
                    }
                    let disk_path = files_root.join(&file.path);
                    let Ok(mut reader) = File::open(disk_path) else {
                        continue;
                    };
                    let file_opts = options.large_file(file.size >= u32::MAX.into());
                    archive
                        .start_file(rel_str, file_opts)
                        .map_err(|error| BackendError::protocol(format!("写入技能附件失败：{error}"), Value::Null))?;
                    io::copy(&mut reader, &mut archive)?;
                }
            }
        }
        archive
            .finish()
            .map_err(|error| BackendError::protocol(format!("完成技能包打包失败：{error}"), Value::Null))?
            .sync_all()?;
    }
    temporary.persist(&target_path).map_err(|error| error.error)?;
    Ok(())
}

#[tauri::command]
pub async fn import_create_skill_directory(app: AppHandle, path: String) -> CommandResult<ImportedSkillPackage> {
    async {
        let root = package_root(&app)?;
        let source_dir = PathBuf::from(path.trim());
        tauri::async_runtime::spawn_blocking(move || archive_directory(root, source_dir))
            .await
            .map_err(|_| invalid("技能文件夹导入被中断。"))?
    }.await.command()
}

#[tauri::command]
pub async fn read_create_skill_package_file(
    app: AppHandle,
    package_id: Uuid,
    path: String,
) -> CommandResult<String> {
    async {
        let root = package_root(&app)?;
        tauri::async_runtime::spawn_blocking(move || read_package_file_text(&root, package_id, &path))
            .await
            .map_err(|_| invalid("读取技能文件被中断。"))?
    }.await.command()
}

#[tauri::command]
pub async fn reveal_create_skill_package(app: AppHandle, package_id: Uuid) -> CommandResult<()> {
    async {
        let root = package_root(&app)?;
        let (package_path, manifest) = load_package_manifest(&root, package_id)?;
        let folder = Path::new(&manifest.definition_path).parent().unwrap_or_else(|| Path::new(""));
        let target = package_path.join("files").join(folder);
        if !target.is_dir() {
            return Err(invalid("找不到本地技能目录，请重新导入。"));
        }
        let display = target.to_string_lossy().into_owned();
        app.opener()
            .open_path(display.as_str(), None::<&str>)
            .map_err(|error| BackendError::protocol(format!("打开技能目录失败：{error}"), Value::Null))
    }.await.command()
}

#[tauri::command]
pub async fn export_create_skill_package(
    app: AppHandle,
    package_id: Option<Uuid>,
    name: String,
    description: String,
    instructions: String,
    target_path: String,
) -> CommandResult<()> {
    async {
        if instructions.trim().is_empty() {
            return Err(invalid("技能正文为空，无法导出。"));
        }
        let root = package_root(&app)?;
        let destination = PathBuf::from(target_path.trim());
        tauri::async_runtime::spawn_blocking(move || {
            export_package_zip(root, package_id, name, description, instructions, destination)
        })
        .await
        .map_err(|_| invalid("导出技能包被中断。"))?
    }.await.command()
}

#[tauri::command]
pub async fn discard_create_skill_import(app: AppHandle, package_id: Uuid) -> CommandResult<()> {
    async {
        let path = package_root(&app)?.join(package_id.to_string());
        match tokio::fs::remove_dir_all(path).await {
            Err(error) if error.kind() != io::ErrorKind::NotFound => Err(error.into()),
            _ => Ok(()),
        }
    }.await.command()
}

#[cfg(test)]
mod tests {
    use super::*;
    use proptest::prelude::*;

    fn safe_segment_strategy() -> impl Strategy<Value = String> {
        "[a-zA-Z0-9][a-zA-Z0-9_-]{0,12}".prop_filter("avoid Windows reserved device names", |s| {
            let up = s.to_ascii_uppercase();
            !matches!(up.as_str(), "CON" | "PRN" | "AUX" | "NUL" | "CONIN$" | "CONOUT$")
                && !(up.len() == 4
                    && (up.starts_with("COM") || up.starts_with("LPT"))
                    && up.as_bytes()[3].is_ascii_digit())
        })
    }

    fn safe_body_strategy() -> impl Strategy<Value = String> {
        "[\\p{Han}a-zA-Z0-9 ,.;:()\\-\\n]{1,120}"
            .prop_map(|s| s.trim().to_owned())
            .prop_filter("non-empty body without frontmatter prefix", |s| {
                !s.is_empty() && !s.starts_with("---")
            })
    }

    proptest! {
        #![proptest_config(ProptestConfig::with_cases(64))]

        #[test]
        fn portable_segment_accepts_safe_names_and_rejects_traversal_and_reserved(
            safe in safe_segment_strategy(),
            reserved in prop_oneof![
                Just("".to_owned()),
                Just(".".to_owned()),
                Just("..".to_owned()),
                Just("CON".to_owned()),
                Just("con.txt".to_owned()),
                Just("NUL".to_owned()),
                Just("com1.md".to_owned()),
                Just("lpt9".to_owned()),
                Just("bad.".to_owned()),
                Just("bad ".to_owned()),
                Just("a/b".to_owned()),
                Just("a\\b".to_owned()),
                Just("a:b".to_owned()),
            ],
        ) {
            prop_assert!(portable_segment(&safe));
            prop_assert!(!portable_segment(&reserved));
        }

        #[test]
        fn build_skill_markdown_normalizes_crlf_and_is_idempotent(
            name in "[\\p{Han}a-zA-Z0-9-]{1,24}",
            description in "[\\p{Han}a-zA-Z0-9 ,.;:()\"'\\-]{1,80}",
            body in safe_body_strategy(),
        ) {
            let crlf_body = body.replace('\n', "\r\n");
            let first = build_skill_markdown(&name, &description, &crlf_body);
            prop_assert!(!first.contains('\r'));
            prop_assert!(first.starts_with("---\n"));
            prop_assert!(first.contains(&body));
            let second = build_skill_markdown(&name, &description, &first);
            prop_assert_eq!(first, second);
        }

        #[test]
        fn directory_import_export_zip_and_reimport_roundtrip(
            dir_name in safe_segment_strategy(),
            ref_name in safe_segment_strategy(),
            skill_name in "[\\p{Han}a-zA-Z0-9-]{1,20}",
            description in "[\\p{Han}a-zA-Z0-9 ,.;:\\-]{1,60}",
            body in safe_body_strategy(),
            ref_content in "[\\p{Han}a-zA-Z0-9 ,.;:\\-\\n]{1,120}",
        ) {
            let temp = tempfile::tempdir().expect("tempdir");
            let source_dir = temp.path().join(&dir_name);
            let refs_dir = source_dir.join("references");
            fs::create_dir_all(&refs_dir).expect("create refs dir");
            let skill_md = build_skill_markdown(&skill_name, &description, &body);
            fs::write(source_dir.join("SKILL.md"), &skill_md).expect("write SKILL.md");
            let ref_file = format!("{ref_name}.md");
            fs::write(refs_dir.join(&ref_file), &ref_content).expect("write reference");
            // Ignored metadata must not enter the manifest or exported archive.
            fs::write(source_dir.join(".DS_Store"), b"ignored").expect("write .DS_Store");

            let store_root = temp.path().join("store");
            let imported = archive_directory(store_root.clone(), source_dir).expect("archive_directory");
            prop_assert_eq!(&imported.file_name, &dir_name);
            prop_assert_eq!(&imported.definition, &skill_md);

            // Cross-stack JSON camelCase round-trip check
            let wire = serde_json::to_value(&imported).expect("serialize imported");
            prop_assert!(wire.get("packageId").is_some());
            prop_assert!(wire.get("fileName").is_some());
            prop_assert!(wire.get("definition").is_some());
            let decoded: ImportedSkillPackage = serde_json::from_value(wire).expect("deserialize imported");
            prop_assert_eq!(&decoded, &imported);

            let (pkg_path, manifest) = load_package_manifest(&store_root, imported.package_id).expect("manifest");
            prop_assert_eq!(manifest.files.len(), 2);
            prop_assert!(manifest.files.iter().all(|f| !f.path.contains(".DS_Store")));
            let disk_ref = fs::read_to_string(pkg_path.join("files").join("references").join(&ref_file)).expect("read ref");
            prop_assert_eq!(disk_ref, ref_content.clone());

            let updated_body = format!("{body}\nupdated");
            let export_zip = temp.path().join("exported.zip");
            export_package_zip(
                store_root.clone(),
                Some(imported.package_id),
                skill_name.clone(),
                description.clone(),
                updated_body.clone(),
                export_zip.clone(),
            ).expect("export_package_zip");

            let zip_bytes = fs::read(&export_zip).expect("read zip");
            let reimported = archive_package(store_root.clone(), "exported.zip".to_owned(), zip_bytes)
                .expect("reimport zip");
            prop_assert!(reimported.definition.contains(&updated_body));
            let (re_path, re_manifest) = load_package_manifest(&store_root, reimported.package_id).expect("re manifest");
            prop_assert_eq!(re_manifest.files.len(), 2);
            let re_ref = fs::read_to_string(re_path.join("files").join("references").join(&ref_file)).expect("read re ref");
            prop_assert_eq!(re_ref, ref_content);
        }
    }

    #[test]
    fn archive_directory_rejects_missing_or_ambiguous_skill_md() {
        let temp = tempfile::tempdir().expect("tempdir");
        let store = temp.path().join("store");

        let empty_dir = temp.path().join("empty");
        fs::create_dir_all(&empty_dir).expect("mkdir");
        assert!(archive_directory(store.clone(), empty_dir).is_err());

        let dual_dir = temp.path().join("dual");
        fs::create_dir_all(dual_dir.join("a")).expect("mkdir a");
        fs::create_dir_all(dual_dir.join("b")).expect("mkdir b");
        fs::write(dual_dir.join("a/SKILL.md"), "one").expect("write a");
        fs::write(dual_dir.join("b/SKILL.md"), "two").expect("write b");
        assert!(archive_directory(store.clone(), dual_dir).is_err());

        let bad_target = temp.path().join("out.txt");
        assert!(export_package_zip(
            store,
            None,
            "test".to_owned(),
            "desc".to_owned(),
            "body".to_owned(),
            bad_target,
        ).is_err());
    }

    #[test]
    fn shared_contract_samples_and_ts_rs_exports_match() {
        let raw = fs::read_to_string(
            Path::new(env!("CARGO_MANIFEST_DIR"))
                .join("..")
                .join("shared")
                .join("skill-package-contract-samples.json"),
        )
        .expect("read shared contract samples");
        let doc: Value = serde_json::from_str(&raw).expect("parse shared JSON");

        for sample in doc["importedPackages"].as_array().expect("importedPackages") {
            let decoded: ImportedSkillPackage = serde_json::from_value(sample.clone()).expect("decode valid imported");
            assert_eq!(serde_json::to_value(&decoded).expect("re-encode"), *sample);
        }
        for bad in doc["invalidImportedPackages"].as_array().expect("invalidImportedPackages") {
            assert!(serde_json::from_value::<ImportedSkillPackage>(bad.clone()).is_err(), "should reject {bad}");
        }
        for sample in doc["packageContents"].as_array().expect("packageContents") {
            let decoded: SkillPackageContents = serde_json::from_value(sample.clone()).expect("decode valid contents");
            assert_eq!(serde_json::to_value(&decoded).expect("re-encode"), *sample);
        }
        for bad in doc["invalidPackageContents"].as_array().expect("invalidPackageContents") {
            assert!(serde_json::from_value::<SkillPackageContents>(bad.clone()).is_err(), "should reject {bad}");
        }
        for case in doc["frontmatterStripCases"].as_array().expect("frontmatterStripCases") {
            let input = case["input"].as_str().expect("input");
            let expected = case["hasFrontmatter"].as_bool().expect("hasFrontmatter");
            assert_eq!(has_yaml_frontmatter(input), expected, "mismatch for {input:?}");
        }
        for case in doc["frontmatterCases"].as_array().expect("frontmatterCases") {
            let name = case["name"].as_str().expect("name");
            let description = case["description"].as_str().expect("description");
            let body = case["body"].as_str().expect("body");
            let generated = build_skill_markdown(name, description, body);
            assert!(has_yaml_frontmatter(&generated));
            assert_eq!(build_skill_markdown(name, description, &generated), generated);
        }

        let ts_cfg = ts_rs::Config::default();
        let imported_ts = ImportedSkillPackage::export_to_string(&ts_cfg).expect("ts export ImportedSkillPackage");
        assert!(imported_ts.contains("packageId: string"));
        assert!(imported_ts.contains("fileName: string"));
        assert!(imported_ts.contains("definition: string"));
        let contents_ts = SkillPackageContents::export_to_string(&ts_cfg).expect("ts export SkillPackageContents");
        assert!(contents_ts.contains("root: string"));
        assert!(contents_ts.contains("SkillPackageFile"));
    }

    #[test]
    fn zip_slip_symlink_duplicate_html_bom_and_nested_subskill_boundaries() {
        let temp = tempfile::tempdir().expect("tempdir");
        let store = temp.path().join("store");

        // helper to build zip with raw entry names
        let build_zip = |entries: &[(&str, &[u8])]| -> Vec<u8> {
            let mut buf = Cursor::new(Vec::new());
            {
                let mut writer = ZipWriter::new(&mut buf);
                for (name, bytes) in entries {
                    writer.start_file(*name, SimpleFileOptions::default()).expect("start_file");
                    writer.write_all(bytes).expect("write_all");
                }
                writer.finish().expect("finish");
            }
            buf.into_inner()
        };

        // 1. Zip slip traversal
        let slip = build_zip(&[("SKILL.md", b"ok"), ("../evil.md", b"x")]);
        assert!(archive_package(store.clone(), "slip.zip".to_owned(), slip).is_err());

        // 2. Backslash entry path
        let backslash = build_zip(&[("SKILL.md", b"ok"), ("a\\b.md", b"x")]);
        assert!(archive_package(store.clone(), "bs.zip".to_owned(), backslash).is_err());

        // 3. Symlink unix mode (use add_symlink so zip crate writes true S_IFLNK mode bits)
        let mut sym_buf = Cursor::new(Vec::new());
        {
            let mut writer = ZipWriter::new(&mut sym_buf);
            writer.start_file("SKILL.md", SimpleFileOptions::default()).expect("start SKILL.md");
            writer.write_all(b"ok").expect("write SKILL.md");
            writer.add_symlink("link.md", "target", SimpleFileOptions::default()).expect("add_symlink");
            writer.finish().expect("finish sym");
        }
        assert!(archive_package(store.clone(), "sym.zip".to_owned(), sym_buf.into_inner()).is_err());

        // 4. Case-insensitive duplicate path
        let dup = build_zip(&[("SKILL.md", b"ok"), ("Ref.md", b"1"), ("ref.md", b"2")]);
        assert!(archive_package(store.clone(), "dup.zip".to_owned(), dup).is_err());

        // 5. Oversized SKILL.md (> 100 KB)
        let big = vec![b'a'; DEFINITION_LIMIT as usize + 1];
        let oversized = build_zip(&[("SKILL.md", &big)]);
        assert!(archive_package(store.clone(), "big.zip".to_owned(), oversized).is_err());

        // 6. HTML disguised as .md and empty/BOM-only .md
        assert!(archive_package(store.clone(), "evil.md".to_owned(), b"  <script>alert(1)</script>".to_vec()).is_err());
        assert!(archive_package(store.clone(), "empty.md".to_owned(), "\u{feff}  \r\n".as_bytes().to_vec()).is_err());

        // 7. Nested sub-skill under root SKILL.md is allowed
        let nested_dir = temp.path().join("nested-ok");
        fs::create_dir_all(nested_dir.join("sub")).expect("mkdir sub");
        fs::write(nested_dir.join("SKILL.md"), "# root").expect("write root");
        fs::write(nested_dir.join("sub/SKILL.md"), "# sub").expect("write sub");
        assert!(archive_directory(store.clone(), nested_dir).is_ok());

        // 8. Pure markdown export -> reimport round-trip (package_id = None)
        let out_zip = temp.path().join("md-only.zip");
        export_package_zip(
            store.clone(),
            None,
            "纯技能".to_owned(),
            "包含 \"引号\" 与冒号: 的描述".to_owned(),
            "正文第一行\n正文第二行".to_owned(),
            out_zip.clone(),
        )
        .expect("export md only");
        let re = archive_package(store, "md-only.zip".to_owned(), fs::read(&out_zip).expect("read md zip"))
            .expect("reimport md zip");
        assert!(has_yaml_frontmatter(&re.definition));
        assert!(re.definition.contains("正文第一行\n正文第二行"));
    }

    #[test]
    fn read_package_file_text_enforces_manifest_size_utf8_and_control_char_guards() {
        let temp = tempfile::tempdir().expect("tempdir");
        let src = temp.path().join("pkg");
        fs::create_dir_all(src.join("references")).expect("mkdir");
        fs::write(src.join("SKILL.md"), "# ok").expect("write skill");
        fs::write(src.join("references/ok.md"), "合法内容").expect("write ok");
        fs::write(src.join("references/bin.txt"), b"abc\x00def").expect("write bin");
        fs::write(src.join("references/bad_utf8.txt"), [0xff_u8, 0xfe, 0xfd]).expect("write utf8");
        fs::write(src.join("references/huge.txt"), vec![b'x'; PREVIEW_FILE_LIMIT as usize + 1]).expect("write huge");

        let store = temp.path().join("store");
        let imported = archive_directory(store.clone(), src).expect("archive");

        assert_eq!(
            read_package_file_text(&store, imported.package_id, "references/ok.md").expect("read ok"),
            "合法内容"
        );
        assert!(read_package_file_text(&store, imported.package_id, "../manifest.json").is_err());
        assert!(read_package_file_text(&store, imported.package_id, "references/missing.md").is_err());
        assert!(read_package_file_text(&store, imported.package_id, "references/bin.txt").is_err());
        assert!(read_package_file_text(&store, imported.package_id, "references/bad_utf8.txt").is_err());
        assert!(read_package_file_text(&store, imported.package_id, "references/huge.txt").is_err());
    }
}
