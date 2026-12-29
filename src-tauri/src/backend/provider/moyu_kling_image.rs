use base64::Engine as _;
use serde_json::{Map, Value, json};

use super::{
    BackendError, BackendResult, CapturedHttpResponse, CompiledContentItem, GenerationOperation,
    ImageSource, MOYU_KLING_IMAGE_PROFILE, MappedParameter, MediaType, ResolvedGeneration,
    ResolvedMedia, TaskExecutionRecord,
    insert_mapped_parameters, mapped_parameters, push_unique_image_url,
};

pub(super) fn is_task(task: &TaskExecutionRecord) -> bool {
    matches!(task.operation, GenerationOperation::TextToImage | GenerationOperation::ImageToImage)
        && task.logical_request.pointer("/modelOperationSchemaSnapshot/requestProfileId").and_then(Value::as_str)
            == Some(MOYU_KLING_IMAGE_PROFILE)
}

pub(super) fn build_body(task: &TaskExecutionRecord, resolved: &ResolvedGeneration) -> BackendResult<Value> {
    let skill = ["skill", "result_type"].into_iter()
        .filter_map(|key| resolved.parameters.get(key).and_then(Value::as_str))
        .find(|skill| matches!(*skill, "webpage" | "ecommerce"));
    let reference_count = resolved.images.len();
    if skill == Some("ecommerce") && !(1..=3).contains(&reference_count) {
        return Err(BackendError::validation(
            "电商详情页需要 1–3 张商品参考图。请调整参考图后再生成。",
            json!({"referenceCount": reference_count}),
        ));
    }
    if skill == Some("webpage") && reference_count > 2 {
        return Err(BackendError::validation(
            "网页长图最多接收 1 张主体参考图和 1 张风格参考图。",
            json!({"referenceCount": reference_count}),
        ));
    }
    let mut prompt = String::new();
    for item in &resolved.content {
        match item {
            CompiledContentItem::Text(text) => prompt.push_str(text),
            CompiledContentItem::Media { media_type: MediaType::Image, type_position } => {
                let position = resolved.images.iter().position(|image| image.type_position == *type_position)
                    .ok_or_else(|| BackendError::validation("可灵提示词引用的图片尚未解析。", json!({"position": type_position})))?;
                prompt.push_str(&format!(" @image_{} ", position + 1));
            }
            CompiledContentItem::Media { .. } => {
                return Err(BackendError::validation("可灵图片接口只能编码图片参考。", Value::Null));
            }
        }
    }
    if resolved.content.is_empty() {
        prompt.clone_from(&resolved.rendered_prompt);
    }
    let mut body = Map::from_iter([
        ("model".into(), json!(task.remote_model_id_snapshot)),
        ("prompt".into(), json!(prompt)),
    ]);
    let mut parameters = mapped_parameters(resolved, "metadata")?;
    parameters.retain(|parameter| match parameter.field.as_str() {
        "long_resolution" => false,
        "length" => skill == Some("ecommerce"),
        "size" | "aspect_ratio" | "result_type" | "n" | "series_amount" | "skill" if skill.is_some() => false,
        _ => true,
    });
    if let Some(skill) = skill {
        body.insert("size".into(), resolved.parameters.get("size")
            .or_else(|| resolved.parameters.get("long_resolution"))
            .cloned().unwrap_or_else(|| json!("1k")));
        parameters.push(metadata("skill", json!(skill)));
    }
    if !resolved.images.is_empty() {
        let images = resolved.images.iter().map(|image| {
            let url = reference_data(image)?;
            Ok((image, url))
        }).collect::<BackendResult<Vec<_>>>()?;
        match skill {
            Some("ecommerce") => {
                let references = images.into_iter().map(|(image, url)| {
                    json!({"id": format!("image_{}", image.type_position), "url": url})
                }).collect::<Vec<_>>();
                parameters.push(metadata("refer_images", json!(references)));
            }
            Some("webpage") => {
                body.insert("contents".into(), json!(webpage_contents(task, &prompt, images)?));
            }
            _ => {
                let urls = images.into_iter().map(|(_, url)| url).collect::<Vec<_>>();
                body.insert("images".into(), json!(urls));
            }
        }
    }
    insert_mapped_parameters(&mut body, "metadata", parameters)?;
    Ok(Value::Object(body))
}

fn metadata(field: &str, value: Value) -> MappedParameter {
    MappedParameter { container: "metadata".into(), field: field.into(), value }
}

fn reference_data(image: &ResolvedMedia) -> BackendResult<String> {
    let bytes = image.bytes.as_deref().ok_or_else(||
        BackendError::validation("可灵参考图没有可用的图片数据。", image.archive()))?;
    let encoded = base64::engine::general_purpose::STANDARD.encode(bytes);
    Ok(format!("data:{};base64,{encoded}", image.mime_type))
}

fn webpage_contents(
    task: &TaskExecutionRecord,
    prompt: &str,
    images: Vec<(&ResolvedMedia, String)>,
) -> BackendResult<Vec<Value>> {
    const SUBJECT: &str = "subject_refer_image";
    const STYLE: &str = "style_refer_image";
    let declared_role = |image: &ResolvedMedia| match image.role.as_str() {
        "subject" | SUBJECT => Some(SUBJECT),
        "style" | STYLE => Some(STYLE),
        _ => image.prompt_segment_index.and_then(|index| task.logical_request["prompt"][index]["mentionId"].as_str())
            .filter(|id| id.starts_with("style-reference:")).map(|_| STYLE),
    };
    let mut subject_used = images.iter().any(|(image, _)| declared_role(image) == Some(SUBJECT));
    let mut contents = vec![json!({"type": "prompt", "text": prompt})];
    for (image, url) in images {
        let role = declared_role(image).unwrap_or(if subject_used { STYLE } else { SUBJECT });
        if contents.iter().any(|item| item["type"] == role) {
            return Err(BackendError::validation(
                "网页长图最多接收 1 张主体参考图和 1 张风格参考图。",
                json!({"role": role}),
            ));
        }
        subject_used |= role == SUBJECT;
        contents.push(json!({"type": role, "id": format!("image_{}", image.type_position), "url": url}));
    }
    Ok(contents)
}

pub(super) fn submission_error(response: &CapturedHttpResponse, mut error: BackendError) -> BackendError {
    let BackendError::Protocol { message, details, .. } = &mut error else { return error };
    let Ok(value) = serde_json::from_str::<Value>(&response.body) else { return error };
    let upstream = value.get("message").cloned().unwrap_or(Value::Null);
    if value["code"] == "build_request_failed" {
        details["noChargeTerminal"] = json!(true);
        details["retryable"] = json!(false);
        if upstream.as_str().is_some_and(|reason| reason.contains("ecommerce long image requires")) {
            *message = "电商详情页需要 1–3 张商品参考图。请调整参考图后再生成。".into();
        }
    } else {
        let upstream = match upstream {
            Value::String(text) => serde_json::from_str(&text).unwrap_or(Value::String(text)),
            value => value,
        };
        if upstream["message"] == "Image pixel is invalid" {
            *message = "可灵拒绝了参考图的像素规格。请重新导出原图为 JPG 或 PNG 后上传。".into();
            details["noChargeTerminal"] = json!(true);
            details["retryable"] = json!(false);
        }
    }
    error
}

pub(super) fn image_sources(value: &Value) -> Vec<ImageSource> {
    let data = &value["data"];
    let task_id = data["task_id"].as_str();
    let mut images = Vec::new();
    if let Some(tasks) = data.pointer("/data/data").and_then(Value::as_array) {
        let task = tasks.iter().find(|task| task_id.is_some() && task["id"].as_str() == task_id)
            .or_else(|| tasks.first().filter(|_| tasks.len() == 1));
        if let Some(outputs) = task.and_then(|task| task["outputs"].as_array()) {
            // The native response preserves the order of images within a series.
            for url in outputs.iter().filter_map(|image| image["url"].as_str()) {
                push_unique_image_url(&mut images, url);
            }
        }
    } else if let Some(url) = data["result_url"].as_str() {
        push_unique_image_url(&mut images, url);
    }
    images
}
