use serde_json::{Value, json};
use std::{collections::BTreeMap, path::Path};
use tauri::{AppHandle, Emitter as _, Manager as _, State};
use tauri_plugin_log::log::{debug, error, info, warn};

use super::{
    BackendState,
    brand_design::{
        self, BrandDesignExportResult, BrandDesignImage, ExportBrandDesignBundleCommand,
        ReadBrandDesignImageCommand,
    },
    brand_models::{
        ArchiveBrandModelCommand, BrandModelProfile, BrandModelVersion, BrandModelVersionCommand,
        SaveBrandModelVersionCommand,
    },
    cover_images::{
        self, NormalizeCoverImageCommand, NormalizedCoverImage, ResumeCoverImageResultCommand,
    },
    downloader::{VideoCookieBrowser, VideoDownloadJobRecord, VideoDownloaderEngineStatus},
    error::{BackendError, BackendResult, CommandResult, IntoCommandResult as _},
    frame_extractor::VideoFrameExtractionJobRecord,
    mac_delta_update::{self, MacDeltaUpdateStatus},
    material_transfer,
    model_schema::{
        GATEWAY_TTS_REQUEST_PROFILE, RequestDialect, operations_from_schema,
        provider_scoped_model_definition_id,
        schema_for_enabled_operations, validate_schema_for_operations,
    },
    prompt_optimize::{OptimizeVideoPromptCommand, OptimizedPromptResult},
    provider_adapter::ProviderAdapterKind,
    resource_update::{self, RuntimeResourceUpdateStatus},
    speech::{
        self, ComposeDubbedVideoCommand, DubbedVideo, GetSpeechRequestStatusCommand,
        ListSpeechVoicesCommand, SpeechRequestStatus, SpeechVoice, SynthesizeSpeechCommand,
        SynthesizedSpeech,
    },
    storage::now_ms,
    types::{
        AssetGroupRecord, AssetImportOutputRecord, AssetKindCountCommand, AssetListCommand,
        AssetStatusObservation, CanvasDocumentRecord, CanvasDocumentSummary, CloudAssetKindTotals,
        CloudAssetRecord, ConnectivityTestResult, CreateAssetGroupCommand,
        CreateLocalBase64AssetGroupCommand, CreateRealPersonAuthLinkCommand, CredentialStatus,
        DeleteAssetCommand, DeleteAssetGroupCommand, DeleteLocalBase64AssetCommand,
        DeleteLocalBase64AssetGroupCommand, DeleteProviderTokenGroupCommand,
        DeleteRealPersonAssetCommand, DeleteRealPersonGroupCommand, GenerationModelCatalogEntry,
        GenerationOperation, GenerationResultRecord, GenerationTaskDetail, GenerationTaskListQuery,
        GenerationTaskPage, GenerationTaskProgress, ImportLocalBase64AssetCommand,
        ImportedAssetSource, ListAssetGroupsCommand, LocalAssetListQuery, LocalAssetPage,
        LocalBase64AssetGroupRecord, LocalBase64AssetPage, LocalBase64AssetRecord, MediaType,
        ModelDefinition, MoveLocalBase64AssetsCommand, ObserveAssetStatusCommand,
        ProviderConnection, ProviderModelBinding, ProviderTokenGroup,
        RealPersonAuthLink, RealPersonGroup, RealPersonProviderCommand, RecoveryReport,
        RefreshAssetCoverCommand, RefreshAssetMediaCommand, RefreshLocalAssetMediaCommand,
        RefreshStagingObjectCommand, RemoteModelOption, RemoteVideoTaskPage, RenameAssetCommand,
        SaveCanvasDocumentCommand, SaveExistingAssetCommand, SetProviderModelEnabledCommand,
        SaveExistingAssetResult, SaveStatus, SetCredentialCommand, StagingJobRecord, StagingStatus,
        StartGenerationCommand, StartStagingCommand, StartVideoDownloadCommand,
        StartVideoFrameExtractionCommand, TosBucketPullSummary, TosStagingConfig,
        UpdateAssetGroupCommand, UpsertProviderConnectionCommand, UpsertProviderTokenGroupCommand,
        VideoTaskListCommand, WorkspaceUiPrefs,
    },
    video_clip::StartVideoClipCommand,
    video_preparation::{
        StartVideoPreparationCommand, VideoPreparationJobRecord, VideoPreparationProbe,
    },
};

#[tauri::command]
pub async fn prepare_macos_delta_update(app: AppHandle, version: String) -> Result<bool, String> {
    mac_delta_update::prepare(&app, &version).await
}

#[tauri::command]
pub fn get_macos_delta_update_status() -> MacDeltaUpdateStatus {
    mac_delta_update::status()
}

#[tauri::command]
pub async fn install_prepared_macos_delta_update(
    app: AppHandle,
    version: String,
) -> Result<(), String> {
    mac_delta_update::install(&app, &version).await
}

#[tauri::command]
pub async fn normalize_cover_image(
    state: State<'_, BackendState>,
    command: NormalizeCoverImageCommand,
) -> CommandResult<NormalizedCoverImage> {
    state.cover_images.normalize(command).await.command()
}

#[tauri::command]
pub async fn read_brand_design_image(
    command: ReadBrandDesignImageCommand,
) -> CommandResult<BrandDesignImage> {
    tokio::task::spawn_blocking(move || brand_design::read_image(command))
        .await
        .map_err(|error| BackendError::Conflict(format!("设计图片读取失败：{error}")))
        .and_then(|result| result)
        .command()
}

#[tauri::command]
pub async fn export_brand_design_bundle(
    command: ExportBrandDesignBundleCommand,
) -> CommandResult<BrandDesignExportResult> {
    tokio::task::spawn_blocking(move || brand_design::export_bundle(command))
        .await
        .map_err(|error| BackendError::Conflict(format!("品牌设计交付失败：{error}")))
        .and_then(|result| result)
        .command()
}

#[tauri::command]
pub async fn list_brand_models(
    state: State<'_, BackendState>,
) -> CommandResult<Vec<BrandModelProfile>> {
    let library = state.brand_models.clone();
    tokio::task::spawn_blocking(move || library.list())
        .await
        .map_err(|_| BackendError::Conflict("模特库读取失败，请重试打开".into()))
        .and_then(|result| result)
        .command()
}

#[tauri::command]
pub async fn save_brand_model_version(
    state: State<'_, BackendState>,
    command: SaveBrandModelVersionCommand,
) -> CommandResult<BrandModelProfile> {
    let library = state.brand_models.clone();
    tokio::task::spawn_blocking(move || library.save(command))
        .await
        .map_err(|_| BackendError::Conflict("模特版本保存失败，请重试保存".into()))
        .and_then(|result| result)
        .command()
}

#[tauri::command]
pub async fn approve_brand_model_version(
    state: State<'_, BackendState>,
    command: BrandModelVersionCommand,
) -> CommandResult<BrandModelProfile> {
    let library = state.brand_models.clone();
    tokio::task::spawn_blocking(move || library.approve(command))
        .await
        .map_err(|_| BackendError::Conflict("模特身份批准失败，请刷新后重试".into()))
        .and_then(|result| result)
        .command()
}

#[tauri::command]
pub async fn validate_brand_model_version(
    state: State<'_, BackendState>,
    command: BrandModelVersionCommand,
) -> CommandResult<BrandModelVersion> {
    let library = state.brand_models.clone();
    tokio::task::spawn_blocking(move || library.validate(command))
        .await
        .map_err(|_| BackendError::Conflict("模特身份检查失败，请刷新后重试".into()))
        .and_then(|result| result)
        .command()
}

#[tauri::command]
pub async fn archive_brand_model(
    state: State<'_, BackendState>,
    command: ArchiveBrandModelCommand,
) -> CommandResult<BrandModelProfile> {
    let library = state.brand_models.clone();
    tokio::task::spawn_blocking(move || library.archive(command))
        .await
        .map_err(|_| BackendError::Conflict("模特归档状态保存失败，请重试".into()))
        .and_then(|result| result)
        .command()
}

#[tauri::command]
pub async fn resume_cover_image_result(
    state: State<'_, BackendState>,
    command: ResumeCoverImageResultCommand,
) -> CommandResult<GenerationResultRecord> {
    cover_images::resume_cover_image_result(&state.storage, &state.local_results, command)
        .await
        .command()
}

#[derive(Debug, Clone, serde::Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ResumeGenerationResultCommand {
    pub task_id: String,
    pub result_index: u32,
}

/// 手动触发恢复单个生成结果的本地保存（图片/视频均可）。
///
/// 仅对 save_status 为 failed / interrupted / local_missing / conflict 的结果生效；
/// 成功或进行中的结果拒绝恢复。内部复用 `LocalResultService::resume_interrupted_result`，
/// 走与应用启动自动恢复相同的下载 + 校验 + 落盘流程（含指数退避重试）。
/// 成功后 emit `generation:result-saved` 事件，前端结果卡片自动刷新。
#[tauri::command]
pub async fn resume_generation_result(
    app: AppHandle,
    state: State<'_, BackendState>,
    command: ResumeGenerationResultCommand,
) -> CommandResult<GenerationResultRecord> {
    if command.task_id.trim().is_empty() || command.result_index == 0 {
        return Err(BackendError::validation(
            "请指定需要恢复保存的生成结果",
            Value::Null,
        ))
        .command();
    }
    let result = match state
        .storage
        .get_result(&command.task_id, command.result_index)
    {
        Ok(result) => result,
        Err(error) => return Err(error).command(),
    };
    if !matches!(
        result.save_status,
        SaveStatus::Failed
            | SaveStatus::Interrupted
            | SaveStatus::LocalMissing
            | SaveStatus::Conflict
    ) {
        return Err(BackendError::validation(
            "该结果保存状态无需恢复（仅 failed/interrupted/local_missing/conflict 可手动恢复）",
            json!({
                "taskId": command.task_id,
                "resultIndex": command.result_index,
                "saveStatus": result.save_status.as_str(),
            }),
        ))
        .command();
    }
    info!(
        "[command] 手动触发恢复生成结果保存: taskId={}, resultIndex={}, mediaType={}, 当前saveStatus={}",
        command.task_id,
        command.result_index,
        result.media_type.as_str(),
        result.save_status.as_str()
    );
    let app_for_progress = app.clone();
    let progress_task_id = command.task_id.clone();
    let progress_result_index = command.result_index;
    match state
        .local_results
        .resume_interrupted_result(result, move |progress| {
            let _ = app_for_progress.emit(
                "generation:result-save-progress",
                json!({
                    "taskId": progress_task_id,
                    "resultIndex": progress_result_index,
                    "received": progress.received as f64,
                    "total": progress.total.map(|value| value as f64),
                    "bytesPerSec": if progress.bytes_per_sec.is_finite() {
                        progress.bytes_per_sec
                    } else {
                        0.0
                    },
                }),
            );
        })
        .await
    {
        Ok(saved) => {
            let _ = app.emit(
                "generation:result-saved",
                json!({
                    "taskId": command.task_id,
                    "resultIndex": command.result_index,
                    "result": saved,
                }),
            );
            Ok(saved).command()
        }
        Err(error) => Err(error).command(),
    }
}

#[tauri::command]
pub fn upsert_provider_connection(
    state: State<'_, BackendState>,
    command: UpsertProviderConnectionCommand,
) -> CommandResult<ProviderConnection> {
    validate_provider_command(&command).command()?;
    state.storage.upsert_provider_connection(&command).command()
}

#[tauri::command]
pub fn list_provider_connections(
    state: State<'_, BackendState>,
) -> CommandResult<Vec<ProviderConnection>> {
    state.storage.list_provider_connections().command()
}

#[tauri::command]
pub fn set_generation_paused(
    app: AppHandle,
    state: State<'_, BackendState>,
    provider_connection_id: String,
    model_definition_id: Option<String>,
    paused: bool,
) -> CommandResult<()> {
    state.storage.set_generation_paused(
        &provider_connection_id,
        model_definition_id.as_deref(),
        paused,
    ).command()?;
    let _ = app.emit("provider-catalog:changed", provider_connection_id);
    Ok(())
}

fn save_generation_key(
    state: &BackendState,
    provider_id: &str,
    token_group: Option<&str>,
    credential_ref: &str,
    secret: &str,
) -> BackendResult<bool> {
    let previous = match state.credentials.get(credential_ref) {
        Ok(value) => Some(value),
        Err(BackendError::NotFound(_)) => None,
        Err(error) => return Err(error),
    };
    if previous.as_deref() == Some(secret) {
        return Ok(false);
    }

    let mut key_written = false;
    let result = state.storage.pause_models_for_key_change(provider_id, token_group, || {
        state.credentials.set(credential_ref, secret)?;
        key_written = true;
        Ok(())
    });
    // SQLite and the credential store commit separately. Restore the old key
    // if the database commit failed after the credential write.
    if result.is_err() && key_written {
        match previous {
            Some(value) => state.credentials.set(credential_ref, &value)?,
            None => state.credentials.delete(credential_ref)?,
        }
    }
    result.map(|()| true)
}

#[tauri::command]
pub fn set_credential(
    app: AppHandle,
    state: State<'_, BackendState>,
    command: SetCredentialCommand,
) -> CommandResult<CredentialStatus> {
    if let Some(provider_id) =
        super::provider::provider_connection_id_from_api_key_ref(&command.credential_ref)
    {
        super::provider::preserve_asset_library_token_when_replacing_provider_key(
            &state.credentials, &command.credential_ref, &command.secret,
        ).command()?;
        if save_generation_key(&state, provider_id, None, &command.credential_ref, &command.secret).command()? {
            let _ = app.emit("provider-catalog:changed", provider_id);
        }
    } else {
        state.credentials.set(&command.credential_ref, &command.secret).command()?;
        if let Some(provider_id) = command.credential_ref.strip_prefix("asset-library-token:") {
            let _ = app.emit("provider-catalog:changed", provider_id);
        }
    }
    state.credentials.status(&command.credential_ref).command()
}

#[tauri::command]
pub fn delete_credential(
    state: State<'_, BackendState>,
    credential_ref: String,
) -> CommandResult<()> {
    state.credentials.delete(&credential_ref).command()
}

#[tauri::command]
pub fn get_credential_status(
    state: State<'_, BackendState>,
    credential_ref: String,
) -> CommandResult<CredentialStatus> {
    state.credentials.status(&credential_ref).command()
}

/// 按引用名回读已保存的凭据明文。用于设置界面在重新打开时把已保存的密钥
/// 以明文回填到输入框（用户明确要求凭据「持久化一直显露」）。
///
/// 仅在本机凭据库内读取；这不是任何对外网络请求，读取失败（如不存在）由调用方
/// 降级为「留空沿用」语义。
#[tauri::command]
pub fn get_credential(
    state: State<'_, BackendState>,
    credential_ref: String,
) -> CommandResult<String> {
    state.credentials.get(&credential_ref).command()
}

/// 创作台模型目录：一次 IPC 拿齐「供应商 + 模型 + 参数能力表」。
///
/// 数据全部来自本地已配置项（供应商连接 / 模型定义 / 模型绑定），不触网；
/// 前端据此渲染模型下拉与参数面板，不再自己按模型名推断能力。
#[tauri::command]
pub fn list_generation_models(
    state: State<'_, BackendState>,
) -> CommandResult<Vec<GenerationModelCatalogEntry>> {
    build_generation_model_catalog(&state).command()
}

pub(crate) fn build_generation_model_catalog(
    state: &State<'_, BackendState>,
) -> BackendResult<Vec<GenerationModelCatalogEntry>> {
    let providers = state.storage.list_provider_connections()?;
    let definitions = state.storage.list_model_definitions()?;
    let bindings = state.storage.list_bindings(None)?;
    // 按 id 建索引：绑定数 × 供应商数线性查找会在模型多时退化成 O(n²)，
    // 而创作台每次进入都要拉一次目录，这里用 HashMap 把它压回 O(n)。
    let providers: std::collections::HashMap<&str, &ProviderConnection> = providers
        .iter()
        .filter(|provider| provider.enabled)
        .map(|provider| (provider.id.as_str(), provider))
        .collect();
    let definitions: std::collections::HashMap<&str, &ModelDefinition> = definitions
        .iter()
        .map(|definition| (definition.id.as_str(), definition))
        .collect();
    let mut entries = Vec::with_capacity(bindings.len());
    for binding in bindings {
        if !binding.enabled {
            continue;
        }
        let Some(provider) = providers.get(binding.provider_connection_id.as_str()) else {
            continue;
        };
        let Some(definition) = definitions.get(binding.model_definition_id.as_str()) else {
            continue;
        };
        let remote_model_id = binding
            .remote_model_id
            .clone()
            .or_else(|| definition.remote_model_id.clone())
            .unwrap_or_else(|| binding.model_definition_id.clone());
        if remote_model_id == super::model_schema::ATLASCLOUD_REGION_EDIT_BINDING {
            continue;
        }
        let operations = binding.enabled_operations.iter().copied().filter(|operation|
            super::canvas_model_capabilities::operation_restriction(&provider.adapter_id, &remote_model_id, *operation).is_none()
        ).collect::<Vec<_>>();
        if operations.is_empty() {
            continue;
        }
        let mut operation_schema = definition.operations.clone();
        if operations.contains(&GenerationOperation::VideoGeneration)
            && super::model_schema::is_seedance_25_video_model(&remote_model_id)
        {
            super::model_schema::apply_request_dialect(
                &mut operation_schema,
                &remote_model_id,
                RequestDialect::for_adapter(&provider.adapter_id),
            );
        }
        entries.push(GenerationModelCatalogEntry {
            provider_connection_id: binding.provider_connection_id.clone(),
            provider_display_name: provider.display_name.clone(),
            model_definition_id: binding.model_definition_id.clone(),
            remote_model_id,
            display_name: definition.display_name.clone(),
            operations,
            operation_schema,
        });
    }
    Ok(entries)
}

#[tauri::command]
pub fn list_model_definitions(
    state: State<'_, BackendState>,
) -> CommandResult<Vec<ModelDefinition>> {
    state.storage.list_model_definitions().map(|mut definitions| {
        definitions.retain(|definition| definition.remote_model_id.as_deref() != Some(super::model_schema::ATLASCLOUD_REGION_EDIT_BINDING));
        definitions
    }).command()
}

#[tauri::command]
pub fn list_provider_model_bindings(
    state: State<'_, BackendState>,
    provider_connection_id: Option<String>,
) -> CommandResult<Vec<ProviderModelBinding>> {
    state
        .storage
        .list_bindings(provider_connection_id.as_deref())
        .map(|mut bindings| {
            bindings.retain(|binding| binding.remote_model_id.as_deref() != Some(super::model_schema::ATLASCLOUD_REGION_EDIT_BINDING));
            bindings
        })
        .command()
}

#[tauri::command]
pub async fn fetch_provider_models(
    state: State<'_, BackendState>,
    provider_connection_id: String,
    token_group: Option<String>,
) -> CommandResult<Vec<RemoteModelOption>> {
    let provider = state.storage.get_provider_connection(&provider_connection_id).command()?;
    let group = token_group.as_deref();
    let refresh_id = state.storage.begin_provider_model_catalog_refresh(&provider, group).command()?;
    let mut models = state
        .providers
        .list_models(&provider_connection_id, group)
        .await
        .command()?;
    for model in &mut models {
        model.available_operations = model_operations(&provider, &model.id, &model.operation_schema);
        if super::canvas_model_capabilities::retired_model_reason(&provider.adapter_id, &model.id).is_some() {
            model.enabled = false;
        }
    }
    state.storage.save_provider_model_catalog(&provider_connection_id, group, &refresh_id, &models).command()?;
    Ok(models)
}

#[tauri::command]
pub async fn test_provider_connection(
    state: State<'_, BackendState>,
    provider_connection_id: String,
    token_group: Option<String>,
) -> CommandResult<ConnectivityTestResult> {
    state
        .providers
        .test_connection(&provider_connection_id, token_group.as_deref())
        .await
        .command()
}

#[tauri::command]
pub fn list_provider_token_groups(
    state: State<'_, BackendState>,
    provider_connection_id: String,
) -> CommandResult<Vec<ProviderTokenGroup>> {
    state
        .storage
        .list_provider_token_groups(&provider_connection_id)
        .command()
}

#[tauri::command]
pub fn upsert_provider_token_group(
    app: AppHandle,
    state: State<'_, BackendState>,
    command: UpsertProviderTokenGroupCommand,
) -> CommandResult<ProviderTokenGroup> {
    let group = state
        .storage
        .upsert_provider_token_group(&command)
        .command()?;
    // 分组密钥只写入 Windows 凭据管理器，不落库；为空表示沿用已保存密钥。
    if let Some(secret) = command.secret.filter(|value| !value.trim().is_empty()) {
        save_generation_key(&state, &group.provider_connection_id, Some(&group.group_name), &group.credential_ref, &secret).command()?;
    }
    let _ = app.emit("provider-catalog:changed", &group.provider_connection_id);
    Ok(group)
}

#[tauri::command]
pub fn delete_provider_token_group(
    app: AppHandle,
    state: State<'_, BackendState>,
    command: DeleteProviderTokenGroupCommand,
) -> CommandResult<()> {
    let credential_ref = state
        .storage
        .delete_provider_token_group(&command.provider_connection_id, &command.group_name)
        .command()?;
    if let Some(credential_ref) = credential_ref {
        // best-effort 清理已保存的分组密钥；凭据本身不存在不算错误。
        let _ = state.credentials.delete(&credential_ref);
        let _ = app.emit("provider-catalog:changed", &command.provider_connection_id);
    }
    Ok(())
}

fn model_operations(
    provider: &ProviderConnection,
    model_id: &str,
    schema: &Value,
) -> Vec<GenerationOperation> {
    use GenerationOperation::SpeechGeneration;
    let kind = ProviderAdapterKind::parse(&provider.adapter_id);
    operations_from_schema(schema)
        .into_iter()
        .filter(|&operation| {
            if super::canvas_model_capabilities::operation_restriction(
                &provider.adapter_id, model_id, operation,
            ).is_some() {
                return false;
            }
            if kind == Some(ProviderAdapterKind::DoubaoVoice) {
                return operation == SpeechGeneration && model_id == "seed-tts-2.0";
            }
            if operation != SpeechGeneration {
                return true;
            }
            let profile = schema.pointer("/speech_generation/requestProfileId").and_then(Value::as_str);
            super::provider::canvas_audio::contract(model_id).is_some_and(|contract| {
                profile == Some(contract.profile.as_str())
                    && super::provider::canvas_audio::supports_contract(
                        &provider.adapter_id, &provider.base_url, contract,
                    )
            }) || (kind == Some(ProviderAdapterKind::Moyu) && profile == Some(GATEWAY_TTS_REQUEST_PROFILE))
        })
        .collect()
}

#[tauri::command]
pub async fn list_saved_provider_models(
    state: State<'_, BackendState>,
    provider_connection_id: String,
    catalog_token_group: Option<String>,
) -> CommandResult<Vec<RemoteModelOption>> {
    let provider = state.storage.get_provider_connection(&provider_connection_id).command()?;
    let definitions = state.storage.list_model_definitions().command()?;
    let bindings = state.storage.list_bindings(Some(&provider_connection_id)).command()?;
    let definitions: std::collections::HashMap<_, _> =
        definitions.iter().map(|definition| (definition.id.as_str(), definition)).collect();
    let bound_models = bindings.into_iter().filter_map(|binding| {
        let definition = definitions.get(binding.model_definition_id.as_str())?;
        let id = binding.remote_model_id.or_else(|| definition.remote_model_id.clone())?;
        if id == super::model_schema::ATLASCLOUD_REGION_EDIT_BINDING
            || super::canvas_model_capabilities::retired_model_reason(&provider.adapter_id, &id).is_some()
        {
            return None;
        }
        Some(RemoteModelOption {
            available_operations: model_operations(&provider, &id, &definition.operations),
            id,
            model_definition_id: binding.model_definition_id,
            display_name: definition.display_name.clone(),
            owned_by: None,
            enabled: binding.enabled,
            operation_schema: definition.operations.clone(),
            token_group: binding.token_group,
        })
    });
    let mut saved_by_id = BTreeMap::new();
    for model in bound_models {
        // Match the preference used when loading the remote catalog.
        let rank = (
            model.model_definition_id == provider_scoped_model_definition_id(&provider_connection_id, &model.id),
            model.enabled,
        );
        if saved_by_id.get(&model.id).is_none_or(|(previous_rank, _)| rank > *previous_rank) {
            saved_by_id.insert(model.id.clone(), (rank, model));
        }
    }

    // A supplied group narrows the list to its last successful pull. The
    // empty string is the default token's cache key; None is model management.
    let mut models = state.storage.list_discovered_provider_models(
        &provider_connection_id, catalog_token_group.as_deref(),
    ).command()?;
    for model in &mut models {
        if let Some((_, saved)) = saved_by_id.remove(&model.id) {
            model.model_definition_id = saved.model_definition_id;
            model.enabled = saved.enabled;
            model.token_group = saved.token_group;
            if model.available_operations.is_empty() {
                model.operation_schema = saved.operation_schema;
            }
        }
        model.available_operations = model_operations(&provider, &model.id, &model.operation_schema);
    }
    if catalog_token_group.is_none() {
        models.extend(saved_by_id.into_values().map(|(_, model)| model));
    }
    Ok(models)
}

#[tauri::command]
pub fn set_provider_model_enabled(
    state: State<'_, BackendState>,
    command: SetProviderModelEnabledCommand,
) -> CommandResult<ProviderModelBinding> {
    if command.remote_model_id.trim().is_empty() || command.display_name.trim().is_empty()
        || !command.operation_schema.is_object()
        || command.remote_model_id == super::model_schema::ATLASCLOUD_REGION_EDIT_BINDING
    {
        return Err(BackendError::validation("模型需要有效的 ID、名称和能力配置。", Value::Null).payload());
    }
    let provider = state.storage.get_provider_connection(&command.provider_connection_id).command()?;
    if let Some(reason) = super::canvas_model_capabilities::retired_model_reason(
        &provider.adapter_id, &command.remote_model_id,
    ) {
        return Err(BackendError::validation(reason, Value::Null).payload());
    }
    if command.token_group.is_some() {
        state.storage.resolve_binding_credential_ref(&provider.id, command.token_group.as_deref()).command()?;
    }
    let mut schema = command.operation_schema.clone();
    let mut operations = Vec::new();
    if command.enabled {
        operations = model_operations(&provider, &command.remote_model_id, &schema);
        schema = schema_for_enabled_operations(
            &schema, &command.remote_model_id, &operations, RequestDialect::for_adapter(&provider.adapter_id),
        );
        operations = model_operations(&provider, &command.remote_model_id, &schema);
        if operations.is_empty() {
            return Err(BackendError::validation(
                "暂未识别到此模型的可用能力。", json!({ "remoteModelId": command.remote_model_id }),
            ).payload());
        }
        validate_schema_for_operations(&schema, &operations).command()?;
    }
    state.storage.set_provider_model_enabled(&command, &schema, &operations).command()
}

/// 保存画布文档。
///
/// **必须是 `async`**：Tauri 的**同步**命令跑在 UI 线程上，而且是在 WebView2
/// 的 IPC 回调栈里执行的。存档写入是本地 SQLite 事务，落在 UI 线程上就等于把
/// 整个应用的 UI 线程按住——窗口不响应、事件循环停摆，连「点 ❌ 关闭」这条
/// 兜底路径都发不出去（`destroy` 同样要排队等事件循环）。命令体是 `async`
/// 才会被 Tauri 挪到异步运行时上，UI 线程全程不被占。
#[tauri::command]
pub async fn save_canvas_document(
    state: State<'_, BackendState>,
    command: SaveCanvasDocumentCommand,
) -> CommandResult<CanvasDocumentRecord> {
    if command.id.trim().is_empty() || !command.document.is_object() {
        return Err(BackendError::validation(
            "canvas document requires an id and a JSON object",
            json!({ "canvasId": command.id, "documentType": command.document }),
        )
        .payload());
    }
    state.storage.save_canvas_document(command).command()
}

/// 读取画布文档。`async` 理由同 `save_canvas_document`（不占 UI 线程）。
#[tauri::command]
pub async fn get_canvas_document(
    state: State<'_, BackendState>,
    canvas_id: String,
) -> CommandResult<CanvasDocumentRecord> {
    state.storage.get_canvas_document(&canvas_id).command()
}

/// 列出全部画布文档。`async` 理由同 `save_canvas_document`（不占 UI 线程）。
#[tauri::command]
pub async fn list_canvas_documents(
    state: State<'_, BackendState>,
) -> CommandResult<Vec<CanvasDocumentSummary>> {
    state.storage.list_canvas_documents().command()
}

#[tauri::command]
pub async fn list_canvas_project_library(
    state: State<'_, BackendState>,
) -> CommandResult<super::storage::CanvasProjectLibrary> {
    state.storage.canvas_project_library().command()
}

#[tauri::command]
pub async fn change_canvas_project(
    state: State<'_, BackendState>,
    action: super::storage::CanvasProjectAction,
) -> CommandResult<()> {
    state.storage.change_canvas_project(action).command()
}

/// 删除画布文档。`async` 理由同 `save_canvas_document`（不占 UI 线程）。
#[tauri::command]
pub async fn delete_canvas_document(
    state: State<'_, BackendState>,
    canvas_id: String,
) -> CommandResult<()> {
    // 画布没了，在途生成任务不能继续轮询供应商、继续把产物写进磁盘：
    // 先置运行时取消位让轮询尽快停下，落库由存储层在删除画布的同一个事务里完成。
    //
    // 长视频编排的清理是**尽力而为**：它失败不该挡住用户删画布——事务里本来就会
    // 把这个画布的长视频行一起删掉。这里吞掉错误只记日志，不让它变成删不掉画布的理由。
    if let Err(error) = state.long_video.cancel_canvas(&canvas_id) {
        warn!("[long-video] 取消画布 {canvas_id} 的长视频编排失败（不阻断画布删除）：{error}");
    }
    state.tasks.cancel_canvas_tasks(&canvas_id).command()?;
    state.storage.delete_canvas_document(&canvas_id).command()
}

/// 准备签名资源补丁：按资源清单下载并校验应用自带资源（如内置 FFmpeg）。
#[tauri::command]
pub async fn prepare_runtime_components_for_update(
    app: AppHandle,
    version: String,
    manifest_url: String,
    signature: String,
) -> Result<(), String> {
    resource_update::prepare_runtime_components_for_update(
        &app,
        &version,
        &manifest_url,
        &signature,
    )
    .await
}

/// 查询资源补丁的准备进度。
#[tauri::command]
pub fn get_runtime_component_update_status() -> RuntimeResourceUpdateStatus {
    resource_update::runtime_component_update_status()
}

#[tauri::command]
pub async fn start_generation(
    state: State<'_, BackendState>,
    command: StartGenerationCommand,
) -> CommandResult<String> {
    state.tasks.start(command).command()
}

#[tauri::command]
pub async fn list_image_styles(state: State<'_, BackendState>, query: super::image_style_market::StyleMarketQuery) -> CommandResult<super::image_style_market::StyleMarketPage> {
    super::image_style_market::browse(state.providers.client(), query).await.command()
}

#[tauri::command]
pub async fn list_image_style_categories(state: State<'_, BackendState>) -> CommandResult<Value> {
    super::image_style_market::categories(state.providers.client()).await.command()
}

#[tauri::command]
pub fn start_canvas_image_generation(
    state: State<'_, BackendState>,
    command: super::canvas_image::StartCanvasImageCommand,
) -> CommandResult<String> {
    use super::canvas_image::CanvasImageMode;
    let mode = command.mode;
    let topaz_upscale = matches!(mode, CanvasImageMode::Upscale) && state.storage
        .get_provider_connection(&command.generation.provider_connection_id).command()?.adapter_id
            == super::provider_adapter::TOPAZ_ADAPTER_ID;
    super::canvas_image::compile(command, topaz_upscale).and_then(|mut generation| {
        match mode {
            CanvasImageMode::Upscale => generation.model_definition_id = state.storage.ensure_image_upscaler(&generation.provider_connection_id, topaz_upscale)?,
            CanvasImageMode::MaskedEdit => generation.model_definition_id = state.storage.ensure_image_region_editor(&generation.provider_connection_id)?,
            _ => {}
        }
        state.tasks.start(generation)
    }).command()
}

/// 调用方先生成 taskId 并写入节点配置。相同身份只返回原记录，不重复提交。
#[tauri::command]
pub fn start_canvas_image_translation(
    app: AppHandle,
    state: State<'_, BackendState>,
    command: super::canvas_image::StartImageTranslationCommand,
) -> CommandResult<String> {
    let result = (|| -> BackendResult<String> {
        let _guard = super::canvas_image::TRANSLATION_START_LOCK.lock()
            .map_err(|_| BackendError::Conflict("翻译任务暂不可用，请重新读取历史。".into()))?;
        uuid::Uuid::parse_str(&command.task_id).map_err(|_| BackendError::validation("翻译任务身份无效", Value::Null))?;
        let generation = command.generation;
        super::canvas_image::validate_translation(&generation)?;
        if state.storage.long_video_child_exists(&command.task_id)? {
            let existing = state.tasks.get(&command.task_id)?;
            if existing.summary.canvas_id != generation.canvas_id || existing.summary.source_node_id != generation.source_node_id
                || existing.summary.provider_connection_id != generation.provider_connection_id || existing.summary.model_definition_id != generation.model_definition_id
                || existing.summary.operation != GenerationOperation::TextGeneration
                || existing.logical_request.get("prompt") != Some(&serde_json::to_value(&generation.prompt)?) {
                return Err(BackendError::Conflict("翻译任务身份与原请求不一致，请读取原任务。".into()));
            }
            return Ok(command.task_id);
        }
        let profile = state.tasks.freeze_profile(&generation.provider_connection_id, &generation.model_definition_id, GenerationOperation::TextGeneration)?;
        if state.tasks.prepare_frozen_child(&command.task_id, generation, &profile)? {
            let task_id = command.task_id.clone();
            tauri::async_runtime::spawn(async move {
                let state = app.state::<BackendState>();
                let deps = super::prompt_optimize::PromptVisionDeps {
                    app: &app, storage: &state.storage, lifecycle: &state.lifecycle, providers: &state.providers,
                    assets: &state.assets, staging: &state.staging, local_base64_assets: &state.local_base64_assets, local_results: &state.local_results,
                };
                if let Err(error) = super::prompt_optimize::run_image_prompt_translation(&deps, &task_id).await {
                    error!("图片提示词翻译失败: taskId={task_id}, {error}");
                }
            });
        }
        Ok(command.task_id)
    })();
    result.command()
}

/// 智能剪辑合成：校验模式目录与素材槽位后，复用既有生成任务管线下发。
#[tauri::command]
pub fn start_video_clip(
    state: State<'_, BackendState>,
    command: StartVideoClipCommand,
) -> CommandResult<String> {
    state.video_clip.start(command).command()
}

#[tauri::command]
pub async fn start_clip_render(state: State<'_, BackendState>, command: super::video_clip_render::StartClipRender) -> CommandResult<super::video_clip_render::ClipRenderJob> {
    state.clip_render.start(command).command()
}

#[tauri::command]
pub async fn probe_clip_audio(state: State<'_, BackendState>, target: super::types::MediaReferenceTarget) -> CommandResult<super::video_preparation::VideoPreparationProbe> {
    state.clip_render.probe_clip_audio(target).await.command()
}

#[tauri::command]
pub async fn detect_clip_pauses(state: State<'_, BackendState>, clips: Vec<super::video_clip_render::ClipEdit>) -> CommandResult<Vec<super::video_clip_render::ClipEdit>> {
    state.clip_render.detect_clip_pauses(clips).await.command()
}

#[tauri::command]
pub async fn prepare_clip_speech_media(
    state: State<'_, BackendState>, id: uuid::Uuid, clips: Vec<super::video_clip_render::ClipEdit>,
    references: Vec<super::video_clip_render::ClipSpeechReference>,
) -> CommandResult<super::video_clip_render::ClipSpeechMedia> {
    state.clip_render.prepare_clip_speech_media(id, clips, references).await.command()
}

#[tauri::command]
pub async fn release_clip_speech_media(state: State<'_, BackendState>, id: uuid::Uuid) -> CommandResult<()> {
    state.clip_render.release_clip_speech_media(id).await.command()
}

#[tauri::command]
pub async fn list_clip_renders(state: State<'_, BackendState>, canvas_id: String) -> CommandResult<Vec<super::video_clip_render::ClipRenderJob>> {
    state.clip_render.list(&canvas_id).command()
}

#[tauri::command]
pub async fn cancel_clip_render(state: State<'_, BackendState>, id: String) -> CommandResult<super::video_clip_render::ClipRenderJob> {
    state.clip_render.cancel(&id).command()
}

#[tauri::command]
pub async fn resume_clip_render(state: State<'_, BackendState>, id: String) -> CommandResult<super::video_clip_render::ClipRenderJob> {
    state.clip_render.resume(&id).command()
}

#[tauri::command]
pub fn start_long_video(
    state: State<'_, BackendState>,
    command: super::long_video::model::StartLongVideoCommand,
) -> CommandResult<super::long_video::model::LongVideoJob> {
    state.long_video.start(command).command()
}

#[tauri::command]
pub fn list_long_video_jobs(
    state: State<'_, BackendState>,
    canvas_id: String,
) -> CommandResult<Vec<super::long_video::model::LongVideoJob>> {
    state.long_video.list(&canvas_id).command()
}

#[tauri::command]
pub fn get_long_video_job(
    state: State<'_, BackendState>,
    job_id: String,
) -> CommandResult<super::long_video::model::LongVideoJob> {
    state.long_video.get(&job_id).command()
}

/// 画布上删掉生成节点时叫停它上面的长视频编排：
/// 节点没了就没有界面入口了，不叫停的话它会继续按额度提交片段、继续花钱。
#[tauri::command]
pub fn cancel_long_video_for_node(
    state: State<'_, BackendState>,
    canvas_id: String,
    node_key: String,
) -> CommandResult<u32> {
    state
        .long_video
        .cancel_node(&canvas_id, &node_key)
        .command()
}

/// 清空画布时叫停这张画布上的全部长视频编排。
///
/// 清空是整体替换节点状态，不走逐个节点的删除路径，所以那些编排的界面入口会一起消失，
/// 而后端并不知道——不叫停的话它们会继续按额度提交片段、继续花钱。
#[tauri::command]
pub fn cancel_long_video_for_canvas(
    state: State<'_, BackendState>,
    canvas_id: String,
) -> CommandResult<u32> {
    state.long_video.cancel_canvas(&canvas_id).command()
}

/// 所有画布上仍在进行的长视频编排。
///
/// 长视频的界面入口是按节点/按画布的：用户切到别的画布后，另一张画布上的编排还在
/// 每 1.2 秒提交一个片段（每一段都是真金白银），而「结束编排」按钮在另一张画布上。
/// 这个跨画布清单让界面能提示「还有别处没停下的长视频」。
#[tauri::command]
pub fn list_active_long_video_jobs(
    state: State<'_, BackendState>,
) -> CommandResult<Vec<super::long_video::model::LongVideoJob>> {
    state.long_video.list_active().command()
}

#[tauri::command]
pub fn control_long_video(
    state: State<'_, BackendState>,
    command: super::long_video::model::LongVideoControl,
) -> CommandResult<super::long_video::model::LongVideoJob> {
    state.long_video.control(command).command()
}

#[tauri::command]
pub fn promote_seedance_draft(
    state: State<'_, BackendState>,
    task_id: String,
    resolution: Option<String>,
) -> CommandResult<String> {
    state.tasks.promote_seedance_draft(&task_id, resolution.as_deref().unwrap_or("1080p")).command()
}

#[tauri::command]
pub fn rename_generation_result(
    state: State<'_, BackendState>,
    task_id: String,
    result_index: u32,
    name: String,
) -> CommandResult<()> {
    state
        .storage
        .rename_generation_result(&task_id, result_index, &name)
        .command()
}

/// 独立提示词节点：调用已配置的文本模型生成或优化提示词；
/// 连入的图片素材会先解析为视觉理解内容块再随请求发送。
#[tauri::command]
pub async fn run_prompt_node(
    app: AppHandle,
    state: State<'_, BackendState>,
    command: OptimizeVideoPromptCommand,
    client_task_id: Option<String>,
) -> CommandResult<OptimizedPromptResult> {
    let deps = super::prompt_optimize::PromptVisionDeps {
        app: &app,
        storage: &state.storage,
        lifecycle: &state.lifecycle,
        providers: &state.providers,
        assets: &state.assets,
        staging: &state.staging,
        local_base64_assets: &state.local_base64_assets,
        local_results: &state.local_results,
    };
    let client_task_id = client_task_id.as_deref().map(uuid::Uuid::parse_str)
        .transpose().map_err(|_| BackendError::validation("文本任务身份无效", json!({}))).command()?;
    if let Some(id) = client_task_id
        && command.general_text
        && command.source_node_id.as_deref() == Some(&format!("tv-director-{id}"))
    {
        let prepared = super::prompt_optimize::prepare_text_task(&deps, &command, Some(id)).command()?;
        return state.tasks.run_director_text(
            &prepared.task_id,
            super::prompt_optimize::run_prepared_text_task(&deps, &prepared, &command),
        ).await.command();
    }
    super::prompt_optimize::optimize_video_prompt(&deps, command, client_task_id)
        .await
        .command()
}

/// 创作台的文本生成：建任务 → 后台执行 → 立刻返回任务 ID。
///
/// 走任务模型而不是「等模型出结果再返回」：一次文本调用动辄几十秒，按在提交
/// 按钮上会让创作台在第一条还在途时发不出第二条——这正是「生成时锁按钮」的
/// 同一类问题。返回任务 ID 后由前端按任务轮询，状态与产物都进生成历史。
#[tauri::command]
pub async fn start_text_generation(
    app: AppHandle,
    state: State<'_, BackendState>,
    command: super::prompt_optimize::StartTextGenerationCommand,
) -> CommandResult<String> {
    let client_task_id = command.client_task_id.as_deref().map(uuid::Uuid::parse_str)
        .transpose().map_err(|_| BackendError::validation("文本任务身份无效", json!({}))).command()?;
    let internal = super::prompt_optimize::start_text_generation_command(command);
    let existing_task = || -> BackendResult<Option<String>> {
        let Some(id) = client_task_id else { return Ok(None); };
        let id = id.to_string();
        match state.storage.get_task_progress(&id) {
            Ok(task) if task.summary.operation == GenerationOperation::TextGeneration
                && task.logical_request == serde_json::to_value(&internal)? => Ok(Some(id)),
            Ok(_) => Err(BackendError::Conflict("文本任务身份已被另一份请求使用。".into())),
            Err(BackendError::NotFound(_)) => Ok(None),
            Err(error) => Err(error),
        }
    };
    if let Some(id) = existing_task().command()? { return Ok(id); }
    let deps = super::prompt_optimize::PromptVisionDeps {
        app: &app,
        storage: &state.storage,
        lifecycle: &state.lifecycle,
        providers: &state.providers,
        assets: &state.assets,
        staging: &state.staging,
        local_base64_assets: &state.local_base64_assets,
        local_results: &state.local_results,
    };
    let prepared = match super::prompt_optimize::prepare_text_task(&deps, &internal, client_task_id) {
        Ok(prepared) => prepared,
        Err(error) => {
            // A concurrent caller may have won the task insert for this same identity.
            return match existing_task().command()? {
                Some(id) => Ok(id),
                None => Err(error).command(),
            };
        }
    };
    let task_id = prepared.task_id.clone();
    let logged_task_id = task_id.clone();
    tauri::async_runtime::spawn(async move {
        let state = app.state::<BackendState>();
        let deps = super::prompt_optimize::PromptVisionDeps {
            app: &app,
            storage: &state.storage,
            lifecycle: &state.lifecycle,
            providers: &state.providers,
            assets: &state.assets,
            staging: &state.staging,
            local_base64_assets: &state.local_base64_assets,
            local_results: &state.local_results,
        };
        if let Err(error) =
            super::prompt_optimize::run_prepared_text_task(&deps, &prepared, &internal).await
        {
            error!("[generation] 文本生成失败: taskId={logged_task_id}, {error}");
        }
    });
    Ok(task_id)
}

/// 文本节点悬浮生成器面板的「翻译提示词」：把当前正文翻成中文或英文。
#[tauri::command]
pub async fn translate_canvas_text(
    app: AppHandle,
    state: State<'_, BackendState>,
    command: super::prompt_optimize::TranslateCanvasTextCommand,
) -> CommandResult<super::prompt_optimize::TranslateCanvasTextResult> {
    let deps = super::prompt_optimize::PromptVisionDeps {
        app: &app,
        storage: &state.storage,
        lifecycle: &state.lifecycle,
        providers: &state.providers,
        assets: &state.assets,
        staging: &state.staging,
        local_base64_assets: &state.local_base64_assets,
        local_results: &state.local_results,
    };
    super::prompt_optimize::translate_canvas_text(&deps, command)
        .await
        .command()
}

#[tauri::command]
pub async fn list_canvas_history_media(
    state: State<'_, BackendState>,
    media_type: Option<super::types::MediaType>,
    page: u32,
    page_size: u32,
    canvas_id: Option<String>,
    oldest_first: Option<bool>,
    include_unsaved_video: Option<bool>,
) -> CommandResult<super::types::CanvasHistoryMediaPage> {
    state.storage.list_canvas_history_media(
        media_type, page, page_size, canvas_id.as_deref(), oldest_first.unwrap_or(false),
        include_unsaved_video.unwrap_or(false),
    ).command()
}

#[tauri::command]
pub async fn remove_canvas_history_media(
    state: State<'_, BackendState>,
    task_id: String,
    result_index: u32,
) -> CommandResult<()> {
    state.storage.remove_canvas_history_media(&task_id, result_index).command()
}

#[tauri::command]
pub async fn parse_canvas_upload_document(request: tauri::ipc::Request<'_>) -> CommandResult<String> {
    let extension = request.headers().get("x-document-extension").and_then(|value| value.to_str().ok())
        .ok_or_else(|| BackendError::validation("缺少文档格式", Value::Null).payload())?
        .to_owned();
    let tauri::ipc::InvokeBody::Raw(bytes) = request.body() else {
        return Err(BackendError::validation("缺少文档内容", Value::Null).payload());
    };
    if bytes.len() > super::canvas_resource_documents::MAX_BYTES {
        return Err(BackendError::validation("文档超过 25 MB", Value::Null).payload());
    }
    let bytes = bytes.clone();
    tauri::async_runtime::spawn_blocking(move || super::canvas_resource_documents::extract(&bytes, &extension))
        .await
        .map_err(|_| BackendError::protocol("文档解析进程异常", Value::Null).payload())?
        .command()
}

#[tauri::command]
pub async fn list_liblib_history(
    state: State<'_, BackendState>,
    query: super::liblib_history::HistoryQuery,
) -> CommandResult<super::liblib_history::HistoryPage> {
    super::liblib_history::list(&state, query).await.command()
}

#[tauri::command]
pub async fn set_liblib_history_token(
    state: State<'_, BackendState>,
    token: Option<String>,
) -> CommandResult<()> {
    super::liblib_history::set_token(&state, token).command()
}

#[tauri::command]
pub async fn materialize_liblib_toolbox_media(
    state: State<'_, BackendState>,
    asset_id: String,
    media_type: super::types::MediaType,
) -> CommandResult<String> {
    let library = state.local_base64_assets.clone();
    let result = tauri::async_runtime::spawn_blocking(move || {
        library.toolbox_preview_path(&asset_id, media_type).map(|path| path.to_string_lossy().into_owned())
    }).await.map_err(|error| super::error::BackendError::Conflict(error.to_string())).and_then(|result| result);
    result.command()
}

#[tauri::command]
pub async fn read_liblib_toolbox(
    state: State<'_, BackendState>,
    operation: String,
    team_id: Option<u64>,
    workflow_uuid: Option<String>,
) -> CommandResult<serde_json::Value> {
    super::liblib_history::toolbox_request(&state, &operation, team_id, workflow_uuid.as_deref()).await.command()
}

#[tauri::command]
pub async fn import_liblib_history_media(
    state: State<'_, BackendState>,
    url: String,
    media_type: super::types::MediaType,
    name: String,
    group_id: Option<String>,
) -> CommandResult<LocalBase64AssetRecord> {
    super::liblib_history::import(&state, url, media_type, name, group_id).await.command()
}

#[tauri::command]
pub async fn list_generation_tasks(
    state: State<'_, BackendState>,
    query: GenerationTaskListQuery,
) -> CommandResult<GenerationTaskPage> {
    state.tasks.list(query).command()
}

#[tauri::command]
pub async fn get_generation_task(
    state: State<'_, BackendState>,
    task_id: String,
) -> CommandResult<GenerationTaskDetail> {
    state.tasks.get(&task_id).command()
}

#[tauri::command]
pub async fn get_generation_task_progress(
    state: State<'_, BackendState>,
    task_id: String,
) -> CommandResult<GenerationTaskProgress> {
    state.tasks.get_progress(&task_id).command()
}

/// 请求供应商取消可取消的任务，按远端确认结果更新本地记录。
#[tauri::command]
pub async fn cancel_generation_task(
    state: State<'_, BackendState>,
    task_id: String,
) -> CommandResult<GenerationTaskDetail> {
    state.tasks.cancel(&task_id).await.command()
}

#[tauri::command]
pub fn recover_generation_tasks(state: State<'_, BackendState>) -> CommandResult<RecoveryReport> {
    state.tasks.recover().command()
}

#[tauri::command]
pub fn query_video_task_now(state: State<'_, BackendState>, task_id: String) -> CommandResult<()> {
    state.tasks.query_remote_now(&task_id).command()
}

#[tauri::command]
pub async fn list_remote_video_tasks(
    state: State<'_, BackendState>,
    command: VideoTaskListCommand,
) -> CommandResult<RemoteVideoTaskPage> {
    super::remote_video_tasks::list(&state.providers, &state.storage, &command)
        .await
        .command()
}

#[tauri::command]
pub async fn restore_remote_video(
    app: AppHandle,
    state: State<'_, BackendState>,
    command: super::remote_video_tasks::RestoreRemoteVideoCommand,
) -> CommandResult<GenerationResultRecord> {
    let result = super::remote_video_tasks::restore(&state, command).await.command()?;
    let _ = app.emit("generation:result-saved", json!({ "taskId": result.task_id, "result": result }));
    Ok(result)
}

#[tauri::command]
pub async fn list_asset_library_accounts(
    state: State<'_, BackendState>,
) -> CommandResult<Vec<super::types::AssetLibraryAccount>> {
    state.providers.asset_library_accounts().command()
}

#[tauri::command]
pub async fn list_assets(
    state: State<'_, BackendState>,
    command: AssetListCommand,
) -> CommandResult<Vec<CloudAssetRecord>> {
    state.assets.browse(command).await.command()
}

/// 按类型统计云端素材数量（扫描当前连接/分组范围内的全部页），驱动素材面板类型 Tab 角标。
#[tauri::command]
pub async fn count_assets_by_kind(
    state: State<'_, BackendState>,
    command: AssetKindCountCommand,
) -> CommandResult<CloudAssetKindTotals> {
    state.assets.count_assets_by_kind(command).await.command()
}

#[tauri::command]
pub async fn refresh_asset_cover(
    state: State<'_, BackendState>,
    command: RefreshAssetCoverCommand,
) -> CommandResult<String> {
    state.assets.refresh_asset_cover(command).await.command()
}

#[tauri::command]
pub async fn refresh_asset_media(
    state: State<'_, BackendState>,
    command: RefreshAssetMediaCommand,
) -> CommandResult<String> {
    state.assets.refresh_asset_media(command).await.command()
}

#[tauri::command]
pub async fn create_real_person_auth_link(
    state: State<'_, BackendState>,
    command: CreateRealPersonAuthLinkCommand,
) -> CommandResult<RealPersonAuthLink> {
    state
        .assets
        .create_real_person_auth_link(command)
        .await
        .command()
}

#[tauri::command]
pub async fn list_real_person_groups(
    state: State<'_, BackendState>,
    command: RealPersonProviderCommand,
) -> CommandResult<Vec<RealPersonGroup>> {
    state
        .assets
        .list_real_person_groups(command)
        .await
        .command()
}

#[tauri::command]
pub async fn delete_real_person_asset(
    state: State<'_, BackendState>,
    command: DeleteRealPersonAssetCommand,
) -> CommandResult<String> {
    state
        .assets
        .delete_real_person_asset(command)
        .await
        .command()
}

#[tauri::command]
pub async fn delete_real_person_group(
    state: State<'_, BackendState>,
    command: DeleteRealPersonGroupCommand,
) -> CommandResult<()> {
    state
        .assets
        .delete_real_person_group(command)
        .await
        .command()
}

#[tauri::command]
pub async fn delete_asset(
    state: State<'_, BackendState>,
    command: DeleteAssetCommand,
) -> CommandResult<String> {
    let asset_id = command.id.clone();
    let provider_connection_id = command.provider_connection_id.clone();
    let deleted = state.assets.delete_asset(command).await.command()?;
    if let Err(error) = material_transfer::remove_imported_source(
        &state.material_transfer_root,
        &state.storage,
        &provider_connection_id,
        &asset_id,
    ) {
        error!("[assets] 已删除云端素材，清理本机回退正文失败: {error}");
    }
    Ok(deleted)
}

/// 复核素材库里尚未就绪的云端素材。失败结论由前端删除并通知；传输失败不在这里删除。
#[tauri::command]
pub async fn observe_asset_status(
    state: State<'_, BackendState>,
    command: ObserveAssetStatusCommand,
) -> CommandResult<AssetStatusObservation> {
    state.assets.observe_asset_status(command).await.command()
}

#[tauri::command]
pub async fn list_asset_groups(
    state: State<'_, BackendState>,
    command: ListAssetGroupsCommand,
) -> CommandResult<Vec<AssetGroupRecord>> {
    state.assets.list_asset_groups(command).await.command()
}

#[tauri::command]
pub async fn create_asset_group(
    state: State<'_, BackendState>,
    command: CreateAssetGroupCommand,
) -> CommandResult<AssetGroupRecord> {
    state.assets.create_asset_group(command).await.command()
}

#[tauri::command]
pub async fn rename_asset(
    state: State<'_, BackendState>,
    command: RenameAssetCommand,
) -> CommandResult<String> {
    state.assets.rename_asset(command).await.command()
}

/// 更新云端素材库分组信息（火山引擎 `UpdateAssetGroup`：名称/描述）。
#[tauri::command]
pub async fn update_asset_group(
    state: State<'_, BackendState>,
    command: UpdateAssetGroupCommand,
) -> CommandResult<String> {
    state.assets.update_asset_group(command).await.command()
}

/// 删除云端素材库分组及其全部素材（火山引擎 `DeleteAssetGroup`，不可逆）。
#[tauri::command]
pub async fn delete_asset_group(
    state: State<'_, BackendState>,
    command: DeleteAssetGroupCommand,
) -> CommandResult<String> {
    state.assets.delete_asset_group(command).await.command()
}

#[tauri::command]
pub fn configure_tos_staging(
    state: State<'_, BackendState>,
    config: TosStagingConfig,
) -> CommandResult<()> {
    state.staging.configure(&config).command()
}

#[tauri::command]
pub fn get_tos_staging_config(
    state: State<'_, BackendState>,
) -> CommandResult<Option<TosStagingConfig>> {
    state.storage.get_tos_config().command()
}

#[tauri::command]
pub fn get_workspace_ui_prefs(state: State<'_, BackendState>) -> CommandResult<WorkspaceUiPrefs> {
    state.storage.get_workspace_ui_prefs().command()
}

#[tauri::command]
pub fn save_workspace_ui_prefs(
    state: State<'_, BackendState>,
    prefs: WorkspaceUiPrefs,
) -> CommandResult<()> {
    state.storage.save_workspace_ui_prefs(&prefs).command()
}

#[tauri::command]
pub async fn test_tos_connectivity(
    state: State<'_, BackendState>,
) -> CommandResult<ConnectivityTestResult> {
    state.staging.test_connectivity().await.command()
}

/// 拉取整个存储桶（或指定前缀）下的对象文件到本地素材索引。
/// 列举走火山引擎 TOS ListObjectsV2（分页预签名 GET），素材正文不下载，
/// 本地索引写入后预览仍按需签发对象存储预签名 URL。
#[tauri::command]
pub async fn pull_tos_bucket_assets(
    state: State<'_, BackendState>,
    prefix: Option<String>,
) -> CommandResult<TosBucketPullSummary> {
    let started_at = std::time::Instant::now();
    info!("[staging] pull_tos_bucket_assets 命令开始: prefix={prefix:?}（None/空表示整个桶）");
    let staging = state.staging.clone();
    match staging.pull_bucket_assets(prefix.as_deref()).await {
        Ok(summary) => {
            info!(
                "[staging] pull_tos_bucket_assets 命令成功: 总对象 {}, 新导入 {}, 已存在跳过 {}, 非媒体忽略 {}, 耗时 {}ms",
                summary.total_objects,
                summary.imported,
                summary.skipped_existing,
                summary.ignored_unsupported,
                started_at.elapsed().as_millis()
            );
            Ok(summary)
        }
        Err(bad_request) => {
            let payload = bad_request.payload();
            error!(
                "[staging] pull_tos_bucket_assets 命令失败: 耗时 {}ms, 错误类型={}, 错误: {}",
                started_at.elapsed().as_millis(),
                payload.kind,
                payload.message
            );
            Err(payload)
        }
    }
}

#[tauri::command]
pub fn start_staging_upload(
    app: AppHandle,
    state: State<'_, BackendState>,
    command: StartStagingCommand,
) -> CommandResult<String> {
    let started_at = std::time::Instant::now();
    info!(
        "[staging] start_staging_upload 命令开始: localPath={}, purpose={}, mediaType={}, import={}",
        command.local_path,
        command.purpose,
        command.media_type.as_str(),
        match &command.import {
            Some(target) => format!(
                "导入素材库（providerConnectionId={}, name={:?}）",
                target.provider_connection_id, target.name
            ),
            None => "无（仅生成输入中转）".to_string(),
        }
    );

    let job = match state.staging.create_job(command) {
        Ok(job) => {
            info!(
                "[staging] 暂存任务记录创建成功: jobId={}, 耗时 {}ms",
                job.id,
                started_at.elapsed().as_millis()
            );
            job
        }
        Err(bad_request) => {
            let payload = bad_request.payload();
            error!(
                "[staging] 暂存任务记录创建失败: 耗时 {}ms, 错误类型={}, 错误: {}",
                started_at.elapsed().as_millis(),
                payload.kind,
                payload.message
            );
            return Err(payload);
        }
    };

    let staging = state.staging.clone();
    let storage = state.storage.clone();
    let job_id = job.id.clone();
    let spawned_job_id = job_id.clone();
    tauri::async_runtime::spawn(async move {
        let run_started_at = std::time::Instant::now();
        info!("[staging] 后台暂存执行开始: jobId={spawned_job_id}");
        let event = match staging.run_job(&spawned_job_id).await {
            Ok(job) => {
                info!(
                    "[staging] 后台暂存执行成功: jobId={}, 最终状态={}, assetId={:?}, 已上传 {}/{} 字节, 总耗时 {}ms",
                    spawned_job_id,
                    job.status.as_str(),
                    job.asset_id,
                    job.bytes_uploaded,
                    job.bytes_total
                        .map(|total| total.to_string())
                        .unwrap_or_else(|| "未知".to_string()),
                    run_started_at.elapsed().as_millis()
                );
                json!({ "jobId": spawned_job_id, "job": job })
            }
            Err(runtime_error) => {
                let payload = runtime_error.payload();
                error!(
                    "[staging] 后台暂存执行失败: jobId={}, 总耗时 {}ms, 错误类型={}, 错误: {}",
                    spawned_job_id,
                    run_started_at.elapsed().as_millis(),
                    payload.kind,
                    payload.message
                );
                // The persisted failure includes the stage that failed. Sending only the
                // error would discard it and can make the UI stop polling before it reads it.
                match storage.get_staging_job(&spawned_job_id) {
                    Ok(job) if matches!(job.status, StagingStatus::Failed) && job.error.is_some() => {
                        json!({ "jobId": spawned_job_id, "job": job })
                    }
                    _ => json!({ "jobId": spawned_job_id, "error": runtime_error.runtime_record() }),
                }
            }
        };
        if let Err(emit_error) = app.emit("staging:state-changed", event) {
            error!(
                "[staging] staging:state-changed 事件发射失败: jobId={spawned_job_id}, 错误: {emit_error}"
            );
        }
    });
    info!(
        "[staging] start_staging_upload 命令完成（后台任务已启动）: jobId={}, 命令总耗时 {}ms",
        job_id,
        started_at.elapsed().as_millis()
    );
    Ok(job_id)
}

/// 对已被海外平台接受的上传只按本机保存的 db_id 续查，绝不再次上传文件。
#[tauri::command]
pub fn resume_staging_import(
    app: AppHandle,
    state: State<'_, BackendState>,
    job_id: String,
) -> CommandResult<String> {
    // 请求阶段先校验任务身份，避免后台才报一个与按钮点击无关的错误。
    let job = state.storage.get_staging_job(&job_id).command()?;
    if job.purpose != "asset_import" || job.overseas_db_id.is_none() || job.asset_id.is_some() {
        return Err(BackendError::validation(
            "staging job has no unresolved overseas upload to query",
            json!({ "jobId": job_id }),
        )
        .payload());
    }
    let staging = state.staging.clone();
    let storage = state.storage.clone();
    let spawned_job_id = job_id.clone();
    tauri::async_runtime::spawn(async move {
        let event = match staging.resume_import_job(&spawned_job_id).await {
            Ok(job) => json!({ "jobId": spawned_job_id, "job": job }),
            // 同一任务已有查询在途时复用那次后台查询，避免第二个错误事件
            // 把前端仍在执行的任务误判为失败。
            Err(BackendError::Conflict(_)) => return,
            Err(runtime_error) => {
                let payload = runtime_error.payload();
                error!(
                    "[staging] 海外素材续查失败: jobId={spawned_job_id}, 错误类型={}, 错误: {}",
                    payload.kind,
                    payload.message
                );
                match storage.get_staging_job(&spawned_job_id) {
                    Ok(job) => json!({ "jobId": spawned_job_id, "job": job }),
                    Err(_) => json!({ "jobId": spawned_job_id, "error": runtime_error.runtime_record() }),
                }
            }
        };
        if let Err(emit_error) = app.emit("staging:state-changed", event) {
            error!(
                "[staging] 海外素材续查事件发射失败: jobId={spawned_job_id}, 错误: {emit_error}"
            );
        }
    });
    Ok(job_id)
}

#[tauri::command]
pub fn list_local_assets(
    state: State<'_, BackendState>,
    query: Option<LocalAssetListQuery>,
) -> CommandResult<LocalAssetPage> {
    state.staging.list_local_assets(query).command()
}

#[tauri::command]
pub async fn import_local_base64_asset(
    state: State<'_, BackendState>,
    command: ImportLocalBase64AssetCommand,
    canvas_id: Option<String>,
) -> CommandResult<LocalBase64AssetRecord> {
    let library = state.local_base64_assets.clone();
    tauri::async_runtime::spawn_blocking(move || library.import_in_canvas(command, canvas_id.as_deref()))
        .await
        .map_err(|error| {
            BackendError::Conflict(format!("local import worker failed: {error}")).payload()
        })?
        .command()
}

#[tauri::command]
pub async fn save_existing_asset_to_library(
    state: State<'_, BackendState>,
    command: SaveExistingAssetCommand,
) -> CommandResult<SaveExistingAssetResult> {
    material_transfer::save_existing_asset(
        &state.assets,
        &state.staging,
        &state.local_base64_assets,
        &state.storage,
        &state.material_transfer_root,
        command,
    )
    .await
    .command()
}

#[tauri::command]
pub async fn verify_generation_material(
    state: State<'_, BackendState>,
    command: super::generation_materials::VerifyGenerationMaterialCommand,
) -> CommandResult<super::generation_materials::VerifiedGenerationMaterial> {
    super::generation_materials::verify(&state, command)
        .await
        .command()
}

#[tauri::command]
pub async fn list_local_base64_assets(
    state: State<'_, BackendState>,
    query: Option<LocalAssetListQuery>,
) -> CommandResult<LocalBase64AssetPage> {
    state.local_base64_assets.list(query).command()
}

#[tauri::command]
pub async fn list_local_asset_tags(
    state: State<'_, BackendState>,
    asset_id: Option<String>,
) -> CommandResult<Vec<String>> {
    state.storage.list_local_asset_tags(asset_id.as_deref()).command()
}

#[tauri::command]
pub async fn remove_canvas_uploaded_media(
    state: State<'_, BackendState>,
    asset_id: String,
    canvas_id: Option<String>,
) -> CommandResult<()> {
    state.storage.remove_canvas_uploaded_media(&asset_id, canvas_id.as_deref()).command()
}

#[tauri::command]
pub async fn create_local_asset_tag(state: State<'_, BackendState>, name: String) -> CommandResult<()> {
    state.storage.create_local_asset_tag(&name).command()
}

#[tauri::command]
pub async fn update_local_asset_metadata(
    state: State<'_, BackendState>,
    asset_id: String,
    name: String,
    group_id: Option<String>,
    tags: Vec<String>,
) -> CommandResult<()> {
    state.storage.update_local_asset_metadata(&asset_id, &name, group_id.as_deref(), &tags).command()
}

#[tauri::command]
pub fn refresh_local_base64_asset_media(
    state: State<'_, BackendState>,
    asset_id: String,
    media_type: MediaType,
) -> CommandResult<String> {
    state
        .local_base64_assets
        .refresh_media(&asset_id, media_type)
        .command()
}

#[tauri::command]
pub fn list_local_base64_asset_groups(
    state: State<'_, BackendState>,
) -> CommandResult<Vec<LocalBase64AssetGroupRecord>> {
    state.local_base64_assets.list_groups().command()
}

#[tauri::command]
pub fn create_local_base64_asset_group(
    state: State<'_, BackendState>,
    command: CreateLocalBase64AssetGroupCommand,
) -> CommandResult<LocalBase64AssetGroupRecord> {
    state
        .local_base64_assets
        .create_group(&command.name)
        .command()
}

/// 删除本地素材分组：组内素材保留并回到未分组，不删除素材正文。
#[tauri::command]
pub fn delete_local_base64_asset_group(
    state: State<'_, BackendState>,
    command: DeleteLocalBase64AssetGroupCommand,
) -> CommandResult<()> {
    state
        .local_base64_assets
        .delete_group(&command.id)
        .command()
}

/// 批量移动本地素材到分组；返回实际命中的素材数。
#[tauri::command]
pub fn move_local_base64_assets(
    state: State<'_, BackendState>,
    command: MoveLocalBase64AssetsCommand,
) -> CommandResult<u64> {
    state
        .local_base64_assets
        .move_assets(&command.asset_ids, command.group_id.as_deref())
        .command()
}

/// 删除本地 Base64 素材：移除 `.b64` 正文、解码缓存与 SQLite 行，不可恢复。
#[tauri::command]
pub fn delete_local_base64_asset(
    state: State<'_, BackendState>,
    command: DeleteLocalBase64AssetCommand,
) -> CommandResult<String> {
    state
        .local_base64_assets
        .delete_asset(&command.id)
        .map(|_| command.id)
        .command()
}

/// 本地素材预览续签：按素材身份重新签发对象存储只读地址，供画布节点恢复过期签名。
#[tauri::command]
pub fn refresh_local_asset_media(
    state: State<'_, BackendState>,
    command: RefreshLocalAssetMediaCommand,
) -> CommandResult<String> {
    let started_at = std::time::Instant::now();
    let staging_job_id = command.staging_job_id.clone();
    match state.staging.refresh_local_asset_media(command) {
        Ok(url) => {
            info!(
                "[staging] refresh_local_asset_media 命令成功: stagingJobId={staging_job_id}, 耗时 {}ms",
                started_at.elapsed().as_millis()
            );
            Ok(url)
        }
        Err(error) => {
            let payload = error.payload();
            error!(
                "[staging] refresh_local_asset_media 命令失败: stagingJobId={staging_job_id}, 耗时 {}ms, 错误类型={}, 错误: {}",
                started_at.elapsed().as_millis(),
                payload.kind,
                payload.message
            );
            Err(payload)
        }
    }
}

/// 过期暂存对象地址续签：素材库把导入时的租约地址当预览地址回放，租约一小时后必失效，
/// 这里按同一对象键重新签发，供画布节点与素材清单恢复预览。
#[tauri::command]
pub fn refresh_staging_object_url(
    state: State<'_, BackendState>,
    command: RefreshStagingObjectCommand,
) -> CommandResult<String> {
    state.staging.refresh_staging_object_url(command).command()
}

/// 按云端素材身份找回导入时的本机原件。没有记录或文件已不在时返回 null。
#[tauri::command]
pub fn resolve_imported_asset_source(
    state: State<'_, BackendState>,
    asset_id: String,
    provider_connection_id: Option<String>,
) -> CommandResult<Option<ImportedAssetSource>> {
    let started_at = std::time::Instant::now();
    match state.staging.imported_asset_source(&asset_id, provider_connection_id.as_deref()) {
        Ok(source) => {
            info!(
                "[staging] resolve_imported_asset_source 命令成功: assetId={}, 找到原件={}, 耗时 {}ms",
                asset_id.trim(),
                source.is_some(),
                started_at.elapsed().as_millis()
            );
            Ok(source)
        }
        Err(error) => {
            let payload = error.payload();
            error!(
                "[staging] resolve_imported_asset_source 命令失败: assetId={}, 耗时 {}ms, 错误类型={}, 错误: {}",
                asset_id.trim(),
                started_at.elapsed().as_millis(),
                payload.kind,
                payload.message
            );
            Err(payload)
        }
    }
}

/// 列出产物上传到云端素材库的入库记录：应用重启后前端据此重建
/// `jobId → 产物节点` 映射并恢复在途上传行，不必让用户重传一次。
#[tauri::command]
pub fn list_asset_import_outputs(
    state: State<'_, BackendState>,
) -> CommandResult<Vec<AssetImportOutputRecord>> {
    let started_at = std::time::Instant::now();
    match state.staging.list_asset_import_outputs() {
        Ok(records) => {
            info!(
                "[staging] list_asset_import_outputs 命令成功: 恢复候选 {} 条, 耗时 {}ms",
                records.len(),
                started_at.elapsed().as_millis()
            );
            Ok(records)
        }
        Err(error) => {
            let payload = error.payload();
            error!(
                "[staging] list_asset_import_outputs 命令失败: 耗时 {}ms, 错误类型={}, 错误: {}",
                started_at.elapsed().as_millis(),
                payload.kind,
                payload.message
            );
            Err(payload)
        }
    }
}

#[tauri::command]
pub fn get_staging_job(
    state: State<'_, BackendState>,
    job_id: String,
) -> CommandResult<StagingJobRecord> {
    let started_at = std::time::Instant::now();
    // 前端进度轮询会每秒调用本命令，常规路径降级为 debug 避免刷屏；失败仍以 error 记录。
    debug!("[staging] get_staging_job 命令开始: jobId={job_id}");
    match state.storage.get_staging_job(&job_id) {
        Ok(job) => {
            debug!(
                "[staging] get_staging_job 命令成功: jobId={}, 状态={}, 已上传 {}/{} 字节, purpose={}, 耗时 {}ms",
                job_id,
                job.status.as_str(),
                job.bytes_uploaded,
                job.bytes_total
                    .map(|total| total.to_string())
                    .unwrap_or_else(|| "未知".to_string()),
                job.purpose,
                started_at.elapsed().as_millis()
            );
            Ok(job)
        }
        Err(not_found) => {
            let payload = not_found.payload();
            error!(
                "[staging] get_staging_job 命令失败: jobId={}, 耗时 {}ms, 错误类型={}, 错误: {}",
                job_id,
                started_at.elapsed().as_millis(),
                payload.kind,
                payload.message
            );
            Err(payload)
        }
    }
}

#[tauri::command]
pub async fn verify_local_result(
    state: State<'_, BackendState>,
    task_id: String,
    result_index: u32,
) -> CommandResult<GenerationResultRecord> {
    let local_results = state.local_results.clone();
    local_results
        .verify_local_result(&task_id, result_index)
        .await
        .command()
}

#[tauri::command]
pub fn backend_health(state: State<'_, BackendState>) -> CommandResult<Value> {
    let providers = state.storage.list_provider_connections().command()?;
    let models = state.storage.list_model_definitions().command()?;
    Ok(json!({
        "database": "ready",
        "providerConnectionCount": providers.len(),
        "modelDefinitionCount": models.len(),
        "timestamp": now_ms()
    }))
}

fn validate_provider_command(
    command: &UpsertProviderConnectionCommand,
) -> Result<(), BackendError> {
    if command.id.trim().is_empty()
        || command.display_name.trim().is_empty()
        || command.adapter_id.trim().is_empty()
        || command.base_url.trim().is_empty()
    {
        return Err(BackendError::validation(
            "provider connection requires id, display name, adapter id, and base URL",
            json!({ "command": command }),
        ));
    }
    if !super::provider_adapter::is_supported_adapter_id(&command.adapter_id) {
        return Err(BackendError::validation(
            "provider adapter is not supported",
            json!({
                "adapterId": command.adapter_id,
                "supported": super::provider_adapter::SUPPORTED_ADAPTER_IDS,
            }),
        ));
    }
    let url = url::Url::parse(&command.base_url)?;
    if !matches!(url.scheme(), "http" | "https") || url.host_str().is_none() {
        return Err(BackendError::validation(
            "provider base URL must be an absolute HTTP or HTTPS URL",
            json!({ "baseUrl": command.base_url }),
        ));
    }
    if !url.username().is_empty()
        || url.password().is_some()
        || url.query().is_some()
        || url.fragment().is_some()
    {
        return Err(BackendError::validation(
            "provider base URL must not contain credentials, query parameters, or a fragment",
            json!({ "baseUrl": command.base_url }),
        ));
    }
    ProviderAdapterKind::require(&command.adapter_id)?
        .normalize_base_url(command.base_url.clone())?;
    Ok(())
}

// ---------- 网络爆款视频下载（内置 yt-dlp 引擎） ----------

#[tauri::command]
pub fn get_video_downloader_engine(
    state: State<'_, BackendState>,
) -> CommandResult<VideoDownloaderEngineStatus> {
    Ok(state.downloader.engine_status())
}

#[tauri::command]
pub async fn install_video_downloader_engine(
    state: State<'_, BackendState>,
) -> CommandResult<VideoDownloaderEngineStatus> {
    Ok(state.downloader.install_engine().await)
}

#[tauri::command]
pub async fn update_video_downloader_engine(
    state: State<'_, BackendState>,
) -> CommandResult<VideoDownloaderEngineStatus> {
    Ok(state.downloader.update_engine().await)
}

#[tauri::command]
pub fn import_downloader_cookies(
    state: State<'_, BackendState>,
    source_path: String,
) -> CommandResult<VideoDownloaderEngineStatus> {
    state
        .downloader
        .import_cookies(Path::new(&source_path))
        .command()
}

#[tauri::command]
pub fn clear_downloader_cookies(
    state: State<'_, BackendState>,
) -> CommandResult<VideoDownloaderEngineStatus> {
    state.downloader.clear_cookies().command()
}

#[tauri::command]
pub fn set_downloader_cookie_browser(
    state: State<'_, BackendState>,
    browser: Option<VideoCookieBrowser>,
) -> CommandResult<VideoDownloaderEngineStatus> {
    state.downloader.set_cookie_browser(browser).command()
}

#[tauri::command]
pub fn start_video_download(
    state: State<'_, BackendState>,
    command: StartVideoDownloadCommand,
) -> CommandResult<VideoDownloadJobRecord> {
    state.downloader.start_download(&command.url).command()
}

#[tauri::command]
pub fn get_video_download_job(
    state: State<'_, BackendState>,
    job_id: String,
) -> CommandResult<VideoDownloadJobRecord> {
    state.downloader.get_job(&job_id).command()
}

#[tauri::command]
pub fn cancel_video_download(
    state: State<'_, BackendState>,
    job_id: String,
) -> CommandResult<VideoDownloadJobRecord> {
    state.downloader.cancel_job(&job_id).command()
}

// ---------- 画布视频合成（内置 FFmpeg 引擎） ----------

#[tauri::command]
pub fn list_speech_voices(
    state: State<'_, BackendState>,
    command: ListSpeechVoicesCommand,
) -> CommandResult<Vec<SpeechVoice>> {
    speech::list_voices(&state.storage, &state.providers, command).command()
}

#[tauri::command]
pub async fn get_speech_request_status(
    app: AppHandle,
    state: State<'_, BackendState>,
    command: GetSpeechRequestStatusCommand,
) -> CommandResult<SpeechRequestStatus> {
    let downloads = app
        .path()
        .download_dir()
        .map_err(BackendError::from)
        .command()?;
    speech::get_request_status(&state.composer, &downloads, command)
        .await
        .command()
}

#[tauri::command]
pub async fn synthesize_speech(
    app: AppHandle,
    state: State<'_, BackendState>,
    command: SynthesizeSpeechCommand,
) -> CommandResult<SynthesizedSpeech> {
    let downloads = app
        .path()
        .download_dir()
        .map_err(BackendError::from)
        .command()?;
    speech::synthesize(
        &state.storage,
        &state.providers,
        &state.composer,
        &downloads,
        command,
    )
    .await
    .command()
}

#[tauri::command]
pub async fn compose_dubbed_video(
    app: AppHandle,
    state: State<'_, BackendState>,
    command: ComposeDubbedVideoCommand,
) -> CommandResult<DubbedVideo> {
    let downloads = app
        .path()
        .download_dir()
        .map_err(BackendError::from)
        .command()?;
    speech::compose_dubbed_video(&state.composer, &downloads, command)
        .await
        .command()
}

// ---------- 画布视频抽帧（复用内置 FFmpeg 引擎） ----------

#[tauri::command]
pub async fn start_video_frame_extraction(
    state: State<'_, BackendState>,
    command: StartVideoFrameExtractionCommand,
) -> CommandResult<VideoFrameExtractionJobRecord> {
    let service = state.frame_extractor.clone();
    tokio::task::spawn_blocking(move || {
        service.start_extraction_with_request_id(
            &command.video_path,
            command.timestamps,
            command.percentages,
            command.request_id,
        )
    })
    .await
    .map_err(|error| BackendError::Conflict(format!("抽帧任务启动失败：{error}")))
    .and_then(|result| result)
    .command()
}

#[tauri::command]
pub fn get_video_frame_extraction_job(
    state: State<'_, BackendState>,
    job_id: String,
) -> CommandResult<VideoFrameExtractionJobRecord> {
    state.frame_extractor.get_job(&job_id).command()
}

#[tauri::command]
pub fn cancel_video_frame_extraction(
    state: State<'_, BackendState>,
    job_id: String,
) -> CommandResult<VideoFrameExtractionJobRecord> {
    state.frame_extractor.cancel_job(&job_id).command()
}

#[tauri::command]
pub async fn retry_video_frame_extraction(
    state: State<'_, BackendState>,
    job_id: String,
) -> CommandResult<VideoFrameExtractionJobRecord> {
    let service = state.frame_extractor.clone();
    tokio::task::spawn_blocking(move || service.retry_job(&job_id))
        .await
        .map_err(|error| BackendError::Conflict(format!("抽帧任务恢复失败：{error}")))
        .and_then(|result| result)
        .command()
}

#[tauri::command]
pub async fn probe_video_preparation(
    state: State<'_, BackendState>,
    source: super::types::MediaReferenceTarget,
) -> CommandResult<VideoPreparationProbe> {
    state.video_preparation.probe(source).await.command()
}

#[tauri::command]
pub async fn start_video_preparation(
    state: State<'_, BackendState>,
    command: StartVideoPreparationCommand,
) -> CommandResult<VideoPreparationJobRecord> {
    state.video_preparation.start(command).await.command()
}

#[tauri::command]
pub async fn start_video_frame_crop(
    state: State<'_, BackendState>,
    command: StartVideoPreparationCommand,
) -> CommandResult<VideoPreparationJobRecord> {
    if command.crop.is_none() {
        return Err(BackendError::validation("请先选择要保留的画面范围。", Value::Null)).command();
    }
    state.video_preparation.start(command).await.command()
}

#[tauri::command]
pub fn get_video_preparation_job(
    state: State<'_, BackendState>,
    job_id: String,
) -> CommandResult<VideoPreparationJobRecord> {
    state
        .video_preparation
        .get(&job_id)
        .and_then(|record| {
            record.ok_or_else(|| BackendError::NotFound(format!("视频准备任务不存在：{job_id}")))
        })
        .command()
}

#[tauri::command]
pub fn list_video_preparation_jobs(
    state: State<'_, BackendState>,
) -> CommandResult<Vec<VideoPreparationJobRecord>> {
    state.video_preparation.list().command()
}

#[tauri::command]
pub fn retry_video_preparation_job(
    state: State<'_, BackendState>,
    job_id: String,
) -> CommandResult<VideoPreparationJobRecord> {
    state.video_preparation.retry(&job_id).command()
}

#[tauri::command]
pub fn cancel_video_preparation_job(
    state: State<'_, BackendState>,
    job_id: String,
) -> CommandResult<VideoPreparationJobRecord> {
    state.video_preparation.cancel(&job_id).command()
}

#[tauri::command]
pub fn rename_video_preparation_output(
    state: State<'_, BackendState>,
    job_id: String,
    name: String,
) -> CommandResult<VideoPreparationJobRecord> {
    state
        .video_preparation
        .rename_output(&job_id, &name)
        .command()
}
