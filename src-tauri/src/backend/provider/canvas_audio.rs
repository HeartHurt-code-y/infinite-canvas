use std::sync::LazyLock;

use serde::{Deserialize, Serialize};
use tauri::State;

use super::*;
use crate::backend::{BackendState, error::{CommandResult, IntoCommandResult}};

pub(super) const MUREKA_PROFILE: &str = "moyu_mureka_song_v1";
const ATLAS_MUSIC_PROFILE: &str = "atlascloud_music_v1";
pub(crate) const ATLAS_SEED_AUDIO_PROFILE: &str = "atlascloud_seed_audio_v1";
const MOYU_VOICE_DESIGN: &str = "moyu_minimax_voice_design_v1";
pub(super) const MOYU_SEED_SFX: &str = "moyu_seed_audio_sfx_v1";
pub(super) const MOYU_SEED_SFX_MODEL: &str = "moyu-seed-audio-sfx";
pub(super) const SEED_AUDIO_MODEL: &str = "seed-audio-1.0";
const ELEVEN_VOICES: &str = "/v2/voices";
const ELEVEN_DESIGN: &str = "elevenlabs_voice_design_v1";

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct AudioContract {
    pub tool: String,
    pub profile: String,
    pub adapter: String,
    pub name: String,
    pub path: String,
    pub observe_path: Option<String>,
    pub music_input: Option<String>,
}

static CONTRACTS: LazyLock<BTreeMap<String, AudioContract>> = LazyLock::new(|| {
    serde_json::from_str(include_str!("../../../../shared/canvas-audio-models.json"))
        .expect("canvas audio model contracts are valid")
});

pub(crate) fn contract(model: &str) -> Option<&'static AudioContract> {
    CONTRACTS.get(model)
}

pub(crate) fn supports_contract(adapter: &str, base_url: &str, contract: &AudioContract) -> bool {
    if adapter != contract.adapter {
        return false;
    }
    if !matches!(contract.profile.as_str(), MOYU_VOICE_DESIGN | MOYU_SEED_SFX) {
        return true;
    }
    Url::parse(base_url).is_ok_and(|url| {
        url.scheme() == "https" && matches!(url.host_str(), Some("moyu.cn" | "www.moyu.cn" | "moyu.info" | "www.moyu.info"))
    })
}

pub(super) fn configured_models(
    provider_id: &str,
    adapter: &str,
    base_url: &str,
    token_group: Option<&str>,
) -> Vec<RemoteModelOption> {
    CONTRACTS.iter().filter(|(_, contract)| {
        supports_contract(adapter, base_url, contract) &&
            (adapter != provider_adapter::MOYU_ADAPTER_ID || matches!(contract.profile.as_str(), MOYU_VOICE_DESIGN | MOYU_SEED_SFX))
    })
        .map(|(model, contract)| RemoteModelOption {
            id: model.clone(),
            model_definition_id: provider_scoped_model_definition_id(provider_id, model),
            display_name: contract.name.clone(),
            owned_by: Some(match contract.profile.as_str() {
                MOYU_SEED_SFX | ATLAS_SEED_AUDIO_PROFILE => "豆包",
                MOYU_VOICE_DESIGN | ATLAS_MUSIC_PROFILE => "MiniMax",
                _ => "ElevenLabs",
            }.into()),
            enabled: false,
            available_operations: vec![GenerationOperation::SpeechGeneration],
            operation_schema: default_model_schema(model, &[GenerationOperation::SpeechGeneration]),
            token_group: token_group.map(ToOwned::to_owned),
        }).collect()
}

pub(crate) fn is_remote_audio_identity(adapter: &str, model: Option<&str>) -> bool {
    model.and_then(contract).is_some_and(|contract| contract.adapter == adapter && contract.observe_path.is_some())
}

pub(crate) fn is_remote_audio_task(task: &TaskExecutionRecord) -> bool {
    task.operation == GenerationOperation::SpeechGeneration &&
        is_remote_audio_identity(&task.adapter_id_snapshot, task.remote_model_id_snapshot.as_deref())
}

pub(crate) fn audio_submission_id(task: &TaskExecutionRecord, payload: &str) -> Option<String> {
    let contract = task.remote_model_id_snapshot.as_deref().and_then(contract)?;
    let payload: Value = serde_json::from_str(payload).ok()?;
    let id = if matches!(contract.profile.as_str(), ATLAS_MUSIC_PROFILE | ATLAS_SEED_AUDIO_PROFILE) {
        optional_text(&payload["data"], "id").or_else(|| optional_text(&payload, "id"))
    } else {
        optional_text(&payload, "id")
    };
    id
        .filter(|id| id.chars().all(|ch| ch.is_ascii_alphanumeric() || ch == '-' || ch == '_'))
        .map(ToOwned::to_owned)
}

fn plain_text(resolved: &ResolvedGeneration) -> String {
    resolved.content.iter().filter_map(|item| match item {
        CompiledContentItem::Text(text) => Some(text.as_str()),
        CompiledContentItem::Media { .. } => None,
    }).collect::<String>().trim().to_string()
}

fn optional_text<'a>(body: &'a Value, key: &str) -> Option<&'a str> {
    body.get(key).and_then(Value::as_str).map(str::trim).filter(|text| !text.is_empty())
}

pub(super) fn style_words(params: &Value, key: &str) -> Vec<String> {
    params.get(key).and_then(Value::as_array).into_iter().flatten()
        .filter_map(Value::as_str).map(str::trim).filter(|word| !word.is_empty())
        .map(ToOwned::to_owned).collect()
}

pub(super) fn seed_prompt(text: &str, parameters: &Value) -> String {
    let mut direction = Vec::new();
    if let Some(language) = optional_text(parameters, "audio_language_label") {
        direction.push(format!("使用{language}"));
    }
    match optional_text(parameters, "audio_expression") {
        Some("calm") => direction.push("语气平静克制".into()),
        Some("rich") => direction.push("表现力丰富，随文本自然起伏".into()),
        _ => {}
    }
    let voices = style_words(parameters, "audio_voice_directions");
    if !voices.is_empty() { direction.push(format!("音色：{}", voices.join("；"))); }
    if direction.is_empty() { text.into() } else { format!("{}：{text}", direction.join("，")) }
}

pub(super) fn audio_observe_path(task: &TaskExecutionRecord, task_id: &str) -> BackendResult<String> {
    task.remote_model_id_snapshot.as_deref().and_then(contract)
        .and_then(|contract| contract.observe_path.as_deref())
        .map(|template| render_observe_template(template, task_id))
        .ok_or_else(|| BackendError::validation("异步音频任务缺少轮询路径", json!({ "taskId": task.id })))
}

pub(super) fn audio_observation(task: &TaskExecutionRecord, response: &CapturedHttpResponse) -> BackendResult<GenerationObservation> {
    require_success(response)?;
    let payload: Value = serde_json::from_str(&response.body)?;
    if task.adapter_id_snapshot == provider_adapter::ATLASCLOUD_ADAPTER_ID {
        let data = payload.get("data").filter(|data| data.is_object()).unwrap_or(&payload);
        let status = optional_text(data, "status")
            .ok_or_else(|| BackendError::protocol("Atlas Cloud 音频查询缺少任务状态", payload.clone()))?;
        return Ok(GenerationObservation {
            remote_status: status.into(),
            progress: None,
            video_url: None,
            audio_url: data.pointer("/outputs/0").and_then(Value::as_str).filter(|link| is_https(link)).map(ToOwned::to_owned),
            text_content: None,
            images: vec![],
            failure: optional_text(data, "error").map(|message| json!({ "message": message })),
        });
    }
    if payload.get("code").and_then(Value::as_str) != Some("success") {
        return Err(BackendError::protocol("Mureka 查询没有返回任务状态", payload));
    }
    let data = &payload["data"];
    let status = optional_text(data, "status").ok_or_else(|| {
        BackendError::protocol("Mureka 查询缺少任务状态", payload.clone())
    })?;
    let audio_url = optional_text(data, "result_url")
        .or_else(|| data.pointer("/data/choices/0/url").and_then(Value::as_str))
        .filter(|link| is_https(link))
        .map(ToOwned::to_owned);
    let progress = optional_text(data, "progress")
        .and_then(|text| text.trim_end_matches('%').parse::<f64>().ok());
    Ok(GenerationObservation {
        remote_status: status.to_string(),
        progress,
        video_url: None,
        audio_url,
        text_content: None,
        images: vec![],
        failure: optional_text(data, "fail_reason").map(|message| json!({ "message": message })),
    })
}

fn is_https(link: &str) -> bool {
    Url::parse(link).is_ok_and(|url| url.scheme() == "https")
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct CanvasProviderVoice {
    id: String,
    name: String,
    description: Option<String>,
    preview_url: Option<String>,
    category: Option<String>,
}

#[tauri::command]
pub async fn list_canvas_provider_voices(
    state: State<'_, BackendState>,
    provider_connection_id: String,
    model_definition_id: String,
) -> CommandResult<Vec<CanvasProviderVoice>> {
    async {
        let binding = state.storage.get_binding(&provider_connection_id, &model_definition_id)?;
        let context = state.providers.resolve_token_group(&provider_connection_id, binding.token_group.as_deref())?;
        state.providers.eleven_voices(&context, 100).await
    }.await.command()
}

impl ProviderRuntime {
    async fn eleven_voices(&self, context: &ResolvedProviderContext, page_size: u32) -> BackendResult<Vec<CanvasProviderVoice>> {
        if context.adapter_id != provider_adapter::ELEVENLABS_ADAPTER_ID ||
            context.base_url != provider_adapter::ELEVENLABS_BASE_URL {
            return Err(BackendError::validation("请选择 ElevenLabs 连接读取音色库", json!({})));
        }
        let url = endpoint(&context.base_url, ELEVEN_VOICES)?;
        let request = self.client().get(url)
            .header("xi-api-key", &context.api_key)
            .query(&[("page_size", page_size)]);
        let response = self.http.send(request).await?;
        let status = response.status().as_u16();
        let bytes = collect_capped(response, 4 * 1024 * 1024, "音色列表响应过大").await?;
        let value: Value = serde_json::from_slice(&bytes)?;
        if !(200..300).contains(&status) {
            return Err(eleven_error(status, &value));
        }
        let voices = value["voices"].as_array().ok_or_else(|| BackendError::protocol("ElevenLabs 音色目录缺少 voices", json!({})))?;
        Ok(voices.iter().filter_map(|item| Some(CanvasProviderVoice {
            id: optional_text(item, "voice_id")?.to_owned(),
            name: optional_text(item, "name")?.to_owned(),
            description: optional_text(item, "description").map(ToOwned::to_owned),
            preview_url: optional_text(item, "preview_url")
                .filter(|url| Url::parse(url).is_ok_and(|url| url.scheme() == "https")).map(ToOwned::to_owned),
            category: optional_text(item, "category").map(ToOwned::to_owned),
        })).collect())
    }

    pub(super) async fn submit_canvas_audio(
        &self,
        task: &TaskExecutionRecord,
        attempt_id: &str,
        context: &ResolvedProviderContext,
        resolved: &ResolvedGeneration,
        contract: &AudioContract,
        model: &str,
    ) -> BackendResult<(GenerationSubmission, CapturedHttpResponse)> {
        if !supports_contract(&context.adapter_id, &context.base_url, contract) ||
            resolved.operation_schema.get("requestProfileId").and_then(Value::as_str) != Some(contract.profile.as_str()) ||
            (context.adapter_id == provider_adapter::ELEVENLABS_ADAPTER_ID &&
                context.base_url != provider_adapter::ELEVENLABS_BASE_URL) {
            return Err(BackendError::validation("音频模型与连接契约不匹配，请重新拉取并绑定模型。", json!({ "model": model })));
        }
        let params = &resolved.parameters;
        if optional_text(params, "audio_tool").is_some_and(|tool| tool != contract.tool) {
            return Err(BackendError::validation("当前模型不支持所选音频模式，请重新选择模型。", json!({ "model": model })));
        }
        if contract.profile != ATLAS_SEED_AUDIO_PROFILE && !resolved.audios.is_empty() {
            return Err(BackendError::validation("此模型无法接收画布中的参考音频，请移除参考或切换模型。", json!({ "model": model })));
        }
        let text = plain_text(resolved);
        if text.is_empty() {
            return Err(BackendError::validation("请填写音频生成内容。", json!({})));
        }
        if contract.tool == "voiceDesign" && !(20..=1000).contains(&text.chars().count()) {
            return Err(BackendError::validation("请填写 20～1000 字的音色描述。", json!({})));
        }
        if let Some(input) = optional_text(params, "music_input")
            && contract.music_input.as_deref().is_some_and(|supported| supported != input) {
            let message = if input == "instrumental" {
                "此模型需要歌词。请选择支持纯乐器的模型。"
            } else {
                "此模型用于纯配乐。请选择支持歌词创作的模型。"
            };
            return Err(BackendError::validation(message, json!({ "model": model })));
        }
        let mut styles = style_words(params, "music_styles");
        if let Some(style) = optional_text(params, "music_style") { styles.push(style.to_string()); }
        if contract.profile == MUREKA_PROFILE {
            let mut body = json!({ "model": model, "lyrics": text });
            if !styles.is_empty() { body["prompt"] = json!(styles.join(", ")); }
            if let Some(id) = optional_text(params, "music_reference_id") { body["reference_id"] = json!(id); }
            if let Some(id) = optional_text(params, "music_vocal_id") { body["vocal_id"] = json!(id); }
            let response = self.captured_json(task, attempt_id, context, CapturedJsonRequest {
                phase: "submit", method: Method::POST, path: &contract.path, body: &body,
            }).await?;
            require_success(&response)?;
            let id = audio_submission_id(task, &response.body)
                .ok_or_else(|| accepted_without_remote_id_error("Mureka 回执没有任务编号，请核对原任务。", json!({ "httpStatus": response.status })))?;
            return Ok((GenerationSubmission::RemoteAudioTask { task_id: id }, response));
        }
        if matches!(contract.profile.as_str(), ATLAS_MUSIC_PROFILE | ATLAS_SEED_AUDIO_PROFILE) {
            let body = if contract.profile == ATLAS_SEED_AUDIO_PROFILE {
                if !resolved.videos.is_empty() {
                    return Err(BackendError::validation("Seed Audio 1.0 接受音频或图片作为参考素材，请移除视频引用。", json!({})));
                }
                if resolved.audios.len() > 3 || resolved.images.len() > 1
                    || (!resolved.audios.is_empty() && !resolved.images.is_empty()) {
                    return Err(BackendError::validation("Seed Audio 1.0 支持最多 3 段参考音频，或 1 张参考图片。", json!({})));
                }
                let mut prompt = String::new();
                for item in &resolved.content {
                    match item {
                        CompiledContentItem::Text(text) => prompt.push_str(text),
                        CompiledContentItem::Media { media_type, type_position } => {
                            let label = if *media_type == MediaType::Audio { "audio" } else { "image" };
                            prompt.push_str(&format!("@{label}{type_position}"));
                        }
                    }
                }
                let mut body = json!({ "model": model, "text": seed_prompt(&prompt, params), "format": "mp3", "sample_rate": 24000 });
                for key in ["format", "sample_rate", "pitch_rate", "speech_rate", "loudness_rate"] {
                    if let Some(value) = params.get(key) { body[key] = value.clone(); }
                }
                let references = resolved.audios.iter().map(|media| (media, "audio_url", "audio_data"))
                    .chain(resolved.images.iter().map(|media| (media, "image_url", "image_data")))
                    .map(|(media, url_field, data_field)| {
                        if let Some(url) = media.remote_reference.as_deref().filter(|url| is_https(url)) {
                            return Ok(json!({ (url_field): url }));
                        }
                        let bytes = media.bytes.as_deref().ok_or_else(|| BackendError::validation("音频参考素材无法读取", media.archive()))?;
                        Ok(json!({ (data_field): base64::engine::general_purpose::STANDARD.encode(bytes) }))
                    }).collect::<BackendResult<Vec<Value>>>()?;
                if !references.is_empty() { body["references"] = json!(references); }
                body
            } else if model == "minimax/music-3.0" {
                let instrumental = optional_text(params, "music_input") == Some("instrumental");
                let lyrics = optional_text(params, "music_lyrics");
                let prompt = music_prompt(&styles, &text);
                let mut body = json!({
                    "model": model, "prompt": prompt, "format": "mp3",
                    "is_instrumental": instrumental,
                    "lyrics_optimizer": !instrumental && lyrics.is_none(),
                });
                if !instrumental && let Some(lyrics) = lyrics {
                    body["lyrics"] = json!(lyrics);
                }
                body
            } else {
                let prompt = music_prompt(&styles, &text);
                if prompt.chars().count() > 2000 {
                    return Err(BackendError::validation("纯配乐的提示词和曲风合计最多 2000 字。", json!({})));
                }
                json!({ "model": model, "prompt": prompt, "is_instrumental": true, "format": "mp3" })
            };
            let response = self.captured_json(task, attempt_id, context, CapturedJsonRequest {
                phase: "submit", method: Method::POST, path: &contract.path, body: &body,
            }).await?;
            require_success(&response)?;
            let id = audio_submission_id(task, &response.body)
                .ok_or_else(|| accepted_without_remote_id_error("Atlas Cloud 已响应，但缺少音频任务编号。请核对原任务。", json!({ "httpStatus": response.status })))?;
            return Ok((GenerationSubmission::RemoteAudioTask { task_id: id }, response));
        }
        if contract.profile == MOYU_VOICE_DESIGN {
            return self.submit_moyu_voice_design(task, attempt_id, context, &contract.path, &text).await;
        }
        if contract.profile == MOYU_SEED_SFX {
            let duration = params["duration_seconds"].as_f64();
            if duration.is_some_and(|value| !(0.5..=30.0).contains(&value)) {
                return Err(BackendError::validation("音效时长需在 0.5 到 30 秒之间。", json!({})));
            }
            let duration_hint = duration.map(|seconds| format!("总时长约 {seconds} 秒。")).unwrap_or_default();
            let expression = match optional_text(params, "audio_expression") {
                Some("calm") => "声场克制，细节自然。",
                Some("rich") => "声音层次丰富，强弱和远近清晰。",
                _ => "",
            };
            let prompt = format!("生成独立音效。{duration_hint}{expression}只输出下列描述的声音，避免人声、朗读和配乐。\n{text}");
            if prompt.chars().count() > 3000 {
                return Err(BackendError::validation("音效描述过长，请缩短后重试。", json!({})));
            }
            let body = json!({ "model": SEED_AUDIO_MODEL, "text_prompt": prompt,
                "audio_config": { "format": "mp3", "sample_rate": 44100 } });
            return self.submit_gateway_audio(task, attempt_id, context, &contract.path, &body, "mp3").await;
        }

        let design = contract.profile == ELEVEN_DESIGN;
        let (path, body) = match contract.tool.as_str() {
            "music" => {
                let instrumental = optional_text(params, "music_input") != Some("lyrics");
                let duration = params["music_length_ms"].as_u64();
                let mut body = if instrumental {
                    let prompt = music_prompt(&styles, &text);
                    json!({ "model_id": model, "prompt": prompt, "force_instrumental": true })
                } else {
                    let mut styles = styles;
                    if let Some(voice) = optional_text(params, "music_vocal_id") { styles.push(voice.into()); }
                    json!({
                        "model_id": model,
                        "composition_plan": { "chunks": [{
                            "text": text,
                            "duration_ms": duration.unwrap_or(30000),
                            "positive_styles": styles,
                            "negative_styles": [],
                        }] },
                    })
                };
                if instrumental && let Some(duration) = duration { body["music_length_ms"] = json!(duration); }
                (contract.path.clone(), body)
            }
            "soundEffect" => {
                let mut body = json!({ "model_id": model, "text": text });
                for key in ["duration_seconds", "loop", "prompt_influence"] {
                    if let Some(value) = params.get(key) { body[key] = value.clone(); }
                }
                (contract.path.clone(), body)
            }
            "voiceDesign" => (contract.path.clone(), json!({
                "model_id": model, "voice_description": text, "auto_generate_text": true
            })),
            "speech" => {
                let voices = style_words(params, "audio_voice_ids");
                let voice_id = match voices.as_slice() {
                    [id] => id.clone(),
                    [] => self.eleven_voices(context, 1).await?.into_iter().next().map(|voice| voice.id)
                        .ok_or_else(|| BackendError::validation("ElevenLabs 账号没有可用的音色，请先添加音色。", json!({})))?,
                    _ => return Err(BackendError::validation("Eleven V3 一次只能使用一个音色。", json!({}))),
                };
                if !voice_id.chars().all(|ch| ch.is_ascii_alphanumeric() || ch == '_' || ch == '-') {
                    return Err(BackendError::validation("ElevenLabs 音色 ID 格式无效。", json!({})));
                }
                let stability = match optional_text(params, "audio_expression") {
                    Some("calm") => 1.0,
                    Some("rich") => 0.0,
                    _ => 0.5,
                };
                let mut body = json!({ "model_id": model, "text": text, "voice_settings": { "stability": stability } });
                if let Some(language) = optional_text(params, "language") {
                    body["language_code"] = json!(language.split('-').next().unwrap_or(language));
                }
                (contract.path.replace("{voice_id}", &voice_id), body)
            }
            _ => return Err(BackendError::validation("无法识别音频模型用途。", json!({ "model": model }))),
        };
        self.send_audio_reply(task, attempt_id, context, &path, &body, design, |response, bytes| {
            if !response.is_success() {
                let details = serde_json::from_slice(&bytes).unwrap_or_else(|_| {
                    json!({ "message": String::from_utf8_lossy(&bytes).chars().take(3000).collect::<String>() })
                });
                return Err(eleven_error(response.status, &details));
            }
            let bytes = if design {
                let result: Value = serde_json::from_slice(&bytes).map_err(|_| audio_reply_missing(response.status))?;
                let sample = result.pointer("/previews/0/audio_base_64").and_then(Value::as_str)
                    .ok_or_else(|| audio_reply_missing(response.status))?;
                base64::engine::general_purpose::STANDARD.decode(sample).map_err(|_| audio_reply_missing(response.status))?
            } else if response_holds_audio(response.status, &content_type_header(&response.headers)) {
                bytes
            } else {
                return Err(audio_reply_missing(response.status));
            };
            if bytes.is_empty() { return Err(audio_reply_missing(response.status)); }
            Ok(InlineAudio { bytes, mime_type: "audio/mpeg".into(), extension: "mp3".into() })
        }).await
    }

    async fn submit_moyu_voice_design(
        &self,
        task: &TaskExecutionRecord,
        attempt_id: &str,
        context: &ResolvedProviderContext,
        path: &str,
        description: &str,
    ) -> BackendResult<(GenerationSubmission, CapturedHttpResponse)> {
        let body = json!({
            "prompt": description,
            "preview_text": "傍晚的风吹过河面，远处的灯一盏盏亮起来。让我们慢一点，听听这座城市的声音。",
        });
        self.send_audio_reply(task, attempt_id, context, path, &body, true, |response, bytes| {
            require_success(response)?;
            let missing_sample = || accepted_without_remote_id_error(
                "魔芋已响应音色设计请求，但没有可用的试听音频。请先核对这次请求。",
                json!({ "httpStatus": response.status }),
            );
            let payload: Value = serde_json::from_slice(&bytes).map_err(|_| missing_sample())?;
            if let Some(code) = payload.pointer("/base_resp/status_code").and_then(Value::as_i64).filter(|code| *code != 0) {
                let message = payload.pointer("/base_resp/status_msg").and_then(Value::as_str).unwrap_or("MiniMax 音色设计失败");
                return Err(BackendError::protocol(message, json!({ "upstreamCode": code })));
            }
            let sample = optional_text(&payload, "trial_audio")
                .or_else(|| optional_text(&payload["data"], "trial_audio"))
                .ok_or_else(missing_sample)?;
            let bytes = hex::decode(sample).map_err(|_| missing_sample())?;
            let (mime_type, extension) = if bytes.starts_with(b"RIFF") && bytes.get(8..12) == Some(b"WAVE") {
                ("audio/wav", "wav")
            } else if bytes.starts_with(b"ID3") || bytes.first() == Some(&0xff) && bytes.get(1).is_some_and(|byte| byte & 0xe0 == 0xe0) {
                ("audio/mpeg", "mp3")
            } else {
                return Err(missing_sample());
            };
            Ok(InlineAudio { bytes, mime_type: mime_type.into(), extension: extension.into() })
        }).await
    }
}

fn music_prompt(styles: &[String], text: &str) -> String {
    if styles.is_empty() { text.to_owned() } else { format!("{}: {text}", styles.join(", ")) }
}

fn audio_reply_missing(status: u16) -> BackendError {
    accepted_without_remote_id_error("ElevenLabs 已响应成功，但没有可用的音频。请核对这次生成再决定是否重试。", json!({ "httpStatus": status }))
}

fn eleven_error(status: u16, details: &Value) -> BackendError {
    let message = details.pointer("/detail/message").and_then(Value::as_str)
        .or_else(|| details["detail"].as_str())
        .or_else(|| details["message"].as_str())
        .map(ToOwned::to_owned)
        .unwrap_or_else(|| format!("ElevenLabs 请求失败（HTTP {status}）"));
    BackendError::protocol(message, json!({ "httpStatus": status, "upstream": details }))
}
