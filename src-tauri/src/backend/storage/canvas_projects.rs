use rusqlite::{OptionalExtension, Transaction, TransactionBehavior, params};
use serde::{Deserialize, Serialize};

use super::{Storage, now_ms};
use crate::backend::error::{BackendError, BackendResult};

pub(super) const SCHEMA: &str = r#"
CREATE TABLE IF NOT EXISTS canvas_project_folders (
  id TEXT PRIMARY KEY,
  name TEXT NOT NULL COLLATE NOCASE UNIQUE
);
CREATE TABLE IF NOT EXISTS canvas_project_locations (
  canvas_id TEXT PRIMARY KEY REFERENCES canvas_documents(id) ON DELETE CASCADE,
  folder_id TEXT REFERENCES canvas_project_folders(id) ON DELETE SET NULL,
  trashed_at INTEGER
);
"#;

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct CanvasProject {
    id: String,
    title: String,
    folder_id: Option<String>,
    trashed_at: Option<i64>,
    updated_at: i64,
}

#[derive(Serialize)]
pub struct CanvasProjectFolder {
    id: String,
    name: String,
}

#[derive(Serialize)]
pub struct CanvasProjectLibrary {
    folders: Vec<CanvasProjectFolder>,
    projects: Vec<CanvasProject>,
}

#[derive(Deserialize)]
#[serde(tag = "kind", rename_all = "snake_case", rename_all_fields = "camelCase")]
pub enum CanvasProjectAction {
    CreateFolder { name: String },
    RenameFolder { folder_id: String, name: String },
    RemoveFolder { folder_id: String },
    Move { canvas_id: String, folder_id: Option<String> },
    Trash { canvas_id: String },
    TrashMany { canvas_ids: Vec<String> },
    Restore { canvas_id: String },
    Purge { canvas_id: String },
}

fn valid_folder_name(name: &str) -> BackendResult<&str> {
    let name = name.trim();
    if name.is_empty() || name.chars().count() > 80 {
        return Err(BackendError::validation("文件夹名称须为 1–80 个字符。", serde_json::Value::Null));
    }
    Ok(name)
}

fn reject_busy_canvas(transaction: &Transaction<'_>, id: &str) -> BackendResult<()> {
    let title: Option<String> = transaction.query_row(
        "SELECT title FROM canvas_documents WHERE id = ?1 AND (
          EXISTS(SELECT 1 FROM generation_tasks WHERE canvas_id = ?1
            AND status IN ('created','submitting','retry_wait','queued','running'))
          OR EXISTS(SELECT 1 FROM long_video_jobs WHERE canvas_id = ?1
            AND status IN ('planning','generating','composing')))",
        [id], |row| row.get(0),
    ).optional()?;
    if let Some(title) = title {
        return Err(BackendError::Conflict(format!("「{title}」还有任务在执行，请等待任务完成。")));
    }
    Ok(())
}

fn trash_canvas(transaction: &Transaction<'_>, id: &str, timestamp: i64) -> BackendResult<usize> {
    reject_busy_canvas(transaction, id)?;
    Ok(transaction.execute(
        "INSERT INTO canvas_project_locations(canvas_id, trashed_at)
         SELECT id, ?2 FROM canvas_documents WHERE id = ?1
         ON CONFLICT(canvas_id) DO UPDATE SET trashed_at = COALESCE(trashed_at, excluded.trashed_at)",
        params![id, timestamp],
    )?)
}

impl Storage {
    pub fn canvas_project_library(&self) -> BackendResult<CanvasProjectLibrary> {
        let mut connection = self.lock()?;
        let transaction = connection.transaction()?;
        let folders = {
            let mut query = transaction.prepare("SELECT id, name FROM canvas_project_folders ORDER BY name, id")?;
            query.query_map([], |row| Ok(CanvasProjectFolder { id: row.get(0)?, name: row.get(1)? }))?
                .collect::<Result<Vec<_>, _>>()?
        };
        let projects = {
            let mut query = transaction.prepare(
                "SELECT c.id, c.title, p.folder_id, p.trashed_at, c.updated_at
                 FROM canvas_documents c LEFT JOIN canvas_project_locations p ON p.canvas_id = c.id
                 ORDER BY COALESCE(p.trashed_at, c.updated_at) DESC, c.id",
            )?;
            query.query_map([], |row| Ok(CanvasProject {
                id: row.get(0)?, title: row.get(1)?, folder_id: row.get(2)?,
                trashed_at: row.get(3)?, updated_at: row.get(4)?,
            }))?.collect::<Result<Vec<_>, _>>()?
        };
        transaction.commit()?;
        Ok(CanvasProjectLibrary { folders, projects })
    }

    pub fn change_canvas_project(&self, action: CanvasProjectAction) -> BackendResult<()> {
        let mut connection = self.lock()?;
        let transaction = connection.transaction_with_behavior(TransactionBehavior::Immediate)?;
        let changed = match action {
            CanvasProjectAction::CreateFolder { name } => transaction.execute(
                "INSERT OR IGNORE INTO canvas_project_folders(id, name) VALUES (?1, ?2)",
                params![uuid::Uuid::new_v4().to_string(), valid_folder_name(&name)?],
            )?,
            CanvasProjectAction::RenameFolder { folder_id, name } => transaction.execute(
                "UPDATE OR IGNORE canvas_project_folders SET name = ?2 WHERE id = ?1",
                params![folder_id, valid_folder_name(&name)?],
            )?,
            CanvasProjectAction::RemoveFolder { folder_id } => transaction.execute(
                "DELETE FROM canvas_project_folders WHERE id = ?1", [folder_id],
            )?,
            CanvasProjectAction::Move { canvas_id, folder_id } => transaction.execute(
                "INSERT INTO canvas_project_locations(canvas_id, folder_id)
                 SELECT id, ?2 FROM canvas_documents WHERE id = ?1
                   AND (?2 IS NULL OR EXISTS(SELECT 1 FROM canvas_project_folders WHERE id = ?2))
                 ON CONFLICT(canvas_id) DO UPDATE SET folder_id = excluded.folder_id
                 WHERE trashed_at IS NULL",
                params![canvas_id, folder_id],
            )?,
            CanvasProjectAction::Trash { canvas_id } => trash_canvas(&transaction, &canvas_id, now_ms())?,
            CanvasProjectAction::TrashMany { canvas_ids } => {
                let timestamp = now_ms();
                for id in &canvas_ids {
                    if trash_canvas(&transaction, id, timestamp)? == 0 {
                        return Err(BackendError::Conflict("所选画布中有画布已变更，请刷新列表后重试。".into()));
                    }
                }
                canvas_ids.len()
            }
            CanvasProjectAction::Restore { canvas_id } => transaction.execute(
                "UPDATE canvas_project_locations SET trashed_at = NULL WHERE canvas_id = ?1",
                [canvas_id],
            )?,
            CanvasProjectAction::Purge { canvas_id } => {
                let trashed: bool = transaction.query_row(
                    "SELECT EXISTS(SELECT 1 FROM canvas_project_locations WHERE canvas_id = ?1 AND trashed_at IS NOT NULL)",
                    [&canvas_id], |row| row.get(0),
                )?;
                if !trashed {
                    return Err(BackendError::Conflict("只能从回收站永久删除画布。".into()));
                }
                reject_busy_canvas(&transaction, &canvas_id)?;
                super::delete_canvas_data(&transaction, &canvas_id)?
            }
        };
        if changed == 0 {
            return Err(BackendError::Conflict("项目或文件夹已变更，或者文件夹名称重复。请刷新后重试。".into()));
        }
        transaction.commit()?;
        Ok(())
    }
}
