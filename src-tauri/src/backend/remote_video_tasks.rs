use std::collections::HashMap;

use reqwest::Method;
use serde::Deserialize;
use serde_json::{Value, json};
use url::Url;
use uuid::Uuid;

use super::{
    BackendState,
    error::{BackendError, BackendResult},
    provider::{ProviderRuntime, ResolvedProviderContext, endpoint, extract_video_url, valid_sp25_task_id},
    provider_adapter::MOYU_ADAPTER_ID,
    storage::{NewTask, Storage, TaskExecutionRecord, now_ms},
    types::{
        GenerationOperation, GenerationResultRecord, GenerationTaskStatus, RawProviderResponse,
        RemoteVideoTask, RemoteVideoTaskPage, RemoteVideoTaskStatus, SaveStatus, VideoTaskListCommand,
    },
};

pub(super) const LIST_PATH: &str = "/v1/video/tasks";

pub async fn list(
    providers: &ProviderRuntime,
    storage: &Storage,
    command: &VideoTaskListCommand,
) -> BackendResult<RemoteVideoTaskPage> {
    // Resolve once: the request and local matching must use the same provider
    // and group credential even if settings change while HTTP is in flight.
    let context = providers.resolve_token_group(
        &command.provider_connection_id,
        command.token_group.as_deref(),
    )?;
    let mut page = list_upstream(providers, &context, command).await?;
    let ids = page
        .items
        .iter()
        .filter(|item| !item.task_id.is_empty())
        .map(|item| item.task_id.clone())
        .collect::<Vec<_>>();
    let candidates = storage.find_remote_video_tasks(&context.provider_connection_id, &ids)?;
    associate_local_tasks(&mut page, &QueryScope::from(&context), &candidates)?;
    Ok(page)
}

async fn list_upstream(
    providers: &ProviderRuntime,
    context: &ResolvedProviderContext,
    command: &VideoTaskListCommand,
) -> BackendResult<RemoteVideoTaskPage> {
    let query = build_query(command)?;
    let response = providers.send_raw_json_request(context, Method::GET, LIST_PATH, &query, None, &[]).await?;
    parse_response(&response)
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct RestoreRemoteVideoCommand {
    pub provider_connection_id: String,
    pub token_group: Option<String>,
    pub remote_task_id: String,
    pub submit_time: i64,
}

pub async fn restore(
    state: &BackendState,
    command: RestoreRemoteVideoCommand,
) -> BackendResult<GenerationResultRecord> {
    let remote_id = command.remote_task_id.trim();
    if !valid_sp25_task_id(remote_id) || command.submit_time <= 0 {
        return Err(BackendError::validation("请指定要恢复的远程视频任务", Value::Null));
    }
    let context = state.providers.resolve_token_group(&command.provider_connection_id, command.token_group.as_deref())?;
    if context.adapter_id != MOYU_ADAPTER_ID {
        return Err(BackendError::validation("此供应商暂不支持导入远程视频任务", Value::Null));
    }
    let query = VideoTaskListCommand {
        provider_connection_id: command.provider_connection_id,
        token_group: command.token_group,
        start_timestamp: Some(command.submit_time.saturating_sub(1)),
        end_timestamp: Some(command.submit_time.saturating_add(1)),
        status: Some("SUCCESS".to_owned()),
        page: 1,
        page_size: 100,
    };
    let remote = list_upstream(&state.providers, &context, &query).await?.items.into_iter().find(|item| {
        item.task_id == remote_id && item.submit_time == command.submit_time
            && item.status == RemoteVideoTaskStatus::Success
    }).ok_or_else(|| BackendError::Conflict("当前连接和令牌下找不到这条成功的远程视频任务".into()))?;
    let provider = state.storage.get_provider_connection(&context.provider_connection_id)?;
    if provider.base_url != context.base_url || provider.adapter_id != context.adapter_id {
        return Err(BackendError::Conflict("供应商连接已变化，请重新查询远程历史".into()));
    }

    // The authenticated list proves the receipt. If the list carries no download link,
    // a matching successful detail is also required before using the content endpoint.
    let detail = match state.providers.completed_gateway_video(
        &context, remote_id, &format!("/v1/video/generations/{remote_id}"),
    ).await {
        Ok(payload) => Some(payload),
        Err(_) if remote.video_url.is_some() => None,
        Err(error) => return Err(error),
    };
    let video_url = remote.video_url.or_else(|| {
        let payload = detail.as_ref()?;
        extract_video_url(payload).as_deref().and_then(safe_video_url)
            .or_else(|| payload.pointer("/data/oss_url").and_then(Value::as_str).and_then(safe_video_url))
    });
    let model = detail.as_ref().and_then(|payload| ["/data/data/data/data/model", "/data/data/data/model",
        "/data/data/model", "/data/model", "/model"].into_iter()
        .find_map(|path| payload.pointer(path).and_then(Value::as_str).filter(|value| !value.is_empty())));
    let prompt = detail.as_ref().and_then(|payload| ["/data/prompt", "/data/data/data/prompt",
        "/data/data/data/data/prompt", "/prompt"].into_iter()
        .find_map(|path| payload.pointer(path).and_then(Value::as_str).filter(|value| !value.is_empty())));
    let id = Uuid::new_v4().to_string();
    let output_name = format!("{} · {}", provider.display_name, &remote_id[..remote_id.len().min(16)]);
    let logical = json!({
        "importedRemoteVideo": true,
        "outputName": output_name,
        "prompt": prompt.map(|text| vec![json!({ "kind": "text", "text": text })]).unwrap_or_default(),
    });
    let mut pending = match video_url {
        Some(url) => state.local_results.pending_video_result(&id, remote_id, &url),
        None => state.local_results.pending_video_content_result(&id, remote_id),
    };
    pending.save_status = SaveStatus::Interrupted;
    let submitted_at = remote.submit_time.saturating_mul(1_000);
    let completed_at = if remote.finish_time >= remote.submit_time { remote.finish_time.saturating_mul(1_000) }
        else { now_ms().max(submitted_at) };
    let id = state.storage.import_completed_video(NewTask {
        id: &id,
        canvas_id: "remote-video-history",
        source_node_id: "remote-video-history",
        operation: GenerationOperation::VideoGeneration,
        provider: &provider,
        api_key_ref: &context.api_key_ref,
        model_definition_id: "远程视频",
        remote_model_id: model,
        logical_request: &logical,
    }, remote_id, submitted_at, completed_at, &pending)?;
    let result = state.local_results.verify_local_result(&id, 1).await?;
    match result.save_status {
        SaveStatus::Succeeded => Ok(result),
        SaveStatus::Pending | SaveStatus::Writing => Err(BackendError::Conflict("原视频正在保存，请稍后查看".into())),
        _ => state.local_results.resume_interrupted_result(result, |_| {}).await,
    }
}

pub(super) fn build_query(
    command: &VideoTaskListCommand,
) -> BackendResult<Vec<(&'static str, String)>> {
    if command.start_timestamp.is_some_and(|value| value < 0)
        || command.end_timestamp.is_some_and(|value| value < 0)
        || matches!((command.start_timestamp, command.end_timestamp), (Some(start), Some(end)) if start > end)
    {
        return Err(BackendError::validation(
            "查询时间必须是有效的 Unix 秒时间戳，结束时间不能早于开始时间",
            json!({ "startTimestamp": command.start_timestamp, "endTimestamp": command.end_timestamp }),
        ));
    }
    if command.page == 0 || !(1..=100).contains(&command.page_size) {
        return Err(BackendError::validation(
            "页码必须从 1 开始，每页条数必须在 1 到 100 之间",
            json!({ "page": command.page, "pageSize": command.page_size }),
        ));
    }
    let mut query = vec![
        ("p", command.page.to_string()),
        ("page_size", command.page_size.to_string()),
    ];
    if let Some(value) = command.start_timestamp {
        query.push(("start_timestamp", value.to_string()));
    }
    if let Some(value) = command.end_timestamp {
        query.push(("end_timestamp", value.to_string()));
    }
    if let Some(status) = command
        .status
        .as_deref()
        .map(str::trim)
        .filter(|value| !value.is_empty())
    {
        if !matches!(
            status,
            "NOT_START"
                | "SUBMITTED"
                | "QUEUED"
                | "IN_PROGRESS"
                | "SUCCESS"
                | "FAILURE"
                | "UNKNOWN"
        ) {
            return Err(BackendError::validation(
                "远程视频任务状态筛选值无效",
                json!({ "status": status }),
            ));
        }
        query.push(("status", status.to_string()));
    }
    // Omitting both dates intentionally preserves the API's server-local-day
    // default. A missing bound is never replaced with the other bound or now.
    Ok(query)
}

#[derive(Deserialize)]
struct ApiPage {
    page: u32,
    page_size: u32,
    total: u64,
    items: Vec<ApiTask>,
}

#[derive(Deserialize)]
struct ApiTask {
    task_id: String,
    submit_time: i64,
    start_time: i64,
    finish_time: i64,
    status: RemoteVideoTaskStatus,
    progress: String,
    fail_reason: String,
    prompt_tokens: u64,
    completion_tokens: u64,
}

pub(super) fn parse_response(response: &RawProviderResponse) -> BackendResult<RemoteVideoTaskPage> {
    let value: Value = serde_json::from_str(&response.body).map_err(|error| {
        BackendError::protocol(
            format!(
                "远程视频任务查询返回了无效 JSON（HTTP {}）",
                response.status
            ),
            json!({ "httpStatus": response.status, "source": error.to_string() }),
        )
    })?;
    if !(200..300).contains(&response.status) || value.get("success") == Some(&Value::Bool(false)) {
        let message = value
            .get("message")
            .and_then(Value::as_str)
            .map(str::trim)
            .filter(|value| !value.is_empty())
            .unwrap_or("接口未返回错误说明");
        return Err(BackendError::protocol(
            format!(
                "远程视频任务查询失败（HTTP {}）：{}",
                response.status, message
            ),
            json!({ "httpStatus": response.status, "message": message }),
        ));
    }
    if value.get("success") != Some(&Value::Bool(true)) {
        return Err(BackendError::protocol(
            "远程视频任务响应缺少有效的 success 标记",
            json!({ "httpStatus": response.status }),
        ));
    }
    let page: ApiPage = serde_json::from_value(value.get("data").cloned().unwrap_or(Value::Null))
        .map_err(|error| {
        BackendError::protocol(
            "远程视频任务列表结构无效",
            json!({ "httpStatus": response.status, "source": error.to_string() }),
        )
    })?;
    if page.page == 0
        || !(1..=100).contains(&page.page_size)
        || page.items.len() > page.page_size as usize
        || page.total < page.items.len() as u64
        || page
            .items
            .iter()
            .any(|item| item.submit_time < 0 || item.start_time < 0 || item.finish_time < 0)
    {
        return Err(BackendError::protocol(
            "远程视频任务列表包含无效的分页或时间字段",
            json!({ "httpStatus": response.status, "page": page.page, "pageSize": page.page_size, "total": page.total }),
        ));
    }
    Ok(RemoteVideoTaskPage {
        page: page.page,
        page_size: page.page_size,
        total: page.total,
        items: page
            .items
            .into_iter()
            .map(|item| {
                let video_url = (item.status == RemoteVideoTaskStatus::Success)
                    .then(|| safe_video_url(&item.fail_reason))
                    .flatten();
                let failure_reason = (item.status == RemoteVideoTaskStatus::Failure
                    && !item.fail_reason.trim().is_empty())
                .then(|| item.fail_reason.trim().to_string());
                RemoteVideoTask {
                    task_id: item.task_id,
                    submit_time: item.submit_time,
                    start_time: item.start_time,
                    finish_time: item.finish_time,
                    status: item.status,
                    progress: item.progress,
                    video_url,
                    failure_reason,
                    prompt_tokens: item.prompt_tokens,
                    completion_tokens: item.completion_tokens,
                    local_task_id: None,
                    local_task_status: None,
                    can_resume_polling: false,
                }
            })
            .collect(),
    })
}

fn safe_video_url(value: &str) -> Option<String> {
    let value = value.trim();
    let url = Url::parse(value).ok()?;
    (matches!(url.scheme(), "https" | "http")
        && url.host_str().is_some()
        && url.username().is_empty()
        && url.password().is_none())
    .then(|| value.to_string())
}

struct QueryScope<'a> {
    provider_connection_id: &'a str,
    adapter_id: &'a str,
    base_url: &'a str,
    api_key_ref: &'a str,
}

impl<'a> From<&'a ResolvedProviderContext> for QueryScope<'a> {
    fn from(context: &'a ResolvedProviderContext) -> Self {
        Self {
            provider_connection_id: &context.provider_connection_id,
            adapter_id: &context.adapter_id,
            base_url: &context.base_url,
            api_key_ref: &context.api_key_ref,
        }
    }
}

fn associate_local_tasks(
    page: &mut RemoteVideoTaskPage,
    context: &QueryScope<'_>,
    candidates: &[TaskExecutionRecord],
) -> BackendResult<()> {
    let current_endpoint = endpoint(context.base_url, LIST_PATH)?;
    let mut matches: HashMap<&str, Option<&TaskExecutionRecord>> = HashMap::new();
    for task in candidates {
        let Some(remote_id) = task.remote_task_id.as_deref().filter(|id| !id.is_empty()) else {
            continue;
        };
        if task.operation != GenerationOperation::VideoGeneration
            || task.provider_connection_id != context.provider_connection_id
            || task.adapter_id_snapshot != context.adapter_id
            || task.api_key_ref_snapshot != context.api_key_ref
            || endpoint(&task.base_url_snapshot, LIST_PATH).ok().as_ref() != Some(&current_endpoint)
        {
            continue;
        }
        matches
            .entry(remote_id)
            .and_modify(|entry| *entry = None)
            .or_insert(Some(task));
    }
    for item in &mut page.items {
        if let Some(Some(task)) = matches.get(item.task_id.as_str()) {
            item.local_task_id = Some(task.id.clone());
            item.local_task_status = Some(task.status);
            item.can_resume_polling = matches!(
                task.status,
                GenerationTaskStatus::Queued | GenerationTaskStatus::Running
            );
        }
    }
    Ok(())
}
