//! Optional generation preflight backed by the existing user-owned asset library.
//! Imports reuse its durable content/scope receipts; this module never submits a generation.
use serde::{Deserialize, Serialize};
use serde_json::json;
use std::time::Duration;

use super::{
    BackendState,
    error::{BackendError, BackendResult},
    material_transfer,
    types::{
        CloudAssetIdentity, CloudAssetStatus, ExistingMaterialSource, ExistingMaterialSourceKind,
        ImportLocalBase64AssetCommand, MaterialLibraryDestination, MediaReferenceTarget, MediaType,
        ObserveAssetStatusCommand, SaveExistingAssetCommand,
    },
};

#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct VerifyGenerationMaterialCommand {
    pub target: MediaReferenceTarget,
    pub display_name: String,
    /// Used only when a local material needs to enter the cloud library.
    pub provider_connection_id: Option<String>,
    pub generation_provider_connection_id: Option<String>,
    pub generation_model_definition_id: Option<String>,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct VerifiedGenerationMaterial {
    pub target: MediaReferenceTarget,
    pub reused: bool,
}

async fn wait_ready(state: &BackendState, provider_id: &str, asset_id: &str, media_type: MediaType) -> BackendResult<String> {
    let deadline = tokio::time::Instant::now() + Duration::from_secs(300);
    loop {
        let observation = state
            .assets
            .observe_asset_status(ObserveAssetStatusCommand {
                provider_connection_id: provider_id.to_string(),
                id: asset_id.to_string(),
            })
            .await?;
        if observation.missing {
            return Err(BackendError::validation(
                "素材库中已没有这份素材，请重新入库或更换参考素材。",
                json!({ "assetId": asset_id, "missing": true }),
            ));
        }
        match observation.status {
            CloudAssetStatus::Ready => return Ok(state.assets.material_transfer_record(
                CloudAssetIdentity { provider_connection_id: provider_id.to_string(), asset_id: asset_id.to_string() },
                media_type,
            ).await?.id),
            CloudAssetStatus::Failed | CloudAssetStatus::Deleted => {
                return Err(BackendError::protocol(
                    observation.failure_reason.unwrap_or_else(|| {
                        "素材审核未通过，请在素材库检查审核原因或更换素材。".into()
                    }),
                    json!({ "assetId": asset_id, "status": observation.raw_status }),
                ));
            }
            _ => {}
        }
        if tokio::time::Instant::now() >= deadline {
            return Err(BackendError::protocol(
                "素材仍在审核，本次没有提交生成。请在素材库查看原素材的审核状态，完成后再生成。",
                json!({ "assetId": asset_id, "providerConnectionId": provider_id, "status": observation.raw_status }),
            ));
        }
        tokio::time::sleep(Duration::from_secs(2)).await;
    }
}

/// `wait_ready` 在素材对当前凭据作用域不可见时抛出的校验错误（missing=true）。
fn cloud_asset_missing(error: &BackendError) -> bool {
    matches!(error, BackendError::Validation { details, .. }
        if details.get("missing").and_then(serde_json::Value::as_bool) == Some(true))
}

/// 自动校验的入库目标：生成模型绑定实际使用的素材库账号（凭据作用域）。
///
/// 素材库按令牌隔离；只有入库到生成模型真正会用的那把密钥下，复查才能通过，
/// 后续生成也才能通过 `asset://` 引用同一份素材。连接不提供云端素材库或调用方
/// 未带生成信息时返回 `None`，沿用所选的校验素材库。
fn generation_asset_account(
    state: &BackendState,
    command: &VerifyGenerationMaterialCommand,
) -> BackendResult<Option<String>> {
    let (Some(provider_id), Some(model_id)) = (
        command
            .generation_provider_connection_id
            .as_deref()
            .map(str::trim)
            .filter(|value| !value.is_empty()),
        command
            .generation_model_definition_id
            .as_deref()
            .map(str::trim)
            .filter(|value| !value.is_empty()),
    ) else {
        return Ok(None);
    };
    state
        .providers
        .generation_asset_account_id(provider_id, model_id)
}

async fn verified(
    state: &BackendState,
    command: &VerifyGenerationMaterialCommand,
    target: MediaReferenceTarget,
    reused: bool,
) -> BackendResult<VerifiedGenerationMaterial> {
    if let (Some(provider_id), Some(model_id), MediaReferenceTarget::Asset { provider_connection_id, asset_id, media_type, .. }) = (
        command.generation_provider_connection_id.as_deref(),
        command.generation_model_definition_id.as_deref(),
        &target,
    ) {
        let binding = state.storage.get_binding(provider_id, model_id)?;
        let remote_model = binding.remote_model_id.as_deref().unwrap_or(model_id);
        if super::model_schema::is_domestic_seedance_reference_model(remote_model) {
            let provider = state.storage.get_provider_connection(provider_id)?;
            if provider.adapter_id == super::provider_adapter::ARK_ADAPTER_ID {
                // 身份里的连接 ID 可能是带凭据槽位的素材库账号，比较供应商连接本身。
                if super::provider::asset_account_provider_id(provider_connection_id) != provider_id {
                    return Err(BackendError::validation(
                        "方舟审核素材需使用同一方舟连接生成，请选择同一连接的素材库。",
                        json!({ "assetId": asset_id }),
                    ));
                }
            } else {
                let response = state.providers.generation_asset_get(provider_id, model_id, asset_id).await?;
                super::asset_library::verified_generation_asset_id(&response, provider_id, asset_id, *media_type)?;
            }
        }
    }
    Ok(VerifiedGenerationMaterial { target, reused })
}

pub async fn verify(
    state: &BackendState,
    command: VerifyGenerationMaterialCommand,
) -> BackendResult<VerifiedGenerationMaterial> {
    let media_type = command.target.media_type();
    if media_type == MediaType::Text || matches!(&command.target, MediaReferenceTarget::Url { .. })
    {
        return Err(BackendError::validation(
            "文档和网页不属于素材库合规审核的媒体。",
            json!({ "target": command.target }),
        ));
    }
    let generation_account = generation_asset_account(state, &command)?;
    let selected_provider = command
        .provider_connection_id
        .as_deref()
        .map(str::trim)
        .filter(|value| !value.is_empty())
        .map(str::to_string);
    let mut canvas_node_key = None;
    let source = match &command.target {
        MediaReferenceTarget::Asset {
            provider_connection_id,
            asset_id,
            canvas_node_key: node_key,
            ..
        } => {
            canvas_node_key = node_key.clone();
            if let Some(account) = generation_account.as_deref() {
                // 1. 素材已在生成令牌作用域：直接复验，不重复上传。
                match wait_ready(state, account, asset_id, media_type).await {
                    Ok(asset_id) => {
                        return verified(state, &command, MediaReferenceTarget::Asset {
                            provider_connection_id: account.to_string(),
                            asset_id,
                            media_type,
                            canvas_node_key: node_key.clone(),
                        }, true).await;
                    }
                    Err(error) if !cloud_asset_missing(&error) => return Err(error),
                    Err(_) => {}
                }
            } else if selected_provider.as_deref().is_none_or(|selected| selected == provider_connection_id) {
                // 无法解析生成凭据作用域（例如连接不提供云端素材库）时保持原行为：
                // 所选的校验素材库就是素材归属时直接复验。
                match wait_ready(state, provider_connection_id, asset_id, media_type).await {
                    Ok(asset_id) => {
                        return verified(state, &command, MediaReferenceTarget::Asset {
                            provider_connection_id: provider_connection_id.clone(),
                            asset_id,
                            media_type,
                            canvas_node_key: node_key.clone(),
                        }, true).await;
                    }
                    Err(error) if !cloud_asset_missing(&error) => return Err(error),
                    Err(_) => {}
                }
            }
            // 2. 读取原素材库里的素材（仍在审核则等待）；后续会复制进生成令牌作用域。
            let source_asset_id = match wait_ready(state, provider_connection_id, asset_id, media_type).await {
                Ok(asset_id) => asset_id,
                Err(error) if cloud_asset_missing(&error) => asset_id.clone(),
                Err(error) => return Err(error),
            };
            ExistingMaterialSource {
                kind: ExistingMaterialSourceKind::Cloud,
                asset_id: source_asset_id,
                provider_connection_id: Some(provider_connection_id.clone()),
                media_type,
            }
        }
        MediaReferenceTarget::LocalBase64Asset { asset_id, canvas_node_key: node_key, .. } => {
            canvas_node_key = node_key.clone();
            ExistingMaterialSource {
                kind: ExistingMaterialSourceKind::LocalBase64,
                asset_id: asset_id.clone(),
                provider_connection_id: None,
                media_type,
            }
        }
        MediaReferenceTarget::LocalAsset { staging_job_id, canvas_node_key: node_key, .. } => {
            canvas_node_key = node_key.clone();
            ExistingMaterialSource {
                kind: ExistingMaterialSourceKind::ObjectStorage,
                asset_id: staging_job_id.clone(),
                provider_connection_id: None,
                media_type,
            }
        }
        MediaReferenceTarget::LocalFile { path, canvas_node_key: node_key, .. } => {
            canvas_node_key = node_key.clone();
            local_source(state, path.clone(), &command.display_name, media_type).await?
        }
        MediaReferenceTarget::LocalResult {
            generation_task_id,
            result_index,
            canvas_node_key: node_key,
            ..
        } => {
            canvas_node_key = node_key.clone();
            let record = state
                .storage
                .get_result(generation_task_id, *result_index)?;
            if record.media_type != media_type {
                return Err(BackendError::validation(
                    "产物类型与所选素材身份不一致，请重新选择。",
                    json!({ "taskId": generation_task_id, "resultIndex": result_index }),
                ));
            }
            let path = record.final_path.ok_or_else(|| {
                BackendError::validation(
                    "参考产物还没有保存完成。请等保存完成后再生成。",
                    json!({ "taskId": generation_task_id, "resultIndex": result_index }),
                )
            })?;
            local_source(state, path, &command.display_name, media_type).await?
        }
        _ => unreachable!(),
    };
    // 校验入库落在生成模型绑定的令牌作用域；只有解析不到时才退回所选校验素材库。
    let target_account = generation_account.or(selected_provider).ok_or_else(|| {
        BackendError::validation(
            "自动校验素材需要云端素材库连接。请在视频参数中选择可用素材库，或关闭自动校验素材。",
            json!({}),
        )
    })?;
    let result = material_transfer::save_existing_asset(
        &state.assets,
        &state.staging,
        &state.local_base64_assets,
        &state.storage,
        &state.material_transfer_root,
        SaveExistingAssetCommand {
            source,
            destination: MaterialLibraryDestination::Cloud,
            target_provider_connection_id: Some(target_account.clone()),
            group_id: None,
            name: Some(command.display_name.clone()),
        },
    )
    .await?;
    let asset_id = wait_ready(state, &target_account, &result.asset_id, media_type).await?;
    verified(state, &command, MediaReferenceTarget::Asset {
            provider_connection_id: target_account,
            asset_id,
            media_type,
            canvas_node_key,
        }, result.reused).await
}

async fn local_source(
    state: &BackendState,
    path: String,
    name: &str,
    media_type: MediaType,
) -> BackendResult<ExistingMaterialSource> {
    let library = state.local_base64_assets.clone();
    let name = name.to_string();
    let record = tauri::async_runtime::spawn_blocking(move || {
        library.import(ImportLocalBase64AssetCommand {
            local_path: path,
            name: Some(name),
            group_id: None,
        })
    })
    .await
    .map_err(|error| BackendError::Conflict(format!("素材入库线程退出：{error}")))??;
    if record.media_type != media_type {
        return Err(BackendError::validation(
            "文件实际类型与参考素材身份不一致，请重新选择。",
            json!({ "expected": media_type, "actual": record.media_type }),
        ));
    }
    Ok(ExistingMaterialSource {
        kind: ExistingMaterialSourceKind::LocalBase64,
        asset_id: record.id,
        provider_connection_id: None,
        media_type,
    })
}
