use super::*;

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ClipSpeechReference {
    target: MediaReferenceTarget,
    source_identity: String,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ClipSpeechMedia {
    audio_path: String,
    reference_frames: Vec<String>,
}

impl ClipRenderService {
    pub async fn prepare_clip_speech_media(
        &self, id: Uuid, clips: Vec<ClipEdit>, references: Vec<ClipSpeechReference>,
    ) -> BackendResult<ClipSpeechMedia> {
        validate_clips(&clips, false)?;
        if references.len() > 30 || references.iter().any(|item| item.target.media_type() != MediaType::Video) {
            return Err(invalid("补充画面候选须为视频素材"));
        }
        let ffmpeg = self.inner.engine.ensure_ffmpeg().await?;
        let parent = self.inner.directory.join("speech-inputs");
        tokio::fs::create_dir_all(&parent).await?;
        if parent.join(id.to_string()).exists() {
            return Err(invalid("本次分析已准备过素材，请核对原请求"));
        }
        let temporary = tempfile::tempdir_in(&parent)?;
        let cancel = AtomicBool::new(false);
        let mut found_audio = false;
        let mut list = String::new();
        for (index, clip) in clips.iter().enumerate() {
            let source = self.inner.sources.prepare_media(&clip.target).await?;
            let file = format!("part-{index}.wav");
            let chunk = async {
                let identity = source_signature(&source.path).await?;
                if clip.source_identity.as_ref().is_some_and(|expected| expected != &identity) {
                    return Err(invalid(format!("「{}」的原始文件已变化，请重新添加素材", clip.name)));
                }
                let media = probe_path(&ffmpeg, &source.path).await?;
                if clip.end > media.duration_seconds + 0.05 {
                    return Err(invalid(format!("「{}」的裁切结束超出了源片时长", clip.name)));
                }
                let mut args = if media.audio_streams.is_empty() {
                    vec!["-f".into(), "lavfi".into(), "-i".into(), "anullsrc=r=16000:cl=mono".into()]
                } else {
                    found_audio = true;
                    vec!["-ss".into(), clip.start.to_string(), "-i".into(), source.path.clone(),
                        "-map".into(), "0:a:0".into(), "-af".into(), "apad".into()]
                };
                args.extend(["-vn".into(), "-t".into(), (clip.end - clip.start).to_string(),
                    "-ar".into(), "16000".into(), "-ac".into(), "1".into(),
                    "-c:a".into(), "pcm_s16le".into(), file.clone()]);
                self.ffmpeg(&ffmpeg, temporary.path(), args, &cancel).await?;
                if source_signature(&source.path).await? != identity {
                    return Err(invalid("原始文件在分析期间发生变化，请重新添加"));
                }
                Ok(())
            }.await;
            let released = self.inner.sources.release(&source.preview_id).await;
            chunk?;
            released?;
            list.push_str(&format!("file '{file}'\n"));
        }
        if !found_audio { return Err(invalid("时间轴上的原片没有可分析的音轨")); }
        tokio::fs::write(temporary.path().join("parts.txt"), list).await?;
        self.ffmpeg(&ffmpeg, temporary.path(), vec!["-f".into(), "concat".into(), "-safe".into(), "1".into(),
            "-i".into(), "parts.txt".into(), "-c:a".into(), "copy".into(), "speech.wav".into()], &cancel).await?;
        for index in 0..clips.len() {
            tokio::fs::remove_file(temporary.path().join(format!("part-{index}.wav"))).await?;
        }
        tokio::fs::remove_file(temporary.path().join("parts.txt")).await?;

        let mut frame_names = Vec::new();
        for (index, reference) in references.iter().enumerate() {
            let source = self.inner.sources.prepare_media(&reference.target).await?;
            let file = format!("reference-{index}.jpg");
            let snapshot = async {
                if source_signature(&source.path).await? != reference.source_identity {
                    return Err(invalid("候选视频已变化，请重新添加"));
                }
                let media = probe_path(&ffmpeg, &source.path).await?;
                self.ffmpeg(&ffmpeg, temporary.path(), vec!["-ss".into(), (media.duration_seconds * 0.4).to_string(),
                    "-i".into(), source.path.clone(), "-an".into(), "-frames:v".into(), "1".into(),
                    "-vf".into(), "scale=480:480:force_original_aspect_ratio=decrease".into(),
                    "-q:v".into(), "3".into(), file.clone()], &cancel).await?;
                if !temporary.path().join(&file).is_file() || source_signature(&source.path).await? != reference.source_identity {
                    return Err(invalid("无法取得候选视频的代表帧，请重新添加"));
                }
                Ok(())
            }.await;
            let released = self.inner.sources.release(&source.preview_id).await;
            snapshot?;
            released?;
            frame_names.push(file);
        }
        let destination = parent.join(id.to_string());
        tokio::fs::rename(temporary.path(), &destination).await?;
        Ok(ClipSpeechMedia {
            audio_path: destination.join("speech.wav").to_string_lossy().into_owned(),
            reference_frames: frame_names.iter().map(|file| destination.join(file).to_string_lossy().into_owned()).collect(),
        })
    }

    pub async fn release_clip_speech_media(&self, id: Uuid) -> BackendResult<()> {
        let directory = self.inner.directory.join("speech-inputs").join(id.to_string());
        match tokio::fs::remove_dir_all(directory).await {
            Ok(()) => Ok(()),
            Err(error) if error.kind() == std::io::ErrorKind::NotFound => Ok(()),
            Err(error) => Err(error.into()),
        }
    }
}
