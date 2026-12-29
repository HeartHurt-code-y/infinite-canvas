use std::{
    fs::{self, File},
    io::{self, BufRead, BufReader, BufWriter, Read as _, Write as _},
    path::{Path, PathBuf},
    sync::Arc,
    time::Duration,
};

use serde::{Deserialize, Serialize};
use serde_json::json;
use tauri_plugin_log::log::{info, warn};
use uuid::Uuid;

use super::{GenerationLifecycleFact, GenerationLifecycleReceipt, GenerationTaskLifecycle};
use crate::backend::{
    error::{BackendError, BackendResult},
    provider::{CapturedHttpResponse, InlineAudio, submitted_remote_identity},
    storage::{TaskExecutionRecord, now_ms},
    types::{GenerationTaskStatus, SaveStatus},
};

#[derive(Deserialize, Serialize)]
struct AudioReceipt {
    mime_type: String,
    extension: String,
    byte_size: u64,
}

#[derive(Deserialize, Serialize)]
struct PendingProviderReceipt {
    task_id: String,
    sent_at: i64,
    received_at: i64,
    // Older pending receipts were all submission responses.
    #[serde(default = "submission_phase")]
    phase: String,
    response: CapturedHttpResponse,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    audio: Option<AudioReceipt>,
}

fn submission_phase() -> String {
    "submit".to_owned()
}

fn journaled_phase(phase: &str) -> bool {
    matches!(phase, "submit" | "text_generation" | "observe")
}

impl GenerationTaskLifecycle {
    /// Journal deliverable responses before waiting on SQLite. The archive and
    /// its consumers retry local writes using the original call identity.
    pub(in crate::backend) async fn record_provider_response(
        &self,
        task: &TaskExecutionRecord,
        phase: &str,
        sent_at: i64,
        response: &CapturedHttpResponse,
        audio: Option<InlineAudio>,
    ) -> BackendResult<Option<InlineAudio>> {
        let receipt = Arc::new(PendingProviderReceipt {
            task_id: task.id.clone(),
            sent_at,
            received_at: now_ms(),
            phase: phase.into(),
            response: response.clone(),
            audio: audio.as_ref().map(|audio| AudioReceipt {
                mime_type: audio.mime_type.clone(),
                extension: audio.extension.clone(),
                byte_size: audio.bytes.len() as u64,
            }),
        });
        let is_audio = audio.is_some();
        let mut staged_path = None;
        let audio = if journaled_phase(phase) {
            let path = self.receipt_path(&response.call_id, if is_audio { "audio" } else { "json" })?;
            let stage_path = path.clone();
            let stage_receipt = Arc::clone(&receipt);
            let (staged, audio) = tauri::async_runtime::spawn_blocking(move || {
                let staged = write_receipt(&stage_path, &stage_receipt, audio.as_ref());
                (staged, audio)
            })
            .await.map_err(|error| io::Error::other(error.to_string()))?;
            match staged {
                Ok(()) => staged_path = Some(path),
                Err(error) => {
                    warn!("could not stage generation receipt {}: {error}", response.call_id);
                    if is_audio {
                        return Err(receipt_error(&receipt, false, &error));
                    }
                }
            }
            audio
        } else {
            None
        };
        let remote_task_id = (phase == "submit").then(|| submitted_remote_identity(task, response)).flatten();
        let lifecycle = self.clone();
        let to_archive = Arc::clone(&receipt);
        let saved = retry_sqlite_write(move || lifecycle.archive_receipt(&to_archive, remote_task_id.clone()))
            .await.map_err(|error| receipt_error(&receipt, staged_path.is_some(), &error))?;
        // Synchronous audio has no remote URL or query endpoint. Its bytes stay
        // in the journal until the result file and its save record are durable.
        if !is_audio && let Some(path) = staged_path {
            remove_receipt(&path);
        }
        if saved.submission_identity_conflict {
            return Err(BackendError::protocol(
                "供应商回执中的任务号与本机记录冲突。请核对供应商任务，避免重复提交。",
                json!({ "ambiguousPaidSubmission": true, "callId": response.call_id, "httpStatus": response.status }),
            ));
        }
        Ok(audio)
    }

    pub(in crate::backend) async fn commit_waiting_for_database(
        &self, task_id: &str, fact: GenerationLifecycleFact,
    ) -> BackendResult<GenerationLifecycleReceipt> {
        let lifecycle = self.clone();
        let task_id = task_id.to_owned();
        retry_sqlite_write(move || lifecycle.commit(&task_id, fact.clone())).await
    }

    /// Replay only local responses. Tasks and results are recovered after this
    /// pass, using the same response and attempt that live execution received.
    pub(in crate::backend) fn replay_provider_receipts(&self) -> BackendResult<Vec<String>> {
        let entries = match fs::read_dir(&self.provider_receipts) {
            Ok(entries) => entries,
            Err(error) if error.kind() == io::ErrorKind::NotFound => return Ok(Vec::new()),
            Err(error) => return Err(error.into()),
        };
        let mut failures = Vec::new();
        for entry in entries {
            let entry = entry?;
            let path = entry.path();
            let extension = path.extension().and_then(|extension| extension.to_str());
            if !matches!(extension, Some("json" | "audio")) { continue; }
            let recovered = (|| {
                let Some((receipt, _)) = open_receipt(&path)? else { return Ok(()); };
                if !journaled_phase(&receipt.phase)
                    || path.file_stem().and_then(|name| name.to_str()) != Some(receipt.response.call_id.as_str())
                    || (extension == Some("audio")) != receipt.audio.is_some()
                    || (receipt.audio.is_some() && receipt.phase != "submit")
                {
                    return Err(BackendError::Conflict("pending receipt does not match its provider call".into()));
                }
                let task = self.storage.get_task_execution(&receipt.task_id)?;
                let remote_task_id = (receipt.phase == "submit")
                    .then(|| submitted_remote_identity(&task, &receipt.response)).flatten();
                let saved = self.archive_receipt(&receipt, remote_task_id)?;
                if receipt.audio.is_none() || task.status == GenerationTaskStatus::Cancelled
                    || self.storage.get_result(&task.id, 1).is_ok_and(|result| result.save_status == SaveStatus::Succeeded)
                {
                    remove_receipt(&path);
                }
                if saved.submission_identity_conflict {
                    return Err(BackendError::Conflict("archived receipt has a conflicting remote task identity".into()));
                }
                info!("[generation] 已恢复本地回执: taskId={}, callId={}, phase={}", receipt.task_id, receipt.response.call_id, receipt.phase);
                Ok(())
            })();
            if let Err(error) = recovered {
                if error.is_sqlite_busy() { return Err(error); }
                failures.push(format!("{}: {error}", entry.file_name().to_string_lossy()));
            }
        }
        Ok(failures)
    }

    pub(in crate::backend) fn audio_receipt_metadata(
        &self, task_id: &str, call_id: &str,
    ) -> BackendResult<Option<(String, u64)>> {
        Ok(self.open_audio_receipt(task_id, call_id)?.map(|(audio, _)| (audio.mime_type, audio.byte_size)))
    }

    pub(in crate::backend) fn load_audio_receipt(&self, task_id: &str, call_id: &str) -> BackendResult<InlineAudio> {
        let (audio, mut reader) = self.open_audio_receipt(task_id, call_id)?
            .ok_or_else(|| BackendError::NotFound(format!("local audio response for provider call {call_id}")))?;
        let mut bytes = Vec::new();
        reader.read_to_end(&mut bytes)?;
        if bytes.len() as u64 != audio.byte_size {
            return Err(BackendError::Conflict(format!("local audio receipt {call_id} is incomplete")));
        }
        Ok(InlineAudio { bytes, mime_type: audio.mime_type, extension: audio.extension })
    }

    pub(in crate::backend) fn discard_audio_receipt(&self, call_id: &str) {
        if let Ok(path) = self.receipt_path(call_id, "audio") {
            remove_receipt(&path);
        }
    }

    fn open_audio_receipt(&self, task_id: &str, call_id: &str) -> BackendResult<Option<(AudioReceipt, BufReader<File>)>> {
        let path = self.receipt_path(call_id, "audio")?;
        let Some((receipt, reader)) = open_receipt(&path)? else { return Ok(None); };
        if receipt.task_id != task_id || receipt.response.call_id != call_id || receipt.phase != "submit" {
            return Err(BackendError::Conflict(format!("local audio receipt {call_id} belongs to another call")));
        }
        let audio = receipt.audio.ok_or_else(|| BackendError::Conflict(format!("local audio receipt {call_id} has no payload")))?;
        Ok(Some((audio, reader)))
    }

    fn receipt_path(&self, call_id: &str, extension: &str) -> BackendResult<PathBuf> {
        let call_id = Uuid::parse_str(call_id)
            .map_err(|_| BackendError::Conflict("invalid generation receipt call identity".into()))?;
        Ok(self.provider_receipts.join(format!("{call_id}.{extension}")))
    }

    fn archive_receipt(
        &self, receipt: &PendingProviderReceipt, remote_task_id: Option<String>,
    ) -> BackendResult<GenerationLifecycleReceipt> {
        let response = &receipt.response;
        self.commit(&receipt.task_id, GenerationLifecycleFact::ProviderCallResponded {
            call_id: response.call_id.clone(),
            sent_at: receipt.sent_at,
            received_at: receipt.received_at,
            receipt_phase: journaled_phase(&receipt.phase).then(|| receipt.phase.clone()),
            status: response.status,
            headers: response.headers.clone(),
            raw_response: response.body.clone(),
            submission_remote_task_id: remote_task_id,
        })
    }
}

fn receipt_error(receipt: &PendingProviderReceipt, staged: bool, error: &BackendError) -> BackendError {
    if !journaled_phase(&receipt.phase) {
        return BackendError::protocol("供应商响应写入本地任务历史失败。", error.runtime_record());
    }
    BackendError::protocol(
        if staged {
            "供应商回执已保存在本机。写入任务历史失败，应用可在下次启动时恢复这次请求。"
        } else {
            "已收到供应商回执，但本机无法保存。请先核对远端任务，避免重复提交。"
        },
        json!({ "ambiguousPaidSubmission": receipt.phase != "observe", "responseReceiptSaved": staged,
            "submissionReceiptSaved": staged && receipt.phase == "submit", "callId": receipt.response.call_id,
            "httpStatus": receipt.response.status, "source": error.runtime_record() }),
    )
}

fn write_receipt(path: &Path, receipt: &PendingProviderReceipt, audio: Option<&InlineAudio>) -> BackendResult<()> {
    let directory = path.parent().expect("receipt has a parent directory");
    fs::create_dir_all(directory)?;
    let mut file = tempfile::NamedTempFile::new_in(directory)?;
    {
        let mut writer = BufWriter::new(file.as_file_mut());
        serde_json::to_writer(&mut writer, receipt)?;
        // Audio uses one atomic file for the metadata and the raw bytes. JSON
        // responses keep the legacy file format for startup replay.
        if let Some(audio) = audio {
            writer.write_all(b"\n")?;
            writer.write_all(&audio.bytes)?;
        }
        writer.flush()?;
    }
    file.as_file().sync_all()?;
    file.persist(path).map_err(|error| error.error)?;
    #[cfg(unix)]
    File::open(directory)?.sync_all()?;
    Ok(())
}

fn open_receipt(path: &Path) -> BackendResult<Option<(PendingProviderReceipt, BufReader<File>)>> {
    let file = match File::open(path) {
        Ok(file) => file,
        Err(error) if error.kind() == io::ErrorKind::NotFound => return Ok(None),
        Err(error) => return Err(error.into()),
    };
    let mut reader = BufReader::new(file);
    let receipt = if path.extension().and_then(|extension| extension.to_str()) == Some("audio") {
        let mut metadata = Vec::new();
        reader.read_until(b'\n', &mut metadata)?;
        serde_json::from_slice(&metadata)?
    } else {
        serde_json::from_reader(&mut reader)?
    };
    Ok(Some((receipt, reader)))
}

fn remove_receipt(path: &Path) {
    if let Err(error) = fs::remove_file(path) && error.kind() != io::ErrorKind::NotFound {
        warn!("could not remove archived receipt {}: {error}", path.display());
    }
}

async fn retry_sqlite_write<T, F>(mut write: F) -> BackendResult<T>
where
    T: Send + 'static,
    F: FnMut() -> BackendResult<T> + Send + 'static,
{
    loop {
        let (returned, result) = tauri::async_runtime::spawn_blocking(move || {
            let result = write();
            (write, result)
        }).await.map_err(|error| io::Error::other(error.to_string()))?;
        if !result.as_ref().is_err_and(|error| error.is_sqlite_busy()) {
            return result;
        }
        write = returned;
        tokio::time::sleep(Duration::from_millis(500)).await;
    }
}
