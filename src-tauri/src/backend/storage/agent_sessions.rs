//! 本地 Agent SQLite `STRICT` 持久化与投影引擎（对齐 LibTV message-history-worker 7 表语义）：
//! - `agent_sessions`：11 态运行状态机、审批与执行模式、局部/全局序号
//! - `agent_messages`：完整消息与 AG-UI 事件流（带 SHA-256 `record_hash` 完整性校验）
//! - `agent_context`：投影后的纯模型上下文窗口（支持手动/自动摘要压缩）
//! - `agent_command_queue`：运行中排队指令（区分 `steer` 与 `busy_turn_fallback`）
//! - `agent_outbox`：事务发件箱（断电/重启幂等恢复）
//! - `agent_acp_events` & `agent_acp_streams`：AG-UI/ACP 流式信封与 `persisted_through` 游标
//! - `agent_project_permissions`：项目级桌面权限策略（`ask` / `full_access`）与用量预算阈值

use rusqlite::{OptionalExtension, TransactionBehavior, params};
use serde::{Deserialize, Serialize};
use sha2::{Digest as _, Sha256};

use super::{Storage, now_ms};
use crate::backend::error::{BackendError, BackendResult};

pub(super) const SCHEMA: &str = r#"
CREATE TABLE IF NOT EXISTS agent_sessions (
  session_id TEXT PRIMARY KEY,
  canvas_id TEXT NOT NULL,
  name TEXT NOT NULL DEFAULT '新对话',
  execution_mode TEXT NOT NULL DEFAULT 'local' CHECK (execution_mode IN ('local', 'cloud')),
  approval_mode TEXT NOT NULL DEFAULT 'ask_for_approval' CHECK (approval_mode IN ('ask_for_approval', 'auto')),
  dry_run_intent INTEGER NOT NULL DEFAULT 0 CHECK (dry_run_intent IN (0, 1)),
  latest_seq INTEGER NOT NULL DEFAULT 0 CHECK (latest_seq >= 0),
  latest_local_seq INTEGER NOT NULL DEFAULT 0 CHECK (latest_local_seq >= 0),
  current_run_id TEXT,
  run_status TEXT NOT NULL DEFAULT 'idle' CHECK (run_status IN (
    'idle', 'pending', 'dispatching', 'running', 'awaiting_user',
    'resuming', 'cancelling', 'completed', 'failed', 'cancelled', 'interrupted'
  )),
  created_at INTEGER NOT NULL CHECK (created_at >= 0),
  updated_at INTEGER NOT NULL CHECK (updated_at >= created_at),
  CHECK ((run_status = 'idle') = (current_run_id IS NULL))
) STRICT;

CREATE INDEX IF NOT EXISTS idx_agent_sessions_canvas
  ON agent_sessions(canvas_id, updated_at DESC);

CREATE TABLE IF NOT EXISTS agent_messages (
  record_id TEXT PRIMARY KEY,
  session_id TEXT NOT NULL REFERENCES agent_sessions(session_id) ON DELETE CASCADE,
  record_kind TEXT NOT NULL CHECK (record_kind IN ('complete_message', 'agui_event')),
  message_id TEXT,
  run_id TEXT NOT NULL,
  seq INTEGER CHECK (seq IS NULL OR seq > 0),
  local_seq INTEGER NOT NULL CHECK (local_seq > 0),
  role TEXT CHECK (role IS NULL OR role IN ('user', 'assistant', 'tool', 'activity')),
  content_json TEXT NOT NULL CHECK (json_valid(content_json)),
  tool_calls_json TEXT CHECK (tool_calls_json IS NULL OR json_valid(tool_calls_json)),
  tool_call_id TEXT,
  event_type TEXT,
  record_hash TEXT NOT NULL CHECK (length(record_hash) = 64),
  created_at INTEGER NOT NULL CHECK (created_at >= 0),
  CHECK (
    (record_kind = 'complete_message' AND message_id IS NOT NULL AND role IS NOT NULL AND event_type IS NULL)
    OR
    (record_kind = 'agui_event' AND event_type IS NOT NULL)
  ),
  UNIQUE (session_id, local_seq)
) STRICT;

CREATE INDEX IF NOT EXISTS idx_agent_messages_session_run
  ON agent_messages(session_id, run_id, local_seq);

CREATE TABLE IF NOT EXISTS agent_context (
  session_id TEXT NOT NULL REFERENCES agent_sessions(session_id) ON DELETE CASCADE,
  message_id TEXT NOT NULL,
  role TEXT NOT NULL CHECK (role IN ('user', 'assistant', 'tool')),
  content TEXT NOT NULL,
  tool_calls_json TEXT CHECK (tool_calls_json IS NULL OR json_valid(tool_calls_json)),
  tool_call_id TEXT,
  local_seq_start INTEGER NOT NULL CHECK (local_seq_start > 0),
  local_seq_end INTEGER NOT NULL CHECK (local_seq_end >= local_seq_start),
  created_at INTEGER NOT NULL CHECK (created_at >= 0),
  updated_at INTEGER NOT NULL CHECK (updated_at >= created_at),
  CHECK ((role = 'tool') = (tool_call_id IS NOT NULL)),
  PRIMARY KEY (session_id, message_id)
) STRICT;

CREATE INDEX IF NOT EXISTS idx_agent_context_sequence
  ON agent_context(session_id, local_seq_start);

CREATE TABLE IF NOT EXISTS agent_command_queue (
  command_id TEXT PRIMARY KEY,
  session_id TEXT NOT NULL REFERENCES agent_sessions(session_id) ON DELETE CASCADE,
  source_id TEXT NOT NULL,
  message_id TEXT NOT NULL,
  run_id TEXT,
  text TEXT NOT NULL,
  display_content TEXT NOT NULL,
  model_text TEXT,
  delivery TEXT NOT NULL DEFAULT 'rendered' CHECK (delivery IN ('stream', 'rendered')),
  origin TEXT NOT NULL DEFAULT 'busy_turn_fallback' CHECK (origin IN ('steer', 'busy_turn_fallback')),
  state TEXT NOT NULL DEFAULT 'pending' CHECK (state IN (
    'pending', 'dispatching', 'accepted', 'consumed',
    'recoverable', 'outcome_unknown', 'cancelled'
  )),
  created_at INTEGER NOT NULL CHECK (created_at >= 0),
  updated_at INTEGER NOT NULL CHECK (updated_at >= created_at),
  request_json TEXT NOT NULL CHECK (json_valid(request_json)),
  CHECK (state <> 'consumed' OR run_id IS NOT NULL),
  UNIQUE (session_id, source_id),
  UNIQUE (session_id, message_id)
) STRICT;

CREATE INDEX IF NOT EXISTS idx_agent_command_queue_session_state
  ON agent_command_queue(session_id, state, created_at);

CREATE TABLE IF NOT EXISTS agent_outbox (
  turn_id TEXT PRIMARY KEY,
  session_id TEXT NOT NULL REFERENCES agent_sessions(session_id) ON DELETE CASCADE,
  run_id TEXT NOT NULL,
  user_record_id TEXT NOT NULL REFERENCES agent_messages(record_id) ON DELETE CASCADE,
  kind TEXT NOT NULL DEFAULT 'initial' CHECK (kind IN ('initial', 'feedback')),
  request_json TEXT NOT NULL CHECK (json_valid(request_json)),
  request_hash TEXT NOT NULL CHECK (length(request_hash) = 64),
  state TEXT NOT NULL DEFAULT 'queued' CHECK (state IN (
    'queued', 'dispatching', 'accepted', 'outcome_unknown', 'cancelled'
  )),
  created_at INTEGER NOT NULL CHECK (created_at >= 0),
  dispatch_started_at INTEGER,
  finalized_at INTEGER,
  outcome_json TEXT CHECK (outcome_json IS NULL OR json_valid(outcome_json))
) STRICT;

CREATE INDEX IF NOT EXISTS idx_agent_outbox_session_state
  ON agent_outbox(session_id, state, created_at);

CREATE TABLE IF NOT EXISTS agent_acp_events (
  event_id TEXT PRIMARY KEY,
  session_id TEXT NOT NULL REFERENCES agent_sessions(session_id) ON DELETE CASCADE,
  run_id TEXT NOT NULL,
  connection_id TEXT NOT NULL,
  stream_key TEXT NOT NULL,
  envelope_sequence INTEGER NOT NULL CHECK (envelope_sequence > 0),
  channel TEXT NOT NULL DEFAULT 'session' CHECK (channel = 'session'),
  event_type TEXT NOT NULL,
  envelope_json TEXT NOT NULL CHECK (json_valid(envelope_json)),
  envelope_hash TEXT NOT NULL CHECK (length(envelope_hash) = 64),
  received_at INTEGER NOT NULL CHECK (received_at >= 0),
  UNIQUE (connection_id, stream_key, envelope_sequence)
) STRICT;

CREATE TABLE IF NOT EXISTS agent_acp_streams (
  connection_id TEXT NOT NULL,
  stream_key TEXT NOT NULL,
  session_id TEXT NOT NULL REFERENCES agent_sessions(session_id) ON DELETE CASCADE,
  persisted_through INTEGER NOT NULL DEFAULT 0 CHECK (persisted_through >= 0),
  updated_at INTEGER NOT NULL CHECK (updated_at >= 0),
  PRIMARY KEY (connection_id, stream_key)
) STRICT;

CREATE TABLE IF NOT EXISTS agent_project_permissions (
  canvas_id TEXT PRIMARY KEY,
  policy TEXT NOT NULL DEFAULT 'ask' CHECK (policy IN ('ask', 'full_access')),
  allow_files INTEGER NOT NULL DEFAULT 1 CHECK (allow_files IN (0, 1)),
  allow_terminal INTEGER NOT NULL DEFAULT 0 CHECK (allow_terminal IN (0, 1)),
  allow_internet INTEGER NOT NULL DEFAULT 1 CHECK (allow_internet IN (0, 1)),
  budget_threshold INTEGER NOT NULL DEFAULT 0 CHECK (budget_threshold >= 0),
  budget_spent INTEGER NOT NULL DEFAULT 0 CHECK (budget_spent >= 0),
  updated_at INTEGER NOT NULL CHECK (updated_at >= 0)
) STRICT;
"#;

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct AgentSessionRecord {
    pub session_id: String,
    pub canvas_id: String,
    pub name: String,
    pub execution_mode: String,
    pub approval_mode: String,
    pub dry_run_intent: bool,
    pub latest_seq: i64,
    pub latest_local_seq: i64,
    pub current_run_id: Option<String>,
    pub run_status: String,
    pub created_at: i64,
    pub updated_at: i64,
}

#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct AgentSessionUpsertInput {
    pub session_id: Option<String>,
    pub canvas_id: String,
    pub name: Option<String>,
    pub execution_mode: Option<String>,
    pub approval_mode: Option<String>,
    pub dry_run_intent: Option<bool>,
    pub run_status: Option<String>,
    pub current_run_id: Option<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct AgentMessageRecord {
    pub record_id: String,
    pub session_id: String,
    pub record_kind: String,
    pub message_id: Option<String>,
    pub run_id: String,
    pub seq: Option<i64>,
    pub local_seq: i64,
    pub role: Option<String>,
    pub content_json: String,
    pub tool_calls_json: Option<String>,
    pub tool_call_id: Option<String>,
    pub event_type: Option<String>,
    pub record_hash: String,
    pub created_at: i64,
}

#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct AgentMessageAppendInput {
    pub session_id: String,
    pub canvas_id: Option<String>,
    pub record_kind: String,
    pub message_id: Option<String>,
    pub run_id: String,
    pub role: Option<String>,
    pub content_json: String,
    pub tool_calls_json: Option<String>,
    pub tool_call_id: Option<String>,
    pub event_type: Option<String>,
    pub project_to_context: Option<bool>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct AgentQueuedCommandRecord {
    pub command_id: String,
    pub session_id: String,
    pub source_id: String,
    pub message_id: String,
    pub run_id: Option<String>,
    pub text: String,
    pub display_content: String,
    pub model_text: Option<String>,
    pub delivery: String,
    pub origin: String,
    pub state: String,
    pub created_at: i64,
    pub updated_at: i64,
    pub request_json: String,
}

#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct AgentQueueStageInput {
    pub session_id: String,
    pub canvas_id: Option<String>,
    pub text: String,
    pub display_content: Option<String>,
    pub model_text: Option<String>,
    pub delivery: Option<String>,
    pub origin: Option<String>,
    pub request_json: Option<String>,
}

#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct AgentQueueOperateInput {
    pub command_id: String,
    pub action: String,
    pub run_id: Option<String>,
    pub text: Option<String>,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct AgentCompactionResult {
    pub session_id: String,
    pub compacted_count: usize,
    pub remaining_count: usize,
    pub summary_message_id: String,
    pub compacted_at: i64,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct AgentProjectPermissionRecord {
    pub canvas_id: String,
    pub policy: String,
    pub allow_files: bool,
    pub allow_terminal: bool,
    pub allow_internet: bool,
    pub budget_threshold: i64,
    pub budget_spent: i64,
    pub updated_at: i64,
}

#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct AgentProjectPermissionUpdate {
    pub canvas_id: String,
    pub policy: Option<String>,
    pub allow_files: Option<bool>,
    pub allow_terminal: Option<bool>,
    pub allow_internet: Option<bool>,
    pub budget_threshold: Option<i64>,
    pub budget_spent_delta: Option<i64>,
}

#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct AgentAcpEventInput {
    pub session_id: String,
    pub canvas_id: Option<String>,
    pub run_id: String,
    pub connection_id: String,
    pub stream_key: String,
    pub event_type: String,
    pub envelope_json: String,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct AgentAcpEventRecord {
    pub event_id: String,
    pub envelope_sequence: i64,
    pub persisted_through: i64,
}

fn sha256_hex(input: &str) -> String {
    let mut hasher = Sha256::new();
    hasher.update(input.as_bytes());
    hex::encode(hasher.finalize())
}

fn valid_run_status(status: &str) -> &str {
    match status {
        "idle" | "pending" | "dispatching" | "running" | "awaiting_user" | "resuming"
        | "cancelling" | "completed" | "failed" | "cancelled" | "interrupted" => status,
        _ => "idle",
    }
}

fn ensure_session_row(
    tx: &rusqlite::Transaction<'_>,
    session_id: &str,
    canvas_id: &str,
    timestamp: i64,
) -> BackendResult<()> {
    tx.execute(
        "INSERT OR IGNORE INTO agent_sessions (
            session_id, canvas_id, name, execution_mode, approval_mode, dry_run_intent,
            latest_seq, latest_local_seq, current_run_id, run_status, created_at, updated_at
         ) VALUES (?1, ?2, '新对话', 'local', 'ask_for_approval', 0, 0, 0, NULL, 'idle', ?3, ?3)",
        params![session_id, canvas_id, timestamp],
    )?;
    Ok(())
}

impl Storage {
    pub fn list_agent_sessions(&self, canvas_id: &str) -> BackendResult<Vec<AgentSessionRecord>> {
        let connection = self.lock()?;
        let mut stmt = connection.prepare(
            "SELECT session_id, canvas_id, name, execution_mode, approval_mode, dry_run_intent,
                    latest_seq, latest_local_seq, current_run_id, run_status, created_at, updated_at
             FROM agent_sessions
             WHERE canvas_id = ?1
             ORDER BY updated_at DESC, session_id DESC
             LIMIT 100",
        )?;
        let rows = stmt
            .query_map([canvas_id], |row| {
                Ok(AgentSessionRecord {
                    session_id: row.get(0)?,
                    canvas_id: row.get(1)?,
                    name: row.get(2)?,
                    execution_mode: row.get(3)?,
                    approval_mode: row.get(4)?,
                    dry_run_intent: row.get::<_, i64>(5)? != 0,
                    latest_seq: row.get(6)?,
                    latest_local_seq: row.get(7)?,
                    current_run_id: row.get(8)?,
                    run_status: row.get(9)?,
                    created_at: row.get(10)?,
                    updated_at: row.get(11)?,
                })
            })?
            .collect::<Result<Vec<_>, _>>()?;
        Ok(rows)
    }

    pub fn upsert_agent_session(
        &self,
        input: AgentSessionUpsertInput,
    ) -> BackendResult<AgentSessionRecord> {
        let canvas_id = input.canvas_id.trim();
        if canvas_id.is_empty() {
            return Err(BackendError::validation(
                "canvasId 不能为空",
                serde_json::Value::Null,
            ));
        }
        let session_id = input
            .session_id
            .as_deref()
            .map(str::trim)
            .filter(|s| !s.is_empty())
            .map(str::to_string)
            .unwrap_or_else(|| format!("sess_{}", uuid::Uuid::new_v4().simple()));
        let now = now_ms();
        let execution_mode = match input.execution_mode.as_deref() {
            Some("cloud") => "cloud",
            _ => "local",
        };
        let approval_mode = match input.approval_mode.as_deref() {
            Some("auto") => "auto",
            _ => "ask_for_approval",
        };
        let dry_run = i64::from(input.dry_run_intent.unwrap_or(false));
        let requested_status = valid_run_status(input.run_status.as_deref().unwrap_or("idle"));
        let (run_status, current_run_id) = if requested_status == "idle" {
            ("idle", None)
        } else {
            (
                requested_status,
                input
                    .current_run_id
                    .filter(|s| !s.trim().is_empty())
                    .or_else(|| Some(format!("run_{}", uuid::Uuid::new_v4().simple()))),
            )
        };
        let name = input
            .name
            .as_deref()
            .map(str::trim)
            .filter(|s| !s.is_empty())
            .unwrap_or("新对话");

        let mut connection = self.lock()?;
        let tx = connection.transaction_with_behavior(TransactionBehavior::Immediate)?;
        tx.execute(
            "INSERT INTO agent_sessions (
                session_id, canvas_id, name, execution_mode, approval_mode, dry_run_intent,
                latest_seq, latest_local_seq, current_run_id, run_status, created_at, updated_at
             ) VALUES (?1, ?2, ?3, ?4, ?5, ?6, 0, 0, ?7, ?8, ?9, ?9)
             ON CONFLICT(session_id) DO UPDATE SET
                name = COALESCE(NULLIF(?3, ''), agent_sessions.name),
                execution_mode = ?4,
                approval_mode = ?5,
                dry_run_intent = ?6,
                current_run_id = ?7,
                run_status = ?8,
                updated_at = MAX(agent_sessions.updated_at, ?9)",
            params![
                session_id,
                canvas_id,
                name,
                execution_mode,
                approval_mode,
                dry_run,
                current_run_id,
                run_status,
                now
            ],
        )?;
        let record = tx.query_row(
            "SELECT session_id, canvas_id, name, execution_mode, approval_mode, dry_run_intent,
                    latest_seq, latest_local_seq, current_run_id, run_status, created_at, updated_at
             FROM agent_sessions WHERE session_id = ?1",
            [&session_id],
            |row| {
                Ok(AgentSessionRecord {
                    session_id: row.get(0)?,
                    canvas_id: row.get(1)?,
                    name: row.get(2)?,
                    execution_mode: row.get(3)?,
                    approval_mode: row.get(4)?,
                    dry_run_intent: row.get::<_, i64>(5)? != 0,
                    latest_seq: row.get(6)?,
                    latest_local_seq: row.get(7)?,
                    current_run_id: row.get(8)?,
                    run_status: row.get(9)?,
                    created_at: row.get(10)?,
                    updated_at: row.get(11)?,
                })
            },
        )?;
        tx.commit()?;
        Ok(record)
    }

    pub fn delete_agent_session(&self, session_id: &str) -> BackendResult<bool> {
        let connection = self.lock()?;
        let affected = connection.execute(
            "DELETE FROM agent_sessions WHERE session_id = ?1",
            [session_id],
        )?;
        Ok(affected > 0)
    }

    pub fn append_agent_message(
        &self,
        input: AgentMessageAppendInput,
    ) -> BackendResult<AgentMessageRecord> {
        let now = now_ms();
        let record_id = format!("rec_{}", uuid::Uuid::new_v4().simple());
        let record_kind = if input.record_kind == "agui_event" {
            "agui_event"
        } else {
            "complete_message"
        };
        let message_id = if record_kind == "complete_message" {
            Some(
                input
                    .message_id
                    .filter(|s| !s.trim().is_empty())
                    .unwrap_or_else(|| format!("msg_{}", uuid::Uuid::new_v4().simple())),
            )
        } else {
            input.message_id.filter(|s| !s.trim().is_empty())
        };
        let role = if record_kind == "complete_message" {
            Some(
                match input.role.as_deref() {
                    Some("user") => "user",
                    Some("tool") => "tool",
                    Some("activity") => "activity",
                    _ => "assistant",
                }
                .to_string(),
            )
        } else {
            input.role
        };
        let event_type = if record_kind == "agui_event" {
            Some(
                input
                    .event_type
                    .filter(|s| !s.trim().is_empty())
                    .unwrap_or_else(|| "ACTIVITY_DELTA".to_string()),
            )
        } else {
            None
        };
        let content_json = if serde_json::from_str::<serde_json::Value>(&input.content_json).is_ok()
        {
            input.content_json
        } else {
            serde_json::to_string(&input.content_json).unwrap_or_else(|_| "\"\"".to_string())
        };
        let record_hash = sha256_hex(&format!(
            "{}|{}|{}|{}|{}",
            input.session_id,
            input.run_id,
            record_kind,
            event_type.as_deref().unwrap_or(""),
            content_json
        ));

        let mut connection = self.lock()?;
        let tx = connection.transaction_with_behavior(TransactionBehavior::Immediate)?;
        ensure_session_row(
            &tx,
            &input.session_id,
            input.canvas_id.as_deref().unwrap_or("default"),
            now,
        )?;
        let next_seq: i64 = tx.query_row(
            "SELECT latest_local_seq + 1 FROM agent_sessions WHERE session_id = ?1",
            [&input.session_id],
            |row| row.get(0),
        )?;
        tx.execute(
            "INSERT INTO agent_messages (
                record_id, session_id, record_kind, message_id, run_id, seq, local_seq,
                role, content_json, tool_calls_json, tool_call_id, event_type, record_hash, created_at
             ) VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?6, ?7, ?8, ?9, ?10, ?11, ?12, ?13)",
            params![
                record_id,
                input.session_id,
                record_kind,
                message_id,
                input.run_id,
                next_seq,
                role,
                content_json,
                input.tool_calls_json,
                input.tool_call_id,
                event_type,
                record_hash,
                now
            ],
        )?;
        tx.execute(
            "UPDATE agent_sessions
             SET latest_seq = ?2, latest_local_seq = ?2, updated_at = MAX(updated_at, ?3)
             WHERE session_id = ?1",
            params![input.session_id, next_seq, now],
        )?;

        if input.project_to_context.unwrap_or(record_kind == "complete_message") {
            if let (Some(mid), Some(r)) = (message_id.as_deref(), role.as_deref()) {
                if matches!(r, "user" | "assistant" | "tool")
                    && (r != "tool" || input.tool_call_id.is_some())
                {
                    tx.execute(
                        "INSERT INTO agent_context (
                            session_id, message_id, role, content, tool_calls_json, tool_call_id,
                            local_seq_start, local_seq_end, created_at, updated_at
                         ) VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?7, ?8, ?8)
                         ON CONFLICT(session_id, message_id) DO UPDATE SET
                            content = excluded.content,
                            tool_calls_json = excluded.tool_calls_json,
                            local_seq_end = MAX(agent_context.local_seq_end, excluded.local_seq_end),
                            updated_at = MAX(agent_context.updated_at, excluded.updated_at)",
                        params![
                            input.session_id,
                            mid,
                            r,
                            content_json,
                            input.tool_calls_json,
                            if r == "tool" { input.tool_call_id.as_deref() } else { None },
                            next_seq,
                            now
                        ],
                    )?;
                }
            }
        }
        tx.commit()?;

        Ok(AgentMessageRecord {
            record_id,
            session_id: input.session_id,
            record_kind: record_kind.to_string(),
            message_id,
            run_id: input.run_id,
            seq: Some(next_seq),
            local_seq: next_seq,
            role,
            content_json,
            tool_calls_json: input.tool_calls_json,
            tool_call_id: input.tool_call_id,
            event_type,
            record_hash,
            created_at: now,
        })
    }

    pub fn list_agent_messages(
        &self,
        session_id: &str,
        after_seq: Option<i64>,
    ) -> BackendResult<Vec<AgentMessageRecord>> {
        let connection = self.lock()?;
        let after = after_seq.unwrap_or(0);
        let mut stmt = connection.prepare(
            "SELECT record_id, session_id, record_kind, message_id, run_id, seq, local_seq,
                    role, content_json, tool_calls_json, tool_call_id, event_type, record_hash, created_at
             FROM agent_messages
             WHERE session_id = ?1 AND local_seq > ?2
             ORDER BY local_seq ASC
             LIMIT 500",
        )?;
        let rows = stmt
            .query_map(params![session_id, after], |row| {
                Ok(AgentMessageRecord {
                    record_id: row.get(0)?,
                    session_id: row.get(1)?,
                    record_kind: row.get(2)?,
                    message_id: row.get(3)?,
                    run_id: row.get(4)?,
                    seq: row.get(5)?,
                    local_seq: row.get(6)?,
                    role: row.get(7)?,
                    content_json: row.get(8)?,
                    tool_calls_json: row.get(9)?,
                    tool_call_id: row.get(10)?,
                    event_type: row.get(11)?,
                    record_hash: row.get(12)?,
                    created_at: row.get(13)?,
                })
            })?
            .collect::<Result<Vec<_>, _>>()?;
        Ok(rows)
    }

    pub fn list_agent_command_queue(
        &self,
        session_id: &str,
    ) -> BackendResult<Vec<AgentQueuedCommandRecord>> {
        let connection = self.lock()?;
        let mut stmt = connection.prepare(
            "SELECT command_id, session_id, source_id, message_id, run_id, text, display_content,
                    model_text, delivery, origin, state, created_at, updated_at, request_json
             FROM agent_command_queue
             WHERE session_id = ?1 AND state IN ('pending', 'dispatching', 'accepted', 'recoverable')
             ORDER BY CASE origin WHEN 'steer' THEN 0 ELSE 1 END, created_at ASC",
        )?;
        let rows = stmt
            .query_map([session_id], |row| {
                Ok(AgentQueuedCommandRecord {
                    command_id: row.get(0)?,
                    session_id: row.get(1)?,
                    source_id: row.get(2)?,
                    message_id: row.get(3)?,
                    run_id: row.get(4)?,
                    text: row.get(5)?,
                    display_content: row.get(6)?,
                    model_text: row.get(7)?,
                    delivery: row.get(8)?,
                    origin: row.get(9)?,
                    state: row.get(10)?,
                    created_at: row.get(11)?,
                    updated_at: row.get(12)?,
                    request_json: row.get(13)?,
                })
            })?
            .collect::<Result<Vec<_>, _>>()?;
        Ok(rows)
    }

    pub fn stage_agent_queued_command(
        &self,
        input: AgentQueueStageInput,
    ) -> BackendResult<AgentQueuedCommandRecord> {
        let text = input.text.trim();
        if text.is_empty() {
            return Err(BackendError::validation(
                "排队指令内容不能为空",
                serde_json::Value::Null,
            ));
        }
        let now = now_ms();
        let command_id = format!("cmd_{}", uuid::Uuid::new_v4().simple());
        let source_id = format!("src_{}", uuid::Uuid::new_v4().simple());
        let message_id = format!("qmsg_{}", uuid::Uuid::new_v4().simple());
        let delivery = if input.delivery.as_deref() == Some("stream") {
            "stream"
        } else {
            "rendered"
        };
        let origin = if input.origin.as_deref() == Some("steer") {
            "steer"
        } else {
            "busy_turn_fallback"
        };
        let display_content = input
            .display_content
            .filter(|s| !s.trim().is_empty())
            .unwrap_or_else(|| text.to_string());
        let request_json = input
            .request_json
            .filter(|s| serde_json::from_str::<serde_json::Value>(s).is_ok())
            .unwrap_or_else(|| "{}".to_string());

        let mut connection = self.lock()?;
        let tx = connection.transaction_with_behavior(TransactionBehavior::Immediate)?;
        ensure_session_row(
            &tx,
            &input.session_id,
            input.canvas_id.as_deref().unwrap_or("default"),
            now,
        )?;
        tx.execute(
            "INSERT INTO agent_command_queue (
                command_id, session_id, source_id, message_id, run_id, text, display_content,
                model_text, delivery, origin, state, created_at, updated_at, request_json
             ) VALUES (?1, ?2, ?3, ?4, NULL, ?5, ?6, ?7, ?8, ?9, 'pending', ?10, ?10, ?11)",
            params![
                command_id,
                input.session_id,
                source_id,
                message_id,
                text,
                display_content,
                input.model_text,
                delivery,
                origin,
                now,
                request_json
            ],
        )?;
        tx.commit()?;

        Ok(AgentQueuedCommandRecord {
            command_id,
            session_id: input.session_id,
            source_id,
            message_id,
            run_id: None,
            text: text.to_string(),
            display_content,
            model_text: input.model_text,
            delivery: delivery.to_string(),
            origin: origin.to_string(),
            state: "pending".to_string(),
            created_at: now,
            updated_at: now,
            request_json,
        })
    }

    pub fn operate_agent_queued_command(&self, input: AgentQueueOperateInput) -> BackendResult<bool> {
        let now = now_ms();
        let connection = self.lock()?;
        let affected = match input.action.as_str() {
            "consume" => {
                let run_id = input
                    .run_id
                    .filter(|s| !s.trim().is_empty())
                    .unwrap_or_else(|| format!("run_{}", uuid::Uuid::new_v4().simple()));
                connection.execute(
                    "UPDATE agent_command_queue
                     SET state = 'consumed', run_id = ?2, updated_at = MAX(updated_at, ?3)
                     WHERE command_id = ?1",
                    params![input.command_id, run_id, now],
                )?
            }
            "cancel" => connection.execute(
                "UPDATE agent_command_queue
                 SET state = 'cancelled', updated_at = MAX(updated_at, ?2)
                 WHERE command_id = ?1",
                params![input.command_id, now],
            )?,
            "steer" => connection.execute(
                "UPDATE agent_command_queue
                 SET origin = 'steer', updated_at = MAX(updated_at, ?2)
                 WHERE command_id = ?1",
                params![input.command_id, now],
            )?,
            "recover" => connection.execute(
                "UPDATE agent_command_queue
                 SET state = 'pending', updated_at = MAX(updated_at, ?2)
                 WHERE command_id = ?1",
                params![input.command_id, now],
            )?,
            "edit" => {
                let next_text = input.text.as_deref().map(str::trim).unwrap_or("");
                if next_text.is_empty() {
                    return Err(BackendError::validation(
                        "编辑后的指令不能为空",
                        serde_json::Value::Null,
                    ));
                }
                connection.execute(
                    "UPDATE agent_command_queue
                     SET text = ?2, display_content = ?2, updated_at = MAX(updated_at, ?3)
                     WHERE command_id = ?1",
                    params![input.command_id, next_text, now],
                )?
            }
            _ => {
                return Err(BackendError::validation(
                    "不支持的队列操作类型",
                    serde_json::Value::Null,
                ));
            }
        };
        Ok(affected > 0)
    }

    pub fn compact_agent_session(
        &self,
        session_id: &str,
        canvas_id: Option<&str>,
        summary_text: &str,
        keep_recent: usize,
    ) -> BackendResult<AgentCompactionResult> {
        let now = now_ms();
        let summary_message_id = format!("compact_{}", uuid::Uuid::new_v4().simple());
        let keep = keep_recent.clamp(2, 20);
        let mut connection = self.lock()?;
        let tx = connection.transaction_with_behavior(TransactionBehavior::Immediate)?;
        ensure_session_row(&tx, session_id, canvas_id.unwrap_or("default"), now)?;
        let rows: Vec<(String, i64)> = {
            let mut stmt = tx.prepare(
                "SELECT message_id, local_seq_start
                 FROM agent_context
                 WHERE session_id = ?1
                 ORDER BY local_seq_start ASC",
            )?;
            let collected = stmt
                .query_map([session_id], |row| Ok((row.get(0)?, row.get(1)?)))?
                .collect::<Result<Vec<_>, _>>()?;
            collected
        };
        let to_compact = rows.len().saturating_sub(keep);
        if to_compact > 0 {
            let cutoff_seq = rows[to_compact - 1].1;
            tx.execute(
                "DELETE FROM agent_context
                 WHERE session_id = ?1 AND local_seq_start <= ?2",
                params![session_id, cutoff_seq],
            )?;
            let summary_json = serde_json::to_string(&serde_json::json!({
                "kind": "compaction_summary",
                "compactedMessages": to_compact,
                "summary": summary_text.trim(),
            }))
            .unwrap_or_else(|_| "{}".to_string());
            tx.execute(
                "INSERT INTO agent_context (
                    session_id, message_id, role, content, tool_calls_json, tool_call_id,
                    local_seq_start, local_seq_end, created_at, updated_at
                 ) VALUES (?1, ?2, 'assistant', ?3, NULL, NULL, 1, ?4, ?5, ?5)",
                params![session_id, summary_message_id, summary_json, cutoff_seq.max(1), now],
            )?;
        }
        let remaining_count: i64 = tx.query_row(
            "SELECT COUNT(*) FROM agent_context WHERE session_id = ?1",
            [session_id],
            |row| row.get(0),
        )?;
        tx.commit()?;
        Ok(AgentCompactionResult {
            session_id: session_id.to_string(),
            compacted_count: to_compact,
            remaining_count: remaining_count.max(0) as usize,
            summary_message_id,
            compacted_at: now,
        })
    }

    pub fn get_agent_project_permission(
        &self,
        canvas_id: &str,
    ) -> BackendResult<AgentProjectPermissionRecord> {
        let connection = self.lock()?;
        let row = connection
            .query_row(
                "SELECT canvas_id, policy, allow_files, allow_terminal, allow_internet,
                        budget_threshold, budget_spent, updated_at
                 FROM agent_project_permissions WHERE canvas_id = ?1",
                [canvas_id],
                |row| {
                    Ok(AgentProjectPermissionRecord {
                        canvas_id: row.get(0)?,
                        policy: row.get(1)?,
                        allow_files: row.get::<_, i64>(2)? != 0,
                        allow_terminal: row.get::<_, i64>(3)? != 0,
                        allow_internet: row.get::<_, i64>(4)? != 0,
                        budget_threshold: row.get(5)?,
                        budget_spent: row.get(6)?,
                        updated_at: row.get(7)?,
                    })
                },
            )
            .optional()?;
        Ok(row.unwrap_or_else(|| AgentProjectPermissionRecord {
            canvas_id: canvas_id.to_string(),
            policy: "ask".to_string(),
            allow_files: true,
            allow_terminal: false,
            allow_internet: true,
            budget_threshold: 0,
            budget_spent: 0,
            updated_at: 0,
        }))
    }

    pub fn set_agent_project_permission(
        &self,
        input: AgentProjectPermissionUpdate,
    ) -> BackendResult<AgentProjectPermissionRecord> {
        let current = self.get_agent_project_permission(&input.canvas_id)?;
        let now = now_ms();
        let policy = match input.policy.as_deref() {
            Some("full_access") => "full_access".to_string(),
            Some("ask") => "ask".to_string(),
            _ => current.policy,
        };
        let allow_files = input.allow_files.unwrap_or(current.allow_files);
        let allow_terminal = input.allow_terminal.unwrap_or(current.allow_terminal);
        let allow_internet = input.allow_internet.unwrap_or(current.allow_internet);
        let budget_threshold = input
            .budget_threshold
            .map(|v| v.max(0))
            .unwrap_or(current.budget_threshold);
        let budget_spent = (current.budget_spent + input.budget_spent_delta.unwrap_or(0)).max(0);

        let connection = self.lock()?;
        connection.execute(
            "INSERT INTO agent_project_permissions (
                canvas_id, policy, allow_files, allow_terminal, allow_internet,
                budget_threshold, budget_spent, updated_at
             ) VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8)
             ON CONFLICT(canvas_id) DO UPDATE SET
                policy = excluded.policy,
                allow_files = excluded.allow_files,
                allow_terminal = excluded.allow_terminal,
                allow_internet = excluded.allow_internet,
                budget_threshold = excluded.budget_threshold,
                budget_spent = excluded.budget_spent,
                updated_at = excluded.updated_at",
            params![
                input.canvas_id,
                policy,
                i64::from(allow_files),
                i64::from(allow_terminal),
                i64::from(allow_internet),
                budget_threshold,
                budget_spent,
                now
            ],
        )?;
        Ok(AgentProjectPermissionRecord {
            canvas_id: input.canvas_id,
            policy,
            allow_files,
            allow_terminal,
            allow_internet,
            budget_threshold,
            budget_spent,
            updated_at: now,
        })
    }

    pub fn record_agent_acp_event(
        &self,
        input: AgentAcpEventInput,
    ) -> BackendResult<AgentAcpEventRecord> {
        let now = now_ms();
        let event_id = format!("acp_{}", uuid::Uuid::new_v4().simple());
        let envelope_json = if serde_json::from_str::<serde_json::Value>(&input.envelope_json).is_ok()
        {
            input.envelope_json
        } else {
            serde_json::to_string(&input.envelope_json).unwrap_or_else(|_| "{}".to_string())
        };
        let envelope_hash = sha256_hex(&format!(
            "{}|{}|{}|{}",
            input.connection_id, input.stream_key, input.event_type, envelope_json
        ));

        let mut connection = self.lock()?;
        let tx = connection.transaction_with_behavior(TransactionBehavior::Immediate)?;
        ensure_session_row(
            &tx,
            &input.session_id,
            input.canvas_id.as_deref().unwrap_or("default"),
            now,
        )?;
        let prev_seq: i64 = tx
            .query_row(
                "SELECT persisted_through FROM agent_acp_streams
                 WHERE connection_id = ?1 AND stream_key = ?2",
                params![input.connection_id, input.stream_key],
                |row| row.get(0),
            )
            .optional()?
            .unwrap_or(0);
        let next_seq = prev_seq + 1;
        tx.execute(
            "INSERT INTO agent_acp_events (
                event_id, session_id, run_id, connection_id, stream_key, envelope_sequence,
                channel, event_type, envelope_json, envelope_hash, received_at
             ) VALUES (?1, ?2, ?3, ?4, ?5, ?6, 'session', ?7, ?8, ?9, ?10)",
            params![
                event_id,
                input.session_id,
                input.run_id,
                input.connection_id,
                input.stream_key,
                next_seq,
                input.event_type,
                envelope_json,
                envelope_hash,
                now
            ],
        )?;
        tx.execute(
            "INSERT INTO agent_acp_streams (
                connection_id, stream_key, session_id, persisted_through, updated_at
             ) VALUES (?1, ?2, ?3, ?4, ?5)
             ON CONFLICT(connection_id, stream_key) DO UPDATE SET
                persisted_through = MAX(agent_acp_streams.persisted_through, excluded.persisted_through),
                updated_at = excluded.updated_at",
            params![input.connection_id, input.stream_key, input.session_id, next_seq, now],
        )?;
        tx.commit()?;
        Ok(AgentAcpEventRecord {
            event_id,
            envelope_sequence: next_seq,
            persisted_through: next_seq,
        })
    }
}
