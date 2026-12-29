use super::*;
use std::io::Cursor;

fn invalid_region_inputs() -> BackendError {
    BackendError::validation("扩图与重绘需要尺寸一致的 PNG 底图和非空黑白蒙版（最长边不超过 1024 像素）。", Value::Null)
}

fn region_png(media: &ResolvedMedia) -> BackendResult<image::ImageReader<Cursor<&[u8]>>> {
    let bytes = media.bytes.as_deref().filter(|_| media.mime_type == "image/png").ok_or_else(invalid_region_inputs)?;
    Ok(image::ImageReader::with_format(Cursor::new(bytes), image::ImageFormat::Png))
}

pub(super) fn upscale_image_input(resolved: &ResolvedGeneration) -> BackendResult<&ResolvedMedia> {
    match (resolved.images.as_slice(), resolved.videos.as_slice(), resolved.audios.as_slice()) {
        ([image], [], []) => Ok(image),
        _ => Err(BackendError::validation("图片高清需要且只能使用一张图片，请调整参考素材。", Value::Null)),
    }
}

pub(super) fn upscale_output_dimensions(bytes: &[u8], scale: u32) -> BackendResult<(u32, u32)> {
    use super::super::canvas_image::{TOPAZ_MAX_OUTPUT_SIDE, UPSCALE_MAX_PIXELS};
    let (width, height) = image::ImageReader::new(Cursor::new(bytes)).with_guessed_format()
        .and_then(|reader| reader.into_dimensions().map_err(std::io::Error::other))
        .map_err(|_| BackendError::validation("无法读取原图尺寸，请换用 JPEG、PNG、WebP、BMP 或 TIFF 图片。", Value::Null))?;
    let width = width.saturating_mul(scale);
    let height = height.saturating_mul(scale);
    if width == 0 || height == 0 || width.max(height) > TOPAZ_MAX_OUTPUT_SIDE
        || u64::from(width) * u64::from(height) > UPSCALE_MAX_PIXELS {
        return Err(BackendError::validation(
            format!("放大 {scale} 倍后的尺寸为 {width} × {height}，超出高清尺寸上限。请降低倍率或更换原图。"),
            json!({ "outputWidth": width, "outputHeight": height, "maxOutputPixels": UPSCALE_MAX_PIXELS }),
        ));
    }
    Ok((width, height))
}

impl ProviderRuntime {
    pub(super) async fn build_atlascloud_canvas_media_tool(
        &self, task: &TaskExecutionRecord, attempt_id: &str,
        context: &ResolvedProviderContext, resolved: &ResolvedGeneration,
    ) -> BackendResult<Value> {
        use super::super::canvas_feature_generation::{
            ACTION_COPY, ACTION_COPY_FAST, ACTION_COPY_MASTER, DIGITAL_HUMAN, DIGITAL_HUMAN_BASIC,
            IMAGE_BACKGROUND, IMAGE_LAYERS, VIDEO_LIP_SYNC, VIDEO_UPSCALER,
        };
        let model = task.remote_model_id_snapshot.as_deref().unwrap_or_default();
        if model == VIDEO_LIP_SYNC {
            let ([], [video], [speech]) = (resolved.images.as_slice(), resolved.videos.as_slice(), resolved.audios.as_slice()) else {
                return Err(BackendError::validation("重新配音需要一段原视频和一段驱动音频。", Value::Null));
            };
            let video_url = self.upload_atlascloud_media(task, attempt_id, context, video).await?;
            let audio_url = self.upload_atlascloud_media(task, attempt_id, context, speech).await?;
            return Ok(json!({ "model": model, "video_url": video_url, "audio_url": audio_url }));
        }
        if matches!(model, DIGITAL_HUMAN | DIGITAL_HUMAN_BASIC) {
            let ([portrait], [], [speech]) = (resolved.images.as_slice(), resolved.videos.as_slice(), resolved.audios.as_slice()) else {
                return Err(BackendError::validation("数字人需要一张人物图片和一段驱动音频。", Value::Null));
            };
            let image_url = self.upload_atlascloud_media(task, attempt_id, context, portrait).await?;
            let audio_url = self.upload_atlascloud_media(task, attempt_id, context, speech).await?;
            if model == DIGITAL_HUMAN_BASIC {
                return Ok(json!({ "model": model, "image": image_url, "audio": audio_url }));
            }
            let mut body = Map::from_iter([("model".into(), json!(model)), ("image_url".into(), json!(image_url)), ("audio_url".into(), json!(audio_url))]);
            if !resolved.rendered_prompt.trim().is_empty() {
                body.insert("prompt".into(), json!(resolved.rendered_prompt.trim()));
            }
            insert_atlascloud_declared_parameters(&mut body, resolved, false)?;
            return Ok(Value::Object(body));
        }
        if matches!(model, ACTION_COPY | ACTION_COPY_MASTER | ACTION_COPY_FAST) {
            let ([portrait], [motion], []) = (resolved.images.as_slice(), resolved.videos.as_slice(), resolved.audios.as_slice()) else {
                return Err(BackendError::validation("动作模仿需要一张角色图片和一段动作视频。", Value::Null));
            };
            let image = self.upload_atlascloud_media(task, attempt_id, context, portrait).await?;
            let video = self.upload_atlascloud_media(task, attempt_id, context, motion).await?;
            return Ok(if model == ACTION_COPY {
                json!({ "model": model, "image": image, "video": video, "mode": "wan-pro" })
            } else {
                json!({ "model": model, "image": image, "video": video, "character_orientation": "video" })
            });
        }
        let (field, media) = match (model, resolved.images.as_slice(), resolved.videos.as_slice(), resolved.audios.as_slice()) {
            (VIDEO_UPSCALER, [], [video], []) => ("video", video),
            (IMAGE_BACKGROUND | IMAGE_LAYERS, [image], [], []) => ("image", image),
            _ => return Err(BackendError::validation("此工具需要且只能使用一项对应类型的素材。", Value::Null)),
        };
        let url = self.upload_atlascloud_media(task, attempt_id, context, media).await?;
        let mut body = Map::from_iter([("model".into(), json!(model)), (field.into(), json!(url))]);
        if model == IMAGE_LAYERS && !resolved.rendered_prompt.trim().is_empty() {
            body.insert("prompt".into(), json!(resolved.rendered_prompt.trim()));
        }
        insert_atlascloud_declared_parameters(&mut body, resolved, false)?;
        Ok(Value::Object(body))
    }

    pub(super) async fn build_image_upscale_body(
        &self, task: &TaskExecutionRecord, attempt_id: &str,
        context: &ResolvedProviderContext, resolved: &ResolvedGeneration,
    ) -> BackendResult<Value> {
        let image = upscale_image_input(resolved)?;
        let scale = match resolved.parameters["outscale"].as_f64() {
            Some(2.0) | None => 2,
            Some(4.0) => 4,
            _ => return Err(BackendError::validation("Atlas Cloud 支持 2 倍和 4 倍放大。", Value::Null)),
        };
        if let Some(bytes) = &image.bytes {
            upscale_output_dimensions(bytes, scale)?;
        }
        let image_url = self.upload_atlascloud_media(task, attempt_id, context, image).await?;
        let mut body = Map::new();
        body.insert("model".into(), json!(super::super::model_schema::ATLASCLOUD_UPSCALER_MODEL));
        body.insert("image".into(), json!(image_url));
        insert_atlascloud_declared_parameters(&mut body, resolved, false)?;
        Ok(Value::Object(body))
    }

    pub(super) async fn build_atlascloud_region_edit_body(
        &self, task: &TaskExecutionRecord, attempt_id: &str,
        context: &ResolvedProviderContext, resolved: &ResolvedGeneration,
    ) -> BackendResult<Value> {
        if task.adapter_id_snapshot != ATLASCLOUD_ADAPTER_ID || resolved.images.len() != 2 ||
            !resolved.videos.is_empty() || !resolved.audios.is_empty() {
            return Err(invalid_region_inputs());
        }
        let image = resolved.images.iter().find(|item| item.role == "image").ok_or_else(invalid_region_inputs)?;
        let mask = resolved.images.iter().find(|item| item.role == "mask").ok_or_else(invalid_region_inputs)?;
        let (width, height) = region_png(image)?.into_dimensions().map_err(|_| invalid_region_inputs())?;
        if width == 0 || height == 0 || width.max(height) > 1024 ||
            region_png(mask)?.into_dimensions().map_err(|_| invalid_region_inputs())? != (width, height) {
            return Err(invalid_region_inputs());
        }
        let pixels = region_png(mask)?.decode().map_err(|_| invalid_region_inputs())?.into_rgba8();
        let mut has_white = false;
        for pixel in pixels.pixels() {
            match pixel.0 {
                [0, 0, 0, 255] => {}
                [255, 255, 255, 255] => has_white = true,
                _ => return Err(invalid_region_inputs()),
            }
        }
        if !has_white {
            return Err(invalid_region_inputs());
        }
        let prompt = resolved.rendered_prompt.trim();
        let num_images = resolved.parameters.get("num_images").and_then(Value::as_u64)
            .filter(|value| (1..=4).contains(value));
        let Some(num_images) = num_images.filter(|_| !prompt.is_empty()) else {
            return Err(BackendError::validation("请提供编辑描述并选择 1–4 张结果。", Value::Null));
        };
        let image_url = self.upload_atlascloud_media(task, attempt_id, context, image).await?;
        let mask_url = self.upload_atlascloud_media(task, attempt_id, context, mask).await?;
        Ok(json!({
            "model": super::super::model_schema::ATLASCLOUD_REGION_EDIT_MODEL,
            "image": image_url, "mask_image": mask_url, "size": format!("{width}*{height}"),
            "prompt": prompt, "num_images": num_images
        }))
    }

    pub(super) async fn upload_atlascloud_media(
        &self, task: &TaskExecutionRecord, attempt_id: &str,
        context: &ResolvedProviderContext, media: &ResolvedMedia,
    ) -> BackendResult<String> {
        if let Some(url) = media.remote_reference.as_deref().filter(|url| url.starts_with("https://")) {
            return Ok(url.to_string());
        }
        let bytes = media.bytes.as_ref().ok_or_else(|| BackendError::validation("无法读取待上传的素材，请重新选择。", media.archive()))?;
        let url = endpoint(&context.base_url, "/api/v1/model/uploadMedia")?;
        let call_id = Uuid::new_v4().to_string();
        self.lifecycle.commit(&task.id, GenerationLifecycleFact::ProviderCallPrepared {
            call_id: call_id.clone(), attempt_id: attempt_id.into(), phase: "upload".into(),
            request: json!({"providerConnectionId":context.provider_connection_id,"method":"POST","url":sanitize_url(&url),
                "bodyType":"multipart","file":{"field":"file","fileName":media.file_name,"mimeType":media.mime_type,"byteSize":media.byte_size,"sha256":media.sha256}}),
        })?;
        let part = multipart::Part::bytes(bytes.clone()).file_name(media.file_name.clone()).mime_str(&media.mime_type)?;
        let request = self.client().post(url).bearer_auth(&context.api_key).multipart(multipart::Form::new().part("file", part));
        let response = self.send_captured(task, &call_id, "POST /api/v1/model/uploadMedia", request, "upload").await?;
        require_success(&response)?;
        let value: Value = serde_json::from_str(&response.body)?;
        value.get("url").or_else(|| value.pointer("/data/url"))
            .or_else(|| value.pointer("/data/download_url")).and_then(Value::as_str)
            .filter(|url| url.starts_with("https://")).map(str::to_owned)
            .ok_or_else(|| BackendError::protocol("Atlas Cloud 素材上传未返回可用地址", value))
    }
}
