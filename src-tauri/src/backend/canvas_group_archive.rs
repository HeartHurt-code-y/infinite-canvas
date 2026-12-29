use std::{collections::HashSet, fs::File, io, path::PathBuf};

use serde::Deserialize;
use tauri::AppHandle;
use zip::{ZipWriter, write::SimpleFileOptions};

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct GroupArchiveEntry {
    path: PathBuf,
    name: String,
}

#[tauri::command]
pub async fn export_canvas_group_archive(
    app: AppHandle,
    target: PathBuf,
    entries: Vec<GroupArchiveEntry>,
    create_new: Option<bool>,
) -> Result<(), String> {
    let notify_name = target
        .file_name()
        .and_then(|name| name.to_str())
        .unwrap_or("压缩包")
        .to_string();
    tokio::task::spawn_blocking(move || export_archive(target, entries, create_new.unwrap_or(false)).map_err(|error| error.to_string()))
        .await
        .map_err(|error| error.to_string())??;
    super::general_settings::notify_if_enabled(
        &app,
        super::general_settings::NotificationTaskKind::Export,
        "导出完成",
        format!("已导出 {notify_name}"),
    );
    Ok(())
}

fn export_archive(
    target: PathBuf,
    entries: Vec<GroupArchiveEntry>,
    create_new: bool,
) -> Result<(), Box<dyn std::error::Error>> {
    let directory = target.parent().filter(|path| target.is_absolute() && path.is_dir())
        .ok_or("请选择有效的 ZIP 保存位置。")?;
    if entries.is_empty() {
        return Err("没有可下载的组内素材。".into());
    }
    let target_identity = target.canonicalize().ok();
    let mut temporary = tempfile::NamedTempFile::new_in(directory)?;
    let mut archive = ZipWriter::new(temporary.as_file_mut());
    let mut names = HashSet::new();
    for entry in entries {
        let path = entry.path.canonicalize()?;
        if !path.is_file() || Some(&path) == target_identity.as_ref() {
            return Err("素材文件无效，或与导出文件同名。".into());
        }
        let cleaned: String = entry.name.chars().map(|character| {
            if character.is_control() || "/\\:<>|\"?*".contains(character) { '_' } else { character }
        }).collect();
        let cleaned = cleaned.trim_matches(['.', ' ']);
        let name = if cleaned.is_empty() { "素材" } else { cleaned };
        let (stem, extension) = name.rsplit_once('.').map_or((name, ""), |(stem, _)| (stem, &name[stem.len()..]));
        let mut candidate = name.to_owned();
        let mut suffix = 2;
        while !names.insert(candidate.to_lowercase()) {
            candidate = format!("{stem} ({suffix}){extension}");
            suffix += 1;
        }
        let mut file = File::open(&path)?;
        archive.start_file(candidate, SimpleFileOptions::default().large_file(file.metadata()?.len() >= u32::MAX.into()))?;
        io::copy(&mut file, &mut archive)?;
    }
    archive.finish()?.sync_all()?;
    if create_new {
        temporary.persist_noclobber(target)?;
    } else {
        temporary.persist(target)?;
    }
    Ok(())
}
