use base64::Engine as _;
use serde_json::{Map, Value, json};
use super::{BackendError, BackendResult, GenerationOperation, ResolvedGeneration, ResolvedMedia, TaskExecutionRecord};

fn reference(media: &ResolvedMedia) -> BackendResult<Value> {
    if let Some(url) = media.remote_reference.as_ref().filter(|url| !url.is_empty()) { return Ok(json!(url)); }
    let bytes = media.bytes.as_ref().ok_or_else(|| BackendError::validation("图片数据已不可用，请重新添加素材。", json!({"role":media.role})))?;
    Ok(json!(format!("data:{};base64,{}", media.mime_type, base64::engine::general_purpose::STANDARD.encode(bytes))))
}

/// Atlas GPT Image 2.6 has its own images/markup contract, not the Grok image body.
pub(super) fn body(task: &TaskExecutionRecord, resolved: &ResolvedGeneration) -> BackendResult<Value> {
    let model = task.remote_model_id_snapshot.as_deref().unwrap_or_default();
    if !super::super::model_schema::is_atlascloud_gpt26_image_model(model) || !resolved.videos.is_empty() || !resolved.audios.is_empty() {
        return Err(BackendError::validation("请选择已登记的 Atlas Cloud GPT Image 2.6 图片模型。", json!({"model":model})));
    }
    let edit = model.ends_with("/edit");
    if edit != (task.operation == GenerationOperation::ImageToImage) {
        return Err(BackendError::validation("编辑模型需要参考图片，文生图模型不能接收参考图片。", json!({"model":model})));
    }
    let images: Vec<_> = resolved.images.iter().filter(|media| !matches!(media.role.as_str(), "mask" | "markup")).collect();
    let masks: Vec<_> = resolved.images.iter().filter(|media| media.role == "mask").collect();
    let markup: Vec<_> = resolved.images.iter().filter(|media| media.role == "markup").collect();
    if edit && !(1..=16).contains(&images.len()) || !edit && !resolved.images.is_empty()
        || masks.len() > 1 || markup.len() > 1 || !masks.is_empty() && !markup.is_empty() {
        return Err(BackendError::validation("编辑需要 1–16 张参考图；蒙版和标注层不能同时使用。", json!({"images":images.len(),"masks":masks.len(),"markup":markup.len()})));
    }
    if resolved.rendered_prompt.trim().is_empty() || resolved.rendered_prompt.chars().count() > 32000 {
        return Err(BackendError::validation("请填写编辑描述，长度不超过 32000 字。", Value::Null));
    }
    if let Some(annotation) = markup.first().or(masks.first()) {
        if let (Some(bytes), Some(first)) = (annotation.bytes.as_ref(), images.first().and_then(|image| image.bytes.as_ref())) {
            let layer = image::load_from_memory_with_format(bytes, image::ImageFormat::Png)
                .map_err(|_| BackendError::validation("标注层必须是有效的 PNG 图片。", Value::Null))?;
            let original = image::load_from_memory(first).map_err(|_| BackendError::validation("无法读取编辑底图。", Value::Null))?;
            if layer.width() != original.width() || layer.height() != original.height() || u64::from(layer.width()) * u64::from(layer.height()) > 16_777_216 {
                return Err(BackendError::validation("标注层必须与原图尺寸一致，且不超过 1677 万像素。", Value::Null));
            }
            if !markup.is_empty() && !layer.to_rgba8().pixels().any(|pixel| pixel.0[3] < 255) {
                return Err(BackendError::validation("元素编辑标注层必须保留透明背景。", Value::Null));
            }
        }
    }
    let values = resolved.parameters.as_object().ok_or_else(|| BackendError::validation("图片参数无效。", Value::Null))?;
    let mut body = Map::new();
    body.insert("model".into(), json!(model));
    body.insert("prompt".into(), json!(resolved.rendered_prompt));
    if edit { body.insert("images".into(), Value::Array(images.into_iter().map(reference).collect::<BackendResult<Vec<_>>>()?)); }
    if let Some(layer) = masks.first() { body.insert("mask".into(), reference(layer)?); }
    if let Some(layer) = markup.first() { body.insert("markup".into(), reference(layer)?); }
    for (key, fallback, allowed) in [
        ("quality", "medium", &["auto","low","medium","high","xhigh","max"][..]),
        ("complexity", "low", &["low","medium","high"][..]),
        ("background", "auto", &["auto","opaque","transparent"][..]),
        ("output_format", "png", &["png","jpeg","webp"][..]),
    ] {
        let value = values.get(key).and_then(Value::as_str).unwrap_or(fallback);
        if !allowed.contains(&value) { return Err(BackendError::validation("GPT Image 2.6 参数值无效。", json!({"parameter":key,"value":value}))); }
        body.insert(key.into(), json!(value));
    }
    let size = values.get("size").and_then(Value::as_str).unwrap_or("auto");
    if size != "auto" {
        let valid = size.split_once('x').and_then(|(w,h)| Some((w.parse::<u64>().ok()?,h.parse::<u64>().ok()?)))
            .is_some_and(|(w,h)| w >= 16 && h >= 16 && w <= 3840 && h <= 3840 && w % 16 == 0 && h % 16 == 0 && w <= h * 3 && h <= w * 3 && (655360..=8294400).contains(&(w*h)));
        if !valid { return Err(BackendError::validation("图片尺寸须为 16 的倍数，比例在 1:3～3:1 内，像素为 0.66～8.29 MP。", json!({"size":size}))); }
    }
    let count = values.get("n").and_then(Value::as_u64).unwrap_or(1);
    if !(1..=10).contains(&count) { return Err(BackendError::validation("生成数量须为 1～10。", Value::Null)); }
    body.insert("size".into(), json!(size)); body.insert("n".into(), json!(count));
    Ok(Value::Object(body))
}
